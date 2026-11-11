---
name: run-amolla
description: "amolla 확장을 실제 Chrome에 올려 띄우고 사용자가 하듯 조작해 확인한다(페이지 번역, 팝업, 캐시, YouTube 자막). '크롬 띄워서 테스트해 줘', '실제로 돌려 봐', '확장 실행해서 확인', '스크린샷 찍어 줘', run/launch/smoke-test the extension 같은 요청이 오거나, extension/ 또는 host/ 를 고친 뒤 실제 동작을 확인해야 할 때 이 스킬을 쓴다. 단위 테스트와 E2E가 통과했더라도 사용자가 브라우저에서 확인하길 바라면 이 스킬을 쓴다. 실제 YouTube 자막 확인(사용자가 평소 쓰는 Chrome이 필요하다)도 여기서 다룬다."
---

# amolla를 실제로 띄워 확인하기

`npm test`와 `npm run test:e2e`는 정해 둔 시나리오가 통과하는지만 본다. 이 스킬은 확장을 올린 Chrome을 띄워 사용자가 겪는 화면을 직접 본다. 번역문이 실제로 읽을 만한지, 팝업이 무엇을 보여 주는지, 자막이 영상 위에 어떻게 뜨는지는 여기서만 확인된다.

## 무엇을 돌릴지 고르기

먼저 무엇이 바뀌었는지 본다(`git status`, `git diff`). 바뀐 곳에 따라 돌릴 것이 정해진다.

| 확인할 것 | 방법 | 구독 한도 |
|---|---|---|
| 페이지 번역, 팝업, 캐시, 자막(가짜 플레이어) | `scripts/drive.mjs` | `--host claude`일 때만 쓴다 |
| 실제 YouTube에서 플레이어를 알아보는지 | `scripts/drive-youtube.mjs` | 쓰지 않는다 |
| 실제 YouTube에서 자막이 번역돼 뜨는지 | 사용자가 평소 쓰는 Chrome (`references/real-chrome.md`) | 쓴다 |

- 대부분의 변경은 `drive.mjs` 하나로 본다.
- 요청이 YouTube를 말하거나 `extension/yt-*.js`를 고쳤으면 `drive-youtube.mjs`도 같이 돌린다. 한도를 쓰지 않는다.
- 셋째는 사용자의 브라우저와 구독 한도를 쓰므로, 사용자가 실제 YouTube 확인을 바랄 때만 한다.

## 준비

저장소 루트에서 실행한다. 브라우저와 네이티브 호스트 등록은 `test/e2e/harness.mjs`가 임시 프로필(`test/.profile/`)에 해 주므로 사용자의 브라우저 설정은 바뀌지 않는다. 도는 동안 `host/.generated/`에 임시 실행 스크립트를 하나 만들고 끝나면 지운다.

- `npm install`이 돼 있어야 한다(`playwright-core`).
- 하네스는 Playwright의 Chrome for Testing을 쓰고 `~/Library/Caches/ms-playwright`에서 찾는다. 없으면 `npx playwright-core install chromium`으로 받거나 `AMOLLA_CHROMIUM`에 실행 파일 경로를 준다.
- `--host claude`는 `claude` CLI가 구독 계정으로 로그인돼 있어야 한다(`claude auth status`).

두 스크립트에 함께 통하는 것:

- `HEADED=1`을 주면 창이 보인다. 사용자가 "띄워서" 보자고 했으면 붙인다. 없으면 헤드리스로 돈다.
- `--out <폴더>`에 스크린샷을 둔다. 주지 않으면 시스템 임시 폴더에 만들고 경로를 찍는다.
- 확인한 항목을 `PASS`/`FAIL`로 찍고, 하나라도 실패하면 종료 코드 1로 끝난다.

## 페이지 번역, 팝업, 캐시, 자막

```sh
node .claude/skills/run-amolla/scripts/drive.mjs                          # 가짜 번역기
node .claude/skills/run-amolla/scripts/drive.mjs --host claude            # 실제 번역
HEADED=1 node .claude/skills/run-amolla/scripts/drive.mjs --only youtube --out <폴더>
```

