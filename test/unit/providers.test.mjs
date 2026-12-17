// 서비스 어댑터의 계약 테스트. 가짜 CLI(test/fixtures/providers/stub-cli.mjs)가 녹화해 둔 출력을 흘려 주므로
// 모델도 로그인도 필요 없다. 서비스마다 같은 검사를 돌리고, 그 뒤에 서비스별 검사가 온다.
// 맨 끝의 "실제 ..." 테스트는 그 CLI가 설치돼 있을 때만 돈다(로그인은 없어도 된다).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const tmp = mkdtempSync(join(tmpdir(), 'amolla-providers-'));
process.env.AMOLLA_CACHE = join(tmp, 'cache'); // 어댑터가 쓰는 캐시 파일이 사용자의 캐시 폴더에 섞이지 않게 한다
test.after(() => rmSync(tmp, { recursive: true, force: true }));

const { ClaudePool } = await import('../../host/providers/claude.mjs');
const codex = await import('../../host/providers/codex.mjs');
const gemini = await import('../../host/providers/gemini.mjs');
const { PROVIDERS, createRegistry } = await import('../../host/providers/index.mjs');
const { SegmentParser } = await import('../../host/prompt.mjs');
const { translateBatch } = await import('../../host/translate.mjs');
const { CodexPool } = codex;
const { GeminiPool } = gemini;

const FIX = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'providers');
const STUB = join(FIX, 'stub-cli.mjs');
const SEGMENTS = [
  { id: 1, text: 'Hello <g1>world</g1>' },
  { id: 2, text: 'Run <c1>npm install</c1> first.' },
];
const USER = SEGMENTS.map((s) => `<s id="${s.id}">${s.text}</s>`).join('\n');
const SYSTEM = 'You translate into Korean.\nReply with <t id="N"> elements and "nothing" else.';

/**
 * ok          정상 응답 스트림
 * auth        로그인이 없을 때 그 CLI가 보이는 모습 (가짜 CLI에 줄 환경 변수)
 * start       가짜 CLI가 언제 답하기 시작하는지 (stub-cli.mjs의 STUB_START)
 * argv        호출 인자에 꼭 들어 있어야 하는 것. 도구를 끄는 인자가 빠지면 여기서 걸린다
 * droppedEnv  자식에게 물려주면 안 되는 변수 (구독 대신 API 요금으로 돌게 한다)
 */
const CASES = [
  { name: 'claude', Pool: ClaudePool, model: 'haiku', start: 'line', ok: 'claude-ok.jsonl', auth: { STUB_STREAM: 'claude-auth.jsonl', STUB_EXIT: '1' }, argv: ['-p', '--safe-mode', '--tools', '--system-prompt', SYSTEM], droppedEnv: 'ANTHROPIC_API_KEY' },
  { name: 'codex', Pool: CodexPool, model: 'stub-main', start: 'eof', ok: 'codex-ok.jsonl', auth: { STUB_STREAM: 'codex-unauth.jsonl', STUB_EXIT: '1' }, argv: ['exec', '--json', '--ephemeral', '--ignore-user-config', 'read-only', 'shell_tool', `instructions=${JSON.stringify(SYSTEM)}`, 'web_search="disabled"'], droppedEnv: 'OPENAI_API_KEY' },
  // agy는 로그인이 없으면 JSON 없이 stderr에 authentication required를 남기고 끝난다(문서에 적힌 동작).
  { name: 'gemini', Pool: GeminiPool, model: 'gemini-4-hydrogen-low', start: 'line', ok: 'agy-ok.jsonl', auth: { STUB_STDERR: 'authentication required', STUB_EXIT: '1' }, argv: ['--agent', '--input-format', '--output-format', 'stream-json', '--disable-slash-commands'], droppedEnv: 'GEMINI_API_KEY' },
];

