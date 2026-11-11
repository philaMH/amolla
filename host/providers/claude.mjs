// Claude 구독으로 도는 공식 claude CLI(`claude -p`).
//
// 요청 하나에 프로세스 하나를 쓴다. 한 프로세스에 메시지를 이어 보내면 대화가 쌓여서
// 토큰이 늘고 앞 페이지의 문맥이 섞인다. 대신 다음 요청용 프로세스를 미리 띄워 두면
// 시작 비용(실측 0.3~0.5초)이 요청 경로에서 빠진다.
//
// 구독 로그인을 쓰려면 --bare를 쓸 수 없다(--bare는 OAuth를 읽지 않는다). 그래서
// --safe-mode와 개별 플래그로 훅, 플러그인, MCP, 스킬, CLAUDE.md, 사용자 설정을 끈다.
// 이렇게 하면 호출당 입력이 3만 3천 토큰에서 700 토큰대로 줄어든다(실측).

import { homedir } from 'node:os';
import { join } from 'node:path';
import { CliPool, EFFORTS, checkModel, findBin } from './cli.mjs';

export const id = 'claude';
export const label = 'Claude';
/** 팝업과 설치 스크립트의 안내문에 쓰인다. */
export const cli = { name: 'claude', product: 'Claude Code', login: 'claude', env: 'AMOLLA_CLAUDE' };
/** 팝업의 연결 버튼. 누르면 claude가 스스로 Anthropic의 로그인 화면을 연다. */
export const connect = { label: 'Claude 계정 연결' };

export const MODELS = [
  { id: 'haiku', label: 'Haiku · 빠름' },
  // 자연스러움과 정확도 비교(eval/natural.mjs)에서 Sonnet이 Haiku를 20번 중 15번 이겼고 오역이 적었다.
  { id: 'sonnet', label: 'Sonnet · 용어 정확', default: true },
  { id: 'opus', label: 'Opus · 가장 느림' },
];

export const find = () => findBin('claude', { override: process.env.AMOLLA_CLAUDE, extra: [join(homedir(), '.claude', 'local', 'claude')] });
export const create = (opts) => new ClaudePool(opts);

export class ClaudePool extends CliPool {
  name = id;
  prewarm = true; // stream-json 입력이라 메시지가 올 때까지 기다린다

  childEnv(base) {
    const env = {};
    for (const [k, v] of Object.entries(base)) {
      // API 키가 있으면 claude -p가 구독 대신 키로 과금한다. 중첩 세션 변수도 물려주지 않는다.
      if (/^ANTHROPIC_/.test(k)) continue;
      if (/^CLAUDE/.test(k) && k !== 'CLAUDE_CONFIG_DIR' && k !== 'CLAUDE_CODE_OAUTH_TOKEN') continue;
      env[k] = v;
    }
    return env;
  }

  /** claude auth status의 결과. 읽지 못했으면 빈 객체 */
  async authStatus() {
    try {
      return JSON.parse((await this.exec(['auth', 'status'])).stdout || '{}');
    } catch {
      return {};
    }
  }

  async models() {
    return MODELS;
  }

  login() {
    return this.loginWith(['auth', 'login', '--claudeai']);
  }

  args({ model, effort, system }) {
    const args = [
      '-p',
      '--model', checkModel(model),
      '--safe-mode',
      '--setting-sources', '',
      '--strict-mcp-config',
      '--disable-slash-commands',
      '--no-session-persistence',
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--include-partial-messages',
      '--verbose',
      '--system-prompt', system,
    ];
    if (effort && EFFORTS.has(effort)) args.push('--effort', effort);
    args.push('--tools', ''); // 내장 도구 전부 끔. 페이지 글이 모델에게 무언가 시켜도 실행할 수단이 없다.
    return args;
  }

  write(stdin, userText, onError) {
    const line = JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: userText }] } });
    stdin.write(`${line}\n`, onError);
  }

  read(ev) {
    if (ev.type === 'stream_event') {
      const e = ev.event;
      if (e?.type === 'content_block_delta' && e.delta?.type === 'text_delta' && e.delta.text) return { delta: e.delta.text };
      return;
    }
    if (ev.type !== 'result') return;
    if (ev.is_error || (ev.subtype && ev.subtype !== 'success')) return { error: String(ev.result || ev.subtype || 'claude returned an error') };
    const u = ev.usage || {};
    return {
      done: {
        text: String(ev.result ?? ''),
        usage: {
          in: u.input_tokens || 0,
          out: u.output_tokens || 0,
          cacheRead: u.cache_read_input_tokens || 0,
          cacheWrite: u.cache_creation_input_tokens || 0,
          costUsd: ev.total_cost_usd || 0,
        },
      },
    };
  }
}
