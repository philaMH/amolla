// 실제 Chromium + 실제 확장 + 가짜 번역기. 모델 없이 배관과 DOM 처리만 결정적으로 검사한다.
// 가짜 번역기는 원문 앞에 "[가] "를 붙여 돌려준다.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { launch, noProblems, serveFixtures, settle, wraps } from './harness.mjs';

let srv;
let b;
before(async () => {
  srv = await serveFixtures();
  b = await launch({ host: 'fake' });
});
after(async () => {
  await b?.close();
  await srv?.close();
});

const wrapIn = (page, sel) => page.evaluate((sel) => document.querySelector(`${sel} > [data-mgs="t"]`)?.textContent ?? null, sel);
const has = (page, sel) => page.evaluate((sel) => Boolean(document.querySelector(sel)), sel);

describe('기사 페이지', () => {
  let page;
  let snapshot;
  before(async () => {
    await b.settings({ consistency: true }); // Haiku에서는 기본이 꺼짐이라 직접 켠다
    page = await b.open(srv.url('article.html'));
    snapshot = await page.evaluate(() => document.body.innerHTML);
    assert.deepEqual(await b.toggle(page), { ok: true, enabled: true });
    await settle(page, { min: 5 });
  });
  after(async () => {
    await b.settings({ consistency: null });
    await page.close();
  });

  test('보이는 문단에 번역이 붙고 모두 완료 상태다', async () => {
    const list = await wraps(page);
    assert.ok(list.length >= 10, `래퍼 ${list.length}개`);
    for (const w of list) {
      assert.equal(w.state, 'done');
      assert.match(w.text, /^\[가(:m\d)?\] /);
    }
    assert.equal(await wrapIn(page, '#title'), '[가] Why the web needs a faster layout engine');
  });

  test('제목을 먼저 번역하고, 그 번역을 나머지 문단 요청에 같이 보낸다', async () => {
    await page.waitForSelector('#memo-probe > [data-mgs="t"][data-mgs-state="done"]');
    assert.match(await wrapIn(page, '#memo-probe'), /^\[가:m[1-3]\] Section one/);
  });

  test('링크와 굵은 글씨, 인라인 코드가 번역문에도 살아 있다', async () => {
    const lead = await page.evaluate(() => {
      const w = document.querySelector('#lead > [data-mgs="t"]');
      return { href: w.querySelector('a')?.getAttribute('href'), strong: w.querySelector('strong')?.textContent };
    });
    assert.deepEqual(lead, { href: 'https://example.com/layout', strong: 'Flowline' });

    const how = await page.evaluate(() => {
      const w = document.querySelector('#how > [data-mgs="t"]');
      return { codes: [...w.querySelectorAll('code')].map((c) => c.textContent), link: w.querySelector('a')?.getAttribute('href'), linkId: w.querySelector('a')?.id };
    });
    assert.deepEqual(how, { codes: ['npm install flowline', 'ERR_STALE_BUILD'], link: '/demo', linkId: '' });
    assert.equal(await page.evaluate(() => document.querySelectorAll('#demo-link').length), 1, '복제본이 id를 중복시키면 안 된다');
  });

  test('메뉴, 코드 블록, 이미 한국어인 문단, 푸터는 건드리지 않는다', async () => {
    for (const sel of ['header.site [data-mgs]', '#code [data-mgs]', '#p-ko [data-mgs]', 'footer.site [data-mgs]']) {
      assert.equal(await has(page, sel), false, sel);
    }
  });

  test('표와 목록, 인용문, 그림 설명도 번역한다', async () => {
    assert.equal(await page.evaluate(() => document.querySelectorAll('#list li > [data-mgs="t"]').length), 3);
    assert.equal(await page.evaluate(() => document.querySelectorAll('#table [data-mgs="t"]').length), 9);
    assert.match(await wrapIn(page, '#quote p'), /Max Planck/);
    assert.match(await wrapIn(page, '#cap'), /frame timeline/);
    assert.equal(await page.evaluate(() => document.querySelector('#list li em') && document.querySelector('#list li:nth-child(2) > [data-mgs="t"] em')?.textContent), 'cached per paragraph');
  });

  test('화면 한참 아래 문단은 스크롤해야 번역한다', async () => {
    assert.equal(await has(page, '#last > [data-mgs]'), false, '아직 번역되면 안 된다');
    await page.evaluate(() => document.querySelector('#last').scrollIntoView());
    await page.waitForSelector('#last > [data-mgs="t"][data-mgs-state="done"]');
    assert.match(await wrapIn(page, '#last'), /^\[가\] Section twenty/);
  });

  test('페이지에 오류를 내지 않고, 끄면 DOM이 원래대로 돌아온다', async () => {
    noProblems(page);
    assert.deepEqual(await b.toggle(page), { ok: true, enabled: false });
    assert.equal(await page.evaluate(() => document.body.innerHTML), snapshot);
    assert.equal(await has(page, '[data-mgs]'), false);
  });
});

