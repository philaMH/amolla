// Google 계정 로그인으로 도는 공식 Antigravity CLI(`agy`)의 헤드리스 모드.
// Google이 2026-06-18에 개인 계정(무료, Google AI Pro·Ultra)의 Gemini CLI를 Antigravity CLI로 바꿨다. 그래서 amolla의
// "Gemini" 서비스는 Gemini CLI(`gemini`)가 아니라 이것으로 돈다. 서비스 id는 사용자의 저장된 설정과 맞추려고 gemini로 둔다.
//
// agy도 파일과 셸 도구를 가진 에이전트다. 아래는 1.5.25에서 실제로 돌려 확인한 것이다(2026-12).
//
//   - 기본 에이전트는 헤드리스에서 auto 모드로 돌아, 작업 폴더 밖 파일 읽기와 "안전한" 셸 명령을 묻지 않고 실행한다.
//     도구를 허용한 에이전트에게 파일을 읽으라고 하자 read_file과 run_command(cat)가 승인 없이 실행됐다.
//   - 작업 폴더의 .agents/agents/<이름>.md에 tools: []인 에이전트를 두고 --agent로 고르면 파일, 셸, 브라우저, MCP 도구가
//     모델에게 보이지 않는다. 도구를 쓰라고 시켜도 "선언된 도구가 없다"고 답했다. 남는 것은 manage_task 하나인데,
//     이 대화가 띄운 백그라운드 작업을 조회·종료하는 도구라서 띄울 수단이 없으면 할 수 있는 일이 없다.
//     init 이벤트의 tools 목록은 에이전트와 상관없이 60개를 다 적으므로 그 목록으로는 판단할 수 없다.
//     그래서 tool 단계가 하나라도 오면 바로 끊는다.
//   - 에이전트 파일의 본문이 시스템 프롬프트를 대신한다. 호출당 입력이 1만 토큰대에서 3천 토큰대로 줄었다.
//   - --disable-slash-commands를 주면 본문의 "/usage" 같은 줄과 "@파일" 언급이 글자 그대로 모델에게 간다.
//   - 대화는 ~/.gemini/antigravity-cli/conversations/<대화 id>.db에 남는다(번역한 글이 들어 있다). 끄는 설정을 찾지 못해서
//     호출이 끝나면 그 대화의 파일을 지운다. id를 모르는 채 끊긴 호출도 있어서 에이전트 이름으로 찾아 지운다(cleanup 참고).
//   - --input-format stream-json이면 프로세스가 떠서 첫 메시지를 기다리므로 미리 띄워 둘 수 있다. 한 프로세스에
//     메시지를 이어 보내면 대화가 쌓이므로 요청 하나에 프로세스 하나를 쓴다.
//
// 끄지 못하는 것: 사용자의 전역 규칙과 훅(~/.gemini/config)은 사용자가 직접 둔 것이라 그대로 돈다.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CliPool, cacheDir, checkModel, findBin } from './cli.mjs';

export const id = 'gemini';
export const label = 'Gemini';
export const cli = { name: 'agy', product: 'Antigravity CLI', login: 'agy', env: 'AMOLLA_AGY' };
/** 로그인만 하는 명령이 없어서(대화형으로 처음 띄울 때 로그인한다) 연결 버튼을 두지 않는다. */
export const connect = null;
/**
 * 팝업에서 이 서비스를 골랐을 때 보여 주는 주의. 약관(2026-12 개정)은 수정하지 않은 CLI의 헤드리스 사용을 허용하지만
 * 추론 백엔드로 돌려 쓰는 것은 금지하고, 개정 뒤에도 다른 프로그램에서 호출하다 정지됐다는 신고가 있다. docs/store/terms.md 참고.
 */
export const note = '다른 프로그램에서 Antigravity CLI를 호출하다 Antigravity 접근이 정지됐다는 신고가 있습니다. 정지되면 Antigravity만 막히고 Google 계정의 다른 서비스는 그대로입니다.';

