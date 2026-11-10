// 실제 Chromium에 확장을 로드하고, 임시 프로필에 네이티브 호스트를 등록해 처음부터 끝까지 돌린다.
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXTENSION_ID, writeLauncher, writeManifest } from '../../host/install.mjs';

const here = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(here, '..', '..');
export const EXTENSION_DIR = join(ROOT, 'extension');
export const FIXTURES = join(ROOT, 'test', 'fixtures');

export function findChromium() {
  if (process.env.AMOLLA_CHROMIUM) return process.env.AMOLLA_CHROMIUM;
  const cache = join(homedir(), 'Library', 'Caches', 'ms-playwright');
  const builds = existsSync(cache) ? readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort() : [];
  for (const build of builds.reverse()) {
    for (const arch of ['chrome-mac-arm64', 'chrome-mac', 'chrome-mac-x64']) {
      const bin = join(cache, build, arch, 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing');
      if (existsSync(bin)) return bin;
      const old = join(cache, build, arch, 'Chromium.app', 'Contents', 'MacOS', 'Chromium');
      if (existsSync(old)) return old;
    }
  }
  return undefined; // playwright가 자기 기본 빌드를 찾게 둔다
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };

/** 테스트용 페이지를 http://127.0.0.1로 서빙한다. 콘텐츠 스크립트는 file:// 에서 돌지 않는다. */
export async function serveFixtures() {
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (path === '/favicon.ico') {
      res.writeHead(204).end();
      return;
    }
    const file = join(FIXTURES, path === '/' ? 'article.html' : path);
    if (!file.startsWith(FIXTURES) || !existsSync(file)) {
      res.writeHead(404).end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(readFileSync(file));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  return { url: (p) => `http://127.0.0.1:${port}/${p}`, close: () => new Promise((r) => server.close(r)) };
}

/**
 * @param {object} o
 * @param {'fake'|'claude'|'none'} [o.host]  none이면 호스트를 등록하지 않는다 (미설치 상황 재현)
 */
export async function launch({ host = 'fake' } = {}) {
  const base = join(ROOT, 'test', '.profile');
  mkdirSync(base, { recursive: true });
  const profile = mkdtempSync(join(base, 'p-'));
  const logFile = join(profile, 'host.log');
  // 실행 스크립트에 로그 파일 경로가 박히므로 프로필마다 따로 만든다. 브라우저를 둘 띄워도 로그가 섞이지 않는다.
  const launcher = host === 'none' ? null : writeLauncher({ fake: host === 'fake', logFile, name: `amolla-host-test-${basename(profile)}` });
  if (launcher) writeManifest(join(profile, 'NativeMessagingHosts'), launcher);
  const context = await chromium.launchPersistentContext(profile, {
    executablePath: findChromium(),
    channel: 'chromium',
    headless: process.env.HEADED !== '1',
    viewport: { width: 1280, height: 800 },
    args: [`--disable-extensions-except=${EXTENSION_DIR}`, `--load-extension=${EXTENSION_DIR}`],
  });
  let sw = context.serviceWorkers().find((w) => w.url().includes(EXTENSION_ID));
  if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 15_000 });

  // 실제 사용 환경처럼 개발자 모드를 켠다. 꺼져 있으면 확장을 다시 로드할 때 Chrome이 압축해제 확장을 비활성화한다.
  // 프로필의 Preferences 파일에 미리 써 두는 방법은 통하지 않아서, 확장 관리 화면의 스위치와 같은 API를 부른다.
  const admin = await context.newPage();
  await admin.goto('chrome://extensions');
  await admin.evaluate(() => new Promise((resolve) => chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }, resolve)));
  await admin.close();

  const api = {
    context,
    sw: () => context.serviceWorkers().find((w) => w.url().includes(EXTENSION_ID)) || sw,
    hostLog: () => (existsSync(logFile) ? readFileSync(logFile, 'utf8') : ''),
    /** 페이지를 열고 콘솔 오류와 예외를 모은다. */
    async open(url) {
      const page = await context.newPage();
      page.problems = [];
      page.on('pageerror', (e) => page.problems.push(`pageerror: ${e.message}`));
      page.on('console', (m) => {
        if (m.type() === 'error') page.problems.push(`console: ${m.text()}`);
      });
      await page.goto(url, { waitUntil: 'load' });
      await page.bringToFront();
      return page;
    },
    /** 서비스 워커 안에서 함수를 실행한다. 워커가 쉬고 있으면 깨운다. */
    async inWorker(fn, arg) {
      for (let i = 0; i < 3; i++) {
        try {
          return await api.sw().evaluate(fn, arg);
        } catch (err) {
          if (i === 2) throw err;
          await new Promise((r) => setTimeout(r, 300));
        }
      }
    },
    async tabId(page) {
      await page.bringToFront();
      return api.inWorker(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id);
    },
    /** 그 페이지의 탭을 가리키는 팝업을 새 탭으로 연다. */
    async popup(page) {
      const tabId = await api.tabId(page);
      const popup = await context.newPage();
      await popup.goto(`chrome-extension://${EXTENSION_ID}/popup.html?tabId=${tabId}`);
      return popup;
    },
    async toggle(page) {
      const id = await api.tabId(page);
      return api.inWorker((tabId) => globalThis.mgs.toggleTab(tabId), id);
    },
    async settings(patch) {
      return api.inWorker((p) => globalThis.mgs.patchSettings(p), patch);
    },
    async usage() {
      return api.inWorker(async () => {
        const { usage = {} } = await chrome.storage.local.get('usage');
        const zero = { calls: 0, segs: 0, cached: 0, out: 0, in: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0, retried: 0, flawed: 0, failed: 0 };
        return { ...zero, ...(Object.values(usage)[0] || {}) };
      });
    },
    async close() {
      await context.close();
      rmSync(profile, { recursive: true, force: true });
      if (launcher) rmSync(launcher, { force: true });
    },
  };
  return api;
}

