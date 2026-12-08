# 서비스 어댑터 테스트 픽스처

`stub-cli.mjs`가 CLI 자리에 앉아 이 폴더의 스트림을 그대로 흘려 준다. 어디서 온 스트림인지 적어 둔다.

| 파일 | 출처 |
|---|---|
| `claude-ok.jsonl` | 실제 녹화. Claude Code 2.1.322, Haiku, 2026-11-11. 세션·계정을 가리키는 값은 지웠다 |
| `claude-auth.jsonl` | 손으로 만듦. `result` 이벤트의 모양은 실제와 같고 문구는 추정이다 |
| `codex-unauth.jsonl` | 실제 녹화. Codex CLI 0.167.1을 로그인 없이 돌렸을 때의 출력. 요청 식별자는 지웠다 |
| `codex-ok.jsonl`, `codex-growing.jsonl`, `codex-limit.jsonl` | 손으로 만듦. 이벤트와 필드 이름은 0.167.1 바이너리에서 확인했고(`thread.started`, `item.completed`, `turn.completed` 등), 한도 문구는 바이너리에 든 문자열이다. 로그인이 없어 성공 스트림은 녹화하지 못했다 |
| `agy-ok.jsonl`, `agy-tool.jsonl` | Antigravity CLI 1.5.25를 Google 계정 로그인으로 실제로 돌려 받은 이벤트(`init`, `step_update`, `result`)의 모양에 본문과 식별자만 바꿨다 (2026-12-08) |
| `agy-quota.jsonl` | 손으로 만듦. `result`의 `status: "ERROR"`와 `error` 필드는 문서에 있는 모양이고, 한도 문구는 추정이다 |

성공 스트림을 실제 로그인으로 녹화하게 되면 손으로 만든 것을 바꿔 넣는다.
