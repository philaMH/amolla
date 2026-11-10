// YouTube 자막 번역. 실제 Chromium + 실제 확장 + 가짜 번역기 + 가짜 YouTube 플레이어.
// 자동화된 브라우저에는 실제 YouTube가 자막 본문을 주지 않아서, 플레이어가 하는 일(공개 메서드, 토큰이 붙은
// 자막 요청, 영상 전환)을 흉내 낸 페이지를 www.youtube.com 주소로 서빙한다. 가짜 번역기는 자막 줄 앞에 "[자] "를 붙인다.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FIXTURES, fakeYouTube, launch, noProblems, subs } from './harness.mjs';

await import('../../extension/yt-cues.js');
const C = globalThis.__mgsCues;
const unitsOf = (name) => C.buildUnits(C.parseJson3(JSON.parse(readFileSync(join(FIXTURES, 'youtube', name), 'utf8'))));

let b;
let yt;
before(async () => {
  b = await launch({ host: 'fake' });
  yt = await fakeYouTube(b.context);
});
after(async () => {
  await b?.close();
});

const BTN = '[data-mgs-yt="btn"]';
const watch = (id, extra = '') => `https://www.youtube.com/watch?v=${id}${extra}`;
const seek = (page, t) => page.evaluate((t) => void (document.querySelector('video').currentTime = t), t);
const play = (page) => page.evaluate(() => document.querySelector('video').play());
const pause = (page) => page.evaluate(() => document.querySelector('video').pause());
const player = (page) =>
  page.evaluate(() => ({
    on: document.getElementById('movie_player').isSubtitlesOn(),
    persisted: JSON.parse(localStorage.getItem('yt-player-caption-persistence') || '{}').data ?? null,
    requests: window.__captionRequests,
    nativeHidden: getComputedStyle(document.querySelector('.ytp-caption-window-container')).display === 'none',
    pressed: document.querySelector('[data-mgs-yt="btn"]')?.getAttribute('aria-pressed') ?? null,
  }));

/** 자막 상태가 조건을 채울 때까지 기다린다. */
async function until(page, pred, what, timeout = 10_000) {
  const t0 = Date.now();
  for (;;) {
    const s = await subs(page);
    if (s && pred(s)) return s;
    if (Date.now() - t0 > timeout) assert.fail(`${what}: ${JSON.stringify(s)}`);
    await page.waitForTimeout(40);
  }
}
const active = (page) => until(page, (s) => s.stats?.phase === 'active', '자막 번역이 시작돼야 한다');
const at = async (page, t, pred, what) => {
  await seek(page, t);
  return until(page, pred, what);
};

