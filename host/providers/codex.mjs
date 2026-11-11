// ChatGPT 구독으로 도는 공식 Codex CLI(`codex exec`).
//
// codex는 셸과 파일 편집 도구를 가진 코딩 에이전트다. 번역할 페이지 글은 믿을 수 없는 입력이라
// 도구를 떼고 돌려야 한다. 0.167.1의 기본 호출에는 도구 19개(exec_command, apply_patch, spawn_agent 등)와
// 에이전트 프롬프트 5만 6천 자가 딸려 가고, 그 안에는 사용자의 개인 스킬 목록도 들어 있다.
// 아래 설정으로 번역 프롬프트 하나와 도구 하나(request_user_input, 대화형에서만 동작)만 남긴다.
//
//   기능 플래그      셸, 이미지 보기, 앱, 플러그인, 훅, 하위 에이전트, 코드 모드를 끈다
//   모델 카탈로그    모델마다 켜지는 도구(코드 모드, apply_patch, 하위 에이전트)를 걷어 낸 사본을 쓴다
//   instructions     에이전트 프롬프트 대신 번역 프롬프트를 넣는다
//   샌드박스         그래도 무언가 실행되면 읽기 전용으로 막는다
//
// 플래그 이름은 codex 버전마다 바뀔 수 있다. 그래서 설정이 실제로 먹혔는지를 audit()이 설치된 바이너리에
// 직접 물어서(`codex debug prompt-input`, 로그인 없이 돈다) 확인하고, 확인되지 않은 모델은 쓰지 않는다.

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CliPool, EFFORTS, ProviderError, cacheDir, checkModel, findBin } from './cli.mjs';

export const id = 'codex';
export const label = 'ChatGPT (Codex CLI)';
export const cli = { name: 'codex', product: 'Codex CLI', login: 'codex login', env: 'AMOLLA_CODEX' };
/** 팝업의 연결 버튼. 누르면 codex가 스스로 OpenAI의 로그인 화면을 연다. */
export const connect = { label: 'Codex CLI 로그인' };

export const find = () => findBin('codex', { override: process.env.AMOLLA_CODEX });
export const create = (opts) => new CodexPool(opts);

/** 끌 기능. 설치된 버전이 아는 이름만 넘긴다(모르는 이름을 주면 codex가 오류로 끝난다). */
const FEATURES_OFF = ['shell_tool', 'unified_exec', 'view_image', 'apps', 'plugins', 'hooks', 'multi_agent', 'code_mode_host', 'sleep_tool', 'goals', 'image_generation', 'browser_use', 'computer_use', 'tool_suggest', 'skill_search'];
/** 남아도 되는 도구. 계획 모드에서 사용자에게 되묻는 도구라 exec에서는 할 수 있는 일이 없다. */
const ALLOWED_TOOLS = new Set(['functions.request_user_input']);

const toml = (s) => JSON.stringify(String(s)).replace(/\u007f/g, '\\u007f');

/** 모델 카탈로그에서 도구를 켜는 항목을 걷어 낸다. */
export function stripCatalog(catalog) {
  return {
    ...catalog,
    models: (catalog.models || []).map((m) => {
      const { tool_mode, multi_agent_version, multi_agent_reasoning_effort, ...rest } = m;
      return { ...rest, experimental_supported_tools: [], apply_patch_tool_type: null, supports_search_tool: false };
    }),
  };
}

