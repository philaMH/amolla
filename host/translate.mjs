// 세그먼트 묶음 하나를 번역한다. 스트리밍으로 완성되는 세그먼트부터 내보내고,
// 빠졌거나 검증에 걸린 세그먼트는 한 번 더 요청한다.

import { buildPolishMessage, buildPolishPrompt, buildSystemPrompt, buildUserMessage, SegmentParser, validate } from './prompt.mjs';

const zeroUsage = () => ({ in: 0, out: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0, calls: 0 });
const addUsage = (a, b) => {
  a.in += b.in;
  a.out += b.out;
  a.cacheRead += b.cacheRead;
  a.cacheWrite += b.cacheWrite;
  a.costUsd += b.costUsd;
  a.calls += 1;
};

/**
 * @param {object} o
 * @param {{ run: Function }} o.backend  { run(config, userText, { onDelta, signal }) }
 * @param {{ id: number, text: string }[]} o.segments
 * @param {(seg: { id: number, text?: string, issue?: string, error?: string, draft?: boolean, revised?: boolean }) => void} o.onSegment
 *   polish가 켜져 있으면 세그먼트마다 두 번 불린다: 먼저 draft: true(1차 번역), 나중에 revised: true(확정본).
 * @param {boolean} [o.polish] 번역 뒤에 편집자 역할로 한 번 더 다듬는다. 호출과 시간이 두 배쯤 든다.
 * @param {(p: { id: number, text: string }) => void} [o.onPartial]
 */
export async function translateBatch({ backend, model, effort, target, tone, instructions, polish = false, segments, context, onSegment, onPartial = () => {}, onFlaw = () => {}, signal }) {
  const system = buildSystemPrompt(target, { tone, instructions });
  const config = { model, effort, system };
  const usage = zeroUsage();
  const stats = { segments: segments.length, retried: 0, failed: 0, issues: {}, retryReasons: {} };
  const ms = { ttft: null, total: 0, warm: null };
  const t0 = performance.now();

  const source = new Map(segments.map((s) => [s.id, s.text]));
  const settled = new Set();
  /** 검증에 걸린 번역. 재시도도 실패하면 이걸로라도 내보낸다. */
  const flawed = new Map();
  /** 1차 번역 결과. 다듬기 호출의 초안이 된다. */
  const first = new Map();
  const emit = (seg) => {
    if (seg.text) first.set(seg.id, seg);
    onSegment(polish && seg.text ? { ...seg, draft: true } : seg);
  };

  const pass = async (batch, attempt, retry) => {
    const parser = new SegmentParser();
    const accept = ({ id, text }) => {
      if (!source.has(id) || settled.has(id)) return;
      const issue = validate(source.get(id), text, target);
      if (issue) onFlaw({ id, issue, attempt, src: source.get(id), text });
      if (issue && attempt === 0) {
        flawed.set(id, { text, issue });
        return;
      }
      if (issue) stats.issues[issue] = (stats.issues[issue] || 0) + 1;
      settled.add(id);
      emit(issue ? { id, text, issue } : { id, text });
    };
    const result = await backend.run(config, buildUserMessage(batch, retry ? { ...context, retry } : context), {
      signal,
      onDelta: (delta) => {
        const { done, partial } = parser.push(delta);
        done.forEach(accept);
        if (partial && attempt === 0 && source.has(partial.id) && !settled.has(partial.id)) onPartial(partial);
      },
    });
    // 스트림 이벤트를 놓쳤을 때를 대비해 최종 본문도 한 번 훑는다.
    new SegmentParser().push(result.text).done.forEach(accept);
    addUsage(usage, result.usage);
    if (attempt === 0) {
      ms.ttft = result.ms.ttft;
      ms.warm = result.warm;
    }
  };

  await pass(segments, 0);

  const again = segments.filter((s) => !settled.has(s.id));
  if (again.length) {
    stats.retried = again.length;
    for (const seg of again) {
      const why = flawed.get(seg.id)?.issue || 'missing';
      stats.retryReasons[why] = (stats.retryReasons[why] || 0) + 1;
    }
    try {
      await pass(again, 1, Object.keys(stats.retryReasons));
    } catch (err) {
      if (err.code === 'cancelled') throw err;
    }
    for (const s of again) {
      if (settled.has(s.id)) continue;
      const prior = flawed.get(s.id);
      settled.add(s.id);
      if (prior) {
        stats.issues[prior.issue] = (stats.issues[prior.issue] || 0) + 1;
        emit({ id: s.id, text: prior.text, issue: prior.issue });
      } else {
        stats.failed += 1;
        onSegment({ id: s.id, error: 'missing' });
      }
    }
  }

  if (polish && first.size) {
    const drafts = segments.filter((s) => first.has(s.id)).map((s) => ({ id: s.id, text: s.text, draft: first.get(s.id).text }));
    const done = new Set();
    stats.polished = 0;
    const take = ({ id, text }) => {
      if (done.has(id) || !first.has(id)) return;
      if (validate(source.get(id), text, target)) return; // 다듬다가 태그나 글자가 깨졌으면 1차 번역을 쓴다
      done.add(id);
      if (text !== first.get(id).text) stats.polished += 1;
      onSegment({ id, text, revised: true });
    };
    try {
      const parser = new SegmentParser();
      const result = await backend.run({ model, effort, system: buildPolishPrompt(target, { tone, instructions }) }, buildPolishMessage(drafts, context), {
        signal,
        onDelta: (delta) => parser.push(delta).done.forEach(take),
      });
      new SegmentParser().push(result.text).done.forEach(take);
      addUsage(usage, result.usage);
    } catch (err) {
      if (err.code === 'cancelled') throw err;
    }
    // 다듬은 결과가 오지 않은 세그먼트는 1차 번역으로 확정한다.
    for (const s of drafts) if (!done.has(s.id)) onSegment({ ...first.get(s.id), revised: true });
  }

  ms.total = Math.round(performance.now() - t0);
  return { usage, stats, ms };
}

