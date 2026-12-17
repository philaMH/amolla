import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { EXTENSION_ID, writeManifest } from '../../host/install.mjs';

const INSTALL = new URL('../../host/install.mjs', import.meta.url).pathname;

test('호스트 등록 파일은 개발용 ID와 더 받은 ID를 모두 허용한다', () => {
  const dir = mkdtempSync(join(tmpdir(), 'amolla-install-'));
  try {
    const file = writeManifest(dir, '/bin/true', ['bffigccpeghhahmhggokkocheenejjin', EXTENSION_ID]);
    const { allowed_origins } = JSON.parse(readFileSync(file, 'utf8'));
    assert.deepEqual(allowed_origins, [`chrome-extension://${EXTENSION_ID}/`, 'chrome-extension://bffigccpeghhahmhggokkocheenejjin/']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('확장 ID 형식이 아니면 아무것도 쓰지 않고 실패한다', () => {
  const dir = mkdtempSync(join(tmpdir(), 'amolla-install-'));
  try {
    const r = spawnSync(process.execPath, [INSTALL, '--dir', dir, '--extension-id', 'not-an-id', '--fake'], { encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /확장 ID 형식이 아니다/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Windows에서는 등록 파일을 실행 파일 옆에 두고, 설치된 브라우저의 레지스트리에 그 경로를 쓴다', async () => {
  const { registerWindows } = await import('../../host/install.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'amolla-install-'));
  try {
    const calls = [];
    // Edge만 설치된 컴퓨터를 흉내 낸다. Chrome의 키는 Chrome이 없어도 쓴다(그 경로를 읽는 파생 브라우저가 있다).
    const reg = (args) => {
      calls.push(args);
      return args[0] === 'add' || /Microsoft\\Edge$/.test(args[1]);
    };
    const exe = join(dir, 'amolla-host.exe');
    const names = registerWindows(exe, [], { reg });
    assert.deepEqual(names, ['Google Chrome', 'Microsoft Edge']);
    const manifest = JSON.parse(readFileSync(join(dir, 'dev.amolla.host.json'), 'utf8'));
    assert.equal(manifest.path, exe);
    const adds = calls.filter((a) => a[0] === 'add');
    assert.deepEqual(adds.map((a) => a[1]), ['HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\dev.amolla.host', 'HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\dev.amolla.host']);
    assert.ok(adds.every((a) => a.includes(join(dir, 'dev.amolla.host.json'))), '레지스트리 값은 등록 파일의 경로다');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
