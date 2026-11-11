#!/usr/bin/env node
// 실제 YouTube 페이지에서 확장이 플레이어를 알아보는지 본다 (확장을 올린 테스트용 Chrome).
//
//   node .claude/skills/run-amolla/scripts/drive-youtube.mjs [--video <영상 id>] [--out <폴더>]
//   HEADED=1을 주면 창이 보인다.
//
// 자동화된 Chrome에는 YouTube가 자막 본문을 0바이트로 보낸다(플레이어 자신의 요청에도). 그래서 여기서 볼 수 있는 것은
// 자막을 받기 전까지다: 플레이어 메서드와 선택자, 버튼 삽입, 받지 못했을 때의 안내, 플레이어 설정의 원상 복구.
// YouTube가 내부 구조를 바꿨는지 가장 먼저 알 수 있는 검사다. 자막 번역까지 보려면 사용자가 평소 쓰는 Chrome이 필요하다
// (SKILL.md의 "실제 YouTube에서 자막이 번역돼 뜨는지" 절). 자동화 표시를 숨기는 우회는 하지 않는다.
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const { values: opt } = parseArgs({ options: { video: { type: 'string', default: 'NBXu6Z9Fw_M' }, out: { type: 'string' } } });
const OUT = opt.out ? resolve(opt.out) : mkdtempSync(join(tmpdir(), 'amolla-run-'));
mkdirSync(OUT, { recursive: true });
const { launch, subs } = await import(join(REPO, 'test/e2e/harness.mjs'));

let failed = 0;
const show = (v) => (typeof v === 'string' ? v : JSON.stringify(v));
const check = (name, ok, detail) => {
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : `  → ${show(detail)}`}`);
};
const info = (name, value) => console.log(`      ${name}: ${show(value)}`);

// 번역까지 가지 못하므로 가짜 번역기로 띄운다. 자막이 온다면 "[자] 원문"이 뜬다.
const b = await launch({ host: 'fake' });
try {
  const page = await b.open(`https://www.youtube.com/watch?v=${opt.video}`);
  const timedtext = [];
  page.on('response', async (res) => {
    if (!res.url().includes('/api/timedtext')) return;
    const q = new URL(res.url()).searchParams;
    const bytes = await res.body().then((body) => body.length, () => -1);
    timedtext.push({ status: res.status(), bytes, lang: q.get('lang'), kind: q.get('kind') || 'manual', pot: Boolean(q.get('pot')) });
  });
  await page.waitForSelector('#movie_player', { timeout: 30_000 });
  await page.waitForSelector('[data-mgs-yt="btn"]', { timeout: 15_000 }).catch(() => {});
  await page.evaluate(() => {
    const v = document.querySelector('video');
    if (v) v.muted = true;
  });
  const dom = () =>
    page.evaluate(() => {
      const p = document.getElementById('movie_player');
      const tracks = p?.getPlayerResponse?.()?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
      return {
        methods: ['getPlayerResponse', 'getVideoData', 'isSubtitlesOn', 'toggleSubtitlesOn', 'toggleSubtitles', 'getSubtitlesUserSettings'].filter((m) => typeof p?.[m] !== 'function'),
        selectors: ['.ytp-chrome-bottom', '.ytp-caption-window-container', '.ytp-subtitles-button', '.ytp-right-controls'].filter((s) => !p?.querySelector(s)),
        nextToButton: p?.querySelector('[data-mgs-yt="btn"]')?.nextElementSibling?.className || null,
        tracks: tracks.map((t) => `${t.languageCode}${t.kind === 'asr' ? '.asr' : ''}`),
        captionsOn: p?.isSubtitlesOn?.() ?? null,
        sticky: localStorage.getItem('yt-player-caption-persistence'),
        nativeHidden: getComputedStyle(p.querySelector('.ytp-caption-window-container')).display === 'none',
        webdriver: navigator.webdriver,
      };
    });
  const before = await dom();
  info('영상', await page.title());
  info('자막 트랙', before.tracks);
  check('확장이 쓰는 플레이어 메서드가 모두 있다', before.methods.length === 0, before.methods.length ? `없는 것: ${before.methods}` : undefined);
  check('확장이 쓰는 선택자가 모두 맞는다', before.selectors.length === 0, before.selectors.length ? `없는 것: ${before.selectors}` : undefined);
  check('버튼이 YouTube 자막 버튼 앞에 들어간다', String(before.nextToButton).includes('ytp-subtitles-button'), before.nextToButton);
  if (!before.nextToButton) throw new Error('버튼이 없어서 더 진행할 수 없다');

  await page.click('[data-mgs-yt="btn"]');
  const t0 = Date.now();
  let s = null;
  while (Date.now() - t0 < 30_000) {
    s = await subs(page);
    if (s?.stats?.phase === 'active' || (s?.stats?.phase === 'idle' && Date.now() - t0 > 4000)) break;
    await page.waitForTimeout(250);
  }
  await page.waitForTimeout(1000);
  s = await subs(page);
  await page.screenshot({ path: join(OUT, 'real-youtube.png') });
  info('스크린샷', join(OUT, 'real-youtube.png'));
  info('자막 요청의 응답 (플레이어와 확장)', timedtext);
  const empty = timedtext.length > 0 && timedtext.every((r) => r.bytes === 0);
  if (s?.stats?.phase === 'active') {
    check('자막 원본을 받아 번역을 시작한다', s.stats.units > 0, `${s.stats.units}줄`);
  } else {
    check('자막을 받지 못하면 멈추고 안내한다', s?.stats?.phase === 'idle', { phase: s?.stats?.phase, note: s?.tgt });
    info('해석', empty && before.webdriver ? '자막 응답이 모두 0바이트다. 자동화된 Chrome에서 예상되는 결과이고 확장의 문제가 아니다.' : '자막 응답이 0바이트가 아닌데도 받지 못했다. 확장 쪽을 봐야 한다.');
    if (!(empty && before.webdriver)) failed += 1;
  }

  await page.click('[data-mgs-yt="btn"]');
  await page.waitForFunction(() => !document.querySelector('[data-mgs-yt="subs"]'));
  const after = await dom();
  check('끄면 플레이어의 자막 켜짐 상태와 저장된 설정이 처음과 같다', after.captionsOn === before.captionsOn && after.sticky === before.sticky && !after.nativeHidden, { captionsOn: after.captionsOn, stickySame: after.sticky === before.sticky });
  const ours = page.problems.filter((p) => /mgs|amolla|chrome-extension/i.test(p));
  check('확장이 낸 페이지 오류가 없다', ours.length === 0, ours);
} catch (err) {
  failed += 1;
  console.log(`\nFAIL  중간에 멈췄다  → ${err.message}`);
} finally {
  await b.close();
}
console.log(`\n${failed ? `FAIL ${failed}건` : '모두 PASS'} · 스크린샷: ${OUT}`);
process.exit(failed ? 1 : 0);
