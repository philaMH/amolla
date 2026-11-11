#!/usr/bin/env node
// 네이티브 메시징 호스트. 브라우저가 이 프로세스를 띄우고 stdio로 메시지를 주고받는다.
// 확장이 연결을 끊으면 stdin이 닫히고, 그때 띄워 둔 CLI 프로세스를 모두 정리하고 끝난다.
//
// provider는 번역에 쓸 서비스(claude, codex, gemini)다. 빼면 claude로 본다.
//
// 확장 → 호스트
//   { type: 'hello' }
//   { type: 'providers' }                                 서비스마다 CLI 버전과 모델 목록 조회 (팝업용, CLI를 실행한다)
//   { type: 'status', provider? }                         로그인·구독 상태 조회
//   { type: 'login', provider }                           그 서비스의 로그인을 시작한다 (공식 CLI의 로그인 명령, 또는 Sign in with ChatGPT)
//   { type: 'logout', provider }                          연결을 끊는다 (지원하는 서비스만)
//   { type: 'warm', provider?, model, target, tone?, instructions?, effort?, mode?, n? }   다음 요청용 프로세스를 미리 띄움
//   { type: 'translate', id, provider?, model, target, tone?, instructions?, polish?, effort?, mode?, segments: [{ id, text }], context? }
//     mode: 'subs'면 세그먼트를 영상 자막 줄로 보고 자막 프롬프트를 쓴다
//     hedge: true면 급한 묶음이다. 두 프로세스에 보내 먼저 답하는 쪽을 쓴다 (작은 묶음에만)
//   { type: 'cancel', id }
// 호스트 → 확장
//   { type: 'hello', version, promptVersion, subsVersion, fake, providers: [{ id, label, cli, installed }], langs }
//   { type: 'providers', providers: [{ id, label, cli, installed, version, models: [{ id, label, default? }] }] }
//   { type: 'status', provider, loggedIn, authMethod, subscriptionType, planTier, metered, reason }
//   { type: 'login', provider, url }                      확장이 탭으로 열어야 할 로그인 주소 (ChatGPT). CLI 서비스는 CLI가 직접 연다
//   { type: 'login', provider, done: true, ok, plan?, code?, message? }   로그인이 끝났다. 몇 분 걸릴 수 있다
//   { type: 'logout', provider, ok, revoked }
//   { type: 'partial', id, sid, text }                    생성 중인 세그먼트의 중간 결과
//   { type: 'seg', id, sid, text?, issue?, error?, draft?, revised? }   완성된 세그먼트. polish가 켜져 있으면
//                                                         draft: true(1차 번역) 뒤에 revised: true(확정본)가 한 번 더 온다
//   { type: 'done', id, usage, stats, ms }
//   { type: 'error', id, code, message }

import { appendFileSync } from 'node:fs';
import { createDecoder, encode } from './protocol.mjs';
import { createRegistry } from './providers/index.mjs';
import { configFor, translate } from './translate.mjs';
import { LANGS, PROMPT_VERSION, SUBS_VERSION } from './prompt.mjs';

const HOST_VERSION = '0.2.0';
const MAX_CONCURRENT = 8;
const PARTIAL_INTERVAL_MS = 70;

const logFile = process.env.AMOLLA_LOG;
function log(...args) {
  const line = `${new Date().toISOString()} ${args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}\n`;
  process.stderr.write(line);
  if (logFile) {
    try {
      appendFileSync(logFile, line);
    } catch {}
  }
}

function send(msg) {
  try {
    process.stdout.write(encode(msg));
  } catch (err) {
    log('send failed', String(err));
  }
}

// 가짜 번역기는 여기서 고르는 것으로 끝난다. 나머지는 백엔드에 묻는다(version, authStatus, models, warm, run).
const fake = process.env.AMOLLA_FAKE === '1';
const registry = createRegistry({ fake });
const text = (v) => (typeof v === 'string' ? v : '');

const active = new Map(); // 요청 id → AbortController
const waiting = [];
let running = 0;

function schedule(job) {
  waiting.push(job);
  pump();
}
function pump() {
  while (running < MAX_CONCURRENT && waiting.length) {
    const job = waiting.shift();
    running += 1;
    job().finally(() => {
      running -= 1;
      pump();
    });
  }
}

function checkTranslate(msg) {
  if (msg.provider !== undefined && !registry.has(msg.provider)) return `unknown provider: ${msg.provider}`;
  if (!LANGS[msg.target]) return `unsupported target language: ${msg.target}`;
  if (typeof msg.model !== 'string') return 'model is required';
  if (!Array.isArray(msg.segments) || !msg.segments.length) return 'segments must be a non-empty array';
  for (const s of msg.segments) {
    if (!Number.isInteger(s?.id) || typeof s.text !== 'string') return 'each segment needs an integer id and a text string';
  }
  return null;
}

