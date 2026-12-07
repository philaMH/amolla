#!/usr/bin/env node
// macOS용 "amolla Helper.app"과 그 디스크 이미지(.dmg)를 만든다. Node를 따로 설치하지 않아도 돈다.
//
//   node scripts/build-mac.mjs                 이 Mac의 아키텍처(arm64 또는 x64)로
//   node scripts/build-mac.mjs --arch x64      다른 아키텍처로 (Rosetta 없이도 빌드는 된다)
//
// 순서
//   1. esbuild로 host/app.mjs와 그것이 부르는 파일을 CommonJS 파일 하나로 묶는다 (단일 실행 파일은 파일 하나만 넣을 수 있다)
//   2. nodejs.org의 공식 Node 바이너리를 받아 SHASUMS256.txt로 확인한다 (Homebrew의 node는 libnode를 동적으로 불러서 쓸 수 없다)
//   3. node --build-sea로 그 바이너리에 1의 파일을 넣고 ad-hoc 서명한다 (Apple Silicon은 서명이 없으면 실행하지 않는다)
//   4. 앱 번들을 짜고, 응용 프로그램 폴더 바로가기와 함께 .dmg로 만든다
//
// Apple Developer ID 서명과 공증은 하지 않는다. 사용자는 처음 한 번 시스템 설정에서 "그래도 열기"로 허용한다.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const NODE_VERSION = 'v26.13.0'; // LTS. 올릴 때는 나온 지 2주 넘은 버전으로 한다
const APP_NAME = 'amolla Helper';
const BUNDLE_ID = 'dev.amolla.helper';
const EXE = 'amolla-host';

const argv = process.argv.slice(2);
const arch = argv.includes('--arch') ? argv[argv.indexOf('--arch') + 1] : process.arch;
if (!['arm64', 'x64'].includes(arch)) throw new Error(`지원하지 않는 아키텍처: ${arch}`);
if (process.platform !== 'darwin') throw new Error('macOS에서만 빌드할 수 있다 (codesign, hdiutil)');

const version = JSON.parse(readFileSync(join(ROOT, 'host', 'package.json'), 'utf8')).version;
const OUT = join(ROOT, 'dist', 'mac', arch);
const CACHE = join(ROOT, 'dist', 'cache');
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'inherit'], ...opts });

function officialNode() {
  const name = `node-${NODE_VERSION}-darwin-${arch}`;
  const bin = join(CACHE, name, 'bin', 'node');
  if (existsSync(bin)) return bin;
  mkdirSync(CACHE, { recursive: true });
  const tgz = join(CACHE, `${name}.tar.gz`);
  const base = `https://nodejs.org/dist/${NODE_VERSION}`;
  run('curl', ['-fsSL', '-o', tgz, `${base}/${name}.tar.gz`]);
  const sums = run('curl', ['-fsSL', `${base}/SHASUMS256.txt`]).toString();
  const want = sums.split('\n').find((l) => l.endsWith(`  ${name}.tar.gz`))?.split(/\s+/)[0];
  const got = createHash('sha256').update(readFileSync(tgz)).digest('hex');
  if (!want || want !== got) throw new Error(`${name}.tar.gz 체크섬이 맞지 않는다 (${got} != ${want})`);
  run('tar', ['-xzf', tgz, '-C', CACHE, `${name}/bin/node`]);
  rmSync(tgz);
  return bin;
}

function bundle(file) {
  // import.meta.url은 CommonJS에 없다. 단일 실행 파일 안에서는 실행 파일 자신의 경로로 둔다.
  run(join(ROOT, 'node_modules', '.bin', 'esbuild'), [
    join(ROOT, 'host', 'app.mjs'),
    '--bundle',
    '--platform=node',
    '--format=cjs',
    '--target=node26',
    `--outfile=${file}`,
    '--define:import.meta.url=__amollaUrl',
    '--banner:js=const __amollaUrl = require("node:url").pathToFileURL(process.execPath).href;',
    '--log-level=warning',
  ]);
  return file;
}

function sea(js, out) {
  const config = join(OUT, 'sea-config.json');
  writeFileSync(config, JSON.stringify({ main: js, output: out, executable: officialNode(), disableExperimentalSEAWarning: true, useCodeCache: false }));
  run(officialNode(), ['--build-sea', config], { stdio: 'inherit' });
  chmodSync(out, 0o755);
  run('codesign', ['--force', '--sign', '-', out]);
}

function app(exe) {
  const dir = join(OUT, `${APP_NAME}.app`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, 'Contents', 'MacOS'), { recursive: true });
  mkdirSync(join(dir, 'Contents', 'Resources'), { recursive: true });
  copyFileSync(exe, join(dir, 'Contents', 'MacOS', EXE));
  chmodSync(join(dir, 'Contents', 'MacOS', EXE), 0o755);
  writeFileSync(
    join(dir, 'Contents', 'Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>${APP_NAME}</string>
  <key>CFBundleDisplayName</key><string>${APP_NAME}</string>
  <key>CFBundleIdentifier</key><string>${BUNDLE_ID}</string>
  <key>CFBundleExecutable</key><string>${EXE}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
  <key>CFBundleVersion</key><string>${version}</string>
  <key>LSMinimumSystemVersion</key><string>13.5</string>
  <key>LSUIElement</key><true/>
</dict>
</plist>
`,
  );
  run('codesign', ['--force', '--deep', '--sign', '-', dir]);
  return dir;
}

function dmg(appDir) {
  const stage = join(OUT, 'dmg');
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(stage, { recursive: true });
  run('ditto', [appDir, join(stage, `${APP_NAME}.app`)]);
  symlinkSync('/Applications', join(stage, 'Applications'));
  // 이름에 버전을 넣지 않는다. 릴리스의 latest/download 주소가 늘 같은 이름을 가리키게 하려는 것이다 (welcome.js). 버전은 앱의 Info.plist에 있다.
  const file = join(ROOT, 'dist', `amolla-helper-mac-${arch}.dmg`);
  rmSync(file, { force: true });
  run('hdiutil', ['create', '-volname', 'amolla', '-srcfolder', stage, '-format', 'UDZO', '-fs', 'HFS+', '-ov', file]);
  rmSync(stage, { recursive: true, force: true });
  return file;
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const js = bundle(join(OUT, 'host.cjs'));
const exe = join(OUT, EXE);
sea(js, exe);
const appDir = app(exe);
const file = dmg(appDir);
const mb = (f) => `${(statSync(f).size / 1024 / 1024).toFixed(1)}MB`;
console.log(`앱      ${appDir}`);
console.log(`dmg     ${file} (${mb(file)}, 실행 파일 ${mb(exe)})`);
