# Chrome 웹 스토어 제출 자료

대시보드의 각 칸에 붙여 넣을 내용이다. 칸 이름은 2026-11 기준 대시보드 문서에서 확인한 것이고, 화면에서 이름이 다르면 그 화면을 따른다.

## 패키지

```sh
node scripts/build-store.mjs     # dist/amolla-<버전>.zip
```

- zip에는 `key`가 없다. 대시보드에서 "새 항목"으로 처음 올리면 스토어가 ID를 정한다.
- 처음 올린 뒤(게시하지 않은 상태로도 된다) 그 ID를 `host/install.mjs`의 `STORE_EXTENSION_ID`에 적고, `v` 태그를 올려 설치 파일을 릴리스에 다시 올린다. 그 전에 게시하면 스토어에서 설치한 확장을 amolla Helper가 거부한다.
- 개발용 manifest의 `key`는 그대로 둔다. 저장소에서 올린 개발용 확장과 스토어 확장이 서로 다른 ID로 함께 돌고, 호스트는 둘 다 허용한다.

## 스토어 등록정보 (Store listing)

**이름**: amolla

**요약** (manifest의 description, 132자 이하):
구독 중인 Claude, ChatGPT, Gemini로 웹 페이지와 YouTube 자막을 번역한다. 원문 아래에 번역을 붙이고 링크와 서식을 그대로 살린다.

**카테고리**: 생산성 (Productivity)

**언어**: 한국어

**설명**:

```
이미 구독 중인 LLM 서비스로 웹 페이지와 YouTube 자막을 번역합니다. API 키를 따로 발급받지 않아도 되고, 번역에 드는 사용량은 그 서비스의 구독 한도에서 차감됩니다.

■ 이런 확장입니다
• 번역문을 원문 문단 바로 아래에 붙입니다. 링크, 굵은 글씨, 인라인 코드가 번역문에서도 그대로 살아 있습니다.
• 화면에 보이는 문단부터 번역하고, 스크롤하면 이어서 번역합니다.
• ⌥A(Linux에서는 Alt+A)로 켜고 끕니다. 끄면 페이지가 원래 모습으로 돌아옵니다.
• YouTube에서는 원문과 번역 자막을 영상 위에 함께 띄우고, 재생 위치보다 앞서 번역해 둡니다.
• 같은 문단은 다시 번역하지 않도록 브라우저에 캐시합니다.

■ 시작하기 전에 꼭 읽어 주세요
번역은 이 컴퓨터에서 도는 작은 프로그램(로컬 호스트)이 맡습니다. 확장만 설치해서는 번역되지 않고, 처음 한 번 아래 준비가 필요합니다. 설치하면 안내 페이지가 열립니다.

• macOS: 안내 페이지에서 amolla Helper 앱을 내려받아 한 번 엽니다. Node.js 같은 다른 프로그램은 필요 없습니다. Apple 개발자 서명을 받지 않은 오픈소스 앱이라 처음 한 번 시스템 설정 > 개인정보 보호 및 보안에서 "그래도 열기"로 허용해야 합니다.
• Windows: 안내 페이지에서 amolla Helper(amolla-helper-windows-x64.exe)를 내려받아 한 번 실행합니다. 코드 서명을 받지 않은 프로그램이라 "Windows의 PC 보호" 창이 뜨면 "추가 정보" > "실행"을 눌러야 합니다. 
• Linux: 안내 페이지의 명령 한 줄을 터미널에 붙여 넣습니다. Node.js는 필요 없습니다.

그다음 쓸 서비스를 연결합니다.
• ChatGPT Plus·Pro: 팝업의 "Continue with ChatGPT". 따로 설치할 것이 없습니다.
• Claude Pro·Max: Claude Code를 설치하고 로그인합니다.
• Gemini: Antigravity CLI를 설치하고 Google 계정으로 로그인합니다. 다른 프로그램에서 Antigravity CLI를 호출하다 Antigravity 접근이 정지됐다는 신고가 있습니다.

로그인은 늘 그 회사의 화면에서 합니다. amolla는 비밀번호나 토큰을 보지 않습니다.

■ 개인정보
amolla 개발자에게는 아무 데이터도 가지 않습니다. 번역할 문단은 사용자가 고른 서비스로만, 사용자 본인의 계정으로 보냅니다. 자세한 내용은 개인정보처리방침에 있습니다.

amolla는 Anthropic, OpenAI, Google과 관계없는 독립 프로젝트입니다. Claude, ChatGPT, Gemini는 각 회사의 상표입니다.

소스 코드와 문제 신고: https://github.com/philaMH/amolla
```

