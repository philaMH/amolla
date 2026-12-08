---
name: run-amolla
description: "amolla 확장 프로그램을 실제 Chrome에 로드해 실행하고, 실제 사용자와 동일한 방식으로 조작해 동작을 검증한다(웹 페이지 번역, 팝업, 캐시, YouTube 자막). '크롬 띄워서 테스트해 줘', '실제로 돌려 봐', '확장 실행해서 확인', '스크린샷 찍어 줘', run/launch/smoke-test the extension 같은 요청이 오거나, extension/ 또는 host/ 코드를 수정한 뒤 실제 동작을 확인해야 할 때 사용한다. 단위 테스트와 E2E 테스트가 통과했더라도 사용자가 브라우저에서 직접 확인하길 원하면 이 스킬을 사용한다. 사용자가 평소 쓰는 Chrome에서 실제 YouTube 자막을 확인하는 절차도 여기서 다룬다."
---

# amolla 실제 브라우저 검증 가이드

`npm test`와 `npm run test:e2e`는 미리 정의된 시나리오의 통과 여부만 검증한다. 이 스킬은 확장 프로그램을 로드한 Chrome을 직접 실행해 사용자에게 실제로 보이는 화면을 확인하는 데 사용한다. 번역문이 자연스럽게 읽히는지, 팝업 상태가 올바르게 표시되는지, 자막이 영상 위에 깔끔하게 배치되는지는 이 과정을 통해서만 확인할 수 있다.

## 실행할 검증 스크립트 선택

먼저 `git status`와 `git diff`로 변경된 영역을 확인하고, 수정 범위에 맞는 검증 방법을 선택한다.

| 확인할 항목 | 실행 방법 | 구독 한도 소모 |
|---|---|---|
| 웹 페이지 번역, 팝업, 캐시, 자막(모의 플레이어) | `scripts/drive.mjs` | `--host claude` 지정 시에만 소모 |
| 실제 YouTube에서 플레이어 구조 인식 여부 | `scripts/drive-youtube.mjs` | 소모 안 함 |
| 실제 YouTube에서 자막 번역 표시 여부 | 사용자가 평소 쓰는 Chrome (`references/real-chrome.md`) | 소모함 |

- 대부분의 변경 사항은 `drive.mjs`로 확인한다.
- 요청에 YouTube 관련 내용이 포함되어 있거나 `extension/yt-*.js`를 수정했다면 `drive-youtube.mjs`도 함께 실행한다. 구독 한도는 소모하지 않는다.
- 세 번째 항목은 사용자의 개인 브라우저와 구독 한도를 사용하므로, 사용자가 실제 YouTube 검증을 명시적으로 요청한 경우에만 수행한다.

## 사전 준비

모든 명령은 저장소 루트에서 실행한다. `test/e2e/harness.mjs`가 `test/.profile/`에 임시 브라우저 프로필을 만들고 네이티브 호스트를 자동으로 등록하므로 사용자의 기존 브라우저 설정은 바뀌지 않는다. 실행 중에는 `host/.generated/`에 임시 실행 스크립트를 생성했다가 종료 시 삭제한다.

- `npm install`로 `playwright-core`가 설치되어 있어야 한다.
- 테스트 하네스는 Playwright의 Chrome for Testing을 `~/Library/Caches/ms-playwright`에서 탐색한다. 설치되어 있지 않다면 `npx playwright-core install chromium`으로 설치하거나 `AMOLLA_CHROMIUM` 환경 변수에 실행 파일 경로를 지정한다.
- `--host claude` 옵션을 쓰려면 `claude` CLI가 구독 계정으로 로그인되어 있어야 한다(`claude auth status`로 확인).

두 스크립트에 공통으로 적용되는 옵션은 다음과 같다.

- `HEADED=1`: 브라우저 창을 화면에 표시한다. 사용자가 "띄워서" 확인하자고 요청하면 이 환경 변수를 붙이고, 별도 요청이 없으면 헤드리스 모드로 실행한다.
- `--out <폴더>`: 스크린샷을 저장할 디렉터리를 지정한다. 생략하면 시스템 임시 디렉터리에 저장한 뒤 경로를 출력한다.

두 스크립트 모두 확인한 각 항목을 `PASS` 또는 `FAIL`로 출력하며, 하나라도 실패하면 종료 코드 `1`을 반환한다.

## 웹 페이지 번역, 팝업, 캐시, 자막 검증

```sh
node .claude/skills/run-amolla/scripts/drive.mjs                          # 모의 번역기
node .claude/skills/run-amolla/scripts/drive.mjs --host claude            # 실제 번역
HEADED=1 node .claude/skills/run-amolla/scripts/drive.mjs --only youtube --out <폴더>
```

