#!/usr/bin/env node
// 네이티브 메시징 호스트를 브라우저에 등록한다.
//
//   node host/install.mjs                 설치된 Chromium 계열 브라우저 전부에 등록
//   node host/install.mjs --list          어디에 쓸지만 보여 준다
//   node host/install.mjs --uninstall     등록 해제
//   node host/install.mjs --dir <경로>    지정한 NativeMessagingHosts 폴더에만 등록 (테스트용 프로필 등)
//   node host/install.mjs --fake          모델 없이 도는 가짜 번역기로 등록 (테스트용)
//   node host/install.mjs --log <파일>    호스트 로그를 그 파일에도 남긴다
//   node host/install.mjs --extension-id <ID>   이 ID의 확장도 호스트를 쓰게 허용한다 (여러 번 줄 수 있다)
//   node host/install.mjs --prefix <경로>  npm으로 받은 호스트를 복사해 둘 곳 (기본값은 아래 appDir)
//
// npx로 실행하면(npx -y amolla-host) 이 파일은 npm 캐시 안에 있다. 캐시는 언제든 지워질 수 있으므로
// 호스트 파일을 사용자 폴더(appDir)에 복사하고 그 복사본으로 다시 설치한다. 저장소에서 실행하면 복사하지 않는다.
//
// 하는 일은 두 가지다. (1) node와 찾은 CLI(claude, codex, agy)의 절대 경로를 박은 실행 스크립트를 host/.generated에 만들고
// (2) 브라우저별 NativeMessagingHosts 폴더에 그 스크립트를 가리키는 JSON 한 개를 쓴다.

import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROVIDERS } from './providers/index.mjs';

const HOST_NAME = 'dev.amolla.host';
export const EXTENSION_ID = 'mkomfadkgnmloejdefeeenbpmbclbhlk'; // extension/manifest.json의 key에서 나오는 고정 ID (개발용)
// Chrome 웹 스토어가 처음 업로드할 때 정해 주는 ID. 스토어용 zip에는 key가 없어서 개발용 ID와 다르다.
// 대시보드에 처음 올린 뒤 그 ID를 여기에 적고 호스트 패키지를 다시 배포한다.
export const STORE_EXTENSION_ID = null;
export const EXTENSION_IDS = [EXTENSION_ID, STORE_EXTENSION_ID].filter(Boolean);
const ID_RE = /^[a-p]{32}$/;

const here = dirname(fileURLToPath(import.meta.url));

export function browserDirs() {
  const home = homedir();
  if (process.platform === 'darwin') {
    const base = join(home, 'Library', 'Application Support');
    return {
      'Google Chrome': join(base, 'Google', 'Chrome'),
      'Chrome Beta': join(base, 'Google', 'Chrome Beta'),
      'Chrome Canary': join(base, 'Google', 'Chrome Canary'),
      Chromium: join(base, 'Chromium'),
      Aside: join(base, 'Aside'),
      Arc: join(base, 'Arc', 'User Data'),
      Brave: join(base, 'BraveSoftware', 'Brave-Browser'),
      'Microsoft Edge': join(base, 'Microsoft Edge'),
      Vivaldi: join(base, 'Vivaldi'),
      Dia: join(base, 'Dia', 'User Data'),
    };
  }
  if (process.platform === 'linux') {
    const base = process.env.XDG_CONFIG_HOME || join(home, '.config');
    return {
      'Google Chrome': join(base, 'google-chrome'),
      Chromium: join(base, 'chromium'),
      Brave: join(base, 'BraveSoftware', 'Brave-Browser'),
      'Microsoft Edge': join(base, 'microsoft-edge'),
      Vivaldi: join(base, 'vivaldi'),
    };
  }
  throw new Error('Windows에서는 이 스크립트 대신 amolla-helper-windows-x64.exe를 실행한다 (레지스트리에 등록한다).');
}

/**
 * 실행 스크립트에 박을 node 경로. process.execPath는 버전이 든 실제 경로(예: Homebrew Cellar)라서
 * node를 업그레이드하면 사라진다. PATH에 같은 바이너리를 가리키는 안정된 경로가 있으면 그쪽을 쓴다.
 */
function stableNodePath() {
  const real = realpathSync(process.execPath);
  for (const dir of (process.env.PATH || '').split(':')) {
    const candidate = join(dir, 'node');
    try {
      if (candidate !== real && realpathSync(candidate) === real) return candidate;
    } catch {}
  }
  return process.execPath;
}