let seq = 0;
function make(c, env = {}, opts = {}) {
  const log = join(tmp, `log-${seq++}.json`);
  const pool = new c.Pool({
    bin: STUB,
    cwd: tmp,
    timeoutMs: 5000,
    env: { ...process.env, STUB_START: c.start, STUB_LOG: log, STUB_VERSION: `${c.name}-stub 1.0`, ...(env.STUB_STREAM ? { STUB_STREAM: join(FIX, env.STUB_STREAM) } : {}), ...Object.fromEntries(Object.entries(env).filter(([k]) => k !== 'STUB_STREAM')) },
    ...opts,
  });
  return { pool, config: { model: c.model, effort: 'low', system: SYSTEM }, seen: () => (existsSync(log) ? JSON.parse(readFileSync(log, 'utf8')) : null) };
}
const gone = async (pool) => {
  for (let i = 0; i < 100 && pool.all.size; i++) await new Promise((r) => setTimeout(r, 20));
  return pool.all.size === 0;
};

for (const c of CASES) {
  test(`${c.name}: 정상 스트림에서 글 조각, 최종 본문, 사용량을 꺼낸다`, async () => {
    const { pool, config, seen } = make(c, { STUB_STREAM: c.ok, [c.droppedEnv]: 'should-not-leak' });
    const deltas = [];
    const r = await pool.run(config, USER, { onDelta: (d) => deltas.push(d) });
    assert.deepEqual(new SegmentParser().push(r.text).done.map((s) => s.id), [1, 2]);
    assert.equal(deltas.join(''), r.text, '조각을 이으면 최종 본문이 된다');
    assert.ok(r.usage.out > 0 && r.usage.in + r.usage.cacheRead + r.usage.cacheWrite > 0, '사용량이 잡힌다');
    assert.ok(Number.isInteger(r.ms.ttft) && r.ms.total >= r.ms.ttft);
    const { argv, stdin, env } = seen();
    for (const want of c.argv) assert.ok(argv.includes(want), `인자에 ${want}가 있어야 한다: ${argv.join(' ').slice(0, 400)}`);
    assert.ok(stdin.includes('npm install'), '번역할 글은 stdin으로 간다');
    assert.equal(env[c.droppedEnv], undefined, `${c.droppedEnv}는 물려주지 않는다`);
    assert.ok(await gone(pool), '끝난 프로세스는 남지 않는다');
    pool.dispose();
  });

  test(`${c.name}: translateBatch가 이 백엔드로 세그먼트를 검증까지 마친다`, async () => {
    const { pool } = make(c, { STUB_STREAM: c.ok });
    const got = [];
    const res = await translateBatch({ backend: pool, model: c.model, effort: 'low', target: 'ko', segments: SEGMENTS, onSegment: (s) => got.push(s) });
    assert.deepEqual(got.map((s) => [s.id, s.issue, s.error]), [[1, undefined, undefined], [2, undefined, undefined]]);
    assert.match(got[1].text, /<c1>npm install<\/c1>/);
    assert.deepEqual([res.stats.retried, res.stats.failed, res.usage.calls], [0, 0, 1]);
    pool.dispose();
  });

  test(`${c.name}: 로그인이 없으면 auth로 실패한다`, async () => {
    const { pool, config } = make(c, c.auth);
    await assert.rejects(pool.run(config, USER), { code: 'auth' });
    pool.dispose();
  });

  test(`${c.name}: 취소하면 cancelled로 끝나고 프로세스를 정리한다`, async () => {
    const { pool, config } = make(c, { STUB_STREAM: c.ok, STUB_DELAY: '300' });
    const ctl = new AbortController();
    const pending = pool.run(config, USER, { signal: ctl.signal });
    setTimeout(() => ctl.abort(), 150);
    await assert.rejects(pending, { code: 'cancelled' });
    assert.ok(await gone(pool));
    pool.dispose();
  });

  test(`${c.name}: 답 없이 죽으면 provider_error, 실행 파일이 없으면 cli_not_found`, async () => {
    const silent = make(c, { STUB_EXIT: '3' });
    await assert.rejects(silent.pool.run(silent.config, USER), { code: 'provider_error' });
    silent.pool.dispose();
    const missing = new c.Pool({ bin: join(tmp, 'no-such-cli'), cwd: tmp, timeoutMs: 3000 });
    await assert.rejects(missing.run({ model: c.model, system: SYSTEM }, USER), { code: 'cli_not_found' });
    missing.dispose();
  });
}

