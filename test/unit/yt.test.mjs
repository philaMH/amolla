// YouTube 자막 원본을 번역 단위로 바꾸는 로직. 픽스처는 실제 json3와 같은 모양으로 직접 쓴 글이다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildSubtitlePrompt } from '../../host/prompt.mjs';
import { translateBatch, createFakeBackend } from '../../host/translate.mjs';

await import('../../extension/yt-cues.js');
const C = globalThis.__mgsCues;
const fixture = (name) => JSON.parse(readFileSync(new URL(`../fixtures/youtube/${name}`, import.meta.url), 'utf8'));
const manual = (rows) => ({ events: rows.map(([s, e, text]) => ({ tStartMs: s * 1000, dDurationMs: (e - s) * 1000, segs: [{ utf8: text }] })) });
const units = (data) => C.buildUnits(C.parseJson3(data));
const texts = (list) => list.map((u) => u.text);

test('사람이 만든 자막: 여러 큐에 걸친 문장을 하나로 합친다', () => {
  const list = units(fixture('manual1.en.json'));
  assert.deepEqual(texts(list).slice(0, 5), [
    'A river does not simply flow through a valley that was already there.',
    'It carves the valley itself, one flood at a time.',
    '[Music]',
    'Look at the outside of this bend.',
    'The water runs faster here, so it cuts into the bank.',
  ]);
  assert.deepEqual([list[0].start, list[0].end], [1000, 6400], '첫 큐의 시작부터 다음 문장 직전까지 보여 준다');
  assert.equal(list[2].eos, true);
});

test('사람이 만든 자막: 7초를 넘는 문장은 큐 경계에서 나누고, 문장의 끝 조각에만 eos를 붙인다', () => {
  const list = units(fixture('manual1.en.json'));
  const i = list.findIndex((u) => u.text.startsWith('On the inside'));
  assert.deepEqual(texts(list.slice(i, i + 2)), ['On the inside of the bend the current slows down,', 'the sand and gravel it was carrying settle out, and a beach slowly grows where the bank used to be.']);
  assert.deepEqual([list[i].eos, list[i + 1].eos], [false, true]);
  for (const u of list) assert.ok(u.end > u.start && u.end - u.start <= C.LIMITS.maxMs + 1000, `${u.text} ${u.end - u.start}ms`);
});

test('자동 생성 자막: 굴러가는 줄을 버리고 단어 시각으로 문장을 다시 세운다', () => {
  const parsed = C.parseJson3(fixture('asr1.en.asr.json'));
  assert.equal(parsed.asr, true);
  assert.equal(parsed.tokens.some((t) => t.text.includes('\n')), false, '줄바꿈 이벤트는 토큰이 아니다');
  const list = C.buildUnits(parsed);
  assert.deepEqual(texts(list), [
    'Start with the hub in your left hand.',
    'Each spoke goes through the flange from the outside, and you want the heads to alternate.',
    'That way the pull on the hub stays even.',
    'Now check the tension with your thumb.',
    'A loose spoke sounds dull.',
  ]);
  assert.equal(list[0].start, 1000);
  assert.equal(list[1].start, 3400, '문장은 첫 단어가 나오는 시각에 시작한다');
  assert.equal(list[2].start, 8800, '줄 중간에서 시작하는 문장도 제 단어의 시각을 쓴다');
  assert.ok(list[2].end <= 60000 && list[3].start === 60000);
});

test('자동 생성 자막: 긴 문장은 쉼표 뒤나 접속사 앞에서 나눈다', () => {
  const words = 'When the rim is true, you can stop turning the nipples, but if it still wobbles after a full turn, you go back to the first spoke and start over again from there.'.split(' ');
  const data = { events: [{ tStartMs: 0, dDurationMs: 20000, segs: words.map((w, i) => ({ utf8: i ? ` ${w}` : w, tOffsetMs: i * 400 })) }] };
  const list = units(data);
  assert.ok(list.length >= 2);
  assert.equal(list.map((u) => u.text).join(' '), words.join(' '), '나눠도 낱말을 잃지 않는다');
  for (const u of list.slice(0, -1)) assert.match(u.text, /,$/, `절 경계에서 끊는다: ${u.text}`);
  for (const u of list) assert.ok(u.text.length <= C.LIMITS.maxChars);
  assert.deepEqual(list.map((u) => u.eos), [...list.slice(0, -1).map(() => false), true]);
});

