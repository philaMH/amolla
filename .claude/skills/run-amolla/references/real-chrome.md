# 사용자가 평소 쓰는 Chrome에서 실제 YouTube 자막 확인하기

실제 YouTube의 자막 번역은 자동화되지 않은 브라우저에서만 볼 수 있다. Claude in Chrome 도구(`mcp__claude-in-chrome__*`)로 사용자의 Chrome을 조작한다. 사용자의 계정으로 로그인된 브라우저이고 설정과 시청 기록이 사용자 것이므로, 아래 순서와 뒷정리를 지킨다.

## 할 수 없는 것

- 확장을 올리거나 새로고침할 수 없다. 다른 확장의 페이지(`chrome-extension://…`)와 `chrome://extensions`는 열거나 조작할 수 없다. 확장이 올라가 있지 않으면 사용자에게 올려 달라고 하고, 코드를 고친 뒤라면 팝업 맨 아래의 "확장 새로고침"을 눌러 달라고 한다.
- 연결된 브라우저가 여럿이면 도구가 어느 쪽인지 사용자에게 묻게 한다. 직접 고르지 않는다.

## 사용자에게 미리 알릴 것

- 번역은 사용자의 구독 한도를 쓴다.
- 영상을 재생하므로 시청 기록에 남을 수 있다.
- 페이지를 열면 영상이 소리와 함께 자동 재생될 수 있다. 연 직후에 멈추지만 몇 초는 소리가 난다. `player.mute()`는 페이지를 다시 읽으면 풀려 있었다.

## 순서

1. `tabs_context_mcp`로 탭 묶음을 얻고 새 탭에서 연다. 번역할 것이 있는 영상이어야 한다: 대상 언어(대개 한국어) 자막이 없고 영어 자막이 있는 영상. 예: `https://www.youtube.com/watch?v=NBXu6Z9Fw_M`.
2. 연 직후에 영상을 멈추고 아래의 읽기 도우미를 심는다. 이때의 자막 켜짐 상태, 저장된 설정, 음소거 여부를 적어 둔다.
3. `window.__mgsYtBridge`가 true이고 버튼(`[data-mgs-yt="btn"]`)이 있는지 본다. 없으면 이 Chrome에 확장이 올라가 있지 않은 것이다. 거기서 멈추고 사용자에게 알린다.
4. 버튼을 눌러 켠다. `find`로 "자막 번역 (amolla)" 버튼을 찾아 누른다. 컨트롤 막대가 숨어 있으면 먼저 플레이어 위에 마우스를 올린다.
5. 새 코드인지 확인한다. 영상을 멈춘 채 15초쯤 두고 `done`을 두세 번 읽는다. 새 코드는 지금 자리의 첫 묶음(3~5줄)에서 멈춘다. `done`이 계속 늘면 새로고침 전의 코드다. 그대로 두면 3분 앞까지 번역하며 한도를 쓰므로 바로 끄고, 사용자에게 "확장 새로고침"을 부탁한 뒤 탭을 다시 열어 2번부터 한다.
6. 볼 것을 본다.
   - 멈춘 동안의 번역 범위: `done`이 늘지 않는다.
   - 재생: 음소거한 뒤 재생하고, 0.2초마다 상태를 적어 자막이 말에 맞춰 바뀌는지, `missed`가 0인지 본다.
   - 탐색: 40ms 간격으로 `currentTime`을 서너 번 옮기고 마지막 자리에서 멈춘다. 그 자리의 줄만 번역되고(`done`이 3 안팎 늘어난다) 지나친 자리는 번역되지 않아야 한다.
   - 플레이어 설정: 자막 켜짐 상태와 `yt-player-caption-persistence`가 켜기 전과 같아야 한다. 번역 자막이 떠 있는 동안 YouTube 자막 창은 숨겨져 있다.
   - 스크린샷을 찍어 자막이 영상 위에 어떻게 보이는지 확인한다.
7. 뒷정리. 처음에 꺼져 있었으면 버튼을 다시 눌러 끈다(켜 둔 채 두면 사용자의 다음 영상에서도 번역이 돈다). 음소거를 처음 상태로 돌리고, 영상을 멈추고, 심은 전역을 지우고, 연 탭을 닫는다.

## 읽기 도우미

`javascript_tool`로 한 번 심어 두고 `window.__amollaRead()`로 읽는다. 확장의 내부 상태는 격리된 월드에 있어서 페이지에서 보이지 않는다. 확장이 DOM에 내보낸 값만 읽는다.

```js
const p = document.getElementById('movie_player');
document.querySelector('video').pause();
window.__amollaBefore = { sticky: localStorage.getItem('yt-player-caption-persistence'), captionsOn: p.isSubtitlesOn(), muted: p.isMuted() };
window.__amollaRead = () => {
  const root = document.querySelector('[data-mgs-yt="subs"]');
  const box = root?.querySelector('[data-mgs-yt="box"]');
  const st = root ? JSON.parse(root.getAttribute('data-mgs-stats') || 'null') : null;
  const v = document.querySelector('video');
  const cw = document.querySelector('.ytp-caption-window-container');
  return {
    pressed: document.querySelector('[data-mgs-yt="btn"]')?.getAttribute('aria-pressed') ?? null,
    phase: st?.phase ?? null, // loading | active | idle
    units: st?.units ?? null, // 문장 단위로 다시 끊은 줄 수
    done: st?.done ?? null, // 번역됐거나 번역할 필요가 없는 줄 수
    aheadSec: st ? Math.round(st.aheadMs / 1000) : null,
    late: st?.late ?? null,
    missed: st?.missed ?? null,
    state: box?.getAttribute('data-state') ?? null, // done | pending | same | failed | note
    src: root?.querySelector('[data-mgs-yt="src"]')?.textContent ?? null,
    tgt: root?.querySelector('[data-mgs-yt="tgt"]')?.textContent ?? null,
    captionsOn: document.getElementById('movie_player').isSubtitlesOn(),
    stickySame: localStorage.getItem('yt-player-caption-persistence') === window.__amollaBefore.sticky,
    nativeHidden: cw ? getComputedStyle(cw).display === 'none' : null,
    paused: v.paused,
    t: Math.round(v.currentTime * 10) / 10,
  };
};
({ bridge: Boolean(window.__mgsYtBridge), button: Boolean(document.querySelector('[data-mgs-yt="btn"]')), ...window.__amollaBefore });
```

`src`가 비어 있고 `tgt`만 있으면 사용자의 설정이 "번역만"이다. 오류가 아니다.

`phase`가 `idle`이고 `state`가 `note`면 `tgt`에 안내 문구가 들어 있다. "자막을 받지 못했습니다"가 실제 Chrome에서 나오면 확장 쪽 문제이니 `yt-subs.js`의 `loadCaptionUrl`부터 본다.