const sleep = (n) => new Promise((r) => setTimeout(r, n));

/**
 * 테스트용 가짜 백엔드. 모델 없이 확장의 배관을 결정적으로 검사한다.
 * 원문 앞에 "[가]"를 붙여 돌려주고, 원문에 든 표식으로 고장을 흉내 낸다.
 *   __DROP__      첫 요청에서 그 세그먼트를 빼먹는다 (재요청에서는 돌려준다)
 *   __BREAKTAG__  첫 요청에서 닫는 태그를 빼먹는다
 *   __FAIL__      끝까지 돌려주지 않는다
 */
export function createFakeBackend({ delayMs = 4, chunk = 24 } = {}) {
  const seen = new Map();
  return {
    calls: 0,
    async run(_config, userText, { onDelta = () => {}, signal } = {}) {
      this.calls += 1;
      const t0 = performance.now();
      let ttft = null;
      let text = '';
      // 다듬기 호출: 초안 앞에 "[다듬음]"을 붙여 돌려준다. __NOPOLISH__가 든 초안은 돌려주지 않는다.
      for (const m of userText.matchAll(/<d id="(\d+)">([\s\S]*?)<\/d>/g)) {
        if (!m[2].includes('__NOPOLISH__')) text += `<t id="${m[1]}">[다듬음] ${m[2]}</t>\n`;
      }
      for (const m of text ? [] : userText.matchAll(/<s id="(\d+)">([\s\S]*?)<\/s>/g)) {
        const [, id, src] = m;
        const n = (seen.get(src) || 0) + 1;
        seen.set(src, n);
        if (src.includes('__FAIL__')) continue;
        if (src.includes('__DROP__') && n === 1) continue;
        const memo = (userText.match(/<m>/g) || []).length;
        let out = `[가] ${src}`;
        if (src.includes('__MEMO__')) out = `[가:m${memo}] ${src}`;
        // 사용자가 적은 번역 지침이 시스템 프롬프트까지 왔는지 테스트에서 본다.
        if (src.includes('__INSTR__')) out = `[가:i${(_config.system.match(/<instructions>\n([^\n]*)/) || [, '없음'])[1]}] ${src}`;
        if (src.includes('__BREAKTAG__') && n === 1) out = out.replace(/<\/[gc]\d+>/g, '');
        text += `<t id="${id}">${out}</t>\n`;
      }
      for (let i = 0; i < text.length; i += chunk) {
        if (signal?.aborted) throw Object.assign(new Error('cancelled'), { code: 'cancelled' });
        await sleep(delayMs);
        if (ttft === null) ttft = Math.round(performance.now() - t0);
        onDelta(text.slice(i, i + chunk));
      }
      return {
        text,
        usage: { in: 0, out: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 },
        ms: { ttft, total: Math.round(performance.now() - t0) },
        warm: true,
      };
    },
    warm() {},
    dispose() {},
  };
}
