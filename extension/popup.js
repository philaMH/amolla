const $ = (id) => document.getElementById(id);
const send = (msg) => chrome.runtime.sendMessage(msg);

const params = new URLSearchParams(location.search);
const tabId = params.has('tabId') ? Number(params.get('tabId')) : (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id;

let settings = null;
let page = null;
let providers = []; // 호스트가 알려 준 서비스 목록. 지난번에 받아 둔 것으로 먼저 그리고, 호스트가 답하면 고쳐 그린다.

// 스토어에서 설치한 사람이 그대로 따라 칠 명령. 저장소에서 개발할 때는 node host/install.mjs로 같은 일을 한다.
const INSTALL = 'npx -y amolla-host';
// macOS에서는 Node가 필요 없는 amolla Helper 앱으로 안내한다. 내려받기와 허용 순서는 안내 페이지에 있다.
const IS_MAC = navigator.userAgentData ? navigator.userAgentData.platform === 'macOS' : /Mac/.test(navigator.platform);
const HOST_HELP = {
  host_missing: IS_MAC
    ? ['번역을 맡을 amolla Helper 앱이 아직 없습니다. 아래 버튼으로 설치 안내를 열어 앱을 내려받아 한 번 열어 주세요.']
    : ['번역을 맡을 로컬 호스트가 아직 없습니다. Node.js 20 이상을 설치하고 터미널에서 ', { code: INSTALL }, '를 실행한 뒤 이 창을 다시 여세요.'],
  host_forbidden: ['로컬 호스트가 이 확장을 허용하지 않습니다. 터미널에서 ', { code: INSTALL }, '를 다시 실행하세요.'],
  host_exited: ['로컬 호스트가 시작되지 못했습니다. Node.js를 옮기거나 업그레이드했다면 ', { code: INSTALL }, '를 다시 실행하세요.'],
  host_timeout: ['로컬 호스트가 응답하지 않습니다.'],
};
const PLAN = { max: 'Max', pro: 'Pro', team: 'Team', enterprise: 'Enterprise', ultra: 'Ultra' };
// 호스트를 아직 못 만났을 때 고른 값만이라도 보여 주기 위한 이름
const KNOWN_MODELS = { haiku: 'Haiku · 빠름', sonnet: 'Sonnet · 용어 정확', opus: 'Opus · 가장 느림' };

const provider = () => providers.find((p) => p.id === settings.provider) || null;
const defaultModel = (p) => (p?.models || []).find((m) => m.default)?.id || p?.models?.[0]?.id || null;

function setOptions(select, options, value) {
  select.replaceChildren(...options.map(([v, label]) => new Option(label, v)));
  select.value = value;
}

function fmt(n) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function renderPage() {
  const toggle = $('toggle');
  const note = $('page-note');
  if (!page) {
    toggle.disabled = true;
    $('auto-site').disabled = true;
    note.hidden = false;
    note.textContent = '이 탭에서는 번역할 수 없습니다. 브라우저 내부 페이지가 아니라면 새로고침한 뒤 다시 시도하세요.';
    return;
  }
  toggle.disabled = false;
  toggle.setAttribute('aria-pressed', String(page.enabled));
  $('toggle-label').textContent = page.enabled ? '번역 끄기' : '이 페이지 번역';
  $('site-name').textContent = page.hostname || '이 사이트';
  $('auto-site').disabled = !page.hostname;
  $('auto-site').checked = settings.autoSites.includes(page.hostname);
  const c = page.counts;
  if (page.error) {
    note.hidden = false;
    note.textContent = '번역이 멈췄습니다. 페이지 오른쪽 아래 안내를 확인하세요.';
  } else if (page.enabled && c?.total) {
    note.hidden = false;
    note.textContent = `찾은 문단 ${c.total}개 중 ${c.done}개 번역됨. 나머지는 스크롤하면 번역합니다.`;
  } else note.hidden = true;
}

/** 서비스와 모델 선택. 고른 값이 목록에 없어도(호스트를 못 만났거나 CLI에서 모델이 빠졌거나) 그 값은 보여 준다. */
function renderProvider() {
  const list = providers.map((p) => [p.id, p.installed ? p.label : `${p.label} · 설치 안 됨`]);
  if (!list.some(([id]) => id === settings.provider)) list.push([settings.provider, settings.providerLabel || settings.provider]);
  setOptions($('provider'), list, settings.provider);
  const p = provider();
  const models = (p?.models || []).map((m) => [m.id, m.label || m.id]);
  // 설치되지 않았거나 쓸 모델이 없는 서비스에서는 고를 것이 없다. 다른 서비스에서 쓰던 모델 이름을 보여 주지 않는다.
  const none = Boolean(p) && !models.length;
  if (none) models.push([settings.model, '—']);
  else if (!models.some(([id]) => id === settings.model)) models.push([settings.model, KNOWN_MODELS[settings.model] || settings.model]);
  setOptions($('model'), models, settings.model);
  $('model').disabled = none;
}

function renderSettings() {
  $('target').value = settings.target;
  renderProvider();
  $('theme').value = settings.theme;
  $('tone').value = settings.tone;
  $('tone-row').hidden = settings.target !== 'ko';
  $('skip-chrome').checked = settings.skipChrome;
  $('consistency').checked = settings.consistency;
  $('polish').checked = settings.polish === true;
  $('yt-subs').checked = settings.ytSubs === true;
  $('yt-mode').value = settings.ytMode;
  if (document.activeElement !== $('instructions')) $('instructions').value = settings.instructions || '';
}

function renderUsage(u) {
  if (!u) {
    $('usage-line').textContent = '오늘 사용량 없음';
    return;
  }
  const parts = [`오늘 호출 ${u.calls}회`, `출력 ${fmt(u.out)} 토큰`];
  if (u.cached) parts.push(`캐시로 아낀 문단 ${fmt(u.cached)}개`);
  if (u.costUsd) parts.push(`API 요금 환산 $${u.costUsd.toFixed(3)}`);
  $('usage-line').textContent = parts.join(' · ');
}

/**
 * 호스트 상태를 한 줄로 풀어 쓴다.
 * 호스트가 준 값(버전, 구독 종류)이 들어가는 줄은 text로 돌려줘서 마크업으로 해석되지 않게 한다.
 */
function hostMessage(res) {
  if (!res?.ok) return { ok: false, parts: HOST_HELP[res?.error?.code] || ['로컬 호스트에 연결하지 못했습니다.'], install: res?.error?.code === 'host_missing' };
  const p = provider();
  const s = res.status;
  // 가짜 번역기도 연결하기 전의 서비스는 아래의 보통 경로로 안내한다(연결 버튼을 시험할 수 있게).
  if (res.info?.fake && s?.loggedIn !== false) return { ok: true, text: '테스트용 가짜 번역기에 연결됨', plan: Boolean(p) && !p.cli };
  if (!p) return { ok: false, text: `호스트가 ${settings.provider} 서비스를 모릅니다. 저장소를 갱신했다면 확장을 새로고침하세요.` };
  // CLI 없이 도는 서비스(ChatGPT). 팝업의 버튼으로 연결한다.
  if (!p.cli) {
    if (!s?.loggedIn) {
      const text = s?.reason === 'plan_disabled' ? '로그인은 됐지만 ChatGPT 요금제 사용이 허용되지 않았습니다. 다시 연결하면서 허용해 주세요.' : `${p.label} 계정이 연결돼 있지 않습니다.`;
      return { ok: false, text, connect: true };
    }
    if (!p.models?.length) return { ok: false, text: '이 계정에서 쓸 수 있는 모델을 받지 못했습니다. 잠시 뒤 팝업을 다시 열어 보세요.', plan: true };
    return { ok: true, text: `${p.label} 요금제 사용 중`, plan: true };
  }
  // parts의 문자열은 글자로, { code }는 <code>로 넣는다. 서비스 이름과 명령은 호스트가 준 값이다.
  if (!p.installed) {
    const cli = p.cli;
    return { ok: false, parts: [`${cli.name} CLI를 찾지 못했습니다. ${p.label} 구독으로 번역하려면 ${cli.product}를 설치하고 터미널에서 `, { code: cli.login }, ' 명령으로 로그인한 뒤 ', { code: INSTALL }, '를 다시 실행하세요.'] };
  }
  if (!p.version) return { ok: false, parts: [`${p.cli.name} CLI가 실행되지 않습니다. `, { code: INSTALL }, '를 다시 실행하세요.'] };
  if (s && !s.loggedIn) {
    // 호스트가 로그인을 시작해 줄 수 있으면 버튼을 보여 준다. 누르면 CLI가 그 회사의 로그인 화면을 연다.
    if (p.connect) return { ok: false, text: `${p.label}에 로그인돼 있지 않습니다.`, connect: true };
    return { ok: false, parts: [`${p.label}에 로그인돼 있지 않습니다. 터미널에서 `, { code: p.cli.login }, ' 명령으로 로그인하세요.'] };
  }
  if (!p.models?.length) return { ok: false, text: `${p.version}에서 쓸 수 있는 모델을 찾지 못했습니다. ${p.cli.product}를 업데이트해 보세요.` };
  const plan = s?.subscriptionType ? `${p.label} ${PLAN[s.subscriptionType] || s.subscriptionType} 구독` : p.label;
  // 구독이 아니라 API 키로 로그인돼 있으면 쓴 만큼 요금이 나간다.
  return { ok: true, text: `${plan}으로 연결됨 · ${p.version}${s?.metered ? ' · API 키 과금' : ''}` };
}

function renderHost(res) {
  const { ok, text, parts, connect, plan, install } = hostMessage(res);
  const dot = $('host-dot');
  const line = $('host-line');
  dot.className = ok ? 'dot ok' : 'dot bad';
  line.className = ok ? '' : 'bad';
  if (parts) line.replaceChildren(...parts.map((part) => (typeof part === 'string' ? part : Object.assign(document.createElement('code'), { textContent: part.code }))));
  else line.textContent = text;
  dot.title = line.textContent;
  $('copy-install').hidden = !install;

  const p = provider();
  $('connect').hidden = !(connect && p?.connect);
  $('connect').textContent = p?.connect?.label || '';
  $('connect').disabled = false;
  // ChatGPT 요금제를 쓰는 동안에는 사용량을 관리하는 곳과 연결을 끊는 방법을 늘 보여 준다(OpenAI의 UI 지침).
  $('plan-line').hidden = !plan;
  const usage = p?.connect?.usage;
  if (typeof usage === 'string' && usage.startsWith('https://chatgpt.com/')) $('manage-usage').href = usage;
  $('provider-note').hidden = !p?.note;
  $('provider-note').textContent = p?.note || '';
  // 요금제를 쓴다는 안내는 처음 연결했을 때 한 번만 보여 준다.
  chrome.storage.local.get('planWelcomed').then(({ planWelcomed = {} }) => {
    $('plan-note').hidden = !(ok && plan && p && !planWelcomed[p.id]);
  });
}

const CONNECT_FAILED = {
  login_denied: '로그인 화면에서 허용하지 않아 연결하지 않았습니다.',
  timeout: '로그인이 끝나지 않아 연결하지 못했습니다. 다시 시도해 주세요.',
  cli_not_found: `CLI를 찾지 못했습니다. 설치한 뒤 ${INSTALL}를 다시 실행하세요.`,
};

let hostRes = null;
async function refreshHost() {
  hostRes = await send({ type: 'popup:host' });
  if (hostRes?.providers?.length) providers = hostRes.providers;
  // 고른 모델이 그 서비스에 없으면(서비스를 처음 골랐거나 CLI에서 모델이 빠졌으면) 기본 모델로 맞춘다.
  const p = provider();
  if (p?.models?.length && !p.models.some((m) => m.id === settings.model)) await patch({ model: defaultModel(p) });
  renderSettings();
  renderHost(hostRes);
}

async function refresh() {
  const st = await send({ type: 'popup:state', tabId });
  settings = st.settings;
  page = st.page;
  if (!hostRes && st.providers?.length) providers = st.providers;
  renderSettings();
  renderPage();
  renderUsage(st.usage);
}

async function patch(p) {
  settings = (await send({ type: 'popup:settings', patch: p })).settings;
}

if (IS_MAC) $('copy-install').textContent = '설치 안내 열기';
$('copy-install').addEventListener('click', async () => {
  if (IS_MAC) return void chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') });
  await navigator.clipboard.writeText(INSTALL);
  $('copy-install').textContent = '복사됨';
  setTimeout(() => ($('copy-install').textContent = '명령 복사'), 1500);
});

$('toggle').addEventListener('click', async () => {
  $('toggle').disabled = true;
  await send({ type: 'popup:toggle', tabId });
  await refresh();
});
$('auto-site').addEventListener('change', async (e) => {
  const sites = new Set(settings.autoSites);
  if (e.target.checked) sites.add(page.hostname);
  else sites.delete(page.hostname);
  await patch({ autoSites: [...sites] });
  // 지금 보고 있는 페이지에도 바로 적용한다.
  if (e.target.checked && !page.enabled) {
    await send({ type: 'popup:toggle', tabId });
    await refresh();
  }
});
$('target').addEventListener('change', async (e) => {
  await patch({ target: e.target.value });
  renderSettings();
});
$('tone').addEventListener('change', (e) => patch({ tone: e.target.value }));
$('provider').addEventListener('change', async (e) => {
  // 서비스마다 마지막으로 고른 모델을 기억해 두고, 돌아오면 그 모델로 맞춘다.
  const next = providers.find((p) => p.id === e.target.value);
  const kept = settings.modelByProvider?.[e.target.value];
  const model = (next?.models || []).some((m) => m.id === kept) ? kept : defaultModel(next) || kept || settings.model;
  await patch({ provider: e.target.value, model, modelByProvider: { ...settings.modelByProvider, [settings.provider]: settings.model } });
  renderSettings();
  // 로그인 상태는 서비스마다 다르다. 다시 물어보는 동안에는 앞 서비스의 상태를 보여 주지 않는다.
  $('host-dot').className = 'dot';
  $('host-line').className = '';
  $('host-line').textContent = '로컬 호스트 확인 중…';
  await refreshHost();
});
$('connect').addEventListener('click', async () => {
  const p = provider();
  if (!p) return;
  $('connect').disabled = true;
  $('host-dot').className = 'dot';
  $('host-line').className = '';
  // 로그인 탭이 뜨면 이 창은 닫힌다. 로그인은 백그라운드가 이어받아 끝낸다.
  $('host-line').textContent = '브라우저에 뜬 로그인 화면에서 마치면 연결됩니다. 마친 뒤 이 창을 다시 열어 확인하세요.';
  const res = await send({ type: 'popup:connect', provider: p.id });
  await refreshHost();
  if (res?.ok) return;
  $('host-line').className = 'bad';
  $('host-line').textContent = CONNECT_FAILED[res?.code] || `연결하지 못했습니다: ${res?.message || res?.code || '알 수 없는 오류'}`;
});
$('disconnect').addEventListener('click', async () => {
  const p = provider();
  if (!p) return;
  $('disconnect').disabled = true;
  const res = await send({ type: 'popup:disconnect', provider: p.id });
  $('disconnect').disabled = false;
  await refreshHost();
  // 서버 쪽 세션을 끊었는지 확인하지 못했으면 사용자가 직접 끊을 수 있게 알린다.
  if (res && !res.revoked) $('host-line').textContent = '이 컴퓨터의 토큰은 지웠지만 서버 쪽 연결 해제는 확인하지 못했습니다. ChatGPT 설정에서 앱 연결을 끊을 수 있습니다.';
});
$('plan-ok').addEventListener('click', async () => {
  const p = provider();
  const { planWelcomed = {} } = await chrome.storage.local.get('planWelcomed');
  if (p) await chrome.storage.local.set({ planWelcomed: { ...planWelcomed, [p.id]: true } });
  $('plan-note').hidden = true;
});
$('model').addEventListener('change', async (e) => {
  await patch({ model: e.target.value });
  renderSettings(); // 용어 일관성의 자동값이 모델에 따라 바뀐다
});
$('theme').addEventListener('change', (e) => patch({ theme: e.target.value }));
$('skip-chrome').addEventListener('change', (e) => patch({ skipChrome: e.target.checked }));
$('consistency').addEventListener('change', (e) => patch({ consistency: e.target.checked }));
$('polish').addEventListener('change', (e) => patch({ polish: e.target.checked }));
$('yt-subs').addEventListener('change', (e) => patch({ ytSubs: e.target.checked }));
$('yt-mode').addEventListener('change', (e) => patch({ ytMode: e.target.value }));
$('instructions').addEventListener('change', (e) => patch({ instructions: e.target.value.trim() }));
$('reload-ext').addEventListener('click', async () => {
  // 확장을 다시 로드하면 열려 있던 탭의 콘텐츠 스크립트가 끊긴다. 보고 있던 탭은 로드가 끝난 뒤
  // 백그라운드가 새로고침하고, 번역이 켜져 있었으면 켜진 채로 돌아오게 표시해 둔다.
  if (tabId != null) await chrome.storage.local.set({ reloadAfterUpdate: { tabId, hostname: page?.enabled ? page.hostname : null } });
  chrome.runtime.reload();
});
$('clear-cache').addEventListener('click', async (e) => {
  await send({ type: 'popup:clearCache' });
  e.target.textContent = '캐시를 비웠습니다';
});

chrome.commands.getAll().then((cmds) => {
  $('shortcut').textContent = cmds.find((c) => c.name === 'toggle-translate')?.shortcut || '';
});

await refresh();
void refreshHost();