describe('까다로운 구조', () => {
  let page;
  let snapshot;
  before(async () => {
    page = await b.open(srv.url('mixed.html'));
    snapshot = await page.evaluate(() => document.body.innerHTML);
    await b.toggle(page);
    await settle(page, { min: 10 });
  });
  after(() => page.close());

  test('SVG 아이콘이 있어도 스캔이 멈추지 않는다', async () => {
    assert.match(await wrapIn(page, '#svgicon'), /^\[가\] Download +the report as a file\.$/);
    assert.equal(await page.evaluate(() => document.querySelectorAll('#svgicon svg').length), 2, '작은 아이콘은 번역문에도 들어간다');
  });

  test('블록 사이에 낀 텍스트는 그 자리 바로 뒤에 번역이 붙는다', async () => {
    const r = await page.evaluate(() => {
      const ws = [...document.querySelectorAll('#mixed > [data-mgs="t"]')];
      return ws.map((w) => ({ text: w.textContent, next: w.nextElementSibling?.id || null, link: w.querySelector('a')?.getAttribute('href') || null }));
    });
    assert.deepEqual(r, [
      { text: '[가] Loose text before the first block.', next: 'inner-p', link: null },
      { text: '[가] Loose text between two blocks, with a link in it.', next: 'inner-div', link: '/x' },
    ]);
    assert.equal(await wrapIn(page, '#inner-p'), '[가] A paragraph inside the mixed container.');
    assert.equal(await wrapIn(page, '#inner-div'), '[가] Another block at the end.');
  });

  test('문단 속 숨은 조각은 문단을 쪼개지 않고 번역에도 들어가지 않는다', async () => {
    assert.equal(await page.evaluate(() => document.querySelectorAll('#hidden-span [data-mgs="t"]').length), 1);
    assert.equal(await wrapIn(page, '#hidden-span'), '[가] Hello visible world, still one paragraph.');
  });

  test('translate=no와 notranslate를 지킨다', async () => {
    assert.equal(await has(page, '#notrans [data-mgs]'), false);
    assert.equal(await page.evaluate(() => document.querySelector('#notrans-inline > [data-mgs="t"] .notranslate')?.textContent), 'BrandName Pro');
  });

  test('꺾쇠와 앰퍼샌드가 글자 그대로 돌아온다', async () => {
    assert.equal(await wrapIn(page, '#angle'), '[가] Use the <template> element when A & B are both true and x < y.');
    assert.equal(await has(page, '#angle template'), false, '모델 출력이 HTML로 해석되면 안 된다');
  });

  test('폼 컨트롤과 큰 그림은 복제하지 않고, 문장 속 아이콘은 따라 넣는다', async () => {
    const r = await page.evaluate(() => ({
      inputs: document.querySelectorAll('input[name="who"]').length,
      buttons: document.querySelectorAll('button').length,
      big: document.querySelectorAll('img.big').length,
      icon: document.querySelectorAll('img.icon').length,
    }));
    assert.deepEqual(r, { inputs: 1, buttons: 1, big: 1, icon: 2 });
    assert.match(await wrapIn(page, '#form'), /Type your name +and press +to continue/);
  });

  test('글자마다 태그로 감싼 문단은 평문으로 번역한다', async () => {
    assert.equal(await wrapIn(page, '#soup'), '[가] Every letter is wrapped here.');
    assert.equal(await has(page, '#soup > [data-mgs="t"] span'), false);
  });

  test('빠지거나 태그가 깨진 번역은 다시 받아서 채우고, 끝내 안 오면 비워 둔다', async () => {
    assert.match(await wrapIn(page, '#drop'), /^\[가\] This one is skipped/);
    assert.equal(await page.evaluate(() => document.querySelector('#breaktag > [data-mgs="t"] b')?.textContent), 'broken tag');
    assert.equal(await has(page, '#fail [data-mgs]'), false);
  });

  test('같은 문장이 두 번 나오면 둘 다 번역된다', async () => {
    assert.equal(await page.evaluate(() => document.querySelectorAll('.dup > [data-mgs="t"][data-mgs-state="done"]').length), 2);
  });

  test('숫자, URL, 편집 중인 글, textarea는 번역하지 않는다', async () => {
    for (const sel of ['#numbers', '#url', '#editable', '#ta']) assert.equal(await has(page, `${sel} [data-mgs], ${sel} + [data-mgs]`), false, sel);
  });

  test('가로로 나란한 짧은 항목은 줄을 바꾸지 않고 옆에 붙인다', async () => {
    const d = await page.evaluate(() => [...document.querySelectorAll('#row [data-mgs="t"]')].map((w) => getComputedStyle(w).display));
    assert.deepEqual(d, ['inline', 'inline']);
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#angle > [data-mgs="t"]')).display), 'block');
  });

  test('각주 표시와 중첩된 인라인 요소를 보존한다', async () => {
    assert.equal(await page.evaluate(() => document.querySelector('#footnote > [data-mgs="t"] sup a')?.getAttribute('href')), '#fn1');
    assert.equal(await page.evaluate(() => document.querySelector('#nested > [data-mgs="t"] a[href="/guide"] em')?.textContent), 'complete');
  });

  test('오류 없이 원상 복구된다', async () => {
    noProblems(page);
    await b.toggle(page);
    assert.equal(await page.evaluate(() => document.body.innerHTML), snapshot);
  });
});