/** CLI를 쓰는 서비스마다 찾은 경로. 못 찾은 서비스는 path가 null이다. CLI 없이 도는 서비스(ChatGPT)는 여기 없다. */
export const findProviders = () => PROVIDERS.filter((p) => p.cli).map((p) => ({ id: p.id, label: p.label, cli: p.cli, path: p.find() }));

/** node와 CLI의 절대 경로를 박은 실행 스크립트를 만든다. 브라우저가 띄우는 프로세스는 PATH가 거의 비어 있다. */
export function writeLauncher({ fake = false, logFile = null, name = 'amolla-host', found = fake ? [] : findProviders() } = {}) {
  const dir = join(here, '.generated');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, name);
  const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
  const lines = ['#!/bin/sh', '# host/install.mjs가 만든 파일. 직접 고치지 말고 다시 설치한다.'];
  if (fake) lines.push('export AMOLLA_FAKE=1');
  for (const p of found) if (p.path) lines.push(`export ${p.cli.env}=${q(p.path)}`);
  if (logFile) lines.push(`export AMOLLA_LOG=${q(logFile)}`);
  lines.push(`exec ${q(stableNodePath())} ${q(join(here, 'main.mjs'))} "$@"`, '');
  writeFileSync(file, lines.join('\n'));
  chmodSync(file, 0o755);
  return file;
}

export function writeManifest(hostsDir, launcher, extraIds = []) {
  mkdirSync(hostsDir, { recursive: true });
  const file = join(hostsDir, `${HOST_NAME}.json`);
  const manifest = {
    name: HOST_NAME,
    description: 'amolla: 구독 중인 LLM 서비스의 CLI로 웹 페이지와 YouTube 자막을 번역하는 로컬 호스트',
    path: launcher,
    type: 'stdio',
    allowed_origins: [...new Set([...EXTENSION_IDS, ...extraIds])].map((id) => `chrome-extension://${id}/`),
  };
  writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
  return file;
}

// Windows의 Chromium 계열 브라우저는 폴더가 아니라 레지스트리에서 호스트 등록 파일의 위치를 읽는다.
// HKCU\Software\<아래 경로>\NativeMessagingHosts\<호스트 이름>의 기본값이 등록 파일의 경로다.
const WIN_BROWSERS = { 'Google Chrome': 'Google\\Chrome', 'Microsoft Edge': 'Microsoft\\Edge', Chromium: 'Chromium', Brave: 'BraveSoftware\\Brave-Browser', Vivaldi: 'Vivaldi' };

/**
 * Windows에서 호스트를 등록한다. 등록 파일은 실행 파일 옆에 두고, 설치된 브라우저마다 레지스트리 값을 쓴다.
 * Chrome의 키는 Chrome이 없어도 쓴다. Chrome의 경로를 그대로 읽는 파생 브라우저가 있기 때문이다.
 * @returns {string[]} 등록한 브라우저 이름
 */
export function registerWindows(exe, extraIds = [], { reg = (args) => spawnSync('reg', args, { stdio: 'ignore' }).status === 0 } = {}) {
  const manifest = writeManifest(dirname(exe), exe, extraIds);
  const names = [];
  for (const [name, vendor] of Object.entries(WIN_BROWSERS)) {
    const installed = name === 'Google Chrome' || reg(['query', `HKCU\\Software\\${vendor}`]);
    if (!installed) continue;
    if (reg(['add', `HKCU\\Software\\${vendor}\\NativeMessagingHosts\\${HOST_NAME}`, '/ve', '/t', 'REG_SZ', '/d', manifest, '/f'])) names.push(name);
  }
  return names;
}

/** 호스트 파일을 둘 사용자 폴더. npm 캐시와 달리 지워지지 않는다. */
export function appDir() {
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'amolla', 'host');
  if (process.platform === 'win32') return join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'amolla', 'host');
  return join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'amolla', 'host');
}

/** npm 캐시나 node_modules에서 실행됐는지. 그렇다면 이 폴더는 오래 남지 않는다. */
const runFromPackage = () => /[\\/](_npx|node_modules)[\\/]/.test(here);

