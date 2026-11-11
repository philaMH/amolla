// Sign in with ChatGPT 연결(host/providers/chatgpt.mjs)의 테스트. OpenAI의 인증 서버와 API 자리에 로컬 서버를 놓는다.
// 요청과 응답의 모양은 공식 문서(https://developers.openai.com/siwc/token-sharing-open-source)를 따랐다. 실제 서버를 상대로 돌려 본 것은 아니다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChatGptBackend } from '../../host/providers/chatgpt.mjs';
import { translateBatch } from '../../host/translate.mjs';

const tmp = mkdtempSync(join(tmpdir(), 'amolla-chatgpt-'));
test.after(() => rmSync(tmp, { recursive: true, force: true }));

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const b64 = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
const SCOPES = 'chatgpt.tokens.use.direct email offline_access openid profile resource.invoke';
const SSE_OK = ['<t id="1">안녕하세요 <g1>wor', 'ld</g1></t>\n<t id="2"><c1>npm install</c1>', '을 먼저 실행한다.</t>'];
const SEGMENTS = [
  { id: 1, text: 'Hello <g1>world</g1>' },
  { id: 2, text: 'Run <c1>npm install</c1> first.' },
];

/** OpenAI의 인증 서버와 API를 한 서버로 흉내 낸다. 받은 요청을 적어 두고, 테스트가 응답을 바꿔 끼울 수 있다. */
async function mockOpenAI(t) {
  const m = { tokenRequests: [], responsesRequests: [], revoked: [], modelsCalls: 0, issued: 0, sub: 'user-1', scope: SCOPES, signWith: privateKey, onResponses: null, onRefresh: null, validAccess: null };
  const idToken = (claims) => {
    const head = `${b64({ alg: 'RS256', kid: 'k1', typ: 'JWT' })}.${b64(claims)}`;
    return `${head}.${sign('RSA-SHA256', Buffer.from(head), m.signWith).toString('base64url')}`;
  };
  const tokens = (clientId, nonce) => {
    m.issued += 1;
    m.validAccess = `at-${m.issued}`;
    return {
      access_token: m.validAccess,
      refresh_token: `rt-${m.issued}`,
      id_token: idToken({ iss: m.base, aud: clientId, sub: m.sub, email: 'user@example.com', exp: Math.floor(Date.now() / 1000) + 3600, nonce }),
      token_type: 'Bearer',
      expires_in: 3600,
      scope: m.scope,
    };
  };
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      const url = new URL(req.url, m.base);
      const json = (status, body) => res.writeHead(status, { 'content-type': 'application/json', 'x-request-id': 'req_test' }).end(JSON.stringify(body));
      if (url.pathname === '/.well-known/openid-configuration') return json(200, { issuer: m.base, jwks_uri: `${m.base}/.well-known/jwks.json`, revocation_endpoint: `${m.base}/api/accounts/oauth/revoke` });
      if (url.pathname === '/.well-known/jwks.json') return json(200, { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }] });
      if (url.pathname === '/api/accounts/oauth/token') {
        const form = Object.fromEntries(new URLSearchParams(raw));
        m.tokenRequests.push(form);
        if (form.grant_type === 'refresh_token') {
          const custom = m.onRefresh?.(form);
          if (custom) return json(custom.status, custom.body);
          return json(200, tokens(form.client_id));
        }
        // PKCE: 로그인 주소에 실어 보낸 challenge가 이 verifier에서 나온 것이어야 한다.
        if (createHash('sha256').update(form.code_verifier).digest('base64url') !== m.pending?.code_challenge || form.redirect_uri !== m.pending?.redirect_uri) return json(400, { error: 'invalid_grant' });
        return json(200, tokens(form.client_id, m.pending.nonce));
      }
      if (url.pathname === '/api/accounts/oauth/revoke') {
        m.revoked.push(Object.fromEntries(new URLSearchParams(raw)));
        return res.writeHead(200).end();
      }
      const bearer = (req.headers.authorization || '').replace('Bearer ', '');
      if (url.pathname === '/v1/models') {
        m.modelsCalls += 1;
        if (bearer !== m.validAccess) return json(401, { error: { code: 'invalid_token', message: 'expired' } });
        return json(200, { models: [{ slug: 'gpt-main', display_name: 'GPT Main', visibility: 'list' }, { slug: 'gpt-internal', display_name: 'Internal', visibility: 'hide' }, { slug: 'gpt-fast', display_name: 'GPT Fast', visibility: 'list' }] });
      }
      if (url.pathname === '/v1/responses' && req.method === 'POST') {
        const body = JSON.parse(raw);
        m.responsesRequests.push({ bearer, body });
        if (bearer !== m.validAccess) return json(401, { error: { code: 'invalid_token', message: 'expired' } });
        const custom = m.onResponses?.(body);
        if (custom?.status) return json(custom.status, custom.body);
        const events = custom?.events || [...SSE_OK.map((delta) => ({ type: 'response.output_text.delta', delta })), { type: 'response.completed', response: { usage: { input_tokens: 2100, output_tokens: 60, input_tokens_details: { cached_tokens: 1800 } } } }];
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        let i = 0;
        const next = () => {
          if (i >= events.length) return res.end();
          const ev = events[i++];
          res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
          setTimeout(next, custom?.delay ?? 2);
        };
        return next();
      }
      json(404, { error: { code: 'not_found', message: 'mock: not found' } });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  m.base = `http://127.0.0.1:${server.address().port}`;
  // 테스트가 실패해도 서버가 닫혀야 프로세스가 끝난다.
  t.after(() => new Promise((r) => (server.closeAllConnections?.(), server.close(r))));
  /** 브라우저 노릇. 로그인 주소를 받아 확인하고, 사용자가 허용한 것처럼 콜백을 부른다. */
  m.approve = (extra = {}) => (authorizeUrl) => {
    const q = Object.fromEntries(new URL(authorizeUrl).searchParams);
    m.authorize = q;
    m.pending = q;
    const back = new URL(q.redirect_uri);
    for (const [k, v] of Object.entries({ code: 'code-1', state: q.state, scope: m.scope, ...(q.client_id === 'dynamic_agent_client' ? { client_id: 'oaiapp_test' } : {}), ...extra })) if (v !== null) back.searchParams.set(k, v);
    // 콜백 페이지는 로그인이 끝난 뒤에 온다. 테스트가 기다릴 수 있게 약속을 남긴다.
    m.browsing = fetch(back).then(async (r) => ({ status: r.status, text: await r.text() }), () => null);
    return m.browsing;
  };
  return m;
}

