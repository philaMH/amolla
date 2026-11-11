// 영상 자막 번역을 평가한다. 같은 영상의 자막을 여러 방식으로 만들고, 40초쯤 되는 구간마다
// 다른 모델(Opus)에게 어느 쪽 자막을 내보낼지 가려서(A/B 자리를 뒤바꿔 두 번) 묻는다.
//
//   node eval/subs.mjs translate --video NBXu6Z9Fw_M --variants subs:sonnet,cue:sonnet
//   node eval/subs.mjs judge --video NBXu6Z9Fw_M --base yt --variants subs-sonnet
//   node eval/subs.mjs speed --video NBXu6Z9Fw_M --variants yt,cue-sonnet,subs-sonnet
//   node eval/subs.mjs show --video NBXu6Z9Fw_M --from 60 --variants yt,subs-sonnet
//   node eval/subs.mjs translate --provider codex --video NBXu6Z9Fw_M --variants subs:gpt-6.1-sol   다른 서비스로 번역 (채점은 Claude)
//
// 방식
//   subs:모델   제품과 같은 경로. 문장 단위로 다시 끊고(extension/yt-cues.js) 자막 프롬프트로 번역한다.
//   cue:모델    대조군. 자막 큐를 받은 그대로 한 줄씩, 페이지 번역 프롬프트로 번역한다.
//   yt          YouTube의 자동 번역 자막(tlang=ko). 번역하지 않고 파일에서 읽는다.
//
// 자료는 eval/data/subs/<영상 id>.src.json(번역할 트랙의 json3), .yt-ko.json(자동 번역 트랙), .meta.json(제목, 채널)에 둔다.
// YouTube는 토큰 없는 자막 요청에 빈 응답을 주므로, 브라우저 개발자 도구의 네트워크 탭에서 timedtext 응답을 저장해 넣는다.
// 한계: 채점자도 언어 모델이다. 최종 판단은 show로 자막을 직접 읽고 한다.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openBackend } from '../host/providers/index.mjs';
import { translateBatch } from '../host/translate.mjs';
import { errorCount, judgeAB, tally } from './judge.mjs';

await import('../extension/yt-cues.js');
const C = globalThis.__mgsCues;

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = join(here, 'data', 'subs');
const outDir = join(here, 'out', 'subs');
mkdirSync(outDir, { recursive: true });

const [command, ...rest] = process.argv.slice(2);
const arg = (name, def) => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? rest[i + 1] : def;
};
const video = arg('video');
const minutes = Number(arg('minutes', 5.5)); // 영상 앞쪽 몇 분을 볼지
const limitMs = minutes * 60_000;
const nameOf = (spec) => spec.replace(/:/g, '-');
const fileOf = (name) => join(outDir, `${video}.${name}.json`);
const read = (suffix) => JSON.parse(readFileSync(join(dataDir, `${video}.${suffix}.json`), 'utf8'));
const clock = (ms) => `${String(Math.floor(ms / 60_000)).padStart(2, '0')}:${(Math.floor(ms / 100) % 600 / 10).toFixed(1).padStart(4, '0')}`;
/** 번역할 트랙을 제품과 같은 방법으로 문장 단위로 다시 끊은 것 */
const sourceUnits = () => C.buildUnits(C.parseJson3(read('src')));
/** json3의 큐를 받은 그대로 읽는다. 자동 생성 자막이면 화면에 굴러가는 줄 단위다(aAppend는 줄바꿈만 든 이벤트). */
const rawCues = (data) =>
  (data.events || [])
    .filter((e) => e.segs && !e.aAppend && e.tStartMs < limitMs)
    .map((e) => ({ start: e.tStartMs, dur: e.dDurationMs, text: e.segs.map((s) => s.utf8 || '').join('').replace(/\s+/g, ' ').trim() }));