test('문장부호가 없는 자막은 말이 끊긴 자리에서 문장을 끊는다', () => {
  const seg = (words, t0) => words.split(' ').map((w, i) => ({ utf8: ` ${w}`, tOffsetMs: t0 + i * 300 }));
  const data = { events: [{ tStartMs: 0, dDurationMs: 20000, segs: [...seg('first we mark the center', 0), ...seg('then we drill the hole', 4500)] }] };
  assert.deepEqual(texts(units(data)), ['first we mark the center', 'then we drill the hole']);
});

test('아주 짧은 문장은 이어지는 문장에 붙이고, 약어의 마침표에서는 끊지 않는다', () => {
  const list = units(manual([[0, 0.6, 'Okay.'], [0.7, 3, 'Dr. Lee opens the valve.'], [3.2, 6, 'Then nothing happens.']]));
  assert.deepEqual(texts(list), ['Okay. Dr. Lee opens the valve.', 'Then nothing happens.']);
  const asr = { events: [{ tStartMs: 0, dDurationMs: 9000, segs: ['Ask', ' Dr.', ' Lee', ' about', ' the', ' valve.', ' She', ' built', ' it.'].map((utf8, i) => ({ utf8, tOffsetMs: i * 500 })) }] };
  assert.deepEqual(texts(units(asr)), ['Ask Dr. Lee about the valve.', 'She built it.']);
});

test('일본어처럼 붙여 쓰는 글은 큐를 붙여서 잇는다', () => {
  assert.deepEqual(texts(units(manual([[0, 2, '川は谷を'], [2, 4, '削っていく。']]))), ['川は谷を削っていく。']);
});

/** pickTrack의 결과를 "종류 트랙 원문트랙"으로 줄여 쓴다. */
const pick = (tracks, target = 'ko') => {
  const r = C.pickTrack(tracks, target);
  return [r.kind, r.track && `${r.track.lang}${r.track.kind && '.asr'}`, r.source && `${r.source.lang}${r.source.kind && '.asr'}`].filter(Boolean).join(' ');
};

test('트랙 고르기: 말하는 언어의 사람 자막을 먼저, 없으면 자동 생성 자막을 쓴다', () => {
  const t = (lang, kind = '') => ({ lang, kind, url: `https://www.youtube.com/api/timedtext?v=x&lang=${lang}${kind ? '&kind=asr' : ''}` });
  assert.equal(pick([]), 'none');
  assert.equal(pick([t('en', 'asr')]), 'translate en.asr');
  assert.equal(pick([t('fr'), t('en'), t('en', 'asr')]), 'translate en');
  assert.equal(pick([t('en'), t('ja', 'asr')]), 'translate ja.asr', '말하는 언어의 자동 자막이 다른 언어로 옮긴 사람 자막보다 원문에 가깝다');
  assert.equal(pick([t('fr'), t('en')]), 'translate en');
  assert.equal(pick([t('en'), t('ko'), t('en', 'asr')]), 'native ko en', '한국어 자막이 이미 있으면 번역하지 않는다');
  assert.equal(pick([t('ko', 'asr'), t('en')]), 'same', '한국어 영상');
  assert.equal(pick([t('ko')]), 'same');
  assert.equal(pick([t('zh-TW'), t('en', 'asr')], 'zh-CN'), 'translate en.asr', '번체 자막은 간체 대상의 기존 자막으로 치지 않는다');
  assert.equal(pick([t('zh-Hans'), t('en', 'asr')], 'zh-CN'), 'native zh-Hans en.asr');
});

test('트랙 고르기: 자동 더빙된 영상에서는 더빙 언어의 자동 자막 말고 원어 자막을 쓴다', () => {
  // 실제 영상의 구성: 더빙 언어마다 자동 생성 트랙이 있고(variant=timing-optimized), 목록은 표시 이름 순이라 원어가 맨 앞이 아니다.
  const t = (lang, { kind = 'asr', dub = true, primary = false } = {}) => ({ lang, kind, primary, url: `https://www.youtube.com/api/timedtext?v=x&lang=${lang}${kind ? `&kind=asr&variant=${dub ? 'timing-optimized' : 'gemini'}` : ''}` });
  assert.equal(pick([t('nl'), t('de'), t('en', { dub: false, primary: true }), t('ko')]), 'translate en.asr', 'YouTube가 기본 자막으로 표시한 트랙');
  assert.equal(pick([t('nl'), t('de'), t('en', { dub: false }), t('ko')]), 'translate en.asr', '표시가 없으면 더빙용이 아닌 트랙');
  assert.equal(pick([t('nl'), t('en', { dub: false }), t('en', { kind: '', primary: true })]), 'translate en', '원어의 사람 자막이 있으면 그것');
  assert.equal(pick([t('en'), t('ko', { dub: false, primary: true })]), 'same', '한국어 영상을 영어로 더빙한 경우');
  assert.equal(pick([t('nl'), t('en'), t('de')]), 'translate en.asr', '끝내 가리지 못하면 영어, 없으면 첫 트랙');
  assert.equal(pick([t('nl'), t('de')]), 'translate nl.asr');
});