describe('바뀌는 페이지', () => {
  let page;
  before(async () => {
    page = await b.open(srv.url('dynamic.html'));
    await b.toggle(page);
    await settle(page, { min: 4 });
  });
  after(() => page.close());

  test('열린 Shadow DOM과 iframe 안의 글도 번역한다', async () => {
    await page.waitForFunction(() => document.querySelector('#card').shadowRoot.querySelector('[data-mgs-state="done"]'));
    assert.equal(await page.evaluate(() => document.querySelector('#card').shadowRoot.querySelector('#in-shadow > [data-mgs="t"]').textContent), '[가] Paragraph inside an open shadow root.');
    const frame = page.frameLocator('#frame');
    await frame.locator('#in-frame > [data-mgs="t"][data-mgs-state="done"]').waitFor();
    assert.equal(await frame.locator('#in-frame > [data-mgs="t"]').textContent(), '[가] Paragraph inside an iframe document.');
  });

  test('나중에 추가된 문단을 번역한다', async () => {
    await page.evaluate(() => window.addItem('A brand new item appears.'));
    await page.waitForSelector('.item > [data-mgs="t"][data-mgs-state="done"]');
    assert.equal(await wrapIn(page, '.item'), '[가] A brand new item appears.');
  });

  test('먼저 번역한 제목과 문단을 뒤따르는 요청에 같이 보낸다', async () => {
    await page.evaluate(() => window.addItem('A late item checks the page memory __MEMO__ here.'));
    await page.waitForSelector('.item:last-child > [data-mgs="t"][data-mgs-state="done"]');
    assert.match(await wrapIn(page, '.item:last-child'), /^\[가:m[1-3]\] A late item/);
  });

  test('글이 바뀌면 번역을 새로 하고 옛 번역은 남기지 않는다', async () => {
    assert.equal(await wrapIn(page, '#ticker'), '[가] Counter text version one.');
    await page.evaluate(() => window.setTicker('Counter text version two.'));
    await page.waitForFunction(() => document.querySelector('#ticker > [data-mgs="t"]')?.textContent === '[가] Counter text version two.');
    assert.equal(await page.evaluate(() => document.querySelectorAll('#ticker [data-mgs="t"]').length), 1);
  });

  test('페이지가 번역을 지워도 다시 붙인다', async () => {
    assert.equal(await wrapIn(page, '#victim'), '[가] A framework re-renders this container.');
    await page.evaluate(() => window.wipeForeignChildren());
    assert.equal(await has(page, '#victim [data-mgs]'), false);
    await page.waitForSelector('#victim > [data-mgs="t"][data-mgs-state="done"]');
  });

  test('끄면 Shadow DOM과 iframe의 번역까지 지운다', async () => {
    noProblems(page);
    await b.toggle(page);
    await page.waitForFunction(() => !document.querySelector('[data-mgs]') && !document.querySelector('#card').shadowRoot.querySelector('[data-mgs]'));
    await page.frameLocator('#frame').locator('[data-mgs]').waitFor({ state: 'detached' });
  });
});