// 번역은 --provider로 고른 서비스가 한다(기본 claude). 채점은 서비스끼리 비교할 수 있게 늘 Claude가 한다.
const translator = openBackend(arg('provider', 'claude'), { timeoutMs: 240_000 });
let judgePool = null;
const judge = () => (judgePool ||= translator.name === 'claude' ? translator : openBackend('claude', { timeoutMs: 240_000 }));

/** 묶음 하나의 사용량과 시간을 더해 둔다. */
function createLedger() {
  const usage = { calls: 0, in: 0, out: 0, costUsd: 0, retried: 0 };
  const batchMs = [];
  const add = (res, n) => {
    usage.calls += res.usage.calls;
    usage.in += res.usage.in + res.usage.cacheRead + res.usage.cacheWrite;
    usage.out += res.usage.out;
    usage.costUsd += res.usage.costUsd;
    usage.retried += res.stats.retried;
    batchMs.push({ n, ttft: res.ms.ttft, total: res.ms.total });
  };
  return { usage, batchMs, add };
}

// ---------- translate ----------

/** 제품과 같은 순서로 묶음을 보낸다: 처음부터 차례로, 앞 묶음의 번역을 기억으로 넘기면서. */
async function translateSubs(model, meta) {
  const units = sourceUnits().filter((u) => u.start < limitMs);
  const plan = C.createPlanner(units, 'ko');
  const ledger = createLedger();
  for (;;) {
    const first = plan.status.indexOf(C.ST.NEW);
    if (first < 0) break;
    const job = plan.take(units[first].start, Infinity);
    if (!job) break;
    const res = await translateBatch({
      backend: translator,
      model,
      effort: 'low',
      target: 'ko',
      mode: 'subs',
      segments: job.items.map((it) => ({ id: it.sid, text: it.text })),
      context: C.contextFor(meta, job),
      onSegment: (s) => (s.error ? plan.miss(s.id) : plan.settle(s.id, s.text)),
    });
    plan.finish(job.id, true);
    ledger.add(res, job.items.length);
  }
  const lines = units.map((u, i) => ({ start: u.start, end: u.end, src: u.text, text: plan.status[i] === C.ST.DONE ? plan.tgt[i] : plan.status[i] === C.ST.SAME ? u.text : '' }));
  return { lines, usage: ledger.usage, batchMs: ledger.batchMs };
}

/** 대조군: 큐를 받은 그대로 한 줄씩 번역한다. 자동 생성 자막이면 화면에 굴러가는 줄 단위다. */
async function translateCues(model, meta) {
  const cues = rawCues(read('src'))
    .filter((c) => c.text)
    .map((c) => ({ start: c.start, end: c.start + (c.dur || 2000), src: c.text }));
  const ledger = createLedger();
  for (let i = 0; i < cues.length; i += 14) {
    const part = cues.slice(i, i + 14);
    const res = await translateBatch({
      backend: translator,
      model,
      effort: 'low',
      target: 'ko',
      tone: 'polite',
      segments: part.map((c, k) => ({ id: k + 1, text: C.esc(c.src) })),
      context: C.contextFor(meta, { before: cues.slice(Math.max(0, i - 4), i).map((c) => c.src).join(' ').slice(-300) || undefined }),
      onSegment: (s) => {
        if (s.text) part[s.id - 1].text = C.unesc(s.text).replace(/\s+/g, ' ').trim();
      },
    });
    ledger.add(res, part.length);
  }
  return { lines: cues.map((c) => ({ ...c, text: c.text || '' })), usage: ledger.usage, batchMs: ledger.batchMs };
}

function loadYouTube() {
  const lines = rawCues(read('yt-ko')).map((c) => ({ start: c.start, end: c.start + (c.dur || 0), text: c.text }));
  // 자동 생성 자막의 번역은 줄이 굴러가는 창에 맞춰 길이가 겹쳐 있다. 다음 줄이 시작하면 앞줄은 끝난 것으로 본다.
  const shown = lines.filter((l) => l.text);
  shown.forEach((l, i) => {
    if (shown[i + 1] && shown[i + 1].start < l.end) l.end = shown[i + 1].start;
  });
  return lines;
}

