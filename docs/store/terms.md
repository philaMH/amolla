# 서드파티 확장 프로그램의 구독 계정 연동 관련 각사 약관 검토 (2026-11-12 기준)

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

## Gemini (Google): 현재 구성으로는 사용 불가

- 참고 문서: https://geminicli.com/docs/resources/tos-privacy/ (최종 수정: Apr 10, 2026)

> "Unpaid tier and Google One users: Gemini CLI was replaced by Antigravity CLI on June 18th, 2026."

Google 개발자 블로그(2026-05-19, "transitioning Gemini CLI to Antigravity CLI")에 따르면, Gemini CLI는 2026-06-18부터 개인 계정, Code Assist 무료 사용자, Google AI Pro/Ultra 사용자의 요청을 처리하지 않습니다. 유료 API 키를 통한 이용은 계속 가능합니다. 해당 블로그 글의 영문 원문은 직접 확인하지 못했습니다.

후속 제품의 약관(https://antigravity.google/terms 제6조)은 아래와 같이 규정합니다.

> "Using third party software, tools, or services to access the Service (e.g. using OpenClaw with Antigravity OAuth)" ... "is a breach of this Agreement."

> "Such actions may be grounds for suspension or termination of your Antigravity and/or Gemini CLI accounts."

**결론**: amolla의 현재 Gemini 연동 방식(개인 Google 계정으로 로그인한 Gemini CLI 호출)은 정상적으로 동작하지 않을 가능성이 높습니다. 후속 도구인 Antigravity CLI로 전환하는 방식 역시 약관 위반에 해당합니다. 따라서 스토어 버전에서는 Gemini 연동을 제외하거나 "Gemini API 키" 입력 방식으로 전환하는 편이 안전합니다.

## 미확인 문서 목록

- OpenAI Sign in with ChatGPT Terms, Terms of Use 원문 (HTTP 403)
- Anthropic Consumer Terms 영문 원문
- Google AI Pro / Google One 추가 약관
- Gemini CLI 약관의 제3자 접근 조항 전문