/** agy models가 내놓는 이름. 끝의 low/medium/high는 생각하는 양이다. 번역에는 low로 충분하다. */
export const MODELS = [
  { id: 'gemini-4-hydrogen-low', label: 'Gemini 4 Hydrogen · 빠름', default: true },
  { id: 'gemini-4-carbon-low', label: 'Gemini 4 Carbon' },
  { id: 'gemini-4-neon-low', label: 'Gemini 4 Neon · 가장 느림' },
];

/** Windows의 공식 설치 스크립트는 %LOCALAPPDATA%\\agy\\bin\\agy.exe에 둔다. */
export const find = () => findBin('agy', { override: process.env.AMOLLA_AGY, extra: process.env.LOCALAPPDATA ? [join(process.env.LOCALAPPDATA, 'agy', 'bin', 'agy')] : [] });
export const create = (opts) => new GeminiPool(opts);

/** amolla가 만든 에이전트의 이름. 대화 파일에 평문으로 남는다. */
const OURS = /amolla-[0-9a-f]{16}/;

/** 구독 대신 API 요금으로 돌게 하거나 요청을 다른 곳으로 돌릴 수 있는 변수 */
const DROPPED_ENV = ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_USE_VERTEXAI', 'GOOGLE_GEMINI_BASE_URL', 'GOOGLE_CLOUD_PROJECT'];

export class GeminiPool extends CliPool {
  name = id;
  prewarm = true; // stream-json 입력이라 메시지가 올 때까지 기다린다

  /** 작업 폴더는 고를 수 없다. 에이전트 파일만 두는 전용 폴더를 쓴다. */
  constructor({ cwd, ...rest } = {}) {
    super({ ...rest, cwd: cacheDir('antigravity', 'cwd') });
    // AMOLLA_AGY_HOME은 테스트용이다. agy가 대화를 두는 폴더를 임시 폴더로 돌린다.
    this.home = this.env.AMOLLA_AGY_HOME || join(homedir(), '.gemini', 'antigravity-cli');
    this.agents = join(this.cwd, '.agents', 'agents');
    mkdirSync(this.agents, { recursive: true });
    // 지난번에 뜬 호스트가 미처 지우지 못한 것부터 지운다. 그 호스트가 적어 둔 시작 시각부터 훑는다.
    this.startedAt = Date.now();
    // 테스트에서는 임시 홈 안에 둔다. 테스트끼리, 그리고 실제 호스트와 섞이지 않게 한다.
    const marker = join(this.env.AMOLLA_AGY_HOME || cacheDir('antigravity'), 'amolla-last-start');
    let last = NaN;
    try {
      last = Number(readFileSync(marker, 'utf8'));
    } catch {}
    if (Number.isFinite(last)) this.#sweep(last);
    try {
      writeFileSync(marker, String(this.startedAt));
    } catch {}
  }

  childEnv(base) {
    const env = { ...base };
    for (const key of DROPPED_ENV) delete env[key];
    env.NO_COLOR = '1';
    return env;
  }

  /** 로그인 상태를 묻는 명령이 없다. 사용량 조회가 되면 로그인된 것이다. */
  async authStatus() {
    const r = await this.exec(['usage'], { timeout: 15_000 });
    if (!r.ok) return { loggedIn: false };
    return { loggedIn: /Limit Remaining/.test(r.stdout), authMethod: 'Google 계정' };
  }

  async models() {
    return MODELS;
  }

