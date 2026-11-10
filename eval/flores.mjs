// 번역 품질을 사람이 번역한 참조문과 비교한다. 채점은 sacrebleu가 한다.
//
//   node eval/flores.mjs --model haiku [--n 200] [--batch 10] [--tone plain] [--prompt full|minimal]
//
// 데이터: FLORES-200 devtest 영어 → 한국어 (1012문장, 전문 번역가의 참조 번역).
//   eval/data/flores200/ 아래에 https://dl.fbaipublicfiles.com/nllb/flores200_dataset.tar.gz 를 풀어 둔다.
// 확장이 쓰는 것과 같은 경로(translateBatch, 세그먼트 프로토콜, 검증, 재시도)로 번역한다.
// 한계: FLORES는 2022년에 공개된 데이터라 모델이 학습 중에 봤을 수 있다. 절대 점수보다 설정 간 차이를 본다.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ClaudePool, findClaude } from '../host/pool.mjs';
import { translateBatch } from '../host/translate.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : def;
};
const model = arg('model', 'haiku');
const n = Number(arg('n', 200));
const batchSize = Number(arg('batch', 10));
const tone = arg('tone', 'plain');
const promptKind = arg('prompt', 'full');
const effort = arg('effort', 'low');
const lanes = Number(arg('lanes', 4));

const dir = join(here, 'data', 'flores200', 'flores200_dataset', 'devtest');
if (!existsSync(join(dir, 'eng_Latn.devtest'))) {
  console.error(`FLORES-200 데이터가 없다: ${dir}`);
  process.exit(1);
}
const read = (f) => readFileSync(join(dir, f), 'utf8').split('\n').filter(Boolean);
const srcAll = read('eng_Latn.devtest');
const refAll = read('kor_Hang.devtest');
// 문서별로 묶여 있으므로 고르게 건너뛰며 뽑는다 (실행마다 같은 문장).
const step = Math.floor(srcAll.length / n);
const idx = Array.from({ length: n }, (_, i) => i * step);
const src = idx.map((i) => srcAll[i]);
const ref = idx.map((i) => refAll[i]);

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const unesc = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');

// 대조군: 형식만 알려 주는 최소 프롬프트. 공들인 프롬프트가 실제로 점수를 올리는지 본다.
const MINIMAL = `Translate each segment into Korean. Input: <s id="N">...</s>. Output one <t id="N">...</t> per segment, same ids, nothing else.`;
const pool = new ClaudePool({ claudeBin: findClaude() });
const backend =
  promptKind === 'minimal'
    ? { run: (config, text, opts) => pool.run({ ...config, system: MINIMAL }, text, opts) }
    : pool;

const hyp = new Array(n).fill(null);
const totals = { calls: 0, in: 0, out: 0, costUsd: 0, retried: 0, failed: 0, issues: {}, retryReasons: {}, ttft: [] };
const batches = [];
for (let i = 0; i < n; i += batchSize) batches.push([i, Math.min(i + batchSize, n)]);

const t0 = Date.now();
let next = 0;
async function lane() {
  while (next < batches.length) {
    const [a, b] = batches[next++];
    const segments = [];
    for (let i = a; i < b; i++) segments.push({ id: i - a + 1, text: esc(src[i]) });
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await translateBatch({
          backend,
          model,
          effort,
          target: 'ko',
          tone,
          segments,
          onSegment: (s) => {
            if (s.text) hyp[a + s.id - 1] = unesc(s.text).replace(/\s+/g, ' ').trim();
          },
        });
        totals.calls += res.usage.calls;
        totals.in += res.usage.in + res.usage.cacheRead + res.usage.cacheWrite;
        totals.out += res.usage.out;
        totals.costUsd += res.usage.costUsd;
        totals.retried += res.stats.retried;
        totals.failed += res.stats.failed;
        for (const [k, v] of Object.entries(res.stats.issues)) totals.issues[k] = (totals.issues[k] || 0) + v;
        for (const [k, v] of Object.entries(res.stats.retryReasons)) totals.retryReasons[k] = (totals.retryReasons[k] || 0) + v;
        if (res.ms.ttft != null) totals.ttft.push(res.ms.ttft);
        break;
      } catch (err) {
        if (attempt >= 2) throw err;
        console.error(`batch ${a}-${b} failed (${err.code || err.message}), retrying`);
      }
    }
    process.stderr.write(`\r${Math.min(next * batchSize, n)}/${n}`);
  }
}
await Promise.all(Array.from({ length: lanes }, lane));
pool.dispose();
process.stderr.write('\n');

const missing = hyp.filter((h) => !h).length;
const out = join(here, 'out');
mkdirSync(out, { recursive: true });
const tag = `${model}-${tone}-${promptKind}-${effort}`;
const hypFile = join(out, `${tag}.hyp.txt`);
const refFile = join(out, 'ref.txt');
writeFileSync(hypFile, `${hyp.map((h) => h || '').join('\n')}\n`);
writeFileSync(refFile, `${ref.join('\n')}\n`);
writeFileSync(join(out, 'src.txt'), `${src.join('\n')}\n`);

// 채점은 바깥 도구가 한다. chrF++(단어 2-gram 포함)와 chrF.
const sacre = (extra) => Number(execFileSync('uvx', ['--quiet', 'sacrebleu', refFile, '-i', hypFile, '-m', 'chrf', '-b', '-w', '2', ...extra], { encoding: 'utf8' }).trim());
const chrfpp = sacre(['--chrf-word-order', '2']);
const chrf = sacre([]);
const median = (a) => (a.length ? [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] : null);
const hanLeak = hyp.filter((h, i) => h && /\p{Script=Han}/u.test(h) && !/\p{Script=Han}/u.test(src[i])).length;

const result = {
  model,
  tone,
  prompt: promptKind,
  effort,
  sentences: n,
  chrfpp,
  chrf,
  missing,
  hanLeak,
  retried: totals.retried,
  retryReasons: totals.retryReasons,
  remainingIssues: totals.issues,
  calls: totals.calls,
  tokensIn: totals.in,
  tokensOut: totals.out,
  apiEquivalentUsd: Number(totals.costUsd.toFixed(4)),
  medianTtftMs: median(totals.ttft),
  wallSec: Math.round((Date.now() - t0) / 1000),
};
writeFileSync(join(out, `${tag}.json`), `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify(result));
