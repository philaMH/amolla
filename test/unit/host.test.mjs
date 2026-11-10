import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDecoder, encode } from '../../host/protocol.mjs';
import { SegmentParser, buildSystemPrompt, buildUserMessage, checkTags, hasForeignScript, validate } from '../../host/prompt.mjs';
import { translateBatch, translateHedged, createFakeBackend } from '../../host/translate.mjs';
import { classify } from '../../host/pool.mjs';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { removeLegacy } from '../../host/install.mjs';

test('프레이밍: 조각나서 들어와도 메시지 단위로 복원한다', () => {
  const msgs = [{ type: 'hello' }, { type: 'seg', text: '한글과 emoji 🙂' }, { n: 3 }];
  const bytes = Buffer.concat(msgs.map(encode));
  const got = [];
  const feed = createDecoder((m) => got.push(m));
  for (let i = 0; i < bytes.length; i += 5) feed(bytes.subarray(i, i + 5));
  assert.deepEqual(got, msgs);
});

test('프레이밍: 1MB를 넘는 메시지는 보내지 않는다', () => {
  assert.throws(() => encode({ text: 'x'.repeat(1024 * 1024) }), /too large/);
});

test('파서: 글자 단위로 흘려도 세그먼트를 순서대로 꺼낸다', () => {
  const out = '<t id="1">첫 문단</t>\n<t id="2">둘째 <g1>링크</g1> 문단</t>\n<t id=3>따옴표 없는 id</t>';
  const p = new SegmentParser();
  const done = [];
  let sawPartial = false;
  for (const ch of out) {
    const r = p.push(ch);
    done.push(...r.done);
    if (r.partial) sawPartial = true;
  }
  assert.deepEqual(done, [
    { id: 1, text: '첫 문단' },
    { id: 2, text: '둘째 <g1>링크</g1> 문단' },
    { id: 3, text: '따옴표 없는 id' },
  ]);
  assert.ok(sawPartial);
});

test('파서: 닫히지 않은 세그먼트는 완성으로 치지 않는다', () => {
  const r = new SegmentParser().push('<t id="1">끝</t><t id="2">잘린 문');
  assert.deepEqual(r.done, [{ id: 1, text: '끝' }]);
  assert.deepEqual(r.partial, { id: 2, text: '잘린 문' });
});

test('태그 검사: 같은 집합과 올바른 중첩만 통과한다', () => {
  const src = 'See <g1>the <g2>docs</g2></g1> and <x3/> now';
  assert.equal(checkTags(src, '<x3/>를 보고 <g1><g2>문서</g2>를</g1> 보라'), true);
  assert.equal(checkTags('Run <c1>npm i</c1> first', '먼저 <c1>npm i</c1>를 실행한다'), true);
  assert.equal(checkTags('Run <c1>npm i</c1> first', '먼저 npm i를 실행한다'), false, 'c 태그 누락');
  assert.equal(checkTags(src, '<g1><g2>문서</g2></g1>를 보라'), false, 'x3 누락');
  assert.equal(checkTags(src, '<g1><g2>문서</g1></g2> <x3/>'), false, '교차 중첩');
  assert.equal(checkTags(src, '<g1><g2>문서</g2></g1> <x3/> <g4>덤</g4>'), false, '없는 태그 추가');
  assert.equal(checkTags('plain', '평문'), true);
  assert.equal(checkTags('plain', '<g1>평문</g1>'), false);
});

test('문자 체계 오염: 원문에 없던 한자·가나를 잡는다', () => {
  assert.equal(hasForeignScript('after two thousand cycles', '2,000회 충放電 후에도', 'ko'), true);
  assert.equal(hasForeignScript('after two thousand cycles', '2,000회 충전 후에도', 'ko'), false);
  assert.equal(hasForeignScript('The kanji 電 means electricity', '한자 電은 전기를 뜻한다', 'ko'), false);
  assert.equal(hasForeignScript('a province of the Qing Empire', '청 제국의 한 성(省)으로', 'ko'), false, '괄호 안 한자 병기는 허용');
});

test('검증: 빈 번역, 덧붙인 설명, 잘린 번역을 잡는다', () => {
  assert.equal(validate('Hello', '', 'ko'), 'empty');
  assert.equal(validate('<g1>Hello</g1>', '<g1></g1>', 'ko'), 'empty');
  assert.equal(validate('Hi', `안녕. ${'설명 '.repeat(60)}`, 'ko'), 'length');
  assert.equal(validate('word '.repeat(80), '단어', 'ko'), 'length');
  assert.equal(validate('Hello world', '안녕하세요', 'ko'), null);
});