let seq = 0;
const backendFor = (m, opts = {}) => new ChatGptBackend({ dir: join(tmp, `cfg-${seq++}`), authBase: m.base, apiBase: `${m.base}/v1`, timeoutMs: 4000, loginTimeoutMs: 3000, ...opts });
const record = (b) => JSON.parse(readFileSync(b.file, 'utf8'));
const config = { model: 'gpt-main', effort: 'low', system: 'You translate into Korean.' };

test('처음 연결: 동적 등록으로 로그인하고, 토큰을 소유자만 읽는 파일에 둔다', async (t) => {
  const m = await mockOpenAI(t);
  const b = backendFor(m);
  assert.deepEqual(await b.authStatus(), { loggedIn: false });
  assert.deepEqual(await b.models(), [], '연결 전에는 모델을 묻지 않는다');
  assert.deepEqual(await b.login({ onUrl: m.approve() }), { ok: true, plan: true });

  const q = m.authorize;
  assert.equal(q.client_id, 'dynamic_agent_client');
  assert.equal(q.agent_name_hint, 'amolla');
  assert.match(q.ext_agent_host_id, /^urn:uuid:[0-9a-f-]{36}$/);
  assert.match(q.redirect_uri, /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/, 'localhost가 아니라 127.0.0.1이어야 한다');
  assert.deepEqual([q.response_type, q.code_challenge_method, q.resource], ['code', 'S256', `${m.base}/v1`]);
  assert.deepEqual(q.scope.split(' ').sort(), SCOPES.split(' '));
  assert.ok(q.state.length >= 16 && q.nonce.length >= 16 && !('id_token_hint' in q));

  const [exchange] = m.tokenRequests;
  assert.deepEqual([exchange.grant_type, exchange.client_id, exchange.code, exchange.resource], ['authorization_code', 'oaiapp_test', 'code-1', `${m.base}/v1`]);
  assert.ok(!('client_secret' in exchange), '비밀 키 없이 교환한다');
  const page = await m.browsing;
  assert.equal(page.status, 200);
  assert.ok(!/at-1|rt-1/.test(page.text), '콜백 페이지에 토큰이 없다');

  const rec = record(b);
  assert.deepEqual([rec.client_id, rec.subject, rec.email, rec.issuer, rec.access_token, rec.refresh_token, rec.expires_in], ['oaiapp_test', 'user-1', 'user@example.com', m.base, 'at-1', 'rt-1', 3600]);
  assert.equal(rec.ext_agent_host_id, q.ext_agent_host_id);
  assert.deepEqual(rec.scopes, SCOPES.split(' '));
  assert.equal(statSync(b.file).mode & 0o777, 0o600);
  assert.deepEqual(await b.authStatus(), { loggedIn: true, authMethod: 'ChatGPT' });
});

