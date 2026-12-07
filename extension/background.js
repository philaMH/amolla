// 서비스 워커. 탭별 번역 상태, 네이티브 호스트 연결, 요청 큐, 번역 캐시, 사용량 집계를 맡는다.
//
// 콘텐츠 스크립트는 번역할 문단 묶음을 포트로 보내기만 한다. 여기서 캐시에 있는 문단은 바로 돌려주고,
// 없는 문단만 호스트로 보낸다. 호스트는 고른 서비스(provider)의 CLI를 부른다. 다시 방문한 페이지는 호스트를 아예 깨우지 않는다.

const HOST = 'dev.amolla.host';
const DEFAULTS = Object.freeze({
  target: 'ko',
  provider: 'claude', // 번역에 쓸 서비스. 호스트가 아는 것 가운데 하나(claude, codex, gemini)
  // 자연스러움과 정확도 비교(eval/natural.mjs)에서 Sonnet이 Haiku를 20번 중 15번 이겼고 오역이 적었다. Haiku는 두 배쯤 빠르다.
  model: 'sonnet',
  modelByProvider: {}, // 서비스마다 마지막으로 고른 모델. 서비스를 바꿨다 돌아오면 그 모델로 돌아온다.
  effort: 'low',
  tone: 'plain', // 한국어 문체: plain(-다) | polite(-습니다)
  instructions: '', // 사용자가 팝업에 적는 번역 지침. 시스템 프롬프트 끝에 붙는다.
  polish: false, // 번역 뒤에 한 번 더 다듬는다. 더 자연스러워지는 문장이 있지만 호출과 시간이 두 배쯤 든다.
  concurrency: 4,
  theme: 'plain',
  skipChrome: true,
  // 제목을 먼저 번역해 용어를 맞춘다. 첫 화면 완성이 1~2초 늦어진다.
  // null이면 모델에 맡긴다: 기억을 잘 따르는 Sonnet·Opus에서는 켜고, Haiku에서는 끈다.
  consistency: null,
  autoSites: [],
  ytSubs: false, // YouTube 자막 번역. 플레이어의 버튼으로 켜고 끄며, 켜 두면 다음 영상에서도 유지된다.
  ytMode: 'both', // both(원문과 번역) | target(번역만)
  ytAhead: 180, // 재생 위치보다 몇 초 앞까지 미리 번역해 둘지
});
const HOST_IDLE_MS = 90_000;
const CACHE_MAX = 60_000;

// ---------- 설정 ----------

let settingsCache = null;
/** 호스트가 알려 준 서비스 목록. 팝업을 열자마자 그릴 수 있게 저장해 두고, 설정과 함께 읽는다. */
let providersCache = [];
async function getSettings() {
  if (!settingsCache) {
    const { settings, providers } = await chrome.storage.local.get(['settings', 'providers']);
    settingsCache = { ...DEFAULTS, ...(settings || {}) };
    providersCache = providers || [];
  }
  return settingsCache;
}
/** 새 목록에 버전이나 모델이 없으면(hello의 가벼운 목록) 전에 받아 둔 값을 남긴다. */
async function rememberProviders(list) {
  await getSettings();
  const old = new Map(providersCache.map((p) => [p.id, p]));
  providersCache = list.map((p) => ({ ...old.get(p.id), ...p }));
  await chrome.storage.local.set({ providers: providersCache });
}
/** 콘텐츠 스크립트와 팝업에 넘길 때는 자동값을 풀어서 주고, 오류 안내에 쓸 서비스 이름을 붙인다. getSettings 뒤에 부른다. */
function resolved(s) {
  const p = providersCache.find((x) => x.id === s.provider);
  return { ...s, consistency: s.consistency ?? s.model !== 'haiku', providerLabel: p?.label || s.provider, providerCli: p?.cli || null, providerConnect: p?.connect || null };
}
async function patchSettings(patch) {
  const next = { ...(await getSettings()), ...patch };
  settingsCache = next;
  await chrome.storage.local.set({ settings: next });
  return next;
}

