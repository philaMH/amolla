#!/usr/bin/env node
// 네이티브 메시징 호스트. 브라우저가 이 프로세스를 띄우고 stdio로 메시지를 주고받는다.
// 확장이 연결을 끊으면 stdin이 닫히고, 그때 띄워 둔 claude 프로세스를 모두 정리하고 끝난다.
//
// 확장 → 호스트
//   { type: 'hello' }
//   { type: 'status' }                                    로그인·구독 상태 조회
//   { type: 'warm', model, target, tone?, instructions?, effort?, n? }   다음 요청용 프로세스를 미리 띄움
//   { type: 'translate', id, model, target, tone?, instructions?, polish?, effort?, segments: [{ id, text }], context? }
//   { type: 'cancel', id }
// 호스트 → 확장
//   { type: 'hello', version, promptVersion, backend, claude: { path, version }, langs }
//   { type: 'status', loggedIn, authMethod, subscriptionType, planTier }
//   { type: 'partial', id, sid, text }                    생성 중인 세그먼트의 중간 결과
//   { type: 'seg', id, sid, text?, issue?, error?, draft?, revised? }   완성된 세그먼트. polish가 켜져 있으면
//                                                         draft: true(1차 번역) 뒤에 revised: true(확정본)가 한 번 더 온다
//   { type: 'done', id, usage, stats, ms }
//   { type: 'error', id, code, message }

import { execFile } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { createDecoder, encode } from './protocol.mjs';
import { ClaudePool, findClaude } from './pool.mjs';
import { translateBatch, createFakeBackend } from './translate.mjs';
import { LANGS, PROMPT_VERSION, buildSystemPrompt } from './prompt.mjs';

const HOST_VERSION = '0.1.0';
const MAX_CONCURRENT = 8;
const PARTIAL_INTERVAL_MS = 70;

const logFile = process.env.MERGANSER_LOG;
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

const fake = process.env.MERGANSER_FAKE === '1';
const claudeBin = findClaude();
const backend = fake
  ? createFakeBackend({ delayMs: Number(process.env.MERGANSER_FAKE_DELAY_MS || 4) })
  : new ClaudePool({ claudeBin, log });

const run = (args) =>
  new Promise((resolve) => {
    execFile(claudeBin, args, { env: backend.env || process.env, timeout: 10_000 }, (err, stdout) => resolve(err ? null : String(stdout).trim()));
  });
const claudeVersion = fake ? Promise.resolve('fake') : run(['--version']);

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
      const { usage, stats, ms } = await translateBatch({
        backend,
        model: msg.model,
        effort: msg.effort,
        target: msg.target,
        tone: msg.tone,
        instructions: typeof msg.instructions === 'string' ? msg.instructions : '',
        polish: msg.polish === true,
        segments: msg.segments,
        context: msg.context,
        signal: ctl.signal,
        // 페이지 글이 로그에 남으므로 디버그 모드에서만 기록한다.
        onFlaw: process.env.MERGANSER_DEBUG === '1' ? (f) => log('flaw', f) : undefined,
        onSegment: (seg) => send({ type: 'seg', id: msg.id, sid: seg.id, text: seg.text, issue: seg.issue, error: seg.error, draft: seg.draft, revised: seg.revised }),
        onPartial: (p) => {
          const now = Date.now();
          if (now - lastPartial < PARTIAL_INTERVAL_MS) return;
          lastPartial = now;
          send({ type: 'partial', id: msg.id, sid: p.id, text: p.text });
        },
      });
      log('done', { segments: stats.segments, retryReasons: stats.retryReasons, issues: stats.issues, failed: stats.failed, ms, out: usage.out });
      send({ type: 'done', id: msg.id, usage, stats, ms });
    } catch (err) {
      if (err.code !== 'cancelled') log('translate failed', err.code || '', String(err.message || err));
      send({ type: 'error', id: msg.id, code: err.code || 'host_error', message: String(err.message || err).slice(0, 300) });
    } finally {
      active.delete(msg.id);
    }
  });
}

async function onMessage(msg) {
  switch (msg?.type) {
    case 'hello':
      return send({
        type: 'hello',
        version: HOST_VERSION,
        promptVersion: PROMPT_VERSION,
        backend: fake ? 'fake' : 'claude',
        claude: { path: claudeBin, version: await claudeVersion },
        langs: Object.keys(LANGS),
      });
    case 'status': {
      if (fake) return send({ type: 'status', loggedIn: true, authMethod: 'fake', subscriptionType: 'fake', planTier: 'fake' });
      let s = {};
      try {
        s = JSON.parse((await run(['auth', 'status'])) || '{}');
      } catch {}
      // 이메일과 조직 정보는 확장으로 넘기지 않는다.
      return send({ type: 'status', loggedIn: Boolean(s.loggedIn), authMethod: s.authMethod || null, subscriptionType: s.subscriptionType || null, planTier: s.planTier || null });
    }
    case 'warm':
      if (LANGS[msg.target] && typeof msg.model === 'string') {
        try {
          backend.warm({ model: msg.model, effort: msg.effort, system: buildSystemPrompt(msg.target, { tone: msg.tone, instructions: typeof msg.instructions === 'string' ? msg.instructions : '' }) }, Math.min(Number(msg.n) || 1, 4));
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
  backend.dispose();
  setTimeout(() => process.exit(0), 200).unref();
}

process.stdin.on('data', createDecoder((msg) => void onMessage(msg), (err) => log('bad frame', String(err))));
process.stdin.on('end', shutdown);
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
log(`merganser host ${HOST_VERSION} started`, { backend: fake ? 'fake' : 'claude', claudeBin });
