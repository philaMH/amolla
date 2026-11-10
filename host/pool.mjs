// 공식 claude CLI를 헤드리스로 띄워 두는 프로세스 풀.
//
// 요청 하나에 프로세스 하나를 쓴다. 한 프로세스에 메시지를 이어 보내면 대화가 쌓여서
// 토큰이 늘고 앞 페이지의 문맥이 섞인다. 대신 다음 요청용 프로세스를 미리 띄워 두면
// 시작 비용(실측 0.3~0.5초)이 요청 경로에서 빠진다.
//
// 구독 로그인을 쓰려면 --bare를 쓸 수 없다(--bare는 OAuth를 읽지 않는다). 그래서
// --safe-mode와 개별 플래그로 훅, 플러그인, MCP, 스킬, CLAUDE.md, 사용자 설정을 끈다.
// 이렇게 하면 호출당 입력이 3만 3천 토큰에서 700 토큰대로 줄어든다(실측).

import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const MODEL_RE = /^[A-Za-z0-9._\-[\]]{1,64}$/;
const EFFORTS = new Set(['low', 'medium', 'high']);

export class ClaudeError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** CLI가 돌려준 오류 문구를 확장이 안내할 수 있는 코드로 바꾼다. */
export function classify(text) {
  const t = String(text || '');
  if (/usage limit|rate limit|limit reached|out of (extra )?usage|quota|\b429\b/i.test(t)) return 'limit';
  if (/log ?in|not authenticated|authenticat|credential|oauth|unauthori[sz]ed|\b401\b|\b403\b/i.test(t)) return 'auth';
  if (/overloaded|\b529\b|\b503\b|\b500\b/i.test(t)) return 'overloaded';
  return 'claude_error';
}

function childEnv(base) {
  const env = {};
  for (const [k, v] of Object.entries(base)) {
    // API 키가 있으면 claude -p가 구독 대신 키로 과금한다. 중첩 세션 변수도 물려주지 않는다.
    if (/^ANTHROPIC_/.test(k)) continue;
    if (/^CLAUDE/.test(k) && k !== 'CLAUDE_CONFIG_DIR' && k !== 'CLAUDE_CODE_OAUTH_TOKEN') continue;
    env[k] = v;
  }
  return env;
}

function defaultCwd() {
  // 경로가 시스템 프롬프트에 들어가므로 실행마다 같아야 프롬프트 캐시가 맞는다.
  const dir =
    process.platform === 'darwin'
      ? join(homedir(), 'Library', 'Caches', 'amolla', 'cwd')
      : join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'amolla', 'cwd');
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function findClaude() {
  const candidates = [
    process.env.AMOLLA_CLAUDE,
    join(homedir(), '.local', 'bin', 'claude'),
    join(homedir(), '.claude', 'local', 'claude'),
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude',
    ...(process.env.PATH || '').split(':').map((p) => join(p, 'claude')),
  ].filter(Boolean);
  return candidates.find((p) => existsSync(p)) || 'claude';
}

export class ClaudePool {
  name = 'claude';

  constructor({ claudeBin, cwd = defaultCwd(), env = process.env, idleTtlMs = 45_000, timeoutMs = 120_000 } = {}) {
    this.claudeBin = claudeBin;
    this.cwd = cwd;
    this.env = childEnv(env);
    this.idleTtlMs = idleTtlMs;
    this.timeoutMs = timeoutMs;
    /** @type {Map<string, Set<object>>} */
    this.idle = new Map();
    this.all = new Set();
    this.warmTarget = new Map();
    this.sweep = setInterval(() => this.#expire(), 5_000);
    this.sweep.unref?.();
  }

  /** 번역과 상관없는 CLI 명령을 한 번 실행한다. 실패하면 null */
  #cli(args) {
    return new Promise((resolve) => {
      execFile(this.claudeBin, args, { env: this.env, timeout: 10_000 }, (err, stdout) => resolve(err ? null : String(stdout).trim()));
    });
  }

  /** claude CLI의 버전. 찾지 못했으면 null */
  version() {
    return this.#cli(['--version']);
  }

  /** claude auth status의 결과. 읽지 못했으면 빈 객체 */
  async authStatus() {
    try {
      return JSON.parse((await this.#cli(['auth', 'status'])) || '{}');
    } catch {
      return {};
    }
  }

  #args({ model, effort, system }) {
    if (!MODEL_RE.test(model)) throw new ClaudeError('bad_request', `invalid model: ${model}`);
    const args = [
      '-p',
      '--model', model,
      '--safe-mode',
      '--setting-sources', '',
      '--strict-mcp-config',
      '--disable-slash-commands',
      '--no-session-persistence',
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--include-partial-messages',
      '--verbose',
      '--system-prompt', system,
    ];
    if (effort && EFFORTS.has(effort)) args.push('--effort', effort);
    args.push('--tools', ''); // 내장 도구 전부 끔. 페이지 글이 모델에게 무언가 시켜도 실행할 수단이 없다.
    return args;
  }

  #key(config) {
    return `${config.model}\u0000${config.effort || ''}\u0000${config.system}`;
  }