// ---------- 탭 상태 ----------
// 탭에서 번역을 켜면 같은 호스트명 안에서 이동하는 동안 유지한다. 다른 사이트로 가면 꺼진다.

const tabKey = (tabId) => `tab:${tabId}`;
async function getTabHost(tabId) {
  const key = tabKey(tabId);
  return (await chrome.storage.session.get(key))[key] || null;
}
async function setTabHost(tabId, hostname) {
  if (hostname) await chrome.storage.session.set({ [tabKey(tabId)]: hostname });
  else await chrome.storage.session.remove(tabKey(tabId));
}
chrome.tabs.onRemoved.addListener((tabId) => void chrome.storage.session.remove(tabKey(tabId)));

function setBadge(tabId, on) {
  chrome.action.setBadgeBackgroundColor({ tabId, color: '#2f6f4f' }).catch(() => {});
  chrome.action.setBadgeText({ tabId, text: on ? '가' : '' }).catch(() => {});
}

async function setTabEnabled(tabId, enabled, hostname) {
  const settings = await getSettings();
  await setTabHost(tabId, enabled ? hostname || '*' : null);
  setBadge(tabId, enabled);
  if (enabled) warmHost(settings);
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'set', enabled, settings: resolved(settings) });
    return true;
  } catch {
    return false; // 콘텐츠 스크립트가 없는 페이지 (chrome://, 웹 스토어, 설치 전에 열린 탭)
  }
}

/** 탭의 맨 위 프레임에 번역 상태를 묻는다. 콘텐츠 스크립트가 없는 탭이면 null */
async function queryPage(tabId) {
  try {
    return await chrome.tabs.sendMessage(tabId, { type: 'query' }, { frameId: 0 });
  } catch {
    return null;
  }
}

async function toggleTab(tabId) {
  const page = await queryPage(tabId);
  if (!page) return { ok: false, reason: 'no_content_script' };
  const enabled = !page.enabled;
  await setTabEnabled(tabId, enabled, page.hostname);
  return { ok: true, enabled };
}

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== 'toggle-translate') return;
  const target = tab || (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (target?.id != null) await toggleTab(target.id);
});

// ---------- 네이티브 호스트 ----------

let port = null;
let hostInfo = null; // 마지막 hello 응답
let helloWaiters = [];
let statusWaiters = [];
let providersWaiters = [];
const loginWaiters = new Map(); // 서비스 id → 로그인이 끝나기를 기다리는 함수들. 사용자가 브라우저에서 마칠 때까지 몇 분 걸릴 수 있다.
let logoutWaiters = [];
let idleTimer = null;
const requests = new Map(); // 요청 id → { onSeg, onPartial, resolve, reject }
let nextRequestId = 1;

function hostErrorFrom(message) {
  const m = String(message || '');
  if (/not found/i.test(m)) return { code: 'host_missing', message: m };
  if (/forbidden/i.test(m)) return { code: 'host_forbidden', message: m };
  if (/exited|failed to start/i.test(m)) return { code: 'host_exited', message: m };
  return { code: 'host_disconnected', message: m || 'disconnected' };
}

/** 호스트에 연결을 건다. 걸지도 못했으면 그 오류({ code, message })를 돌려준다. */
function connectHost() {
  if (port) return null;
  try {
    port = chrome.runtime.connectNative(HOST);
  } catch (err) {
    return hostErrorFrom(err?.message);
  }
  const mine = port;
  mine.onMessage.addListener(onHostMessage);
  // 호스트가 죽거나 등록이 안 돼 있을 때만 불린다. 우리가 유휴로 끊을 때는 불리지 않는다.
  mine.onDisconnect.addListener(() => {
    const err = hostErrorFrom(chrome.runtime.lastError?.message);
    if (port !== mine) return;
    port = null;
    hostInfo = null;
    for (const w of helloWaiters) w.reject(err);
    helloWaiters = [];
    for (const w of statusWaiters) w.resolve(null);
    for (const w of providersWaiters) w(null);
    for (const waiters of loginWaiters.values()) for (const w of waiters) w({ done: true, ok: false, code: err.code, message: err.message });
    for (const w of logoutWaiters) w(null);
    statusWaiters = [];
    providersWaiters = [];
    loginWaiters.clear();
    logoutWaiters = [];
    for (const [, r] of requests) r.reject(err);
    requests.clear();
  });
  mine.postMessage({ type: 'hello' });
  return null;
}