test('문장부호가 따로 떨어진 토큰으로 와도 앞말에 붙인다', () => {
  const words = ['Dus', ' ,', ' naar', ' mijn', ' mening', ' .', ' Goed', ' ?'];
  const data = { events: [{ tStartMs: 0, dDurationMs: 6000, segs: words.map((utf8, i) => ({ utf8, tOffsetMs: i * 400 })) }] };
  assert.deepEqual(texts(units(data)), ['Dus, naar mijn mening. Goed?']);
});

test('자막 주소: 플레이어 요청의 토큰을 옮겨 붙이고, 다른 출처나 다른 영상의 주소는 거부한다', () => {
  const origin = 'https://www.youtube.com';
  const captured = `${origin}/api/timedtext?v=abc&lang=en&pot=TOKEN&potc=1&c=WEB&cver=2.1&fmt=json3&tlang=fr`;
  const url = new URL(C.mergeUrl(`${origin}/api/timedtext?v=abc&lang=ja&kind=asr&variant=gemini&signature=S`, captured, origin));
  assert.deepEqual(Object.fromEntries(url.searchParams), { v: 'abc', lang: 'ja', kind: 'asr', variant: 'gemini', signature: 'S', pot: 'TOKEN', potc: '1', c: 'WEB', cver: '2.1', fmt: 'json3' });
  // 플레이어가 자동 생성 자막을 받고 있을 때 사람 자막을 요청해도, 트랙을 고르는 값은 따라오지 않는다
  const fromAsr = `${origin}/api/timedtext?v=abc&lang=en&kind=asr&variant=gemini&name=x&pot=TOKEN&c=WEB&fmt=json3`;
  assert.deepEqual(Object.fromEntries(new URL(C.mergeUrl(`${origin}/api/timedtext?v=abc&lang=ko&signature=S`, fromAsr, origin)).searchParams), { v: 'abc', lang: 'ko', signature: 'S', pot: 'TOKEN', c: 'WEB', fmt: 'json3' });
  assert.equal(C.mergeUrl('https://evil.example/api/timedtext?v=abc&lang=ja', captured, origin), null);
  assert.equal(C.mergeUrl(`${origin}/watch?v=abc`, captured, origin), null);
  assert.equal(C.mergeUrl(`${origin}/api/timedtext?v=other&lang=ja`, captured, origin), null);
});

test('다음 묶음: 재생 위치에서 가까운 것부터, 정해 둔 시간 안에서만, 문장 끝에서 끊는다', () => {
  const list = Array.from({ length: 20 }, (_, i) => ({ start: i * 3000, end: i * 3000 + 2800, text: `line ${i}`, eos: i % 2 === 1 }));
  const status = new Array(20).fill(0);
  const opts = { horizonMs: 30_000, maxUnits: 3, maxChars: 500 };
  assert.deepEqual(C.nextBatch(list, status, 7000, opts), { from: 2, to: 5, lead: -1000 }, '지금 화면에 있어야 할 줄부터 잡고, 문장 중간이면 끝까지 더 넣는다');
  for (let i = 2; i <= 5; i++) status[i] = 1;
  assert.deepEqual(C.nextBatch(list, status, 7000, opts), { from: 6, to: 9, lead: 11_000 });
  for (let i = 6; i <= 13; i++) status[i] = 2;
  assert.equal(C.nextBatch(list, status, 7000, opts), null, '앞선 시간이 충분하면 쉰다');
  assert.deepEqual(C.nextBatch(list, status, 20_000, opts), { from: 14, to: 17, lead: 22_000 });
  assert.equal(C.nextBatch(list, status, 60_000, opts), null, '영상 끝');
  assert.equal(C.unitAt(list, 2900), -1);
  assert.equal(C.unitAt(list, 3000), 1);
});

test('대상 언어 자막이 있는 영상: 그 트랙의 큐에 같은 시간대의 원문을 붙인다', () => {
  const list = C.pairTracks(C.parseJson3(fixture('hasko.ko.json')), C.parseJson3(fixture('hasko.en.json')));
  assert.deepEqual(list.map((u) => [u.text, u.tgt]), [
    ['The sea rises and falls twice a day.', '바다는 하루에 두 번 오르내립니다'],
    ['The moon does most of the pulling.', '대부분은 달이 끌어당긴 결과예요'],
    ['The sun adds a little on top.', '거기에 해가 조금 보탭니다'],
  ]);
  assert.equal(C.pairTracks(C.parseJson3(fixture('hasko.ko.json')), null)[0].text, '');
});

