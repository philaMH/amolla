// 번역이 자연스러운 한국어인지 비교한다. 프롬프트, 모델, effort 조합을 같은 문단으로 돌리고
// 다른 모델(Opus)에게 어느 쪽이 나은지 가려서(A/B 순서를 뒤바꿔 두 번) 묻는다.
//
//   node eval/natural.mjs translate --split test --variants v5:sonnet:low,current:sonnet:low
//   node eval/natural.mjs judge --split test --base v5-sonnet-low --variants current-sonnet-low
//   node eval/natural.mjs show --id user#0 --variants v5-sonnet-low,current-sonnet-low
//
// 후보는 "프롬프트:모델:effort"로 쓴다. 프롬프트 이름은 eval/natural/variants.mjs에 있고,
// polish는 현재 프롬프트로 번역한 뒤 다듬는 호출을 한 번 더 하는 2단계 방식이다(제품의 "한 번 더 다듬기").
// 한계: 채점자도 언어 모델이다. 사람 편집자의 판단을 대신하지 못하므로 최종 판단은 번역문을 직접 읽고 한다.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ClaudePool, findClaude } from '../host/pool.mjs';
import { translateBatch } from '../host/translate.mjs';
import { SegmentParser } from '../host/prompt.mjs';
import { POLISH, PROMPTS } from './natural/variants.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'out', 'natural');
mkdirSync(out, { recursive: true });

const [command, ...rest] = process.argv.slice(2);
const arg = (name, def) => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? rest[i + 1] : def;
};
const tone = arg('tone', 'polite');
const split = arg('split', 'dev');
const all = JSON.parse(readFileSync(join(here, 'natural', 'passages.json'), 'utf8'));
const passages = all.filter((p) => split === 'all' || p.split === split);
const nameOf = (spec) => spec.replace(/:/g, '-');
const fileOf = (name) => join(out, `${name}.${tone}.json`);
const median = (a) => (a.length ? [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] : null);
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const unesc = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');

const pool = new ClaudePool({ claudeBin: findClaude(), timeoutMs: 240_000 });

async function lanes(jobs, n = 3) {
  let next = 0;
  const results = new Array(jobs.length);
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (next < jobs.length) {
        const i = next++;
        results[i] = await jobs[i]();
      }
    }),
  );
  return results;
}

// ---------- translate ----------

async function translateVariant(spec) {
  const [prompt, model, effort = 'low'] = spec.split(':');
  const system = POLISH[prompt] ? PROMPTS.current(tone) : PROMPTS[prompt]?.(tone);
  if (!system) throw new Error(`unknown prompt: ${prompt}`);
  const backend = { run: (config, text, opts) => pool.run({ ...config, system }, text, opts) };

  // 실제 페이지처럼 같은 글에서 온 문단끼리 한 요청에 묶는다.
  const groups = new Map();
  for (const p of passages) groups.set(p.source, [...(groups.get(p.source) || []), p]);

  const batches = await lanes(
    [...groups.values()].map((group) => async () => {
      const segments = group.map((p, i) => ({ id: i + 1, text: esc(p.text) }));
      const got = new Map();
      const t0 = performance.now();
      const res = await translateBatch({
        backend,
        model,
        effort,
        target: 'ko',
        tone,
        segments,
        context: { title: group[0].title || undefined },
        onSegment: (s) => s.text && got.set(s.id, s.text),
      });
      let ttft = res.ms.ttft;
      let outTokens = res.usage.out;
      let cost = res.usage.costUsd;
      if (POLISH[prompt]) {
        const msg = segments.map((s) => `<s id="${s.id}">${s.text}</s>\n<d id="${s.id}">${got.get(s.id) || ''}</d>`).join('\n');
        const r = await pool.run({ model, effort, system: POLISH[prompt](tone) }, msg);
        for (const seg of new SegmentParser().push(r.text).done) got.set(seg.id, seg.text);
        outTokens += r.usage.out;
        cost += r.usage.costUsd;
        ttft = Math.round(res.ms.total + (r.ms.ttft || 0)); // 다듬은 글이 보이기 시작하는 시점
      }
      return {
        ttft,
        total: Math.round(performance.now() - t0),
        outTokens,
        cost,
        retried: res.stats.retried,
        items: group.map((p, i) => ({ id: p.id, text: unesc(got.get(i + 1) || '').replace(/\s+/g, ' ').trim() })),
      };
    }),
  );
  const result = {
    spec,
    tone,
    split,
    medianTtftMs: median(batches.map((b) => b.ttft)),
    medianBatchMs: median(batches.map((b) => b.total)),
    outTokens: batches.reduce((n, b) => n + b.outTokens, 0),
    apiEquivalentUsd: Number(batches.reduce((n, b) => n + b.cost, 0).toFixed(4)),
    retried: batches.reduce((n, b) => n + b.retried, 0),
    items: batches.flatMap((b) => b.items),
  };
  // 이미 다른 split을 돌린 파일이 있으면 합친다.
  const file = fileOf(nameOf(spec));
  if (existsSync(file)) {
    const prev = JSON.parse(readFileSync(file, 'utf8'));
    const ids = new Set(result.items.map((i) => i.id));
    result.items = [...prev.items.filter((i) => !ids.has(i.id)), ...result.items];
    result.timing = { ...(prev.timing || {}) };
  }
  result.timing = { ...(result.timing || {}), [split]: { medianTtftMs: result.medianTtftMs, medianBatchMs: result.medianBatchMs, outTokens: result.outTokens, apiEquivalentUsd: result.apiEquivalentUsd, retried: result.retried } };
  writeFileSync(file, `${JSON.stringify(result, null, 2)}\n`);
  console.log(`${nameOf(spec).padEnd(26)} ttft ${String(result.medianTtftMs).padStart(5)} ms | batch ${String(result.medianBatchMs).padStart(5)} ms | out ${String(result.outTokens).padStart(5)} tok | $${result.apiEquivalentUsd} | retried ${result.retried}`);
}