  /** 시스템 프롬프트는 도구 없는 에이전트 파일의 본문으로 준다. 내용이 같으면 같은 파일을 다시 쓴다. */
  #agent(system) {
    const name = `amolla-${createHash('sha256').update(system).digest('hex').slice(0, 16)}`;
    const file = join(this.agents, `${name}.md`);
    if (!existsSync(file)) writeFileSync(file, `---\nname: ${name}\ndescription: amolla translation engine. No tools.\ntools: []\nmainAgent: true\nsubagent: false\n---\n\n${system}\n`);
    return name;
  }

  args({ model, system }) {
    return ['--agent', this.#agent(system), '--model', checkModel(model), '--input-format', 'stream-json', '--output-format', 'stream-json', '--disable-slash-commands'];
  }

  write(stdin, userText, onError) {
    stdin.write(`${JSON.stringify({ event: 'user', message: { content: userText } })}\n`, onError);
  }

  read(ev, state) {
    if (ev.event === 'init') return;
    if (ev.event === 'step_update') {
      const s = ev.step_update || {};
      // 도구를 다 뺐는데 모델이 도구를 불렀다. 에이전트 설정이 먹히지 않은 것이므로 바로 끊는다.
      if (s.step_type === 'tool') return { error: `agy tried to call a tool (${s.tool_name}) although the agent has none`, code: 'unsafe_tools' };
      if (s.step_type === 'agent_response' && s.text_delta) return { delta: s.text_delta };
      return;
    }
    if (ev.event !== 'result') return;
    const r = ev.result || {};
    if (r.status !== 'SUCCESS') return { error: r.error || state.note || `agy finished with ${r.status}` };
    const u = r.usage || {};
    return { done: { text: String(r.response ?? ''), usage: { in: u.input_tokens || 0, out: (u.output_tokens || 0) + (u.thinking_tokens || 0), cacheRead: u.cache_read_tokens || 0 } } };
  }

  diagnose(code, stderr) {
    if (/authentication required|not authenticated|sign in/i.test(String(stderr))) return { code: 'auth', detail: String(stderr).split('\n').find((l) => l.trim())?.trim() || 'agy is not logged in' };
  }

  /**
   * amolla가 남긴 대화 파일을 지운다. 번역한 글이 평문으로 들어 있다.
   *
   * 대화 id로 찾지 않는다. 급한 묶음은 두 프로세스에 보내 진 쪽을 바로 끊는데(translate.mjs의 hedge), 그 프로세스가
   * id를 알려 주기 전에 끊기면 지울 것을 알 수 없다(실측: 그렇게 남은 파일에 페이지 글이 들어 있었다).
   * 대신 이 호스트가 뜬 뒤에 바뀐 대화 파일 가운데 amolla의 에이전트 이름이 든 것을 지운다. 그 이름은 amolla만 쓴다.
   * agy는 대화를 프로세스가 끝난 뒤에 늦게 쓰기도 해서 몇 초 뒤에 다시 훑고, 호스트가 그 전에 끝날 때를 대비해
   * 시작 시각을 파일에 적어 두었다가 다음에 뜰 때 그때부터의 파일을 훑는다.
   */
  cleanup() {
    this.#sweep(this.startedAt);
    for (const ms of [1500, 6000]) setTimeout(() => this.#sweep(this.startedAt), ms).unref();
  }

  #sweep(since) {
    const root = join(this.home, 'conversations');
    let names = [];
    try {
      names = readdirSync(root).filter((n) => n.endsWith('.db'));
    } catch {
      return;
    }
    for (const name of names) {
      const conv = name.slice(0, -3);
      try {
        const files = [name, `${name}-wal`].map((n) => join(root, n)).filter(existsSync);
        if (!files.some((f) => statSync(f).mtimeMs >= since - 2000)) continue;
        if (!files.some((f) => OURS.test(readFileSync(f, 'latin1')))) continue;
      } catch {
        continue;
      }
      for (const dir of ['conversations', 'brain', 'annotations', 'implicit']) {
        const d = join(this.home, dir);
        if (!existsSync(d)) continue;
        for (const n of readdirSync(d)) if (n.startsWith(conv)) rmSync(join(d, n), { recursive: true, force: true });
      }
    }
  }

  dispose() {
    super.dispose();
    this.#sweep(this.startedAt);
  }
}