describe('사람이 만든 자막', () => {
  const units = unitsOf('manual1.en.json');
  let page;
  before(async () => {
    await b.settings({ ytSubs: false, ytMode: 'both', ytAhead: 180 });
    page = await b.open(watch('manual1', '&paused=1'));
    await page.waitForSelector(BTN);
  });
  after(async () => {
    await b.settings({ ytSubs: false, ytMode: 'both' });
    await page.close();
  });

  test('켜기 전에는 플레이어에 버튼만 있고, 자막도 요청도 없다', async () => {
    assert.equal(await subs(page), null);
    assert.deepEqual(await player(page), { on: false, persisted: null, requests: 0, nativeHidden: false, pressed: 'false' });
    assert.equal(await page.evaluate(() => document.querySelector('[data-mgs-yt="btn"]').nextElementSibling.className), 'ytp-subtitles-button ytp-button', '자막 버튼 바로 앞에 놓인다');
  });

  test('버튼을 누르면 문장 단위로 번역해 원문과 함께 띄운다', async () => {
    await page.click(BTN);
    await active(page);
    const s = await at(page, 2, (s) => s.state === 'done', '첫 문장의 번역');
    assert.equal(s.src, 'A river does not simply flow through a valley that was already there.', '두 큐에 걸친 문장을 하나로 보여 준다');
    assert.equal(s.tgt, `[자] ${units[0].text}`, '자막 프롬프트로 번역한다');
    assert.equal(s.stats.units, units.length);
    assert.equal((await at(page, 5.5, (s) => s.state === 'done', '같은 문장의 둘째 큐 구간')).tgt, s.tgt);
    assert.equal((await at(page, 12, (s) => s.state === 'done' && s.src === '[Music]', '소리 표기')).tgt, '[자] [Music]');
  });

  test('플레이어의 자막 설정은 원래대로 돌려놓고, 토큰이 든 주소로 사람 자막 트랙을 받는다', async () => {
    assert.deepEqual(await player(page), { on: false, persisted: null, requests: 1, nativeHidden: true, pressed: 'true' }, '자막을 잠깐 켰다가 끄고, 저장된 "자막 켜 둠" 설정도 되돌린다');
    const ours = new URLSearchParams(yt.requests.filter((q) => q.includes('v=manual1')).at(-1));
    assert.deepEqual([ours.get('lang'), ours.get('kind'), ours.get('pot'), ours.get('c'), ours.get('fmt'), ours.get('signature')], ['en', null, 'TESTPOT', 'WEB', 'json3', 'TESTSIG']);
  });

  test('긴 문장은 나눠서 차례로 보여 주고, 말이 없는 구간에는 아무것도 띄우지 않는다', async () => {
    const first = await at(page, 22, (s) => s.state === 'done', '긴 문장의 앞 조각');
    assert.equal(first.src, 'On the inside of the bend the current slows down,');
    const second = await at(page, 26, (s) => s.state === 'done' && s.src !== first.src, '긴 문장의 뒤 조각');
    assert.equal(second.tgt, '[자] the sand and gravel it was carrying settle out, and a beach slowly grows where the bank used to be.');
    await at(page, 45, (s) => !s.visible, '자막 사이의 빈 구간');
  });

  test('이미 한국어인 줄은 번역하지 않고, 꺾쇠와 앰퍼샌드는 글자 그대로 나온다', async () => {
    const ko = await at(page, 33, (s) => s.visible && s.src === '감사합니다.', '한국어 줄');
    assert.deepEqual([ko.state, ko.tgt], ['same', '']);
    const angle = await at(page, 36, (s) => s.state === 'done', '꺾쇠가 든 줄');
    assert.equal(angle.tgt, '[자] If depth < 2 m & the bed is sand, expect ripples.');
    assert.equal(await page.evaluate(() => document.querySelector('[data-mgs-yt="subs"]').querySelectorAll('*').length), 5, '번역문이 HTML로 해석되면 안 된다');
  });

  test('번역만 보기로 바꾸면 원문 줄이 사라진다', async () => {
    await at(page, 15, (s) => s.state === 'done' && s.src === 'Look at the outside of this bend.', '원문과 번역');
    await b.settings({ ytMode: 'target' });
    const s = await until(page, (s) => s.src === '', '번역만');
    assert.equal(s.tgt, '[자] Look at the outside of this bend.');
    await b.settings({ ytMode: 'both' });
    await until(page, (s) => s.src !== '', '다시 원문과 번역');
  });

  test('글자 크기는 플레이어 높이를 따르고, 컨트롤 막대가 사라지면 아래로 내려온다', async () => {
    const look = () =>
      page.evaluate(() => {
        const root = document.querySelector('[data-mgs-yt="subs"]');
        const box = root.querySelector('[data-mgs-yt="box"]');
        return { bottom: root.style.bottom, size: box.style.fontSize, color: box.style.color, bg: root.querySelector('[data-mgs-yt="tgt"]').style.backgroundColor, inside: root.parentElement.id };
      });
    assert.deepEqual(await look(), { bottom: '59px', size: '22.5px', color: 'rgb(255, 255, 255)', bg: 'rgba(8, 8, 8, 0.75)', inside: 'movie_player' });
    await page.evaluate(() => window.setAutohide(true));
    await page.waitForFunction(() => document.querySelector('[data-mgs-yt="subs"]').style.bottom === '19px');
    await page.evaluate(() => window.setAutohide(false));
  });

  test('광고가 도는 동안에는 자막을 띄우지 않는다', async () => {
    await at(page, 15, (s) => s.visible, '자막');
    await page.evaluate(() => window.setAd(true));
    await until(page, (s) => !s.visible, '광고 중');
    await page.evaluate(() => window.setAd(false));
    await until(page, (s) => s.visible, '광고 뒤');
  });

  test('페이지 번역을 켰다 꺼도 자막은 그대로이고, 자막은 페이지 번역 대상이 아니다', async () => {
    await b.toggle(page);
    await page.waitForSelector('#description > [data-mgs="t"][data-mgs-state="done"]');
    assert.equal(await page.evaluate(() => document.querySelectorAll('#movie_player [data-mgs]').length), 0);
    await b.toggle(page);
    await page.waitForFunction(() => !document.querySelector('[data-mgs]'));
    assert.equal((await subs(page)).visible, true);
    assert.equal((await player(page)).pressed, 'true');
  });

  test('끄면 자막을 지우고 YouTube 자막 창을 되돌린다', async () => {
    noProblems(page);
    await page.click(BTN);
    await page.waitForFunction(() => !document.querySelector('[data-mgs-yt="subs"]'));
    assert.deepEqual(await player(page), { on: false, persisted: null, requests: 1, nativeHidden: false, pressed: 'false' });
    assert.equal((await b.inWorker(() => globalThis.mgs.getSettings())).ytSubs, false);
  });
});

