// 처음 설치했을 때 열리는 안내 페이지. 로컬 호스트가 등록될 때까지 2초마다 확인해서 다음 단계를 알려 준다.
const $ = (id) => document.getElementById(id);
const EXAMPLE = 'https://en.wikipedia.org/wiki/Machine_translation';
// 설치 파일을 올려 둔 곳. scripts/build-mac.mjs와 scripts/build-host.mjs가 dist/ 에 만든 파일을 그 이름 그대로
// GitHub 릴리스에 올리면 이 주소가 늘 최신을 가리킨다.
const DOWNLOAD_BASE = 'https://github.com/philaMH/amolla/releases/latest/download';
const SH_INSTALL = `curl -fsSL ${DOWNLOAD_BASE}/install.sh | sh`;

// 운영체제에 맞는 설치 방법만 보여 준다.
const ua = navigator.userAgentData;
const platform = ua?.platform || navigator.platform;
const os = /mac/i.test(platform) ? 'mac' : /win/i.test(platform) ? 'windows' : 'linux';
const isMac = os === 'mac';
// data-os에는 그 요소를 보여 줄 운영체제를 띄어쓰기로 나눠 적는다.
document.querySelectorAll('[data-os]').forEach((el) => (el.hidden = !el.dataset.os.split(' ').includes(os)));
document.querySelectorAll('.sh-cmd').forEach((el) => (el.textContent = SH_INSTALL));
$('exe').href = `${DOWNLOAD_BASE}/amolla-helper-windows-x64.exe`;
if (isMac) {
  // 칩을 알 수 없으면 Apple Silicon으로 둔다.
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

for (const button of document.querySelectorAll('button.copy')) {
  button.addEventListener('click', async () => {
    await navigator.clipboard.writeText(SH_INSTALL);
    button.textContent = '복사됨';
    setTimeout(() => (button.textContent = '복사'), 1500);
  });
}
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
        ? `amolla Helper가 이 확장을 허용하지 않습니다. ${os === 'linux' ? '명령을 다시 실행하세요' : 'amolla Helper를 최신 버전으로 받아 다시 여세요'}.`
        : code === 'host_exited'
          ? os === 'linux'
            ? 'amolla Helper가 시작되지 못했습니다. 명령을 다시 실행하세요.'
            : 'amolla Helper가 시작되지 못했습니다. 내려받은 파일을 한 번 더 열어 다시 등록하세요.'
          : os === 'linux'
            ? 'amolla Helper를 기다리는 중… 명령을 실행하면 여기가 바뀝니다.'
            : 'amolla Helper를 기다리는 중… 내려받은 파일을 열어 등록하면 여기가 바뀝니다.';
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
