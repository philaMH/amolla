#!/usr/bin/env node
// 단일 실행 파일이 이 운영체제에서 실제로 도는지 확인한다. CI가 운영체제마다 돌린다.
//
//   node scripts/smoke-host.mjs <실행 파일 경로>
//
//   1. 브라우저가 띄우는 것처럼 실행해 hello를 보내고 답을 받는다 (네이티브 메시징 프레임: 길이 4바이트 + JSON)
//   2. 등록 모드로 실행해, 임시 폴더에 복사본과 등록 파일이 생기고 그 복사본이 다시 hello에 답하는지 본다
//   3. SMOKE_EXPECT_CLI=<서비스 id>를 주면 호스트가 그 CLI를 찾아 실행해 버전을 읽는지 본다
// 사용자의 브라우저 등록은 건드리지 않는다(AMOLLA_HOSTS_DIR, AMOLLA_HOST_DIR).

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const exe = resolve(process.argv[2] || '');
if (!existsSync(exe)) {
  console.error(`실행 파일이 없다: ${exe}`);
  process.exit(2);
}

/** 호스트에 메시지 하나를 보내고 같은 type의 답을 받는다. */
function ask(bin, type, timeoutMs = 60_000) {
  return new Promise((done, fail) => {
    const child = spawn(bin, ['chrome-extension://mkomfadkgnmloejdefeeenbpmbclbhlk/'], { stdio: ['pipe', 'pipe', 'inherit'] });
    let buf = Buffer.alloc(0);
    const timer = setTimeout(() => (child.kill(), fail(new Error(`${type} 답이 오지 않았다`))), timeoutMs);
    child.on('error', fail);
    child.stdout.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32LE(0)) {
        const n = buf.readUInt32LE(0);
        const msg = JSON.parse(buf.subarray(4, 4 + n).toString('utf8'));
        buf = buf.subarray(4 + n);
        if (msg.type !== type) continue;
        clearTimeout(timer);
        child.stdin.end();
        done(msg);
      }
    });
    const body = Buffer.from(JSON.stringify({ type }));
    const head = Buffer.alloc(4);
    head.writeUInt32LE(body.length);
    child.stdin.write(Buffer.concat([head, body]));
  });
}

function hello(bin) {
  return new Promise((done, fail) => {
    const child = spawn(bin, ['chrome-extension://mkomfadkgnmloejdefeeenbpmbclbhlk/'], { stdio: ['pipe', 'pipe', 'inherit'] });
    let buf = Buffer.alloc(0);
    const timer = setTimeout(() => (child.kill(), fail(new Error('15초 안에 hello가 오지 않았다'))), 15_000);
    child.on('error', fail);
    child.stdout.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (buf.length < 4 || buf.length < 4 + buf.readUInt32LE(0)) return;
      clearTimeout(timer);
      const msg = JSON.parse(buf.subarray(4, 4 + buf.readUInt32LE(0)).toString('utf8'));
      child.stdin.end(); // 확장이 연결을 끊은 것과 같다. 호스트는 스스로 끝나야 한다
      child.on('exit', (code) => (code === 0 ? done(msg) : fail(new Error(`호스트가 ${code}로 끝났다`))));
    });
    const body = Buffer.from(JSON.stringify({ type: 'hello' }));
    const head = Buffer.alloc(4);
    head.writeUInt32LE(body.length);
    child.stdin.write(Buffer.concat([head, body]));
  });
}

const check = (ok, what) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`);
  if (!ok) process.exitCode = 1;
};

const first = await hello(exe);
check(first.type === 'hello' && Array.isArray(first.providers), `호스트 모드: hello ${first.version}, 서비스 ${first.providers?.map((p) => `${p.id}${p.installed ? '' : '(없음)'}`).join(' ')}`);

const work = mkdtempSync(join(tmpdir(), 'amolla-smoke-'));
try {
  const hosts = join(work, 'NativeMessagingHosts');
  const r = spawnSync(exe, [], { encoding: 'utf8', env: { ...process.env, AMOLLA_NO_DIALOG: '1', AMOLLA_HOSTS_DIR: hosts, AMOLLA_HOST_DIR: join(work, 'host') } });
  check(r.status === 0 && /등록했습니다/.test(r.stdout), `등록 모드: 종료 코드 ${r.status}`);
  const manifest = existsSync(join(hosts, 'dev.amolla.host.json')) ? JSON.parse(readFileSync(join(hosts, 'dev.amolla.host.json'), 'utf8')) : null;
  check(Boolean(manifest) && existsSync(manifest.path) && manifest.path.startsWith(join(work, 'host')), `등록 파일이 복사본을 가리킨다: ${manifest?.path}`);
  if (manifest && existsSync(manifest.path)) {
    const again = await hello(manifest.path);
    check(again.type === 'hello', '복사본이 hello에 답한다');
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

// SMOKE_EXPECT_CLI=claude처럼 주면, 호스트가 그 CLI를 찾아 실제로 실행해 버전을 읽는지도 본다.
// 구독 없이도 "호스트가 이 운영체제에서 CLI를 띄울 수 있다"는 것까지는 확인된다. 번역은 로그인한 계정이 있어야 한다.
if (process.env.SMOKE_EXPECT_CLI) {
  const res = await ask(exe, 'providers');
  const p = res.providers?.find((x) => x.id === process.env.SMOKE_EXPECT_CLI);
  check(Boolean(p?.installed && p?.version), `${process.env.SMOKE_EXPECT_CLI} CLI를 찾아 실행했다: ${p?.version || '버전을 읽지 못함'} (installed=${p?.installed})`);
}
