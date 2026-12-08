// ChatGPT 구독을 OpenAI의 공식 "Sign in with ChatGPT"로 쓴다. CLI가 필요 없다.
//
// 오픈소스·로컬 앱용 흐름을 문서대로 따른다 (https://developers.openai.com/siwc/token-sharing-open-source).
//
//   로그인   비밀 키가 없는 공개 클라이언트 + PKCE. 처음에는 client_id=dynamic_agent_client로 등록하고, 콜백으로 받은
//            client_id를 저장해 그 계정의 다음 로그인에 다시 쓴다. 콜백은 127.0.0.1의 루프백 주소로만 받을 수 있어서
//            확장이 아니라 이 호스트가 받는다.
//   토큰     ~/.config/amolla/chatgpt.json에 소유자만 읽게(0600) 둔다. 문서가 브라우저 저장소에 두지 말라고 하므로
//            확장으로는 넘기지 않는다. 로그에도 남기지 않는다.
//   호출     POST https://api.openai.com/v1/responses 에 store: false, stream: true로 보낸다. response.completed가
//            와야 성공이다. 에이전트가 아니라 모델 호출이라 끌 도구가 없다.
//
// 미리보기 단계의 기능이고, 로그인한 계정으로 돌려 보지는 못했다. 테스트는 문서의 요청·응답 모양을 흉내 낸 로컬 서버로 한다.

import { execFile } from 'node:child_process';
import { createHash, createPublicKey, randomBytes, randomUUID, verify } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { EFFORTS, ProviderError, checkModel } from './cli.mjs';

export const id = 'chatgpt';
export const label = 'ChatGPT';
export const cli = null; // CLI를 쓰지 않는다
/** 팝업의 연결 버튼. 문구는 OpenAI의 UI 지침이 정한 것이다. */
export const connect = { label: 'Continue with ChatGPT', usage: 'https://chatgpt.com/settings/usage' };

export const find = () => 'builtin';
export const create = (opts) => new ChatGptBackend(opts);

const AUTH = 'https://auth.openai.com';
const API = 'https://api.openai.com/v1';
const APP_NAME = 'amolla'; // 동의 화면에 보이는 앱 이름. 설치마다 같아야 한다.
const SCOPE = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
const PLAN_SCOPE = 'chatgpt.tokens.use.direct'; // 이 범위가 있어야 요금제 사용량으로 모델을 부를 수 있다
const CALLBACK_PATH = '/auth/callback'; // 등록한 뒤로는 포트만 바꿀 수 있다
const PREFERRED_PORT = 1455;
/** 갱신 토큰을 더 쓸 수 없다는 뜻의 오류. 토큰을 지우고 다시 로그인받는다. */
const DEAD_REFRESH = new Set(['invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused']);

const b64url = (buf) => Buffer.from(buf).toString('base64url');
const fromB64url = (s) => Buffer.from(String(s), 'base64url');

export function configDir() {
  if (process.env.AMOLLA_CONFIG) return process.env.AMOLLA_CONFIG;
  if (process.platform === 'win32') return join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'amolla');
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'amolla');
}

/** 사용자의 기본 브라우저로 연다. 확장이 탭을 열어 줄 수 없을 때(스크립트에서 로그인할 때) 쓴다. */
export function openInBrowser(url) {
  // Windows의 start는 셸 내장 명령이라 주소의 &를 따로 해석한다. rundll32는 주소를 그대로 넘긴다.
  if (process.platform === 'win32') execFile('rundll32', ['url.dll,FileProtocolHandler', url], () => {});
  else execFile(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], () => {});
}

const PAGE = (title, body) =>
  `<!doctype html><meta charset="utf-8"><title>amolla</title><body style="font:16px/1.6 -apple-system,BlinkMacSystemFont,sans-serif;max-width:32em;margin:18vh auto;padding:0 1.5em;color:#1f2421"><h1 style="font-size:1.25em">${title}</h1><p>${body}</p></body>`;

