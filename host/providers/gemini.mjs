// Google 계정 로그인으로 도는 공식 Gemini CLI(`gemini -o stream-json`).
//
// gemini도 파일과 셸 도구를 가진 에이전트다. 아래는 0.68.0 바이너리를 로컬 모의 API에 붙여 요청을 들여다보고 확인한 것이다.
//
//   - 기본 헤드리스 호출은 모델에게 list_directory, read_file, grep_search, glob, google_web_search 등을 주고,
//     읽기 도구는 확인 없이 실행된다.
//   - 모든 도구를 거부하는 정책 파일을 주면 요청의 도구 목록이 비고, 모델이 그래도 부르면 없는 도구로 거절된다.
//     --admin-policy는 사용자의 tools.allowed와 사용자 정책보다 우선한다. 시스템 정책이 깔린 컴퓨터에서는 --admin-policy가
//     무시되므로 --policy로도 같은 파일을 준다.
//   - 확장은 -e none으로, MCP 서버는 --allowed-mcp-server-names에 없는 이름을 주어 띄우지 않는다.
//   - GEMINI_SYSTEM_MD가 가리키는 파일이 에이전트 프롬프트를 통째로 대신한다.
//   - 입력이 "/"로 시작하면 슬래시 명령으로 실행된다. "@경로"가 작업 폴더 안의 파일을 가리키면 도구를 꺼도 그 파일이
//     프롬프트에 끼워지고 본문의 "@"가 고쳐 써진다. 그래서 늘 비어 있는 전용 폴더에서 돌린다.
//   - 로그인 문제로 일찍 죽을 때는 JSON 없이 stderr와 종료 코드(41)만 남긴다.
//
// 끄지 못하는 것: 사용자의 ~/.gemini/GEMINI.md는 시스템 프롬프트 뒤에 붙고, 사용자가 설정해 둔 훅은 돈다. 둘 다 사용자가
// 직접 써 둔 것이다. 생각하는 양(thinking)을 줄이는 인자도 없어서 effort 설정은 쓰지 않는다.
// gemini는 호출마다 대화 기록을 ~/.gemini/tmp 아래에 평문으로 남긴다. 끄는 설정이 없어서 호출이 끝나면 그 파일을 지운다.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CliPool, cacheDir, checkModel, findBin } from './cli.mjs';

export const id = 'gemini';
export const label = 'Gemini';
export const cli = { name: 'gemini', product: 'Gemini CLI', login: 'gemini', env: 'AMOLLA_GEMINI' };
/** 로그인만 하는 명령이 없어서(대화형으로 처음 띄울 때 로그인한다) 연결 버튼을 두지 않는다. */
export const connect = null;
/**
 * 팝업에서 이 서비스를 골랐을 때 보여 주는 주의. Google은 Gemini CLI를 헤드리스로 쓰는 것이 정당한 사용이라고 했지만,
 * 그렇게만 쓰다가 계정이 정지됐다는 보고가 여럿 있고(google-gemini/gemini-cli#20813) 두 번째 적발은 영구 정지라고 한다.
 */
export const note = 'Gemini CLI를 자동으로 호출하다 계정이 정지됐다는 보고가 있습니다. 중요한 Google 계정이면 API 키 사용을 권합니다.';

/** CLI가 그때의 실제 모델로 풀어 주는 별칭. auto는 모델을 고르는 호출이 한 번 더 나가서 뺐다. */
export const MODELS = [
  { id: 'flash', label: 'Flash', default: true },
  { id: 'flash-lite', label: 'Flash-Lite' },
  { id: 'pro', label: 'Pro' },
];

export const find = () => findBin('gemini', { override: process.env.AMOLLA_GEMINI });
export const create = (opts) => new GeminiPool(opts);

const DENY_ALL = `# amolla가 만든 파일. 번역에는 도구가 필요 없다.
[[rule]]
toolName = "*"
decision = "deny"
priority = 999
`;

/** 로그인 방식을 설정 대신 정하거나 요청을 다른 곳으로 돌리는 변수. 구독 대신 API 요금으로 돌게 할 수 있다. */
const DROPPED_ENV = ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_USE_VERTEXAI', 'GOOGLE_GEMINI_BASE_URL', 'GEMINI_MODEL', 'GEMINI_SYSTEM_MD', 'GEMINI_WRITE_SYSTEM_MD', 'GEMINI_CLI_SYSTEM_SETTINGS_PATH', 'GEMINI_CLI_SYSTEM_DEFAULTS_PATH', 'GEMINI_CLI_EXP_AGENT'];

function emptyDir(dir) {
  for (const name of readdirSync(dir)) rmSync(join(dir, name), { recursive: true, force: true });
}

/** API 오류 때 gemini가 남긴 보고서(프롬프트 전문이 들어 있다)를 지운다. */
function sweepReports(dir) {
  try {
    for (const name of readdirSync(dir)) if (name.startsWith('gemini-client-error-')) rmSync(join(dir, name), { force: true });
  } catch {}
}

export class GeminiPool extends CliPool {
  name = id;

