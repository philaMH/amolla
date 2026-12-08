#!/usr/bin/env node
// macOS용 "amolla Helper.app"과 그 디스크 이미지(.dmg)를 만든다. Node를 따로 설치하지 않아도 돈다.
//
//   node scripts/build-mac.mjs                 이 Mac의 아키텍처(arm64 또는 x64)로
//   node scripts/build-mac.mjs --arch x64      다른 아키텍처로 (Rosetta 없이도 빌드는 된다)
//
// 실행 파일은 scripts/build-host.mjs의 buildHost()가 만든다(공식 Node에 호스트를 넣고 ad-hoc 서명).
// 여기서는 그것으로 앱 번들을 짜고, 응용 프로그램 폴더 바로가기와 함께 .dmg로 만든다.
//
// Apple Developer ID 서명과 공증은 하지 않는다. 사용자는 처음 한 번 시스템 설정에서 "그래도 열기"로 허용한다.

import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, buildHost } from './build-host.mjs';

const APP_NAME = 'amolla Helper';
const BUNDLE_ID = 'dev.amolla.helper';
const EXE = 'amolla-host';

const argv = process.argv.slice(2);
const arch = argv.includes('--arch') ? argv[argv.indexOf('--arch') + 1] : process.arch;
if (!['arm64', 'x64'].includes(arch)) throw new Error(`지원하지 않는 아키텍처: ${arch}`);
if (process.platform !== 'darwin') throw new Error('macOS에서만 빌드할 수 있다 (codesign, hdiutil)');

const version = JSON.parse(readFileSync(join(ROOT, 'host', 'package.json'), 'utf8')).version;
const OUT = join(ROOT, 'dist', 'mac', arch);
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'inherit'], ...opts });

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
const exe = buildHost(`darwin-${arch}`);
const appDir = app(exe);
const file = dmg(appDir);
const mb = (f) => `${(statSync(f).size / 1024 / 1024).toFixed(1)}MB`;
console.log(`앱      ${appDir}`);
console.log(`dmg     ${file} (${mb(file)}, 실행 파일 ${mb(exe)})`);