**스크린샷** (1280x800, 1~5장. `docs/store/screenshots/`):

1. `1-page.png`: 영어 기사 아래에 한국어 번역이 붙은 화면 (실제 Claude 번역)
2. `2-welcome.png`: 설치 직후 열리는 안내 페이지, amolla Helper가 연결된 상태
3. `3-popup.png`: 번역된 기사 위에 팝업을 연 화면. 기사 화면과 팝업을 따로 찍어 합친 그림이고, 팝업 맨 아래 줄이 잘려 있다. 실제 브라우저에서 다시 찍으면 더 좋다
4. YouTube 자막: 아직 없음. 자동화된 Chrome에는 YouTube가 자막을 보내지 않으므로 평소 쓰는 브라우저에서 직접 찍는다

**아이콘**: `extension/icons/128.png`

## 개인정보 보호 (Privacy practices)

**단일 목적 (Single purpose)**:
사용자가 고른 웹 페이지와 YouTube 자막을, 사용자가 이미 구독 중인 LLM 서비스로 번역해 원문 옆에 보여 준다.

**권한별 사유**:

| 권한 | 사유 |
|---|---|
| `nativeMessaging` | 번역은 사용자 컴퓨터에 설치한 로컬 호스트(amolla-host)가 사용자의 Claude Code CLI, Antigravity CLI 또는 ChatGPT 계정으로 요청한다. 확장과 그 호스트가 주고받는 유일한 통로다. 확장은 다른 네이티브 프로그램과 통신하지 않는다. |
| `storage` | 번역 언어, 고른 서비스와 모델, "열 때마다 번역"으로 정한 사이트 목록, 날짜별 사용량 집계를 브라우저에 저장한다. 동기화하지 않는다. |
| 콘텐츠 스크립트 `<all_urls>` (호스트 권한 사유 칸) | 사용자가 어느 사이트에서든 단축키나 팝업으로 번역을 켤 수 있어야 하고, "열 때마다 번역"으로 정한 사이트는 열자마자 번역해야 한다. 번역을 켜지 않은 페이지에서는 페이지 내용을 읽어 보내지 않는다. iframe 안의 본문(문서 뷰어, 임베드 기사)도 번역하려고 all_frames를 쓴다. `activeTab`만으로는 자동 번역 사이트와 페이지 안 이동 후 유지를 할 수 없다. |
| 콘텐츠 스크립트 `https://*.youtube.com/*` (MAIN world) | YouTube 플레이어가 받은 자막 트랙 정보와 재생 시간을 읽어 번역 자막을 맞춰 띄운다. 페이지의 플레이어 객체는 MAIN world에서만 보인다. 영상이나 자막을 내려받지 않는다. |

**원격 코드**: 아니요, 원격 코드를 사용하지 않습니다. (모든 JS는 패키지 안에 있고, `eval`과 원격 스크립트가 없다. `scripts/build-store.mjs`가 확인한다.)

**데이터 사용 공개**: 수집하는 항목에 체크

| 항목 | 체크 | 이유 |
|---|---|---|
| Website content (웹사이트 콘텐츠) | 예 | 번역을 켠 페이지의 문단 텍스트와 YouTube 자막을 번역 서비스로 보낸다 |
| Personally identifiable information | 아니요 | |
| Health information | 아니요 | |
| Financial and payment information | 아니요 | |
| Authentication information | 아니요 | 확장은 로그인 정보를 다루지 않는다. ChatGPT 토큰은 로컬 호스트가 사용자 컴퓨터에 저장하며 확장으로 오지 않는다 |
| Personal communications | 아니요 | |
| Location | 아니요 | |
| Web history | 아니요 | 사이트 이름은 사용자가 직접 고른 자동 번역 목록에만 저장한다 |
| User activity | 아니요 | |