  /** 작업 폴더는 고를 수 없다. 비어 있어야 해서 전용 폴더만 쓴다. */
  constructor({ cwd, ...rest } = {}) {
    super({ ...rest, cwd: cacheDir('gemini', 'cwd') });
    this.home = join(this.env.GEMINI_CLI_HOME || homedir(), '.gemini');
    this.policy = join(cacheDir('gemini'), 'deny-all.toml');
    writeFileSync(this.policy, DENY_ALL);
    sweepReports(this.env.TMPDIR);
  }

  childEnv(base) {
    const env = { ...base };
    for (const key of DROPPED_ENV) delete env[key];
    // 로그인이 없을 때 브라우저를 열겠냐고 stdin에 묻지 않게 한다(그 답으로 번역할 글을 읽어 버린다).
    env.NO_BROWSER = 'true';
    env.NO_COLOR = '1';
    // API 오류가 나면 gemini가 프롬프트 전문이 든 보고서를 임시 폴더에 쓴다. 우리 폴더로 받아서 지운다.
    env.TMPDIR = cacheDir('gemini', 'tmp');
    return env;
  }

  /** 로그인 상태를 묻는 명령이 없어서 gemini가 남긴 파일을 본다. 토큰이 아직 유효한지는 불러 봐야 안다. */
  async authStatus() {
    let type;
    try {
      type = JSON.parse(readFileSync(join(this.home, 'settings.json'), 'utf8'))?.security?.auth?.selectedType;
    } catch {}
    if (!type) return { loggedIn: false };
    if (type === 'oauth-personal') return { loggedIn: existsSync(join(this.home, 'oauth_creds.json')) || this.env.GEMINI_FORCE_ENCRYPTED_FILE_STORAGE === 'true', authMethod: 'Google 계정' };
    // API 키나 Vertex로 설정해 둔 경우. 그대로 돌지만 구독이 아니라 쓴 만큼 요금이 나간다.
    return { loggedIn: true, authMethod: type, metered: true };
  }

  async models() {
    return MODELS;
  }

  async ready() {
    emptyDir(this.cwd);
  }

  args({ model }) {
    return ['-m', checkModel(model), '-o', 'stream-json', '--skip-trust', '--admin-policy', this.policy, '--policy', this.policy, '-e', 'none', '--allowed-mcp-server-names', 'amolla-none'];
  }

  /** 시스템 프롬프트는 파일로만 줄 수 있다. 내용이 같으면 같은 파일을 다시 쓴다. */
  spawnEnv({ system }) {
    const file = join(cacheDir('gemini'), `system-${createHash('sha256').update(system).digest('hex').slice(0, 16)}.md`);
    if (!existsSync(file)) writeFileSync(file, system);
    return { GEMINI_SYSTEM_MD: file };
  }

  write(stdin, userText) {
    // gemini는 0.5초 안에 stdin이 오지 않으면 입력이 없다고 본다. 띄우자마자 쓰고 닫는다.
    stdin.end(userText.startsWith('/') ? `\n${userText}` : userText);
  }

  read(ev, state) {
    switch (ev.type) {
      case 'init':
        state.sessionId = ev.session_id;
        return;
      case 'message':
        if (ev.role !== 'assistant' || typeof ev.content !== 'string' || !ev.content) return;
        // 조각(delta)으로 오는 것이 보통이다. 조각 없이 완성본만 오면 그것을 쓴다.
        return ev.delta || !state.text ? { delta: ev.content } : undefined;
      case 'tool_use': // 도구를 다 껐는데 모델이 도구를 불렀다. 정책이 먹히지 않은 것이므로 바로 끊는다.
        return { error: `gemini tried to call a tool (${ev.tool_name}) although every tool is denied`, code: 'unsafe_tools' };
      case 'error':
        return { note: ev.message };
      case 'result': {
        if (ev.status !== 'success') return { error: ev.error?.message || state.note || 'gemini returned no text' };
        const s = ev.stats || {};
        const cached = s.cached || 0;
        return { done: { usage: { in: s.input ?? Math.max(0, (s.input_tokens || 0) - cached), out: s.output_tokens || 0, cacheRead: cached } } };
      }
    }
  }

  diagnose(code, stderr) {
    if (code !== 41) return;
    const line = String(stderr).split('\n').find((l) => l.trim()) || 'gemini is not logged in';
    return { code: 'auth', detail: line.trim() };
  }

  /** 이 호출이 남긴 대화 기록(~/.gemini/tmp/<프로젝트>/chats/session-<시각>-<세션 id 앞 8자>.jsonl)을 지운다. */
  cleanup(state) {
    const id8 = String(state.sessionId || '').slice(0, 8);
    if (!/^[0-9a-f]{8}$/.test(id8)) return;
    const root = join(this.home, 'tmp');
    for (const project of existsSync(root) ? readdirSync(root) : []) {
      const chats = join(root, project, 'chats');
      if (!existsSync(chats)) continue;
      for (const file of readdirSync(chats)) if (/^session-.*\.jsonl?$/.test(file) && file.includes(`-${id8}.`)) rmSync(join(chats, file), { force: true });
    }
  }

  dispose() {
    super.dispose();
    sweepReports(this.env.TMPDIR);
  }
}