function ensureHost() {
  if (port && hostInfo) return Promise.resolve(hostInfo);
  const failed = connectHost();
  if (failed) return Promise.reject(failed);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject({ code: 'host_timeout', message: 'native host did not answer' }), 8000);
    helloWaiters.push({
      resolve: (v) => (clearTimeout(timer), resolve(v)),
      reject: (e) => (clearTimeout(timer), reject(e)),
    });
  });
}

function touchHost() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (requests.size || queue.length || inflight || loginWaiters.size) return touchHost(); // 로그인을 기다리는 동안에는 끊지 않는다
    if (!port) return;
    port.disconnect();
    port = null;
    hostInfo = null;
  }, HOST_IDLE_MS);
}

function onHostMessage(msg) {
  touchHost();
  if (msg.type === 'hello') {
    hostInfo = msg;
    chrome.storage.local.set({ promptVersion: msg.promptVersion, subsVersion: msg.subsVersion ?? 0 });
    if (Array.isArray(msg.providers)) void rememberProviders(msg.providers);
    for (const w of helloWaiters) w.resolve(msg);
    helloWaiters = [];
    return;
  }
  if (msg.type === 'status') {
    // 팝업에서 서비스를 연달아 바꾸면 답이 여럿 오간다. 물어본 서비스의 답만 받는다.
    const mine = statusWaiters.filter((w) => w.provider === msg.provider);
    statusWaiters = statusWaiters.filter((w) => w.provider !== msg.provider);
    for (const w of mine) w.resolve(msg);
    return;
  }
  if (msg.type === 'providers') {
    for (const w of providersWaiters) w(msg);
    providersWaiters = [];
    return;
  }
  if (msg.type === 'login') {
    // 호스트가 로그인 주소를 주면 지금 쓰는 브라우저에 탭으로 연다. OpenAI의 인증 주소만 연다.
    if (typeof msg.url === 'string' && loginWaiters.has(msg.provider) && msg.url.startsWith('https://auth.openai.com/')) void chrome.tabs.create({ url: msg.url });
    if (!msg.done) return;
    const waiters = loginWaiters.get(msg.provider) || [];
    loginWaiters.delete(msg.provider);
    for (const w of waiters) w(msg);
    return;
  }
  if (msg.type === 'logout') {
    for (const w of logoutWaiters) w(msg);
    logoutWaiters = [];
    return;
  }
  const r = requests.get(msg.id);
  if (!r) return;
  if (msg.type === 'seg') r.onSeg(msg);
  else if (msg.type === 'partial') r.onPartial(msg);
  else if (msg.type === 'done') {
    requests.delete(msg.id);
    r.resolve(msg);
  } else if (msg.type === 'error') {
    requests.delete(msg.id);
    r.reject({ code: msg.code, message: msg.message });
  }
}

async function warmHost(settings, mode) {
  try {
    await ensureHost();
    port?.postMessage({ type: 'warm', provider: settings.provider, model: settings.model, effort: settings.effort, target: settings.target, tone: settings.tone, instructions: settings.instructions, mode, n: 2 });
    touchHost();
  } catch {}
}

/** 번역을 쓰는 중이면(최근 10분) 다음 페이지에서 단축키를 누르기 전에 CLI 프로세스를 띄워 둔다. */
async function warmIfRecent(settings) {
  const { lastTranslateAt = 0 } = await chrome.storage.session.get('lastTranslateAt');
  if (Date.now() - lastTranslateAt < 10 * 60_000) void warmHost(settings);
}

