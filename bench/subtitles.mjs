// 영상 자막 번역이 재생을 따라가는지 잰다. 브라우저 없이, 확장과 같은 요청 계획(extension/yt-cues.js의
// createPlanner)과 같은 호스트 경로(translate, 서비스 백엔드)를 실제 시간으로 돌리면서, 자막마다 번역이
// 그 줄이 화면에 나올 시각보다 먼저 왔는지 본다. 재생은 번역을 켜는 순간 바로 시작한다고 친다(가장 불리한 경우).
//
//   node bench/subtitles.mjs --video NBXu6Z9Fw_M                 영상 처음부터 (자막 번역을 켜 둔 채 영상을 연 경우)
//   node bench/subtitles.mjs --video NBXu6Z9Fw_M --from 120      재생 도중에 켠 경우
//   node bench/subtitles.mjs --video NBXu6Z9Fw_M --seek 30:600   30초 뒤에 10분 지점으로 건너뜀
//   node bench/subtitles.mjs --video NBXu6Z9Fw_M --rate 2 --model haiku --seconds 90
//   node bench/subtitles.mjs --video NBXu6Z9Fw_M --from 200 --until-first [--hedge off]   첫 번역 줄이 오면 끝낸다 (첫 자막까지의 시간만 잴 때)
//
// 자료는 eval/data/subs/<영상 id>.src.json에서 읽는다(eval/subs.mjs 참고). AMOLLA_FAKE=1이면 가짜 번역기로 돈다.
// 브라우저에서 드는 시간 가운데 자막 원본을 받는 시간은 --fetch-ms(기본 500)로 흉내 내고, 그동안 CLI 프로세스를 미리 띄운다. --provider로 서비스를 고른다(기본 claude).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { openBackend } from '../host/providers/index.mjs';
import { configFor, createFakeBackend, translate } from '../host/translate.mjs';

await import('../extension/yt-cues.js');
const C = globalThis.__mgsCues;
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : def;
};
const video = arg('video');
if (!video) throw new Error('--video <영상 id>가 필요하다');
const model = arg('model', 'sonnet');
const rate = Number(arg('rate', 1));
const from = Number(arg('from', 0)) * 1000;
const seconds = Number(arg('seconds', 60));
const fetchMs = Number(arg('fetch-ms', 500));
const aheadMs = Number(arg('ahead', 180)) * 1000;
const seek = arg('seek') ? { at: Number(arg('seek').split(':')[0]) * 1000, to: Number(arg('seek').split(':')[1]) * 1000 } : null;
const hedging = arg('hedge', 'on') !== 'off'; // --hedge off: 급한 묶음을 두 번 보내지 않는다 (비교용)
const SETTLE_MS = 10_000; // 켜거나 건너뛴 뒤 이 시간 안의 지각은 따로 센다

const data = (suffix) => JSON.parse(readFileSync(join(root, 'eval', 'data', 'subs', `${video}.${suffix}.json`), 'utf8'));
const meta = data('meta');
const units = C.buildUnits(C.parseJson3(data('src')));
const plan = C.createPlanner(units, 'ko');

const backend = process.env.AMOLLA_FAKE === '1' ? createFakeBackend() : openBackend(arg('provider', 'claude'));
const request = { model, effort: 'low', target: 'ko', mode: 'subs' };

const t0 = performance.now();
const elapsed = () => performance.now() - t0;
let jumped = false; // 건너뛴 자리의 번역을 요청했는지
/** 건너뛴 직후. 확장은 재생 위치가 멈추길 기다리는 이 동안 번역을 요청하지 않는다. */
const settling = () => Boolean(seek) && !jumped && elapsed() >= seek.at;
const playhead = () => {
  const el = elapsed();
  return seek && el >= seek.at ? seek.to + (el - seek.at) * rate : from + el * rate;
};

const usage = { calls: 0, in: 0, out: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0, retried: 0 };
const batches = [];
let firstReady = null;
let stopped = false;

async function runJob(job) {
  const sentAt = elapsed();
  let firstSeg = null;
  try {
    const res = await translate({
      ...request,
      backend,
      hedge: job.hedge && hedging,
      segments: job.items.map((it) => ({ id: it.sid, text: it.text })),
      context: C.contextFor(meta, job),
      onSegment: (s) => {
        if (s.error) return void plan.miss(s.id);
        if (!plan.settle(s.id, s.text)) return;
        firstSeg ??= elapsed() - sentAt;
        firstReady ??= { ms: Math.round(elapsed()), unit: s.id - 1 };
      },
    });
    plan.finish(job.id, true);
    for (const k of ['in', 'out', 'cacheRead', 'cacheWrite', 'costUsd']) usage[k] += res.usage[k];
    usage.calls += res.usage.calls;
    usage.retried += res.stats.retried;
    batches.push({ at: Math.round(sentAt), units: job.items.length, lead: Math.round(job.lead), warm: res.ms.warm, hedged: Boolean(res.stats.hedged), firstLineMs: Math.round(firstSeg ?? -1), totalMs: Math.round(elapsed() - sentAt), memory: job.memory?.length || 0 });
  } catch (err) {
    plan.finish(job.id, false);
    if (stopped) return; // 측정이 끝나면서 돌던 프로세스를 끊은 것이다
    batches.push({ at: Math.round(sentAt), units: job.items.length, error: String(err.code || err.message) });
    if (err.code !== 'cancelled') console.error('묶음 실패:', err.code, String(err.message).slice(0, 160));
    await sleep(1500);
  }
  pump();
}

