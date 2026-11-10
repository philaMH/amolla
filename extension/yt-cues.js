// YouTube 자막 원본(json3)을 번역 단위로 바꾸는 순수 함수들. DOM을 쓰지 않아서 node:test로 바로 검사한다.
//
// 자막 원본은 두 가지다.
// - 사람이 만든 자막: 큐(줄)마다 시작 시각과 길이가 있다. 한 문장이 두세 큐에 걸치는 일이 흔하다.
// - 자동 생성 자막: 단어마다 시각이 있고, 화면에서 두 줄씩 굴러가도록 줄 단위 이벤트로 묶여 있다.
// 어느 쪽이든 큐 그대로 번역하면 문장이 중간에 끊긴 채 번역된다. 그래서 문장부호와 말 사이의 쉼으로
// 문장을 다시 세우고, 한 화면에 읽기에 긴 문장만 절 경계에서 나눈다.
(() => {
  'use strict';

  const LIMITS = Object.freeze({
    maxMs: 7000, // 자막 하나가 화면에 머무는 최대 시간. 넷플릭스 자막 기준과 같다.
    maxChars: 110, // 원문 길이. 한글·한자·가나는 한 글자를 2.5로 센다.
    minMs: 1000, // 스치듯 지나가지 않게 하는 최소 시간
    pauseMs: 2000, // 말이 이만큼 끊기면 문장부호가 없어도 문장을 끊는다
    runMs: 14_000, // 문장부호 없이 이만큼 이어지면 가장 긴 쉼에서 끊는다
    runChars: 240,
    lingerMs: 400, // 말이 끝난 뒤 읽을 시간을 조금 더 준다
    joinMs: 350, // 다음 자막까지 이보다 짧게 비면 깜빡이지 않게 이어 붙인다
  });

  const SENT_END = /[.!?…。！？][)"'”’」』\]]*$/;
  const ABBREV = /(?:^|[\s(])(?:mr|mrs|ms|dr|prof|sr|jr|st|vs|e\.g|i\.e|inc|ltd|u\.s|a\.m|p\.m)\.$/i;
  const CLAUSE_END = /[,;:—–、，；：][)"'”’]*$/;
  const SOUND = /^(?:[[(（][^\])）]{1,40}[\])）]|[♪♫\s]+)$/;
  const CONJ = /^(?:and|but|so|because|or|which|that|when|while|if|then|where|although|though)$/i;
  const WIDE = /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
  const WIDE_G = new RegExp(WIDE.source, 'gu');

  const clean = (s) => String(s).replace(/\s+/g, ' ').trim();
  const count = (text, re) => (text.match(re) || []).length;
  /** 화면에서 차지하는 폭을 어림한 길이 */
  const weight = (text) => text.length + count(text, WIDE_G) * 1.5;
  const endsSentence = (text) => SENT_END.test(text) && !ABBREV.test(text);

  /**
   * json3를 시각이 붙은 토큰 열로 바꾼다. 사람이 만든 자막은 큐가, 자동 생성 자막은 단어가 토큰이다.
   * @returns {{ asr: boolean, tokens: { start: number, end: number, text: string, speaker?: boolean }[] }}
   */
  function parseJson3(data) {
    const events = Array.isArray(data?.events) ? data.events : [];
    const asr = events.some((e) => e?.aAppend || e?.segs?.some((s) => s?.tOffsetMs != null));
    const tokens = [];
    for (const e of events) {
      if (!Array.isArray(e?.segs)) continue;
      const base = Number(e.tStartMs) || 0;
      const dur = Number(e.dDurationMs) || 0;
      if (!asr) {
        const text = clean(e.segs.map((s) => s?.utf8 || '').join(''));
        if (text) tokens.push({ start: base, end: base + (dur > 0 ? dur : 2000), text });
        continue;
      }
      if (e.aAppend) continue; // 줄바꿈만 든 이벤트
      for (const s of e.segs) {
        const raw = String(s?.utf8 || '');
        if (!raw.trim()) continue;
        tokens.push({ start: base + (Number(s.tOffsetMs) || 0), end: 0, text: raw, speaker: Boolean(s.isSpeakerChange) });
      }
    }
    tokens.sort((a, b) => a.start - b.start);
    if (!asr) {
      // 두 사람의 말을 화면 위아래에 따로 띄우려고 같은 시각에 시작하는 큐를 둘 쓰는 자막이 있다. 하나로 합친다.
      for (let i = tokens.length - 1; i > 0; i--) {
        const prev = tokens[i - 1];
        if (tokens[i].start - prev.start >= 200) continue;
        prev.text = `${prev.text} ${tokens[i].text}`;
        prev.end = Math.max(prev.end, tokens[i].end);
        tokens.splice(i, 1);
      }
    }
    if (asr) {
      // 단어에는 끝나는 시각이 없다. 글자 수로 어림하되 다음 단어를 넘지 않게 한다.
      for (let i = 0; i < tokens.length; i++) {
        const t = tokens[i];
        const guess = t.start + Math.min(1200, Math.max(200, t.text.trim().length * 80));
        const next = tokens[i + 1];
        t.end = next ? Math.max(t.start + 1, Math.min(guess, next.start)) : guess;
      }
    }
    return { asr, tokens };
  }

  function joinTokens(tokens) {
    let out = '';
    for (const t of tokens) {
      let s = t.text;
      // 문장부호가 따로 떨어진 토큰으로 오는 자막이 있다(자동 더빙 트랙). 앞말에 붙인다.
      if (out && /^\s*[,.!?;:…]/.test(s)) {
        out = out.trimEnd();
        s = s.trimStart();
        out += s;
        continue;
      }
      // 영어처럼 띄어 쓰는 글은 토큰 사이를 띄우고, 일본어·중국어처럼 붙여 쓰는 글은 붙인다.
      if (out && !/\s$/.test(out) && !/^\s/.test(s) && !(WIDE.test(out[out.length - 1]) && WIDE.test(s[0]) && !/\p{Script=Hangul}/u.test(s[0]))) out += ' ';
      out += s;
    }
    return clean(out);
  }

  const span = (run) => run[run.length - 1].end - run[0].start;
  const fits = (run) => span(run) <= LIMITS.maxMs && weight(joinTokens(run)) <= LIMITS.maxChars;
  const isSound = (run) => run.length === 1 && SOUND.test(run[0].text.trim());

  /** 토큰 열을 문장으로 묶는다. */
  function toSentences(tokens, asr) {
    const out = [];
    let run = [];
    const close = () => {
      if (run.length) out.push(run);
      run = [];
    };
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      const text = tok.text.trim();
      if (SOUND.test(text)) {
        // [음악] 같은 소리 표기는 문장에 섞지 않는다. 자동 생성 자막은 말하는 도중에도 이런 표기를 끼워 넣는데,
        // 그대로 두면 문장이 거기서 끊기므로 말 사이에 낀 것과 화면에 띄울 틈이 없는 것은 버린다.
        const next = tokens[i + 1];
        if (asr && (run.length || (next && next.start - tok.start < LIMITS.minMs))) continue;
        close();
        out.push([tok]);
        continue;
      }
      if (run.length && (tok.speaker || tok.start - run[run.length - 1].end >= LIMITS.pauseMs)) close();
      run.push(tok);
      if (endsSentence(text)) {
        close();
        continue;
      }
      if (run.length > 2 && (span(run) > LIMITS.runMs || weight(joinTokens(run)) > LIMITS.runChars)) {
        // 문장부호가 없는 자막. 뒤쪽 절반에서 쉼이 가장 긴 자리를 문장 끝으로 본다.
        let cut = run.length - 2;
        let best = -1;
        for (let i = Math.floor(run.length * 0.4); i < run.length - 1; i++) {
          const gap = run[i + 1].start - run[i].end + (CLAUSE_END.test(run[i].text.trim()) ? 400 : 0);
          if (gap > best) {
            best = gap;
            cut = i;
          }
        }
        out.push(run.slice(0, cut + 1));
        run = run.slice(cut + 1);
      }
    }
    close();
    return out;
  }

  /** "Okay."처럼 아주 짧은 문장은 바로 이어지는 문장에 붙인다. 따로 두면 화면에서 스치고 지나간다. */
  function mergeShort(sentences) {
    const list = sentences.slice();
    const out = [];
    const short = (run) => span(run) < 1200 || joinTokens(run).length < 12;
    const near = (a, b) => b[0].start - a[a.length - 1].end < 600 && !b[0].speaker && !isSound(a) && !isSound(b) && fits([...a, ...b]);
    for (let i = 0; i < list.length; i++) {
      const cur = list[i];
      if (short(cur) && !isSound(cur)) {
        const next = list[i + 1];
        const prev = out[out.length - 1];
        if (next && near(cur, next)) {
          list[i + 1] = [...cur, ...next];
          continue;
        }
        if (prev && near(prev, cur)) {
          out[out.length - 1] = [...prev, ...cur];
          continue;
        }
      }
      out.push(cur);
    }
    return out;
  }

  /** 한 화면에 담기에 긴 문장을 절 경계에서 나눈다. 쉼표 뒤, 말이 잠깐 끊긴 자리, 접속사 앞을 고른다. */
  function splitLong(run, asr) {
    if (run.length < 2 || fits(run)) return [run];
    const t0 = run[0].start;
    const t1 = run[run.length - 1].end;
    const mid = (t0 + t1) / 2;
    let best = -1;
    let bestScore = -Infinity;
    for (let i = 0; i < run.length - 1; i++) {
      if (asr && (i < 1 || i > run.length - 3)) continue; // 한두 단어만 떨어져 나가지 않게
      const a = run[i];
      const b = run[i + 1];
      let score = (-Math.abs((a.end + b.start) / 2 - mid) / (t1 - t0)) * 3;
      if (CLAUSE_END.test(a.text.trim())) score += 1;
      else if (!asr) score += 0.25; // 자막을 만든 사람이 고른 줄바꿈 자리
      score += Math.min((b.start - a.end) / 500, 1) * 0.6;
      if (asr && CONJ.test(b.text.trim())) score += 0.35;
      if (a.end - t0 < 900 || t1 - b.start < 900) score -= 1;
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    }
    if (best < 0) return [run];
    return [...splitLong(run.slice(0, best + 1), asr), ...splitLong(run.slice(best + 1), asr)];
  }

  /** 화면에 머무는 시간을 다듬는다. 너무 짧지 않게, 다음 자막과 겹치지 않게, 짧은 틈은 메운다. */
  function retime(units) {
    for (let i = 0; i < units.length; i++) {
      const u = units[i];
      const next = units[i + 1];
      let end = Math.max(u.end + LIMITS.lingerMs, u.start + LIMITS.minMs);
      if (next) {
        if (next.start - end < LIMITS.joinMs) end = next.start;
        end = Math.min(end, next.start);
      }
      u.end = Math.max(end, u.start + 200);
    }
    return units;
  }

  /**
   * 번역 단위를 만든다.
   * @returns {{ start: number, end: number, text: string, eos: boolean }[]} eos는 문장의 마지막 조각이라는 뜻
   */
  function buildUnits({ tokens, asr }) {
    const units = [];
    for (const sentence of mergeShort(toSentences(tokens, asr))) {
      const parts = splitLong(sentence, asr);
      parts.forEach((part, i) => {
        const text = joinTokens(part);
        if (text) units.push({ start: part[0].start, end: part[part.length - 1].end, text, eos: i === parts.length - 1 });
      });
    }
    return retime(units);
  }

  /**
   * 대상 언어 자막이 이미 있는 영상. 그 트랙의 큐를 그대로 쓰고, 같은 시간대의 원문을 옆에 붙인다.
   * @returns {{ start: number, end: number, text: string, tgt: string, eos: boolean }[]}
   */
  function pairTracks(target, source) {
    const src = source?.tokens || [];
    let j = 0;
    const units = [];
    for (const cue of target.tokens) {
      while (j < src.length && (src[j].start + src[j].end) / 2 < cue.start) j++;
      const own = [];
      let k = j;
      while (k < src.length && (src[k].start + src[k].end) / 2 < cue.end) own.push(src[k++]);
      j = k;
      units.push({ start: cue.start, end: cue.end, text: joinTokens(own), tgt: cue.text, eos: true });
    }
    return retime(units);
  }

  const baseLang = (code) => String(code || '').toLowerCase().split('-')[0];
  function sameLang(code, target) {
    const c = String(code || '').toLowerCase();
    const t = String(target || '').toLowerCase();
    if (baseLang(c) !== baseLang(t)) return false;
    if (baseLang(t) !== 'zh') return true;
    const traditional = (x) => /-(tw|hk|mo|hant)/.test(x);
    return traditional(c) === traditional(t);
  }

  /**
   * 어느 자막 트랙으로 무엇을 할지 고른다. tracks: [{ lang, kind: '' | 'asr', url, primary? }]
   * primary는 YouTube가 그 영상의 기본 자막으로 표시한 트랙이다.
   * - none: 자막이 없다
   * - same: 영상이 이미 대상 언어다
   * - native: 대상 언어 자막이 이미 있다. 번역하지 않고 그 트랙(track)을 보여 주고, source를 원문으로 곁들인다
   * - translate: track을 번역한다
   */
  function pickTrack(tracks, target) {
    const list = (tracks || []).filter((t) => t && t.url);
    if (!list.length) return { kind: 'none' };
    const manual = list.filter((t) => t.kind !== 'asr');
    const foreign = manual.filter((t) => !sameLang(t.lang, target));
    const asr = spokenTrack(list); // 이 트랙의 언어가 곧 영상에서 말하는 언어다
    if (asr && sameLang(asr.lang, target)) return { kind: 'same' };
    const spoken = asr && foreign.find((t) => baseLang(t.lang) === baseLang(asr.lang));
    const primary = foreign.find((t) => t.primary);
    const auto = list.filter((t) => t.kind === 'asr' && !sameLang(t.lang, target));
    // 마지막 두 가지는 자동 더빙 트랙이 여럿인데 원어를 끝내 가리지 못했을 때다.
    const best = spoken || asr || primary || foreign.find((t) => baseLang(t.lang) === 'en') || foreign[0] || auto.find((t) => baseLang(t.lang) === 'en') || auto[0] || null;
    const own = manual.find((t) => sameLang(t.lang, target));
    if (own) return best ? { kind: 'native', track: own, source: best } : { kind: 'same' };
    return best ? { kind: 'translate', track: best } : { kind: 'none' };
  }

  /**
   * 영상에서 실제로 말하는 언어의 자동 생성 트랙. 자동 더빙된 영상에는 더빙 언어마다 자동 생성 트랙이 따로 있어서
   * (실측: 21개), 목록의 첫 트랙을 집으면 네덜란드어 더빙의 자막을 원문으로 삼게 된다. YouTube가 그 영상의 기본
   * 자막으로 표시한 트랙(primary)의 언어를 따르고, 그 표시가 없으면 더빙용 트랙(variant=timing-optimized)을 뺀다.
   */
  function spokenTrack(list) {
    const auto = list.filter((t) => t.kind === 'asr');
    if (auto.length <= 1) return auto[0] || null;
    const primary = list.find((t) => t.primary);
    if (primary) {
      const match = primary.kind === 'asr' ? primary : auto.find((t) => baseLang(t.lang) === baseLang(primary.lang));
      if (match) return match;
    }
    const original = auto.filter((t) => !/[?&]variant=timing-optimized(?:&|$)/.test(t.url));
    return original.length === 1 ? original[0] : null;
  }

  const TIMEDTEXT_PATH = '/api/timedtext';
  const TRACK_PARAMS = new Set(['lang', 'kind', 'name', 'variant', 'tlang', 'fmt']);

  /**
   * 플레이어가 보낸 자막 요청의 주소면 그 영상의 id를 돌려준다. 토큰(pot)이 없는 주소는 빈 응답만 받으므로 쓸 수 없다.
   * @returns {string | null}
   */
  function capturedVideoId(href, origin) {
    let url;
    try {
      url = new URL(href);
    } catch {
      return null;
    }
    if (url.origin !== origin || url.pathname !== TIMEDTEXT_PATH || !url.searchParams.get('pot')) return null;
    return url.searchParams.get('v') || null;
  }

  /**
   * 트랙 주소에 플레이어가 보낸 요청의 토큰과 클라이언트 정보를 옮겨 붙인다. YouTube는 토큰(pot)이 없는 자막 요청에 빈 응답을 준다.
   * @returns {string | null} 같은 출처의 /api/timedtext 주소가 아니면 null
   */
  function mergeUrl(trackUrl, capturedUrl, origin) {
    let url;
    let from;
    try {
      url = new URL(trackUrl, origin);
      from = new URL(capturedUrl, origin);
    } catch {
      return null;
    }
    for (const u of [url, from]) if (u.origin !== origin || u.pathname !== TIMEDTEXT_PATH) return null;
    if (url.searchParams.get('v') !== from.searchParams.get('v')) return null;
    // 토큰과 클라이언트 정보만 옮긴다. 트랙을 고르는 값까지 옮기면, 플레이어가 자동 생성 자막을 받고 있을 때
    // 사람 자막을 달라는 요청에 kind=asr가 붙어 엉뚱한 트랙이 온다.
    for (const [k, v] of from.searchParams) if (!url.searchParams.has(k) && !TRACK_PARAMS.has(k)) url.searchParams.set(k, v);
    url.searchParams.set('fmt', 'json3');
    url.searchParams.delete('tlang');
    return url.href;
  }

  /** t(밀리초)에 화면에 있어야 할 단위의 번호. 없으면 -1 */
  function unitAt(units, t) {
    let lo = 0;
    let hi = units.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (units[mid].end <= t) lo = mid + 1;
      else if (units[mid].start > t) hi = mid - 1;
      else return mid;
    }
    return -1;
  }

  /** 끝나는 시각이 t보다 뒤인 첫 단위의 번호 */
  function firstAfter(units, t) {
    let lo = 0;
    let hi = units.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (units[mid].end <= t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /**
   * 다음에 번역을 요청할 묶음. 재생 위치에서 가장 가까운 아직 보내지 않은 단위부터 잡고, horizonMs보다 먼 곳은 건드리지 않는다.
   * status[i]가 0이면 아직 보내지 않은 단위다.
   * @returns {{ from: number, to: number, lead: number } | null} lead는 재생 위치에서 묶음 시작까지 남은 시간
   */
  function nextBatch(units, status, t, { horizonMs, maxUnits, maxChars }) {
    let i = firstAfter(units, t);
    while (i < units.length && status[i] !== 0 && units[i].start <= t + horizonMs) i++;
    if (i >= units.length || status[i] !== 0 || units[i].start > t + horizonMs) return null;
    const from = i;
    let chars = 0;
    while (i < units.length && status[i] === 0 && (i === from || (i - from < maxUnits && chars + units[i].text.length <= maxChars))) chars += units[i++].text.length;
    // 문장 중간에서 묶음이 끝나면 뒷부분이 앞부분의 번역을 모른 채 번역된다. 문장 끝까지 조금 더 넣는다.
    for (let extra = 0; extra < 2 && i < units.length && status[i] === 0 && !units[i - 1].eos; extra++) i++;
    return { from, to: i - 1, lead: units[from].start - t };
  }

  // ---------- 번역 요청 계획 ----------

  const ST = Object.freeze({ NEW: 0, SENT: 1, DONE: 2, SAME: 3, FAILED: 4 }); // SAME: 번역할 필요가 없는 줄
  // 켜거나 탐색한 직후에는 작은 묶음으로 첫 자막을 빨리 받고, 그 뒤로 묶음을 키운다.
  const SIZES = [
    { maxUnits: 3, maxChars: 260 },
    { maxUnits: 8, maxChars: 700 },
    { maxUnits: 14, maxChars: 1300 },
  ];
  const URGENT_MS = 4000;
  // 스크러버를 끄는 동안에는 재생 위치가 연달아 바뀐다. 이만큼 더 바뀌지 않아야 그 자리의 번역을 요청한다.
  const SEEK_SETTLE_MS = 250;
  // 멈춰 있는 동안에는 재생 위치에서 이만큼 앞에 시작하는 줄까지만 번역해 둔다(대개 첫 묶음 하나).
  // 재생하지 않을 수도 있는 영상(다른 사이트에 박힌 영상, 백그라운드 탭)에 구독 한도를 쓰지 않으려는 것이다.
  const PAUSED_AHEAD_MS = 5000;
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const unesc = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&');

  /**
   * 어느 줄을 언제 번역 요청할지 정하고, 줄마다 번역 상태를 들고 있다. 영상 버퍼처럼 재생 위치 앞쪽을 채운다.
   * 확장(yt-subs.js)과 실측 스크립트(bench/subtitles.mjs)가 같은 규칙으로 돌도록 여기에 둔다.
   * tgt가 이미 있는 단위(pairTracks의 결과)는 번역된 것으로 친다.
   */
  function createPlanner(units, target, sourceLang = '') {
    // 번체 자막을 간체로 옮길 때처럼 원문과 대상이 같은 언어의 다른 표기면, 줄이 이미 대상 언어인지 문자 체계로는 가릴 수 없다.
    const detect = baseLang(sourceLang) !== baseLang(target);
    const status = units.map((u) => (u.tgt != null ? ST.DONE : detect && isTargetLanguage(u.text, target) ? ST.SAME : ST.NEW));
    const tgt = units.map((u) => u.tgt ?? '');
    const inflight = new Map(); // 묶음 id → { from, to }
    const missed = new Set(); // 답을 받지 못해 한 번 되돌린 줄
    /** 보냈는데 답이 없던 줄. 한 번은 다시 보낼 수 있게 되돌리고, 또 답이 없으면 실패로 둔다. */
    const unanswered = (i) => {
      status[i] = missed.has(i) ? ST.FAILED : ST.NEW;
      missed.add(i);
    };
    let ramp = 0;
    let seq = 0;
    const ready = (i) => status[i] === ST.DONE || status[i] === ST.SAME;
    return {
      units,
      status,
      tgt,
      inflight,
      ready,
      /**
       * 지금 보낼 묶음을 하나 꺼낸다. 보낼 것이 없거나 아직 보낼 때가 아니면 null.
       * @param {number} t 재생 위치(밀리초)
       * @param {number} aheadMs 재생 위치보다 얼마나 앞까지 번역해 둘지
       */
      take(t, aheadMs) {
        if (inflight.size >= 2) return null;
        const batch = nextBatch(units, status, t, { horizonMs: aheadMs, ...SIZES[Math.min(ramp, SIZES.length - 1)] });
        if (!batch) return null;
        // 급하지 않은 묶음은 앞 묶음이 끝난 뒤에 보낸다. 그래야 앞 묶음의 번역을 기억으로 넘겨 용어와 말투가 이어진다.
        if (inflight.size && batch.lead > URGENT_MS) return null;
        const hedge = ramp === 0; // 켜거나 건너뛴 직후의 첫 묶음. 보는 사람이 기다리고 있으니 호스트가 두 번 보내 빠른 쪽을 쓴다.
        ramp += 1;
        const items = [];
        for (let i = batch.from; i <= batch.to; i++) {
          status[i] = ST.SENT;
          items.push({ sid: i + 1, text: esc(units[i].text) });
        }
        const memory = [];
        for (let i = batch.from - 1; i >= 0 && memory.length < 3 && status[i] === ST.DONE && units[batch.from].start - units[i].end < 30_000; i--) memory.unshift({ src: units[i].text, tgt: tgt[i] });
        let before = '';
        if (!memory.length) for (let i = batch.from - 1; i >= 0 && before.length < 300; i--) before = `${units[i].text} ${before}`;
        const id = ++seq;
        inflight.set(id, batch);
        return { id, ...batch, items, hedge, priority: batch.lead < 15_000 ? 0 : 1, memory: memory.length ? memory : undefined, before: before.trim().slice(-300) || undefined };
      },
      /**
       * 줄 하나의 번역이 왔다. 상태가 바뀌었으면 true.
       * text가 비었으면 모델이 옮길 말이 없다고 본 줄이다(호스트가 이미 한 번 다시 물었다). 실패로 적고 다시 보내지 않는다.
       */
      settle(sid, text) {
        const i = sid - 1;
        if (status[i] !== ST.SENT) return false;
        const line = text ? clean(unesc(text.replace(/<\/?[gxc]\d+\/?>/g, ''))) : '';
        if (!line) status[i] = ST.FAILED;
        else if (line === units[i].text) status[i] = ST.SAME;
        else {
          tgt[i] = line;
          status[i] = ST.DONE;
        }
        return true;
      },
      /** 호스트가 이 줄의 번역을 끝내 받지 못했다. 다음 묶음에 한 번 더 넣는다. 상태가 바뀌었으면 true */
      miss(sid) {
        const i = sid - 1;
        if (status[i] !== ST.SENT) return false;
        unanswered(i);
        return true;
      },
      /** 묶음이 끝났다. 묶음이 실패했으면 답을 못 받은 줄을 전부 다시 보낼 수 있게 되돌린다. 모르는 묶음이면 false */
      finish(id, ok) {
        const batch = inflight.get(id);
        if (!batch) return false;
        inflight.delete(id);
        for (let i = batch.from; i <= batch.to; i++) {
          if (status[i] !== ST.SENT) continue;
          if (ok) unanswered(i);
          else status[i] = ST.NEW;
        }
        return true;
      },
      /** 연결이 끊겼다. 보내 놓은 묶음을 전부 되돌린다. */
      requeue() {
        for (const id of [...inflight.keys()]) this.finish(id, false);
      },
      /** 재생 위치가 뛰었다. 번역해 두지 않은 곳이면 작은 묶음부터 다시 시작한다. */
      jump(t) {
        const i = firstAfter(units, t);
        if (i < units.length && status[i] === ST.NEW) ramp = 0;
      },
      /**
       * 지금 볼 줄은 보내지도 않았는데 돌고 있는 묶음 때문에 더 보낼 수 없는 상태인지. 연달아 건너뛰면 이렇게 된다.
       * 이럴 때 부른 쪽이 돌고 있는 요청을 끊고 requeue()하면 지금 자리부터 다시 보낼 수 있다.
       */
      blocked(t) {
        const i = firstAfter(units, t);
        return inflight.size >= 2 && i < units.length && status[i] === ST.NEW;
      },
      /** 재생 위치에서 끊기지 않고 번역돼 있는 구간의 길이(밀리초) */
      aheadMs(t) {
        const from = firstAfter(units, t);
        let j = from;
        while (j < units.length && ready(j)) j++;
        return j > from ? Math.round(units[j - 1].end - t) : 0;
      },
      doneCount() {
        let n = 0;
        for (let i = 0; i < status.length; i++) if (ready(i)) n += 1;
        return n;
      },
    };
  }

  /**
   * 번역 요청에 붙이는 문맥. 확장과 실측·평가 스크립트가 같은 것을 보내도록 여기서 만든다.
   * @param {{ title?: string, author?: string }} video
   * @param {{ before?: string, memory?: object[] }} job createPlanner의 take()가 준 묶음
   */
  const contextFor = (video, job) => ({ title: String(video.title || '').slice(0, 200), site: `YouTube · ${video.author || ''}`.slice(0, 200), before: job.before, memory: job.memory });

  /** 넷플릭스 한국어 자막 기준의 글자 수. 한글은 1, 로마자·숫자·공백·문장부호는 0.5로 센다. */
  const subtitleChars = (text) => count(text, WIDE_G) + (text.length - count(text, WIDE_G)) * 0.5;
  /** 초당 읽어야 하는 글자 수 */
  const readingSpeed = (text, ms) => subtitleChars(text) / Math.max(ms / 1000, 0.001);

  /** 이미 대상 언어로 쓰인 글인지. 문자 체계로 구분되는 언어만 가린다. */
  function isTargetLanguage(text, target) {
    const letters = count(text, /\p{L}/gu);
    if (!letters) return true;
    if (target === 'ko') return count(text, /\p{Script=Hangul}/gu) / letters >= 0.5;
    if (target === 'ja') return count(text, /[\p{Script=Hiragana}\p{Script=Katakana}]/gu) / letters >= 0.15;
    if (String(target).startsWith('zh')) return count(text, /\p{Script=Han}/gu) / letters >= 0.5 && !/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text);
    return false;
  }

  globalThis.__mgsCues = { LIMITS, ST, TIMEDTEXT_PATH, SEEK_SETTLE_MS, PAUSED_AHEAD_MS, parseJson3, buildUnits, pairTracks, pickTrack, capturedVideoId, mergeUrl, unitAt, nextBatch, createPlanner, contextFor, subtitleChars, readingSpeed, isTargetLanguage, esc, unesc };
})();
