// macOS 앱("amolla Helper.app")의 진입점. scripts/build-mac.mjs가 이 파일을 Node와 함께 실행 파일 하나로 묶는다.
//
// 같은 실행 파일이 두 가지로 쓰인다.
//   브라우저가 띄울 때   인자에 chrome-extension://<ID>/ 가 온다. 네이티브 메시징 호스트로 돈다(main.mjs).
//   사용자가 열 때       인자가 없다. 설치된 Chromium 계열 브라우저마다 이 실행 파일을 호스트로 등록하고 결과를 대화상자로 알린다.
//
// 등록할 때 이 실행 파일을 사용자 폴더(install.mjs의 appDir)에 복사하고, 그 복사본을 등록한다. 이유는 둘이다.
//   - 서명하지 않은 앱은 내려받은 상태 그대로면 격리 속성(com.apple.quarantine) 때문에 브라우저가 직접 실행하지 못한다
//     (2026-11 macOS 15에서 확인: Chrome에는 "Native host has exited."로 보인다). 사용자가 "그래도 열기"로 허용해
//     이 코드가 돌고 있다는 것이 곧 허용의 증거이므로, 복사본에서는 격리 속성을 지운다.
//   - 디스크 이미지나 다운로드 폴더에서 바로 열면 macOS가 앱을 임시 경로(AppTranslocation)로 옮겨 실행한다.
//     복사본은 그 경로와 상관없이 남으므로, 앱을 어디서 열었든 한 번만 열면 된다.

import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';

globalThis.__amollaApp = true;
const fromBrowser = process.argv.slice(1).some((a) => a.startsWith('chrome-extension://'));

if (fromBrowser) {
  void import('./main.mjs');
} else {
  register();
}

function dialog(text, { icon = 'note', title = 'amolla' } = {}) {
  const q = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  // AMOLLA_NO_DIALOG=1이면 대화상자 없이 표준 출력에만 쓴다 (테스트용)
  if (process.env.AMOLLA_NO_DIALOG !== '1') {
    try {
      execFileSync('osascript', ['-e', `display dialog ${q(text)} with title ${q(title)} buttons {"확인"} default button 1 with icon ${icon}`], { stdio: 'ignore' });
    } catch {}
  }
  console.log(text);
}

/** 이 실행 파일을 dir/amolla-host로 복사하고 격리 속성을 지운다. 돌고 있는 호스트가 있어도 바꿔치기할 수 있게 이름을 바꿔 넣는다. */
function installCopy(dir) {
  mkdirSync(dir, { recursive: true });
  const dest = join(dir, 'amolla-host');
  const tmp = `${dest}.${process.pid}.tmp`;
  copyFileSync(process.execPath, tmp);
  chmodSync(tmp, 0o755);
  try {
    execFileSync('xattr', ['-d', 'com.apple.quarantine', tmp], { stdio: 'ignore' });
  } catch {} // 속성이 없으면 실패한다. 그래도 된다
  renameSync(tmp, dest);
  return dest;
}

function register() {
  return import('./install.mjs').then(({ appDir, browserDirs, writeManifest, findProviders }) => {
    // AMOLLA_HOSTS_DIR와 AMOLLA_HOST_DIR는 테스트용이다. 사용자의 브라우저 등록을 건드리지 않고 임시 폴더에만 쓴다.
    const targets = process.env.AMOLLA_HOSTS_DIR
      ? [['(지정한 폴더)', process.env.AMOLLA_HOSTS_DIR]]
      : Object.entries(browserDirs())
          .filter(([, profile]) => existsSync(profile))
          .map(([name, profile]) => [name, join(profile, 'NativeMessagingHosts')]);
    if (!targets.length) {
      dialog('Chrome 같은 Chromium 계열 브라우저를 찾지 못했습니다. 브라우저를 설치하고 한 번 실행한 뒤 다시 열어 주세요.', { icon: 'caution' });
      return;
    }
    const exe = installCopy(process.env.AMOLLA_HOST_DIR || appDir());
    for (const [, dir] of targets) writeManifest(dir, exe);
    const names = targets.map(([name]) => name).join(', ');
    const clis = findProviders().filter((p) => p.path).map((p) => p.label);
    const services = ['ChatGPT', ...clis].join(', ');
    dialog(`등록했습니다: ${names}\n\n쓸 수 있는 서비스: ${services}\n\n브라우저에서 amolla 아이콘을 눌러 서비스를 고르세요. 이제 이 앱과 디스크 이미지는 지워도 됩니다. Claude Code를 나중에 설치해도 다시 열 필요가 없습니다.`);
  });
}
