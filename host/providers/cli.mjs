// CLI 하나를 번역 백엔드로 돌리는 데 드는 공통 부분: 실행 파일 찾기, 프로세스 띄우기와 미리 띄워 두기,
// 줄 단위 JSON 읽기, 시간 제한, 취소, 오류 분류.
//
// provider는 CliPool을 물려받아 인자(args), 요청 쓰기(write), 출력 해석(read)만 채운다.
// 새 provider를 더하는 법은 CONTRIBUTING.md에 있다.

import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';

const MODEL_RE = /^[A-Za-z0-9._\-[\]]{1,64}$/;
export const EFFORTS = new Set(['low', 'medium', 'high']);

export class ProviderError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** CLI가 돌려준 오류 문구를 확장이 안내할 수 있는 코드로 바꾼다. */
export function classify(text) {
  const t = String(text || '');
  if (/usage limit|rate limit|limit reached|out of (extra )?usage|quota|resource.?exhausted|\b429\b/i.test(t)) return 'limit';
  if (/log ?in|not authenticated|authenticat|credential|oauth|unauthori[sz]ed|\b401\b|\b403\b/i.test(t)) return 'auth';
  if (/overloaded|\b529\b|\b503\b|\b500\b/i.test(t)) return 'overloaded';
  return 'provider_error';
}

export function checkModel(model) {
  if (!MODEL_RE.test(String(model))) throw new ProviderError('bad_request', `invalid model: ${model}`);
  return model;
}

/** amolla가 쓰는 캐시 폴더. 없으면 만든다. AMOLLA_CACHE로 옮길 수 있다(테스트용). */
export function cacheDir(...parts) {
  const base =
    process.env.AMOLLA_CACHE ||
    (process.platform === 'darwin'
      ? join(homedir(), 'Library', 'Caches', 'amolla')
      : process.platform === 'win32'
        ? join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'amolla', 'cache')
        : join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'amolla'));
  const dir = join(base, ...parts);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * CLI의 절대 경로를 찾는다. 없으면 null.
 * @param {string} name 실행 파일 이름
 * @param {{ override?: string, extra?: string[] }} [o] override는 설치 스크립트가 실행 스크립트에 박아 둔 경로(AMOLLA_<이름>)
 */
export function findBin(name, { override, extra = [] } = {}) {
  // Windows에서는 .exe만 찾는다. npm이 만드는 .cmd는 셸 없이 실행할 수 없고, 셸을 거치면 프롬프트를 인자로 넘길 때 인용이 깨진다.
  const file = process.platform === 'win32' ? `${name}.exe` : name;
  const fixed = process.platform === 'win32' ? [] : [join('/opt/homebrew/bin', file), join('/usr/local/bin', file)];
  const candidates = [
    override,
    join(homedir(), '.local', 'bin', file),
    ...extra.map((p) => (process.platform === 'win32' && !p.endsWith('.exe') ? `${p}.exe` : p)),
    ...fixed,
    ...(process.env.PATH || '').split(delimiter).filter(Boolean).map((p) => join(p, file)),
  ].filter(Boolean);
  return candidates.find((p) => existsSync(p)) || null;
}

/**
 * 브라우저가 띄운 호스트는 PATH가 거의 비어 있다. npm으로 설치한 CLI는 `#!/usr/bin/env node` 스크립트라서
 * node가 PATH에 없으면 뜨지 않는다. 지금 호스트를 돌리는 node와 CLI가 있는 폴더를 앞에 붙인다.
 */
export function withNodeOnPath(env, bin, platform = process.platform) {
  // Windows의 환경 변수 이름은 대소문자를 가리지 않고 보통 "Path"로 온다. 복사한 객체에서는 그 성질이 사라지므로
  // 있는 이름을 찾아 그 값을 고친다. PATH를 따로 더하면 Path와 PATH가 함께 넘어가 시스템 경로가 가려질 수 있다.
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  const sep = platform === 'win32' ? ';' : ':';
  const fallback = platform === 'win32' ? '' : '/usr/bin:/bin';
  const dirs = [dirname(process.execPath), bin && /[\\/]/.test(bin) ? dirname(bin) : null, env[key] || fallback].filter(Boolean);
  return { ...env, [key]: dirs.join(sep) };
}

