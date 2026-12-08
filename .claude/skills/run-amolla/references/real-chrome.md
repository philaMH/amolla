# 사용자가 평소 쓰는 Chrome에서 실제 YouTube 자막 확인하기

실제 YouTube의 자막 번역은 자동화되지 않은 일반 브라우저에서만 확인할 수 있다. Claude in Chrome 도구(`mcp__claude-in-chrome__*`)로 사용자의 Chrome을 조작하되, 개인 계정으로 로그인된 브라우저이며 설정 변경이나 시청 기록이 그대로 남으므로 아래 절차와 마무리 정리를 반드시 지킨다.

## 제한 사항

- 확장 프로그램을 직접 로드하거나 새로고침할 수 없다. 다른 확장 프로그램 페이지(`chrome-extension://…`)와 `chrome://extensions`는 열거나 조작할 수 없다. 따라서 확장 프로그램이 로드되어 있지 않으면 로드해 달라고, 코드를 수정한 뒤라면 팝업 하단의 "확장 새로고침" 버튼을 눌러 달라고 사용자에게 요청한다.
- 연결된 브라우저가 여러 개인 경우 도구가 사용자에게 대상을 묻도록 두고 직접 선택하지 않는다.

## 사용자에게 사전에 알릴 사항

- 실제 번역이 실행되므로 사용자의 구독 한도가 소모된다.
- 영상을 재생하므로 시청 기록에 남을 수 있다.
- 페이지를 열면 영상이 소리와 함께 자동 재생될 수 있다. 연 직후 일시 정지하지만 몇 초간 소리가 날 수 있으며, `player.mute()` 상태는 페이지를 새로고침하면 해제된다.

## 진행 절차

1. `tabs_context_mcp`로 탭 컨텍스트를 가져온 뒤 새 탭에서 영상을 연다. 번역이 필요한 영상, 즉 대상 언어(보통 한국어) 자막은 없고 영어 자막이 있는 영상을 선택한다(예: `https://www.youtube.com/watch?v=NBXu6Z9Fw_M`).
2. 페이지가 열리자마자 영상을 일시 정지하고 아래의 읽기 도우미 스크립트를 주입한다. 이때의 자막 켜짐 여부, 저장된 자막 설정, 음소거 상태를 기록해 둔다.
3. `window.__mgsYtBridge`가 `true`이고 버튼(`[data-mgs-yt="btn"]`)이 있는지 확인한다. 없다면 이 Chrome에 확장 프로그램이 로드되어 있지 않은 것이므로 즉시 중단하고 사용자에게 알린다.
4. `find` 도구로 "자막 번역 (amolla)" 버튼을 찾아 클릭해 기능을 켠다. 컨트롤 바가 숨겨져 있으면 먼저 플레이어 위에 마우스를 올려 표시한다.
5. 최신 코드가 반영되었는지 확인한다. 영상을 일시 정지한 상태로 15초가량 두고 `done` 값을 두세 번 읽어 본다. 최신 코드는 현재 재생 위치의 첫 배치(3~5줄)만 번역하고 멈춘다. `done`이 계속 증가하면 새로고침 이전 코드가 실행 중인 것이다. 3분 이후 구간까지 번역하며 한도를 소모하기 전에 자막 번역을 즉시 끄고, 사용자에게 "확장 새로고침"을 요청한 뒤 탭을 다시 열어 2번부터 진행한다.
6. 다음 항목을 차례로 점검한다.
   - **일시 정지 중 번역 범위**: `done` 값이 더 이상 늘어나지 않는지 확인한다.
   - **재생 동기화**: 영상을 음소거한 뒤 재생하고, 0.2초 간격으로 상태를 기록해 자막이 발화에 맞춰 바뀌는지, `missed`가 `0`인지 확인한다.
   - **탐색(시크) 처리**: 40ms 간격으로 `currentTime`을 서너 번 변경한 뒤 마지막 위치에서 멈춘다. 최종 위치의 자막 줄만 번역되고(`done`이 3줄 안팎 증가) 중간에 건너뛴 구간은 번역되지 않아야 한다.
   - **플레이어 설정 보존**: 자막 켜짐 여부와 `yt-player-caption-persistence` 값이 번역을 켜기 전과 동일해야 하며, 번역 자막이 표시되는 동안 YouTube 기본 자막 창은 숨겨져 있어야 한다.
   - **화면 확인**: 스크린샷을 촬영해 자막이 영상 위에 깔끔하게 배치되는지 확인한다.
7. **마무리 정리**: 처음에 자막 번역이 꺼져 있었다면 버튼을 다시 눌러 끈다(켜 둔 채 종료하면 사용자가 다음 영상을 볼 때도 번역이 계속 실행된다). 음소거 상태를 원래대로 복원하고 영상을 일시 정지한 뒤, 주입한 전역 변수를 삭제하고 테스트용으로 연 탭을 닫는다.

## 읽기 도우미 스크립트

`javascript_tool`로 한 번 주입해 두고 `window.__amollaRead()`를 호출해 상태를 읽는다. 확장 프로그램의 내부 상태는 격리된 실행 환경(isolated world)에 있어 페이지 컨텍스트에서 직접 읽을 수 없으므로, 확장 프로그램이 DOM에 노출한 값만 조회한다.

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
    units: st?.units ?? null, // 문장 단위로 재구성한 줄 수
    done: st?.done ?? null, // 번역 완료 또는 번역이 필요 없는 줄 수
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

`src`가 비어 있고 `tgt`에만 텍스트가 있다면 사용자의 표시 설정이 "번역만"으로 되어 있는 상태이므로 오류가 아니다.

`phase`가 `idle`이고 `state`가 `note`이면 `tgt`에 안내 문구가 들어 있다. 실제 Chrome에서 "자막을 받지 못했습니다"가 표시된다면 확장 프로그램 쪽 문제이므로 `yt-subs.js`의 `loadCaptionUrl`부터 점검한다.