describe('자동 생성 자막', () => {
  let page;
  before(async () => {
    await b.settings({ ytSubs: true });
    page = await b.open(watch('asr1', '&paused=1'));
  });
  after(async () => {
    await b.settings({ ytSubs: false });
    await page.close();
  });

  test('켜 둔 설정은 다음 영상에서도 유지되고, 굴러가는 줄 대신 문장을 보여 준다', async () => {
    await active(page);
    assert.equal((await player(page)).pressed, 'true');
    const s = await at(page, 5, (s) => s.state === 'done', '둘째 문장');
    assert.equal(s.src, 'Each spoke goes through the flange from the outside, and you want the heads to alternate.');
    assert.equal(s.tgt, `[자] ${s.src}`);
    assert.equal((await at(page, 9.5, (s) => s.state === 'done' && s.src !== s.src.toUpperCase() && s.src.startsWith('That'), '줄 중간에서 시작하는 문장')).src, 'That way the pull on the hub stays even.');
    const asked = new URLSearchParams(yt.requests.filter((q) => q.includes('v=asr1')).at(-1));
    assert.equal(asked.get('kind'), 'asr');
  });
});

describe('자동 더빙된 영상', () => {
  test('더빙 언어의 자동 자막 말고 원어 자막을 받아 번역한다', async () => {
    await b.settings({ ytSubs: true });
    const page = await b.open(watch('dubbed', '&paused=1'));
    const s0 = await active(page);
    assert.equal(s0.stats.native, false, '한국어 더빙의 자동 자막을 "이미 있는 한국어 자막"으로 치지 않는다');
    const s = await at(page, 2, (s) => s.state === 'done', '원어 자막의 번역');
    assert.deepEqual([s.src, s.tgt], ['Start with the hub in your left hand.', '[자] Start with the hub in your left hand.'], '네덜란드어 더빙 자막이 원문으로 뜨면 안 된다');
    const asked = yt.requests.filter((q) => q.includes('v=dubbed')).map((q) => new URLSearchParams(q));
    assert.deepEqual(asked.map((q) => [q.get('lang'), q.get('variant')]), [['nl', 'timing-optimized'], ['en', null]], '플레이어는 더빙 트랙을 받았어도 우리는 원어 트랙을 받고, 트랙을 고르는 값은 옮겨 오지 않는다');
    await b.settings({ ytSubs: false });
    await page.close();
  });
});