test('claude: 미리 띄워 둔 프로세스를 꺼내 쓰고, 쓴 만큼 다시 채운다', async () => {
  const { pool, config } = make(CASES[0], { STUB_STREAM: 'claude-ok.jsonl' });
  pool.warm(config, 1);
  assert.equal(pool.idle.values().next().value.size, 1);
  const r = await pool.run(config, USER);
  assert.equal(r.warm, true);
  assert.equal(pool.idle.values().next().value.size, 1, '다음 요청용이 다시 떠 있다');
  pool.dispose();
});

test('claude, codex: 연결은 공식 CLI의 로그인 명령에 맡기고, 끝났는지만 본다', async () => {
  for (const [c, argv] of [[CASES[0], ['auth', 'login', '--claudeai']], [CASES[1], ['login']]]) {
    const ok = make(c);
    assert.deepEqual(await ok.pool.login(), { ok: true });
    assert.deepEqual(ok.seen().argv, argv);
    ok.pool.dispose();
    const failed = make(c, { STUB_LOGIN_FAIL: 'Login was cancelled' });
    await assert.rejects(failed.pool.login(), (err) => err.code === 'auth' && /cancelled/.test(err.message));
    failed.pool.dispose();
  }
  assert.equal(typeof new GeminiPool({ bin: STUB }).login, 'undefined', 'agy에는 로그인만 하는 명령이 없다');
});

test('codex: 도구를 걷어 낸 카탈로그를 만들어 넘기고, 도구가 꺼진 것이 확인된 모델만 내놓는다', async () => {
  const { pool, config, seen } = make(CASES[1], { STUB_STREAM: 'codex-ok.jsonl' });
  // stub-legacy는 도구 목록이 보이지 않아 확인할 수 없고, stub-hidden은 codex가 목록에서 숨긴 모델이다.
  assert.deepEqual(await pool.models(), [
    { id: 'stub-main', label: 'Stub Main', default: true },
    { id: 'stub-fast', label: 'Stub Fast', default: false },
  ]);
  assert.deepEqual(await pool.authStatus(), { loggedIn: true, authMethod: 'ChatGPT' });
  await pool.run(config, USER);
  const catalogArg = seen().argv.find((a) => a.startsWith('model_catalog_json='));
  const catalog = JSON.parse(readFileSync(JSON.parse(catalogArg.slice('model_catalog_json='.length)), 'utf8'));
  assert.ok(catalog.models.every((m) => !('tool_mode' in m) && !('multi_agent_version' in m) && m.experimental_supported_tools.length === 0 && m.apply_patch_tool_type === null));
  assert.equal(seen().argv.at(-1), '-', '프롬프트는 stdin으로 준다');
  pool.dispose();
});

test('codex: 도구가 남아 있으면 번역을 보내지 않는다', async () => {
  for (const [tools, why] of [['shell', /still exposes tools.*exec_command/], ['hidden', /does not show the tool list/]]) {
    const { pool, config, seen } = make(CASES[1], { STUB_STREAM: 'codex-ok.jsonl', STUB_TOOLS: tools });
    await assert.rejects(pool.run(config, USER), (err) => err.code === 'unsafe_tools' && why.test(err.message));
    assert.equal(seen(), null, 'codex exec를 띄우지 않았다');
    assert.deepEqual(await pool.models(), []);
    pool.dispose();
  }
});

test('codex: 로그인이 없으면 호출하기 전에 실패하고, API 키 로그인은 과금된다고 알린다', async () => {
  const out = make(CASES[1], { STUB_STREAM: 'codex-ok.jsonl', STUB_LOGIN: 'Not logged in' });
  await assert.rejects(out.pool.run(out.config, USER), { code: 'auth' });
  assert.equal(out.seen(), null, '재접속을 기다리지 않고 바로 실패한다');
  out.pool.dispose();
  const key = make(CASES[1], { STUB_LOGIN: 'Logged in using an API key - sk-proj-***abcd' });
  assert.deepEqual(await key.pool.authStatus(), { loggedIn: true, authMethod: 'API key', metered: true });
  key.pool.dispose();
});

