// 테스트용 가짜 YouTube 플레이어. 확장이 기대는 것만 흉내 낸다:
// #movie_player의 공개 메서드, 토큰(pot)이 붙은 자막 요청, 자막 창, 컨트롤 막대, 페이지를 새로 읽지 않는 영상 전환.
(() => {
  const VIDEOS = {
    manual1: { title: 'How a river shapes its valley', author: 'Field Notes', seconds: 120, tracks: [['en', ''], ['en', 'asr']] },
    asr1: { title: 'Lacing a bicycle wheel', author: 'Workshop Hours', seconds: 120, tracks: [['en', 'asr']] },
    hasko: { title: 'Three facts about tides', author: 'Field Notes', seconds: 60, tracks: [['en', ''], ['ko', ''], ['en', 'asr']] },
    nocaps: { title: 'A walk with no words', author: 'Quiet Channel', seconds: 30, tracks: [] },
    nocapsko: { title: '말 없이 걷는 영상', author: '조용한 채널', seconds: 30, tracks: [] },
    korean: { title: '한국어로 말하는 영상', author: '조용한 채널', seconds: 30, tracks: [['ko', 'asr']] },
    long1: { title: 'A very long talk', author: 'Lecture Hall', seconds: 400, tracks: [['en', '']] },
    flaky: { title: 'A video whose captions fail at first', author: 'Field Notes', seconds: 60, tracks: [['en', '']] },
    stubborn: { title: 'A video whose captions fail for a while', author: 'Field Notes', seconds: 60, tracks: [['en', '']] },
    // 자동 더빙된 영상: 더빙 언어마다 자동 생성 트랙이 있고, 원어(영어)는 목록의 맨 앞이 아니다
    dubbed: { title: 'A talk dubbed into many languages', author: 'Workshop Hours', seconds: 120, tracks: [['nl', 'asr', 'dub'], ['en', 'asr'], ['ko', 'asr', 'dub']], primary: 1 },
  };
  const PERSIST = 'yt-player-caption-persistence';
  const player = document.getElementById('movie_player');
  const video = player.querySelector('video');
  const capWindow = player.querySelector('.ytp-caption-window-container');
  const ccButton = player.querySelector('.ytp-subtitles-button');
  let id = '';
  let on = false;
  window.__captionRequests = 0;

  function silentWav(seconds) {
    const rate = 8000;
    const n = rate * seconds;
    const buf = new ArrayBuffer(44 + n);
    const v = new DataView(buf);
    const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
    str(0, 'RIFF');
    v.setUint32(4, 36 + n, true);
    str(8, 'WAVE');
    str(12, 'fmt ');
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true);
    v.setUint16(22, 1, true);
    v.setUint32(24, rate, true);
    v.setUint32(28, rate, true);
    v.setUint16(32, 1, true);
    v.setUint16(34, 8, true);
    str(36, 'data');
    v.setUint32(40, n, true);
    new Uint8Array(buf, 44).fill(128);
    return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
  }

  const meta = () => VIDEOS[id] || { title: '', author: '', seconds: 10, tracks: [] };
  const trackUrl = ([lang, kind, dub]) => `https://www.youtube.com/api/timedtext?v=${id}&lang=${lang}${kind ? '&kind=asr' : ''}${dub ? '&variant=timing-optimized' : ''}&signature=TESTSIG`;
  // 실제 응답처럼 오디오 트랙마다 "기본 자막"의 번호를 적는다. 더빙된 오디오도 원어 자막을 가리킨다.
  const audioTracks = () => (meta().primary == null ? undefined : meta().tracks.map((t) => ({ audioTrackId: `${t[0]}.${t[2] ? 10 : 4}`, defaultCaptionTrackIndex: meta().primary })));

  function loadCaptions() {
    const first = meta().tracks[0];
    if (!first) return;
    window.__captionRequests += 1;
    const xhr = new XMLHttpRequest();
    // 실제 플레이어처럼 트랙 주소에 토큰과 클라이언트 정보를 붙여 요청한다.
    xhr.open('GET', `${trackUrl(first)}&potc=1&pot=TESTPOT&fmt=json3&c=WEB&cver=2.0`);
    xhr.onload = () => {
      if (!on) return;
      capWindow.innerHTML = '<div class="caption-window"><span class="ytp-caption-segment">native caption</span></div>';
    };
    xhr.send();
  }

  function setCaptions(next) {
    on = next;
    localStorage.setItem(PERSIST, JSON.stringify({ data: String(on) }));
    ccButton.setAttribute('aria-pressed', String(on));
    if (on) loadCaptions();
    else capWindow.innerHTML = '';
  }

  Object.assign(player, {
    getPlayerResponse: () => ({
      videoDetails: { videoId: id, title: meta().title, author: meta().author },
      captions: meta().tracks.length
        ? { playerCaptionsTracklistRenderer: { captionTracks: meta().tracks.map((t) => ({ languageCode: t[0], kind: t[1] || undefined, baseUrl: trackUrl(t) })), audioTracks: audioTracks(), defaultAudioTrackIndex: meta().primary } }
        : undefined,
    }),
    getVideoData: () => ({ video_id: id, title: meta().title, author: meta().author, isLive: false }),
    isSubtitlesOn: () => on,
    toggleSubtitlesOn: () => setCaptions(true),
    toggleSubtitles: () => setCaptions(!on),
    getSubtitlesUserSettings: () => window.__captionStyle || { background: '#080808', backgroundOpacity: 0.75, color: '#fff', textOpacity: 1, fontSizeIncrement: 0 },
  });
  ccButton.addEventListener('click', () => setCaptions(!on));

  function load(next, { autoplay }) {
    id = next;
    document.title = `${meta().title} - YouTube`;
    document.getElementById('video-title').textContent = meta().title;
    capWindow.innerHTML = '';
    video.muted = true;
    video.src = silentWav(meta().seconds);
    if (autoplay) video.play().catch(() => {});
    if (on && !lazy) loadCaptions();
  }

  // 테스트가 부르는 조작
  window.gotoVideo = (next) => {
    history.pushState(null, '', `/watch?v=${next}`);
    load(next, { autoplay: !video.paused });
    document.dispatchEvent(new CustomEvent('yt-navigate-finish'));
  };
  window.setAd = (showing) => player.classList.toggle('ad-showing', showing);
  window.setAutohide = (hidden) => player.classList.toggle('ytp-autohide', hidden);

  const params = new URLSearchParams(location.search);
  const lazy = params.get('lazy') === '1'; // 자막은 켜져 있지만 요청은 확장이 보기 전에 이미 지나간 상황
  try {
    on = params.get('cc') === '1' || JSON.parse(localStorage.getItem(PERSIST) || '{}').data === 'true';
  } catch {}
  ccButton.setAttribute('aria-pressed', String(on));
  if (params.get('ad') === '1') window.setAd(true); // 본 영상 앞에 광고가 도는 상황
  load(params.get('v') || location.pathname.split('/').pop(), { autoplay: params.get('paused') !== '1' });
})();