/** OpenAI가 돌려준 오류를 확장이 안내할 수 있는 코드로 바꾼다. 요청 id는 문의할 때 필요해서 문구에 남긴다. */
export function mapError(status, payload, requestId) {
  const code = payload?.error?.code || '';
  const text = payload?.error?.message || payload?.detail || `HTTP ${status}`;
  let kind = 'provider_error';
  if (code === 'subscription_sharing_usage_limit_exceeded' || status === 429) kind = 'limit';
  else if (code === 'subscription_sharing_user_not_eligible') kind = 'not_eligible';
  else if (status === 401) kind = 'auth';
  else if (status >= 500) kind = 'overloaded';
  return new ProviderError(kind, `${code ? `${code}: ` : ''}${String(text).slice(0, 200)}${requestId ? ` (request ${requestId})` : ''}`);
}

export class ChatGptBackend {
  name = id;

  /**
   * @param {object} [o]
   * @param {string} [o.dir] 토큰 파일을 둘 폴더
   * @param {string} [o.authBase] @param {string} [o.apiBase] 테스트에서 로컬 서버로 돌릴 때만 바꾼다
   */
  constructor({ dir = configDir(), authBase = process.env.AMOLLA_OPENAI_AUTH || AUTH, apiBase = process.env.AMOLLA_OPENAI_API || API, timeoutMs = 120_000, loginTimeoutMs = 300_000 } = {}) {
    this.file = join(dir, 'chatgpt.json');
    this.dir = dir;
    this.authBase = authBase;
    this.apiBase = apiBase;
    this.timeoutMs = timeoutMs;
    this.loginTimeoutMs = loginTimeoutMs;
    this.sendEffort = true;
    this.running = new Set();
  }

  // ---------- 저장 ----------