function pump() {
  if (stopped || settling()) return;
  for (;;) {
    const job = plan.take(playhead(), aheadMs * rate);
    if (!job) return;
    void runJob(job);
  }
}

// 화면에 나올 차례가 된 줄마다 번역이 와 있었는지 적는다. 확장의 measure()와 같은 기준이다.
const shown = [];
let cur = null;
function watch() {
  const el = elapsed();
  if (settling() && el >= seek.at + C.SEEK_SETTLE_MS) {
    jumped = true;
    plan.jump(playhead());
    pump();
  }
  const i = C.unitAt(units, playhead());
  if (i !== cur?.i) {
    if (cur && !cur.ready && cur.lateMs == null) cur.missed = true;
    cur = null;
    if (i >= 0) {
      cur = { i, at: Math.round(el), sinceJump: Math.round(seek && el >= seek.at ? el - seek.at : el), ready: plan.ready(i), lateMs: null, ahead: plan.aheadMs(playhead()) };
      shown.push(cur);
    }
  } else if (cur && !cur.ready && cur.lateMs == null && plan.ready(i)) cur.lateMs = Math.round(el - cur.at);
}

backend.warm(configFor(request), 2); // 확장은 자막 원본을 받는 동안 프로세스를 미리 띄운다
const watcher = setInterval(watch, 40);
await sleep(fetchMs);
pump();
const pumper = setInterval(pump, 250);
if (process.argv.includes('--until-first')) while (!firstReady && elapsed() < seconds * 1000) await sleep(20);
else await sleep(seconds * 1000 - fetchMs);
stopped = true;
clearInterval(watcher);
clearInterval(pumper);
backend.dispose();

const late = shown.filter((s) => !s.ready);
const settled = shown.filter((s) => s.sinceJump >= SETTLE_MS);
const steady = settled.filter((s) => !s.ready);
const minAhead = Math.min(...settled.map((s) => s.ahead), Infinity);
const summary = {
  video,
  title: meta.title,
  model,
  rate,
  fromSec: from / 1000,
  seek: seek && `${seek.at / 1000}s→${seek.to / 1000}s`,
  seconds,
  backend: backend.name,
  firstTranslationMs: firstReady?.ms ?? null, // 켠 뒤 첫 번역 줄이 도착하기까지
  shown: shown.length,
  readyOnTime: shown.length - late.length,
  late: late.map((s) => ({ unit: s.i, sinceJumpMs: s.sinceJump, lateMs: s.lateMs, missed: Boolean(s.missed) })),
  afterSettling: { shown: settled.length, late: steady.length, minAheadSec: Number.isFinite(minAhead) ? Math.round(minAhead / 1000) : null },
  translatedUnits: plan.doneCount(),
  usage: { ...usage, costUsd: Number(usage.costUsd.toFixed(4)) },
  batches,
};
mkdirSync(join(root, 'bench', 'out'), { recursive: true });
const tag = [video, model, `x${rate}`, from ? `from${from / 1000}` : 'start', seek ? 'seek' : ''].filter(Boolean).join('-');
writeFileSync(join(root, 'bench', 'out', `subtitles-${tag}.json`), `${JSON.stringify({ at: new Date().toISOString(), ...summary, shownLog: shown }, null, 2)}\n`);

console.log(`${video} · ${model} · ${rate}배속 · ${from / 1000}초부터${seek ? ` · ${seek.at / 1000}초 뒤 ${seek.to / 1000}초로 건너뜀` : ''} · ${seconds}초 동안`);
console.log(`  켠 뒤 첫 번역 줄: ${summary.firstTranslationMs} ms`);
console.log(`  화면에 나온 줄 ${shown.length}개 중 제때 준비된 줄 ${summary.readyOnTime}개`);
for (const s of late) console.log(`    늦은 줄 #${s.i}: 켜거나 건너뛴 지 ${(s.sinceJump / 1000).toFixed(1)}초 뒤에 나올 차례였고 ${s.missed ? '끝내 못 맞춤' : `${s.lateMs} ms 늦음`}`);
console.log(`  ${SETTLE_MS / 1000}초가 지난 뒤: ${settled.length}개 중 늦은 줄 ${steady.length}개, 재생 위치보다 최소 ${summary.afterSettling.minAheadSec}초 앞서 번역돼 있었다`);
console.log(`  호출 ${usage.calls}회 · 입력 ${usage.in} + 캐시 읽기 ${usage.cacheRead} + 캐시 쓰기 ${usage.cacheWrite} · 출력 ${usage.out} 토큰 · API 요금 환산 $${summary.usage.costUsd} · 번역한 줄 ${summary.translatedUnits}개 · 재시도 ${usage.retried}`);
console.log(`  묶음(줄 수, 첫 줄까지/전체 ms, *는 두 번 보낸 묶음): ${batches.map((b) => (b.error ? `실패(${b.error})` : `${b.units}줄${b.hedged ? '*' : ''} ${b.firstLineMs}/${b.totalMs}${b.warm ? '' : ' 콜드'}`)).join(', ')}`);
