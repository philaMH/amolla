// 실제 claude로 세그먼트 묶음 하나를 번역해 본다. 사용법: node bench/smoke.mjs [model]
import { ClaudePool, findClaude } from '../host/pool.mjs';
import { translateBatch } from '../host/translate.mjs';
import { buildSystemPrompt } from '../host/prompt.mjs';

const model = process.argv[2] || 'haiku';
const pool = new ClaudePool({ claudeBin: findClaude() });
const segments = [
  { id: 1, text: 'Why the web needs a faster layout engine' },
  { id: 2, text: 'Browsers spend a surprising amount of time on <g1>layout</g1>, the step that decides where every box on the page goes. A new engine called <g2><x3/></g2> claims to cut that time in half.' },
  { id: 3, text: 'To try it, run <x1/> and open <g2>the demo page</g2>. If you see an error like <x3/>, your build is out of date.' },
  { id: 4, text: 'Use the &lt;template&gt; element when markup should not render until it is cloned.' },
  { id: 5, text: '"I didn\'t expect it to matter this much," said Dr. Maria Keller of the Max Planck Institute.' },
  { id: 6, text: '이 문단은 이미 한국어로 쓰여 있다.' },
  { id: 7, text: 'v2.4.1 · 1,204 stars · MIT' },
];

pool.warm({ model, effort: 'low', system: buildSystemPrompt('ko') }, 1);
await new Promise((r) => setTimeout(r, 1500));

const t0 = performance.now();
const res = await translateBatch({
  backend: pool,
  model,
  effort: 'low',
  target: 'ko',
  segments,
  context: { title: 'Why the web needs a faster layout engine', site: 'example.dev/blog/layout' },
  onSegment: (s) => console.log(`${String(Math.round(performance.now() - t0)).padStart(5)} ms  #${s.id}${s.issue ? ` [${s.issue}]` : ''}${s.error ? ` [ERROR ${s.error}]` : ''}  ${s.text ?? ''}`),
});
console.log(JSON.stringify(res));
pool.dispose();