describe('재생 위치보다 앞서 번역하기', () => {
  let page;
  before(async () => {
    await b.settings({ ytSubs: true, ytAhead: 20 });
    page = await b.open(watch('long1', '&paused=1'));
    await active(page);
  });
  after(async () => {
    await b.settings({ ytSubs: false, ytAhead: 180 });
    await page.close();
  });

  test('멈춰 있는 동안에는 지금 자리의 자막만 번역해 둔다', async () => {
    await until(page, (s) => s.stats.done >= 3, '첫 묶음');
    await page.waitForTimeout(500);
    const { stats } = await subs(page);
    assert.equal(stats.units, 130);
    assert.ok(stats.done <= 6, `재생하지 않은 영상에서 번역한 줄 ${stats.done}개`);
  });

  test('재생이 시작되면 정해 둔 시간만큼만 앞서 번역한다', async () => {
    await play(page);
    const s = await until(page, (s) => s.stats.aheadMs >= 20_000, '20초 앞까지 번역');
    await page.waitForTimeout(400);
    const later = (await subs(page)).stats;
    assert.ok(later.done >= 7 && later.done <= 24, `번역한 줄 ${later.done}개`);
    assert.ok(s.stats.aheadMs < 80_000);
  });

  test('재생하는 동안 모든 자막이 말보다 먼저 준비돼 있다', async () => {
    await page.waitForFunction(() => document.querySelector('video').currentTime > 10.5, null, { timeout: 20_000 });
    await pause(page);
    const { stats } = await subs(page);
    assert.ok(stats.shown >= 3, `지나간 자막 ${stats.shown}개`);
    assert.deepEqual({ ready: stats.ready, late: stats.late, missed: stats.missed }, { ready: stats.shown, late: [], missed: 0 });
    assert.ok(stats.aheadMs >= 15_000, `재생하는 동안에도 앞서 있다: ${stats.aheadMs}ms`);
  });

  test('스크러버를 끄는 동안에는 요청하지 않고, 멈춘 자리에서만 번역한다', async () => {
    const before = (await subs(page)).stats.done;
    await page.evaluate(async () => {
      const video = document.querySelector('video');
      for (const t of [60, 120, 180, 240, 200]) {
        video.currentTime = t;
        await new Promise((r) => setTimeout(r, 30));
      }
    });
    const s = await until(page, (s) => s.state === 'done', '멈춘 자리의 번역');
    assert.equal(s.tgt, '[자] Line 67 of the long talk.');
    await page.waitForTimeout(400);
    const after = (await subs(page)).stats.done;
    assert.ok(after - before <= 6, `지나친 자리는 번역하지 않는다: ${before} → ${after}`);
  });

  test('번역해 두지 않은 곳으로 뛰면 그 자리부터 번역한다', async () => {
    const before = (await subs(page)).stats.done;
    const s = await at(page, 299, (s) => s.state === 'done', '탐색한 자리의 번역');
    assert.equal(s.tgt, '[자] Line 100 of the long talk.');
    await play(page);
    await until(page, (s) => s.stats.aheadMs >= 20_000, '탐색한 자리에서 다시 20초 앞까지');
    await pause(page);
    const after = (await subs(page)).stats.done;
    assert.ok(after > before && after < 60, `건너뛴 구간은 번역하지 않는다: ${before} → ${after}`);
  });
});

describe('영상이 바뀔 때', () => {
  let page;
  before(async () => {
    await b.settings({ ytSubs: true });
    page = await b.open(watch('manual1', '&paused=1'));
    await active(page);
  });
  after(async () => {
    await b.settings({ ytSubs: false });
    await page.close();
  });

  test('페이지를 새로 읽지 않는 영상 전환에서도 새 영상의 자막으로 바뀐다', async () => {
    await at(page, 2, (s) => s.state === 'done', '첫 영상의 자막');
    await page.evaluate(() => window.gotoVideo('asr1'));
    await until(page, (s) => s.stats?.video === 'asr1' && s.stats.phase === 'active', '둘째 영상');
    const s = await at(page, 2, (s) => s.state === 'done', '둘째 영상의 자막');
    assert.equal(s.tgt, '[자] Start with the hub in your left hand.');
    assert.equal(await page.evaluate(() => document.querySelectorAll('[data-mgs-yt="subs"]').length), 1);
  });

  test('자막이 없는 외국어 영상에서는 안내하고, 이미 한국어인 영상에서는 조용히 아무것도 하지 않는다', async () => {
    const calls = (await b.usage()).calls;
    const { requests } = await player(page);
    await page.evaluate(() => window.gotoVideo('nocaps'));
    assert.match((await until(page, (s) => s.state === 'note', '자막 없음 안내')).tgt, /자막이 없어서/);
    for (const id of ['korean', 'nocapsko']) {
      await page.evaluate((id) => window.gotoVideo(id), id);
      const s = await until(page, (s) => s.stats?.video === id && s.stats.phase === 'idle', `${id}: 할 일 없음`);
      assert.equal(s.visible, false, `${id}: 안내를 띄우지 않는다`);
    }
    assert.deepEqual([(await b.usage()).calls, (await player(page)).requests], [calls, requests], '번역도, 플레이어 자막 요청도 하지 않는다');
    noProblems(page);
  });
});

