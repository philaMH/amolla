// YouTube 자막 번역. 플레이어가 받는 자막 원본을 문장 단위로 다시 끊어 번역하고, 영상 위에 원문과 함께 띄운다.
//
// 원칙
// - 화면에 그려진 자막 DOM을 읽지 않는다. 자막 원본(timedtext)을 받아 영상 전체의 자막을 미리 안다.
//   그래야 재생 위치보다 앞서 번역해 두고, 말이 나올 때 번역이 이미 떠 있다.
// - YouTube는 자막 요청에 플레이어가 만든 토큰(pot)을 요구한다. 플레이어가 보낸 요청의 주소를
//   Resource Timing에서 읽어 같은 토큰으로 원하는 트랙을 받는다. 페이지의 XHR이나 fetch를 바꿔치지 않는다.
// - 우리가 넣는 노드에는 data-mgs-yt를 붙인다. 플레이어의 기존 노드는 YouTube 자막 창을 숨기는
//   인라인 스타일 하나만 건드리고, 끄면 되돌린다.
// - 번역문을 HTML로 해석하지 않는다. 텍스트 노드로만 넣는다.
(() => {
  'use strict';
  if (globalThis.__mgsYtLoaded) return;
  globalThis.__mgsYtLoaded = true;

  const C = globalThis.__mgsCues;
  const ATTR = 'data-mgs-yt';
  const { NEW, SENT, DONE, SAME } = C.ST;
  // YouTube의 내부 구조에서 빌려 쓰는 이름. YouTube가 바꾸면 이 표와 yt-main.js(플레이어 메서드), yt-cues.js(자막 주소와 형식)를 고친다.
  const YT = Object.freeze({
    playerId: 'movie_player',
    adClass: 'ad-showing', // 광고가 도는 동안 플레이어에 붙는다
    autohideClass: 'ytp-autohide', // 컨트롤 막대가 숨었을 때 플레이어에 붙는다
    controlBar: '.ytp-chrome-bottom',
    captionWindow: '.ytp-caption-window-container',
    ccButton: '.ytp-subtitles-button',
    rightControls: '.ytp-right-controls',
    buttonClass: 'ytp-button',
    // 플레이어는 자막을 켜고 끌 때마다 "자막 켜 둠" 설정을 localStorage의 이 키에 저장하고, 다음 영상에서 그대로 따른다.
    stickyKey: 'yt-player-caption-persistence',
    navEvent: 'yt-navigate-finish', // 페이지를 새로 읽지 않는 이동이 끝나면 document에 온다
  });
  const NOTHING_SHOWN = Object.freeze({ i: -2, st: -1, mode: '' });
  const FONT = '"YouTube Noto", Roboto, "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans KR", Arial, sans-serif';
  const ERROR_TEXT = {
    host_missing: '로컬 호스트가 등록되지 않았습니다. 터미널에서 node host/install.mjs를 실행하세요.',
    host_forbidden: '로컬 호스트가 이 확장을 허용하지 않습니다. node host/install.mjs를 다시 실행하세요.',
    host_exited: '로컬 호스트가 시작되지 못했습니다. node host/install.mjs를 다시 실행하세요.',
    host_timeout: '로컬 호스트가 응답하지 않습니다.',
    // 아래는 고른 서비스에 따라 달라진다. p는 서비스 이름(Claude, ChatGPT 등), cli는 그 서비스의 CLI 정보(없으면 null),
    // connect는 팝업의 연결 버튼 정보(없으면 null)다.
    cli_not_found: (p, cli) => `${cli?.name || p} CLI를 찾지 못했습니다.`,
    auth: (p, cli, connect) => (connect ? `${p} 연결이 필요합니다. 확장 팝업에서 "${connect.label}"을 누르세요.` : `${p} 로그인이 필요합니다. 터미널에서 ${cli?.login || 'CLI'} 명령으로 로그인하세요.`),
    limit: (p, cli, connect) => (connect?.usage ? `${p} 요금제 사용 한도에 도달했습니다. ${connect.usage} 에서 한도를 확인하세요.` : `${p} 구독 사용 한도에 도달했습니다.`),
    not_eligible: (p) => `이 ${p} 계정은 요금제 사용량을 다른 앱에서 쓸 수 없습니다.`,
    plan_disabled: (p) => `${p} 요금제 사용이 허용되지 않았습니다. 확장 팝업에서 다시 연결하세요.`,
    overloaded: (p) => `${p} 서버가 혼잡합니다. 잠시 뒤 자막 번역을 다시 켜세요.`,
    unsafe_tools: (p, cli) => `설치된 ${cli?.name || p} CLI에서 에이전트 도구가 꺼졌는지 확인하지 못해 자막을 보내지 않았습니다.`,
    reloaded: '확장이 업데이트됐습니다. 페이지를 새로고침하세요.',
  };
  const errorText = (error) => {
    const text = ERROR_TEXT[error.code];
    return typeof text === 'function' ? text(settings?.providerLabel || '번역 서비스', settings?.providerCli, settings?.providerConnect) : text;
  };

  let settings = null;
  const S = {
    gen: 0, // 영상이 바뀌거나 끄면 올린다. 진행 중이던 비동기 작업이 이 값으로 자기가 낡았는지 안다.
    phase: 'off', // off | loading | active | idle(안내만 띄운 상태)
    player: null,
    video: null,
    videoId: '',
    info: null,
    native: false, // 대상 언어 자막이 이미 있어서 번역 없이 보여 주는 중
    plan: null, // 무엇을 언제 번역 요청할지, 줄마다 번역이 어디까지 됐는지 (yt-cues.js의 createPlanner)
    port: null,
    listening: null, // video에 건 리스너를 한꺼번에 떼는 AbortController
    failures: 0,
    error: null,
    lastJump: 0,
    ui: null,
    shown: NOTHING_SHOWN,
    cur: null,
    stats: null,
    raf: 0,
    seekTimer: 0, // 탐색이 멈추길 기다리는 타이머. 도는 동안에는 번역을 요청하지 않는다
    noteTimer: 0,
    hid: null, // 숨겨 둔 YouTube 자막 창
    warmAt: 0, // 마지막으로 번역을 요청했거나 프로세스를 띄워 달라고 한 시각
    retriedFor: '', // 자막을 받지 못해 재생이 시작될 때 이미 한 번 다시 해 본 영상
  };

  // ---------- 작은 도구 ----------

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const setStyle = (el, props) => {
    for (const [k, v] of Object.entries(props)) el.style.setProperty(k, v, 'important');
  };
  const findPlayer = () => document.getElementById(YT.playerId);
  const isAd = () => Boolean(S.player?.classList.contains(YT.adClass));
  const nowMs = () => (S.video ? S.video.currentTime * 1000 : 0);

  function rgba(hex, alpha, fallback) {
    const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex || '');
    if (!m || !Number.isFinite(alpha)) return fallback;
    const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
    return `rgba(${parseInt(h.slice(0, 2), 16)}, ${parseInt(h.slice(2, 4), 16)}, ${parseInt(h.slice(4, 6), 16)}, ${clamp(alpha, 0, 1)})`;
  }

  // ---------- 메인 월드의 다리 (yt-main.js) ----------

  let reqSeq = 0;
  const waiters = new Map();
  document.addEventListener('mgs-yt-res', (e) => {
    let msg;
    try {
      msg = JSON.parse(e.detail);
    } catch {
      return;
    }
    const done = waiters.get(msg?.id);
    if (!done) return;
    waiters.delete(msg.id);
    done(msg.result);
  });
  function bridge(op, args) {
    return new Promise((resolve) => {
      const id = ++reqSeq;
      const timer = setTimeout(() => {
        waiters.delete(id);
        resolve(null);
      }, 1500);
      waiters.set(id, (result) => {
        clearTimeout(timer);
        resolve(result);
      });
      document.dispatchEvent(new CustomEvent('mgs-yt-req', { detail: JSON.stringify({ id, op, args }) }));
    });
  }

  // ---------- 플레이어가 보낸 자막 요청 주소 ----------

  const captured = new Map(); // 영상 id → 토큰이 든 timedtext 주소
  const urlWaiters = new Set();
  function noteUrl(href) {
    const v = C.capturedVideoId(href, location.origin);
    if (!v) return;
    captured.set(v, href);
    for (const w of [...urlWaiters]) w(v);
  }
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) if (e.name.includes(C.TIMEDTEXT_PATH)) noteUrl(e.name);
    }).observe({ type: 'resource', buffered: true });
  } catch {}

  /** 이 영상의 자막 요청 주소가 잡히길 기다린다. 그사이 영상이 바뀌면 reset()이 깨워서 더 기다리지 않는다. */
  function waitForUrl(videoId, ms, gen) {
    if (captured.has(videoId)) return Promise.resolve(captured.get(videoId));
    if (gen !== S.gen) return Promise.resolve(null);
    return new Promise((resolve) => {
      const done = (v) => {
        if (v !== videoId && v !== null) return;
        urlWaiters.delete(done);
        clearTimeout(timer);
        resolve(captured.get(videoId) || null);
      };
      const timer = setTimeout(() => done(null), ms);
      urlWaiters.add(done);
    });
  }

  function readSticky() {
    try {
      return localStorage.getItem(YT.stickyKey);
    } catch {
      return undefined;
    }
  }
  function restoreSticky(value) {
    if (value === undefined) return;
    try {
      if (localStorage.getItem(YT.stickyKey) === value) return;
      if (value === null) localStorage.removeItem(YT.stickyKey);
      else localStorage.setItem(YT.stickyKey, value);
    } catch {}
  }

  /**
   * 이 영상의 자막 요청 주소를 얻는다. 플레이어가 아직 자막을 받지 않았으면 자막을 잠깐 켜서 받게 하고,
   * 켜짐 상태와 저장된 설정을 원래대로 돌려놓는다. 사용자가 자막을 꺼 두고 보는 습관이 우리 때문에 바뀌면 안 된다.
   */
  function captionUrl(info, gen) {
    // 플레이어의 자막 상태를 건드리는 일은 한 번에 하나씩 한다. 영상이 연달아 바뀔 때 앞 작업의 "끄기"와
    // 뒤 작업의 "켜기"가 엇갈리면 원래 상태를 잃는다.
    const run = captionLock.then(() => loadCaptionUrl(info, gen));
    captionLock = run.catch(() => {});
    return run;
  }
  let captionLock = Promise.resolve();

  async function loadCaptionUrl(info, gen) {
    if (captured.has(info.videoId)) return captured.get(info.videoId);
    while (isAd() && gen === S.gen) await sleep(500); // 광고가 도는 동안에는 본 영상의 자막 요청이 나가지 않는다
    if (gen !== S.gen) return null;
    // 저장된 설정은 YouTube 탭들이 함께 쓴다. 플레이어가 값을 바꾼 직후마다 되돌려서, 기다리는 몇 초 동안
    // 다른 탭이 바뀐 값을 읽거나 이 탭이 닫혀 바뀐 채로 남는 일이 없게 한다.
    const sticky = readSticky();
    hideNative(true);
    const res = await bridge('captions', { on: true });
    restoreSticky(sticky);
    // 이미 켜져 있었으면 플레이어가 곧 요청한다. 한참 기다려도 없으면(요청이 우리보다 먼저 나갔다) 껐다 켜서 다시 받게 한다.
    let url = await waitForUrl(info.videoId, res?.was ? 2500 : 6000, gen);
    if (!url && res?.was && gen === S.gen) {
      await bridge('captions', { reload: true });
      restoreSticky(sticky);
      url = await waitForUrl(info.videoId, 6000, gen);
    }
    if (res?.ok && !res.was) await bridge('captions', { on: false });
    restoreSticky(sticky);
    return url;
  }

  async function fetchTrack(track, capturedUrl) {
    const url = C.mergeUrl(track.url, capturedUrl, location.origin);
    if (!url) return null;
    try {
      const res = await fetch(url, { credentials: 'same-origin' });
      const body = await res.text();
      return body ? C.parseJson3(JSON.parse(body)) : null;
    } catch {
      return null;
    }
  }

  // ---------- 화면 ----------

  function make(tag, role) {
    const el = document.createElement(tag);
    el.setAttribute(ATTR, role);
    return el;
  }

  function mountOverlay() {
    if (S.ui?.root.isConnected && S.ui.root.parentNode === S.player) return;
    S.ui?.root.remove();
    const root = make('div', 'subs');
    root.setAttribute('translate', 'no');
    root.className = 'notranslate';
    root.lang = settings.target;
    setStyle(root, { all: 'initial' });
    setStyle(root, { position: 'absolute', left: '0', right: '0', bottom: '0', 'z-index': '40', display: 'flex', 'justify-content': 'center', 'pointer-events': 'none', transition: 'bottom 0.18s ease-out' });
    const box = make('div', 'box');
    setStyle(box, {
      display: 'none',
      'max-width': '84%',
      'text-align': 'center',
      'font-family': FONT,
      'line-height': '1.46',
      'white-space': 'pre-wrap',
      'word-break': 'keep-all',
      'overflow-wrap': 'anywhere',
      'text-wrap': 'balance',
    });
    // 배경은 줄마다 글 길이만큼만 깐다(YouTube 자막과 같다). 상자 전체에 깔면 두 줄이 될 때 화면을 넓게 가린다.
    const line = (role) => {
      const row = make('div', `${role}-row`);
      const text = make('span', role);
      setStyle(text, { padding: '0.1em 0.36em', 'border-radius': '0.14em', 'box-decoration-break': 'clone', '-webkit-box-decoration-break': 'clone' });
      row.append(text);
      return [row, text];
    };
    const [srcRow, src] = line('src');
    const [tgtRow, tgt] = line('tgt');
    box.append(srcRow, tgtRow);
    root.append(box);
    S.player.append(root);
    S.ui = { root, box, srcRow, src, tgtRow, tgt, pulse: null };
    S.shown = NOTHING_SHOWN;
    layout();
  }

  /** 글자 크기와 위치를 플레이어 크기에 맞춘다. YouTube 자막과 같은 비율을 쓰고, 사용자가 고른 자막 색과 크기를 따른다. */
  function layout() {
    const ui = S.ui;
    if (!ui || !S.player) return;
    const h = S.player.clientHeight || 360;
    const style = S.info?.style || {};
    const size = clamp(h * 0.0444 * (1 + (style.fontSizeIncrement || 0) * 0.25) * 0.94, 12, 60);
    const bar = S.player.querySelector(YT.controlBar);
    const barShown = bar && !S.player.classList.contains(YT.autohideClass);
    const bottom = barShown ? (bar.offsetHeight || 48) + Math.max(h * 0.02, 8) : Math.max(h * 0.035, 10);
    setStyle(ui.root, { bottom: `${Math.round(bottom)}px` });
    setStyle(ui.box, { 'font-size': `${size.toFixed(1)}px`, color: rgba(style.color, style.textOpacity, 'rgb(255, 255, 255)') });
    const background = rgba(style.background, style.backgroundOpacity, 'rgba(8, 8, 8, 0.75)');
    setStyle(ui.src, { background });
    setStyle(ui.tgt, { background });
  }

  let layoutTimer = 0;
  const scheduleLayout = () => {
    if (layoutTimer) return;
    layoutTimer = setTimeout(() => {
      layoutTimer = 0;
      layout();
    }, 50);
  };
  const resizeWatch = new ResizeObserver(scheduleLayout);
  // 플레이어의 class는 컨트롤 막대가 나타나고 사라질 때, 그리고 광고가 시작하고 끝날 때 바뀐다.
  // 광고 표시는 멈춰 있는 동안에도 바뀔 수 있어서(프레임 루프가 쉬는 때) 여기서 자막을 다시 맞춘다.
  const classWatch = new MutationObserver(() => {
    scheduleLayout();
    tick();
  });

  /** YouTube 자막 창을 숨기거나 되돌린다. 우리 자막과 겹치지 않게 하려는 것이다. */
  function hideNative(on) {
    if (on) {
      const el = S.player?.querySelector(YT.captionWindow);
      if (!el || S.hid === el) return;
      hideNative(false);
      setStyle(el, { display: 'none' });
      S.hid = el;
    } else if (S.hid) {
      S.hid.style.removeProperty('display');
      S.hid = null;
    }
  }

  function stopPulse() {
    S.ui?.pulse?.cancel();
    if (S.ui) S.ui.pulse = null;
  }

  function paint(i, st) {
    const ui = S.ui;
    if (!ui) return;
    stopPulse();
    if (i < 0) {
      setStyle(ui.box, { display: 'none' });
      return;
    }
    const unit = S.plan.units[i];
    const ready = st === DONE;
    const waiting = (st === NEW || st === SENT) && !S.error;
    const both = settings.ytMode !== 'target';
    // 번역이 아직 없으면 원문이라도 보여 준다. 번역만 보는 모드에서도 빈 화면보다 낫다.
    const showSrc = Boolean(unit.text) && (both || !ready);
    const solo = !ready && !waiting; // 번역 없이 원문만 보여 주는 줄
    ui.src.textContent = showSrc ? unit.text : '';
    setStyle(ui.srcRow, { display: showSrc ? 'block' : 'none', 'font-size': solo ? '1em' : '0.68em', opacity: solo ? '1' : '0.88' });
    if (ready) {
      ui.tgt.textContent = S.plan.tgt[i];
      setStyle(ui.tgtRow, { display: 'block', opacity: '1', 'font-size': '1em' });
    } else if (waiting) {
      ui.tgt.textContent = '···';
      setStyle(ui.tgtRow, { display: 'block', opacity: '0.6', 'font-size': '1em' });
      ui.pulse = ui.tgtRow.animate([{ opacity: 0.25 }, { opacity: 0.8 }], { duration: 650, direction: 'alternate', iterations: Infinity });
    } else {
      ui.tgt.textContent = '';
      setStyle(ui.tgtRow, { display: 'none' });
    }
    ui.box.setAttribute('data-state', ready ? 'done' : waiting ? 'pending' : st === SAME ? 'same' : 'failed');
    setStyle(ui.box, { display: showSrc || ready ? 'block' : 'none' });
  }

  function clearNote() {
    if (!S.noteTimer) return;
    clearTimeout(S.noteTimer);
    S.noteTimer = 0;
    S.ui?.box.removeAttribute('data-note');
  }

  /** 영상 위에 짧은 안내를 띄운다. */
  function note(text, ms = 6000) {
    const ui = S.ui;
    if (!ui) return;
    clearNote();
    stopPulse();
    ui.src.textContent = '';
    setStyle(ui.srcRow, { display: 'none' });
    ui.tgt.textContent = text;
    setStyle(ui.tgtRow, { display: 'block', opacity: '1', 'font-size': '0.78em' });
    ui.box.setAttribute('data-state', 'note');
    ui.box.setAttribute('data-note', text);
    setStyle(ui.box, { display: 'block' });
    S.shown = NOTHING_SHOWN;
    S.noteTimer = setTimeout(() => {
      S.noteTimer = 0;
      ui.box.removeAttribute('data-note');
      setStyle(ui.box, { display: 'none' });
      S.shown = NOTHING_SHOWN;
      tick();
    }, ms);
  }

  // ---------- 플레이어 컨트롤의 버튼 ----------

  function svgEl(name, attrs) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', name);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    return el;
  }

  function ensureButton(player) {
    let btn = player.querySelector(`[${ATTR}="btn"]`);
    if (!btn) {
      const cc = player.querySelector(YT.ccButton);
      const host = cc?.parentNode || player.querySelector(YT.rightControls);
      if (!host) return;
      btn = make('button', 'btn');
      btn.type = 'button';
      btn.className = YT.buttonClass;
      // 플레이어의 다른 버튼과 같은 24px 격자에 그린다. 크기와 여백은 YouTube의 .ytp-button 스타일이 정한다.
      const svg = svgEl('svg', { viewBox: '0 0 24 24', width: 24, height: 24, fill: 'none' });
      const glyph = svgEl('text', { x: 12, y: 16.3, 'text-anchor': 'middle', 'font-size': 11.5, 'font-weight': 700, 'font-family': FONT });
      glyph.textContent = '가';
      svg.append(svgEl('rect', { x: 1.9, y: 3.9, width: 20.2, height: 16.2, rx: 3, 'stroke-width': 1.8, stroke: '#fff' }), glyph);
      btn.append(svg);
      btn.addEventListener('click', onButton);
      host.insertBefore(btn, cc || host.firstChild);
    }
    const on = Boolean(settings?.ytSubs);
    if (btn.getAttribute('aria-pressed') === String(on)) return;
    btn.setAttribute('aria-pressed', String(on));
    const label = on ? '자막 번역 끄기 (amolla)' : '자막 번역 (amolla)';
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.querySelector('rect').setAttribute('fill', on ? '#fff' : 'none');
    btn.querySelector('text').setAttribute('fill', on ? '#111' : '#fff');
  }

  function onButton(e) {
    e.stopPropagation();
    const next = !settings?.ytSubs;
    settings = { ...settings, ytSubs: next };
    void tell({ type: 'yt:set', patch: { ytSubs: next } });
    apply();
  }

  // ---------- 번역 요청 ----------

  function connect() {
    if (S.port) return S.port;
    let port;
    try {
      port = chrome.runtime.connect({ name: 'mgs' });
    } catch {
      fail({ code: 'reloaded' }); // 확장이 다시 로드됐다. 이 페이지의 스크립트는 더 쓸 수 없다.
      return null;
    }
    port.onMessage.addListener(onPort);
    port.onDisconnect.addListener(() => {
      if (S.port !== port) return;
      S.port = null;
      if (S.phase !== 'active') return;
      // 서비스 워커가 쉬러 갔을 수 있다. 받지 못한 줄을 되돌려 놓고 다시 보낸다.
      const pending = S.plan?.inflight.size;
      S.plan?.requeue();
      if (!pending) return;
      if (S.failures >= 3) return fail({ code: 'disconnected', message: 'lost connection to the extension' });
      S.failures += 1;
      setTimeout(pump, 600 * S.failures);
    });
    S.port = port;
    return port;
  }

  /** 백그라운드에 단발 메시지를 보낸다. 확장이 다시 로드된 뒤에는 조용히 실패한다. */
  function tell(msg) {
    try {
      return chrome.runtime.sendMessage(msg).catch(() => null);
    } catch {
      return Promise.resolve(null);
    }
  }

  const TRANSIENT = new Set(['overloaded', 'timeout', 'disconnected', 'host_disconnected', 'provider_error', 'error']);
  function fail(error) {
    S.error = error;
    S.plan?.requeue();
    note(errorText(error) || `자막을 번역하지 못했습니다: ${error.message || error.code}`, 10_000);
    // 잠깐의 장애면 조금 뒤에 다시 해 본다. 로그인이나 설치 문제는 사용자가 고친 뒤 껐다 켜야 한다.
    S.failures += 1;
    if (!TRANSIENT.has(error.code) || S.failures > 3) return;
    const gen = S.gen;
    setTimeout(() => {
      if (gen !== S.gen || S.error !== error) return;
      S.error = null;
      pump();
    }, 20_000);
  }

  /**
   * 재생 위치 앞쪽으로 번역을 채운다. 배속으로 보면 그만큼 더 멀리까지 채운다.
   * 멈춰 있는 동안에는 지금 자리의 자막만 번역해 두고, 재생이 시작되면 이어서 채운다.
   */
  function pump() {
    if (S.phase !== 'active' || S.error || !S.video || !S.plan) return;
    if (isAd()) return; // 광고는 같은 video 요소에서 돈다. 광고의 재생 시각으로 본 영상의 자막을 요청하면 안 된다.
    if (S.seekTimer) return; // 탐색이 멈춘 뒤에 afterSeek이 보낸다
    const rate = Math.max(1, S.video.playbackRate || 1);
    const job = S.plan.take(nowMs(), S.video.paused ? C.PAUSED_AHEAD_MS : (settings.ytAhead || 180) * 1000 * rate);
    if (!job) return keepWarm();
    const port = connect();
    if (!port) return void S.plan.finish(job.id, false);
    try {
      port.postMessage({ type: 'translate', mode: 'subs', batch: job.id, priority: job.priority, hedge: job.hedge, items: job.items, context: C.contextFor(S.info, job) });
      S.warmAt = performance.now();
    } catch {
      S.plan.requeue();
    }
  }

  /**
   * 앞쪽을 다 채워 두고 쉬는 동안에도 CLI 프로세스가 떠 있게 한다. 갓 띄운 프로세스는 첫 응답이 1.5초쯤 더 걸려서
   * (실측), 그대로 두면 한참 보다가 건너뛰었을 때 첫 자막이 늦다. 재생 중일 때만 한다.
   * 30초 간격은 호스트가 유휴 프로세스를 정리하는 시간(host/providers/cli.mjs의 idleTtlMs, 45초)보다 짧아야 한다.
   */
  function keepWarm() {
    if (S.native || !S.video || S.video.paused || S.plan.inflight.size || !S.plan.status.includes(NEW)) return;
    if (performance.now() - (S.warmAt || 0) < 30_000) return;
    S.warmAt = performance.now();
    void tell({ type: 'yt:warm' });
  }

  function onPort(msg) {
    if (S.phase !== 'active' || !S.plan) return;
    if (msg.type === 'seg') {
      if (msg.error ? S.plan.miss(msg.sid) : S.plan.settle(msg.sid, msg.text)) tick();
      return;
    }
    if (msg.type === 'batchDone') {
      if (!S.plan.finish(msg.batch, msg.ok)) return;
      if (!msg.ok) return fail(msg.error || { code: 'error', message: 'translation failed' });
      S.failures = 0;
      publish();
      pump();
    }
  }

  // ---------- 재생 위치 따라가기 ----------

  /** 지금 재생 위치의 자막을 그리고, 번역이 제때 준비됐는지 적어 둔다. */
  function tick() {
    if (S.phase !== 'active' || !S.video || !S.plan) return;
    const t = nowMs();
    const i = isAd() ? -1 : C.unitAt(S.plan.units, t);
    const st = i >= 0 ? S.plan.status[i] : -1;
    const mode = settings.ytMode;
    if (i === S.shown.i && st === S.shown.st && mode === S.shown.mode) return;
    S.shown = { i, st, mode };
    measure(i, st);
    if (!S.noteTimer) paint(i, st); // 안내가 떠 있는 동안에는 자막을 그리지 않는다. 안내가 사라질 때 다시 그린다.
    publish();
  }

  const isReady = (st) => st === DONE || st === SAME;
  function measure(i, st) {
    const now = performance.now();
    const stats = S.stats;
    if (i !== S.cur?.i) {
      if (S.cur && !S.cur.ready && S.cur.late == null) stats.missed += 1;
      S.cur = null;
      if (i >= 0) {
        const ready = isReady(st);
        S.cur = { i, at: now, ready, late: null };
        stats.shown += 1;
        if (ready) stats.ready += 1;
        stats.log.push([i, Math.round(now - S.lastJump), ready ? 0 : -1]);
        if (stats.log.length > 400) stats.log.shift();
      }
    } else if (S.cur && !S.cur.ready && S.cur.late == null && isReady(st)) {
      S.cur.late = Math.round(now - S.cur.at);
      stats.late.push(S.cur.late);
      const last = stats.log[stats.log.length - 1];
      if (last && last[0] === i) last[2] = S.cur.late;
    }
    if (stats.firstMs == null && i >= 0 && isReady(st)) stats.firstMs = Math.round(now - stats.startedAt);
  }

  /** 테스트와 실측 스크립트가 읽을 수 있게 상태를 우리 노드의 속성으로 내보낸다. */
  function publish() {
    const root = S.ui?.root;
    if (!root || !S.stats) return;
    const { shown, ready, late, missed, firstMs, log } = S.stats;
    root.setAttribute(
      'data-mgs-stats',
      JSON.stringify({ video: S.videoId, phase: S.phase, native: S.native, units: S.plan?.units.length || 0, done: S.plan?.doneCount() || 0, shown, ready, late, missed, firstMs, aheadMs: S.plan?.aheadMs(nowMs()) || 0, log }),
    );
  }

  function dropPort() {
    try {
      S.port?.disconnect();
    } catch {}
    S.port = null;
  }

  /**
   * 재생 중에는 프레임마다 자막을 맞춘다. 멈춰 있는 동안에는 돌지 않고, 재생이 시작되면(play) 다시 돈다.
   * 멈춘 동안 화면이 바뀔 일(탐색, 번역 도착, 설정 변경, 안내가 사라짐)은 각자 tick()을 부른다.
   */
  function frame() {
    cancelAnimationFrame(S.raf);
    tick();
    S.raf = S.video && !S.video.paused ? requestAnimationFrame(frame) : 0;
  }

  function onSeek() {
    if (isAd()) return;
    S.cur = null;
    S.lastJump = performance.now();
    tick();
    // 스크러버를 끄는 동안에는 이 이벤트가 연달아 온다. 그때마다 요청하면 보내자마자 끊을 묶음만 쌓이므로 멈춘 자리에서 한 번만 보낸다.
    clearTimeout(S.seekTimer);
    S.seekTimer = setTimeout(afterSeek, C.SEEK_SETTLE_MS);
  }

  function afterSeek() {
    S.seekTimer = 0;
    if (S.phase !== 'active' || !S.plan || isAd()) return;
    const t = nowMs();
    if (S.plan.blocked(t)) {
      // 연달아 건너뛰어서, 지나온 자리의 묶음들이 자리를 다 차지하고 있다. 끊고 지금 자리부터 다시 보낸다.
      dropPort();
      S.plan.requeue();
    }
    S.plan.jump(t);
    pump();
  }

  const onTime = () => {
    tick();
    pump();
  };
  const onPlay = () => {
    frame();
    pump(); // 멈춰 있는 동안 미뤄 둔 앞쪽을 채우기 시작한다
  };
  const onMedia = () => void check(); // 플레이어가 다른 영상을 읽기 시작했다

  // ---------- 켜기 / 끄기 ----------

  function reset() {
    S.gen += 1;
    for (const wake of [...urlWaiters]) wake(null); // 앞 영상의 자막 주소를 기다리던 작업을 깨운다
    cancelAnimationFrame(S.raf);
    S.raf = 0;
    clearTimeout(S.seekTimer);
    S.seekTimer = 0;
    dropPort();
    S.listening?.abort();
    S.listening = null;
    if (S.ui) setStyle(S.ui.box, { display: 'none' }); // 이전 영상의 자막이 남아 있지 않게
    resizeWatch.disconnect();
    classWatch.disconnect();
    clearNote();
    stopPulse();
    S.plan = null;
    S.native = false;
    S.error = null;
    S.failures = 0;
    S.cur = null;
    S.shown = NOTHING_SHOWN;
  }

  function stop() {
    reset();
    hideNative(false);
    S.ui?.root.remove();
    S.ui = null;
    S.phase = 'off';
    S.videoId = '';
    S.retriedFor = ''; // 사용자가 껐다 켜면 재생이 시작될 때의 재시도도 다시 한 번 쓸 수 있다
    S.info = null;
    S.player = null;
    S.video = null;
  }

  async function start(player, info) {
    reset();
    const gen = S.gen;
    S.listening = new AbortController(); // 여기서 video에 거는 리스너는 다음 reset()에서 한꺼번에 떼인다
    const { signal } = S.listening;
    S.player = player;
    S.video = player.querySelector('video');
    S.videoId = info.videoId;
    S.info = info;
    S.phase = 'loading';
    S.stats = { startedAt: performance.now(), firstMs: null, shown: 0, ready: 0, late: [], missed: 0, log: [] };
    S.lastJump = performance.now();
    mountOverlay();
    resizeWatch.observe(player);
    classWatch.observe(player, { attributes: true, attributeFilter: ['class'] });
    publish();
    const idle = (text, ms) => {
      S.phase = 'idle';
      hideNative(false);
      if (text) note(text, ms);
      publish();
    };
    if (!S.video) return idle();
    if (info.live) return idle('실시간 방송의 자막은 아직 번역하지 못합니다.');
    const pick = C.pickTrack(info.tracks, settings.target);
    // 번역할 것이 없는 영상에서는 조용히 있는다. 자막 번역을 켜 둔 채 한국어 영상을 볼 때마다 안내가 뜨면 성가시다.
    if (pick.kind === 'same') return idle();
    if (pick.kind === 'none') return C.isTargetLanguage(info.title || '', settings.target) ? idle() : idle('이 영상에는 자막이 없어서 번역할 수 없습니다.', 4000);
    if (pick.kind === 'translate') void tell({ type: 'yt:warm' }); // 자막을 받는 동안 CLI 프로세스를 미리 띄운다

    let url = null;
    let main = null;
    let source = null;
    for (let attempt = 0; attempt < 2 && !main?.tokens.length; attempt++) {
      url = await captionUrl(info, gen);
      if (gen !== S.gen) return;
      // 대상 언어 자막을 그대로 보여 줄 때는 원문 트랙도 필요하다. 둘은 서로 기다릴 이유가 없다.
      [main, source] = url ? await Promise.all([fetchTrack(pick.track, url), pick.kind === 'native' ? fetchTrack(pick.source, url) : null]) : [null, null];
      if (gen !== S.gen) return;
      if (!main?.tokens.length) captured.delete(info.videoId); // 토큰이 낡았을 수 있다. 버리고 플레이어가 새로 요청하게 한다.
    }
    if (!main?.tokens.length) {
      // 재생 전이라 플레이어가 자막을 받지 않았을 수 있다. 재생이 시작되면 한 번 더 해 본다.
      // 그 재시도도 실패하면 재생이 이어질 때마다 플레이어의 자막을 건드리지 않게, 영상마다 한 번만 한다.
      const again = () => {
        S.retriedFor = info.videoId;
        S.videoId = '';
        void check();
      };
      if (S.retriedFor !== info.videoId) S.video.addEventListener('playing', again, { once: true, signal });
      return idle('YouTube에서 자막을 받지 못했습니다. 자막 번역을 껐다 켜 보세요.');
    }
    S.retriedFor = '';

    let units;
    if (pick.kind === 'native') {
      S.native = true;
      units = C.pairTracks(main, source);
    } else units = C.buildUnits(main);
    S.plan = C.createPlanner(units, settings.target, pick.track.lang);
    S.phase = 'active';
    hideNative(true);
    S.video.addEventListener('timeupdate', onTime, { signal });
    S.video.addEventListener('seeking', onSeek, { signal });
    S.video.addEventListener('ratechange', onTime, { signal });
    S.video.addEventListener('loadstart', onMedia, { signal });
    S.video.addEventListener('play', onPlay, { signal });
    S.lastJump = performance.now();
    publish();
    pump();
    frame();
  }

  let checking = false;
  /** 버튼이 있는지, 영상이 바뀌지 않았는지 본다. YouTube는 페이지를 새로 읽지 않고 영상만 바꾼다. */
  async function check() {
    const player = findPlayer();
    if (!player || !settings) return;
    ensureButton(player);
    if (!settings.ytSubs || checking) return;
    checking = true;
    try {
      const cur = await bridge('id');
      if (!cur?.videoId || !settings.ytSubs) return;
      if (cur.videoId !== S.videoId || player !== S.player) {
        const info = await bridge('info');
        // 끝나길 기다리지 않는다. 광고가 도는 동안 start가 오래 머무는데, 그사이 영상이 또 바뀌면 바로 알아채야 한다.
        if (info?.ready && info.videoId && settings.ytSubs) start(player, info).catch(() => {});
      } else {
        if (S.ui && !S.ui.root.isConnected) {
          mountOverlay();
          tick(); // 멈춰 있는 동안에는 프레임 루프가 돌지 않으니 새 노드에 바로 그린다
        }
        if (S.phase === 'active') hideNative(true);
      }
    } finally {
      checking = false;
    }
  }

  function apply() {
    const player = findPlayer();
    if (player) ensureButton(player);
    if (settings?.ytSubs) void check();
    else if (S.phase !== 'off') stop();
  }

  async function loadSettings() {
    return (await tell({ type: 'yt:hello' }))?.settings || null;
  }

  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area !== 'local' || !changes.settings) return;
    const prev = settings;
    const next = await loadSettings();
    if (!next) return;
    settings = next;
    const retranslate = prev && ['target', 'model', 'effort', 'instructions'].some((k) => prev[k] !== next[k]);
    if (retranslate && S.phase !== 'off') stop(); // 언어나 모델이 바뀌었다. 처음부터 다시 번역한다.
    apply();
    if (S.phase === 'active') tick();
  });

  document.addEventListener(YT.navEvent, () => void check());
  setInterval(() => void check(), 1000);
  loadSettings().then((s) => {
    if (!s) return;
    settings = s;
    apply();
  });
})();
