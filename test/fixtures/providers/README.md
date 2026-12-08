# 서비스 어댑터 테스트 픽스처

`stub-cli.mjs`가 실제 CLI를 대신해 이 디렉터리의 출력 스트림을 그대로 재생합니다. 아래 표는 각 픽스처 파일의 출처를 정리한 것입니다.

| 파일 | 출처 |
|---|---|
| `claude-ok.jsonl` | 실제 출력 캡처. Claude Code 2.1.322, Haiku 모델, 2026-11-11 기준이며 세션과 계정을 식별할 수 있는 값은 제거했습니다. |
| `claude-auth.jsonl` | 직접 작성. `result` 이벤트 구조는 실제 출력과 동일하며, 오류 문구는 추정해 작성했습니다. |
| `codex-unauth.jsonl` | 실제 출력 캡처. Codex CLI 0.167.1을 미로그인 상태로 실행했을 때의 출력이며 요청 식별자는 제거했습니다. |
| `codex-ok.jsonl`, `codex-growing.jsonl`, `codex-limit.jsonl` | 직접 작성. 이벤트와 필드 이름(`thread.started`, `item.completed`, `turn.completed` 등)은 0.167.1 바이너리에서 확인했고, 한도 초과 문구는 바이너리에 포함된 문자열을 사용했습니다. 로그인된 계정이 없어 성공 스트림은 캡처하지 못했습니다. |
| `gemini-ok.jsonl`, `gemini-quota.jsonl`, `gemini-tool.jsonl` | 모의 API 캡처. Gemini CLI 0.68.0을 로컬 모의 API에 연결해 수신한 이벤트에서 본문만 교체했습니다. 실제 Google 로그인 경로의 출력은 아닙니다. |

실제 계정으로 로그인해 성공 스트림을 캡처하면 직접 작성한 픽스처를 캡처본으로 교체할 예정입니다.