describe('한국어 자막이 이미 있는 영상', () => {
  test('번역하지 않고 그 자막을 원문과 함께 보여 준다', async () => {
    await b.settings({ ytSubs: true });
    const before = await b.usage();
    const page = await b.open(watch('hasko', '&paused=1'));
    const s0 = await active(page);
    assert.equal(s0.stats.native, true);
    const s = await at(page, 5, (s) => s.state === 'done', '한국어 자막');
    assert.deepEqual([s.src, s.tgt], ['The moon does most of the pulling.', '대부분은 달이 끌어당긴 결과예요']);
    const usage = await b.usage();
    assert.deepEqual([usage.calls, usage.segs], [before.calls, before.segs], '호스트를 부르지 않는다');
    await b.settings({ ytSubs: false });
    await page.close();
  });
});

describe('YouTube 자막을 켜 두고 보던 사용자', () => {
  test('플레이어 설정을 건드리지 않고, 번역 자막이 떠 있는 동안만 YouTube 자막을 숨긴다', async () => {
    await b.settings({ ytSubs: true });
    const page = await b.open(watch('manual1', '&paused=1&cc=1'));
    await active(page);
    await at(page, 2, (s) => s.state === 'done', '번역 자막');
    assert.deepEqual(await player(page), { on: true, persisted: null, requests: 1, nativeHidden: true, pressed: 'true' }, '자막을 껐다 켜지 않고 플레이어가 보낸 요청의 주소를 쓴다');
    await b.settings({ ytSubs: false });
    await page.waitForFunction(() => !document.querySelector('[data-mgs-yt="subs"]'));
    const p = await player(page);
    assert.deepEqual([p.on, p.nativeHidden], [true, false]);
    assert.equal(await page.evaluate(() => document.querySelector('.ytp-caption-segment')?.textContent), 'native caption');
    await page.close();
  });

  test('플레이어의 자막 요청을 놓쳤으면 껐다 켜서 다시 받게 하고, 켜짐 상태와 저장된 설정은 그대로 둔다', async () => {
    await b.settings({ ytSubs: true });
    const page = await b.open(watch('manual1', '&paused=1&cc=1&lazy=1'));
    await active(page);
    await at(page, 2, (s) => s.state === 'done', '번역 자막');
    assert.deepEqual(await player(page), { on: true, persisted: null, requests: 1, nativeHidden: true, pressed: 'true' });
    await b.settings({ ytSubs: false });
    await page.close();
  });
});

describe('자막을 바로 받지 못할 때', () => {
  test('광고가 도는 동안에는 기다렸다가, 본 영상이 시작되면 자막을 받는다', async () => {
    await b.settings({ ytSubs: true });
    const page = await b.open(watch('manual1', '&paused=1&ad=1'));
    await until(page, (s) => s.stats?.phase === 'loading', '광고 중에는 준비만 한다');
    await page.waitForTimeout(700);
    assert.deepEqual([(await subs(page)).stats.phase, (await player(page)).requests], ['loading', 0], '광고 중에는 플레이어 자막을 건드리지 않는다');
    await page.evaluate(() => window.setAd(false));
    await active(page);
    assert.equal((await at(page, 2, (s) => s.state === 'done', '광고 뒤의 자막')).src, 'A river does not simply flow through a valley that was already there.');
    await b.settings({ ytSubs: false });
    await page.close();
  });

  test('자막 응답이 비어 오면 낡은 주소를 버리고 플레이어가 새로 요청하게 해서 다시 받는다', async () => {
    await b.settings({ ytSubs: true });
    const page = await b.open(watch('flaky', '&paused=1&cc=1'));
    await active(page);
    assert.equal((await at(page, 15, (s) => s.state === 'done', '다시 받은 자막')).src, 'Look at the outside of this bend.');
    assert.equal(yt.requests.filter((r) => r.includes('v=flaky')).length, 4, '플레이어 요청과 우리 요청이 한 번씩 비고, 한 번씩 더 나간다');
    const p = await player(page);
    assert.deepEqual([p.on, p.persisted], [true, null], '그 과정에서도 플레이어의 자막 설정은 그대로다');
    await b.settings({ ytSubs: false });
    await page.close();
  });
});