test('다시 연결: 저장한 client_id와 계정 힌트를 쓰고, 다른 계정이나 다른 등록의 답은 받지 않는다', async (t) => {
  const m = await mockOpenAI(t);
  const b = backendFor(m);
  await b.login({ onUrl: m.approve() });
  const first = record(b);

  await b.login({ onUrl: m.approve() });
  assert.equal(m.authorize.client_id, 'oaiapp_test', '발급받은 client_id로 다시 로그인한다');
  assert.ok(!('agent_name_hint' in m.authorize), '앱 이름은 처음 등록할 때만 보낸다');
  assert.deepEqual([m.authorize.id_token_hint, m.authorize.login_hint, m.authorize.ext_agent_host_id], [first.id_token, 'user@example.com', first.ext_agent_host_id]);
  assert.equal(record(b).access_token, 'at-2');

  m.sub = 'someone-else';
  await assert.rejects(b.login({ onUrl: m.approve() }), /different ChatGPT account/);
  assert.equal(record(b).subject, 'user-1', '다른 계정의 토큰으로 덮어쓰지 않는다');
  m.sub = 'user-1';
  await assert.rejects(b.login({ onUrl: m.approve({ client_id: 'oaiapp_other' }) }), /different registration/);
});

test('로그인이 거절되거나 위조된 답이면 연결하지 않는다', async (t) => {
  const m = await mockOpenAI(t);
  const denied = backendFor(m);
  await assert.rejects(denied.login({ onUrl: m.approve({ error: 'access_denied', code: null }) }), { code: 'login_denied' });
  assert.deepEqual(await denied.authStatus(), { loggedIn: false });

  // state가 다른 콜백은 무시하고 기다린다. 그 뒤에 온 올바른 콜백으로 끝난다.
  const patient = backendFor(m);
  const done = patient.login({
    onUrl: async (url) => {
      const redirect = new URL(new URL(url).searchParams.get('redirect_uri'));
      redirect.searchParams.set('code', 'stolen');
      redirect.searchParams.set('state', 'not-ours');
      assert.equal((await fetch(redirect)).status, 400);
      await m.approve()(url);
    },
  });
  assert.deepEqual(await done, { ok: true, plan: true });

  const { privateKey: other } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  m.signWith = other;
  const forged = backendFor(m);
  await assert.rejects(forged.login({ onUrl: m.approve() }), /bad signature/);
  assert.ok(!record(forged).access_token, '서명이 틀리면 토큰을 저장하지 않는다');

  const unregistered = backendFor(m);
  await assert.rejects(unregistered.login({ onUrl: m.approve({ client_id: null }) }), /did not return a client id/);

  const slow = backendFor(m, { loginTimeoutMs: 150 });
  await assert.rejects(slow.login({ onUrl: () => {} }), { code: 'timeout' });
});

test('요금제 사용을 허락받지 못하면 로그인은 남기되 번역은 보내지 않는다', async (t) => {
  const m = await mockOpenAI(t);
  m.scope = 'email offline_access openid profile';
  const b = backendFor(m);
  assert.deepEqual(await b.login({ onUrl: m.approve() }), { ok: true, plan: false });
  assert.deepEqual(await b.authStatus(), { loggedIn: false, reason: 'plan_disabled' });
  await assert.rejects(b.run(config, '<s id="1">Hi</s>'), { code: 'plan_disabled' });
  assert.equal(m.responsesRequests.length, 0);
});

test('모델 목록: 보여 주라고 한 모델만 서버 순서대로 내놓는다', async (t) => {
  const m = await mockOpenAI(t);
  const b = backendFor(m);
  await b.login({ onUrl: m.approve() });
  assert.deepEqual(await b.models(), [{ id: 'gpt-main', label: 'GPT Main', default: true }, { id: 'gpt-fast', label: 'GPT Fast', default: false }]);
  await b.models();
  assert.equal(m.modelsCalls, 1, '팝업을 열 때마다 묻지 않는다');
});

