#!/usr/bin/env node
// 계약 테스트용 가짜 CLI. claude, codex, agy 자리에 대신 놓고 녹화해 둔 출력 스트림을 그대로 흘려 준다.
// 모델도 로그인도 없이 어댑터의 인자, stdin, 출력 해석, 취소, 오류 분류를 검사한다.
//
// 환경 변수
//   STUB_STREAM   번역 호출에 흘려 줄 JSONL 파일
//   STUB_START    line: stdin 첫 줄을 받으면 시작하고 stdin이 닫힐 때까지 남는다 (claude와 agy의 stream-json 입력)
//                 eof:  stdin이 닫히면 시작하고 다 흘린 뒤 끝난다 (codex exec -)
//   STUB_DELAY    줄 사이 간격(ms). 기본 2
//   STUB_EXIT     다 흘린 뒤의 종료 코드. 기본 0
//   STUB_STDERR   끝나기 전에 stderr에 쓸 문구 (JSON 없이 stderr와 종료 코드만 남기는 실패)
//   STUB_LOG      받은 argv와 stdin을 JSON으로 적어 둘 파일
//   STUB_LOGIN    codex login status가 낼 문구. 기본 "Logged in using ChatGPT"
//   STUB_LOGIN_FAIL   로그인 명령(claude auth login, codex login)이 실패하며 stderr에 낼 문구. 없으면 성공한다
//   STUB_EARLY    번역 호출에서 stdin을 기다리지 않고 뜨자마자 낼 한 줄 (agy의 init)
//   STUB_USAGE_FAIL   agy usage가 실패하며 stderr에 낼 문구. 없으면 한도 한 줄을 낸다
//   STUB_TOOLS    codex debug prompt-input이 보여 줄 도구 모양: clean(기본) | shell | hidden
import { readFileSync, writeFileSync } from 'node:fs';

const argv = process.argv.slice(2);
const env = process.env;
const say = (text) => process.stdout.write(`${text}\n`);

// ---------- 번역이 아닌 명령 (codex) ----------

const CATALOG = {
  models: [
    { slug: 'stub-main', display_name: 'Stub Main', visibility: 'list', priority: 1, tool_mode: 'code_mode_only', multi_agent_version: 'v2', experimental_supported_tools: ['clock'], apply_patch_tool_type: 'freeform' },
    { slug: 'stub-fast', display_name: 'Stub Fast', visibility: 'list', priority: 4, tool_mode: 'code_mode_only', multi_agent_version: 'v2', experimental_supported_tools: [], apply_patch_tool_type: 'freeform' },
    { slug: 'stub-legacy', display_name: 'Stub Legacy', visibility: 'list', priority: 9, apply_patch_tool_type: 'freeform' },
    { slug: 'stub-hidden', display_name: 'Stub Hidden', visibility: 'hide', priority: 2 },
  ],
};
const FEATURES = ['shell_tool', 'unified_exec', 'view_image', 'apps', 'plugins', 'hooks', 'multi_agent', 'code_mode_host', 'sleep_tool', 'goals', 'image_generation', 'browser_use', 'computer_use', 'tool_suggest', 'incremental_tools'];

const configOf = (key) => {
  const i = argv.findIndex((a, k) => argv[k - 1] === '-c' && a.startsWith(`${key}=`));
  if (i < 0) return undefined;
  const raw = argv[i].slice(key.length + 1);
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
};

/** 실제 codex처럼, 받은 설정에 따라 모델에게 보일 입력을 만든다. 도구를 끄는 설정이 하나라도 빠지면 셸 도구가 남는다. */
function promptInput() {
  const disabled = new Set(argv.filter((a, k) => argv[k - 1] === '--disable'));
  const unknown = [...disabled].find((f) => !FEATURES.includes(f));
  if (unknown) {
    process.stderr.write(`Error: Unknown feature flag: ${unknown}\n`);
    process.exit(1);
  }
  const model = configOf('model');
  const stripped = Boolean(configOf('model_catalog_json'));
  const items = [];
  const legacy = model === 'stub-legacy'; // 도구를 요청의 다른 자리에 실어 보내서 이 출력에 보이지 않는 모델
  if (!legacy && env.STUB_TOOLS !== 'hidden') {
    const tools = [{ type: 'function', name: 'request_user_input', description: 'Plan mode only.' }];
    if (!stripped || !disabled.has('shell_tool') || env.STUB_TOOLS === 'shell') tools.unshift({ type: 'custom', name: 'exec', description: 'Run code.\n\n### `exec_command`\nRuns a shell command.\n\n### `apply_patch`\nEdits files.' });
    items.push({ type: 'additional_tools', role: 'developer', tools: [{ type: 'namespace', name: 'functions', tools }] });
  }
  if (!legacy) items.push({ type: 'message', role: 'developer', content: [{ type: 'input_text', text: configOf('instructions') ?? 'You are Codex, an agent.' }] });
  if (configOf('skills.include_instructions') !== false) items.push({ type: 'message', role: 'developer', content: [{ type: 'input_text', text: '<skills_instructions>...</skills_instructions>' }] });
  items.push({ type: 'message', role: 'user', content: [{ type: 'input_text', text: argv[argv.length - 1] }] });
  say(JSON.stringify(items));
}

