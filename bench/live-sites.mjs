// 실제 사이트에서 확장이 페이지를 망가뜨리지 않는지 본다.
//   node bench/live-sites.mjs                 가짜 번역기로 구조만 검사 (구독 한도를 쓰지 않는다)
//   node bench/live-sites.mjs --host claude   실제 번역으로 시간과 토큰까지 잰다
//   node bench/live-sites.mjs --only wikipedia,mdn --model sonnet --term "common merganser=비오리"
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, launch } from '../test/e2e/harness.mjs';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : def;
};
const host = arg('host', 'fake');
const only = arg('only', '').split(',').filter(Boolean);

const SITES = {
  wikipedia: 'https://en.wikipedia.org/wiki/Common_merganser',
  mdn: 'https://developer.mozilla.org/en-US/docs/Web/API/Intersection_Observer_API',
  hackernews: 'https://news.ycombinator.com/',
  react: 'https://react.dev/learn',
  github: 'https://github.com/anthropics/claude-code',
  python: 'https://docs.python.org/3/tutorial/introduction.html',
  bbc: 'https://www.bbc.com/news',
};

const b = await launch({ host });
const results = [];
try {
  if (arg('model')) await b.settings({ model: arg('model') });
  for (const [name, url] of Object.entries(SITES)) {
    if (only.length && !only.includes(name)) continue;
    const row = { site: name };
    let page;
    try {
      page = await b.context.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
      await page.waitForLoadState('load', { timeout: 20_000 }).catch(() => {});
      await page.waitForTimeout(1500); // 하이드레이션이 끝나길 기다린다
      await page.bringToFront();
      const errorsBefore = errors.length;
      const nodesBefore = await page.evaluate(() => document.querySelectorAll('*').length);
      const usageBefore = await b.usage();

      await page.evaluate(() => {
        const m = (window.__bench = { t0: performance.now(), firstDone: null, viewport: null });
        const check = () => {
          const all = [...document.querySelectorAll('[data-mgs="t"]')];
          if (!all.length) return;
          const states = all.map((w) => w.getAttribute('data-mgs-state'));
          if (m.firstDone === null && states.includes('done')) m.firstDone = performance.now() - m.t0;
          if (m.viewport === null && m.firstDone !== null && states.every((s) => s === 'done')) m.viewport = performance.now() - m.t0;
        };
        new MutationObserver(check).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-mgs-state'] });
      });
      const toggled = await b.toggle(page);
      if (!toggled.ok) throw new Error(`toggle failed: ${toggled.reason}`);
      await page.waitForFunction(() => window.__bench.viewport !== null, null, { timeout: 60_000 });
      const first = await page.evaluate(() => ({ ...window.__bench, wraps: document.querySelectorAll('[data-mgs="t"]').length }));
      row.firstDoneMs = Math.round(first.firstDone);
      row.viewportMs = Math.round(first.viewport);
      row.firstScreenWraps = first.wraps;

      // 끝까지 스크롤하며 전부 번역시킨다.
      for (let i = 0; i < 60; i++) {
        const done = await page.evaluate(() => {
          window.scrollBy(0, window.innerHeight * 1.5);
          return window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 4;
        });
        await page.waitForTimeout(host === 'fake' ? 120 : 900);
        if (done) break;
      }
      await page
        .waitForFunction(() => [...document.querySelectorAll('[data-mgs="t"]')].every((w) => w.getAttribute('data-mgs-state') === 'done'), null, { timeout: 120_000 })
        .catch(() => (row.note = '일부 문단이 끝나지 않음'));
      await page.waitForTimeout(host === 'fake' ? 400 : 2500);

      const stats = await page.evaluate(() => {
        const all = [...document.querySelectorAll('[data-mgs="t"]')];
        return {
          wraps: all.length,
          notDone: all.filter((w) => w.getAttribute('data-mgs-state') !== 'done').length,
          withLinks: all.filter((w) => w.querySelector('a[href]')).length,
          chars: all.reduce((n, w) => n + w.textContent.length, 0),
        };
      });
      Object.assign(row, stats);
      const usage = await b.usage();
      row.calls = usage.calls - usageBefore.calls;
      if (host === 'claude') {
        row.tokensIn = usage.in + usage.cacheRead + usage.cacheWrite - (usageBefore.in + usageBefore.cacheRead + usageBefore.cacheWrite);
        row.tokensOut = usage.out - usageBefore.out;
        row.costUsd = Number((usage.costUsd - usageBefore.costUsd).toFixed(4));
        row.retried = (usage.retried || 0) - (usageBefore.retried || 0);
        row.flawed = (usage.flawed || 0) - (usageBefore.flawed || 0);
        row.failed = (usage.failed || 0) - (usageBefore.failed || 0);
        row.sample = await page.evaluate(() => [...document.querySelectorAll('[data-mgs="t"]')].filter((w) => w.textContent.length > 60).slice(0, 2).map((w) => w.textContent.slice(0, 140)));
      }
      if (arg('term')) {
        // 용어 일관성: 같은 용어가 번역된 문단 수와 원어로 남은 문단 수
        const [raw, translated] = arg('term').split('=');
        row.term = await page.evaluate(
          ([raw, translated]) => {
            const all = [...document.querySelectorAll('[data-mgs="t"]')].map((w) => w.textContent);
            return { raw: all.filter((t) => t.toLowerCase().includes(raw.toLowerCase())).length, translated: all.filter((t) => t.includes(translated)).length };
          },
          [raw, translated],
        );
      }
      row.newPageErrors = errors.slice(errorsBefore).slice(0, 3);

      await b.toggle(page);
      await page.waitForTimeout(300);
      row.leftover = await page.evaluate(() => document.querySelectorAll('[data-mgs]').length);
      row.nodeDelta = (await page.evaluate(() => document.querySelectorAll('*').length)) - nodesBefore;
    } catch (err) {
      row.error = String(err.message || err).split('\n')[0].slice(0, 160);
    } finally {
      await page?.close().catch(() => {});
    }
    results.push(row);
    console.log(JSON.stringify(row));
  }
  if (host === 'claude') {
    // 호스트 로그에서 재시도 사유를 모은다.
    const reasons = {};
    const issues = {};
    for (const line of b.hostLog().split('\n')) {
      const m = line.match(/ done (\{.*\})$/);
      if (!m) continue;
      const s = JSON.parse(m[1]);
      for (const [k, v] of Object.entries(s.retryReasons || {})) reasons[k] = (reasons[k] || 0) + v;
      for (const [k, v] of Object.entries(s.issues || {})) issues[k] = (issues[k] || 0) + v;
    }
    console.log('RETRY_REASONS ' + JSON.stringify(reasons) + ' REMAINING ' + JSON.stringify(issues));
  }
} finally {
  await b.close();
}
mkdirSync(join(ROOT, 'bench', 'out'), { recursive: true });
writeFileSync(join(ROOT, 'bench', 'out', `live-${host}${arg('model') ? `-${arg('model')}` : ''}.json`), JSON.stringify({ at: new Date().toISOString(), host, results }, null, 2));