  #spawn(config) {
    const key = this.#key(config);
    const child = spawn(this.claudeBin, this.#args(config), { cwd: this.cwd, env: this.env, stdio: ['pipe', 'pipe', 'pipe'] });
    const proc = { child, key, state: 'idle', buf: '', stderr: '', onEvent: null, onExit: null };
    this.all.add(proc);
    // 스트림이 디코딩하게 둔다. 조각마다 따로 문자열로 바꾸면 조각 경계에 걸린 한글 한 글자가 깨진다.
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdin.on('error', () => {});
    child.stderr.on('data', (d) => {
      if (proc.stderr.length < 4000) proc.stderr += d;
    });
    child.stdout.on('data', (d) => {
      proc.buf += d;
      let i;
      while ((i = proc.buf.indexOf('\n')) >= 0) {
        const line = proc.buf.slice(0, i);
        proc.buf = proc.buf.slice(i + 1);
        if (!line.trim()) continue;
        let ev;
        try {
          ev = JSON.parse(line);
        } catch {
          continue;
        }
        proc.onEvent?.(ev);
      }
    });
    const gone = (err) => {
      if (proc.state === 'dead') return;
      proc.state = 'dead';
      this.all.delete(proc);
      this.idle.get(key)?.delete(proc);
      proc.onExit?.(err);
    };
    child.on('error', gone);
    child.on('close', () => gone());
    return proc;
  }

  #park(proc) {
    if (!this.idle.has(proc.key)) this.idle.set(proc.key, new Set());
    this.idle.get(proc.key).add(proc);
  }

  /** 이 설정으로 유휴 프로세스를 n개까지 미리 띄운다. */
  warm(config, n = 1) {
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
   * @returns {Promise<{ text: string, usage: object, ms: { ttft: number|null, total: number }, warm: boolean }>}
   */
  run(config, userText, { onDelta = () => {}, signal } = {}) {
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
      const onAbort = () => finish(reject, new ClaudeError('cancelled', 'cancelled'));
      const timer = setTimeout(() => finish(reject, new ClaudeError('timeout', `no result within ${this.timeoutMs} ms`)), this.timeoutMs);
      if (signal?.aborted) return onAbort();
      signal?.addEventListener('abort', onAbort, { once: true });

      proc.onExit = (err) => {
        if (err?.code === 'ENOENT') return finish(reject, new ClaudeError('claude_not_found', `claude CLI not found at ${this.claudeBin}`));
        const detail = proc.stderr.trim().slice(0, 300) || 'claude exited before returning a result';
        finish(reject, new ClaudeError(classify(detail), detail));
      };
      proc.onEvent = (ev) => {
        if (ev.type === 'stream_event') {
          const e = ev.event;
          if (e?.type === 'content_block_delta' && e.delta?.type === 'text_delta' && e.delta.text) {
            if (ttft === null) ttft = Math.round(performance.now() - t0);
            onDelta(e.delta.text);
          }
          return;
        }
        if (ev.type !== 'result') return;
        const total = Math.round(performance.now() - t0);
        if (ev.is_error || (ev.subtype && ev.subtype !== 'success')) {
          const detail = String(ev.result || ev.subtype || 'claude returned an error').slice(0, 300);
          return finish(reject, new ClaudeError(classify(detail), detail));
        }
        const u = ev.usage || {};
        finish(resolve, {
          text: String(ev.result ?? ''),
          usage: {
            in: u.input_tokens || 0,
            out: u.output_tokens || 0,
            cacheRead: u.cache_read_input_tokens || 0,
            cacheWrite: u.cache_creation_input_tokens || 0,
            costUsd: ev.total_cost_usd || 0,
          },
          ms: { ttft, total },
          warm,
        });
      };

      const line = JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: userText }] } });
      proc.child.stdin.write(`${line}\n`, (err) => {
        if (err) finish(reject, new ClaudeError('claude_error', `could not write to claude: ${err.message}`));
      });
    });
  }

  dispose() {
    clearInterval(this.sweep);
    for (const proc of [...this.all]) this.#kill(proc);
    this.idle.clear();
    this.warmTarget.clear();
  }
}