test('codex: 자라는 항목은 늘어난 만큼만 내보내고, 재접속 안내는 실패로 치지 않는다', async () => {
  const { pool, config } = make(CASES[1], { STUB_STREAM: 'codex-growing.jsonl' });
  const deltas = [];
  const r = await pool.run(config, USER, { onDelta: (d) => deltas.push(d) });
  assert.deepEqual(deltas, ['<t id="1">안녕하세요 <g1>wor', 'ld</g1></t>\n<t id="2"><c1>npm', ' install</c1>을 먼저 실행한다.</t>']);
  assert.equal(r.text, deltas.join(''));
  assert.deepEqual(r.usage, { in: 300, out: 60, cacheRead: 1800, cacheWrite: 0, costUsd: 0 });
  pool.dispose();
});

test('codex: 사용 한도 문구는 limit으로 분류한다', async () => {
  const { pool, config } = make(CASES[1], { STUB_STREAM: 'codex-limit.jsonl', STUB_EXIT: '1' });
  await assert.rejects(pool.run(config, USER), { code: 'limit' });
  pool.dispose();
});

test('codex: 모델에게 보이는 도구를 코드 모드 안쪽까지 센다', () => {
  const seen = codex.inspectPrompt([
    { type: 'additional_tools', tools: [{ type: 'namespace', name: 'functions', tools: [{ type: 'custom', name: 'exec', description: 'x\n### `exec_command`\ny\n### `apply_patch`\nz' }, { type: 'function', name: 'wait' }] }, { type: 'namespace', name: 'clock', tools: [{ type: 'function', name: 'sleep' }] }] },
    { type: 'message', role: 'developer', content: [{ text: 'a' }, { text: 'b' }] },
  ]);
  assert.deepEqual(seen.tools, ['functions.exec', 'functions.exec>exec_command', 'functions.exec>apply_patch', 'functions.wait', 'clock.sleep']);
  assert.deepEqual(seen.messages, [{ role: 'developer', text: 'a\nb' }]);
  assert.equal(codex.inspectPrompt([{ type: 'message', role: 'user', content: [] }]).listed, false);
});

test('gemini: 번역 프롬프트는 도구 없는 에이전트 파일로 주고, 전용 폴더에서 돌린다', async () => {
  const { pool, config, seen } = make(CASES[2], { STUB_STREAM: 'agy-ok.jsonl', AMOLLA_AGY_HOME: join(tmp, 'agy-home') });
  assert.notEqual(pool.cwd, tmp, '넘겨준 작업 폴더를 쓰지 않는다');
  const r = await pool.run(config, USER);
  assert.deepEqual(r.usage, { in: 3418, out: 21, cacheRead: 120, cacheWrite: 0, costUsd: 0 }, '생각한 토큰은 출력에 더한다');
  const { argv, stdin } = seen();
  const agent = argv[argv.indexOf('--agent') + 1];
  const file = readFileSync(join(pool.cwd, '.agents', 'agents', `${agent}.md`), 'utf8');
  assert.match(file, /^---\nname: amolla-[0-9a-f]{16}\n[\s\S]*\ntools: \[\]\n[\s\S]*\n---\n/, '도구 목록이 빈 에이전트다');
  assert.ok(file.endsWith(`${SYSTEM}\n`), '본문은 번역 프롬프트 그대로다');
  assert.deepEqual(JSON.parse(stdin.trim()), { event: 'user', message: { content: USER } });
  assert.deepEqual(await pool.models(), gemini.MODELS);
  pool.dispose();
});

test('gemini: 모델이 도구를 부르면 바로 끊고, 한도 문구는 limit으로 분류한다', async () => {
  const tool = make(CASES[2], { STUB_STREAM: 'agy-tool.jsonl', STUB_DELAY: '40' });
  const deltas = [];
  await assert.rejects(tool.pool.run(tool.config, USER, { onDelta: (d) => deltas.push(d) }), (err) => err.code === 'unsafe_tools' && /run_command/.test(err.message));
  assert.deepEqual(deltas, [], '도구를 부른 뒤의 답은 내보내지 않는다');
  tool.pool.dispose();
  const quota = make(CASES[2], { STUB_STREAM: 'agy-quota.jsonl' });
  await assert.rejects(quota.pool.run(quota.config, USER), { code: 'limit' });
  quota.pool.dispose();
});