async function hostStatus() {
  try {
    await ensureHost();
  } catch (err) {
    return { ok: false, error: err };
  }
  const { provider } = await getSettings();
  const ask = (msg, ms, wait) =>
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), ms);
      wait((answer) => (clearTimeout(timer), resolve(answer)));
      port?.postMessage(msg);
    });
  // 서비스 목록은 CLI마다 버전과 모델을 물어야 해서 로그인 상태보다 늦게 온다.
  const [status, detail] = await Promise.all([
    ask({ type: 'status', provider }, 6000, (resolve) => statusWaiters.push({ provider, resolve })),
    ask({ type: 'providers' }, 12_000, (resolve) => providersWaiters.push(resolve)),
  ]);
  if (detail?.providers) await rememberProviders(detail.providers);
  return { ok: true, info: hostInfo, status, providers: providersCache };
}

/**
 * 그 서비스의 로그인을 시작하고 끝날 때까지 기다린다. CLI 서비스는 CLI가 그 회사의 로그인 화면을 열고,
 * ChatGPT는 호스트가 준 주소를 탭으로 연다. 토큰은 확장으로 오지 않는다.
 */
async function connectProvider(provider) {
  try {
    await ensureHost();
  } catch (error) {
    return { ok: false, code: error.code, message: error.message };
  }
  const result = await new Promise((resolve) => {
    const first = !loginWaiters.has(provider);
    loginWaiters.set(provider, [...(loginWaiters.get(provider) || []), resolve]);
    if (first) port?.postMessage({ type: 'login', provider });
    touchHost();
  });
  // 연결되면 모델 목록이 생긴다. 팝업이 닫혀 있어도 다음에 열 때 바로 보이게 받아 둔다.
  if (result.ok) await hostStatus();
  return { ok: result.ok === true, plan: result.plan !== false, code: result.code || null, message: result.message || null };
}

async function disconnectProvider(provider) {
  try {
    await ensureHost();
  } catch (error) {
    return { ok: false };
  }
  const result = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 15_000);
    logoutWaiters.push((answer) => (clearTimeout(timer), resolve(answer)));
    port?.postMessage({ type: 'logout', provider });
  });
  await hostStatus();
  return { ok: result?.ok === true, revoked: result?.revoked === true };
}

/**
 * 호스트에 번역을 요청한다. 세그먼트가 완성될 때마다 onSeg가 불린다. 호스트가 연결된 뒤에(ensureHost) 부른다.
 * 기다리지 않고 요청 id를 돌려주므로, 부른 쪽이 그 id를 바로 적어 두면 취소할 수 없는 요청이 생기지 않는다.
 */
function hostTranslate(params, { onSeg, onPartial }) {
  const id = nextRequestId++;
  const done = new Promise((resolve, reject) => requests.set(id, { onSeg, onPartial, resolve, reject }));
  port.postMessage({ type: 'translate', id, ...params });
  touchHost();
  return { id, done };
}

// ---------- 요청 큐 ----------
// 화면에 보이는 묶음(priority 0)을 먼저 보내고, 동시에 보내는 수를 제한한다.

const queue = [];
let inflight = 0;

function enqueue(priority, run) {
  queue.push({ priority, run });
  queue.sort((a, b) => a.priority - b.priority); // 안정 정렬이라 우선순위가 같으면 들어온 순서대로 남는다
  void pump();
}
let inflightLow = 0; // 화면 밖을 미리 번역하는 요청 수
async function pump() {
  const { concurrency } = await getSettings();
  while (inflight < concurrency && queue.length) {
    // 미리 번역하는 요청이 자리를 다 차지하지 않게 하나는 보이는 문단용으로 남긴다.
    const i = queue.findIndex((job) => job.priority === 0 || inflightLow < Math.max(1, concurrency - 1));
    if (i < 0) break;
    const [job] = queue.splice(i, 1);
    const low = job.priority > 0;
    inflight += 1;
    if (low) inflightLow += 1;
    job.run().finally(() => {
      inflight -= 1;
      if (low) inflightLow -= 1;
      void pump();
    });
  }
}

// ---------- 번역 캐시 (IndexedDB) ----------