도는 범위는 정적인 기사 한 장(`test/fixtures/article.html`)과 가짜 플레이어의 사람 자막 영상 하나(`manual1`)다. 켜기, 번역 삽입, 팝업, 끄기, 캐시 재방문, 자막의 멈춤·재생·탐색·끄기를 차례로 본다. `--only page` 또는 `--only youtube`로 한쪽만 돌릴 수 있다.

- `--host fake`(기본값)는 원문 앞에 `[가]`(자막은 `[자]`)를 붙여 돌려준다. 배관이 이어져 있는지 보는 데 충분하다. 확장의 DOM 처리, 캐시, 팝업, 자막 타이밍을 고쳤을 때는 이것으로 본다. 끝에 "호출" 수가 찍히지만 호스트를 부른 횟수일 뿐이고 구독 한도는 쓰지 않는다.
- `--host claude`는 실제로 번역한다. 프롬프트, 호스트, 프로세스 풀을 고쳤거나 번역문 자체를 봐야 할 때, 또는 사용자가 실제 번역을 보고 싶어 할 때 쓴다. 전체를 한 번 돌리면 호출 8회 안팎이 구독 한도에서 나간다. 끝에 찍히는 사용량을 보고에 넣는다.

### 결과를 읽는 법

`PASS`만 보고 끝내지 않는다. 스크립트가 남긴 스크린샷을 Read로 열어 본다. 빈 화면이나 깨진 배치는 항목 검사로는 잡히지 않는다. 정상일 때 보이는 모습은 이렇다.

- `page-translated.png`: 번역문이 원문 문단 바로 아래에 붙어 있고, 링크와 굵은 글씨, 인라인 코드가 번역문 안에 살아 있다. 바이라인이나 표 머리처럼 짧거나 한 줄로 흐르는 요소는 번역이 아래가 아니라 옆에 붙는다(`content.js`의 `modeFor`가 일부러 그렇게 고른다).
- `popup.png`: 맨 위 버튼이 초록 바탕에 "번역 끄기"이고, 아래쪽에 호스트 연결 상태 줄이 있다.
- `youtube-paused.png`, `youtube-played.png`: 영상 아래쪽에 원문(작게)과 번역(크게)이 두 줄로 떠 있고, 컨트롤의 자막 버튼 앞에 "가" 버튼이 있다.

`FAIL`이 나오면 그 줄의 `→` 뒤에 실제 값이 있다. 중간에 멈췄으면 호스트 로그의 마지막 줄들이 같이 찍힌다. 로그가 비어 있으면 호스트 프로세스가 뜨지 않은 것이고, `translate failed auth`면 `claude` 로그인이 풀린 것이다.

## 스크립트가 다루지 않는 것을 볼 때

나중에 내용이 붙는 페이지(`test/fixtures/dynamic.html`), 여러 경우를 섞어 둔 페이지(`mixed.html`), 자동 생성 자막(`asr1`)이나 긴 영상(`long1`) 같은 다른 가짜 영상, 실제 사이트는 `drive.mjs`가 돌지 않는다. 고친 부분이 그쪽이면 같은 하네스로 직접 조작한다. `scripts/drive.mjs`를 읽고 본으로 삼아 스크래치 폴더에 짧은 스크립트를 쓴다. 저장소의 테스트를 고치는 일과는 다르다.

`test/e2e/harness.mjs`에서 주로 쓰는 것(쓰임새는 `drive.mjs`에 그대로 있다):