/**
 * www.youtube.com 요청을 가짜 플레이어 페이지와 자막 픽스처로 돌려준다. 실제 YouTube처럼 토큰(pot)이 없는
 * 자막 요청에는 빈 본문을 준다. 자동화된 브라우저에는 실제 YouTube가 자막을 주지 않아서 E2E는 이 가짜로 돈다.
 * @returns {{ requests: string[] }} 들어온 자막 요청의 쿼리 문자열
 */
export async function fakeYouTube(context) {
  const dir = join(FIXTURES, 'youtube');
  const requests = [];
  const html = (name) => readFileSync(join(dir, name));
  await context.route('https://www.youtube.com/**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/watch' || url.pathname.startsWith('/embed/')) return route.fulfill({ contentType: 'text/html; charset=utf-8', body: html('watch.html') });
    if (url.pathname === '/player.js') return route.fulfill({ contentType: 'text/javascript', body: html('player.js') });
    if (url.pathname !== '/api/timedtext') return route.fulfill({ status: 204, body: '' });
    requests.push(url.search);
    const q = url.searchParams;
    if (q.get('pot') !== 'TESTPOT' || q.get('c') !== 'WEB' || q.get('fmt') !== 'json3') return route.fulfill({ contentType: 'application/json', body: '' });
    // 토큰이 낡았을 때처럼 처음 몇 요청에는 빈 본문을 준다. flaky는 한 번 다시 받으면 풀리고, stubborn은 두 번을 통째로 실패한 뒤에 풀린다.
    const emptyFirst = { flaky: 2, stubborn: 8 }[q.get('v')];
    if (emptyFirst && requests.filter((r) => r.includes(`v=${q.get('v')}`)).length <= emptyFirst) return route.fulfill({ contentType: 'application/json', body: '' });
    const asr = q.get('kind') === 'asr';
    let body;
    if (q.get('v') === 'long1') {
      // 3초마다 한 문장씩 130줄. 미리 번역하는 범위와 탐색을 시험한다.
      body = JSON.stringify({ events: Array.from({ length: 130 }, (_, i) => ({ tStartMs: 1000 + i * 3000, dDurationMs: 2800, segs: [{ utf8: `Line ${i + 1} of the long talk.` }] })) });
    } else {
      const own = join(dir, `${emptyFirst ? 'manual1' : q.get('v')}.${q.get('lang')}${asr ? '.asr' : ''}.json`);
      body = readFileSync(existsSync(own) ? own : join(dir, 'asr1.en.asr.json'));
    }
    return route.fulfill({ contentType: 'application/json; charset=utf-8', body });
  });
  return { requests };
}

export const noProblems = (page) => assert.deepEqual(page.problems, [], '페이지 콘솔 오류나 예외가 없어야 한다');

/** YouTube 플레이어 위에 띄운 번역 자막의 상태. 자막 노드가 없으면 null */
export const subs = (page) =>
  page.evaluate(() => {
    const root = document.querySelector('[data-mgs-yt="subs"]');
    if (!root) return null;
    const box = root.querySelector('[data-mgs-yt="box"]');
    const visible = getComputedStyle(box).display !== 'none';
    const line = (role) => {
      const el = root.querySelector(`[data-mgs-yt="${role}"]`);
      return visible && el.getClientRects().length ? el.textContent : '';
    };
    return { visible, state: visible ? box.getAttribute('data-state') : null, src: line('src'), tgt: line('tgt'), stats: JSON.parse(root.getAttribute('data-mgs-stats') || 'null') };
  });

/** 페이지 안 번역 래퍼들의 상태. */
export const wraps = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-mgs="t"]')].map((w) => ({
      state: w.getAttribute('data-mgs-state'),
      text: w.textContent,
      parent: w.parentElement?.id || w.parentElement?.localName,
    })),
  );

/** 진행 중인 번역이 없어질 때까지 기다린다. */
export async function settle(page, { min = 1, timeout = 20_000 } = {}) {
  await page.waitForFunction(
    (min) => {
      const all = [...document.querySelectorAll('[data-mgs="t"]')];
      return all.length >= min && all.every((w) => w.getAttribute('data-mgs-state') === 'done');
    },
    min,
    { timeout },
  );
  await page.waitForTimeout(150); // 뒤따라오는 묶음이 있는지 한 번 더 본다
  await page.waitForFunction(() => [...document.querySelectorAll('[data-mgs="t"]')].every((w) => w.getAttribute('data-mgs-state') === 'done'), null, { timeout });
}