검증 대상은 정적 기사 페이지(`test/fixtures/article.html`)와 모의 플레이어의 수동 자막 영상(`manual1`)이다. 번역 켜기, 번역문 삽입, 팝업 상태, 번역 끄기, 캐시된 페이지 재방문, 자막 일시 정지·재생·탐색·끄기를 순서대로 점검한다. `--only page` 또는 `--only youtube` 옵션으로 한쪽만 선택해 실행할 수 있다.

- `--host fake`(기본값): 원문 앞에 `[가]`(자막은 `[자]`)를 붙여 반환한다. 전체 연동 흐름이 정상적으로 동작하는지 확인하기에 충분하므로 DOM 처리, 캐시, 팝업, 자막 타이밍을 수정했을 때 사용한다. 종료 시 호출 횟수가 출력되지만 이는 로컬 호스트 호출 수일 뿐 구독 한도는 소모하지 않는다.
- `--host claude`: 실제 Claude CLI로 번역한다. 프롬프트, 호스트, 프로세스 풀을 수정했거나 번역 결과물 자체를 확인해야 할 때, 또는 사용자가 실제 번역을 보고 싶어 할 때 사용한다. 전체 시나리오를 한 번 실행하면 구독 한도에서 약 8회의 호출이 차감되므로, 종료 시 출력되는 사용량을 보고서에 함께 기록한다.

### 결과 해석 방법

`PASS` 출력만 보고 검증을 마치지 않는다. 스크립트가 저장한 스크린샷을 `Read` 도구로 직접 열어 확인한다. 빈 화면이나 깨진 레이아웃은 자동 항목 검사만으로 잡히지 않는다. 정상 동작 시 각 스크린샷의 모습은 다음과 같다.

- `page-translated.png`: 번역문이 원문 문단 바로 아래에 표시되며, 링크·굵은 글씨·인라인 코드가 번역문 안에 그대로 유지되어 있다. 바이라인이나 표 헤더처럼 짧거나 한 줄로 이어지는 요소는 번역문이 아래가 아닌 옆에 표시된다(`content.js`의 `modeFor`에서 의도한 배치다).
- `popup.png`: 최상단 버튼이 초록색 바탕에 "번역 끄기"로 표시되고, 하단에 호스트 연결 상태 줄이 보인다.
- `youtube-paused.png`, `youtube-played.png`: 영상 하단에 원문(작게)과 번역문(크게)이 두 줄로 표시되며, 컨트롤 바의 자막 버튼 왼쪽에 "가" 버튼이 보인다.

`FAIL`이 출력된 항목은 `→` 뒤에 실제 측정값이 표시된다. 중간에 멈춘 경우에는 호스트 로그의 마지막 몇 줄도 함께 출력된다. 로그가 비어 있으면 호스트 프로세스 자체가 시작되지 않은 것이고, `translate failed auth`가 기록되어 있으면 `claude` 로그인이 만료된 상태다.

## 기본 스크립트 범위 외 항목 확인

동적으로 콘텐츠가 추가되는 페이지(`test/fixtures/dynamic.html`), 복합 케이스 페이지(`mixed.html`), 자동 생성 자막(`asr1`)이나 긴 영상(`long1`) 같은 다른 모의 영상, 실제 외부 사이트는 `drive.mjs`의 기본 실행 범위에 포함되지 않는다. 수정한 내용이 이 영역에 해당하면 동일한 하네스로 직접 검증한다. `scripts/drive.mjs`를 참고해 스크래치 디렉터리에 짧은 일회성 스크립트를 작성해 실행하며, 저장소의 정규 테스트 파일은 건드리지 않는다.

`test/e2e/harness.mjs`에서 주로 사용하는 도우미 함수는 다음과 같다(사용 예시는 `drive.mjs`에서 확인할 수 있다).

- `launch({ host })`: 확장 프로그램을 로드한 브라우저 인스턴스 `b`를 반환한다. `host`에는 `fake`, `claude`, `none`(호스트 미설치 상태) 중 하나를 지정하며, 종료 시 `b.close()`를 호출한다.
- `b.open(url)`: 페이지를 열고 콘솔 오류를 `page.problems`에 수집한다. `b.toggle(page)`는 단축키와 동일한 경로로 번역을 켜고 끄며, `b.popup(page)`는 해당 탭을 대상으로 한 팝업을 새 탭으로 연다.
- `b.settings(patch)`, `b.usage()`, `b.hostLog()`, `b.tabId(page)`, `b.inWorker(fn, arg)`: 각각 설정 변경, 사용량·호스트 로그·탭 ID 조회, 서비스 워커 컨텍스트에서의 함수 실행에 사용한다.
- `serveFixtures()`: `test/fixtures`를 `127.0.0.1`에서 서빙한다(`srv.url('article.html')`로 주소를 얻고, 종료 시 `srv.close()` 호출). `fakeYouTube(context)`는 `www.youtube.com` 요청을 모의 플레이어로 대체한다.
- `wraps(page)`, `settle(page, { min, timeout })`, `subs(page)`: 번역 래퍼와 자막 오버레이의 상태를 읽고 완료를 대기한다.