- `launch({ host })`: 확장을 올린 브라우저 `b`. `host`는 `fake`, `claude`, `none`(호스트 미설치 상황). 끝나면 `b.close()`.
- `b.open(url)`은 페이지를 열고 콘솔 오류를 `page.problems`에 모은다. `b.toggle(page)`는 단축키와 같은 경로로 켜고 끈다. `b.popup(page)`는 그 탭을 가리키는 팝업을 탭으로 연다.
- `b.settings(patch)`, `b.usage()`, `b.hostLog()`, `b.tabId(page)`, `b.inWorker(fn, arg)`(서비스 워커 안에서 실행).
- `serveFixtures()`는 `test/fixtures`를 127.0.0.1로 서빙한다(`srv.url('article.html')`, 끝나면 `srv.close()`). `fakeYouTube(context)`는 `www.youtube.com`을 가짜 플레이어로 돌린다.
- `wraps(page)`, `settle(page, { min, timeout })`, `subs(page)`는 번역 래퍼와 자막의 상태를 읽고 기다린다.

페이지에서 직접 읽을 수 있는 표식:

- 페이지 번역: `[data-mgs="t"]`가 번역 래퍼이고 `data-mgs-state`가 `pending`, `partial`, `draft`, `done`으로 바뀐다.
- 자막: `[data-mgs-yt="btn"]`(플레이어의 버튼, `aria-pressed`), `[data-mgs-yt="subs"]`(오버레이), 그 안의 `src`, `tgt`. 오버레이의 `data-mgs-stats`에 `phase`, `units`, `done`, `aheadMs`, `late`, `missed`가 JSON으로 들어 있다.

기다릴 때 주의할 점이 하나 있다. 화면 밖 문단은 번역이 오기 전에는 래퍼가 없다. 실제 claude에서는 묶음마다 몇 초씩 차이가 나서, 래퍼가 모두 `done`인 순간에도 아직 오는 묶음이 있을 수 있다. 콘텐츠 스크립트에 `{ type: 'query' }`를 보내 `counts.pending`이 0인지 본다(`drive.mjs`의 `allBack`).

## 실제 YouTube에서 플레이어를 알아보는지

```sh
node .claude/skills/run-amolla/scripts/drive-youtube.mjs [--video <영상 id>] [--out <폴더>]
```

확장을 올린 테스트용 Chrome으로 실제 YouTube 영상 페이지를 연다. 자동화된 Chrome에는 YouTube가 자막 본문을 0바이트로 보낸다. 플레이어 자신의 자막 요청도 그렇고 YouTube 자막도 뜨지 않는다. 그래서 여기서 볼 수 있는 것은 자막을 받기 전까지다. 확장이 기대는 플레이어 메서드와 선택자가 그대로인지, 버튼이 들어가는지, 자막을 받지 못했을 때 안내하고 플레이어 설정을 원래대로 두는지를 본다. YouTube가 내부 구조를 바꿨을 때 가장 먼저 여기서 드러난다.

"자막 응답이 모두 0바이트"라는 해석이 찍히면 예상된 결과다. `real-youtube.png`에는 영상 아래쪽에 "YouTube에서 자막을 받지 못했습니다" 안내가 떠 있으면 된다. 컨트롤 막대가 숨어 있어 버튼은 안 보일 수 있다.

자동화 표시를 숨겨 이 제한을 돌아가지 않는다. YouTube가 자동화된 클라이언트를 가려내는 것을 우회하는 일이고, 프로젝트 문서의 한계 목록(README 또는 `docs/limitations.md`)에도 하지 않기로 적혀 있다.

## 실제 YouTube에서 자막이 번역돼 뜨는지

사용자가 평소 쓰는 Chrome에서만 볼 수 있다. Claude in Chrome 도구가 필요하고, 사용자의 계정과 브라우저에서 도는 일이라 지켜야 할 것이 있다. 시작하기 전에 `references/real-chrome.md`를 읽는다. 사용자가 구독 한도를 쓰지 말라고 했거나 실제 YouTube를 말하지 않았으면 하지 않고, 보고에 보지 않았다고 적는다.

## 보고

무엇을 어떤 방식으로 돌렸는지(가짜 번역기인지 실제 claude인지, 창을 띄웠는지), `PASS`/`FAIL`, 실제 번역을 썼다면 사용량, 스크린샷을 둔 곳을 적는다. 확인하지 못한 것도 적는다. 스크립트가 돌지 않는 경로를 고친 것이었다면 그 경로는 보지 않았다고 쓴다.
