# Chrome 웹 스토어 제출 자료

Chrome 웹 스토어 개발자 대시보드의 각 항목에 입력할 제출 자료입니다. 항목 이름은 2026-11 기준 대시보드 문서를 바탕으로 작성했으며, 실제 화면과 다르면 화면 표기를 따릅니다.

## 패키지 빌드

```sh
node scripts/build-store.mjs     # dist/amolla-<버전>.zip 생성
```

- 스토어용 zip 패키지에는 `key` 필드를 포함하지 않습니다. 대시보드에서 "새 항목"으로 최초 업로드하면 스토어가 확장 프로그램 ID를 자동으로 부여합니다.
- 최초 업로드 후(게시하지 않은 상태여도 됩니다) 부여받은 ID를 `host/install.mjs`의 `STORE_EXTENSION_ID`에 기록하고, `v` 태그를 푸시해 설치 파일을 릴리스에 다시 올려야 합니다. 이 과정을 건너뛰고 게시하면 스토어에서 설치한 확장 프로그램의 요청을 amolla Helper가 거부합니다.
- 개발용 `manifest.json`의 `key` 필드는 그대로 유지합니다. 저장소에서 직접 로드한 개발용 확장 프로그램과 스토어 버전은 서로 다른 ID로 함께 동작하며, 호스트는 두 ID를 모두 허용합니다.

## 스토어 등록정보 (Store listing)

**이름**: amolla

**요약** (`manifest.json`의 `description`, 132자 이하):
구독 중인 Claude, ChatGPT, Gemini로 웹 페이지와 YouTube 자막을 번역합니다. 원문 아래에 번역을 표시하며 링크와 서식을 그대로 유지합니다.

**카테고리**: 생산성 (Productivity)

**언어**: 한국어

**설명**:

```
이미 구독 중인 LLM 서비스로 웹 페이지와 YouTube 자막을 번역합니다. 별도의 API 키를 발급받지 않아도 되며, 번역 사용량은 해당 서비스의 구독 한도에서 차감됩니다.

■ 주요 특징
• 번역문을 원문 문단 바로 아래에 표시합니다. 링크, 굵은 글씨, 인라인 코드 같은 서식도 그대로 유지됩니다.
• 화면에 보이는 문단부터 우선 번역하고, 스크롤하면 나머지 문단을 이어서 번역합니다.
• ⌥A(Linux에서는 Alt+A) 단축키로 번역을 간편하게 켜고 끌 수 있습니다. 끄면 페이지가 원래 상태로 돌아옵니다.
• YouTube에서는 원문과 번역 자막을 영상 위에 함께 표시하며, 앞으로 재생될 구간을 미리 번역해 둡니다.
• 한 번 번역한 문단은 브라우저에 캐시해 중복 번역을 줄입니다.

■ 시작 전 필수 준비
번역은 사용자 컴퓨터에서 실행되는 작은 프로그램(로컬 호스트)이 처리합니다. 확장 프로그램만 설치해서는 동작하지 않으며, 처음 한 번 아래 준비 과정이 필요합니다. 설치 직후 안내 페이지가 자동으로 열립니다.

• macOS: 안내 페이지에서 amolla Helper 앱을 내려받아 한 번 실행합니다. Node.js 같은 별도 프로그램은 필요하지 않습니다. Apple 개발자 서명이 없는 오픈소스 앱이므로 처음 한 번은 시스템 설정 > 개인정보 보호 및 보안에서 "그래도 열기"로 허용해야 합니다.
• Windows: 안내 페이지에서 amolla Helper(amolla-helper-windows-x64.exe)를 내려받아 한 번 실행합니다. 코드 서명이 없는 프로그램이므로 "Windows의 PC 보호" 창이 나타나면 "추가 정보" > "실행"을 눌러야 합니다.
• Linux: 안내 페이지의 명령어 한 줄을 터미널에 붙여 넣어 실행합니다. Node.js는 필요하지 않습니다.

호스트 설치를 마친 뒤 사용할 서비스를 연결합니다.
• ChatGPT Plus·Pro: 팝업에서 "Continue with ChatGPT"를 클릭합니다. 별도 도구를 설치할 필요가 없습니다.
• Claude Pro·Max: Claude Code를 설치하고 로그인합니다.
• Gemini: Antigravity CLI를 설치하고 Google 계정으로 로그인합니다. 다른 프로그램에서 Antigravity CLI를 호출하다가 Antigravity 접근이 정지되었다는 신고가 있습니다.

로그인은 항상 각 서비스의 공식 화면에서 이루어집니다. amolla는 비밀번호나 인증 토큰을 확인하거나 수집하지 않습니다.

■ 개인정보 보호
amolla 개발자는 사용자의 어떠한 데이터도 수집하지 않습니다. 번역할 문단은 본인 계정을 통해 직접 선택한 서비스로만 전송됩니다. 자세한 내용은 개인정보처리방침에서 확인할 수 있습니다.

amolla는 Anthropic, OpenAI, Google과 무관한 독립 오픈소스 프로젝트입니다. Claude, ChatGPT, Gemini는 각 회사의 상표입니다.

소스 코드 및 문제 제보: https://github.com/philaMH/amolla
```

