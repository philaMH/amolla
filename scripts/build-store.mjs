#!/usr/bin/env node
// Chrome 웹 스토어에 올릴 zip을 만든다.
//
//   node scripts/build-store.mjs            dist/store/ 에 확장을 펼치고 dist/amolla-<버전>.zip 을 만든다
//   node scripts/build-store.mjs --sideload  key를 남긴 dist/amolla-<버전>-sideload.zip 을 만든다. 스토어에 올리기 전에
//                                           코드 없는 사람에게 건넬 때 쓴다. 압축을 풀어 "압축해제된 확장 프로그램"으로 올리면
//                                           개발용 ID가 되어 amolla Helper가 허용하는 ID와 맞는다.
//
// 개발용 manifest의 key는 압축해제 확장의 ID를 고정하려고 넣은 것이다. 스토어는 업로드한 zip에 key가 있으면
// 받지 않으므로 빼고, ID는 스토어가 정한다. 그 ID는 host/install.mjs의 STORE_EXTENSION_ID에 적는다.
// zip에 들어가기 전에 스토어가 반려하는 것들을 확인하고, 하나라도 걸리면 zip을 만들지 않는다.

import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'extension');
const OUT = join(ROOT, 'dist');
const stageFor = (sideload) => join(OUT, sideload ? 'sideload' : 'store');

const walk = (dir) => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : [join(dir, f)]));

export function build({ sideload = false } = {}) {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const hostPkg = JSON.parse(readFileSync(join(ROOT, 'host', 'package.json'), 'utf8'));
  const manifest = JSON.parse(readFileSync(join(SRC, 'manifest.json'), 'utf8'));
  if (!sideload) delete manifest.key;

  const problems = [];
  if (manifest.version !== pkg.version) problems.push(`manifest 버전 ${manifest.version}과 package.json 버전 ${pkg.version}이 다르다`);
  if (hostPkg.version !== pkg.version) problems.push(`host/package.json 버전 ${hostPkg.version}과 package.json 버전 ${pkg.version}이 다르다`);
  if (manifest.name.length > 75) problems.push('이름이 75자를 넘는다');
  if (manifest.description.length > 132) problems.push(`설명이 132자를 넘는다 (${manifest.description.length}자)`);
  for (const size of ['16', '32', '48', '128']) if (!existsSync(join(SRC, manifest.icons[size]))) problems.push(`${size}px 아이콘이 없다`);

  const STAGE = stageFor(sideload);
  rmSync(STAGE, { recursive: true, force: true });
  mkdirSync(STAGE, { recursive: true });
  cpSync(SRC, STAGE, { recursive: true, filter: (f) => !/(^|\/)\.(DS_Store|git)/.test(relative(SRC, f)) });
  writeFileSync(join(STAGE, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  // 배포용 표시. background.js가 이 파일이 있을 때만 설치 직후 안내 페이지를 연다.
  writeFileSync(join(STAGE, 'build.json'), `${JSON.stringify({ channel: sideload ? 'sideload' : 'store', version: manifest.version })}\n`);

  // 원격 코드와 문자열 실행은 MV3에서 금지다. 스토어 심사도 이것부터 본다.
  for (const file of walk(STAGE).filter((f) => /\.(js|html)$/.test(f))) {
    const text = readFileSync(file, 'utf8');
    const name = relative(STAGE, file);
    if (/\beval\s*\(|new Function\s*\(|importScripts\s*\(/.test(text)) problems.push(`${name}: 문자열을 코드로 실행한다`);
    if (/<script[^>]+src=["']https?:/i.test(text) || /import\s*\(\s*["']https?:/.test(text)) problems.push(`${name}: 원격 스크립트를 불러온다`);
    if (/<script(?![^>]*\bsrc=)[^>]*>\s*\S/i.test(text)) problems.push(`${name}: 인라인 스크립트가 있다 (MV3 CSP가 막는다)`);
  }

  if (problems.length) {
    for (const p of problems) console.error(`문제  ${p}`);
    throw new Error('스토어용 zip을 만들지 않았다');
  }
  const zip = join(OUT, `amolla-${manifest.version}${sideload ? '-sideload' : ''}.zip`);
  rmSync(zip, { force: true });
  execFileSync('zip', ['-r', '-X', '-q', zip, '.'], { cwd: STAGE });
  return { zip, stage: STAGE, version: manifest.version, files: walk(STAGE).length, bytes: statSync(zip).size };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const sideload = process.argv.includes('--sideload');
    const r = build({ sideload });
    console.log(`만들었다  ${r.zip}  (파일 ${r.files}개, ${(r.bytes / 1024).toFixed(0)}KB, ${sideload ? 'key 있음, 개발용 ID' : 'key 없음'})`);
    console.log(`펼친 폴더  ${r.stage}`);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