/** `codex debug prompt-input`의 출력에서 모델에게 보이는 도구 이름과 메시지를 뽑는다. */
export function inspectPrompt(items) {
  const tools = [];
  const walk = (x, prefix) => {
    if (Array.isArray(x.tools)) return x.tools.forEach((y) => walk(y, x.name ? `${prefix}${x.name}.` : prefix));
    tools.push(`${prefix}${x.name}`);
    // 코드 모드의 exec 도구는 안에서 부를 수 있는 도구를 설명에 적어 둔다.
    for (const m of String(x.description || '').matchAll(/^### `([^`]+)`/gm)) tools.push(`${prefix}${x.name}>${m[1]}`);
  };
  const toolItems = items.filter((it) => it.type === 'additional_tools');
  toolItems.forEach((it) => walk({ tools: it.tools || [] }, ''));
  const messages = items.filter((it) => it.type === 'message').map((it) => ({ role: it.role, text: (it.content || []).map((c) => c.text || '').join('\n') }));
  return { listed: toolItems.length > 0, tools, messages };
}

export class CodexPool extends CliPool {
  name = id;
  audits = new Map();

  constructor({ cwd = cacheDir('codex', 'cwd'), ...rest } = {}) {
    super({ cwd, ...rest });
  }

  childEnv(base) {
    const env = { ...base };
    // 키가 있으면 ChatGPT 로그인 대신 API 요금으로 돈다.
    delete env.OPENAI_API_KEY;
    delete env.CODEX_API_KEY;
    return env;
  }

  async authStatus() {
    const r = await this.exec(['login', 'status']);
    const how = `${r.stdout}\n${r.stderr}`.match(/Logged in using ([^\n]+)/i)?.[1] || '';
    if (!how) return { loggedIn: false };
    if (/chatgpt/i.test(how)) return { loggedIn: true, authMethod: 'ChatGPT' };
    // 키 일부가 출력에 섞여 있을 수 있어서 종류만 넘긴다.
    return { loggedIn: true, authMethod: /api key/i.test(how) ? 'API key' : 'token', metered: true };
  }

  async login() {
    const done = await this.loginWith(['login']);
    this.loggedInAt = 0;
    return done;
  }

  /** 버전, 아는 기능 이름, 도구를 걷어 낸 카탈로그. 처음 한 번만 만든다. 전부 로그인 없이 돈다. */
  #prepare() {
    this.prep ||= (async () => {
      const [version, features, models] = await Promise.all([this.version(), this.exec(['features', 'list']), this.exec(['debug', 'models'])]);
      const known = new Set(features.stdout.split('\n').map((line) => line.trim().split(/\s+/)[0]));
      let catalog = null;
      let list = [];
      try {
        const raw = JSON.parse(models.stdout);
        list = raw.models.filter((m) => m.visibility === 'list').sort((a, b) => (a.priority ?? 99) - (b.priority ?? 99));
        catalog = join(cacheDir('codex'), `catalog-${String(version).replace(/[^\w.-]+/g, '_')}.json`);
        writeFileSync(catalog, JSON.stringify(stripCatalog(raw)));
      } catch {
        catalog = null; // 카탈로그를 못 읽으면 걷어 내지 못한다. audit이 걸러 낸다.
      }
      return { version, off: FEATURES_OFF.filter((f) => known.has(f)), catalog, list };
    })();
    return this.prep;
  }

  /** exec와 audit이 함께 쓰는 설정. 둘이 같아야 audit이 본 것이 실제 호출과 같다. */
  #flags(setup, { model, effort, system }) {
    const flags = setup.off.flatMap((name) => ['--disable', name]);
    const set = (key, value) => flags.push('-c', `${key}=${value}`);
    set('model', toml(checkModel(model)));
    set('instructions', toml(system));
    if (setup.catalog) set('model_catalog_json', toml(setup.catalog));
    set('web_search', toml('disabled'));
    set('skills.include_instructions', 'false');
    set('include_permissions_instructions', 'false');
    set('include_apps_instructions', 'false');
    set('include_collaboration_mode_instructions', 'false');
    set('include_environment_context', 'false');
    set('project_doc_max_bytes', '0');
    if (effort && EFFORTS.has(effort)) set('model_reasoning_effort', toml(effort));
    return flags;
  }

  /**
   * 이 모델로 부를 때 모델에게 보이는 도구와 프롬프트를 설치된 바이너리로 확인한다.
   * @returns {Promise<{ ok: boolean, tools: string[], detail: string }>}
   */
  audit({ model }) {
    if (!this.audits.has(model)) this.audits.set(model, this.#audit(model));
    return this.audits.get(model);
  }

  async #audit(model) {
    const setup = await this.#prepare();
    const probe = { system: 'amolla-audit-system', user: 'amolla-audit-user' };
    // 사용자의 설정(MCP 서버 등)이 섞이지 않게 빈 CODEX_HOME에서 본다. 실제 호출은 --ignore-user-config로 같은 효과를 낸다.
    const env = { ...this.env, CODEX_HOME: cacheDir('codex', 'audit-home') };
    const r = await this.exec(['debug', 'prompt-input', ...this.#flags(setup, { model, system: probe.system }), probe.user], { env });
    let seen;
    try {
      seen = inspectPrompt(JSON.parse(r.stdout));
    } catch {
      return { ok: false, tools: [], detail: `could not inspect what ${setup.version || 'codex'} sends for ${model}: ${(r.stderr || r.stdout).slice(0, 160)}` };
    }
    const extra = seen.tools.filter((t) => !ALLOWED_TOOLS.has(t));
    const developer = seen.messages.filter((m) => m.role === 'developer').map((m) => m.text);
    let detail = '';
    if (!seen.listed) detail = `${setup.version} does not show the tool list for ${model}, so it cannot be checked`;
    else if (extra.length) detail = `${setup.version} still exposes tools to ${model}: ${extra.slice(0, 8).join(', ')}`;
    else if (developer.length !== 1 || developer[0] !== probe.system) detail = `${setup.version} did not replace the agent prompt for ${model}`;
    return { ok: !detail, tools: seen.tools, detail };
  }

  /** 도구가 꺼진 것이 확인된 모델만 내놓는다. 맨 앞(codex가 가장 앞에 두는 모델)이 기본값이다. */
  async models() {
    const { list } = await this.#prepare();
    const checked = await Promise.all(list.map(async (m) => ((await this.audit({ model: m.slug })).ok ? m : null)));
    return checked.filter(Boolean).map((m, i) => ({ id: m.slug, label: m.display_name || m.slug, default: i === 0 }));
  }

  async ready(config) {
    this.setup = await this.#prepare();
    if (!this.setup.version) throw new ProviderError('cli_not_found', `codex CLI not found at ${this.bin}`);
    const verdict = await this.audit(config);
    if (!verdict.ok) throw new ProviderError('unsafe_tools', verdict.detail);
    // 로그인이 없으면 codex가 재접속을 열 번 해 본 뒤에야(실측 16초) 실패한다. 먼저 물어보면 0.1초다.
    if (Date.now() - (this.loggedInAt || 0) < 60_000) return;
    if (!(await this.authStatus()).loggedIn) throw new ProviderError('auth', 'codex is not logged in');
    this.loggedInAt = Date.now();
  }

  args(config) {
    return ['exec', '--json', '--ephemeral', '--skip-git-repo-check', '--ignore-user-config', '--ignore-rules', '--sandbox', 'read-only', ...this.#flags(this.setup, config), '-'];
  }

  read(ev, state) {
    switch (ev.type) {
      case 'item.started':
      case 'item.updated':
      case 'item.completed': {
        const item = ev.item || {};
        if (item.type === 'error') return { note: item.message };
        if (item.type !== 'agent_message' || typeof item.text !== 'string') return;
        // 항목이 자라는 동안에는 늘어난 만큼만 내보낸다. 0.167.1은 완성된 뒤에 한 번만 준다.
        const items = (state.items ||= new Map());
        const before = items.get(item.id);
        items.set(item.id, item.text);
        if (before === undefined) return { delta: items.size > 1 ? `\n${item.text}` : item.text };
        return item.text.startsWith(before) ? { delta: item.text.slice(before.length) } : { delta: `\n${item.text}` };
      }
      case 'error': // 재접속 안내("Reconnecting... 2/5")도 이 형태로 온다. 끝난 것은 turn.failed로 안다.
        return { note: ev.message };
      case 'turn.failed':
        return { error: ev.error?.message || state.note || 'codex turn failed' };
      case 'turn.completed': {
        const u = ev.usage || {};
        const cached = u.cached_input_tokens || 0;
        return { done: { usage: { in: Math.max(0, (u.input_tokens || 0) - cached), out: u.output_tokens || 0, cacheRead: cached, cacheWrite: u.cache_write_input_tokens || 0 } } };
      }
    }
  }
}