function load(name) {
  if (name === 'yt') return loadYouTube();
  const file = fileOf(name);
  if (!existsSync(file)) throw new Error(`번역 결과가 없다: ${file}. 먼저 translate를 돌린다.`);
  return JSON.parse(readFileSync(file, 'utf8')).lines;
}

// ---------- 구간 나누기 ----------

/** 원문을 문장 끝에서 40초쯤 되는 구간으로 나눈다. 채점자는 구간마다 두 자막을 비교한다. */
function windows() {
  const units = sourceUnits().filter((u) => u.start < limitMs);
  const out = [];
  let cur = [];
  for (const u of units) {
    cur.push(u);
    if (u.eos && u.end - cur[0].start >= 38_000) {
      out.push(cur);
      cur = [];
    }
  }
  if (cur.length && cur[cur.length - 1].end - cur[0].start >= 15_000) out.push(cur);
  return out.map((list, i) => ({ id: `w${i + 1}`, from: list[0].start, to: list[list.length - 1].end, source: list.map((u) => `[${clock(u.start)}] ${u.text}`).join('\n') }));
}
const inWindow = (lines, w) => lines.filter((l) => l.text && (l.start + l.end) / 2 >= w.from && (l.start + l.end) / 2 < w.to);
const track = (lines, w) => inWindow(lines, w).map((l) => `[${clock(l.start)}-${clock(l.end)}] ${l.text}`).join('\n');

// ---------- judge ----------

const JUDGE = `You are a senior Korean subtitle editor who does quality control for a streaming service and understands English fluently. You compare two Korean subtitle tracks made for the same stretch of a video.

For each <item> you get <source>, the English transcript of about 40 seconds of the video with the time each line starts, and two Korean subtitle tracks, <A> and <B>. Every subtitle line shows the time it is on screen. Judge each item on its own, as the tracks would serve a viewer who does not understand English and reads the subtitles while watching.

1. Fidelity. Count concrete errors in each track: a mistranslation, information that is missing, or something added that was not said. Leaving out fillers, false starts and repeated words is not an error. Give the counts and name the errors briefly.
2. Readability. Decide which track is easier to follow in real time. What helps: natural spoken Korean rather than translationese, each line a unit that can be read on its own, lines short enough for the time they are on screen. What hurts: a line that breaks off in the middle of a phrase, stray punctuation or fragments left on a line of their own, a line that is far too long for its time, written-style endings for speech.
3. Overall. Decide which track you would ship. A track with a serious meaning error cannot win overall against one without.

Use "tie" only when you truly cannot separate them.

Reply with a JSON array and nothing else, one object per item, in the same order:
[{"id": "w1", "errors_a": 0, "errors_b": 1, "error_notes": "B: drops the figure 28x28", "readable": "A", "overall": "A"}]
"readable" and "overall" are "A", "B" or "tie".`;

async function judgePair(baseName, variantName) {
  const base = load(baseName);
  const variant = load(variantName);
  const items = windows();
  const rows = await judgeAB({
    pool: judge(),
    model: arg('judge', 'opus'),
    system: JUDGE,
    items,
    axis: 'readable',
    render: (w, variantIsA) => {
      const [a, b] = variantIsA ? [variant, base] : [base, variant];
      return `<item id="${w.id}">\n<source>\n${w.source}\n</source>\n<A>\n${track(a, w)}\n</A>\n<B>\n${track(b, w)}\n</B>\n</item>`;
    },
  });
  const summary = { video, base: baseName, variant: variantName, minutes, windows: items.length, judgments: rows.length, overall: tally(rows, 'overall'), readable: tally(rows, 'readable'), errorsVariant: errorCount(rows, 'errorsVariant'), errorsBase: errorCount(rows, 'errorsBase') };
  writeFileSync(join(outDir, `judge.${video}.${variantName}.vs.${baseName}.json`), `${JSON.stringify({ summary, rows }, null, 2)}\n`);
  const o = summary.overall;
  const rd = summary.readable;
  console.log(`${video} ${variantName} 대 ${baseName}: 종합 ${o.variant}승 ${o.tie}무 ${o.base}패 | 읽기 ${rd.variant}승 ${rd.tie}무 ${rd.base}패 | 오역·누락 ${summary.errorsVariant} (기준 ${summary.errorsBase}) | 구간 ${items.length}개`);
}