// ---------- judge ----------

const JUDGE = `You are a senior Korean editor at a publishing house who reads English fluently. You compare pairs of Korean translations of English web text.

For each <item> you get the English <source> and two Korean translations, <A> and <B>. Judge each pair on its own.

1. Fidelity. Count concrete errors in each translation: a mistranslation, an omission of information, or an addition that is not in the source. Stylistic freedom is not an error. Give the counts and name the errors briefly.
2. Naturalness. Decide which translation reads more like Korean written from scratch by a skilled writer. Translationese (번역투) counts against a translation: English sentence skeletons, inanimate subjects with human verbs, word-for-word adjective pairs, literal idioms, chains of ~에 대해 or ~를 통해, pronouns copied from English.
3. Overall. Decide which one you would publish. A translation with a serious meaning error cannot win overall against one without.

Use "tie" only when you truly cannot separate them.

Reply with a JSON array and nothing else, one object per item, in the same order:
[{"id": "...", "errors_a": 0, "errors_b": 1, "error_notes": "B: drops 'at 14'", "natural": "A", "overall": "A"}]
"natural" and "overall" are "A", "B" or "tie".`;

function load(name) {
  const file = fileOf(name);
  if (!existsSync(file)) throw new Error(`번역 결과가 없다: ${file}. 먼저 translate를 돌린다.`);
  return new Map(JSON.parse(readFileSync(file, 'utf8')).items.map((i) => [i.id, i.text]));
}

async function judgePair(baseName, variantName) {
  const base = load(baseName);
  const variant = load(variantName);
  const items = passages.filter((p) => base.get(p.id) && variant.get(p.id));
  const rounds = await lanes(
    [0, 1].map((round) => async () => {
      // 문단마다 A/B 자리를 섞고, 두 번째 판에서는 전부 뒤집는다. 자리에 따른 편향이 상쇄된다.
      const variantIsA = items.map((_, i) => (i + round) % 2 === 0);
      const msg = items
        .map((p, i) => {
          const a = variantIsA[i] ? variant.get(p.id) : base.get(p.id);
          const b = variantIsA[i] ? base.get(p.id) : variant.get(p.id);
          return `<item id="${p.id}">\n<source>${p.text}</source>\n<A>${a}</A>\n<B>${b}</B>\n</item>`;
        })
        .join('\n');
      for (let attempt = 0; ; attempt++) {
        const r = await pool.run({ model: arg('judge', 'opus'), effort: 'medium', system: JUDGE }, msg);
        try {
          const rows = JSON.parse(r.text.slice(r.text.indexOf('['), r.text.lastIndexOf(']') + 1));
          if (rows.length !== items.length) throw new Error('row count mismatch');
          return rows.map((row, i) => {
            const side = (v) => (v === 'tie' ? 'tie' : (v === 'A') === variantIsA[i] ? 'variant' : 'base');
            return {
              id: items[i].id,
              natural: side(row.natural),
              overall: side(row.overall),
              errorsVariant: variantIsA[i] ? row.errors_a : row.errors_b,
              errorsBase: variantIsA[i] ? row.errors_b : row.errors_a,
              notes: row.error_notes || '',
              variantWas: variantIsA[i] ? 'A' : 'B',
            };
          });
        } catch (err) {
          if (attempt >= 1) throw new Error(`judge output not parseable: ${err.message}\n${r.text.slice(0, 300)}`);
        }
      }
    }),
    2,
  );
  const rows = rounds.flat();
  const tally = (key) => ({ variant: rows.filter((r) => r[key] === 'variant').length, tie: rows.filter((r) => r[key] === 'tie').length, base: rows.filter((r) => r[key] === 'base').length });
  const summary = {
    base: baseName,
    variant: variantName,
    split,
    judgments: rows.length,
    overall: tally('overall'),
    natural: tally('natural'),
    errorsVariant: rows.reduce((n, r) => n + (r.errorsVariant || 0), 0),
    errorsBase: rows.reduce((n, r) => n + (r.errorsBase || 0), 0),
  };
  writeFileSync(join(out, `judge.${variantName}.vs.${baseName}.${split}.${tone}.json`), `${JSON.stringify({ summary, rows }, null, 2)}\n`);
  const o = summary.overall;
  const nat = summary.natural;
  console.log(`${variantName.padEnd(26)} overall ${o.variant}승 ${o.tie}무 ${o.base}패 | natural ${nat.variant}승 ${nat.tie}무 ${nat.base}패 | 오역·누락 ${summary.errorsVariant} (기준선 ${summary.errorsBase})`);
  return { summary, rows };
}

// ---------- main ----------

try {
  const variants = (arg('variants', '') || '').split(',').filter(Boolean);
  if (command === 'translate') {
    for (const spec of variants) await translateVariant(spec);
  } else if (command === 'judge') {
    const base = arg('base');
    console.log(`기준선 ${base}, 문단 ${passages.length}개 (${split}), 판정은 문단당 2회`);
    for (const name of variants) await judgePair(base, name);
  } else if (command === 'show') {
    const id = arg('id', 'user#0');
    console.log(all.find((p) => p.id === id)?.text, '\n');
    for (const name of variants) console.log(`[${name}]\n${load(name).get(id)}\n`);
  } else {
    console.log('usage: node eval/natural.mjs translate|judge|show ...');
  }
} finally {
  pool.dispose();
}
