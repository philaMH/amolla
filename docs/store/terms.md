# 서드파티 확장 프로그램의 구독 계정 연동 관련 각사 약관 검토 (2026-11-12 기준, Gemini는 2026-12-08 재검토)

약관 인용문은 영문 원문 그대로 유지했습니다. 조사 시점에 직접 열람하지 못한 문서는 "미확인"으로 표시했습니다. 이 문서는 법률 자문이 아니므로, 공개 배포 전에 각 서비스의 최신 약관을 다시 확인해야 합니다.

## Claude (Anthropic): 회색 지대 (허용에 가까움)

- 참고 문서: https://code.claude.com/docs/en/legal-and-compliance

> "OAuth authentication is intended exclusively for purchasers of Claude Free, Pro, Max, Ultra, Team, and Enterprise subscription plans and is designed to support ordinary use of Claude Code and other native Anthropic applications."

> "Anthropic does not permit third-party developers to offer Claude.ai login into their own applications, or to route requests through Free, Pro, Max, or Ultra plan credentials on behalf of their users. Moreover, developers may not collect, store, or intermediate Claude.ai credentials or session tokens"

> "Nor does it prevent an end user from signing in to the unmodified Claude Code binary with their own Claude subscription"

> "Advertised usage limits for Pro, Max, and Ultra plans assume ordinary, individual usage of Claude Code and the Agent SDK."

- 참고 문서: https://code.claude.com/docs/en/agent-sdk/overview

> "Unless previously approved, Anthropic does not allow third party developers to offer claude.ai login or rate limits for their products, including agents built on the Claude Agent SDK."

amolla는 사용자가 직접 로그인한 상태에서, 수정하지 않은 `claude` 바이너리를 `claude -p` 명령으로 실행합니다. 인증 토큰을 읽거나 저장하지 않으며 자체 로그인 화면을 구현하지도 않습니다. 이 방식은 세 번째 인용문("unmodified Claude Code binary with their own Claude subscription")에 부합합니다. 다만 Agent SDK 문서의 "offer ... rate limits for their products" 조항과 Consumer Terms의 자동화 접속 조항(영문 원문 미확인)에 대해서는 해석의 여지가 남습니다. 명확한 확인이 필요하면 문서에서 안내하는 대로 Anthropic에 직접 문의해야 합니다.

**준수 사항**:
- 확장 프로그램 이름과 아이콘에 Claude나 Anthropic의 명칭·로고를 사용하지 않습니다.
- `~/.claude` 경로의 자격 증명을 읽지 않습니다.
- "ordinary, individual usage" 범위를 벗어나는 대량 일괄 번역을 기본 동작으로 두지 않습니다.

## ChatGPT (OpenAI): Sign in with ChatGPT 경로 허용

- 참고 문서: https://developers.openai.com/siwc/token-sharing-open-source

> "These docs explain ChatGPT plan usage for open-source and locally hosted apps."

> "If you're interested in offering it in a paid or remotely hosted app, complete the interest form."

- 참고 문서: https://developers.openai.com/siwc/quickstart

> "ChatGPT plan usage is available to all open-source partners and selected private clients."

공개 배포되는 오픈소스 로컬 앱은 이 경로의 공식 지원 대상입니다. 유료로 제공하거나 원격 서버에서 호스팅하는 앱이라면 별도로 신청해야 합니다.