/** 로그인 명령. 실제 CLI는 브라우저를 열고 사용자가 마칠 때까지 기다렸다가 끝난다. */
function loginCommand() {
  if (env.STUB_LOG) writeFileSync(env.STUB_LOG, JSON.stringify({ argv, stdin: '', env: {} }));
  say('Opening browser to sign in…');
  setTimeout(() => {
    if (env.STUB_LOGIN_FAIL) process.stderr.write(`${env.STUB_LOGIN_FAIL}\n`);
    process.exit(env.STUB_LOGIN_FAIL ? 1 : 0);
  }, 30);
}

if ((argv[0] === 'auth' && argv[1] === 'login') || (argv[0] === 'login' && argv[1] !== 'status')) loginCommand();
else if (argv[0] === 'usage') {
  // agy usage. 로그인이 없으면 실패한다.
  if (env.STUB_USAGE_FAIL) {
    process.stderr.write(`${env.STUB_USAGE_FAIL}\n`);
    process.exit(1);
  }
  say('Gemini Models\tWeekly Limit Remaining\t97%\t2026-12-13T19:06:44Z');
} else if (argv[0] === '--version') say(env.STUB_VERSION || 'stub-cli 0.0.0');
else if (argv[0] === 'features' && argv[1] === 'list') for (const f of FEATURES) say(`${f.padEnd(40)} stable             true`);
else if (argv[0] === 'debug' && argv[1] === 'models') say(JSON.stringify(CATALOG));
else if (argv[0] === 'debug' && argv[1] === 'prompt-input') promptInput();
else if (argv[0] === 'login' && argv[1] === 'status') say(env.STUB_LOGIN ?? 'Logged in using ChatGPT');
else replay();

// ---------- 번역 호출 ----------

function replay() {
  if (env.STUB_EARLY) say(env.STUB_EARLY);
  const lines = env.STUB_STREAM ? readFileSync(env.STUB_STREAM, 'utf8').split('\n').filter(Boolean) : [];
  const delay = Number(env.STUB_DELAY ?? 2);
  const untilStdinEnds = env.STUB_START === 'line';
  let stdin = '';
  let started = false;
  const start = () => {
    if (started) return;
    started = true;
    if (env.STUB_LOG) writeFileSync(env.STUB_LOG, JSON.stringify({ argv, stdin, env: { GEMINI_SYSTEM_MD: env.GEMINI_SYSTEM_MD, GEMINI_CLI_SYSTEM_SETTINGS_PATH: env.GEMINI_CLI_SYSTEM_SETTINGS_PATH, OPENAI_API_KEY: env.OPENAI_API_KEY, ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY, GEMINI_API_KEY: env.GEMINI_API_KEY } }));
    let i = 0;
    const next = () => {
      if (i >= lines.length) {
        if (env.STUB_STDERR) process.stderr.write(`${env.STUB_STDERR}\n`);
        // 흘릴 것이 하나도 없으면 답 없이 죽는 경우다. 어느 방식이든 바로 끝난다.
        if (!untilStdinEnds || !lines.length) setImmediate(() => process.exit(Number(env.STUB_EXIT ?? 0)));
        return;
      }
      say(lines[i++]);
      setTimeout(next, delay);
    };
    next();
  };
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => {
    stdin += d;
    if (untilStdinEnds && stdin.includes('\n')) start();
  });
  process.stdin.on('end', () => (untilStdinEnds ? process.exit(Number(env.STUB_EXIT ?? 0)) : start()));
  process.on('SIGTERM', () => process.exit(143));
}