test('읽는 속도: 넷플릭스 한국어 기준대로 한글은 1, 로마자와 공백은 0.5로 센다', () => {
  assert.equal(C.subtitleChars('API를 호출해요'), 1.5 + 0.5 + 5);
  assert.equal(C.readingSpeed('가나다라마바', 2000), 3);
});

test('자막 프롬프트: 페이지 번역과 같은 입출력 형식에 자막 규칙을 담는다', async () => {
  const p = buildSubtitlePrompt('ko', { instructions: '화자 이름은 원어로 둔다.' });
  assert.match(p, /^You are a professional subtitle translator/);
  assert.match(p, /one <t> element per <s> element/);
  assert.match(p, /No period or comma at the end of a subtitle/);
  assert.match(p, /<instructions>\n화자 이름은 원어로 둔다\.\n<\/instructions>/);
  assert.throws(() => buildSubtitlePrompt('xx'), /unsupported/);

  const backend = createFakeBackend({ delayMs: 0 });
  const got = [];
  await translateBatch({ backend, model: 'sonnet', target: 'ko', mode: 'subs', polish: true, segments: [{ id: 1, text: 'One line' }], onSegment: (s) => got.push(s) });
  assert.deepEqual(got, [{ id: 1, text: '[자] One line' }], '자막은 자막 프롬프트로 번역하고 다듬기 호출을 하지 않는다');
  assert.equal(backend.calls, 1);
});

test('요청 계획: 첫 묶음은 작게 보내고, 뒤 묶음은 앞 묶음의 번역을 기억으로 받아 차례로 나간다', () => {
  const list = Array.from({ length: 40 }, (_, i) => ({ start: i * 3000, end: i * 3000 + 2800, text: i === 5 ? '이미 한국어인 줄' : `line <${i}>`, eos: true }));
  const plan = C.createPlanner(list, 'ko');
  assert.equal(plan.status[5], C.ST.SAME, '이미 대상 언어인 줄은 보내지 않는다');

  const a = plan.take(0, 60_000);
  assert.deepEqual([a.from, a.to, a.priority, a.memory, a.before], [0, 2, 0, undefined, undefined]);
  assert.deepEqual(a.items[1], { sid: 2, text: 'line &lt;1&gt;' });
  assert.equal(plan.take(0, 60_000), null, '급하지 않은 다음 묶음은 앞 묶음이 끝나길 기다린다');
  for (const it of a.items) assert.equal(plan.settle(it.sid, `번역 &lt;${it.sid}&gt;`), true);
  assert.equal(plan.settle(1, '늦게 온 답'), false, '이미 받은 줄은 다시 받지 않는다');
  assert.equal(plan.finish(a.id, true), true);
  assert.equal(plan.tgt[1], '번역 <2>');

  const b = plan.take(0, 60_000);
  assert.deepEqual([b.from, b.to, b.priority], [3, 4, 0], '보낼 필요 없는 줄 앞에서 묶음이 끝난다');
  assert.deepEqual(b.memory, [0, 1, 2].map((i) => ({ src: `line <${i}>`, tgt: `번역 <${i + 1}>` })));

  // 번역해 두지 않은 곳으로 뛰면 앞 묶음이 돌고 있어도 바로, 다시 작은 묶음으로 보낸다
  plan.jump(90_000);
  const c = plan.take(90_000, 60_000);
  assert.deepEqual([c.from, c.to, c.lead <= 0], [30, 32, true]);
  assert.match(c.before, /line <29>$/);
  assert.equal(plan.take(90_000, 60_000), null, '동시에 둘까지만');

  // 답이 빠진 줄도, 묶음 전체가 실패했을 때의 줄도 다시 보낼 수 있게 되돌린다
  plan.settle(4, '번역');
  plan.finish(b.id, true);
  assert.deepEqual([plan.status[3], plan.status[4]], [C.ST.DONE, C.ST.NEW]);
  plan.finish(c.id, false);
  assert.equal(plan.status[30], C.ST.NEW);
  assert.equal(plan.aheadMs(0), 3 * 3000 + 2800 - 0, '끊기지 않고 번역된 구간');
});

