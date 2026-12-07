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