/** 호스트 파일을 dest로 복사하고 그쪽 설치기를 같은 인자로 다시 실행한다. */
function relocate(dest, argv) {
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dirname(dest), { recursive: true });
  cpSync(here, dest, { recursive: true, filter: (src) => !src.includes(`${join(here, '.generated')}`) && !src.includes(`${join(here, 'node_modules')}`) });
  console.log(`호스트 파일  ${dest}`);
  const r = spawnSync(process.execPath, [join(dest, 'install.mjs'), ...argv, '--here'], { stdio: 'inherit' });
  return r.status ?? 1;
}

function main(argv) {
  const has = (f) => argv.includes(f);
  const values = (f) => argv.flatMap((a, i) => (a === f && argv[i + 1] ? [argv[i + 1]] : []));
  const extraIds = values('--extension-id');
  const badId = extraIds.find((id) => !ID_RE.test(id));
  if (badId) {
    console.log(`확장 ID 형식이 아니다: ${badId} (a부터 p까지의 글자 32개)`);
    return 1;
  }
  if (!has('--here') && !has('--list') && !has('--uninstall') && (has('--prefix') || runFromPackage())) {
    return relocate(resolve(values('--prefix')[0] || appDir()), argv.filter((a, i) => a !== '--prefix' && argv[i - 1] !== '--prefix'));
  }
  const dirArg = has('--dir') ? resolve(argv[argv.indexOf('--dir') + 1]) : null;
  const targets = dirArg
    ? [['(지정한 폴더)', dirArg]]
    : Object.entries(browserDirs())
        .filter(([, profile]) => existsSync(profile))
        .map(([name, profile]) => [name, join(profile, 'NativeMessagingHosts')]);

  if (!targets.length) {
    console.log('등록할 Chromium 계열 브라우저를 찾지 못했다. --dir <NativeMessagingHosts 경로>로 직접 지정하면 된다.');
    return 1;
  }
  if (has('--list')) {
    for (const [name, dir] of targets) console.log(`${name.padEnd(16)} ${join(dir, `${HOST_NAME}.json`)}`);
    return 0;
  }
  if (has('--uninstall')) {
    for (const [name, dir] of targets) {
      const file = join(dir, `${HOST_NAME}.json`);
      if (existsSync(file)) {
        rmSync(file);
        console.log(`해제  ${name.padEnd(16)} ${file}`);
      }
    }
    return 0;
  }

  const fake = has('--fake');
  const logFile = has('--log') ? resolve(argv[argv.indexOf('--log') + 1]) : null;
  const found = fake ? [] : findProviders();
  if (!fake) {
    // 찾은 경로를 실행 스크립트에 박아 두므로, CLI를 나중에 설치했으면 이 스크립트를 다시 실행해야 한다.
    for (const p of found) console.log(`${p.cli.name.padEnd(7)} ${p.path || `없음 (${p.label}를 쓰려면 ${p.cli.product}를 설치하고 \`${p.cli.login}\` 명령으로 로그인한 뒤 다시 실행한다)`}`);
    for (const p of PROVIDERS.filter((x) => !x.cli)) console.log(`${p.id.padEnd(7)} CLI 없이 쓴다 (팝업에서 "${p.connect.label}"로 연결한다)`);
  }
  const launcher = writeLauncher({ fake, logFile, name: fake ? 'amolla-host-fake' : 'amolla-host', found });
  console.log(`node    ${stableNodePath()}`);
  console.log(`실행 스크립트  ${launcher}`);
  for (const [name, dir] of targets) {
    console.log(`등록  ${name.padEnd(16)} ${writeManifest(dir, launcher, extraIds)}`);
  }
  const ids = [...new Set([...EXTENSION_IDS, ...extraIds])];
  console.log(`\n허용한 확장 ID  ${ids.join(', ')}`);
  console.log(has('--here') ? '끝났다. 브라우저에서 amolla 팝업을 다시 열면 연결된다.' : '이 저장소 폴더를 옮기면 다시 설치해야 한다.');
  return 0;
}

// npx는 node_modules/.bin의 심볼릭 링크로 실행하므로 실제 경로끼리 비교한다.
const isMain = () => {
  try {
    // macOS 앱(app.mjs)으로 묶이면 argv[1]이 실행 파일 자신이라 이 검사가 참이 된다. 그때는 app.mjs가 필요한 함수만 쓴다.
    if (globalThis.__amollaApp) return false;
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
};
if (isMain()) {
  process.exit(main(process.argv.slice(2)));
}