Sign in with ChatGPT Terms(https://openai.com/policies/sign-in-with-chatgpt-terms/)는 HTTP 403 응답으로 페이지에 접근할 수 없어 원문을 확인하지 못했습니다. 검색 결과에서 확인된 내용에 따르면 해당 약관은 요금제 사용량이나 토큰을 공유·양도하는 행위, 한 사용자의 구독으로 다른 사용자의 요청을 처리하는 행위, 이를 다른 도구에 범용 API 형태로 개방하는 행위를 금지합니다. amolla 호스트는 `allowed_origins`에 등록된 amolla 확장 프로그램 ID의 요청만 수락하므로, 다른 확장 프로그램이 호스트를 프록시로 악용할 수 없습니다.

한편 Codex CLI 인증 문서(https://learn.chatgpt.com/docs/auth)에서는 아래와 같이 권고합니다.

> "Use API key authentication for programmatic Codex CLI workflows, such as CI/CD jobs."

Codex CLI 사용이 명시적으로 금지된 것은 아니지만 공식 권장 경로는 Sign in with ChatGPT이므로, 스토어 설명에서는 Sign in with ChatGPT를 기본 방식으로 안내합니다.

## Gemini (Google Antigravity): 연동 방식은 허용, 용도는 불분명

Google은 2026-06-18부터 개인 계정용 Gemini CLI를 Antigravity CLI로 교체했습니다. amolla의 Gemini 연동은 Antigravity CLI(`agy`)의 헤드리스 모드로 동작합니다.

https://developers.googleblog.com/en/an-important-update-transitioning-gemini-cli-to-antigravity-cli/ (2026-05-19)

> "On June 18, 2026, Gemini CLI and Gemini Code Assist IDE extensions will stop serving requests for Google AI Pro and Ultra, as well as those using it free of charge using Gemini Code Assist for individuals."

https://antigravity.google/terms (날짜 표기 없음. 2026-12-01경 개정되었다는 보도가 있습니다)

> "Do not abuse, harm, interfere with, or disrupt the Service. This includes, but is not limited to: (a) using entitlements or credentials (such as OAuth tokens) provided by the Antigravity service directly within third-party software, tools, or services outside the official Antigravity runtime; (b) modifying or bypassing the Antigravity runtime, or repurposing the Antigravity harness to act as a raw model proxy for an external agent loop or inference backend; or (c) sharing, pooling, or reselling individual entitlements across multiple users."

> "However, running the unmodified Antigravity harness through its supported interfaces—such as wrapping it with a third-party user interface (e.g., via agent client protocol), calling it as a tool or subagent from another harness, using the Antigravity CLI in headless mode, or configuring it through supported customization and extension mechanisms (such as custom agents, MCP servers, skills, rules, hooks, plugins, or supported prompt extensions)—is permitted."

> "Violations may result in suspension of your Antigravity access with an appeal path for re-enablement. This will have no impact on your broader Google account."

https://antigravity.google/docs/faq

> "To connect a third-party coding agent directly to Gemini models outside Antigravity, use a Gemini API key from Google AI Studio or Gemini Enterprise Agent Platform."

amolla의 연동 방식은 허용 조항에 명시된 내용과 일치합니다. 수정하지 않은 `agy`를 헤드리스 모드로 실행하고, 공식 지원되는 설정 수단인 커스텀 에이전트로 구성합니다. 토큰을 읽지 않으므로 (a)에 해당하지 않고, 사용자마다 본인 계정으로 실행하므로 (c)에도 해당하지 않습니다.

문제가 될 수 있는 조항은 (b)입니다. amolla는 안전을 위해 도구를 모두 끄고 번역 추론만 수행하는데, 이것이 "raw model proxy ... inference backend"로 해석될 여지가 있습니다. 이 용어의 공식 정의는 없으며, 약관에 제시된 허용 예시는 모두 에이전트를 에이전트 용도로 사용하는 경우입니다.

약관 개정 이후(2026-12-03~06)에도 공식 `agy`를 헤드리스로만 호출했는데 이용이 정지되었다는 신고가 Google 포럼에 세 건 올라왔습니다. 모두 당사자의 신고이며, Google이 원인을 확인해 준 사례는 없습니다.

약관에서 확장 프로그램 배포자를 규율하는 조항은 찾지 못했습니다. 위험은 사용자에게 돌아가며, 약관상 그 범위는 Antigravity 접근 정지로 한정됩니다.

## 미확인 문서 목록

- OpenAI Sign in with ChatGPT Terms, Terms of Use 원문 (HTTP 403)
- Anthropic Consumer Terms 영문 원문
- Antigravity 약관과 FAQ의 정확한 개정일, "raw model proxy"의 공식 정의
- 번역 같은 비코딩 용도에 대한 Google의 입장
- 개정 뒤 정지 신고의 실제 원인