test('프롬프트: 대상 언어와 페이지 맥락이 들어간다', () => {
  assert.match(buildSystemPrompt('ko'), /into Korean/);
  assert.match(buildSystemPrompt('ko'), /plain written style/);
  assert.match(buildSystemPrompt('ko', { tone: 'polite' }), /polite formal style/);
  assert.match(buildSystemPrompt('ko'), /Habits of translated Korean to avoid/);
  assert.doesNotMatch(buildSystemPrompt('ko'), /<instructions>/);
  assert.match(buildSystemPrompt('ko', { instructions: '  merganser는 비오리로 옮긴다.  ' }), /<instructions>\nmerganser는 비오리로 옮긴다\.\n<\/instructions>/);
  assert.ok(buildSystemPrompt('ko', { instructions: 'x'.repeat(5000) }).length < buildSystemPrompt('ko').length + 1800, '지침은 1500자로 자른다');
  assert.throws(() => buildSystemPrompt('xx'), /unsupported/);
  const msg = buildUserMessage([{ id: 1, text: 'A &lt;b&gt;' }], { title: 'T "q"', site: 'example.com/a', before: 'prev' });
  assert.equal(msg, '<page title="T &quot;q&quot;" site="example.com/a"/>\n<context>prev</context>\n<s id="1">A &lt;b&gt;</s>');
  const withMemory = buildUserMessage([{ id: 1, text: 'x' }], { memory: [{ src: 'Common <merganser>', tgt: '비오리' }], retry: ['script', 'nope'] });
  assert.match(withMemory, /<memory>\n<m><src>Common &lt;merganser&gt;<\/src><tgt>비오리<\/tgt><\/m>\n<\/memory>/);
  assert.equal((withMemory.match(/<retry>/g) || []).length, 1);
});

test('오류 분류', () => {
  assert.equal(classify('Claude usage limit reached. Resets at 3pm'), 'limit');
  assert.equal(classify('Please run /login'), 'auth');
  assert.equal(classify('API Error: 529 overloaded'), 'overloaded');
  assert.equal(classify('something else'), 'claude_error');
});

async function runFake(segments) {
  const backend = createFakeBackend({ delayMs: 0 });
  const got = [];
  const partials = [];
  const res = await translateBatch({
    backend,
    model: 'haiku',
    target: 'ko',
    segments,
    onSegment: (s) => got.push(s),
    onPartial: (p) => partials.push(p),
  });
  return { got, partials, res, backend };
}

test('묶음 번역: 정상 경로는 호출 한 번에 모든 세그먼트를 돌려준다', async () => {
  const { got, res, backend } = await runFake([
    { id: 1, text: 'One' },
    { id: 2, text: 'Two <g1>link</g1>' },
  ]);
  assert.deepEqual(got, [
    { id: 1, text: '[가] One' },
    { id: 2, text: '[가] Two <g1>link</g1>' },
  ]);
  assert.equal(backend.calls, 1);
  assert.equal(res.stats.retried, 0);
});

test('묶음 번역: 빠진 세그먼트와 깨진 태그는 다시 요청해서 채운다', async () => {
  const { got, res, backend } = await runFake([
    { id: 1, text: 'Fine' },
    { id: 2, text: 'Lost __DROP__' },
    { id: 3, text: 'Broken <g1>tag</g1> __BREAKTAG__' },
  ]);
  assert.equal(backend.calls, 2);
  assert.equal(res.stats.retried, 2);
  assert.equal(res.stats.failed, 0);
  const byId = Object.fromEntries(got.map((s) => [s.id, s]));
  assert.equal(byId[2].text, '[가] Lost __DROP__');
  assert.equal(byId[3].text, '[가] Broken <g1>tag</g1> __BREAKTAG__');
  assert.equal(byId[3].issue, undefined);
  assert.equal(got.length, 3);
});

test('다듬기: 1차 번역을 먼저 내보내고 다듬은 확정본을 다시 내보낸다', async () => {
  const backend = createFakeBackend({ delayMs: 0 });
  const got = [];
  const res = await translateBatch({
    backend,
    model: 'sonnet',
    target: 'ko',
    polish: true,
    segments: [
      { id: 1, text: 'One <g1>link</g1>' },
      { id: 2, text: 'Two __NOPOLISH__' },
    ],
    onSegment: (s) => got.push(s),
  });
  assert.deepEqual(got, [
    { id: 1, text: '[가] One <g1>link</g1>', draft: true },
    { id: 2, text: '[가] Two __NOPOLISH__', draft: true },
    { id: 1, text: '[다듬음] [가] One <g1>link</g1>', revised: true },
    { id: 2, text: '[가] Two __NOPOLISH__', revised: true }, // 다듬은 결과가 없으면 1차 번역으로 확정
  ]);
  assert.equal(backend.calls, 2);
  assert.equal(res.stats.polished, 1);
  assert.equal(res.usage.calls, 2);
});