  #read() {
    try {
      return JSON.parse(readFileSync(this.file, 'utf8'));
    } catch {
      return {};
    }
  }

  /** 임시 파일에 쓰고 이름을 바꿔서, 쓰다 만 파일이 남지 않게 한다. */
  #write(record) {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  /**
   * 브라우저를 여럿 쓰면 호스트도 여럿 뜬다. 갱신 토큰은 한 번 쓰면 바뀌므로 두 프로세스가 동시에 갱신하면
   * 한쪽이 죽은 토큰을 쓰게 된다. 잠금 파일로 한 번에 하나만 갱신한다.
   */
  async #locked(fn) {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const lock = `${this.file}.lock`;
    for (let waited = 0; ; waited += 50) {
      try {
        closeSync(openSync(lock, 'wx'));
        break;
      } catch {
        // 갱신하다 죽은 프로세스가 남긴 잠금은 30초 뒤에 치운다.
        if (existsSync(lock) && Date.now() - statSync(lock).mtimeMs > 30_000) rmSync(lock, { force: true });
        else if (waited > 20_000) throw new ProviderError('overloaded', 'could not lock the ChatGPT token file');
        else await sleep(50);
      }
    }
    try {
      return await fn();
    } finally {
      rmSync(lock, { force: true });
    }
  }

  // ---------- 인증 서버 ----------

  async #discovery() {
    this.meta ||= await fetch(`${this.authBase}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(15_000) }).then((r) => r.json());
    return this.meta;
  }

  async #form(url, params) {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params), signal: AbortSignal.timeout(30_000) });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: res.status, json, text };
  }

  /** ID 토큰의 서명과 발급자, 대상(발급받은 client_id), 만료, nonce를 확인하고 내용을 돌려준다. */
  async #verifyIdToken(token, { clientId, nonce }) {
    const bad = (why) => new ProviderError('auth', `the ChatGPT ID token was rejected: ${why}`);
    const [h, p, s] = String(token || '').split('.');
    if (!h || !p || !s) throw bad('malformed');
    const header = JSON.parse(fromB64url(h));
    const claims = JSON.parse(fromB64url(p));
    if (header.alg !== 'RS256') throw bad(`unexpected algorithm ${header.alg}`);
    const { jwks_uri: jwksUri } = await this.#discovery();
    const { keys = [] } = await fetch(jwksUri, { signal: AbortSignal.timeout(15_000) }).then((r) => r.json());
    const jwk = keys.find((k) => k.kid === header.kid);
    if (!jwk) throw bad('unknown signing key');
    if (!verify('RSA-SHA256', Buffer.from(`${h}.${p}`), createPublicKey({ key: jwk, format: 'jwk' }), fromB64url(s))) throw bad('bad signature');
    if (claims.iss !== this.authBase) throw bad('wrong issuer');
    if (![].concat(claims.aud).includes(clientId)) throw bad('wrong audience');
    if (!(claims.exp * 1000 > Date.now() - 60_000)) throw bad('expired');
    if (claims.nonce !== nonce) throw bad('nonce mismatch');
    return claims;
  }

  #save(base, tokens, identity = {}) {
    const record = {
      ...base,
      ...identity,
      access_token: tokens.access_token,
      // 갱신할 때마다 새 갱신 토큰이 온다. 접근 토큰, 만료, 범위와 함께 통째로 바꾼다.
      refresh_token: tokens.refresh_token || base.refresh_token,
      id_token: tokens.id_token || base.id_token,
      token_type: tokens.token_type || 'Bearer',
      expires_in: tokens.expires_in || 3600,
      scopes: String(tokens.scope || (base.scopes || []).join(' ')).split(/\s+/).filter(Boolean),
      saved_at: new Date().toISOString(),
    };
    this.#write(record);
    return record;
  }

  /** 쓸 수 없게 된 토큰을 지운다. 등록(client_id)과 호스트 id, 계정 식별은 다음 로그인을 위해 남긴다. */
  #forget({ keepIdToken = true } = {}) {
    const { ext_agent_host_id, client_id, subject, email, issuer, id_token } = this.#read();
    this.#write({ ext_agent_host_id, client_id, subject, email, issuer, ...(keepIdToken && id_token ? { id_token } : {}) });
    this.modelCache = null;
  }

  #expiring(rec) {
    return !rec.access_token || Date.parse(rec.saved_at) + rec.expires_in * 1000 - 60_000 < Date.now();
  }

  /** 쓸 수 있는 접근 토큰. 만료가 가까우면 갱신한다. stale을 주면 그 토큰이 거절당했다는 뜻이라 무조건 갱신한다. */
  async #token({ stale } = {}) {
    const rec = this.#read();
    if (!rec.refresh_token) throw new ProviderError('auth', 'ChatGPT is not connected');
    if (!rec.scopes?.includes(PLAN_SCOPE)) throw new ProviderError('plan_disabled', 'ChatGPT plan usage was not granted to this app');
    if (!stale && !this.#expiring(rec)) return rec.access_token;
    // 같은 프로세스 안의 요청들은 갱신 하나를 함께 기다린다.
    this.refreshing ||= this.#refresh(stale).finally(() => (this.refreshing = null));
    return this.refreshing;
  }

  #refresh(stale) {
    return this.#locked(async () => {
      const rec = this.#read(); // 기다리는 사이에 다른 프로세스가 갱신했을 수 있다
      if (!rec.refresh_token) throw new ProviderError('auth', 'ChatGPT is not connected');
      if (rec.access_token !== stale && !this.#expiring(rec)) return rec.access_token;
      let res;
      try {
        res = await this.#form(`${this.authBase}/api/accounts/oauth/token`, { grant_type: 'refresh_token', client_id: rec.client_id, refresh_token: rec.refresh_token, resource: this.apiBase });
      } catch (err) {
        throw new ProviderError('overloaded', `could not reach OpenAI to refresh the session: ${err.message}`); // 잠깐의 장애로 토큰을 지우지 않는다
      }
      if (res.status === 200 && res.json?.access_token) return this.#save(rec, res.json).access_token;
      const code = res.json?.error?.code || res.json?.error || '';
      if (DEAD_REFRESH.has(code)) {
        this.#forget();
        throw new ProviderError('auth', `the ChatGPT session ended (${code}); connect again`);
      }
      throw new ProviderError(res.status >= 500 ? 'overloaded' : 'provider_error', `token refresh failed: ${code || `HTTP ${res.status}`}`);
    });
  }

  // ---------- 로그인과 로그아웃 ----------

  /**
   * 브라우저에서 로그인하게 하고 콜백을 받아 토큰을 저장한다.
   * @param {{ onUrl?: (url: string) => void }} [o] 열어야 할 주소를 받는 함수. 호스트는 확장에 넘겨 탭으로 열게 한다
   * @returns {Promise<{ ok: true, plan: boolean }>} plan이 false면 로그인은 됐지만 요금제 사용을 허락받지 못한 것이다
   */
  login({ onUrl = openInBrowser } = {}) {
    if (this.pendingLogin) {
      if (this.pendingLogin.url) onUrl(this.pendingLogin.url); // 이미 진행 중이면 같은 시도를 다시 보여 준다
      return this.pendingLogin.done;
    }
    const attempt = {};
    attempt.done = this.#login(onUrl, attempt).finally(() => (this.pendingLogin = null));
    this.pendingLogin = attempt;
    return attempt.done;
  }

  async #login(onUrl, attempt) {
    let saved = this.#read();
    if (!saved.ext_agent_host_id) {
      // 이 컴퓨터를 가리키는 값. 인증에 쓰이는 값은 아니고, 처음 한 번 만들어 계속 쓴다.
      saved = { ...saved, ext_agent_host_id: `urn:uuid:${randomUUID()}` };
      this.#write(saved);
    }
    const registering = !saved.client_id;
    const state = b64url(randomBytes(24));
    const nonce = b64url(randomBytes(24));
    const verifier = b64url(randomBytes(48));

    const server = createServer();
    const listen = (port) =>
      new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => (server.off('error', reject), resolve()));
      });
    await listen(PREFERRED_PORT).catch(() => listen(0)); // 문서의 예시 포트가 쓰이고 있으면 빈 포트로
    const redirectUri = `http://127.0.0.1:${server.address().port}${CALLBACK_PATH}`;

    const q = new URLSearchParams({
      client_id: registering ? 'dynamic_agent_client' : saved.client_id,
      ext_agent_host_id: saved.ext_agent_host_id,
      response_type: 'code',
      redirect_uri: redirectUri,
      scope: SCOPE,
      resource: this.apiBase,
      state,
      nonce,
      code_challenge_method: 'S256',
      code_challenge: b64url(createHash('sha256').update(verifier).digest()),
    });
    if (registering) q.set('agent_name_hint', APP_NAME);
    else if (saved.id_token) {
      // 전에 로그인한 계정을 가리킨다. 계정 고르는 화면을 건너뛴다.
      q.set('id_token_hint', saved.id_token);
      if (saved.email) q.set('login_hint', saved.email);
    }
    attempt.url = `${this.authBase}/api/accounts/authorize?${q}`;

    try {
      const result = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new ProviderError('timeout', 'the ChatGPT sign-in was not completed')), this.loginTimeoutMs);
        attempt.cancel = () => reject(new ProviderError('cancelled', 'cancelled'));
        server.on('request', (req, res) => {
          const url = new URL(req.url, redirectUri);
          // 연결을 남겨 두지 않는다. 이 서버는 곧 닫히고, 다음 시도가 같은 포트를 쓰면 브라우저가 죽은 연결을 다시 쓰려 할 수 있다.
          const page = (status, title, body) => res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', connection: 'close' }).end(PAGE(title, body));
          if (req.method !== 'GET' || url.pathname !== CALLBACK_PATH) return page(404, '없는 주소입니다', '');
          // 이번 시도의 state가 아니면 우리가 연 로그인이 아니다. 무시하고 계속 기다린다.
          if (url.searchParams.get('state') !== state) return page(400, '이 로그인 시도를 확인할 수 없습니다', '확장 팝업에서 다시 연결해 주세요.');
          clearTimeout(timer);
          this.#finishLogin(url.searchParams, { saved, registering, verifier, nonce, redirectUri }).then(
            (out) => {
              page(200, out.plan ? 'ChatGPT가 연결됐습니다' : '로그인은 됐지만 요금제 사용이 허용되지 않았습니다', out.plan ? '이 탭을 닫고 번역하던 페이지로 돌아가세요.' : '확장 팝업에서 다시 연결하면서 ChatGPT 요금제 사용을 허용해 주세요.');
              resolve(out);
            },
            (err) => {
              page(400, 'ChatGPT를 연결하지 못했습니다', '확장 팝업에서 다시 시도해 주세요.');
              reject(err);
            },
          );
        });
      });
      onUrl(attempt.url);
      return await result;
    } finally {
      server.close();
      server.closeAllConnections?.();
    }
  }

  async #finishLogin(params, { saved, registering, verifier, nonce, redirectUri }) {
    const denied = params.get('error');
    if (denied) throw new ProviderError(denied === 'access_denied' ? 'login_denied' : 'auth', `ChatGPT sign-in was not approved (${denied})`);
    const code = params.get('code');
    if (!code) throw new ProviderError('auth', 'the sign-in callback carried no code');
    const returned = params.get('client_id');
    let clientId = saved.client_id;
    if (registering) {
      // 등록이 끝나면 이 계정용 client_id가 콜백에 온다. 그것이 없으면 등록이 덜 된 것이다.
      if (!returned || returned === 'dynamic_agent_client') throw new ProviderError('auth', 'registration did not return a client id');
      clientId = returned;
    } else if (returned && returned !== clientId) throw new ProviderError('auth', 'the sign-in answered for a different registration');

    const res = await this.#form(`${this.authBase}/api/accounts/oauth/token`, { grant_type: 'authorization_code', client_id: clientId, code, code_verifier: verifier, redirect_uri: redirectUri, resource: this.apiBase });
    if (res.status !== 200 || !res.json?.access_token) throw new ProviderError('auth', `the code exchange failed: ${res.json?.error?.code || res.json?.error || `HTTP ${res.status}`}`);
    const claims = await this.#verifyIdToken(res.json.id_token, { clientId, nonce });
    // 저장해 둔 등록은 한 계정에 묶여 있다. 다른 계정으로 로그인한 결과로 덮어쓰지 않는다.
    if (!registering && saved.subject && claims.sub !== saved.subject) throw new ProviderError('auth', 'signed in as a different ChatGPT account than the one connected before');
    const record = this.#save({ ext_agent_host_id: saved.ext_agent_host_id, client_id: clientId }, res.json, { email: claims.email, issuer: claims.iss, subject: claims.sub });
    this.modelCache = null;
    return { ok: true, plan: record.scopes.includes(PLAN_SCOPE) };
  }

  /** 서버 쪽 세션을 끊고 토큰을 지운다. 끊었는지 확인하지 못해도 토큰은 지우고, 그 사실을 revoked로 알린다. */
  async logout() {
    const rec = this.#read();
    let revoked = !rec.refresh_token;
    for (let i = 0; i < 3 && !revoked; i++) {
      try {
        const { revocation_endpoint: endpoint } = await this.#discovery();
        const res = await this.#form(endpoint, { token: rec.refresh_token, token_type_hint: 'refresh_token', client_id: rec.client_id });
        if (res.status === 200) revoked = true;
        else if (res.status < 500) break;
      } catch {}
      if (!revoked) await sleep(300 * (i + 1));
    }
    this.#forget({ keepIdToken: false }); // 로그아웃한 뒤에는 계정 힌트를 보내지 않는다
    return { ok: true, revoked };
  }

  // ---------- 호스트가 묻는 것 ----------

  async version() {
    return 'Sign in with ChatGPT';
  }

  async authStatus() {
    const rec = this.#read();
    if (!rec.refresh_token) return { loggedIn: false };
    if (!rec.scopes?.includes(PLAN_SCOPE)) return { loggedIn: false, reason: 'plan_disabled' };
    return { loggedIn: true, authMethod: 'ChatGPT' };
  }

  /** 로그인한 계정이 쓸 수 있는 모델. 서버가 준 순서 그대로이고 맨 앞이 기본값이다. */
  async models() {
    if (!(await this.authStatus()).loggedIn) return [];
    if (this.modelCache && Date.now() - this.modelCache.at < 300_000) return this.modelCache.list;
    try {
      const res = await this.#call('GET', '/models', null, AbortSignal.timeout(15_000));
      if (!res.ok) return [];
      const { models = [] } = await res.json();
      const list = models.filter((m) => m.visibility === 'list').map((m, i) => ({ id: m.slug, label: m.display_name || m.slug, default: i === 0 }));
      this.modelCache = { at: Date.now(), list };
      return list;
    } catch {
      return [];
    }
  }

  warm() {}

  // ---------- 모델 호출 ----------

  /** 접근 토큰을 붙여 보낸다. 401이면 토큰을 갱신해 한 번 더 보낸다. */
  async #call(method, path, body, signal) {
    let token = await this.#token();
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(`${this.apiBase}${path}`, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal });
      if (res.status !== 401 || attempt > 0) return res;
      await res.body?.cancel();
      token = await this.#token({ stale: token });
    }
  }

  /**
   * @param {{ model: string, effort?: string, system: string }} config
   * @returns {Promise<{ text: string, usage: object, ms: { ttft: number|null, total: number }, warm: boolean }>}
   */
  async run(config, userText, { onDelta = () => {}, signal } = {}) {
    const cancelled = () => new ProviderError('cancelled', 'cancelled');
    if (signal?.aborted) throw cancelled();
    const t0 = performance.now();
    const ctl = new AbortController();
    const onAbort = () => ctl.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => ((timedOut = true), ctl.abort()), this.timeoutMs);
    this.running.add(ctl);
    try {
      // 시스템 역할의 메시지는 거절당한다. 번역 프롬프트는 instructions로 준다.
      const body = { model: checkModel(config.model), instructions: config.system, input: [{ role: 'user', content: userText }], store: false, stream: true };
      if (this.sendEffort && EFFORTS.has(config.effort)) body.reasoning = { effort: config.effort };
      let res = await this.#call('POST', '/responses', body, ctl.signal);
      if (!res.ok) {
        const requestId = res.headers.get('x-request-id');
        const payload = await res.json().catch(() => null);
        // 이 경로가 받지 않는 항목은 error.param으로 알려 준다. 생각하는 양 설정이 걸렸으면 빼고 다시 보낸다.
        const reasoning = body.reasoning && payload?.error?.code === 'subscription_sharing_unsupported_capability' && String(payload.error.param || '').startsWith('reasoning');
        if (!reasoning) throw mapError(res.status, payload, requestId);
        this.sendEffort = false;
        delete body.reasoning;
        res = await this.#call('POST', '/responses', body, ctl.signal);
        if (!res.ok) throw mapError(res.status, await res.json().catch(() => null), res.headers.get('x-request-id'));
      }

      let text = '';
      let ttft = null;
      let usage = null;
      let completed = false;
      const onEvent = (ev) => {
        if (ev.type === 'response.output_text.delta' && ev.delta) {
          if (ttft === null) ttft = Math.round(performance.now() - t0);
          text += ev.delta;
          onDelta(ev.delta);
        } else if (ev.type === 'response.completed') {
          completed = true;
          usage = ev.response?.usage || {};
        } else if (ev.type === 'response.failed') {
          const e = ev.response?.error || {};
          throw mapError(e.code === 'subscription_sharing_usage_unavailable' ? 503 : 400, { error: e });
        } else if (ev.type === 'response.incomplete') {
          throw new ProviderError('provider_error', `the response was cut short (${ev.response?.incomplete_details?.reason || 'unknown reason'})`);
        } else if (ev.type === 'error') {
          throw mapError(400, { error: ev.error || { code: ev.code, message: ev.message } });
        }
      };
      const decoder = new TextDecoder();
      let buf = '';
      for await (const chunk of res.body) {
        buf += decoder.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trimEnd();
          buf = buf.slice(i + 1);
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (!data || data === '[DONE]') continue;
          let ev;
          try {
            ev = JSON.parse(data);
          } catch {
            continue;
          }
          onEvent(ev);
        }
      }
      if (!completed) throw new ProviderError('provider_error', 'the stream ended without response.completed');
      const cached = usage.input_tokens_details?.cached_tokens || 0;
      return {
        text,
        usage: { in: Math.max(0, (usage.input_tokens || 0) - cached), out: usage.output_tokens || 0, cacheRead: cached, cacheWrite: 0, costUsd: 0 },
        ms: { ttft, total: Math.round(performance.now() - t0) },
        warm: false,
      };
    } catch (err) {
      ctl.abort(); // 읽다 만 스트림을 닫는다
      if (signal?.aborted) throw cancelled();
      if (timedOut) throw new ProviderError('timeout', `no result within ${this.timeoutMs} ms`);
      if (err instanceof ProviderError) throw err;
      throw new ProviderError('overloaded', `could not reach OpenAI: ${err.message}`);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      this.running.delete(ctl);
    }
  }

  dispose() {
    for (const ctl of this.running) ctl.abort();
    this.pendingLogin?.cancel?.();
  }
}