describe('캐시와 자동 번역', () => {
  test('같은 사이트 안에서 이동하면 번역이 유지되고, 다시 본 문단은 호스트를 부르지 않는다', async () => {
    const page = await b.open(srv.url('article.html'));
    await b.toggle(page);
    await settle(page, { min: 5 });
    const first = await b.usage();
    const count = (await wraps(page)).length;

    await page.reload({ waitUntil: 'load' });
    await settle(page, { min: count }); // 토글하지 않아도 켜진 채로 돌아온다
    const second = await b.usage();
    assert.equal(second.calls, first.calls, '다시 방문했을 때 호스트 호출이 늘면 안 된다');
    assert.ok(second.cached - first.cached >= count, `캐시 적중 ${second.cached - first.cached}개`);
    await b.toggle(page);
    await page.close();
  });

  test('항상 번역하도록 지정한 사이트는 열자마자 번역한다', async () => {
    await b.settings({ autoSites: ['127.0.0.1'] });
    const page = await b.open(srv.url('mixed.html'));
    await settle(page, { min: 10 });
    assert.ok((await wraps(page)).length >= 10);
    await b.settings({ autoSites: [] });
    await b.toggle(page);
    await page.close();
  });
});

describe('팝업', () => {
  test('팝업 버튼으로 켜고, 표시 방식을 바꾸면 열린 페이지에 바로 반영된다', async () => {
    const page = await b.open(srv.url('article.html'));
    const popup = await b.popup(page);
    await popup.waitForSelector('#toggle:not([disabled])');
    assert.equal(await popup.textContent('#toggle-label'), '이 페이지 번역');
    await popup.waitForFunction(() => document.querySelector('#host-dot').classList.contains('ok'));
    assert.match(await popup.textContent('#host-line'), /가짜 번역기/);

    await popup.click('#toggle');
    await popup.waitForFunction(() => document.querySelector('#toggle').getAttribute('aria-pressed') === 'true');
    await settle(page, { min: 5 });

    await popup.selectOption('#theme', 'underline');
    await page.waitForFunction(() => document.querySelector('#lead [data-mgs="i"]').style.textDecorationLine === 'underline');
    await popup.selectOption('#theme', 'plain');
    await page.waitForFunction(() => document.querySelector('#lead [data-mgs="i"]').style.textDecorationLine === '');

    await popup.click('#toggle');
    await page.waitForFunction(() => !document.querySelector('[data-mgs]'));
    await popup.close();
    await page.close();
  });
});

