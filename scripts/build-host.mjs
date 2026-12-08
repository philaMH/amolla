#!/usr/bin/env node
// 호스트를 Node와 함께 실행 파일 하나로 묶는다. 사용자는 Node를 설치하지 않아도 된다.
//
//   node scripts/build-host.mjs                         linux-x64, linux-arm64, win-x64 (그리고 macOS에서는 darwin-arm64, darwin-x64)
//   node scripts/build-host.mjs --target linux-x64      하나만
//
// 만드는 파일 (dist/)
//   amolla-host-linux-<arch>.gz, amolla-host-darwin-<arch>.gz   scripts/install.sh가 내려받아 실행한다
//   amolla-helper-windows-x64.exe                                 사용자가 내려받아 더블클릭한다
//   install.sh                                                    scripts/install.sh의 사본. 릴리스에 함께 올린다
// macOS용 앱과 .dmg는 scripts/build-mac.mjs가 이 파일의 buildHost()로 만든다.
//
// 순서
//   1. esbuild로 host/app.mjs와 그것이 부르는 파일을 CommonJS 파일 하나로 묶는다 (단일 실행 파일은 파일 하나만 넣을 수 있다)
//   2. nodejs.org의 공식 Node 바이너리를 대상 플랫폼용으로 받아 SHASUMS256.txt로 확인한다
//   3. 이 컴퓨터용 공식 Node의 --build-sea로 대상 바이너리에 1의 파일을 넣는다. 넣는 일은 파일을 고치는 것뿐이라
//      다른 운영체제용도 여기서 만들 수 있다. 다만 만든 파일을 여기서 실행해 볼 수는 없으므로 CI가 각 운영체제에서 확인한다.
//   4. macOS용은 ad-hoc 서명한다 (Apple Silicon은 서명이 없으면 실행하지 않는다). codesign이 필요해서 macOS에서만 만든다.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { buildSync } from 'esbuild';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const NODE_VERSION = 'v26.13.0'; // LTS. 올릴 때는 나온 지 2주 넘은 버전으로 한다
export const TARGETS = ['linux-x64', 'linux-arm64', 'win-x64', 'darwin-arm64', 'darwin-x64'];
const CACHE = join(ROOT, 'dist', 'cache');
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'inherit'], ...opts });
const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

let sums = null;
function checksum(name) {
  sums ||= run('curl', ['-fsSL', `https://nodejs.org/dist/${NODE_VERSION}/SHASUMS256.txt`]).toString();
  return sums.split('\n').find((l) => l.endsWith(`  ${name}`))?.split(/\s+/)[0];
}

/** 대상 플랫폼용 공식 Node 실행 파일. 없으면 받아서 체크섬을 확인한다. */
export function officialNode(target) {
  const base = `https://nodejs.org/dist/${NODE_VERSION}`;
  mkdirSync(CACHE, { recursive: true });
  if (target.startsWith('win-')) {
    const bin = join(CACHE, `node-${NODE_VERSION}-${target}.exe`);
    if (existsSync(bin)) return bin;
    const tmp = `${bin}.tmp`;
    run('curl', ['-fsSL', '-o', tmp, `${base}/${target}/node.exe`]);
    const want = checksum(`${target}/node.exe`);
    if (!want || want !== sha256(tmp)) throw new Error(`${target}/node.exe 체크섬이 맞지 않는다`);
    run('mv', [tmp, bin]);
    return bin;
  }
  const name = `node-${NODE_VERSION}-${target}`;
  const bin = join(CACHE, name, 'bin', 'node');
  if (existsSync(bin)) return bin;
  const tgz = join(CACHE, `${name}.tar.gz`);
  run('curl', ['-fsSL', '-o', tgz, `${base}/${name}.tar.gz`]);
  const want = checksum(`${name}.tar.gz`);
  if (!want || want !== sha256(tgz)) throw new Error(`${name}.tar.gz 체크섬이 맞지 않는다`);
  run('tar', ['-xzf', tgz, '-C', CACHE, `${name}/bin/node`]);
  rmSync(tgz);
  return bin;
}

const hostTarget = () => `${process.platform === 'win32' ? 'win' : process.platform}-${process.arch}`;

function bundle(file) {
  buildSync({
    entryPoints: [join(ROOT, 'host', 'app.mjs')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node26',
    outfile: file,
    // import.meta.url은 CommonJS에 없다. 단일 실행 파일 안에서는 실행 파일 자신의 경로로 둔다.
    define: { 'import.meta.url': '__amollaUrl' },
    banner: { js: 'const __amollaUrl = require("node:url").pathToFileURL(process.execPath).href;' },
    logLevel: 'warning',
  });
  return file;
}

/**
 * 대상 플랫폼용 단일 실행 파일을 dist/host/<target>/ 에 만들고 그 경로를 돌려준다.
 * @param {string} target TARGETS 가운데 하나
 */
export function buildHost(target) {
  if (!TARGETS.includes(target)) throw new Error(`지원하지 않는 대상: ${target} (${TARGETS.join(', ')})`);
  if (target.startsWith('darwin-') && process.platform !== 'darwin') throw new Error('macOS용은 macOS에서만 만든다 (codesign)');
  const out = join(ROOT, 'dist', 'host', target);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const js = bundle(join(out, 'host.cjs'));
  const exe = join(out, target.startsWith('win-') ? 'amolla-host.exe' : 'amolla-host');
  const config = join(out, 'sea-config.json');
  writeFileSync(config, JSON.stringify({ main: js, output: exe, executable: officialNode(target), disableExperimentalSEAWarning: true, useCodeCache: false }));
  run(officialNode(hostTarget()), ['--build-sea', config], { stdio: ['ignore', 'ignore', 'inherit'] });
  chmodSync(exe, 0o755);
  if (target.startsWith('darwin-')) run('codesign', ['--force', '--sign', '-', exe]);
  return exe;
}

const mb = (f) => `${(statSync(f).size / 1024 / 1024).toFixed(1)}MB`;

/** 릴리스에 올릴 이름으로 dist/ 에 둔다. */
export function publishHost(target, exe) {
  const dist = join(ROOT, 'dist');
  if (target.startsWith('win-')) {
    const file = join(dist, `amolla-helper-windows-${target.slice(4)}.exe`);
    copyFileSync(exe, file);
    return file;
  }
  const file = join(dist, `amolla-host-${target}.gz`);
  writeFileSync(file, gzipSync(readFileSync(exe), { level: 9 }));
  return file;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const wanted = argv.includes('--target') ? [argv[argv.indexOf('--target') + 1]] : TARGETS.filter((t) => process.platform === 'darwin' || !t.startsWith('darwin-'));
  for (const target of wanted) {
    const exe = buildHost(target);
    const file = publishHost(target, exe);
    console.log(`${target.padEnd(13)} ${file} (${mb(file)}, 실행 파일 ${mb(exe)})`);
  }
  copyFileSync(join(ROOT, 'scripts', 'install.sh'), join(ROOT, 'dist', 'install.sh'));
  console.log(`install.sh    ${join(ROOT, 'dist', 'install.sh')}`);
}