const zeroUsage = () => ({ in: 0, out: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 });

/**
 * 요청 하나에 프로세스 하나를 쓰는 CLI 풀.
 *
 * 하위 클래스가 채우는 것
 *   name                  provider id
 *   prewarm               stdin에 요청이 올 때까지 기다리는 CLI면 true. 다음 요청용 프로세스를 미리 띄워 둔다
 *   childEnv(base)        자식에게 물려줄 환경 변수 (API 키처럼 구독 대신 과금되게 하는 변수는 뺀다)
 *   ready(config)         첫 실행 전에 할 준비 (선택, 비동기)
 *   args(config)          argv
 *   spawnEnv(config)      이 실행에만 더할 환경 변수 (선택)
 *   write(stdin, text, onError)   요청을 stdin에 쓴다. 기본은 본문을 쓰고 닫는다
 *   read(ev, state)       stdout의 JSON 한 줄을 해석한다. 아래 중 하나를 돌려주거나 아무것도 돌려주지 않는다
 *                           { delta }            생성된 글 조각
 *                           { note }             끝난 것은 아닌 오류 문구. 프로세스가 그냥 죽으면 이 문구로 보고한다
 *                           { error, code? }     실패로 끝남. code가 없으면 문구로 분류한다
 *                           { done: { text?, usage? } }   성공으로 끝남. text가 없으면 그동안의 delta를 이어 붙인 것을 쓴다
 *   diagnose(exitCode, stderr)   JSON 한 줄 없이 죽었을 때 종료 코드로 원인을 알 수 있으면 { code, detail } (선택)
 *   cleanup(state)        프로세스가 끝난 뒤의 뒷정리 (선택). state는 read가 받던 그 객체다
 *   version(), authStatus(), models()   호스트가 팝업에 보여 줄 정보
 */
export class CliPool {
  name = 'cli';
  prewarm = false;

  constructor({ bin, cwd = cacheDir('cwd'), env = process.env, idleTtlMs = 45_000, timeoutMs = 120_000 } = {}) {
    this.bin = bin;
    this.cwd = cwd;
    this.env = withNodeOnPath(this.childEnv(env), bin);
    this.idleTtlMs = idleTtlMs;
    this.timeoutMs = timeoutMs;
    /** @type {Map<string, Set<object>>} */
    this.idle = new Map();
    this.all = new Set();
    this.warmTarget = new Map();
    this.sweep = setInterval(() => this.#expire(), 5_000);
    this.sweep.unref?.();
  }

  childEnv(base) {
    return { ...base };
  }

  async ready() {}

  args() {
    throw new Error('args() is not implemented');
  }

  spawnEnv() {
    return null;
  }

  write(stdin, userText) {
    stdin.end(userText);
  }

  read() {}

  diagnose() {}

  cleanup() {}

  /**
   * 번역과 상관없는 CLI 명령을 한 번 실행한다.
   * @returns {Promise<{ ok: boolean, stdout: string, stderr: string }>}
   */
  exec(args, { env, timeout = 10_000 } = {}) {
    return new Promise((resolve) => {
      execFile(this.bin, args, { cwd: this.cwd, env: env || this.env, timeout, maxBuffer: 64 << 20 }, (err, stdout, stderr) =>
        resolve({ ok: !err, stdout: String(stdout || '').trim(), stderr: String(stderr || '').trim() }),
      );
    });
  }

  /** CLI의 버전. 찾지 못했으면 null */
  async version() {
    const r = await this.exec(['--version']);
    return r.ok && r.stdout ? r.stdout.split('\n')[0] : null;
  }

  async authStatus() {
    return {};
  }

  async models() {
    return [];
  }

  /**
   * 공식 CLI의 로그인 명령을 실행한다. CLI가 브라우저에 그 회사의 로그인 화면을 열고, 사용자가 마치면 스스로 끝난다.
   * 토큰은 CLI가 받아 보관한다. 호스트는 끝났는지만 본다.
   */
  loginWith(args, { timeoutMs = 300_000 } = {}) {
    this.loggingIn ||= new Promise((resolve, reject) => {
      // stdin은 열어 둔다. 닫힌 stdin을 취소로 받아들이는 CLI가 있다.
      const child = spawn(this.bin, args, { cwd: this.cwd, env: this.env, stdio: ['pipe', 'pipe', 'pipe'] });
      this.loginChild = child;
      let err = '';
      child.stdout.resume();
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (d) => {
        if (err.length < 2000) err += d;
      });
      child.stdin.on('error', () => {});
      const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
      child.on('error', (e) => {
        clearTimeout(timer);
        reject(new ProviderError(e.code === 'ENOENT' ? 'cli_not_found' : 'provider_error', `${this.name} CLI could not start: ${e.message}`));
      });
      child.on('close', (code, signal) => {
        clearTimeout(timer);
        if (code === 0) resolve({ ok: true });
        else reject(new ProviderError(signal ? 'timeout' : 'auth', (err.trim().split('\n').pop() || `${this.name} login ended with code ${code}`).slice(0, 300)));
      });
    }).finally(() => {
      this.loggingIn = null;
      this.loginChild = null;
    });
    return this.loggingIn;
  }