test('gemini: 로그인 상태는 사용량 조회로 알고, 호출이 남긴 대화 기록은 지운다', async () => {
  const home = join(tmp, 'agy-home-2');
  const convs = join(home, 'conversations');
  mkdirSync(convs, { recursive: true });
  const out = make(CASES[2], { STUB_USAGE_FAIL: 'authentication required' });
  assert.deepEqual(await out.pool.authStatus(), { loggedIn: false });
  out.pool.dispose();
  const { pool, config } = make(CASES[2], { STUB_STREAM: 'agy-ok.jsonl', AMOLLA_AGY_HOME: home });
  assert.deepEqual(await pool.authStatus(), { loggedIn: true, authMethod: 'Google 계정' });

  // amolla의 에이전트 이름이 든 대화만 지운다. id는 보지 않는다(끊긴 호출은 id를 알 수 없다). 사용자가 직접 한 대화는 둔다.
  writeFileSync(join(convs, 'aaaaaaaa-0000-4000-8000-000000000001.db'), 'SQLite... agent amolla-0123456789abcdef ... 번역한 페이지 글');
  writeFileSync(join(convs, 'aaaaaaaa-0000-4000-8000-000000000002.db'), 'SQLite... 본문은 비었고');
  writeFileSync(join(convs, 'aaaaaaaa-0000-4000-8000-000000000002.db-wal'), '아직 합쳐지지 않은 amolla-0123456789abcdef');
  writeFileSync(join(convs, '0badf00d-0000-4000-8000-000000000000.db'), 'SQLite... 사용자의 다른 대화');
  await pool.run(config, USER);
  await gone(pool);
  assert.deepEqual(readdirSync(convs), ['0badf00d-0000-4000-8000-000000000000.db']);
  pool.dispose();
});

test('gemini: 쓰지 않고 끝낸 프로세스가 남긴 대화도 지우고, 호스트가 뜨기 전의 대화는 건드리지 않는다', async () => {
  const home = join(tmp, 'agy-home-3');
  const convs = join(home, 'conversations');
  mkdirSync(convs, { recursive: true });
  const old = join(convs, 'bbbbbbbb-0000-4000-8000-000000000001.db');
  writeFileSync(old, '예전 호스트 때의 amolla-0123456789abcdef');
  utimesSync(old, new Date(Date.now() - 3_600_000), new Date(Date.now() - 3_600_000));
  const { pool, config } = make(CASES[2], { STUB_STREAM: 'agy-ok.jsonl', AMOLLA_AGY_HOME: home });
  pool.warm(config, 1);
  writeFileSync(join(convs, 'bbbbbbbb-0000-4000-8000-000000000002.db'), '미리 띄운 프로세스의 amolla-0123456789abcdef');
  pool.dispose();
  await gone(pool);
  assert.deepEqual(readdirSync(convs), ['bbbbbbbb-0000-4000-8000-000000000001.db'], '이 호스트가 뜬 뒤의 것만 지운다');
  // 다음에 뜬 호스트는 지난 호스트의 시작 시각부터 훑는다. 그 호스트가 끝난 뒤에 늦게 써진 파일을 잡는다.
  writeFileSync(join(convs, 'bbbbbbbb-0000-4000-8000-000000000003.db'), '늦게 써진 amolla-0123456789abcdef');
  const next = make(CASES[2], { AMOLLA_AGY_HOME: home });
  assert.deepEqual(readdirSync(convs), ['bbbbbbbb-0000-4000-8000-000000000001.db']);
  next.pool.dispose();
});