test('번역 호출: 문서가 정한 대로 보내고 조각을 받아 넘긴다', async (t) => {
  const m = await mockOpenAI(t);
  const b = backendFor(m);
  await b.login({ onUrl: m.approve() });
  const deltas = [];
  const r = await b.run(config, '<s id="1">Hi</s>', { onDelta: (d) => deltas.push(d) });
  assert.deepEqual(deltas, SSE_OK);
  assert.equal(r.text, SSE_OK.join(''));
  assert.deepEqual(r.usage, { in: 300, out: 60, cacheRead: 1800, cacheWrite: 0, costUsd: 0 });
  assert.ok(Number.isInteger(r.ms.ttft));
  const [{ bearer, body }] = m.responsesRequests;
  assert.equal(bearer, 'at-1');
  assert.deepEqual(body, { model: 'gpt-main', instructions: config.system, input: [{ role: 'user', content: '<s id="1">Hi</s>' }], store: false, stream: true, reasoning: { effort: 'low' } });
  // 이 경로가 거절하는 항목이 하나도 섞이지 않았는지
  for (const banned of ['temperature', 'max_output_tokens', 'previous_response_id', 'metadata', 'user', 'truncation', 'top_p']) assert.ok(!(banned in body));

  const got = [];
  const res = await translateBatch({ backend: b, model: 'gpt-main', effort: 'low', target: 'ko', segments: SEGMENTS, onSegment: (s) => got.push(s) });
  assert.deepEqual(got.map((s) => [s.id, s.issue, s.error]), [[1, undefined, undefined], [2, undefined, undefined]]);
  assert.deepEqual([res.stats.retried, res.stats.failed], [0, 0]);
});

test('토큰: 거절당하면 갱신해 다시 보내고, 바뀐 갱신 토큰을 저장한다', async (t) => {
  const m = await mockOpenAI(t);
  const b = backendFor(m);
  await b.login({ onUrl: m.approve() });
  m.validAccess = 'rotated-elsewhere'; // 서버가 at-1을 더는 받지 않는다
  const r = await b.run(config, '<s id="1">Hi</s>');
  assert.equal(r.text, SSE_OK.join(''));
  assert.deepEqual(m.responsesRequests.map((x) => x.bearer), ['at-1', 'at-2']);
  const refresh = m.tokenRequests.at(-1);
  assert.deepEqual([refresh.grant_type, refresh.client_id, refresh.refresh_token, refresh.resource], ['refresh_token', 'oaiapp_test', 'rt-1', `${m.base}/v1`]);
  assert.ok(!('scope' in refresh), '범위를 다시 보내지 않아야 받은 허락이 유지된다');
  assert.deepEqual([record(b).access_token, record(b).refresh_token], ['at-2', 'rt-2']);
});

test('토큰: 만료가 가까우면 동시에 온 요청들이 갱신 한 번을 함께 쓴다', async (t) => {
  const m = await mockOpenAI(t);
  const b = backendFor(m);
  await b.login({ onUrl: m.approve() });
  writeFileSync(b.file, JSON.stringify({ ...record(b), saved_at: new Date(Date.now() - 3590_000).toISOString() }));
  const before = m.tokenRequests.length;
  await Promise.all([1, 2, 3].map(() => b.run(config, '<s id="1">Hi</s>')));
  assert.equal(m.tokenRequests.length - before, 1);
  assert.deepEqual(m.responsesRequests.map((x) => x.bearer), ['at-2', 'at-2', 'at-2']);
  assert.ok(!existsSync(`${b.file}.lock`), '잠금 파일을 남기지 않는다');
});

test('토큰: 갱신 토큰이 죽었으면 토큰을 지우고 다시 연결하라고 알리고, 잠깐의 장애에는 지우지 않는다', async (t) => {
  const m = await mockOpenAI(t);
  const b = backendFor(m);
  await b.login({ onUrl: m.approve() });
  m.validAccess = 'gone';
  m.onRefresh = () => ({ status: 503, body: { error: 'temporarily_unavailable' } });
  await assert.rejects(b.run(config, '<s id="1">Hi</s>'), { code: 'overloaded' });
  assert.equal(record(b).refresh_token, 'rt-1', '서버 장애로 토큰을 지우지 않는다');

  m.onRefresh = () => ({ status: 400, body: { error: 'invalid_grant' } });
  await assert.rejects(b.run(config, '<s id="1">Hi</s>'), { code: 'auth' });
  const rec = record(b);
  assert.deepEqual([rec.access_token, rec.refresh_token], [undefined, undefined]);
  assert.deepEqual([rec.client_id, rec.subject], ['oaiapp_test', 'user-1'], '등록은 남겨 다음 로그인에 다시 쓴다');
  assert.deepEqual(await b.authStatus(), { loggedIn: false });
});