  #key(config) {
    return `${config.model}\u0000${config.effort || ''}\u0000${config.system}`;
  }

  #spawn(config) {
    const key = this.#key(config);
    const extra = this.spawnEnv(config);
    const child = spawn(this.bin, this.args(config), { cwd: this.cwd, env: extra ? { ...this.env, ...extra } : this.env, stdio: ['pipe', 'pipe', 'pipe'] });
    const proc = { child, key, state: 'idle', buf: '', stderr: '', backlog: [], onEvent: null, onExit: null, onClosed: null };
    this.all.add(proc);
    // 스트림이 디코딩하게 둔다. 조각마다 따로 문자열로 바꾸면 조각 경계에 걸린 한글 한 글자가 깨진다.
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdin.on('error', () => {});
    child.stderr.on('data', (d) => {
      if (proc.stderr.length < 4000) proc.stderr += d;
    });
    const feed = (line) => {
      if (!line.trim()) return;
      let ev;
      try {
        ev = JSON.parse(line);
      } catch {
        return;
      }
      // 미리 띄워 둔 프로세스는 요청이 붙기 전에도 말을 한다(agy는 뜨자마자 대화 id가 든 init을 낸다).
      // 버리지 않고 몇 개만 모아 두었다가 요청이 붙을 때 먼저 읽힌다. 뒷정리에 필요한 값이 여기 있다.
      if (proc.onEvent) proc.onEvent(ev);
      else if (proc.backlog.length < 8) proc.backlog.push(ev);
    };
    child.stdout.on('data', (d) => {
      proc.buf += d;
      let i;
      while ((i = proc.buf.indexOf('\n')) >= 0) {
        const line = proc.buf.slice(0, i);
        proc.buf = proc.buf.slice(i + 1);
        feed(line);
      }
    });
    const gone = (err, code) => {
      if (proc.state === 'dead') return;
      // 마지막 줄이 줄바꿈 없이 끝났을 수 있다.
      const rest = proc.buf;
      proc.buf = '';
      feed(rest);
      proc.state = 'dead';
      this.all.delete(proc);
      this.idle.get(key)?.delete(proc);
      proc.onExit?.(err, code);
      if (proc.onClosed) proc.onClosed();
      else if (proc.backlog.length) {
        // 한 번도 쓰이지 않고 끝난 프로세스. 남긴 것이 있으면 지운다.
        const state = { text: '', note: '' };
        try {
          for (const ev of proc.backlog) this.read(ev, state);
          this.cleanup(state);
        } catch {}
      }
    };
    child.on('error', (err) => gone(err));
    child.on('close', (code) => gone(undefined, code));
    return proc;
  }

  #park(proc) {
    if (!this.idle.has(proc.key)) this.idle.set(proc.key, new Set());
    this.idle.get(proc.key).add(proc);
  }

  /** 이 설정으로 유휴 프로세스를 n개까지 미리 띄운다. 미리 띄울 수 없는 CLI에서는 아무 일도 하지 않는다. */
  warm(config, n = 1) {
    if (!this.prewarm) return;
    const key = this.#key(config);
    this.warmTarget.set(key, { n, touched: Date.now() });
    const have = this.idle.get(key)?.size || 0;
    for (let i = have; i < n; i++) this.#park(this.#spawn(config));
  }

  #expire() {
    const now = Date.now();
    for (const [key, t] of this.warmTarget) {
      if (now - t.touched < this.idleTtlMs) continue;
      this.warmTarget.delete(key);
      for (const proc of this.idle.get(key) || []) this.#kill(proc);
      this.idle.delete(key);
    }
  }

  #kill(proc) {
    if (proc.state === 'dead') return;
    try {
      proc.child.stdin.end();
    } catch {}
    proc.child.kill('SIGTERM');
  }

  /**
   * 사용자 메시지 하나를 보내고 스트리밍 응답을 받는다.
   * @param {{ model: string, effort?: string, system: string }} config
   * @returns {Promise<{ text: string, usage: object, ms: { ttft: number|null, total: number }, warm: boolean }>}
   */
  async run(config, userText, { onDelta = () => {}, signal } = {}) {
    const cancelled = () => new ProviderError('cancelled', 'cancelled');
    if (signal?.aborted) throw cancelled();
    await this.ready(config);
    if (signal?.aborted) throw cancelled();

    const key = this.#key(config);
    const target = this.warmTarget.get(key);
    if (target) target.touched = Date.now();

    let proc = null;
    const pool = this.idle.get(key);
    if (pool?.size) {
      proc = pool.values().next().value;
      pool.delete(proc);
    }
    const warm = Boolean(proc);
    if (!proc) proc = this.#spawn(config);
    proc.state = 'busy';
    // 꺼내 쓴 만큼 다음 요청용을 다시 채운다.
    if (target && (this.idle.get(key)?.size || 0) < target.n) this.#park(this.#spawn(config));

    return new Promise((resolve, reject) => {
      const t0 = performance.now();
      const state = { text: '', note: '' };
      let ttft = null;
      let settled = false;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        proc.onEvent = null;
        proc.onExit = null;
        this.#kill(proc);
        fn(value);
      };
      const fail = (detail, code) => finish(reject, new ProviderError(code || classify(detail), String(detail).slice(0, 300)));
      const onAbort = () => finish(reject, cancelled());
      const timer = setTimeout(() => finish(reject, new ProviderError('timeout', `no result within ${this.timeoutMs} ms`)), this.timeoutMs);
      signal?.addEventListener('abort', onAbort, { once: true });

      proc.onExit = (err, code) => {
        if (err?.code === 'ENOENT') return finish(reject, new ProviderError('cli_not_found', `${this.name} CLI not found at ${this.bin}`));
        const known = this.diagnose(code, proc.stderr);
        fail(known?.detail || state.note || proc.stderr.trim() || `${this.name} exited before returning a result`, known?.code);
      };
      // 뒷정리는 프로세스가 완전히 끝난 뒤에 한다. 그 전에 하면 CLI가 종료하며 쓰는 파일을 놓친다.
      proc.onClosed = () => {
        try {
          this.cleanup(state);
        } catch {}
      };
      const onEvent = (ev) => {
        const r = this.read(ev, state);
        if (!r) return;
        if (r.note) state.note = String(r.note);
        if (r.delta) {
          if (ttft === null) ttft = Math.round(performance.now() - t0);
          state.text += r.delta;
          onDelta(r.delta);
        }
        if (r.error !== undefined) return fail(r.error || state.note || `${this.name} returned an error`, r.code);
        if (!r.done) return;
        finish(resolve, {
          text: String(r.done.text ?? state.text),
          usage: { ...zeroUsage(), ...r.done.usage },
          ms: { ttft, total: Math.round(performance.now() - t0) },
          warm,
        });
      };

      proc.onEvent = onEvent;
      for (const ev of proc.backlog.splice(0)) onEvent(ev);
      if (settled) return;

      this.write(proc.child.stdin, userText, (err) => {
        if (err) fail(`could not write to ${this.name}: ${err.message}`, 'provider_error');
      });
    });
  }

  dispose() {
    clearInterval(this.sweep);
    this.loginChild?.kill('SIGTERM');
    for (const proc of [...this.all]) this.#kill(proc);
    this.idle.clear();
    this.warmTarget.clear();
  }
}
