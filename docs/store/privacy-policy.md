# amolla 개인정보처리방침

최종 수정: 2026-12-08

amolla는 사용자가 이미 구독 중인 LLM 서비스(Claude, ChatGPT, Gemini)로 웹 페이지와 YouTube 자막을 번역하는 브라우저 확장이다. 이 문서는 amolla가 어떤 데이터를 다루고 어디로 보내는지 설명한다.

## 요약

- amolla 개발자는 어떤 데이터도 받지 않는다. 개발자가 운영하는 서버가 없다.
- 번역할 문단은 사용자가 고른 LLM 서비스로만 간다. 사용자 컴퓨터의 로컬 호스트를 거쳐, 사용자 본인의 계정으로 보낸다.
- 번역 캐시와 설정은 사용자 브라우저와 컴퓨터에만 저장된다.
- 데이터를 팔거나 광고에 쓰지 않는다.

## 다루는 데이터

### 웹사이트 콘텐츠

사용자가 번역을 켠 페이지(직접 켰거나 "이 사이트는 열 때마다 번역"으로 정해 둔 사이트)의 문단 텍스트를 읽는다. 링크와 서식을 되살리는 데 필요한 표식도 함께 읽는다. YouTube에서 자막 번역을 켜면 그 영상의 자막을 읽는다.

번역을 켜지 않은 페이지에서는 콘텐츠 스크립트가 로드되기만 하고, 페이지 내용을 어디에도 보내지 않는다.

### 어디로 가는가

읽은 텍스트는 Chrome의 네이티브 메시징으로 같은 컴퓨터의 로컬 호스트 프로그램(`amolla-host`)에 전달된다. 로컬 호스트는 사용자가 고른 서비스에 번역을 요청한다.

| 서비스 | 경로 | 그 서비스의 정책 |
|---|---|---|
| Claude | 사용자 컴퓨터의 Claude Code CLI를 통해 Anthropic으로 | https://www.anthropic.com/legal/privacy |
| ChatGPT | OpenAI API로 직접(Sign in with ChatGPT), 또는 Codex CLI를 통해 | https://openai.com/policies/privacy-policy |
| Gemini | 사용자 컴퓨터의 Antigravity CLI를 통해 Google로 | https://antigravity.google/privacy |

Antigravity CLI는 대화 기록을 사용자 컴퓨터(`~/.gemini/antigravity-cli/conversations`)에 남긴다. amolla는 번역이 끝나면 그 호출의 기록을 지운다.

ChatGPT 요청은 `store: false`로 보낸다. 각 서비스가 데이터를 어떻게 보관하고 학습에 쓰는지는 그 서비스의 정책과 사용자의 계정 설정을 따른다.

### 로그인 정보

amolla 확장은 어떤 서비스의 비밀번호나 토큰도 보지 않는다. 로그인은 늘 그 회사의 화면에서 한다.

- Claude, Codex, Antigravity의 로그인 정보는 각 CLI가 자기 방식으로 보관한다. amolla는 읽지 않는다.
- ChatGPT를 "Continue with ChatGPT"로 연결하면 로컬 호스트가 OpenAI가 발급한 토큰을 사용자 컴퓨터의 사용자 설정 폴더(macOS와 Linux는 `~/.config/amolla/`, Windows는 `%APPDATA%\amolla\`)에 저장한다. macOS와 Linux에서는 소유자만 읽을 수 있게(0600) 저장한다. 팝업의 "연결 해제"를 누르면 OpenAI에 토큰 폐기를 요청하고 파일에서 지운다.

### 브라우저에 저장하는 것

- 설정: 번역 언어, 고른 서비스와 모델, 자동 번역할 사이트 이름 목록 (`chrome.storage.local`)
- 사용량 집계: 날짜별 호출 수와 토큰 수 (`chrome.storage.local`)
- 번역 캐시: 원문 해시와 번역문, 최대 6만 개 (IndexedDB). 같은 문단을 다시 번역하지 않으려고 둔다. 팝업의 "번역 캐시 비우기"로 지운다.

이 데이터는 동기화하지 않고 어디에도 보내지 않는다. 확장을 지우면 함께 지워진다.

## 하지 않는 것

- 방문 기록, 입력한 양식, 개인 메시지를 모으지 않는다.
- 분석 도구나 추적 코드를 쓰지 않는다.
- 데이터를 제3자에게 팔거나 넘기지 않는다. 번역을 위해 사용자가 고른 서비스로 보내는 것만 예외다.
- 사용자 데이터를 신용도 판단이나 대출 목적에 쓰지 않는다.

amolla의 사용자 데이터 사용은 Chrome 웹 스토어 사용자 데이터 정책(제한적 사용 요건 포함)을 따른다.

## 문의

저장소의 이슈 트래커로 연락한다: https://github.com/philaMH/amolla/issues
