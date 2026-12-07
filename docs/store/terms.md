# 구독을 서드파티 확장에서 쓰는 것에 대한 각 회사 약관 (2026-11-12 조사)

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

## Gemini (Google): 지금 구성으로는 쓰지 않는 게 맞다

https://geminicli.com/docs/resources/tos-privacy/ (Last updated: Apr 10, 2026)

> "Unpaid tier and Google One users: Gemini CLI was replaced by Antigravity CLI on June 18th, 2026."

Google 개발자 블로그(2026-05-19, "transitioning Gemini CLI to Antigravity CLI")에 따르면 Gemini CLI는 2026-06-18부터 개인 계정, Code Assist 무료, Google AI Pro/Ultra 사용자의 요청을 처리하지 않는다. 유료 API 키로는 계속 쓸 수 있다. 이 문장의 원문은 확인하지 못했다.

후속 제품의 약관(https://antigravity.google/terms 6조):

> "Using third party software, tools, or services to access the Service (e.g. using OpenClaw with Antigravity OAuth)" ... "is a breach of this Agreement."

> "Such actions may be grounds for suspension or termination of your Antigravity and/or Gemini CLI accounts."

결론: amolla의 Gemini 연동(개인 Google 계정으로 로그인한 Gemini CLI)은 동작하지 않을 가능성이 높다. Antigravity로 옮기는 것도 약관에 걸린다. 스토어 버전에서는 Gemini를 빼거나 "Gemini API 키" 방식으로 바꾸는 것이 안전하다.

## 확인하지 못한 문서

- OpenAI Sign in with ChatGPT Terms, Terms of Use 원문 (403)
- Anthropic Consumer Terms 영문 원문
- Google AI Pro / Google One 추가 약관
- Gemini CLI 약관의 제3자 접근 조항 전문
