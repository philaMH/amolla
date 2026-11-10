const $ = (id) => document.getElementById(id);
const send = (msg) => chrome.runtime.sendMessage(msg);

const params = new URLSearchParams(location.search);
const tabId = params.has('tabId') ? Number(params.get('tabId')) : (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id;

let settings = null;
let page = null;

const HOST_HELP = {
  host_missing: '로컬 호스트가 등록되지 않았습니다. 터미널에서 <code>node host/install.mjs</code>를 실행한 뒤 이 창을 다시 여세요.',
  host_forbidden: '로컬 호스트가 이 확장을 허용하지 않습니다. <code>node host/install.mjs</code>를 다시 실행하세요.',
  host_exited: '로컬 호스트가 시작되지 못했습니다. 저장소 폴더를 옮겼다면 <code>node host/install.mjs</code>를 다시 실행하세요.',
  host_timeout: '로컬 호스트가 응답하지 않습니다.',
};
const PLAN = { max: 'Max', pro: 'Pro', team: 'Team', enterprise: 'Enterprise', ultra: 'Ultra' };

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

function renderSettings() {
  $('target').value = settings.target;
  $('model').value = settings.model;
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
 * 호스트 상태를 한 줄로 풀어 쓴다. html은 여기 적힌 고정 문구에만 쓴다.
 * 호스트가 준 값(버전, 구독 종류)이 들어가는 줄은 text로 돌려줘서 마크업으로 해석되지 않게 한다.
 */
function hostMessage(res) {
  if (!res?.ok) return { ok: false, html: HOST_HELP[res?.error?.code] || '로컬 호스트에 연결하지 못했습니다.' };
  if (res.info?.backend === 'fake') return { ok: true, text: '테스트용 가짜 번역기에 연결됨' };
  const version = res.info?.claude?.version;
  if (!version) return { ok: false, html: 'claude CLI를 찾지 못했습니다. Claude Code를 설치한 뒤 <code>node host/install.mjs</code>를 다시 실행하세요.' };
  const s = res.status;
  if (s && !s.loggedIn) return { ok: false, html: 'Claude에 로그인돼 있지 않습니다. 터미널에서 <code>claude</code>를 실행해 로그인하세요.' };
  const plan = s?.subscriptionType ? `Claude ${PLAN[s.subscriptionType] || s.subscriptionType} 구독` : 'Claude';
  return { ok: true, text: `${plan}으로 연결됨 · ${version}` };
}

function renderHost(res) {
  const { ok, html, text } = hostMessage(res);
  const dot = $('host-dot');
  const line = $('host-line');
  dot.className = ok ? 'dot ok' : 'dot bad';
  line.className = ok ? '' : 'bad';
  if (html) line.innerHTML = html;
  else line.textContent = text;
  dot.title = line.textContent;
}

async function refresh() {
  const st = await send({ type: 'popup:state', tabId });
  settings = st.settings;
  page = st.page;
  renderSettings();
  renderPage();
  renderUsage(st.usage);
}

async function patch(p) {
  settings = (await send({ type: 'popup:settings', patch: p })).settings;
}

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
send({ type: 'popup:host' }).then(renderHost);
