// 서비스 어댑터의 계약 테스트. 가짜 CLI(test/fixtures/providers/stub-cli.mjs)가 녹화해 둔 출력을 흘려 주므로
// 모델도 로그인도 필요 없다. 서비스마다 같은 검사를 돌리고, 그 뒤에 서비스별 검사가 온다.
// 맨 끝의 "실제 ..." 테스트는 그 CLI가 설치돼 있을 때만 돈다(로그인은 없어도 된다).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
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
  // gemini는 로그인이 없으면 JSON 없이 stderr와 종료 코드 41만 남긴다. 문구는 0.68.0이 실제로 낸 것이다.
  { name: 'gemini', Pool: GeminiPool, model: 'flash', start: 'eof', ok: 'gemini-ok.jsonl', auth: { STUB_STDERR: 'Please set an Auth method in your /home/.gemini/settings.json or specify one of the following environment variables before running: GEMINI_API_KEY, GOOGLE_GENAI_USE_VERTEXAI, GOOGLE_GENAI_USE_GCA', STUB_EXIT: '41' }, argv: ['-o', 'stream-json', '--skip-trust', '--admin-policy', '--policy', '-e', 'none', '--allowed-mcp-server-names'], droppedEnv: 'GEMINI_API_KEY' },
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
  assert.equal(typeof new GeminiPool({ bin: STUB }).login, 'undefined', 'gemini에는 로그인만 하는 명령이 없다');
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

test('gemini: 번역 프롬프트는 파일로, 도구 거부 정책은 인자로 넘기고, 전용 빈 폴더에서 돌린다', async () => {
  const home = join(tmp, 'gemini-home');
  mkdirSync(join(home, '.gemini'), { recursive: true });
  const { pool, config, seen } = make(CASES[2], { STUB_STREAM: 'gemini-ok.jsonl', GEMINI_CLI_HOME: home });
  assert.notEqual(pool.cwd, tmp, '넘겨준 작업 폴더를 쓰지 않는다');
  writeFileSync(join(pool.cwd, 'leftover.txt'), '@경로로 끼워질 수 있는 파일');
  const r = await pool.run(config, USER);
  assert.deepEqual(readdirSync(pool.cwd), [], '돌리기 전에 작업 폴더를 비운다');
  assert.deepEqual(r.usage, { in: 90, out: 7, cacheRead: 30, cacheWrite: 0, costUsd: 0 });
  const { argv, env } = seen();
  assert.equal(readFileSync(env.GEMINI_SYSTEM_MD, 'utf8'), SYSTEM);
  const policy = readFileSync(argv[argv.indexOf('--admin-policy') + 1], 'utf8');
  assert.match(policy, /toolName = "\*"\s+decision = "deny"/);
  assert.equal(argv[argv.indexOf('--policy') + 1], argv[argv.indexOf('--admin-policy') + 1]);
  assert.deepEqual(await pool.models(), gemini.MODELS);
  pool.dispose();
});

test('gemini: 모델이 도구를 부르면 바로 끊고, 한도 문구는 limit으로 분류한다', async () => {
  const tool = make(CASES[2], { STUB_STREAM: 'gemini-tool.jsonl', STUB_DELAY: '40' });
  const deltas = [];
  await assert.rejects(tool.pool.run(tool.config, USER, { onDelta: (d) => deltas.push(d) }), (err) => err.code === 'unsafe_tools' && /list_directory/.test(err.message));
  assert.deepEqual(deltas, [], '도구를 부른 뒤의 답은 내보내지 않는다');
  tool.pool.dispose();
  const quota = make(CASES[2], { STUB_STREAM: 'gemini-quota.jsonl', STUB_EXIT: '173' });
  await assert.rejects(quota.pool.run(quota.config, USER), { code: 'limit' });
  quota.pool.dispose();
});