**스크린샷** (`1280x800`, 1~5장, `docs/store/screenshots/`):

1. `1-page.png`: 영어 기사 원문 아래에 한국어 번역이 표시된 화면 (실제 Claude 번역)
2. `2-welcome.png`: 설치 직후 열리는 안내 페이지에서 amolla Helper가 연결된 화면
3. `3-popup.png`: 번역된 기사 화면 위에 팝업을 띄운 화면. 기사 화면과 팝업을 따로 촬영해 합성한 이미지이며 팝업 맨 아래 줄이 잘려 있으므로, 실제 브라우저에서 다시 촬영하는 편이 좋습니다.
4. YouTube 자막 화면: 미준비. 자동화된 Chrome에서는 YouTube가 자막을 반환하지 않으므로 평소 사용하는 브라우저에서 직접 촬영해야 합니다.

**아이콘**: `extension/icons/128.png`

## 개인정보 보호 (Privacy practices)

**단일 목적 (Single purpose)**:
사용자가 선택한 웹 페이지와 YouTube 자막을 이미 구독 중인 LLM 서비스로 번역해 원문과 함께 표시합니다.

**권한별 사유**:

| 권한 | 사용 사유 |
|---|---|
| `nativeMessaging` | 사용자 컴퓨터에 설치된 로컬 호스트(`amolla-host`)로 번역 요청을 전달하기 위해 사용합니다. 로컬 호스트는 이 요청을 사용자의 Claude Code CLI, Antigravity CLI 또는 ChatGPT 계정으로 처리합니다. 확장 프로그램과 로컬 호스트 간 통신을 위한 유일한 경로이며, 다른 네이티브 프로그램과는 통신하지 않습니다. |
| `storage` | 번역 언어, 선택한 서비스와 모델, "이 사이트는 열 때마다 번역" 사이트 목록, 날짜별 사용량 집계를 브라우저 로컬 저장소에 보관하기 위해 사용합니다. 다른 기기와 동기화하지 않습니다. |
| 콘텐츠 스크립트 `<all_urls>` (호스트 권한 사유) | 사용자가 어느 사이트에서나 단축키 또는 팝업으로 번역을 켤 수 있어야 하고, "이 사이트는 열 때마다 번역"으로 지정한 사이트는 페이지가 열리자마자 번역을 시작해야 합니다. 번역을 켜지 않은 페이지에서는 내용을 읽거나 외부로 전송하지 않습니다. iframe 내부 본문(문서 뷰어, 임베드 기사 등)도 번역하기 위해 `all_frames`를 사용합니다. `activeTab` 권한만으로는 자동 번역 사이트를 지원하거나, 같은 사이트 안에서 페이지를 이동한 뒤에도 번역을 유지할 수 없습니다. |
| 콘텐츠 스크립트 `https://*.youtube.com/*` (`MAIN` world) | YouTube 플레이어가 수신한 자막 트랙 정보와 현재 재생 시간을 읽어 번역 자막을 동기화해 표시하기 위해 사용합니다. 페이지의 플레이어 객체에는 `MAIN` world에서만 접근할 수 있으며, 영상이나 자막 파일을 별도로 내려받지 않습니다. |

**원격 코드**: 아니요, 원격 코드를 사용하지 않습니다. 모든 JavaScript 파일은 패키지 내부에 포함되어 있으며 `eval`이나 원격 스크립트를 사용하지 않습니다. 이 항목은 `scripts/build-store.mjs`에서 자동으로 검증합니다.

