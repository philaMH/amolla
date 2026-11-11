// 콘텐츠 스크립트. 페이지에서 번역 단위(문단)를 찾고, 보이는 것부터 번역을 요청하고,
// 원문 바로 뒤에 번역을 붙인다.
//
// 원칙
// - 페이지의 기존 노드는 건드리지 않는다. 우리가 넣는 것은 <font data-mgs> 래퍼뿐이라서
//   번역을 끄면 DOM이 원래대로 돌아오고, React 같은 프레임워크의 노드를 옮기는 일이 없다.
// - 스타일시트를 주입하지 않는다. 래퍼에 인라인 스타일만 쓰므로 페이지 CSP와 Shadow DOM에 걸리지 않는다.
// - 모델이 돌려준 문자열을 HTML로 해석하지 않는다. 텍스트 노드와, 원문에 있던 요소의 복제본만 만든다.
(() => {
  'use strict';
  if (globalThis.__mgsLoaded) return;
  globalThis.__mgsLoaded = true;

  const ATTR = 'data-mgs';
  const OURS = '[data-mgs],[data-mgs-yt]'; // data-mgs-yt는 YouTube 자막 번역(yt-subs.js)이 넣은 노드다. 번역하지도 지우지도 않는다.
  const IS_TOP = window.top === window;
  const LETTER = /\p{L}/u;
  const TAG_RE = /<(\/?)([gxc])(\d+)(\/?)>/g;
  const VERBATIM_MAX = 120; // 이보다 짧은 인라인 코드 등은 모델이 읽을 수 있게 내용을 같이 보낸다
  const MAX_TAGS = 24; // 이보다 인라인 요소가 많으면 서식을 포기하고 평문으로 번역한다
  const MAX_CHARS = 12_000;

  // 들여다보지 않는 요소
  const IGNORE = new Set(['script', 'style', 'noscript', 'template', 'head', 'title', 'meta', 'link', 'base', 'param', 'source', 'track', 'datalist', 'option', 'optgroup']);
  // 통째로 한 덩어리 취급하는 요소. 문단 안에 있으면 <xN/>으로 보내고, 블록이면 건너뛴다.
  const ATOMIC = new Set(['code', 'kbd', 'samp', 'var', 'pre', 'img', 'picture', 'svg', 'math', 'br', 'wbr', 'hr', 'button', 'input', 'select', 'textarea', 'canvas', 'video', 'audio', 'iframe', 'frame', 'object', 'embed', 'map', 'area', 'meter', 'progress']);
  const FORM_CONTROL = new Set(['button', 'input', 'select', 'textarea']);
  const MEDIA = new Set(['img', 'picture', 'svg', 'canvas', 'video', 'audio', 'iframe', 'object', 'embed']);
  // display:none이어도 문단을 끊지 않는 태그 (문단 안의 숨은 조각)
  const INLINE_TAGS = new Set(['a', 'abbr', 'b', 'bdi', 'bdo', 'big', 'cite', 'data', 'del', 'dfn', 'em', 'font', 'i', 'ins', 'label', 'mark', 'nobr', 'q', 'rp', 'rt', 'ruby', 's', 'small', 'span', 'strike', 'strong', 'sub', 'sup', 'time', 'tt', 'u']);
  // 메뉴, 툴바 같은 사이트 틀. skipChrome 설정이 켜져 있으면 번역하지 않는다.
  const CHROME_SELECTOR = 'nav,[role="navigation"],[role="menu"],[role="menubar"],[role="toolbar"],[role="tablist"],[role="search"],[role="banner"],[role="contentinfo"],body>header,body>footer';

  const state = {
    enabled: false,
    settings: null,
    port: null,
    io: null,
    observers: [], // MutationObserver (문서 + 열린 shadow root)
    shadowRoots: new Map(), // shadow root → 그 안을 지켜보는 MutationObserver
    units: new Map(), // id → unit
    byParent: new WeakMap(), // 요소 전체가 한 단위일 때: 요소 → unit
    byNode: new WeakMap(), // 블록 사이에 낀 텍스트 묶음: 첫 노드 → unit
    unitsOf: new WeakMap(), // 부모 → Set<unit>
    byAnchor: new Map(), // IntersectionObserver 대상 → Set<unit>
    wrapUnit: new WeakMap(), // 래퍼 → unit
    ready: new Set(),
    sids: new Map(), // 요청 항목 id → unit[]
    batches: new Map(), // 묶음 id → unit[]
    dirty: new Set(),
    seq: 0,
    sidSeq: 0,
    batchSeq: 0,
    flushTimer: 0,
    rescanTimer: 0,
    flushed: false, // 켠 뒤 첫 묶음을 보냈는지
    titleTried: false, // 제목을 먼저 번역해 보려고 했는지
    error: null,
    failures: 0,
    toast: null,
    lastPlain: '',
    memory: [], // 이 페이지에서 먼저 번역된 제목과 첫 문단. 뒤따르는 묶음에 보내 용어를 맞춘다.
    hold: null, // 제목 번역을 기다리는 동안 미뤄 둔 묶음 { unit, queue, timer }
  };

  // ---------- 작은 도구 ----------

  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const unesc = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&');
  const squash = (s) => s.replace(/\s+/g, ' ').trim();
  const plainOf = (s) => squash(unesc(s.replace(TAG_RE, (_m, _slash, kind) => (kind === 'x' ? ' ' : ''))));
  const isOurs = (n) => n.nodeType === 1 && (n.hasAttribute(ATTR) || n.hasAttribute('data-mgs-yt'));
  const inOurs = (n) => {
    const el = n.nodeType === 1 ? n : n.parentElement;
    return Boolean(el?.closest?.(OURS));
  };
  const setStyle = (el, props) => {
    for (const [k, v] of Object.entries(props)) el.style.setProperty(k, v, 'important');
  };
  const count = (text, re) => (text.match(re) || []).length;

  /** 이미 대상 언어로 쓰인 글인지. 문자 체계로 구분되는 언어만 판별하고, 나머지는 모델이 그대로 돌려주게 둔다. */
  function isTargetLanguage(text, target) {
    const letters = count(text, /\p{L}/gu);
    if (!letters) return true;
    if (target === 'ko') return count(text, /\p{Script=Hangul}/gu) / letters >= 0.5;
    if (target === 'ja') return count(text, /[\p{Script=Hiragana}\p{Script=Katakana}]/gu) / letters >= 0.15;
    if (target.startsWith('zh')) return count(text, /\p{Script=Han}/gu) / letters >= 0.5 && !/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text);
    return false;
  }

  // ---------- 요소 분류 ----------

  let displayCache = new WeakMap();
  let inlineCache = new WeakMap();
  let shadowCache = new WeakMap();
  function resetCaches() {
    displayCache = new WeakMap();
    inlineCache = new WeakMap();
    shadowCache = new WeakMap();
  }
  function display(el) {
    let d = displayCache.get(el);
    if (d === undefined) {
      d = getComputedStyle(el).display;
      displayCache.set(el, d);
    }
    return d;
  }
  // 닫힌 shadow root도 확장에서는 볼 수 있다. 이 API는 HTMLElement가 아니면(SVG 등) 예외를 던진다.
  // attachShadow를 받는 요소는 사용자 정의 요소(이름에 '-')와 아래 태그뿐이다(DOM 표준).
  const SHADOW_HOSTS = new Set(['article', 'aside', 'blockquote', 'body', 'div', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'main', 'nav', 'p', 'section', 'span']);
  function shadowOf(el) {
    const name = el.localName;
    if (!SHADOW_HOSTS.has(name) && !name.includes('-')) return null;
    let root = shadowCache.get(el);
    if (root !== undefined) return root;
    if (!(el instanceof HTMLElement)) root = null;
    else {
      try {
        root = (chrome.dom?.openOrClosedShadowRoot ? chrome.dom.openOrClosedShadowRoot(el) : el.shadowRoot) || null;
      } catch {
        root = el.shadowRoot || null;
      }
    }
    shadowCache.set(el, root);
    return root;
  }
  const isInlineDisplay = (d) => d.startsWith('inline') || d === 'contents' || d.startsWith('ruby');
  const isAtomic = (el) => ATOMIC.has(el.localName) || el.getAttribute('translate') === 'no' || el.classList.contains('notranslate');

  /** 부모 입장에서 이 자식이 무엇인가: ignore(없는 셈) | inline(문단의 일부) | block(따로 들어가 볼 것) | break(문단을 끊지만 들어가지 않음) */
  function kindOf(el) {
    const name = el.localName;
    if (IGNORE.has(name) || isOurs(el)) return 'ignore';
    if (shadowOf(el)) return 'block'; // 웹 컴포넌트는 기본이 inline이지만 안에 글이 있으니 들어가 본다
    const d = display(el);
    if (d === 'none') return INLINE_TAGS.has(name) || ATOMIC.has(name) ? 'inline' : 'block';
    if (isAtomic(el)) return isInlineDisplay(d) ? 'inline' : 'break';
    return isInlineDisplay(d) && isInlineSubtree(el) ? 'inline' : 'block';
  }
  function isInlineSubtree(el) {
    let v = inlineCache.get(el);
    if (v !== undefined) return v;
    v = true;
    for (let c = el.firstElementChild; c; c = c.nextElementSibling) {
      const k = kindOf(c);
      if (k === 'block' || k === 'break') {
        v = false;
        break;
      }
    }
    inlineCache.set(el, v);
    return v;
  }
  function rejects(el) {
    if (el.isContentEditable) return true;
    if (el.getAttribute('aria-hidden') === 'true') return true;
    if (isAtomic(el)) return true;
    if (state.settings?.skipChrome && el.matches(CHROME_SELECTOR)) return true;
    return false;
  }

  // ---------- 직렬화: 노드 묶음 → 자리표시 태그가 든 문자열 ----------

  function serialize(nodes) {
    const map = [];
    let out = '';
    let flat = '';
    const walk = (node) => {
      if (node.nodeType === 3) {
        out += esc(node.nodeValue);
        flat += node.nodeValue;
        return;
      }
      if (node.nodeType !== 1 || isOurs(node)) return;
      if (IGNORE.has(node.localName) || display(node) === 'none') return;
      if (isAtomic(node) || !LETTER.test(node.textContent)) {
        // 글자도 그림도 없는 빈 껍데기는 버린다.
        if (!isAtomic(node) && !node.textContent.trim() && !node.querySelector('img,svg,picture')) return;
        map.push({ el: node, atomic: true });
        const n = map.length;
        const name = node.localName;
        const text = squash(node.textContent);
        // 글이 있는 조각(인라인 코드, 각주 번호)은 내용을 보여 줘야 모델이 조사와 어순을 맞춘다.
        const verbatim = text && text.length <= VERBATIM_MAX && !MEDIA.has(name) && !FORM_CONTROL.has(name) && !node.querySelector('img,svg,picture,video,canvas,iframe,input,button,select,textarea');
        out += verbatim ? `<c${n}>${esc(text)}</c${n}>` : `<x${n}/>`;
        flat += verbatim ? node.textContent : ' ';
        return;
      }
      map.push({ el: node, atomic: false });
      const n = map.length;
      out += `<g${n}>`;
      for (let c = node.firstChild; c; c = c.nextSibling) walk(c);
      out += `</g${n}>`;
    };
    for (const n of nodes) walk(n);

    const src = squash(out);
    const plain = plainOf(src);
    if (plain.length < 2 || !LETTER.test(plain)) return null;
    if (/^(https?:\/\/|www\.)\S+$/i.test(plain)) return null;
    if (isTargetLanguage(plain, state.settings.target)) return null;
    if (src.length > MAX_CHARS) return null;
    if (map.length > MAX_TAGS) {
      const text = squash(flat);
      return { src: esc(text), map: [], plain: text };
    }
    return { src, map, plain };
  }

  // ---------- 번역 단위 수집 ----------

  function addTo(mapOfSets, key, value) {
    let set = mapOfSets.get(key);
    if (!set) mapOfSets.set(key, (set = new Set()));
    set.add(value);
  }

  function makeUnit(parent, nodes, whole) {
    const key = whole ? parent : nodes.find((n) => n.nodeType === 1 || n.nodeValue.trim());
    if (!key) return null;
    const registry = whole ? state.byParent : state.byNode;
    const ser = serialize(nodes);
    let unit = registry.get(key);
    if (!ser) return null; // 기존 단위가 있었다면 호출한 쪽에서 정리한다
    if (unit && unit.status !== 'dropped' && unit.src === ser.src) {
      unit.nodes = nodes;
      unit.map = ser.map;
      restoreWrap(unit);
      return unit;
    }
    if (unit) drop(unit);

    const host = parent.nodeType === 1 ? parent : parent.host;
    const anchor = whole ? host : nodes.find((n) => n.nodeType === 1 && display(n) !== 'none') || host;
    unit = {
      id: ++state.seq,
      parent,
      key,
      whole,
      nodes,
      src: ser.src,
      map: ser.map,
      plain: ser.plain,
      before: state.lastPlain,
      anchor,
      status: 'new', // new → sent → done | same | error. 버린 단위는 dropped
      sid: 0, // 보낸 요청 항목의 id
      wrap: null,
      inner: null,
      mode: null, // 지금 래퍼에 적용된 표시 방식. 번역을 기다리는 동안에는 inline이다
      realMode: null, // 번역이 들어갈 때의 표시 방식. 처음 필요할 때 한 번 계산한다
      pulse: null, // 기다리는 동안 깜빡이는 애니메이션
      draftText: null, // 다듬기 전의 1차 번역
      top: 0, // 보낼 순서를 정할 때 잰 화면 위치
      visible: false,
      reinserts: 0,
    };
    state.lastPlain = ser.plain.slice(-300);
    registry.set(key, unit);
    state.units.set(unit.id, unit);
    addTo(state.unitsOf, parent, unit);
    addTo(state.byAnchor, anchor, unit);
    state.io.observe(anchor);
    return unit;
  }

  function drop(unit) {
    if (unit.status === 'dropped') return;
    unit.status = 'dropped';
    removeWrap(unit);
    state.units.delete(unit.id);
    state.ready.delete(unit);
    (unit.whole ? state.byParent : state.byNode).delete(unit.key);
    state.unitsOf.get(unit.parent)?.delete(unit);
    const set = state.byAnchor.get(unit.anchor);
    if (set) {
      set.delete(unit);
      if (!set.size) {
        state.byAnchor.delete(unit.anchor);
        state.io?.unobserve(unit.anchor);
      }
    }
  }

  /** root 아래를 훑어 번역 단위를 만들거나 갱신한다. 여러 번 불러도 결과가 같다. */
  function scan(root) {
    if (root.nodeType === 1) {
      if (rejects(root)) return;
      const shadow = shadowOf(root);
      if (shadow) adoptShadow(shadow);
    }
    const stale = new Set(state.unitsOf.get(root) || []);
    let run = [];
    let sawBlock = false;
    const flush = (whole) => {
      if (!run.length) return;
      const unit = makeUnit(root, run, whole);
      if (unit) stale.delete(unit);
      run = [];
    };
    for (let child = root.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 3) {
        run.push(child);
        continue;
      }
      if (child.nodeType !== 1) continue;
      const kind = kindOf(child);
      if (kind === 'ignore') continue;
      if (kind === 'inline') {
        run.push(child);
        continue;
      }
      sawBlock = true;
      flush(false);
      if (kind === 'block') {
        try {
          scan(child);
        } catch (err) {
          // 한 구역에서 문제가 나도 나머지 페이지는 계속 번역한다.
          console.debug('[amolla] 이 구역은 건너뜀:', err);
        }
      }
    }
    flush(!sawBlock && root.nodeType === 1);
    for (const unit of stale) drop(unit);
  }

  function adoptShadow(root) {
    if (state.shadowRoots.has(root)) return;
    state.shadowRoots.set(root, observeMutations(root));
    scan(root);
  }

  // ---------- 번역 삽입 ----------

  const THEMES = {
    plain: {},
    underline: { 'text-decoration': 'underline dashed', 'text-decoration-thickness': '1px', 'text-underline-offset': '0.22em', 'text-decoration-color': 'color-mix(in srgb, currentColor 45%, transparent)' },
    muted: { opacity: '0.68' },
    highlight: { 'background-color': 'color-mix(in srgb, #f5c542 24%, transparent)', 'border-radius': '0.2em', 'box-decoration-break': 'clone', '-webkit-box-decoration-break': 'clone' },
  };

  function modeFor(unit) {
    if (!unit.whole) return 'block';
    const el = unit.parent;
    const cs = getComputedStyle(el);
    if (cs.display.startsWith('inline')) return 'inline';
    if (cs.whiteSpace.includes('nowrap')) return 'inline';
    if (unit.plain.length > 36) return 'block';
    if (['th', 'dt', 'label', 'summary', 'a', 'caption', 'legend'].includes(el.localName)) return 'inline';
    const p = el.parentElement && getComputedStyle(el.parentElement);
    if (p && p.display.includes('flex') && !p.flexDirection.startsWith('column')) return 'inline';
    return 'block';
  }

  function applyStyle(unit) {
    const { wrap, inner, mode } = unit;
    wrap.removeAttribute('style');
    inner.removeAttribute('style');
    if (mode === 'block') setStyle(wrap, { display: 'block', margin: '0.3em 0 0 0', padding: '0', float: 'none' });
    else setStyle(wrap, { display: 'inline', margin: '0 0 0 0.45em', padding: '0', float: 'none' });
    setStyle(inner, THEMES[state.settings.theme] || THEMES.plain);
  }

  function insertWrap(unit) {
    const { wrap } = unit;
    if (unit.whole) {
      if (!unit.parent.isConnected) return false;
      unit.parent.appendChild(wrap);
      return true;
    }
    let last = null;
    for (let i = unit.nodes.length - 1; i >= 0 && !last; i--) if (unit.nodes[i].parentNode === unit.parent) last = unit.nodes[i];
    if (!last) return false;
    last.after(wrap);
    return true;
  }

  function ensureWrap(unit, mode) {
    if (!unit.wrap) {
      const wrap = document.createElement('font');
      wrap.setAttribute(ATTR, 't');
      wrap.setAttribute('translate', 'no');
      wrap.className = 'notranslate';
      wrap.lang = state.settings.target;
      const inner = document.createElement('font');
      inner.setAttribute(ATTR, 'i');
      wrap.appendChild(inner);
      unit.wrap = wrap;
      unit.inner = inner;
      state.wrapUnit.set(wrap, unit);
    }
    if (unit.mode !== mode) {
      unit.mode = mode;
      applyStyle(unit);
    }
    if (!unit.wrap.isConnected && !insertWrap(unit)) return false;
    return true;
  }

  function removeWrap(unit) {
    const wrap = unit.wrap;
    stopPulse(unit);
    unit.wrap = null; // 먼저 비워야 MutationObserver가 "남이 지웠다"고 오해하지 않는다
    unit.inner = null;
    unit.mode = null;
    wrap?.remove();
  }

  /** 페이지 쪽 렌더링이 우리 래퍼를 지웠으면 다시 넣는다. 계속 지우는 페이지와는 싸우지 않는다. */
  function restoreWrap(unit) {
    if (unit.status !== 'done' || !unit.wrap || unit.wrap.isConnected) return;
    if (unit.reinserts >= 4) return;
    unit.reinserts += 1;
    insertWrap(unit);
  }

  function showPending(unit) {
    if (unit.wrap) return;
    if (!ensureWrap(unit, 'inline')) return;
    unit.wrap.setAttribute('data-mgs-state', 'pending');
    unit.inner.textContent = '···';
    setStyle(unit.inner, { opacity: '0.55' });
    unit.pulse = unit.inner.animate([{ opacity: 0.2 }, { opacity: 0.75 }], { duration: 650, direction: 'alternate', iterations: Infinity });
  }

  function stopPulse(unit) {
    unit.pulse?.cancel();
    unit.pulse = null;
  }

  /** 래퍼를 번역이 들어갈 표시 방식으로 넣고 상태를 적는다. 넣을 자리가 없으면 false */
  function show(unit, stateName) {
    if (!ensureWrap(unit, (unit.realMode ||= modeFor(unit)))) return false;
    applyStyle(unit); // 기다리는 표시나 1차 번역이 남긴 opacity를 지운다
    unit.wrap.setAttribute('data-mgs-state', stateName);
    return true;
  }

  function renderPartial(unit, text) {
    if (unit.status !== 'sent') return;
    const clean = unesc(
      text
        .replace(TAG_RE, '')
        .replace(/<[^>]*$/, '')
        .replace(/&[a-z#0-9]*$/i, ''),
    );
    if (!clean.trim()) return;
    stopPulse(unit);
    if (!show(unit, 'partial')) return;
    unit.inner.textContent = clean;
  }

  /** 번역 문자열을 DOM 조각으로 만든다. 태그가 어긋나 있어도 깨지지 않게 관대하게 읽는다. */
  function buildFragment(text, map) {
    const frag = document.createDocumentFragment();
    const stack = [{ node: frag, n: 0 }];
    const used = new Set();
    const top = () => stack[stack.length - 1].node;
    let last = 0;
    TAG_RE.lastIndex = 0;
    let m;
    while ((m = TAG_RE.exec(text))) {
      if (m.index > last) top().append(unesc(text.slice(last, m.index)));
      last = TAG_RE.lastIndex;
      const closing = m[1] === '/';
      const n = Number(m[3]);
      const entry = map[n - 1];
      if (!entry) continue; // 모델이 지어낸 태그
      if (entry.atomic) {
        if (closing || used.has(n)) continue;
        used.add(n);
        const clone = cloneAtomic(entry.el);
        if (clone) top().append(clone);
        if (m[4] !== '/') {
          // <cN>내용</cN>: 내용은 원문 요소의 복제본으로 대신하므로 닫는 태그까지 건너뛴다.
          const close = new RegExp(`</[gc]${n}>`, 'g');
          close.lastIndex = TAG_RE.lastIndex;
          const end = close.exec(text);
          if (end) last = TAG_RE.lastIndex = close.lastIndex;
        }
        continue;
      }
      if (!closing) {
        if (used.has(n)) continue;
        used.add(n);
        const el = entry.el.cloneNode(false);
        el.removeAttribute('id');
        top().append(el);
        if (m[4] !== '/') stack.push({ node: el, n });
      } else {
        for (let i = stack.length - 1; i > 0; i--) {
          if (stack[i].n === n) {
            stack.length = i;
            break;
          }
        }
      }
    }
    if (last < text.length) top().append(unesc(text.slice(last)));
    return frag;
  }

  function cloneAtomic(el) {
    const name = el.localName;
    if (FORM_CONTROL.has(name)) return null; // 폼 컨트롤을 복제하면 값이 두 번 전송된다
    if (MEDIA.has(name) || el.querySelector?.('img,picture,video,iframe,canvas')) {
      // 문장 속 아이콘 크기만 따라 넣는다. 큰 그림을 한 번 더 넣지 않는다.
      const r = el.getBoundingClientRect();
      if (r.height > 40 || r.width > 160) return null;
    }
    const clone = el.cloneNode(true);
    clone.removeAttribute?.('id');
    clone.querySelectorAll?.('[id]').forEach((n) => n.removeAttribute('id'));
    return clone;
  }

  /** 다듬기가 켜져 있을 때의 1차 번역. 바로 보여 주되 흐리게 표시하고, 확정본이 오면 바꿔 끼운다. */
  function renderDraft(unit, text) {
    stopPulse(unit);
    unit.draftText = text;
    if (plainOf(text) === unit.plain) return;
    if (!show(unit, 'draft')) return;
    setStyle(unit.inner, { opacity: '0.55' });
    unit.inner.replaceChildren(buildFragment(text, unit.map));
  }

  function renderFinal(unit, text) {
    stopPulse(unit);
    unit.draftText = null;
    if (plainOf(text) === unit.plain) {
      unit.status = 'same';
      removeWrap(unit);
      settleAnchor(unit);
      return;
    }
    if (!show(unit, 'done')) return;
    unit.inner.replaceChildren(buildFragment(text, unit.map));
    unit.status = 'done';
    remember(unit, text);
    settleAnchor(unit);
  }

  /** 이 앵커에 걸린 단위가 모두 끝났으면 더 지켜보지 않는다. 새 단위가 생기면 makeUnit이 다시 observe한다. */
  function settleAnchor(unit) {
    const set = state.byAnchor.get(unit.anchor);
    if (!set) return;
    for (const u of set) if (u.status !== 'done' && u.status !== 'same') return;
    state.io?.unobserve(unit.anchor);
  }

  /** 제목(h1) 하나와 앞쪽 본문 두 개를 기억해 둔다. */
  function remember(unit, text) {
    if (state.memory.length >= 3 || unit.id > 60) return;
    const host = unit.parent.nodeType === 1 ? unit.parent : null;
    const heading = Boolean(host?.closest('h1'));
    const tgt = plainOf(text);
    if (tgt.length > 500 || unit.plain.length > 400) return;
    if (heading) {
      if (state.memory.some((m) => m.heading)) return;
      state.memory.unshift({ src: unit.plain, tgt, heading: true });
    } else if (unit.plain.length >= 60 && state.memory.filter((m) => !m.heading).length < 2) {
      state.memory.push({ src: unit.plain, tgt });
    }
  }

  // ---------- 요청 보내기 ----------

  function onIntersect(entries) {
    let any = false;
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      for (const unit of state.byAnchor.get(e.target) || []) {
        if (unit.status === 'new') {
          state.ready.add(unit);
          any = true;
        }
      }
    }
    // 켠 직후 첫 묶음은 기다리지 않고 바로 보낸다.
    if (any) scheduleFlush(state.flushed ? 40 : 0);
  }

  function scheduleFlush(delay = 40) {
    if (state.flushTimer) return;
    state.flushTimer = setTimeout(flush, delay);
  }

  function pack(list, charBudget, maxUnits) {
    const out = [];
    let cur = [];
    let chars = 0;
    for (const unit of list) {
      if (cur.length && (chars + unit.src.length > charBudget || cur.length >= maxUnits)) {
        out.push(cur);
        cur = [];
        chars = 0;
      }
      cur.push(unit);
      chars += unit.src.length;
    }
    if (cur.length) out.push(cur);
    return out;
  }

  function flush() {
    state.flushTimer = 0;
    if (!state.enabled || state.error) return;
    state.flushed = true;
    const list = [];
    for (const unit of state.ready) if (unit.status === 'new' && unit.anchor.isConnected) list.push(unit);
    state.ready.clear();
    if (!list.length) return;

    const vh = window.innerHeight;
    const vw = window.innerWidth;
    for (const unit of list) {
      const r = unit.anchor.getBoundingClientRect();
      unit.top = r.top;
      unit.visible = r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw && r.width + r.height > 0;
    }
    list.sort((a, b) => Number(b.visible) - Number(a.visible) || a.top - b.top || a.id - b.id);
    const visible = list.filter((u) => u.visible);
    const rest = list.filter((u) => !u.visible);

    if (!connect()) return;
    // 보이는 문단은 동시 요청 수만큼 나눠 보내 화면 전체가 빨리 채워지게 한다.
    const lanes = state.settings.concurrency || 4;
    const visibleChars = visible.reduce((n, u) => n + u.src.length, 0);
    const budget = Math.max(400, Math.ceil(visibleChars / lanes));
    const batches = [...pack(visible, budget, 12).map((units) => ({ units, priority: 0 })), ...pack(rest, 1800, 20).map((units) => ({ units, priority: 1 }))];

    if (state.hold) {
      state.hold.queue.push(...batches);
      return;
    }
    const title = state.settings.consistency !== false && !state.titleTried ? findTitleUnit() : null;
    state.titleTried = true;
    if (!title) {
      for (const b of batches) dispatch(b);
      return;
    }
    // 제목의 용어가 정해져야 나머지 문단이 같은 말을 쓴다. 맨 위 묶음에 제목을 넣어 먼저 보내고,
    // 제목 번역이 오면(대개 1초 남짓) 나머지를 그 번역과 함께 보낸다.
    for (const b of batches) b.units = b.units.filter((u) => u !== title);
    const rest2 = batches.filter((b) => b.units.length);
    const first = rest2.find((b) => b.priority === 0) || { units: [], priority: 0 };
    first.units.unshift(title);
    title.visible = true;
    state.hold = { unit: title, queue: rest2.filter((b) => b !== first), timer: setTimeout(releaseHold, 8000) }; // 제목 요청이 실패하면 batchDone에서 바로 풀린다. 이 타이머는 마지막 안전장치다.
    dispatch(first);
  }

  function dispatch({ units, priority }) {
    const live = units.filter((u) => u.status === 'new');
    const port = live.length ? connect() : null;
    if (port) sendBatch(port, live, priority);
  }

  /** 아직 번역하지 않은 페이지 제목(h1). 화면 밖에 있어도 찾는다. */
  function findTitleUnit() {
    for (const unit of state.units.values()) {
      if (unit.status !== 'new' || unit.parent.nodeType !== 1) continue;
      if (unit.parent.closest('h1') && unit.plain.length <= 200) return unit;
    }
    return null;
  }

  function releaseHold() {
    const hold = state.hold;
    if (!hold) return;
    state.hold = null;
    clearTimeout(hold.timer);
    if (!state.enabled || state.error) return;
    for (const b of hold.queue) dispatch(b);
  }

  function sendBatch(port, units, priority) {
    const batch = ++state.batchSeq;
    const items = [];
    const bySrc = new Map();
    for (const unit of units) {
      let sid = bySrc.get(unit.src);
      if (!sid) {
        sid = ++state.sidSeq;
        bySrc.set(unit.src, sid);
        state.sids.set(sid, []);
        items.push({ sid, text: unit.src });
      }
      state.sids.get(sid).push(unit);
      unit.sid = sid;
      unit.status = 'sent';
      if (unit.visible) showPending(unit);
    }
    state.batches.set(batch, units);
    const context = { title: document.title.slice(0, 200), site: `${location.hostname}${location.pathname}`.slice(0, 200), before: units[0].before || undefined };
    if (state.memory.length) context.memory = state.memory.map(({ src, tgt }) => ({ src, tgt }));
    try {
      port.postMessage({ type: 'translate', batch, priority, items, context });
    } catch {
      state.batches.delete(batch);
      requeue(units);
    }
  }

  function requeue(units) {
    for (const unit of units) {
      if (unit.status !== 'sent') continue;
      state.sids.delete(unit.sid);
      unit.draftText = null;
      unit.status = 'new';
      if (unit.wrap) removeWrap(unit);
      state.ready.add(unit);
    }
  }

  function connect() {
    if (state.port) return state.port;
    let port;
    try {
      port = chrome.runtime.connect({ name: 'mgs' });
    } catch {
      // 확장이 다시 로드됐다. 이 페이지의 스크립트는 더 이상 쓸 수 없다.
      fail({ code: 'reloaded', message: 'extension was reloaded' });
      return null;
    }
    port.onMessage.addListener(onPortMessage);
    port.onDisconnect.addListener(() => {
      if (state.port !== port) return;
      state.port = null;
      if (!state.enabled) return;
      // 서비스 워커가 쉬러 갔을 수 있다. 처리 중이던 묶음은 되돌려 놓고 다시 보낸다.
      const pending = [...state.batches.values()].flat();
      state.batches.clear();
      if (!pending.length) return;
      state.failures += 1;
      if (state.failures > 3) return fail({ code: 'disconnected', message: 'lost connection to the extension' });
      requeue(pending);
      scheduleFlush(600 * state.failures);
    });
    state.port = port;
    return port;
  }

  function onPortMessage(msg) {
    if (!state.enabled) return;
    if (msg.type === 'partial') {
      for (const unit of state.sids.get(msg.sid) || []) renderPartial(unit, msg.text);
      return;
    }
    if (msg.type === 'seg') {
      const units = state.sids.get(msg.sid) || [];
      if (!msg.draft) state.sids.delete(msg.sid); // 1차 번역 뒤에는 다듬은 확정본이 한 번 더 온다
      for (const unit of units) {
        if (unit.status !== 'sent') continue;
        if (msg.error || !msg.text) {
          unit.status = 'error';
          removeWrap(unit);
        } else if (msg.draft) renderDraft(unit, msg.text);
        else renderFinal(unit, msg.text);
        if (state.hold?.unit === unit) {
          if (msg.draft && msg.text) remember(unit, msg.text); // 제목은 1차 번역으로 용어를 정하고 바로 나머지를 보낸다
          releaseHold();
        }
      }
      return;
    }
    if (msg.type === 'batchDone') {
      const units = state.batches.get(msg.batch) || [];
      state.batches.delete(msg.batch);
      if (state.hold && units.includes(state.hold.unit)) releaseHold();
      if (msg.ok) {
        state.failures = 0;
        for (const unit of units) {
          if (unit.status !== 'sent') continue;
          if (unit.draftText) {
            renderFinal(unit, unit.draftText); // 확정본이 오지 않았으면 1차 번역으로 마무리한다
            continue;
          }
          unit.status = 'error';
          removeWrap(unit);
        }
        return;
      }
      fail(msg.error || { code: 'error', message: 'translation failed' });
    }
  }

  // ---------- 오류 안내 ----------

  const ERROR_TEXT = {
    host_missing: '로컬 호스트가 등록되지 않았습니다. 터미널에서 `node host/install.mjs`를 실행한 뒤 다시 시도하세요.',
    host_forbidden: '로컬 호스트가 이 확장을 허용하지 않습니다. `node host/install.mjs`를 다시 실행하세요.',
    host_exited: '로컬 호스트가 시작되지 못했습니다. `node host/install.mjs`를 다시 실행해 경로를 갱신하세요.',
    host_timeout: '로컬 호스트가 응답하지 않습니다.',
    // 아래는 고른 서비스에 따라 달라진다. p는 서비스 이름(Claude, ChatGPT 등), cli는 그 서비스의 CLI 정보(없으면 null),
    // connect는 팝업의 연결 버튼 정보(없으면 null)다.
    cli_not_found: (p, cli) => `${cli?.name || p} CLI를 찾지 못했습니다. ${cli?.product || 'CLI'}를 설치하고 \`node host/install.mjs\`를 다시 실행하세요.`,
    auth: (p, cli, connect) => (connect ? `${p} 연결이 필요합니다. 확장 팝업에서 "${connect.label}"을 누르세요.` : `${p} 로그인이 필요합니다. 터미널에서 \`${cli?.login || 'CLI'}\` 명령으로 로그인하세요.`),
    limit: (p, cli, connect) => (connect?.usage ? `${p} 요금제 사용 한도에 도달했습니다. ${connect.usage} 에서 요금제와 이 앱의 한도를 확인하세요.` : `${p} 구독 사용 한도에 도달했습니다. 한도가 풀린 뒤 다시 시도하세요.`),
    not_eligible: (p) => `이 ${p} 계정은 요금제 사용량을 다른 앱에서 쓸 수 없습니다. 요금제와 작업 공간 정책을 확인하세요.`,
    plan_disabled: (p) => `${p}에 로그인은 됐지만 요금제 사용이 허용되지 않았습니다. 확장 팝업에서 다시 연결하면서 허용해 주세요.`,
    overloaded: (p) => `${p} 서버가 혼잡합니다. 잠시 뒤 다시 시도하세요.`,
    unsafe_tools: (p, cli) => `설치된 ${cli?.name || p} CLI에서 에이전트 도구가 꺼졌는지 확인하지 못해 번역을 보내지 않았습니다. 팝업에서 다른 모델이나 서비스를 고르세요.`,
    reloaded: '확장이 업데이트됐습니다. 페이지를 새로고침하세요.',
  };
  const errorText = (error) => {
    const text = ERROR_TEXT[error.code];
    return typeof text === 'function' ? text(state.settings?.providerLabel || '번역 서비스', state.settings?.providerCli, state.settings?.providerConnect) : text;
  };

  function fail(error) {
    state.error = error;
    requeue(state.units.values()); // 보내 놓고 답을 못 받은 단위를 되돌린다
    state.ready.clear();
    if (IS_TOP) showToast(errorText(error) || `번역하지 못했습니다: ${error.message || error.code}`, error.code !== 'reloaded');
  }

  function retry() {
    state.error = null;
    state.failures = 0;
    hideToast();
    for (const unit of state.units.values()) {
      if (unit.status === 'new' || unit.status === 'error') {
        unit.status = 'new';
        state.io.unobserve(unit.anchor);
        state.io.observe(unit.anchor); // 다시 관찰하면 지금 보이는 것부터 콜백이 온다
      }
    }
  }

  function showToast(text, canRetry) {
    hideToast();
    const host = document.createElement('div');
    host.setAttribute(ATTR, 'toast');
    setStyle(host, { all: 'initial' });
    setStyle(host, { position: 'fixed', right: '16px', bottom: '16px', 'z-index': '2147483647' });
    const root = host.attachShadow({ mode: 'closed' });
    const box = document.createElement('div');
    box.style.cssText =
      'font:13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;max-width:340px;padding:12px 14px;border-radius:10px;background:#1f2421;color:#f3f5f2;box-shadow:0 6px 24px rgba(0,0,0,.28);display:flex;flex-direction:column;gap:8px';
    const p = document.createElement('div');
    p.textContent = text;
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:8px;justify-content:flex-end';
    const mk = (label, fn) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.style.cssText = 'all:unset;cursor:pointer;padding:4px 10px;border-radius:6px;background:#3a433d;color:inherit;font:inherit';
      b.addEventListener('click', fn);
      return b;
    };
    if (canRetry) row.append(mk('다시 시도', retry));
    row.append(mk('닫기', hideToast));
    box.append(p, row);
    root.append(box);
    document.documentElement.appendChild(host);
    state.toast = host;
  }
  function hideToast() {
    state.toast?.remove();
    state.toast = null;
  }

  // ---------- 페이지 변화 따라가기 ----------

  function observeMutations(root) {
    const mo = new MutationObserver(onMutations);
    mo.observe(root, { childList: true, subtree: true, characterData: true });
    return mo;
  }

  function onMutations(records) {
    for (const r of records) {
      const t = r.target;
      if (r.type === 'characterData') {
        if (t.parentNode && !inOurs(t)) state.dirty.add(t.parentNode);
        continue;
      }
      if (inOurs(t)) continue;
      let relevant = false;
      for (const n of r.addedNodes) if (!isOurs(n)) relevant = true;
      for (const n of r.removedNodes) {
        if (!isOurs(n)) relevant = true;
        else if (state.wrapUnit.get(n)?.wrap === n) relevant = true; // 페이지가 우리 래퍼를 지웠다
      }
      if (relevant) state.dirty.add(t);
    }
    if (state.dirty.size && !state.rescanTimer) state.rescanTimer = setTimeout(rescan, 250);
  }

  function rescan() {
    state.rescanTimer = 0;
    if (!state.enabled) return;
    resetCaches();
    const roots = new Set();
    for (let node of state.dirty) {
      if (!node.isConnected) continue;
      // 문단 안의 인라인 요소가 바뀌었으면 그 문단을 가진 블록부터 다시 본다.
      while (node.nodeType === 1 && node !== document.body && node.parentNode && isInlineDisplay(display(node))) node = node.parentNode;
      roots.add(node);
    }
    state.dirty.clear();
    for (const root of roots) {
      let covered = false;
      for (let p = root.parentNode; p && !covered; p = p.parentNode || p.host) covered = roots.has(p);
      if (!covered) scan(root);
    }
    for (const unit of state.units.values()) if (!unit.anchor.isConnected) drop(unit);
    // 페이지에서 떨어져 나간 컴포넌트의 shadow root는 놓아 준다. 다시 붙으면 scan이 새로 받아들인다.
    for (const [root, mo] of state.shadowRoots) {
      if (root.host.isConnected) continue;
      mo.disconnect();
      state.shadowRoots.delete(root);
    }
  }

  // ---------- 켜기 / 끄기 ----------

  function enable(settings) {
    state.settings = settings;
    if (state.enabled) return;
    if (!document.body) {
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => enable(settings), { once: true });
      return; // SVG, XML 같은 문서
    }
    state.enabled = true;
    state.flushed = false;
    state.titleTried = false;
    state.memory = [];
    state.error = null;
    state.failures = 0;
    state.lastPlain = '';
    state.io = new IntersectionObserver(onIntersect, { rootMargin: '300px 0px 120% 0px' });
    resetCaches();
    state.observers.push(observeMutations(document.documentElement));
    scan(document.body);
  }

  function disable() {
    if (!state.enabled) return;
    state.enabled = false;
    clearTimeout(state.hold?.timer);
    state.hold = null;
    clearTimeout(state.flushTimer);
    clearTimeout(state.rescanTimer);
    state.flushTimer = 0;
    state.rescanTimer = 0;
    for (const mo of state.observers) mo.disconnect();
    for (const mo of state.shadowRoots.values()) mo.disconnect();
    state.observers = [];
    state.io?.disconnect();
    state.io = null;
    try {
      state.port?.disconnect();
    } catch {}
    state.port = null;
    for (const unit of state.units.values()) {
      unit.status = 'dropped';
      removeWrap(unit);
    }
    // 혹시 남은 래퍼까지 지운다.
    for (const root of [document, ...state.shadowRoots.keys()]) root.querySelectorAll(`[${ATTR}]`).forEach((n) => n.remove());
    hideToast();
    state.units.clear();
    state.byAnchor.clear();
    state.byParent = new WeakMap();
    state.byNode = new WeakMap();
    state.unitsOf = new WeakMap();
    state.wrapUnit = new WeakMap();
    state.shadowRoots.clear();
    state.ready.clear();
    state.sids.clear();
    state.batches.clear();
    state.dirty.clear();
    state.error = null;
  }

  function summary() {
    const c = { total: 0, done: 0, pending: 0, error: 0 };
    for (const unit of state.units.values()) {
      c.total += 1;
      if (unit.status === 'done' || unit.status === 'same') c.done += 1;
      else if (unit.status === 'sent') c.pending += 1;
      else if (unit.status === 'error') c.error += 1;
    }
    return c;
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === 'set') {
      if (msg.enabled) enable(msg.settings);
      else disable();
      return;
    }
    if (msg.type === 'settings') {
      state.settings = msg.settings;
      for (const unit of state.units.values()) if (unit.wrap && unit.status === 'done') applyStyle(unit);
      return;
    }
    if (msg.type === 'query') {
      if (!IS_TOP) return;
      sendResponse({ enabled: state.enabled, hostname: location.hostname, counts: summary(), error: state.error });
    }
  });

  try {
    chrome.runtime.sendMessage({ type: 'hello', top: IS_TOP, hostname: location.hostname }, (res) => {
      if (chrome.runtime.lastError) return;
      if (res?.enabled) enable(res.settings);
    });
  } catch {}

  // DevTools에서 콘텐츠 스크립트 컨텍스트를 고르면 상태를 들여다볼 수 있다.
  globalThis.__mgs = { state, summary };
})();