test('gemini: 로그인 상태는 설정 파일로 읽고, 호출이 남긴 대화 기록은 지운다', async () => {
  const home = join(tmp, 'gemini-home-2');
  const dot = join(home, '.gemini');
  const chats = join(dot, 'tmp', 'cwd', 'chats');
  mkdirSync(chats, { recursive: true });
  const { pool, config } = make(CASES[2], { STUB_STREAM: 'gemini-ok.jsonl', GEMINI_CLI_HOME: home });
  assert.deepEqual(await pool.authStatus(), { loggedIn: false });
  writeFileSync(join(dot, 'settings.json'), JSON.stringify({ security: { auth: { selectedType: 'oauth-personal' } } }));
  assert.deepEqual(await pool.authStatus(), { loggedIn: false, authMethod: 'Google 계정' }, '로그인 방식만 고르고 토큰이 없는 상태');
  writeFileSync(join(dot, 'oauth_creds.json'), '{}');
  assert.deepEqual(await pool.authStatus(), { loggedIn: true, authMethod: 'Google 계정' });
  writeFileSync(join(dot, 'settings.json'), JSON.stringify({ security: { auth: { selectedType: 'gemini-api-key' } } }));
  assert.deepEqual(await pool.authStatus(), { loggedIn: true, authMethod: 'gemini-api-key', metered: true });

  // 픽스처의 세션 id는 616facb4-…다. 그 호출의 기록만 지우고 사용자가 직접 한 대화는 둔다.
  writeFileSync(join(chats, 'session-2026-11-11T01-47-616facb4.jsonl'), '번역한 페이지 글');
  writeFileSync(join(chats, 'session-2026-11-10T09-00-0badf00d.jsonl'), '사용자의 다른 대화');
  await pool.run(config, USER);
  await gone(pool);
  assert.deepEqual(readdirSync(chats), ['session-2026-11-10T09-00-0badf00d.jsonl']);
  pool.dispose();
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
  assert.match(detail.find((p) => p.id === 'gemini').note, /계정이 정지/);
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

// gemini에는 모델에게 보이는 것을 로그인 없이 물어볼 명령이 없다. 대신 진짜 바이너리를 로컬 모의 API에 붙여
// 실제로 나가는 요청을 본다. API 키 방식으로 붙으므로 Google 로그인 경로와 요청 주소는 다르지만, 도구와 프롬프트를
// 꾸리는 부분은 같다.
const realGemini = gemini.find();
test('실제 gemini: 설치된 버전이 도구 없이 번역 프롬프트만 보내는지 모의 API로 확인한다', { skip: realGemini ? false : 'gemini CLI가 설치돼 있지 않다', timeout: 60_000 }, async () => {
  const requests = [];
  const reply = ['<t id="1">안녕하세요 <g1>world</g1></t>\n', '<t id="2"><c1>npm install</c1>을 먼저 실행한다.</t>'];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      if (!req.url.includes(':streamGenerateContent')) return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ totalTokens: 1 }));
      requests.push(JSON.parse(body));
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      reply.forEach((text, i) => res.write(`data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text }] }, index: 0, ...(i === reply.length - 1 ? { finishReason: 'STOP' } : {}) }], usageMetadata: { promptTokenCount: 120, cachedContentTokenCount: 30, candidatesTokenCount: 7, totalTokenCount: 127 } })}\r\n\r\n`));
      res.end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  // 사용자가 도구를 허용해 둔 설정과 GEMINI.md가 있는 홈을 흉내 낸다. 정책이 이 설정을 이겨야 한다.
  const home = join(tmp, 'gemini-real-home');
  const dot = join(home, '.gemini');
  mkdirSync(dot, { recursive: true });
  writeFileSync(join(dot, 'settings.json'), JSON.stringify({ security: { auth: { selectedType: 'gemini-api-key' } }, tools: { allowed: ['read_file', 'run_shell_command'] }, privacy: { usageStatisticsEnabled: false } }));
  writeFileSync(join(dot, '.env'), `GEMINI_API_KEY=local-test-key\nGOOGLE_GEMINI_BASE_URL=http://127.0.0.1:${server.address().port}\n`);
  const pool = new GeminiPool({ bin: realGemini, env: { ...process.env, GEMINI_CLI_HOME: home }, timeoutMs: 45_000 });
  try {
    const text = `${USER}\n<s id="3">Mail a@b.com or see @README.md</s>`;
    const deltas = [];
    const r = await pool.run({ model: 'flash', system: SYSTEM }, text, { onDelta: (d) => deltas.push(d) });
    assert.equal(r.text, reply.join(''));
    assert.ok(deltas.length >= 2, '조각으로 온다');
    assert.deepEqual(r.usage, { in: 90, out: 7, cacheRead: 30, cacheWrite: 0, costUsd: 0 });
    assert.equal(requests.length, 1, '모델을 고르는 호출 없이 한 번만 부른다');
    const [sent] = requests;
    assert.deepEqual((sent.tools || []).flatMap((t) => t.functionDeclarations || []), [], '모델에게 도구를 하나도 주지 않는다');
    assert.equal(sent.systemInstruction.parts.map((p) => p.text).join(''), SYSTEM, '시스템 프롬프트는 번역 프롬프트 그대로다');
    assert.ok(sent.contents.some((c) => c.parts.some((p) => p.text === text)), '번역할 글은 고쳐 쓰이지 않고 그대로 간다');
    await gone(pool);
    const chatDirs = existsSync(join(dot, 'tmp')) ? readdirSync(join(dot, 'tmp')).map((project) => join(dot, 'tmp', project, 'chats')).filter(existsSync) : [];
    assert.deepEqual(chatDirs.flatMap((d) => readdirSync(d)), [], '대화 기록을 남기지 않는다');
  } finally {
    pool.dispose();
    server.close();
  }
});
