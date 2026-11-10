#!/usr/bin/env node
// 네이티브 메시징 호스트를 브라우저에 등록한다.
//
//   node host/install.mjs                 설치된 Chromium 계열 브라우저 전부에 등록
//   node host/install.mjs --list          어디에 쓸지만 보여 준다
//   node host/install.mjs --uninstall     등록 해제
//   node host/install.mjs --dir <경로>    지정한 NativeMessagingHosts 폴더에만 등록 (테스트용 프로필 등)
//   node host/install.mjs --fake          모델 없이 도는 가짜 번역기로 등록 (테스트용)
//   node host/install.mjs --log <파일>    호스트 로그를 그 파일에도 남긴다
//
// 하는 일은 두 가지다. (1) node와 claude의 절대 경로를 박은 실행 스크립트를 host/.generated에 만들고
// (2) 브라우저별 NativeMessagingHosts 폴더에 그 스크립트를 가리키는 JSON 한 개를 쓴다.
// 이름을 바꾸기 전(dev.merganser.host)에 이 폴더에서 등록한 파일이 남아 있으면 설치하거나 해제할 때 같이 지운다.

import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findClaude } from './pool.mjs';

const HOST_NAME = 'dev.amolla.host';
const LEGACY_HOST_NAMES = ['dev.merganser.host']; // 프로젝트 이름을 amolla로 바꾸기 전의 등록 이름
export const EXTENSION_ID = 'mkomfadkgnmloejdefeeenbpmbclbhlk'; // extension/manifest.json의 key에서 나오는 고정 ID

const here = dirname(fileURLToPath(import.meta.url));

function browserDirs() {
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
  throw new Error('Windows는 아직 지원하지 않는다 (레지스트리 등록이 필요하다).');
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

/** node와 claude의 절대 경로를 박은 실행 스크립트를 만든다. 브라우저가 띄우는 프로세스는 PATH가 거의 비어 있다. */
export function writeLauncher({ fake = false, logFile = null, name = 'amolla-host' } = {}) {
  const dir = join(here, '.generated');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, name);
  const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
  const lines = ['#!/bin/sh', '# host/install.mjs가 만든 파일. 직접 고치지 말고 다시 설치한다.'];
  if (fake) lines.push('export AMOLLA_FAKE=1');
  else lines.push(`export AMOLLA_CLAUDE=${q(findClaude())}`);
  if (logFile) lines.push(`export AMOLLA_LOG=${q(logFile)}`);
  lines.push(`exec ${q(stableNodePath())} ${q(join(here, 'main.mjs'))} "$@"`, '');
  writeFileSync(file, lines.join('\n'));
  chmodSync(file, 0o755);
  return file;
}

export function writeManifest(hostsDir, launcher) {
  mkdirSync(hostsDir, { recursive: true });
  const file = join(hostsDir, `${HOST_NAME}.json`);
  const manifest = {
    name: HOST_NAME,
    description: 'amolla: Claude 구독으로 웹 페이지와 YouTube 자막을 번역하는 로컬 호스트',
    path: launcher,
    type: 'stdio',
    allowed_origins: [`chrome-extension://${EXTENSION_ID}/`],
  };
  writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
  return file;
}

/**
 * 옛 이름으로 남은 등록 파일을 지운다. 이 폴더에서 등록한 것(실행 스크립트가 여기 host/.generated 아래에 있다)과
 * 가리키는 실행 스크립트가 이미 없어진 것만 지운다. 다른 폴더에 받아 둔 옛 버전이 쓰고 있는 등록은 건드리지 않는다.
 * @returns {string[]} 지운 등록 파일
 */
export function removeLegacy(hostsDir) {
  const removed = [];
  for (const name of LEGACY_HOST_NAMES) {
    const file = join(hostsDir, `${name}.json`);
    let launcher;
    try {
      launcher = String(JSON.parse(readFileSync(file, 'utf8')).path || '');
    } catch {
      continue; // 등록 파일이 없거나 읽을 수 없다
    }
    const ours = dirname(launcher) === join(here, '.generated');
    if (!ours && existsSync(launcher)) continue;
    rmSync(file);
    if (ours) rmSync(launcher, { force: true });
    removed.push(file);
  }
  return removed;
}

function main(argv) {
  const has = (f) => argv.includes(f);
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
      for (const old of removeLegacy(dir)) console.log(`해제  ${name.padEnd(16)} ${old} (옛 이름)`);
    }
    return 0;
  }

  const fake = has('--fake');
  const logFile = has('--log') ? resolve(argv[argv.indexOf('--log') + 1]) : null;
  const launcher = writeLauncher({ fake, logFile, name: fake ? 'amolla-host-fake' : 'amolla-host' });
  if (!fake) {
    const claude = findClaude();
    if (!existsSync(claude)) {
      console.log('claude CLI를 찾지 못했다. Claude Code를 설치하고 `claude`로 로그인한 뒤 다시 실행한다.');
      return 1;
    }
    console.log(`claude  ${claude}`);
  }
  console.log(`node    ${stableNodePath()}`);
  console.log(`실행 스크립트  ${launcher}`);
  for (const [name, dir] of targets) {
    console.log(`등록  ${name.padEnd(16)} ${writeManifest(dir, launcher)}`);
    for (const old of removeLegacy(dir)) console.log(`삭제  ${name.padEnd(16)} ${old} (옛 이름의 등록)`);
  }
  console.log(`\n확장 ID는 ${EXTENSION_ID}로 고정돼 있다. 이 저장소 폴더를 옮기면 다시 설치해야 한다.`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