let dbPromise = null;
function db() {
  dbPromise ||= new Promise((resolve, reject) => {
    const req = indexedDB.open('mgs-cache', 1);
    req.onupgradeneeded = () => {
      const store = req.result.createObjectStore('t', { keyPath: 'k' });
      store.createIndex('ts', 'ts');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function sha(text) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  let out = '';
  for (let i = 0; i < 16; i++) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}
const cacheKey = (promptVersion, model, target, tone, instructions, polish, text) => sha(`${promptVersion}\n${model}\n${target}\n${tone}\n${instructions}\n${polish ? 'polish' : ''}\n${text}`);
/** 캐시 키의 모델 자리에 서비스를 함께 넣는다. claude는 서비스를 고르기 전에 저장한 번역을 그대로 쓰도록 모델 이름만 쓴다. */
const cacheModel = (provider, model) => (provider === 'claude' ? model : `${provider}:${model}`);

async function cacheGetMany(keys) {
  const store = (await db()).transaction('t', 'readonly').objectStore('t');
  return Promise.all(
    keys.map(
      (k) =>
        new Promise((resolve) => {
          const req = store.get(k);
          req.onsuccess = () => resolve(req.result?.v ?? null);
          req.onerror = () => resolve(null);
        }),
    ),
  );
}
async function cachePut(k, v) {
  try {
    (await db()).transaction('t', 'readwrite').objectStore('t').put({ k, v, ts: Date.now() });
  } catch {}
}
async function cachePrune() {
  const store = (await db()).transaction('t', 'readwrite').objectStore('t');
  const count = await new Promise((r) => {
    const q = store.count();
    q.onsuccess = () => r(q.result);
    q.onerror = () => r(0);
  });
  let excess = count - CACHE_MAX;
  if (excess <= 0) return;
  store.index('ts').openCursor().onsuccess = (e) => {
    const cur = e.target.result;
    if (!cur || excess <= 0) return;
    cur.delete();
    excess -= 1;
    cur.continue();
  };
}
async function cacheClear() {
  (await db()).transaction('t', 'readwrite').objectStore('t').clear();
}
chrome.runtime.onStartup.addListener(() => void cachePrune());
chrome.runtime.onInstalled.addListener(({ reason }) => {
  void cachePrune();
  // 배포용으로 빌드한 확장(스토어용, 사이드로드용)을 처음 설치했을 때만 안내 페이지를 연다. 로컬 호스트를 따로 설치해야
  // 번역이 되기 때문이다. scripts/build-store.mjs가 배포용에만 build.json을 넣는다. 저장소의 extension/ 폴더를 바로 올린
  // 개발용에는 없다. 개발자는 README대로 호스트를 등록했고, 테스트가 띄운 브라우저에서 안내 페이지가 호스트를 깨우면 안 된다.
  if (reason === chrome.runtime.OnInstalledReason.INSTALL) {
    void fetch(chrome.runtime.getURL('build.json'))
      .then((r) => (r.ok ? chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') }) : null))
      .catch(() => {});
  }
});

// ---------- 사용량 ----------

const today = () => new Date().toLocaleDateString('sv-SE'); // YYYY-MM-DD (로컬 날짜)
let usageWrite = Promise.resolve();
function addUsage(delta) {
  usageWrite = usageWrite.then(async () => {
    const { usage = {} } = await chrome.storage.local.get('usage');
    const day = (usage[today()] ||= { calls: 0, in: 0, out: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0, segs: 0, cached: 0 });
    for (const [k, v] of Object.entries(delta)) day[k] = (day[k] || 0) + (v || 0);
    const days = Object.keys(usage).sort();
    for (const d of days.slice(0, Math.max(0, days.length - 30))) delete usage[d];
    await chrome.storage.local.set({ usage });
  });
  return usageWrite;
}

// ---------- 콘텐츠 스크립트 포트 ----------

chrome.runtime.onConnect.addListener((cport) => {
  if (cport.name !== 'mgs') return;
  const live = new Set(); // 이 프레임이 건 호스트 요청 id
  let open = true;
  const post = (msg) => {
    if (!open) return;
    try {
      cport.postMessage(msg);
    } catch {}
  };
  cport.onDisconnect.addListener(() => {
    open = false;
    for (const id of live) port?.postMessage({ type: 'cancel', id });
    live.clear();
  });
  cport.onMessage.addListener((msg) => {
    if (msg.type === 'translate') void handleBatch(msg, { post, live, isOpen: () => open });
  });
});

async function handleBatch(msg, { post, live, isOpen }) {
  const settings = await getSettings();
  const { provider, model, effort, target, tone } = settings;
  const instructions = String(settings.instructions || '').trim().slice(0, 1500);
  // 영상 자막(mode: 'subs')은 자막 프롬프트로 번역한다. 문체 설정과 다듬기는 쓰지 않으므로 캐시 키에서도 뺀다.
  const subs = msg.mode === 'subs';
  const mode = subs ? 'subs' : undefined;
  const polish = !subs && settings.polish === true;
  let { promptVersion, subsVersion } = await chrome.storage.local.get(['promptVersion', 'subsVersion']);
  if ((subs ? subsVersion : promptVersion) == null) {
    try {
      const info = await ensureHost();
      promptVersion = info.promptVersion;
      subsVersion = info.subsVersion ?? 0;
    } catch (error) {
      return post({ type: 'batchDone', batch: msg.batch, ok: false, error });
    }
  }

  const items = msg.items;
  const keys = await Promise.all(items.map((it) => cacheKey(subs ? `subs${subsVersion}` : promptVersion, cacheModel(provider, model), target, subs ? '' : tone, instructions, polish, it.text)));
  const hits = await cacheGetMany(keys);
  const misses = [];
  let cached = 0;
  items.forEach((it, i) => {
    if (hits[i] != null) {
      cached += 1;
      post({ type: 'seg', sid: it.sid, text: hits[i], cached: true });
    } else misses.push({ ...it, key: keys[i] });
  });
  if (cached) void addUsage({ cached, segs: cached });
  if (!misses.length) return post({ type: 'batchDone', batch: msg.batch, ok: true, cached, sent: 0 });

  enqueue(msg.priority || 0, async () => {
    if (!isOpen()) return;
    // 모델에는 1부터 시작하는 짧은 id를 준다.
    const segments = misses.map((it, i) => ({ id: i + 1, text: it.text }));
    let requestId = null;
    try {
      await ensureHost();
      if (!isOpen()) return; // 호스트를 기다리는 사이에 페이지가 떠났다. 보내 봐야 받을 곳이 없다.
      const { id, done } = hostTranslate(
        { provider, model, effort, target, tone, instructions, polish, mode, hedge: subs && msg.hedge === true, segments, context: msg.context },
        {
          onSeg: (s) => {
            const it = misses[s.sid - 1];
            if (!it) return;
            post({ type: 'seg', sid: it.sid, text: s.text, issue: s.issue, error: s.error, draft: s.draft });
            // 1차 번역(draft)은 저장하지 않는다. 다듬은 확정본만 캐시에 넣는다.
            if (s.text && !s.issue && !s.error && !s.draft) void cachePut(it.key, s.text);
          },
          onPartial: (p) => {
            const it = misses[p.sid - 1];
            if (it) post({ type: 'partial', sid: it.sid, text: p.text });
          },
        },
      );
      requestId = id;
      live.add(id);
      const res = await done;
      const flawed = Object.values(res.stats?.issues || {}).reduce((a, b) => a + b, 0);
      void addUsage({ ...res.usage, segs: misses.length, retried: res.stats?.retried, failed: res.stats?.failed, flawed });
      // 페이지 번역을 쓰는 중인지 보는 값이다(다음 페이지에서 프로세스를 미리 띄운다). 자막 번역은 세지 않는다.
      if (!subs) void chrome.storage.session.set({ lastTranslateAt: Date.now() });
      post({ type: 'batchDone', batch: msg.batch, ok: true, cached, sent: misses.length, ms: res.ms, stats: res.stats });
    } catch (error) {
      post({ type: 'batchDone', batch: msg.batch, ok: false, error: { code: error?.code || 'error', message: error?.message || String(error) } });
    } finally {
      if (requestId != null) live.delete(requestId);
    }
  });
}

// ---------- 단발 메시지 (콘텐츠 스크립트, 팝업) ----------

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const reply = (p) => {
    p.then(sendResponse, (err) => sendResponse({ ok: false, error: String(err?.message || err) }));
    return true;
  };
  switch (msg?.type) {
    case 'hello': // 콘텐츠 스크립트가 로드되며 보낸다
      return reply(
        (async () => {
          const tabId = sender.tab?.id;
          const settings = await getSettings();
          if (tabId == null) return { enabled: false, settings: resolved(settings) };
          let host = await getTabHost(tabId);
          if (msg.top) {
            const auto = settings.autoSites.includes(msg.hostname);
            const keep = host === msg.hostname || host === '*';
            host = auto || keep ? msg.hostname : null;
            await setTabHost(tabId, host);
            setBadge(tabId, Boolean(host));
            if (host) void warmHost(settings);
            else void warmIfRecent(settings);
          }
          return { enabled: Boolean(host), settings: resolved(settings) };
        })(),
      );
    case 'yt:hello': // YouTube 자막 스크립트가 로드되며, 그리고 설정이 바뀔 때마다 보낸다
      return reply(getSettings().then((settings) => ({ settings: resolved(settings) })));
    case 'yt:set': {
      // 플레이어의 버튼. 자막 설정만 바꿀 수 있다.
      const patch = {};
      if (typeof msg.patch?.ytSubs === 'boolean') patch.ytSubs = msg.patch.ytSubs;
      if (msg.patch?.ytMode === 'both' || msg.patch?.ytMode === 'target') patch.ytMode = msg.patch.ytMode;
      return reply(patchSettings(patch).then((settings) => ({ settings: resolved(settings) })));
    }
    case 'yt:warm': // 번역할 자막이 있는 영상에서만 온다 (yt-subs.js의 start와 keepWarm)
      return reply(getSettings().then((settings) => warmHost(settings, 'subs')).then(() => ({ ok: true })));
    case 'popup:state':
      return reply(
        (async () => {
          const settings = await getSettings();
          const page = await queryPage(msg.tabId);
          const { usage = {} } = await chrome.storage.local.get('usage');
          return { settings: resolved(settings), page, usage: usage[today()] || null, providers: providersCache };
        })(),
      );
    case 'popup:host':
      return reply(hostStatus());
    case 'popup:connect':
      return reply(connectProvider(String(msg.provider)));
    case 'popup:disconnect':
      return reply(disconnectProvider(String(msg.provider)));
    case 'popup:toggle':
      return reply(toggleTab(msg.tabId));
    case 'popup:settings':
      return reply(
        (async () => {
          const settings = await patchSettings(msg.patch);
          // 표시 방식은 열려 있는 탭에 바로 반영한다. 언어와 모델은 다음 번역부터 적용된다.
          for (const tab of await chrome.tabs.query({})) {
            if (tab.id != null && (await getTabHost(tab.id))) chrome.tabs.sendMessage(tab.id, { type: 'settings', settings: resolved(settings) }).catch(() => {});
          }
          return { settings: resolved(settings) };
        })(),
      );
    case 'popup:clearCache':
      return reply(cacheClear().then(() => ({ ok: true })));
    default:
      return false;
  }
});

// 팝업의 "확장 새로고침"으로 다시 로드된 직후라면, 그때 보던 탭을 새로고침해 새 콘텐츠 스크립트를 넣는다.
chrome.storage.local.get('reloadAfterUpdate').then(async ({ reloadAfterUpdate: pending }) => {
  if (!pending) return;
  await chrome.storage.local.remove('reloadAfterUpdate');
  if (pending.hostname) await setTabHost(pending.tabId, pending.hostname);
  chrome.tabs.reload(pending.tabId).catch(() => {});
});

// 테스트와 디버깅용. 서비스 워커 콘솔에서 mgs.toggleTab(tabId) 식으로 부를 수 있다.
globalThis.mgs = { toggleTab, setTabEnabled, getSettings, patchSettings, cacheClear, hostStatus };
