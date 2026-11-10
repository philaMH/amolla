// YouTube 페이지의 메인 월드에서 도는 작은 다리. 플레이어 API(#movie_player의 메서드)는 확장의 격리된
// 월드에서 보이지 않아서, 여기서 대신 읽어 문자열로 돌려준다.
// 페이지의 함수나 프로토타입은 바꾸지 않는다. 요청이 올 때만 플레이어의 공개 메서드를 부른다.
(() => {
  'use strict';
  if (window.__mgsYtBridge) return;
  window.__mgsYtBridge = true;

  const player = () => {
    const p = document.getElementById('movie_player');
    return p && typeof p.getPlayerResponse === 'function' ? p : null;
  };
  const text = (v) => (typeof v === 'string' ? v : '');
  const videoData = (p) => (typeof p.getVideoData === 'function' && p.getVideoData()) || {};

  const ops = {
    /** 지금 영상의 id. 영상이 바뀌었는지 자주 물어보므로 가볍게 둔다. */
    id() {
      const p = player();
      if (!p) return { videoId: '' };
      return { videoId: text(p.getPlayerResponse()?.videoDetails?.videoId) || text(videoData(p).video_id) };
    },
    /** 지금 영상과 자막 트랙 목록 */
    info() {
      const p = player();
      if (!p) return { ready: false };
      const pr = p.getPlayerResponse() || {};
      const vd = videoData(p);
      const details = pr.videoDetails || {};
      const tracklist = pr.captions?.playerCaptionsTracklistRenderer || {};
      const list = tracklist.captionTracks || [];
      // 오디오 트랙마다 "기본 자막"이 적혀 있다. 자동 더빙된 영상에서 원어 자막을 가리는 데 쓴다.
      const audio = Array.isArray(tracklist.audioTracks) ? tracklist.audioTracks : [];
      const primary = (audio[tracklist.defaultAudioTrackIndex] || audio[0])?.defaultCaptionTrackIndex;
      let style = null;
      try {
        style = typeof p.getSubtitlesUserSettings === 'function' ? p.getSubtitlesUserSettings() : null;
      } catch {}
      return {
        ready: true,
        videoId: text(details.videoId) || text(vd.video_id),
        title: text(details.title) || text(vd.title),
        author: text(details.author) || text(vd.author),
        live: Boolean(vd.isLive || details.isLive),
        tracks: list.map((t, i) => ({ lang: text(t.languageCode), kind: t.kind === 'asr' ? 'asr' : '', url: text(t.baseUrl), primary: i === primary })),
        style: style && {
          color: text(style.color),
          background: text(style.background),
          backgroundOpacity: Number(style.backgroundOpacity),
          textOpacity: Number(style.textOpacity),
          fontSizeIncrement: Number(style.fontSizeIncrement) || 0,
        },
      };
    },
    /**
     * 플레이어의 자막을 켜거나 끈다. 이미 그 상태면 아무것도 하지 않는다. reload면 자막 요청이 새로 나가도록 껐다 켠다.
     * 켜고 끌 때마다 YouTube가 "자막 켜 둠" 설정을 저장하므로, 부른 쪽이 was를 보고 원래대로 돌려놓는다.
     */
    captions({ on, reload } = {}) {
      const p = player();
      if (!p || typeof p.isSubtitlesOn !== 'function') return { ok: false };
      const was = Boolean(p.isSubtitlesOn());
      if (reload) {
        if (was) p.toggleSubtitles?.();
        p.toggleSubtitlesOn?.();
      } else if (on === true && !was) p.toggleSubtitlesOn?.();
      else if (on === false && was) p.toggleSubtitles?.();
      return { ok: true, was };
    },
  };

  document.addEventListener('mgs-yt-req', (e) => {
    let msg;
    try {
      msg = JSON.parse(e.detail);
    } catch {
      return;
    }
    let result = null;
    try {
      result = ops[msg?.op]?.(msg.args) ?? null;
    } catch {}
    document.dispatchEvent(new CustomEvent('mgs-yt-res', { detail: JSON.stringify({ id: msg?.id, result }) }));
  });
})();
