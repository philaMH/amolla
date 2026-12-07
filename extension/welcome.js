// 처음 설치했을 때 열리는 안내 페이지. 로컬 호스트가 등록될 때까지 2초마다 확인해서 다음 단계를 알려 준다.
const $ = (id) => document.getElementById(id);
const INSTALL = $('cmd').textContent;
const EXAMPLE = 'https://en.wikipedia.org/wiki/Machine_translation';
// macOS용 디스크 이미지를 올려 둔 곳. scripts/build-mac.mjs가 만든 dist/amolla-helper-mac-<arch>.dmg를
// 그 이름 그대로 GitHub 릴리스에 올리면 이 주소가 늘 최신을 가리킨다. 저장소 주소가 정해지면 고친다.
const DOWNLOAD_BASE = 'https://github.com/MyunghoonKang/amolla/releases/latest/download';

// 운영체제와 칩에 맞는 설치 방법만 보여 준다. 칩을 알 수 없으면 Apple Silicon으로 두고 Intel 링크를 같이 적는다.
const ua = navigator.userAgentData;
const isMac = ua ? ua.platform === 'macOS' : /Mac/.test(navigator.platform);
document.querySelectorAll('[data-os]').forEach((el) => (el.hidden = el.dataset.os !== (isMac ? 'mac' : 'linux')));
if (isMac) {
  const arch = await ua?.getHighEntropyValues(['architecture']).then((v) => v.architecture).catch(() => null);
  const intel = arch === 'x86';
  $('dmg').href = `${DOWNLOAD_BASE}/amolla-helper-mac-${intel ? 'x64' : 'arm64'}.dmg`;
  $('dmg-arch').textContent = intel ? 'Intel Mac용' : 'Apple Silicon(M1 이후)용';
}
$('open-settings').addEventListener('click', (e) => {
  // 확장 페이지에서는 x-apple 링크를 브라우저가 직접 열지 않을 수 있어 새 탭으로 넘긴다.
  e.preventDefault();
  chrome.tabs.create({ url: e.currentTarget.href });
});

$('copy').addEventListener('click', async () => {
  await navigator.clipboard.writeText(INSTALL);
  $('copy').textContent = '복사됨';
  setTimeout(() => ($('copy').textContent = '복사'), 1500);
});
$('try').addEventListener('click', () => chrome.tabs.create({ url: EXAMPLE }));

const shortcut = (await chrome.commands.getAll()).find((c) => c.name === 'toggle-translate')?.shortcut;
if (shortcut) $('shortcut').textContent = shortcut;

async function check() {
  const res = await chrome.runtime.sendMessage({ type: 'popup:host' });
  const state = $('host-state');
  if (!res?.ok) {
    const code = res?.error?.code;
    state.className = 'state wait';
    state.textContent =
      code === 'host_forbidden'
        ? `로컬 호스트가 이 확장을 허용하지 않습니다. ${isMac ? 'amolla Helper를 최신 버전으로 받아 다시 여세요' : '명령을 다시 실행하세요'}.`
        : code === 'host_exited'
          ? isMac
            ? 'amolla Helper가 시작되지 못했습니다. 앱을 한 번 더 열어 다시 등록하세요.'
            : '로컬 호스트가 시작되지 못했습니다. node -v가 v20 이상인지 확인하고 명령을 다시 실행하세요.'
          : isMac
            ? 'amolla Helper를 기다리는 중… 앱을 열어 등록하면 여기가 바뀝니다.'
            : '로컬 호스트를 기다리는 중… 명령을 실행하면 여기가 바뀝니다.';
    setTimeout(check, 2000);
    return;
  }
  state.className = 'state ok';
  const ready = (res.providers || []).filter((p) => p.installed !== false).map((p) => p.label);
  state.textContent = `연결됨${ready.length ? ` · 쓸 수 있는 서비스: ${ready.join(', ')}` : ''}`;
  document.body.dataset.host = 'ok';
  $('try').disabled = false;
}
check();