test('오류: 한도, 자격 없음, 서버 장애를 확장이 안내할 수 있는 코드로 바꾼다', async (t) => {
  const m = await mockOpenAI(t);
  const b = backendFor(m);
  await b.login({ onUrl: m.approve() });
  const failWith = async (reply, expected) => {
    m.onResponses = () => reply;
    await assert.rejects(b.run(config, '<s id="1">Hi</s>'), expected);
  };
  await failWith({ status: 429, body: { error: { code: 'subscription_sharing_usage_limit_exceeded', message: 'limit' } } }, (e) => e.code === 'limit' && /req_test/.test(e.message));
  await failWith({ status: 403, body: { error: { code: 'subscription_sharing_user_not_eligible', message: 'no' } } }, { code: 'not_eligible' });
  await failWith({ status: 503, body: { detail: 'direct routing is not enabled' } }, (e) => e.code === 'overloaded' && /direct routing/.test(e.message));
  await failWith({ status: 400, body: { error: { code: 'subscription_sharing_unsupported_capability', param: 'tools', message: 'no tools' } } }, { code: 'provider_error' });
  // 스트림이 열린 뒤에 한도에 걸리는 경우
  await failWith({ events: [{ type: 'response.output_text.delta', delta: '<t id="1">안' }, { type: 'response.failed', response: { error: { code: 'subscription_sharing_usage_limit_exceeded', message: 'limit' } } }] }, { code: 'limit' });
  await failWith({ events: [{ type: 'response.output_text.delta', delta: 'x' }, { type: 'response.incomplete', response: { incomplete_details: { reason: 'max_output_tokens' } } }] }, { code: 'provider_error' });
  // response.completed 없이 끝난 스트림은 성공이 아니다
  await failWith({ events: [{ type: 'response.output_text.delta', delta: '<t id="1">안녕</t>' }] }, (e) => e.code === 'provider_error' && /without response\.completed/.test(e.message));
});

test('오류: 생각하는 양 설정을 받지 않는 경로면 그 항목을 빼고 한 번 더 보낸다', async (t) => {
  const m = await mockOpenAI(t);
  const b = backendFor(m);
  await b.login({ onUrl: m.approve() });
  m.onResponses = (body) => (body.reasoning ? { status: 400, body: { error: { code: 'subscription_sharing_unsupported_capability', param: 'reasoning.effort', message: 'unsupported' } } } : null);
  assert.equal((await b.run(config, '<s id="1">Hi</s>')).text, SSE_OK.join(''));
  await b.run(config, '<s id="1">Hi</s>');
  assert.deepEqual(m.responsesRequests.map((x) => 'reasoning' in x.body), [true, false, false], '한 번 거절당한 뒤로는 보내지 않는다');
});

test('취소하면 cancelled로 끝나고, 응답이 없으면 timeout으로 끝난다', async (t) => {
  const m = await mockOpenAI(t);
  const b = backendFor(m, { timeoutMs: 300 });
  await b.login({ onUrl: m.approve() });
  m.onResponses = () => ({ delay: 2000, events: [{ type: 'response.output_text.delta', delta: 'x' }, { type: 'response.completed', response: {} }] });
  const ctl = new AbortController();
  const pending = b.run(config, '<s id="1">Hi</s>', { signal: ctl.signal });
  setTimeout(() => ctl.abort(), 80);
  await assert.rejects(pending, { code: 'cancelled' });
  await assert.rejects(b.run(config, '<s id="1">Hi</s>'), { code: 'timeout' });
});

test('연결 해제: 서버 쪽 세션을 끊고 토큰을 지우되, 등록과 호스트 id는 남긴다', async (t) => {
  const m = await mockOpenAI(t);
  const b = backendFor(m);
  await b.login({ onUrl: m.approve() });
  const before = record(b);
  assert.deepEqual(await b.logout(), { ok: true, revoked: true });
  assert.deepEqual(m.revoked, [{ token: 'rt-1', token_type_hint: 'refresh_token', client_id: 'oaiapp_test' }]);
  const after = record(b);
  assert.deepEqual([after.access_token, after.refresh_token, after.id_token], [undefined, undefined, undefined]);
  assert.deepEqual([after.client_id, after.ext_agent_host_id], [before.client_id, before.ext_agent_host_id]);
  assert.deepEqual(await b.authStatus(), { loggedIn: false });

  // 다시 연결할 때는 같은 등록을 쓰되, 로그아웃했으므로 계정 힌트는 보내지 않는다.
  await b.login({ onUrl: m.approve() });
  assert.equal(m.authorize.client_id, 'oaiapp_test');
  assert.ok(!('id_token_hint' in m.authorize));
});