describe('자막을 끝내 받지 못했을 때', () => {
  test('재생이 시작되면 한 번 더 해 보고, 껐다 켠 뒤에도 그렇게 한다', async () => {
    await b.settings({ ytSubs: true });
    const page = await b.open(watch('stubborn', '&paused=1'));
    const failed = (n) => until(page, (s) => s.state === 'note' && s.stats.phase === 'idle' && yt.requests.filter((r) => r.includes('v=stubborn')).length === n, `자막 요청 ${n}번이 모두 비어 왔다`);
    assert.match((await failed(4)).tgt, /자막을 받지 못했습니다/);
    await page.click(BTN);
    await page.waitForFunction(() => !document.querySelector('[data-mgs-yt="subs"]'));
    await page.click(BTN);
    await failed(8);
    await play(page);
    await active(page);
    await pause(page);
    assert.equal((await at(page, 15, (s) => s.state === 'done', '다시 받은 자막')).src, 'Look at the outside of this bend.');
    await b.settings({ ytSubs: false });
    await page.close();
  });
});

describe('번역할 것이 없는 영상', () => {
  test('호스트를 깨우지 않는다', async () => {
    const fresh = await launch({ host: 'fake' });
    try {
      await fakeYouTube(fresh.context);
      await fresh.settings({ ytSubs: true });
      const page = await fresh.open(watch('korean', '&paused=1'));
      await until(page, (s) => s.stats?.phase === 'idle', '한국어 영상: 할 일 없음');
      await page.waitForTimeout(500);
      assert.equal(fresh.hostLog(), '', '호스트 프로세스가 뜨지 않았어야 한다');
    } finally {
      await fresh.close();
    }
  });
});

describe('다시 보는 영상과 팝업', () => {
  test('번역한 자막은 캐시에서 나오고, 팝업에서도 켜고 끌 수 있다', async () => {
    const page = await b.open(watch('manual1', '&paused=1'));
    const popup = await b.popup(page);
    await popup.waitForSelector('#toggle:not([disabled])');
    assert.equal(await popup.isChecked('#yt-subs'), false);
    // 멈춰 있는 동안에는 지금 자리만 번역하므로, 틀어서 영상 전체의 자막을 받는다
    const watchAll = async () => {
      await active(page);
      await play(page);
      await until(page, (s) => s.stats.done === s.stats.units, '전부 번역됨');
      await pause(page);
    };
    await popup.check('#yt-subs');
    await watchAll();
    await popup.uncheck('#yt-subs');
    await page.waitForFunction(() => !document.querySelector('[data-mgs-yt="subs"]'));
    await page.waitForTimeout(300); // 첫 번째에 쓴 사용량이 다 적히길 기다린다

    const before = await b.usage();
    await popup.check('#yt-subs');
    await watchAll();
    const usage = await b.usage();
    assert.equal(usage.calls, before.calls, '이미 번역한 줄은 호스트를 부르지 않는다');
    assert.ok(usage.cached - before.cached >= 10, `캐시 적중 ${usage.cached - before.cached}개`);

    await popup.selectOption('#yt-mode', 'target');
    await at(page, 2, (s) => s.state === 'done' && s.src === '', '번역만');
    await popup.selectOption('#yt-mode', 'both');
    await popup.uncheck('#yt-subs');
    await page.waitForFunction(() => !document.querySelector('[data-mgs-yt="subs"]'));
    noProblems(page);
    await popup.close();
    await page.close();
  });
});