페이지 DOM에서 직접 확인할 수 있는 속성은 다음과 같다.

- 페이지 번역: `[data-mgs="t"]`가 번역 래퍼이며, `data-mgs-state` 속성이 `pending`, `partial`, `draft`, `done` 순으로 전환된다.
- 자막: `[data-mgs-yt="btn"]`(플레이어 버튼, `aria-pressed` 속성), `[data-mgs-yt="subs"]`(오버레이 컨테이너) 및 내부의 `src`, `tgt` 요소를 확인한다. 오버레이의 `data-mgs-stats` 속성에는 `phase`, `units`, `done`, `aheadMs`, `late`, `missed` 값이 JSON 형식으로 담겨 있다.

완료 대기 시 한 가지 주의할 점이 있다. 화면 밖 문단은 번역 결과가 도착하기 전까지 래퍼가 생성되지 않는다. 실제 `claude` 환경에서는 배치마다 응답 시간에 몇 초씩 차이가 나므로, 현재 생성된 래퍼가 모두 `done` 상태더라도 아직 응답을 기다리는 배치가 남아 있을 수 있다. 따라서 콘텐츠 스크립트에 `{ type: 'query' }` 메시지를 보내 `counts.pending`이 `0`인지 함께 확인한다(`drive.mjs`의 `allBack` 참고).

## 실제 YouTube 플레이어 인식 확인

```sh
node .claude/skills/run-amolla/scripts/drive-youtube.mjs [--video <영상 id>] [--out <폴더>]
```

확장 프로그램을 로드한 테스트용 Chrome으로 실제 YouTube 영상 페이지를 연다. 자동화된 Chrome에서는 YouTube가 자막 본문을 0바이트로 반환하며, 플레이어 자체의 자막 요청에 대한 응답도 마찬가지로 비어 있어 YouTube 기본 자막 역시 표시되지 않는다. 따라서 이 스크립트로 확인할 수 있는 범위는 자막 본문을 받기 직전까지다. 확장 프로그램 동작에 필요한 플레이어 메서드와 선택자가 그대로 유지되는지, "가" 버튼이 정상적으로 삽입되는지, 자막 수신 실패 시 안내 문구를 띄우고 플레이어 설정을 원래대로 복원하는지를 검증한다. YouTube가 내부 구조를 변경하면 이 단계에서 가장 먼저 문제가 드러난다.

"자막 응답이 모두 0바이트"라는 해석이 출력되면 예상된 결과다. `real-youtube.png` 스크린샷에서 영상 하단에 "YouTube에서 자막을 받지 못했습니다" 안내 문구가 표시되어 있으면 정상이다. 컨트롤 바가 자동으로 숨겨져 "가" 버튼은 화면에 보이지 않을 수 있다.

자동화 탐지 표시를 숨겨 이 제한을 우회하지 않는다. YouTube의 자동화 클라이언트 판별을 회피하는 행위에 해당하며, 프로젝트의 한계 문서(README 및 `docs/limitations.md`)에도 이 방식을 쓰지 않는다고 명시되어 있다.

## 실제 YouTube 자막 번역 확인

실제 YouTube 영상에서 자막이 번역되어 표시되는 모습은 사용자가 평소 쓰는 Chrome에서만 확인할 수 있다. Claude in Chrome 도구가 필요하며 사용자의 개인 계정과 브라우저에서 실행하는 작업이므로 정해진 절차를 따라야 한다. 실행하기 전에 반드시 `references/real-chrome.md`를 읽는다. 사용자가 구독 한도를 쓰지 말라고 했거나 실제 YouTube 확인을 요청하지 않았다면 수행하지 않으며, 보고서에 확인하지 않았다고 명시한다.

## 결과 보고

보고서에는 실행한 방식(모의 번역기 또는 실제 `claude` 사용 여부, 창 표시 여부), 항목별 `PASS`/`FAIL` 결과, 실제 번역을 실행한 경우 사용량, 스크린샷 저장 경로를 기록한다. 확인하지 못한 항목도 빠짐없이 명시한다. 기본 스크립트가 다루지 않는 경로를 수정하고도 별도로 검증하지 않았다면, 해당 경로는 검증하지 않았다고 적는다.
