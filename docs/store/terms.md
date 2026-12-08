# 구독을 서드파티 확장에서 쓰는 것에 대한 각 회사 약관 (2026-11-12 조사, Gemini는 2026-12-08에 다시 조사)

인용은 원문 그대로 두었다. 조사할 때 직접 열어 보지 못한 문서는 "확인 못 함"으로 표시했다. 법률 자문이 아니다. 공개 배포 전에 각 회사의 최신 문서를 다시 확인한다.

## Claude (Anthropic): 회색, 허용 쪽

https://code.claude.com/docs/en/legal-and-compliance

> "OAuth authentication is intended exclusively for purchasers of Claude Free, Pro, Max, Ultra, Team, and Enterprise subscription plans and is designed to support ordinary use of Claude Code and other native Anthropic applications."

> "Anthropic does not permit third-party developers to offer Claude.ai login into their own applications, or to route requests through Free, Pro, Max, or Ultra plan credentials on behalf of their users. Moreover, developers may not collect, store, or intermediate Claude.ai credentials or session tokens"

> "Nor does it prevent an end user from signing in to the unmodified Claude Code binary with their own Claude subscription"

> "Advertised usage limits for Pro, Max, and Ultra plans assume ordinary, individual usage of Claude Code and the Agent SDK."

https://code.claude.com/docs/en/agent-sdk/overview

> "Unless previously approved, Anthropic does not allow third party developers to offer claude.ai login or rate limits for their products, including agents built on the Claude Agent SDK."

amolla는 사용자가 직접 로그인한 수정되지 않은 `claude` 바이너리를 `claude -p`로 실행한다. 토큰을 읽거나 저장하지 않고 로그인 화면을 자체적으로 만들지 않는다. 이 방식은 셋째 인용("unmodified Claude Code binary with their own Claude subscription")에 해당한다. 다만 Agent SDK 문서의 "offer ... rate limits for their products" 문구와, Consumer Terms의 자동화 접속 조항(영문 원문은 확인 못 함)이 남는다. 확실히 하려면 문서가 권하는 대로 Anthropic에 문의한다.

지킬 것: 이름과 아이콘에 Claude나 Anthropic의 이름과 로고를 쓰지 않는다. `~/.claude` 자격증명을 읽지 않는다. "ordinary, individual usage"를 넘는 대량 일괄 번역을 기본값으로 두지 않는다.

## ChatGPT (OpenAI): Sign in with ChatGPT 경로는 허용

https://developers.openai.com/siwc/token-sharing-open-source

> "These docs explain ChatGPT plan usage for open-source and locally hosted apps."

> "If you're interested in offering it in a paid or remotely hosted app, complete the interest form."

https://developers.openai.com/siwc/quickstart

> "ChatGPT plan usage is available to all open-source partners and selected private clients."

공개 배포되는 오픈소스 로컬 앱이 이 경로의 대상이다. 유료로 팔거나 원격 서버를 두면 따로 신청해야 한다.

Sign in with ChatGPT Terms(https://openai.com/policies/sign-in-with-chatgpt-terms/)는 403으로 열리지 않아 확인하지 못했다. 검색 결과에 나온 문구로는 플랜 사용량이나 토큰을 공유·양도하는 것, 한 사용자의 구독으로 다른 사용자의 요청을 처리하는 것, 다른 도구에 범용 API로 열어 주는 것을 금지한다. amolla 호스트는 `allowed_origins`에 적힌 amolla 확장 ID만 받으므로 다른 확장이 호스트를 프록시로 쓸 수 없다.

Codex CLI 경로(https://learn.chatgpt.com/docs/auth)는 이렇게 권한다.

> "Use API key authentication for programmatic Codex CLI workflows, such as CI/CD jobs."

금지는 아니지만 공식 경로는 Sign in with ChatGPT이므로 스토어 안내에서는 그쪽을 기본으로 둔다.

## Gemini (Google Antigravity): 방식은 허용, 용도는 회색

Google은 2026-06-18에 개인 계정의 Gemini CLI를 Antigravity CLI로 바꿨다. amolla의 Gemini는 Antigravity CLI(`agy`)의 헤드리스 모드로 돈다.

https://developers.googleblog.com/en/an-important-update-transitioning-gemini-cli-to-antigravity-cli/ (2026-05-19)

> "On June 18, 2026, Gemini CLI and Gemini Code Assist IDE extensions will stop serving requests for Google AI Pro and Ultra, as well as those using it free of charge using Gemini Code Assist for individuals."

https://antigravity.google/terms (날짜 표기 없음. 2026-12-01쯤 개정됐다는 보도가 있다)

> "Do not abuse, harm, interfere with, or disrupt the Service. This includes, but is not limited to: (a) using entitlements or credentials (such as OAuth tokens) provided by the Antigravity service directly within third-party software, tools, or services outside the official Antigravity runtime; (b) modifying or bypassing the Antigravity runtime, or repurposing the Antigravity harness to act as a raw model proxy for an external agent loop or inference backend; or (c) sharing, pooling, or reselling individual entitlements across multiple users."

> "However, running the unmodified Antigravity harness through its supported interfaces—such as wrapping it with a third-party user interface (e.g., via agent client protocol), calling it as a tool or subagent from another harness, using the Antigravity CLI in headless mode, or configuring it through supported customization and extension mechanisms (such as custom agents, MCP servers, skills, rules, hooks, plugins, or supported prompt extensions)—is permitted."

> "Violations may result in suspension of your Antigravity access with an appeal path for re-enablement. This will have no impact on your broader Google account."

https://antigravity.google/docs/faq

> "To connect a third-party coding agent directly to Gemini models outside Antigravity, use a Gemini API key from Google AI Studio or Gemini Enterprise Agent Platform."

amolla가 쓰는 방식은 허용 문장에 그대로 나온다. 수정하지 않은 `agy`를 헤드리스 모드로 실행하고, 지원되는 설정 수단인 커스텀 에이전트로 구성한다. 토큰을 읽지 않으므로 (a)가 아니고, 사용자마다 자기 계정으로 돌므로 (c)도 아니다.

걸리는 것은 (b)다. amolla는 안전을 위해 도구를 모두 끄고 번역 추론만 시킨다. 이것이 "raw model proxy ... inference backend"로 읽힐 수 있다. 이 용어의 공식 정의는 없고, 약관이 든 허용 예시는 모두 에이전트를 에이전트로 쓰는 경우다.

개정 뒤(2026-12-03~06)에도 공식 `agy`를 헤드리스로만 호출했는데 정지됐다는 신고가 Google 포럼에 세 건 있다. 모두 본인 신고이고 Google이 원인을 확인해 준 건은 없다.

약관에 확장을 배포하는 쪽을 규율하는 조항은 찾지 못했다. 위험은 쓰는 사람에게 가고, 약관상 그 범위는 Antigravity 접근 정지다.

## 확인하지 못한 문서

- OpenAI Sign in with ChatGPT Terms, Terms of Use 원문 (403)
- Anthropic Consumer Terms 영문 원문
- Antigravity 약관과 FAQ의 정확한 개정일, "raw model proxy"의 공식 정의
- 번역 같은 비코딩 용도에 대한 Google의 입장
- 개정 뒤 정지 신고의 실제 원인