**데이터 사용 공개**: 해당하는 항목에 체크합니다.

| 항목 | 체크 여부 | 사유 |
|---|---|---|
| Website content (웹사이트 콘텐츠) | 예 | 번역을 켠 페이지의 문단 텍스트와 YouTube 자막을 사용자가 선택한 번역 서비스로 전송합니다. |
| Personally identifiable information | 아니요 | — |
| Health information | 아니요 | — |
| Financial and payment information | 아니요 | — |
| Authentication information | 아니요 | 확장 프로그램은 로그인 정보를 다루지 않습니다. ChatGPT 토큰은 로컬 호스트가 사용자 컴퓨터에 직접 저장하며 확장 프로그램으로 전달하지 않습니다. |
| Personal communications | 아니요 | — |
| Location | 아니요 | — |
| Web history | 아니요 | 사용자가 직접 지정한 자동 번역 사이트의 도메인만 저장합니다. |
| User activity | 아니요 | — |

웹 메일이나 메신저 페이지에서 사용자가 직접 번역을 켜면 해당 내용도 번역 서비스로 전송됩니다. 이를 "Personal communications" 수집으로 보아야 하는지는 심사 기준이 명확하지 않으므로, 보수적으로 대응하려면 이 항목도 체크하고 설명에 동일한 조건을 명시합니다.

**인증 체크박스 3개**: 모두 체크합니다. 판매·이전 금지, 단일 목적 외 사용 금지, 신용도 평가 금지 항목에 해당하며 개인정보처리방침에도 동일한 내용이 명시되어 있습니다.

**개인정보처리방침 URL**: `docs/store/privacy-policy.md`를 공개 URL로 게시해 입력합니다. 예를 들어 저장소를 공개한 뒤 GitHub Pages 주소나 저장소 파일 링크를 사용할 수 있으며, 동일한 내용이 확장 프로그램 내부의 `privacy.html`에도 포함되어 있습니다.

## 심사 담당자 안내 (`Test instructions` 항목)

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

## 개발자 계정 등록 (최초 1회)

- 등록비 1회 납부 (2026-11 기준 US$5로 알려져 있으나 공식 문서에 금액이 명시되어 있지 않으므로 대시보드에서 직접 확인합니다.)
- 2단계 인증 설정 (필수)
- 연락처 이메일 인증 완료 (필수)
- EU DSA에 따른 Trader / Non-trader 선언 (Trader로 선언하면 이름, 전화번호, 주소가 스토어 등록정보에 공개됩니다. 수익이 없는 개인 오픈소스 프로젝트라면 Non-trader에 해당할 가능성이 높습니다.)

## 심사 반려 가능 항목 및 대응

| 위반 코드 | 사유 | 대응 방안 |
|---|---|---|
| Yellow Magnesium (기능 미동작) | 심사자가 로컬 호스트를 설치하지 않은 상태로 테스트해 고장으로 오인할 수 있습니다. | 설명 상단의 사전 준비 안내, 설치 직후 열리는 안내 페이지, 팝업의 설치 명령 표시, 심사 담당자 안내로 보완합니다. |
| Yellow Potassium (최소 기능 미달) | 핵심 기능이 확장 프로그램 외부에 있다고 판단할 수 있습니다. | DOM 처리, 자막 동기화, 번역 캐시가 모두 확장 프로그램 내부에서 동작한다는 점을 단일 목적과 설명에 명시합니다. |
| Purple Potassium (과도한 권한) | `<all_urls>` 콘텐츠 스크립트 권한이 과도하다고 판단할 수 있습니다. | 위 권한 사유를 제출합니다. 반려될 경우 `activeTab`과 `scripting` 조합으로 전환하고, 자동 번역 사이트만 선택적 호스트 권한으로 요청하는 구조를 검토합니다. |
| Purple Lithium (데이터 고지 미흡) | 페이지 텍스트를 외부 서비스로 전송하는 점을 문제 삼을 수 있습니다. | Website content 항목을 체크하고, 개인정보처리방침에 데이터 전송 대상을 명확히 기재합니다. |

`<all_urls>` 권한이 포함되어 있어 정밀 심사 대상으로 분류될 가능성이 높습니다. 공식 문서 기준으로 심사는 보통 며칠, 길면 몇 주가 소요됩니다.