test('묶음 번역: 끝내 안 오는 세그먼트는 오류로 표시하고 나머지는 살린다', async () => {
  const { got, res } = await runFake([
    { id: 1, text: 'Fine' },
    { id: 2, text: 'Never __FAIL__' },
  ]);
  assert.deepEqual(got, [
    { id: 1, text: '[가] Fine' },
    { id: 2, error: 'missing' },
  ]);
  assert.equal(res.stats.failed, 1);
});

test('급한 묶음: 두 번 보내 첫 줄을 먼저 내놓은 쪽만 쓰고, 다른 쪽은 끊는다', async () => {
  const wait = (ms, signal) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, ms);
      signal.addEventListener('abort', () => (clearTimeout(timer), reject(Object.assign(new Error('cancelled'), { code: 'cancelled' }))), { once: true });
    });
  const backend = {
    calls: 0,
    cancelled: 0,
    async run(_config, userText, { onDelta, signal }) {
      const k = this.calls++;
      const lines = [...userText.matchAll(/<s id="(\d+)">/g)].map((m) => `<t id="${m[1]}">${k ? '빠른' : '느린'} 쪽 ${m[1]}</t>`);
      try {
        await wait(k ? 5 : 80, signal); // 먼저 보낸 요청이 늦게 시작한다
        for (const line of lines) {
          onDelta(line);
          await wait(5, signal);
        }
      } catch (err) {
        this.cancelled += 1;
        throw err;
      }
      return { text: lines.join('\n'), usage: { in: 1, out: 1, cacheRead: 0, cacheWrite: 0, costUsd: 0 }, ms: { ttft: 5, total: 20 }, warm: true };
    },
  };
  const got = [];
  const res = await translateHedged({ backend, model: 'sonnet', target: 'ko', mode: 'subs', segments: [{ id: 1, text: 'One' }, { id: 2, text: 'Two' }], onSegment: (s) => got.push(s) });
  assert.deepEqual(got, [{ id: 1, text: '빠른 쪽 1' }, { id: 2, text: '빠른 쪽 2' }], '두 답을 섞지 않는다');
  assert.deepEqual([backend.calls, backend.cancelled, res.usage.calls, res.stats.hedged], [2, 1, 1, true]);

  // 밖에서 취소하면 둘 다 끊긴다
  const ctl = new AbortController();
  backend.calls = 2; // 둘 다 빠른 쪽처럼 굴게 한다
  const pending = translateHedged({ backend, model: 'sonnet', target: 'ko', mode: 'subs', segments: [{ id: 1, text: 'One' }], onSegment: () => {}, signal: ctl.signal });
  ctl.abort();
  await assert.rejects(pending, { code: 'cancelled' });
});

test('설치: 옛 이름의 등록은 이 폴더에서 만든 것과 실행 스크립트가 없어진 것만 지운다', () => {
  const generated = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'host', '.generated');
  const register = (launcher) => {
    const dir = mkdtempSync(join(tmpdir(), 'amolla-hosts-'));
    writeFileSync(join(dir, 'dev.merganser.host.json'), JSON.stringify({ name: 'dev.merganser.host', path: launcher }));
    return dir;
  };
  const left = (dir) => existsSync(join(dir, 'dev.merganser.host.json'));
  const ours = register(join(generated, 'merganser-host-unit-test'));
  const gone = register(join(tmpdir(), 'no-such-checkout', 'host', '.generated', 'merganser-host'));
  const elsewhere = register(process.execPath); // 다른 폴더에 있고 아직 실행할 수 있는 스크립트
  const empty = mkdtempSync(join(tmpdir(), 'amolla-hosts-'));
  try {
    assert.equal(removeLegacy(ours).length, 1);
    assert.equal(removeLegacy(gone).length, 1);
    assert.deepEqual(removeLegacy(elsewhere), [], '다른 폴더의 옛 버전이 쓰고 있을 수 있다');
    assert.deepEqual(removeLegacy(empty), []);
    assert.deepEqual([left(ours), left(gone), left(elsewhere)], [false, false, true]);
  } finally {
    for (const dir of [ours, gone, elsewhere, empty]) rmSync(dir, { recursive: true, force: true });
  }
});
