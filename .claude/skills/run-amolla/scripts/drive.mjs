#!/usr/bin/env node
// amolla 확장을 올린 Chrome을 띄워 사용자가 하듯 조작해 본다: 페이지 번역, 팝업, 캐시, YouTube 자막(가짜 플레이어).
//
//   node .claude/skills/run-amolla/scripts/drive.mjs                 가짜 번역기로 (구독 한도를 쓰지 않는다)
//   node .claude/skills/run-amolla/scripts/drive.mjs --host claude   실제 claude로 번역한다 (구독 한도를 쓴다)
//   HEADED=1 node ... --only youtube --out <폴더>                    창을 보이게, 자막만, 스크린샷을 둘 폴더 지정
//
// 확인한 항목을 PASS/FAIL로 찍고 하나라도 FAIL이면 종료 코드 1로 끝난다. 스크린샷은 --out 폴더(없으면 임시 폴더)에 남긴다.
// 브라우저와 호스트 등록은 test/e2e/harness.mjs가 임시 프로필에 해 주므로 사용자의 브라우저 설정은 건드리지 않는다.
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const { values: opt } = parseArgs({
  options: {
    host: { type: 'string', default: 'fake' },
    only: { type: 'string', default: 'page,youtube' },
    out: { type: 'string' },
  },
});
if (!['fake', 'claude'].includes(opt.host)) throw new Error('--host는 fake 또는 claude');
const parts = new Set(opt.only.split(','));
const real = opt.host === 'claude';
const OUT = opt.out ? resolve(opt.out) : mkdtempSync(join(tmpdir(), 'amolla-run-'));
mkdirSync(OUT, { recursive: true });

const { launch, serveFixtures, settle, wraps, fakeYouTube, subs } = await import(join(REPO, 'test/e2e/harness.mjs'));