test('서비스 목록: 가짜 모드에서는 모든 서비스가 가짜 번역기로 돌고, 어느 서비스가 번역했는지 표시가 다르다', async () => {
  const registry = createRegistry({ fake: true });
  assert.deepEqual(registry.list().map((p) => [p.id, p.installed]), PROVIDERS.map((p) => [p.id, true]));
  const out = {};
  for (const id of ['claude', 'codex']) {
    await translateBatch({ backend: registry.get(id), model: 'x', target: 'ko', segments: [{ id: 1, text: 'One' }], onSegment: (s) => (out[id] = s.text) });
  }
  assert.deepEqual(out, { claude: '[가] One', codex: '[가:codex] One' });
  assert.throws(() => registry.get('nope'), { code: 'bad_request' });
  // 가짜 ChatGPT는 연결하기 전 상태로 시작한다. 연결하면 모델이 생기고 번역이 된다.
  const chatgpt = registry.get('chatgpt');
  assert.deepEqual([await chatgpt.authStatus(), await chatgpt.models()], [{ loggedIn: false }, []]);
  await assert.rejects(translateBatch({ backend: chatgpt, model: 'x', target: 'ko', segments: [{ id: 1, text: 'One' }], onSegment: () => {} }), { code: 'auth' });
  assert.deepEqual(await chatgpt.login(), { ok: true, plan: true });
  const detail = await registry.describe();
  assert.ok(detail.every((p) => p.version === 'fake' && p.models.some((m) => m.default)), '서비스마다 기본 모델이 있다');
  assert.deepEqual(detail.map((p) => [p.id, Boolean(p.cli), Boolean(p.connect)]), [['claude', true, true], ['chatgpt', false, true], ['codex', true, true], ['gemini', true, false]]);
  assert.match(detail.find((p) => p.id === 'gemini').note, /정지됐다는 신고/);
  registry.dispose();
});

test('서비스 목록: 설치되지 않은 서비스는 cli_not_found로 알린다', async () => {
  const absent = { id: 'absent', label: 'Absent', cli: { name: 'absent', product: 'Absent CLI', login: 'absent login', env: 'AMOLLA_ABSENT' }, find: () => null, create: () => assert.fail('만들면 안 된다') };
  const registry = createRegistry({ modules: [absent] });
  const listed = { id: 'absent', label: 'Absent', cli: absent.cli, connect: null, note: null, installed: false };
  assert.deepEqual(registry.list(), [listed]);
  assert.throws(() => registry.get('absent'), { code: 'cli_not_found' });
  assert.deepEqual(await registry.describe(), [{ ...listed, version: null, models: [] }]);
});

// ---------- 실제 바이너리 (설치돼 있을 때만) ----------

const realCodex = codex.find();
test('실제 codex: 설치된 버전에서 도구가 꺼지는지 바이너리에 물어 확인한다', { skip: realCodex ? false : 'codex CLI가 설치돼 있지 않다' }, async () => {
  const pool = new CodexPool({ bin: realCodex, cwd: tmp });
  const models = await pool.models();
  assert.ok(models.length > 0, `${await pool.version()}에서 확인된 모델이 하나도 없다. host/providers/codex.mjs의 설정을 이 버전에 맞춰야 한다`);
  const verdict = await pool.audit({ model: models[0].id });
  assert.deepEqual(verdict, { ok: true, tools: ['functions.request_user_input'], detail: '' });
  pool.dispose();
});

test('Windows에서는 있는 Path 변수를 고치고 PATH를 따로 만들지 않는다', async () => {
  const { withNodeOnPath } = await import('../../host/providers/cli.mjs');
  const win = withNodeOnPath({ Path: 'C:\\Windows\\system32', USERPROFILE: 'C:\\Users\\a' }, 'C:\\Users\\a\\.local\\bin\\claude.exe', 'win32');
  assert.equal('PATH' in win, false);
  assert.ok(win.Path.endsWith(';C:\\Windows\\system32'));
  assert.equal(win.USERPROFILE, 'C:\\Users\\a');
  const unix = withNodeOnPath({}, '/opt/homebrew/bin/claude', 'linux');
  assert.ok(unix.PATH.endsWith(':/opt/homebrew/bin:/usr/bin:/bin'));
});