describe('서비스 선택', () => {
  // 가짜 호스트는 서비스 셋을 모두 가짜 번역기로 돌린다. 기본 서비스는 "[가]", 다른 서비스는 "[가:codex]"처럼 표시가 다르다.
  const options = (popup, sel) => popup.$$eval(`${sel} option`, (os) => os.map((o) => o.value));
  const translateOnce = async (page) => {
    await b.toggle(page);
    await settle(page, { min: 5 });
    const lead = await wrapIn(page, '#lead');
    await b.toggle(page);
    await page.waitForFunction(() => !document.querySelector('[data-mgs]'));
    return lead;
  };

  test('팝업에서 서비스를 바꾸면 그 서비스로 번역하고, 모델과 캐시는 서비스마다 따로 둔다', async () => {
    const page = await b.open(srv.url('article.html'));
    const popup = await b.popup(page);
    await popup.waitForFunction(() => document.querySelector('#host-dot').classList.contains('ok'));
    await popup.waitForFunction(() => document.querySelectorAll('#provider option').length === 4);
    assert.deepEqual(await options(popup, '#provider'), ['claude', 'chatgpt', 'codex', 'gemini'], '호스트가 알려 준 서비스가 뜬다');
    assert.equal(await popup.inputValue('#provider'), 'claude');
    assert.deepEqual(await options(popup, '#model'), ['haiku', 'sonnet', 'opus']);
    assert.match(await translateOnce(page), /^\[가\] /);

    // 서비스를 바꾸면 모델 목록이 그 서비스 것으로 바뀌고 기본 모델이 골라진다.
    await popup.selectOption('#provider', 'codex');
    await popup.waitForFunction(() => document.querySelector('#model').value === 'codex-main');
    assert.deepEqual(await options(popup, '#model'), ['codex-fast', 'codex-main']);
    await popup.selectOption('#model', 'codex-fast');
    await popup.waitForFunction(async () => (await chrome.storage.local.get('settings')).settings?.model === 'codex-fast');
    assert.match(await translateOnce(page), /^\[가:codex\] /, '다른 서비스가 저장한 번역을 쓰지 않고 새로 번역한다');

    // 돌아오면 그 서비스에서 마지막으로 고른 모델로 맞춰지고, 그때 번역한 문단은 캐시에서 나온다.
    await popup.selectOption('#provider', 'claude');
    await popup.waitForFunction(() => document.querySelector('#model').value === 'sonnet');
    const before = await b.usage();
    assert.match(await translateOnce(page), /^\[가\] /);
    assert.equal((await b.usage()).calls, before.calls, '호스트를 다시 부르지 않았다');
    await popup.selectOption('#provider', 'codex');
    await popup.waitForFunction(() => document.querySelector('#model').value === 'codex-fast');

    await b.settings({ provider: 'claude', model: 'sonnet', modelByProvider: {} });
    await popup.close();
    await page.close();
  });

  test('연결 버튼으로 서비스를 연결하면 모델이 뜨고 번역이 되며, 연결을 끊으면 다시 연결하라고 안내한다', async () => {
    // 가짜 호스트의 ChatGPT는 연결하기 전 상태로 시작한다. 실제로는 이 버튼이 OpenAI의 로그인 화면을 연다.
    const page = await b.open(srv.url('article.html'));
    const popup = await b.popup(page);
    await popup.waitForFunction(() => document.querySelector('#host-dot').classList.contains('ok'));
    // 속성이 아니라 화면에 실제로 보이는지를 본다. 스타일이 hidden 속성을 덮어쓰면 속성만으로는 숨지 않는다.
    const visible = (sel) => popup.isVisible(sel);
    assert.equal(await visible('#connect'), false, '이미 연결된 서비스에는 버튼이 없다');

    await popup.selectOption('#provider', 'chatgpt');
    await popup.waitForFunction(() => document.querySelector('#host-dot').classList.contains('bad'));
    await popup.waitForSelector('#connect', { state: 'visible' });
    assert.match(await popup.textContent('#host-line'), /연결돼 있지 않습니다/);
    assert.equal(await popup.textContent('#connect'), 'Continue with ChatGPT');
    assert.equal(await popup.isDisabled('#model'), true, '연결하기 전에는 고를 모델이 없다');

    await popup.click('#connect');
    await popup.waitForFunction(() => document.querySelector('#host-dot').classList.contains('ok') && document.querySelector('#model').value === 'chatgpt-main');
    assert.deepEqual([await visible('#connect'), await visible('#plan-line'), await visible('#plan-note')], [false, true, true]);
    assert.equal(await popup.getAttribute('#manage-usage', 'href'), 'https://chatgpt.com/settings/usage');
    await popup.click('#plan-ok');
    assert.equal(await visible('#plan-note'), false, '요금제 안내는 한 번만 보여 준다');
    assert.match(await translateOnce(page), /^\[가:chatgpt\] /);

    await popup.click('#disconnect');
    await popup.waitForSelector('#connect', { state: 'visible' });
    await b.toggle(page);
    const toast = await page.waitForSelector('[data-mgs="toast"]');
    assert.ok(toast, '연결이 끊긴 서비스로 번역하면 안내가 뜬다');
    await b.toggle(page);

    await b.settings({ provider: 'claude', model: 'sonnet', modelByProvider: {} });
    await popup.close();
    await page.close();
  });
});