웹 메일이나 메신저 페이지에서 사용자가 직접 번역을 켜면 그 내용도 번역 서비스로 간다. 이걸 "Personal communications"로 봐야 하는지는 심사 기준이 분명하지 않다. 보수적으로 가려면 이것도 체크하고 설명에 같은 조건을 적는다.

**인증 체크박스 3개**: 모두 체크 (판매·이전 금지, 단일 목적 외 사용 금지, 신용도 판단 금지에 해당한다. 개인정보처리방침에 같은 내용이 있다).

**개인정보처리방침 URL**: `docs/store/privacy-policy.md`를 공개 URL에 올린다. 예: 저장소를 공개한 뒤 GitHub Pages 또는 저장소의 파일 링크. 같은 내용이 확장 안의 `privacy.html`에도 있다.

## 심사 담당자 안내 (Test instructions 칸이 있으면)

```
This extension needs a small local helper (native messaging host) because translation runs through the user's own Claude Code CLI or ChatGPT account, not through our servers.

To test:
1. Install the extension. A welcome page opens with the steps for your operating system.
2. macOS: click "amolla Helper 내려받기", open the disk image and open "amolla Helper". It is an unsigned open-source app, so allow it once in System Settings > Privacy & Security > "Open Anyway", then open it again.
   Windows: click "amolla Helper 내려받기" and run the downloaded .exe. On the SmartScreen prompt choose "More info" > "Run anyway".
   Linux (also works on macOS, without the approval step): run the one-line command shown on the welcome page: curl -fsSL https://github.com/philaMH/amolla/releases/latest/download/install.sh | sh
3. The welcome page turns green ("연결됨").
4. Click the toolbar icon, choose "ChatGPT" under 서비스, and click "Continue with ChatGPT" (Plus or Pro plan), or use Claude if Claude Code is installed and signed in.
5. Open any English page and press Alt+A (Option+A on macOS).

Without step 2, the popup shows the install command instead of failing silently.
```

## 개발자 계정 (한 번만)

- 등록비 1회 (2026-11 기준 US$5로 알려져 있으나 공식 문서에 금액이 없어 대시보드에서 확인)
- 2단계 인증 필수
- 연락 이메일 인증 필수
- Trader / Non-trader 선언 (EU DSA). Trader로 선언하면 이름, 전화번호, 주소가 등록정보에 공개된다. 수익이 없는 개인 오픈소스라면 Non-trader에 해당할 가능성이 크다.

## 심사에서 걸릴 수 있는 것

| 위반 코드 | 내용 | 대비 |
|---|---|---|
| Yellow Magnesium (기능이 동작하지 않음) | 심사자가 호스트 없이 써 보면 고장으로 볼 수 있다 | 설명 맨 위의 준비 안내, 설치 직후 안내 페이지, 팝업의 설치 명령, 심사 안내 |
| Yellow Potassium (최소 기능 미달) | 기능이 확장 밖에 있다고 볼 수 있다 | DOM 처리, 자막 동기화, 캐시가 모두 확장 안에 있다는 점을 단일 목적과 설명에 드러낸다 |
| Purple Potassium (과도한 권한) | `<all_urls>` 콘텐츠 스크립트 | 위 사유. 반려되면 `activeTab` + `scripting`으로 바꾸고 자동 번역 사이트만 선택적 호스트 권한으로 받는 구조를 검토한다 |
| Purple Lithium (데이터 고지) | 페이지 텍스트를 외부로 보냄 | Website content 체크, 방침에 받는 곳 명시 |

`<all_urls>`가 있어 정밀 심사로 갈 가능성이 높다. 문서상 보통 며칠, 길면 몇 주가 걸린다.