let failed = 0;
const show = (v) => (typeof v === 'string' ? v : JSON.stringify(v));
const check = (name, ok, detail) => {
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : `  → ${show(detail)}`}`);
};
const info = (name, value) => console.log(`      ${name}: ${show(value)}`);
const shot = async (page, name) => {
  const file = join(OUT, name);
  await page.screenshot({ path: file });
  info('스크린샷', file);
};
/** YouTube 자막 상태가 조건을 채울 때까지 기다린다. */
const until = async (page, pred, what, timeout) => {
  const t0 = Date.now();
  for (;;) {
    const s = await subs(page);
    if (s && pred(s)) return s;
    if (Date.now() - t0 > timeout) throw new Error(`${what}을(를) 기다리다 시간이 넘었다. 마지막 상태: ${JSON.stringify(s)}`);
    await page.waitForTimeout(100);
  }
};
const wait = real ? 120_000 : 20_000;

async function pageTranslation(b, srv) {
  console.log('\n# 페이지 번역 (test/fixtures/article.html)');
  const page = await b.open(srv.url('article.html'));
  const tabId = await b.tabId(page);
  const nodes = () => page.evaluate(() => document.querySelectorAll('*').length);
  /** 콘텐츠 스크립트가 센 문단 수: { total, done, pending, error }. 팝업이 보여 주는 것과 같은 값이다. */
  const counts = async () => (await b.inWorker((id) => chrome.tabs.sendMessage(id, { type: 'query' }, { frameId: 0 }), tabId)).counts;
  /**
   * 보낸 문단이 모두 돌아올 때까지 기다린다. 화면 밖 문단은 번역이 오기 전에는 래퍼가 없어서, 래퍼만 보고 있으면
   * 아직 오는 중인 묶음을 놓친다(실제 claude에서는 묶음마다 몇 초씩 차이가 난다).
   */
  const allBack = async () => {
    await settle(page, { min: 5, timeout: wait });
    for (let quiet = 0, t = Date.now(); quiet < 3; ) {
      if (Date.now() - t > wait) throw new Error(`번역이 끝나길 기다리다 시간이 넘었다: ${JSON.stringify(await counts())}`);
      quiet = (await counts()).pending === 0 ? quiet + 1 : 0;
      await page.waitForTimeout(200);
    }
    return counts();
  };
  const nodesBefore = await nodes();
  const t0 = Date.now();
  const toggled = await b.toggle(page);
  check('단축키와 같은 경로로 번역을 켠다', toggled.ok && toggled.enabled, toggled);
  const c = await allBack();
  const w = await wraps(page);
  check('보낸 문단이 모두 번역돼 돌아온다', w.length >= 5 && w.every((x) => x.state === 'done') && c.error === 0, `찾은 문단 ${c.total}개 중 ${c.done}개, 번역문 ${w.length}개, ${Date.now() - t0}ms`);
  info('번역 예', w.slice(0, 4).map((x) => x.text));
  const structure = await page.evaluate(() => ({
    link: document.querySelector('#lead > [data-mgs="t"] a')?.getAttribute('href') || null,
    strong: document.querySelector('#lead > [data-mgs="t"] strong')?.textContent || null,
    codes: [...document.querySelectorAll('#how > [data-mgs="t"] code')].map((c) => c.textContent),
  }));
  check('링크, 굵은 글씨, 인라인 코드가 번역문에 남는다', structure.link === 'https://example.com/layout' && structure.strong === 'Flowline' && structure.codes.join() === 'npm install flowline,ERR_STALE_BUILD', structure);
  check('페이지 콘솔에 오류가 없다', page.problems.length === 0, page.problems);
  await shot(page, 'page-translated.png');
  const usage1 = await b.usage();

  const popup = await b.popup(page);
  await popup.waitForFunction(() => /ok|bad/.test(document.querySelector('#host-dot').className), null, { timeout: 30_000 });
  const host = await popup.textContent('#host-line');
  check('팝업이 호스트 연결 상태를 보여 준다', (await popup.getAttribute('#host-dot', 'class')) === 'dot ok' && (real ? /연결됨/.test(host) : /가짜 번역기/.test(host)), host);
  check('팝업이 이 탭의 번역 상태를 안다', (await popup.textContent('#toggle-label')) === '번역 끄기', await popup.textContent('#page-note'));
  await popup.waitForTimeout(400); // 버튼 배경이 0.12초에 걸쳐 바뀐다. 그 도중에 찍으면 글자 없는 흰 상자로 보인다.
  await shot(popup, 'popup.png');
  await popup.close();

  await b.toggle(page);
  await page.waitForFunction(() => !document.querySelector('[data-mgs]'));
  check('끄면 DOM이 원래대로 돌아온다', (await nodes()) === nodesBefore);
  const t1 = Date.now();
  await b.toggle(page);
  await allBack();
  const revisitMs = Date.now() - t1;
  const again = await wraps(page);
  const usage2 = await b.usage();
  check('다시 켜면 캐시에서 나오고 호스트를 부르지 않는다', usage2.calls === usage1.calls && again.length === w.length, `번역문 ${again.length}개, ${revisitMs}ms, 호출 ${usage2.calls - usage1.calls}회, 캐시 ${usage2.cached - usage1.cached}건`);
  await b.toggle(page);
  await page.close();
}

async function youtubeSubtitles(b) {
  console.log('\n# YouTube 자막 (가짜 플레이어, test/fixtures/youtube)');
  await fakeYouTube(b.context);
  const page = await b.open('https://www.youtube.com/watch?v=manual1&paused=1');
  const BTN = '[data-mgs-yt="btn"]';
  await page.waitForSelector(BTN);
  const player = () =>
    page.evaluate(() => ({
      captionsOn: document.getElementById('movie_player').isSubtitlesOn(),
      sticky: localStorage.getItem('yt-player-caption-persistence'),
      nativeHidden: getComputedStyle(document.querySelector('.ytp-caption-window-container')).display === 'none',
    }));
  const seek = (t) => page.evaluate((t) => void (document.querySelector('video').currentTime = t), t);
  const before = await player();
  check('플레이어 컨트롤에 버튼이 자막 버튼 앞에 들어간다', (await page.evaluate((sel) => document.querySelector(sel).nextElementSibling.className, BTN)).includes('ytp-subtitles-button'));

  await page.click(BTN);
  await until(page, (s) => s.stats?.phase === 'active', '자막 번역 시작', wait);
  await seek(2);
  const first = await until(page, (s) => s.state === 'done', '첫 문장의 번역', wait);
  check('첫 문장이 번역돼 영상 위에 뜬다', Boolean(first.tgt) && (real || first.tgt === `[자] ${first.src}`), { src: first.src, tgt: first.tgt });
  await page.waitForTimeout(real ? 5000 : 1500);
  const paused = (await subs(page)).stats;
  check('멈춰 있는 동안에는 지금 자리의 자막만 번역한다', paused.done <= 6, `${paused.units}줄 중 ${paused.done}줄`);
  await shot(page, 'youtube-paused.png');

  await page.evaluate(() => document.querySelector('video').play());
  const filled = await until(page, (s) => s.stats.done === s.stats.units, '재생 뒤 앞쪽 채우기', wait);
  await page.evaluate(() => document.querySelector('video').pause());
  check('재생이 시작되면 앞쪽을 채운다', true, `${filled.stats.units}줄 모두`);
  check('재생하는 동안 놓친 줄이 없다', filled.stats.missed === 0, { late: filled.stats.late, missed: filled.stats.missed });
  const seen = [];
  for (const t of [15, 22, 26, 33, 36]) {
    await seek(t);
    await page.waitForTimeout(600);
    const s = await subs(page);
    seen.push({ t, state: s.state, src: s.src, tgt: s.tgt });
  }
  check('탐색한 자리마다 그 줄의 자막이 뜬다', seen.every((s) => (s.t === 33 ? s.state === 'same' : s.state === 'done' && s.tgt)), seen.map((s) => `${s.t}s ${s.state}: ${s.tgt || s.src}`));
  check('페이지 콘솔에 오류가 없다', page.problems.length === 0, page.problems);
  await shot(page, 'youtube-played.png');

  await page.click(BTN);
  await page.waitForFunction(() => !document.querySelector('[data-mgs-yt="subs"]'));
  const after = await player();
  check('끄면 자막을 지우고 플레이어의 자막 설정을 그대로 둔다', after.captionsOn === before.captionsOn && after.sticky === before.sticky && !after.nativeHidden, after);
  await page.close();
}

const srv = await serveFixtures();
const b = await launch({ host: opt.host });
try {
  if (parts.has('page')) await pageTranslation(b, srv);
  if (parts.has('youtube')) await youtubeSubtitles(b);
  const usage = await b.usage();
  console.log(real ? '\n# 사용량 (구독 한도에서 나간 것)' : '\n# 사용량 (가짜 번역기라 구독 한도는 쓰지 않았다)');
  info('호출', usage.calls);
  info('출력 토큰', usage.out);
  info('API 요금 환산', `$${usage.costUsd.toFixed(3)}`);
  info('재시도·실패', { retried: usage.retried, failed: usage.failed });
} catch (err) {
  failed += 1;
  console.log(`\nFAIL  중간에 멈췄다  → ${err.message}`);
  console.log('\n# 호스트 로그의 마지막 줄들');
  console.log(b.hostLog().split('\n').filter(Boolean).slice(-12).join('\n') || '(비어 있다: 호스트가 뜨지 않았다)');
} finally {
  await b.close();
  await srv.close();
}
console.log(`\n${failed ? `FAIL ${failed}건` : '모두 PASS'} · 번역기: ${opt.host} · 스크린샷: ${OUT}`);
process.exit(failed ? 1 : 0);