describe('번역 지침', () => {
  test('팝업에 적은 지침이 프롬프트에 들어가고, 지침을 바꾸면 캐시를 쓰지 않고 새로 번역한다', async () => {
    const page = await b.open(srv.url('mixed.html'));
    await b.toggle(page);
    await page.waitForSelector('#instr > [data-mgs="t"][data-mgs-state="done"]');
    assert.match(await wrapIn(page, '#instr'), /^\[가:i없음\] /);
    await b.toggle(page);

    const popup = await b.popup(page);
    await popup.waitForSelector('#toggle:not([disabled])');
    await popup.fill('#instructions', 'latency는 지연 시간으로 옮긴다.');
    await popup.dispatchEvent('#instructions', 'change');
    await popup.waitForFunction(async () => (await chrome.storage.local.get('settings')).settings?.instructions === 'latency는 지연 시간으로 옮긴다.');

    await b.toggle(page);
    await page.waitForSelector('#instr > [data-mgs="t"][data-mgs-state="done"]');
    assert.match(await wrapIn(page, '#instr'), /^\[가:ilatency는 지연 시간으로 옮긴다\.\] /);
    await b.toggle(page);
    await b.settings({ instructions: '' });
    await popup.close();
    await page.close();
  });
});

describe('한 번 더 다듬기', () => {
  test('1차 번역 뒤에 다듬은 글로 바뀌고, 다듬은 글이 캐시에 남는다', async () => {
    await b.settings({ polish: true });
    const page = await b.open(srv.url('article.html'));
    await b.toggle(page);
    await settle(page, { min: 5 });
    assert.equal(await wrapIn(page, '#title'), '[다듬음] [가] Why the web needs a faster layout engine');
    assert.equal(await page.evaluate(() => document.querySelector('#lead > [data-mgs="t"] a')?.getAttribute('href')), 'https://example.com/layout');
    assert.match(await wrapIn(page, '#nopolish'), /^\[가\] Section two/, '다듬은 결과가 없으면 1차 번역으로 확정한다');
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('[data-mgs="t"]')].filter((w) => w.getAttribute('data-mgs-state') !== 'done').length), 0);
    assert.equal(await page.evaluate(() => document.querySelector('#lead [data-mgs="i"]').style.opacity), '', '확정본은 흐리게 표시하지 않는다');

    const before = await b.usage();
    await page.reload({ waitUntil: 'load' });
    await settle(page, { min: 5 });
    assert.equal(await wrapIn(page, '#title'), '[다듬음] [가] Why the web needs a faster layout engine');
    assert.equal((await b.usage()).calls, before.calls, '다시 방문하면 호출 없이 다듬은 글이 나온다');
    await b.toggle(page);
    await b.settings({ polish: false });
    await page.close();
  });
});

describe('확장 새로고침', () => {
  test('팝업 버튼이 확장을 다시 로드하고, 보던 탭을 새로고침해 번역을 이어 간다', async () => {
    const page = await b.open(srv.url('article.html'));
    await b.toggle(page);
    await settle(page, { min: 5 });
    await page.evaluate(() => {
      window.__beforeReload = true;
    });

    const popup = await b.popup(page);
    await popup.waitForSelector('#toggle[aria-pressed="true"]');
    await popup.click('#reload-ext').catch(() => {}); // 확장이 다시 로드되면서 팝업이 닫힌다

    await page.waitForFunction(() => window.__beforeReload === undefined, null, { timeout: 20_000 });
    await settle(page, { min: 5 }); // 다시 누르지 않아도 번역이 켜진 채로 돌아온다
    assert.equal(await wrapIn(page, '#lead') !== null, true);
    assert.equal(await b.inWorker(async () => (await chrome.storage.local.get('reloadAfterUpdate')).reloadAfterUpdate ?? null), null);
    await b.toggle(page);
    await page.close();
  });
});

describe('호스트가 등록되지 않았을 때', () => {
  test('번역을 멈추고 설치 방법을 안내한다', async () => {
    const bare = await launch({ host: 'none' });
    try {
      const page = await bare.open(srv.url('article.html'));
      await bare.toggle(page);
      await page.waitForSelector('[data-mgs="toast"]');
      assert.equal(await page.evaluate(() => document.querySelectorAll('[data-mgs="t"]').length), 0, '진행 표시가 남으면 안 된다');

      const popup = await bare.popup(page);
      await popup.waitForFunction(() => document.querySelector('#host-dot').classList.contains('bad'));
      // macOS에서는 amolla Helper 앱 설치 안내를, 그 밖에서는 npx 명령을 보여 준다
      assert.match(await popup.textContent('#host-line'), process.platform === 'darwin' ? /amolla Helper/ : /npx -y amolla-host/);
      assert.equal(await popup.isVisible('#copy-install'), true, '설치 안내 버튼이 보여야 한다');
    } finally {
      await bare.close();
    }
  });
});
