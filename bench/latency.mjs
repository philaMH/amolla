// 실제 확장 + 실제 claude로 "단축키를 누른 뒤 번역이 보이기까지"를 잰다.
//   node bench/latency.mjs [--model haiku] [--runs 5] [--page article.html] [--polish]
// 측정 지점 (모두 페이지 안에서 performance.now()로 기록)
//   firstText   첫 번역 글자가 화면에 나타난 시각 (스트리밍 중간 결과)
//   firstDone   첫 문단 번역이 완성된 시각
//   viewport    처음 화면에 보이던 문단이 모두 완성된 시각
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, launch, serveFixtures, settle } from '../test/e2e/harness.mjs';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : def;
};
const model = arg('model', 'haiku');
const runs = Number(arg('runs', 5));
const fixture = arg('page', 'article.html');
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const sleep = (n) => new Promise((r) => setTimeout(r, n));

const srv = await serveFixtures();
const b = await launch({ host: 'claude' });
const rows = [];
try {
  await b.settings({ model, polish: process.argv.includes('--polish') });
  const page = await b.open(srv.url(fixture));

  const measure = async (label) => {
    await b.inWorker(() => globalThis.mgs.cacheClear());
    const before = await b.usage();
    await page.evaluate(() => {
      window.scrollTo(0, 0);
      const m = (window.__bench = { t0: 0, firstText: null, firstDone: null, viewport: null, seen: 0 });
      const check = () => {
        const now = performance.now() - m.t0;
        const all = [...document.querySelectorAll('[data-mgs="t"]')];
        if (!all.length) return;
        const states = all.map((w) => w.getAttribute('data-mgs-state'));
        if (m.firstText === null && states.some((s) => s === 'partial' || s === 'draft' || s === 'done')) m.firstText = now;
        if (m.firstDone === null && states.includes('done')) m.firstDone = now;
        m.seen = Math.max(m.seen, all.length);
        if (m.viewport === null && m.firstDone !== null && states.every((s) => s === 'done')) m.viewport = now;
      };
      window.__benchObserver?.disconnect();
      window.__benchObserver = new MutationObserver(check);
      window.__benchObserver.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['data-mgs-state'] });
      m.t0 = performance.now();
    });
    await b.toggle(page);
    await settle(page, { min: 3, timeout: 90_000 });
    const m = await page.evaluate(() => window.__bench);
    const after = await b.usage();
    const d = (k) => (after[k] || 0) - (before[k] || 0);
    const row = {
      label,
      firstText: Math.round(m.firstText),
      firstDone: Math.round(m.firstDone),
      viewport: Math.round(m.viewport),
      wraps: m.seen,
      calls: d('calls'),
      segs: d('segs'),
      tokensIn: d('in') + d('cacheRead') + d('cacheWrite'),
      tokensOut: d('out'),
      costUsd: Number(d('costUsd').toFixed(5)),
      retried: d('retried'),
      flawed: d('flawed'),
      failed: d('failed'),
    };
    rows.push(row);
    console.log(JSON.stringify(row));
    await b.toggle(page); // 끈다
  };

  await measure('cold'); // 호스트도 claude 프로세스도 아직 없다
  for (let i = 0; i < runs; i++) {
    await sleep(2500); // 풀에 다음 프로세스가 준비될 시간
    await measure(`warm${i + 1}`);
  }

  // 재방문: 캐시를 비우지 않고 다시 켠다
  const before = await b.usage();
  await page.evaluate(() => {
    window.scrollTo(0, 0);
    window.__bench.t0 = performance.now();
    window.__bench.firstDone = window.__bench.viewport = window.__bench.firstText = null;
  });
  await b.toggle(page);
  await settle(page, { min: 3 });
  const m = await page.evaluate(() => window.__bench);
  const after = await b.usage();
  const revisit = { label: 'revisit(cache)', firstDone: Math.round(m.firstDone), viewport: Math.round(m.viewport), calls: after.calls - before.calls, cachedSegs: after.cached - before.cached };
  console.log(JSON.stringify(revisit));

  const warm = rows.filter((r) => r.label.startsWith('warm'));
  const summary = {
    model,
    fixture,
    cold: rows[0],
    warmMedian: { firstText: median(warm.map((r) => r.firstText)), firstDone: median(warm.map((r) => r.firstDone)), viewport: median(warm.map((r) => r.viewport)) },
    warmRange: { firstDone: [Math.min(...warm.map((r) => r.firstDone)), Math.max(...warm.map((r) => r.firstDone))], viewport: [Math.min(...warm.map((r) => r.viewport)), Math.max(...warm.map((r) => r.viewport))] },
    perRunTokens: { in: median(warm.map((r) => r.tokensIn)), out: median(warm.map((r) => r.tokensOut)), costUsd: median(warm.map((r) => r.costUsd)) },
    quality: { retried: warm.reduce((n, r) => n + r.retried, 0), flawed: warm.reduce((n, r) => n + r.flawed, 0), failed: warm.reduce((n, r) => n + r.failed, 0), segs: warm.reduce((n, r) => n + r.segs, 0) },
    revisit,
  };
  console.log('SUMMARY ' + JSON.stringify(summary, null, 1));
  mkdirSync(join(ROOT, 'bench', 'out'), { recursive: true });
  writeFileSync(join(ROOT, 'bench', 'out', `latency-${model}${process.argv.includes('--polish') ? '-polish' : ''}.json`), JSON.stringify({ at: new Date().toISOString(), summary, rows }, null, 2));

  // 눈으로도 확인할 수 있게 번역 몇 줄을 남긴다 (판정 기준은 아니다)
  const sample = await page.evaluate(() => ['#title', '#lead', '#how', '#quote p', '#list li:nth-child(2)'].map((s) => document.querySelector(`${s} > [data-mgs="t"]`)?.textContent));
  console.log('SAMPLE\n' + sample.join('\n'));
  const structure = await page.evaluate(() => ({
    leadLink: document.querySelector('#lead > [data-mgs="t"] a')?.getAttribute('href') || null,
    leadStrong: document.querySelector('#lead > [data-mgs="t"] strong')?.textContent || null,
    howCodes: [...document.querySelectorAll('#how > [data-mgs="t"] code')].map((c) => c.textContent),
    howLink: document.querySelector('#how > [data-mgs="t"] a')?.getAttribute('href') || null,
    em: document.querySelector('#list li:nth-child(2) > [data-mgs="t"] em')?.textContent || null,
  }));
  console.log('STRUCTURE ' + JSON.stringify(structure));
} finally {
  await b.close();
  await srv.close();
}