test('요청 계획: 답을 받지 못한 줄은 한 번 더 보내고, 그래도 없으면 실패로 둔다', () => {
  const list = Array.from({ length: 6 }, (_, i) => ({ start: i * 3000, end: i * 3000 + 2800, text: `line ${i}`, eos: true }));
  const plan = C.createPlanner(list, 'ko');
  const a = plan.take(0, 60_000); // 줄 0~2
  plan.settle(1, '번역 0');
  assert.equal(plan.miss(2), true, '호스트가 번역을 받지 못했다고 알린 줄');
  assert.equal(plan.settle(3, ''), true);
  plan.finish(a.id, true);
  assert.deepEqual(plan.status.slice(0, 3), [C.ST.DONE, C.ST.NEW, C.ST.FAILED], '빈 번역은 모델이 옮길 말이 없다고 본 줄이라 다시 보내지 않는다');

  const b = plan.take(0, 60_000);
  assert.deepEqual([b.from, b.to], [1, 1], '되돌린 줄을 다시 보낸다');
  assert.equal(plan.miss(2), true);
  plan.finish(b.id, true);
  assert.equal(plan.status[1], C.ST.FAILED, '두 번째에도 답이 없으면 더 보내지 않는다');
  assert.equal(plan.take(0, 60_000).from, 3);
});

test('요청 계획: 대상 언어 자막을 그대로 쓰는 영상은 보낼 것이 없다', () => {
  const plan = C.createPlanner(C.pairTracks(C.parseJson3(fixture('hasko.ko.json')), null), 'ko');
  assert.equal(plan.take(0, 60_000), null);
  assert.equal(plan.doneCount(), 3);
});

test('자동 생성 자막: 말하는 도중에 낀 [music] 표기는 문장을 끊지 않게 버린다', () => {
  const data = {
    events: [
      { tStartMs: 0, dDurationMs: 9000, segs: [{ utf8: 'So,' }, { utf8: ' [music]', tOffsetMs: 300 }, { utf8: ' you', tOffsetMs: 400 }, { utf8: ' can', tOffsetMs: 700 }, { utf8: ' learn', tOffsetMs: 1000 }, { utf8: ' things.', tOffsetMs: 1400 }] },
      { tStartMs: 6000, dDurationMs: 3000, segs: [{ utf8: '[applause]' }] },
      { tStartMs: 9500, dDurationMs: 3000, segs: [{ utf8: 'Thank', tOffsetMs: 0 }, { utf8: ' you.', tOffsetMs: 300 }] },
    ],
  };
  assert.deepEqual(texts(units(data)), ['So, you can learn things.', '[applause]', 'Thank you.'], '말이 멈춘 사이의 소리 표기는 남긴다');
});

test('사람이 만든 자막: 같은 시각에 시작하는 두 큐는 하나로 합쳐서 둘 다 보이게 한다', () => {
  const list = units(manual([[1, 3, '- Where are you going?'], [1, 3, '- Home.'], [4, 6, 'Fine.']]));
  assert.deepEqual(texts(list), ['- Where are you going? - Home.', 'Fine.']);
  for (let i = 1; i < list.length; i++) assert.ok(list[i].start >= list[i - 1].end, '단위끼리 겹치지 않는다');
});

test('요청 계획: 연달아 건너뛰어 자리가 다 찼으면 끊고 다시 보낼 수 있다', () => {
  const list = Array.from({ length: 200 }, (_, i) => ({ start: i * 3000, end: i * 3000 + 2800, text: `line ${i}`, eos: true }));
  const plan = C.createPlanner(list, 'ko');
  const first = plan.take(0, 60_000); // 처음 켰을 때
  plan.jump(300_000);
  const second = plan.take(300_000, 60_000); // 한 번 건너뜀
  assert.ok(first && second);
  plan.jump(450_000);
  assert.equal(plan.take(450_000, 60_000), null, '또 건너뛰면 앞의 두 묶음 때문에 보낼 수 없다');
  assert.equal(plan.blocked(450_000), true);
  plan.requeue();
  plan.jump(450_000);
  const third = plan.take(450_000, 60_000);
  assert.deepEqual([third.from, third.hedge, plan.blocked(450_000)], [150, true, false]);
  assert.equal(plan.status[0], C.ST.NEW, '끊긴 묶음의 줄은 다시 보낼 수 있다');
});

test('요청 계획: 번체 자막을 간체로 옮길 때는 줄을 "이미 대상 언어"로 치지 않는다', () => {
  const list = [{ start: 0, end: 2000, text: '這是一個測試', eos: true }];
  assert.equal(C.createPlanner(list, 'zh-CN', 'zh-TW').status[0], C.ST.NEW);
  assert.equal(C.createPlanner(list, 'zh-CN', 'en').status[0], C.ST.SAME);
});