// ---------- speed ----------

/** 읽는 속도와 줄의 모양. 모델을 부르지 않는다. 넷플릭스 한국어 자막 기준은 성인 대상 초당 12자다. */
function speed(name) {
  const lines = load(name).filter((l) => l.start < limitMs);
  const shown = lines.filter((l) => l.text);
  const cps = shown.map((l) => C.readingSpeed(l.text, Math.max(l.end - l.start, 1))).sort((a, b) => a - b);
  const q = (p) => cps[Math.floor((cps.length - 1) * p)] ?? 0;
  const fragment = shown.filter((l) => /^[.,!?…]/.test(l.text) || C.subtitleChars(l.text) < 1.5).length;
  const endDot = shown.filter((l) => /[.,]$/.test(l.text)).length;
  console.log(
    `${name.padEnd(14)} 줄 ${String(shown.length).padStart(3)} | 빈 줄 ${String(lines.length - shown.length).padStart(2)} | 조각 줄 ${String(fragment).padStart(2)} | 초당 글자 중앙 ${q(0.5).toFixed(1)}, 상위 10% ${q(0.9).toFixed(1)} | 12자 초과 ${((cps.filter((c) => c > 12).length / cps.length) * 100).toFixed(0)}% | 17자 초과 ${((cps.filter((c) => c > 17).length / cps.length) * 100).toFixed(0)}% | 끝에 마침표·쉼표 ${endDot}`,
  );
}

// ---------- main ----------

try {
  const variants = (arg('variants', '') || '').split(',').filter(Boolean);
  if (!video) throw new Error('--video <영상 id>가 필요하다');
  if (command === 'translate') {
    const meta = read('meta');
    for (const spec of variants) {
      const [kind, model] = spec.split(':');
      const t0 = performance.now();
      const res = kind === 'subs' ? await translateSubs(model, meta) : await translateCues(model, meta);
      writeFileSync(fileOf(nameOf(spec)), `${JSON.stringify({ video, spec, minutes, ...res }, null, 2)}\n`);
      const missing = res.lines.filter((l) => !l.text).length;
      console.log(`${video} ${nameOf(spec).padEnd(14)} 줄 ${res.lines.length} (빈 줄 ${missing}) | 호출 ${res.usage.calls} | 입력 ${res.usage.in} 출력 ${res.usage.out} 토큰 | $${res.usage.costUsd.toFixed(4)} | 재시도 ${res.usage.retried} | ${Math.round(performance.now() - t0)} ms`);
    }
  } else if (command === 'judge') {
    for (const name of variants) await judgePair(arg('base', 'yt'), name);
  } else if (command === 'speed') {
    for (const name of variants) speed(name);
  } else if (command === 'show') {
    const from = Number(arg('from', 0)) * 1000;
    const w = { from, to: from + Number(arg('seconds', 40)) * 1000 };
    console.log(sourceUnits().filter((u) => u.start >= w.from && u.start < w.to).map((u) => `[${clock(u.start)}] ${u.text}`).join('\n'), '\n');
    for (const name of variants) console.log(`[${name}]\n${track(load(name), w)}\n`);
  } else {
    console.log('usage: node eval/subs.mjs translate|judge|speed|show --video <id> ...');
  }
} finally {
  translator.dispose();
  judgePool?.dispose();
}