async function onTranslate(msg) {
  const bad = checkTranslate(msg);
  if (bad) return send({ type: 'error', id: msg.id, code: 'bad_request', message: bad });
  const ctl = new AbortController();
  active.set(msg.id, ctl);
  schedule(async () => {
    let lastPartial = 0;
    try {
      const { usage, stats, ms } = await translate({
        backend: registry.get(msg.provider),
        model: msg.model,
        effort: msg.effort,
        target: msg.target,
        tone: msg.tone,
        instructions: text(msg.instructions),
        polish: msg.polish === true,
        mode: msg.mode,
        hedge: msg.hedge === true,
        segments: msg.segments,
        context: msg.context,
        signal: ctl.signal,
        // 페이지 글이 로그에 남으므로 디버그 모드에서만 기록한다.
        onFlaw: process.env.AMOLLA_DEBUG === '1' ? (f) => log('flaw', f) : undefined,
        onSegment: (seg) => send({ type: 'seg', id: msg.id, sid: seg.id, text: seg.text, issue: seg.issue, error: seg.error, draft: seg.draft, revised: seg.revised }),
        onPartial: (p) => {
          const now = Date.now();
          if (now - lastPartial < PARTIAL_INTERVAL_MS) return;
          lastPartial = now;
          send({ type: 'partial', id: msg.id, sid: p.id, text: p.text });
        },
      });
      log('done', { provider: msg.provider, segments: stats.segments, retryReasons: stats.retryReasons, issues: stats.issues, failed: stats.failed, ms, out: usage.out });
      send({ type: 'done', id: msg.id, usage, stats, ms });
    } catch (err) {
      if (err.code !== 'cancelled') log('translate failed', msg.provider || '', err.code || '', String(err.message || err));
      send({ type: 'error', id: msg.id, code: err.code || 'host_error', message: String(err.message || err).slice(0, 300) });
    } finally {
      active.delete(msg.id);
    }
  });
}

async function onStatus(msg) {
  const provider = registry.has(msg.provider) ? msg.provider : undefined;
  let s = {};
  try {
    s = await registry.get(provider).authStatus();
  } catch {} // CLI가 없다. 팝업은 providers의 installed로 안내한다.
  // 이메일과 조직 정보는 확장으로 넘기지 않는다.
  send({ type: 'status', provider: provider || null, loggedIn: Boolean(s.loggedIn), authMethod: s.authMethod || null, subscriptionType: s.subscriptionType || null, planTier: s.planTier || null, metered: s.metered === true, reason: s.reason || null });
}

/** 로그인 주소에는 계정을 가리키는 값이 들어 있을 수 있다. 주소와 토큰은 로그에 남기지 않는다. */
async function onLogin(msg) {
  const provider = msg.provider;
  try {
    const backend = registry.get(provider);
    if (typeof backend.login !== 'function') throw Object.assign(new Error(`${provider} has no sign-in the host can start`), { code: 'bad_request' });
    const result = await backend.login({ onUrl: (url) => send({ type: 'login', provider, url }) });
    log('login done', provider);
    send({ type: 'login', provider, done: true, ok: true, plan: result?.plan !== false });
  } catch (err) {
    log('login failed', provider, err.code || '');
    send({ type: 'login', provider, done: true, ok: false, code: err.code || 'host_error', message: String(err.message || err).slice(0, 300) });
  }
}

async function onLogout(msg) {
  try {
    const result = (await registry.get(msg.provider).logout?.()) || { ok: false };
    send({ type: 'logout', provider: msg.provider, ok: result.ok === true, revoked: result.revoked === true });
  } catch (err) {
    send({ type: 'logout', provider: msg.provider, ok: false, revoked: false });
  }
}

async function onMessage(msg) {
  switch (msg?.type) {
    case 'hello':
      return send({ type: 'hello', version: HOST_VERSION, promptVersion: PROMPT_VERSION, subsVersion: SUBS_VERSION, fake, providers: registry.list(), langs: Object.keys(LANGS) });
    case 'providers':
      return send({ type: 'providers', providers: await registry.describe() });
    case 'status':
      return onStatus(msg);
    case 'login':
      return onLogin(msg);
    case 'logout':
      return onLogout(msg);
    case 'warm':
      if (LANGS[msg.target] && typeof msg.model === 'string') {
        try {
          registry.get(msg.provider).warm(configFor({ ...msg, instructions: text(msg.instructions) }), Math.min(Number(msg.n) || 1, 4));
        } catch (err) {
          log('warm failed', String(err.message || err));
        }
      }
      return;
    case 'translate':
      return onTranslate(msg);
    case 'cancel':
      active.get(msg.id)?.abort();
      return;
    default:
      log('unknown message', msg?.type);
  }
}

function shutdown() {
  for (const ctl of active.values()) ctl.abort();
  registry.dispose();
  setTimeout(() => process.exit(0), 200).unref();
}

process.stdin.on('data', createDecoder((msg) => void onMessage(msg), (err) => log('bad frame', String(err))));
process.stdin.on('end', shutdown);
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
log(`amolla host ${HOST_VERSION} started`, { fake, providers: registry.list().filter((p) => p.installed).map((p) => p.id) });
