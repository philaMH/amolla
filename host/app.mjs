// Node 없이 도는 단일 실행 파일의 진입점. scripts/build-host.mjs가 이 파일을 Node와 함께 실행 파일 하나로 묶는다.
// macOS에서는 "amolla Helper.app" 안에, Windows에서는 amolla-helper-windows-x64.exe로, Linux에서는 amolla-host로 배포한다.
//
// 같은 실행 파일이 두 가지로 쓰인다.
//   브라우저가 띄울 때   인자에 chrome-extension://<ID>/ 가 온다. 네이티브 메시징 호스트로 돈다(main.mjs).
//   사용자가 열 때       인자가 없다. 설치된 Chromium 계열 브라우저마다 호스트를 등록하고 결과를 알린다.
//
// 등록할 때 이 실행 파일을 사용자 폴더(install.mjs의 appDir)에 복사하고, 그 복사본을 등록한다. 이유는 둘이다.
//   - macOS에서 서명하지 않은 앱은 내려받은 상태 그대로면 격리 속성(com.apple.quarantine) 때문에 브라우저가 직접 실행하지 못한다
//     (2026-11 macOS 15에서 확인: Chrome에는 "Native host has exited."로 보인다). 사용자가 "그래도 열기"로 허용해
//     이 코드가 돌고 있다는 것이 곧 허용의 증거이므로, 복사본에서는 격리 속성을 지운다.
//   - 내려받은 파일은 다운로드 폴더나 디스크 이미지에 있고, 사용자가 지우거나 옮길 수 있다. macOS는 그런 앱을
//     임시 경로(AppTranslocation)로 옮겨 실행하기도 한다. 복사본은 그와 상관없이 남으므로 한 번만 열면 된다.

import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';

globalThis.__amollaApp = true;
const WIN = process.platform === 'win32';
const MAC = process.platform === 'darwin';
const fromBrowser = process.argv.slice(1).some((a) => a.startsWith('chrome-extension://'));

if (fromBrowser) {
  void import('./main.mjs');
} else {
  register().catch((err) => {
    notify(`등록하지 못했습니다.\n\n${err?.message || err}`, { warn: true });
    process.exitCode = 1;
  });
}

/** 결과를 알린다. macOS와 Windows는 창으로, Linux는 터미널 출력으로. AMOLLA_NO_DIALOG=1이면 어디서나 출력만 한다 (테스트, 설치 스크립트). */
function notify(text, { warn = false } = {}) {
  console.log(text);
  if (process.env.AMOLLA_NO_DIALOG === '1') return;
  try {
    if (MAC) {
      const q = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
      execFileSync('osascript', ['-e', `display dialog ${q(text)} with title "amolla" buttons {"확인"} default button 1 with icon ${warn ? 'caution' : 'note'}`], { stdio: 'ignore' });
    } else if (WIN) {
      // 문구는 환경 변수로 넘긴다. 명령줄에 넣으면 따옴표와 줄바꿈을 PowerShell이 다시 해석한다.
      const script = `Add-Type -AssemblyName System.Windows.Forms; [void][System.Windows.Forms.MessageBox]::Show($env:AMOLLA_MSG, 'amolla', 'OK', '${warn ? 'Warning' : 'Information'}')`;
      execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { stdio: 'ignore', env: { ...process.env, AMOLLA_MSG: text } });
    }
  } catch {}
}

/** 이 실행 파일을 dir로 복사한다. 돌고 있는 호스트가 있어도 바꿔치기할 수 있게 임시 이름으로 쓴 뒤 이름을 바꾼다. */
function installCopy(dir) {
  mkdirSync(dir, { recursive: true });
  const dest = join(dir, WIN ? 'amolla-host.exe' : 'amolla-host');
  const tmp = `${dest}.${process.pid}.tmp`;
  copyFileSync(process.execPath, tmp);
  if (!WIN) chmodSync(tmp, 0o755);
  if (WIN) {
    // 브라우저로 내려받은 파일에는 "인터넷에서 받음" 표시(Zone.Identifier 대체 데이터 스트림)가 붙고, 복사하면 따라온다.
    // 사용자가 SmartScreen에서 실행을 골라 이 코드가 돌고 있으므로 복사본에서는 지운다. macOS의 격리 속성과 같은 이유다.
    rmSync(`${tmp}:Zone.Identifier`, { force: true });
  }
  if (MAC) {
    try {
      execFileSync('xattr', ['-d', 'com.apple.quarantine', tmp], { stdio: 'ignore' });
    } catch {} // 속성이 없으면 실패한다. 그래도 된다
  }
  try {
    renameSync(tmp, dest);
  } catch (err) {
    // Windows는 실행 중인 파일을 덮어쓰지 못한다. 브라우저가 호스트를 띄워 둔 상태다.
    rmSync(tmp, { force: true });
    if (WIN && existsSync(dest)) throw new Error('amolla로 번역 중인 브라우저를 모두 닫은 뒤 다시 실행해 주세요. (호스트 파일을 바꿀 수 없습니다)');
    throw err;
  }
  return dest;
}

async function register() {
  const { appDir, browserDirs, registerWindows, writeManifest, findProviders } = await import('./install.mjs');
  // AMOLLA_HOSTS_DIR와 AMOLLA_HOST_DIR는 테스트용이다. 사용자의 브라우저 등록을 건드리지 않고 임시 폴더에만 쓴다.
  const hostDir = process.env.AMOLLA_HOST_DIR || appDir();
  let names;
  if (process.env.AMOLLA_HOSTS_DIR) {
    writeManifest(process.env.AMOLLA_HOSTS_DIR, installCopy(hostDir));
    names = ['(지정한 폴더)'];
  } else if (WIN) {
    names = registerWindows(installCopy(hostDir));
  } else {
    const targets = Object.entries(browserDirs()).filter(([, profile]) => existsSync(profile));
    if (targets.length) {
      const exe = installCopy(hostDir);
      for (const [, profile] of targets) writeManifest(join(profile, 'NativeMessagingHosts'), exe);
    }
    names = targets.map(([name]) => name);
  }
  if (!names.length) {
    notify('Chrome 같은 Chromium 계열 브라우저를 찾지 못했습니다. 브라우저를 설치하고 한 번 실행한 뒤 다시 열어 주세요.', { warn: true });
    process.exitCode = 1;
    return;
  }
  const clis = findProviders()
    .filter((p) => p.path)
    .map((p) => p.label);
  const services = ['ChatGPT', ...clis].join(', ');
  // 설치 스크립트(AMOLLA_NO_DIALOG=1)는 받은 파일을 스스로 지우므로 이 안내가 필요 없다.
  const leftover = process.env.AMOLLA_NO_DIALOG === '1' ? '' : MAC ? '이제 이 앱과 디스크 이미지는 지워도 됩니다. ' : '이제 내려받은 파일은 지워도 됩니다. ';
  notify(`등록했습니다: ${names.join(', ')}\n\n쓸 수 있는 서비스: ${services}\n\n브라우저에서 amolla 아이콘을 눌러 서비스를 고르세요. ${leftover}Claude Code를 나중에 설치해도 다시 열 필요가 없습니다.`);
}
