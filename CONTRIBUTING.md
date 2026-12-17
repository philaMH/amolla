# 기여하기

이슈 제보와 풀 리퀘스트를 환영합니다. 버그를 제보할 때는 사용 중인 브라우저와 버전, 선택한 서비스와 CLI 버전(`claude --version`, `codex --version`, `gemini --version`), 문제가 발생한 페이지 URL(공개 페이지인 경우), 팝업 하단에 표시된 상태 문구를 함께 적어 주시면 원인을 파악하는 데 큰 도움이 됩니다.

## 저장소 구성

| 경로 | 설명 |
|---|---|
| `extension/` | 브라우저 확장 프로그램 코드(콘텐츠 스크립트, 서비스 워커, 팝업, YouTube 자막 스크립트) |
| `host/` | 네이티브 메시징 호스트 코드(프롬프트 구성, 응답 검증, 설치 스크립트) |
| `host/providers/` | 서비스별 어댑터(`claude.mjs`, `codex.mjs`, `gemini.mjs` 등 서비스당 파일 하나) 및 프로세스 풀(`cli.mjs`) |
| `test/` | 호스트 단위 테스트, 서비스 어댑터 계약 테스트, 실제 Chromium 기반 E2E 테스트 |
| `bench/` | 지연 시간 측정 스크립트 및 서비스 적합성 검사(`conformance.mjs`) |
| `eval/` | 번역 품질 평가 스크립트 |
| `scripts/` | 아이콘 생성 및 스토어 패키징용 보조 스크립트 |

전반적인 설계 구조는 [docs/how-it-works.md](docs/how-it-works.md)에서 확인할 수 있습니다.

## 개발 환경

```sh
npm install                 # 테스트용 playwright-core 설치
npm test                    # 호스트 단위 테스트 및 서비스 어댑터 계약 테스트 (모델·로그인 불필요)
npm run test:e2e            # 실제 Chromium + 확장 프로그램 + 모의 번역기 (구독 한도 미사용)
npm run bench               # 실제 claude CLI로 지연 시간 측정
npm run conformance -- --provider codex   # 특정 서비스를 실제 CLI로 검사 (아래 "서비스 추가하기" 참고)
node bench/live-sites.mjs   # 실제 사이트 7곳 구조 검사 (--host claude 추가 시 실제 번역 수행)
npm run eval -- --model haiku   # FLORES-200 자동 평가 (eval/data에 데이터 필요)
node eval/natural.mjs translate --split test --variants v5:sonnet:low,current:sonnet:low
node eval/natural.mjs judge --split test --base v5-sonnet-low --variants current-sonnet-low   # 번역투 블라인드 비교
node bench/subtitles.mjs --video <영상 id> --from 300      # 자막 번역이 재생 속도를 따라가는지 측정 (실제 claude)
node eval/subs.mjs translate --video <영상 id> --variants subs:sonnet,cue:sonnet
node eval/subs.mjs judge --video <영상 id> --base yt --variants subs-sonnet   # YouTube 자동 번역과 블라인드 비교
node eval/subs.mjs speed --video <영상 id> --variants yt,cue-sonnet,subs-sonnet   # 읽기 속도 계산 (모델 미호출)
```

E2E 테스트는 모의 번역기를 사용하므로 구독 한도를 소모하지 않습니다. 반면 `npm run bench`, `npm run conformance`, `eval/` 스크립트는 실제 CLI를 호출하므로 구독 한도가 차감됩니다. `bench/subtitles.mjs`와 `eval/` 스크립트는 `--provider codex`처럼 서비스를 지정해 실행할 수 있으며, 서비스 간 공정한 비교를 위해 채점은 항상 Claude(Opus)가 담당합니다.

## 테스트 구조

E2E 테스트는 임시 브라우저 프로필에 호스트를 등록하고 `AMOLLA_FAKE=1` 환경 변수를 설정해 모의 번역기로 실행합니다. 모의 번역기는 원문 앞에 `[가]`(자막 프롬프트인 경우 `[자]`)를 붙여 반환하며, 원문에 포함된 `__DROP__`, `__BREAKTAG__`, `__FAIL__` 표식으로 각종 오류 상황을 재현합니다. 이 모드에서는 모든 서비스가 모의 번역기로 동작하며, 기본 서비스가 아닌 경우 `[가:codex]`처럼 서비스 이름이 함께 표시되어 팝업에서 선택한 서비스로 요청이 전달되었는지 확인할 수 있습니다.

서비스 어댑터 계약 테스트(`test/unit/providers.test.mjs`)는 실제 CLI 대신 스텁 CLI(`test/fixtures/providers/stub-cli.mjs`)를 실행해 미리 캡처해 둔 출력 스트림을 재생합니다. 모든 서비스에 대해 동일한 항목(정상 스트림에서 본문과 토큰 사용량 추출, `translateBatch`를 통한 응답 검증 통과, 미로그인 처리, 요청 취소, 응답 없는 비정상 종료, 실행 파일 부재)을 검증합니다. 각 픽스처가 실제 출력을 캡처한 것인지 직접 작성한 파일인지는 [test/fixtures/providers/README.md](test/fixtures/providers/README.md)에 기록되어 있습니다.

YouTube 자막 E2E 테스트(`test/e2e/youtube.test.mjs`)는 `www.youtube.com` 요청을 가로채 모의 플레이어 페이지(`test/fixtures/youtube/`)로 응답합니다. 모의 플레이어는 확장 프로그램 동작에 필요한 요소만 재현합니다. 재현 대상은 `#movie_player`의 공개 메서드, 토큰이 포함된 자막 요청(토큰이 없으면 빈 응답 반환), 자막 창과 컨트롤 바, 페이지 새로고침 없는 영상 전환, 광고 표시 상태입니다.

## 서비스 추가하기

새 서비스는 `host/providers/` 아래에 파일 하나로 추가합니다. 확장 프로그램은 서비스 목록과 모델 목록을 호스트에서 동적으로 받아 UI를 구성하므로 확장 프로그램 쪽 코드는 수정할 필요가 없습니다.

1. `host/providers/<id>.mjs` 파일을 작성합니다. `id`, `label`, `cli`, `connect`, `find()`, `create()`를 내보내고, `cli.mjs`의 `CliPool`을 상속받아 `args`(실행 인자), `write`(요청 전송), `read`(출력 한 줄 파싱)를 구현합니다. CLI 기반 서비스는 `codex.mjs`와 `gemini.mjs`를, CLI 없이 HTTP API로 직접 통신하는 서비스는 `chatgpt.mjs`를 참고해 구현할 수 있습니다. HTTP 기반 어댑터는 `run`, `authStatus`, `models`, `login`을 직접 구현합니다.
2. `host/providers/index.mjs`의 `PROVIDERS` 목록에 새 어댑터를 등록합니다.
3. `test/unit/providers.test.mjs`의 `CASES`에 테스트 케이스를 추가하고, 해당 CLI의 출력 스트림 픽스처를 `test/fixtures/providers/`에 저장합니다. 가능하면 실제 CLI 출력을 캡처해 사용하고, 출처를 [test/fixtures/providers/README.md](test/fixtures/providers/README.md)에 기록합니다.
4. `npm run conformance -- --provider <id>` 검사를 통과한 뒤, 실행 결과를 PR 본문에 첨부합니다.

어댑터를 작성할 때는 아래 원칙을 지켜야 합니다.

- **문서나 기억 대신 설치된 바이너리에서 직접 확인**: `--help`, 로그인 없이 실행할 수 있는 진단 명령, 미로그인 상태의 실제 출력을 통해 실행 인자와 이벤트 이름을 확인합니다. 모델 목록을 CLI가 제공한다면 코드에 하드코딩하지 않고 CLI에서 직접 조회합니다.
- **에이전트 도구 완전 비활성화**: 코딩 에이전트 CLI라면 모델에 전달되는 도구를 모두 끄는 것이 최우선입니다. 모델에 실제로 무엇이 전달되는지 직접 검증해야 하며(Codex는 `debug prompt-input`으로 확인했고, `agy`는 도구 없는 에이전트와 도구를 허용한 대조군에 같은 파일을 읽게 해 비교), 검증할 방법이 없다면 그 사실을 문서에 명시합니다.
- **공식 로그인 경로만 사용**: CLI가 있는 서비스는 CLI의 로그인 명령에 인증을 위임(`loginWith`)하고, CLI의 토큰 파일을 직접 읽거나 복사하지 않습니다. 서비스 제공사가 외부 앱용 OAuth를 공식 개방한 경우에만 호스트가 직접 로그인을 처리할 수 있습니다. Anthropic과 Google은 이를 금지합니다.
- **환경 변수의 API 키 차단**: 환경 변수에 설정된 API 키가 CLI로 전달되어 구독 한도 대신 API 종량제로 과금되지 않도록 `childEnv`에서 제거합니다.
- **미로그인 상태의 빠른 실패 처리**: 로그인이 되어 있지 않을 때 불필요하게 오래 대기하지 않도록 처리합니다. 예를 들어 Codex는 별도 설정 없이 두면 재접속을 10회 시도한 뒤 16초가 지나서야 실패합니다.

## 번역 품질 평가

자막 품질 평가와 지연 시간 측정 스크립트는 `eval/data/subs/<영상 id>.src.json`(번역 대상 트랙의 json3), `.yt-ko.json`(YouTube 자동 번역 트랙), `.meta.json`(`{"title", "author"}`) 파일을 입력으로 사용합니다. YouTube가 토큰 없는 요청에 빈 응답을 반환하므로 스크립트로 직접 내려받을 수 없으며, 브라우저 개발자 도구의 네트워크 탭에서 `timedtext` 응답을 해당 경로에 저장해야 합니다. 자동 번역 트랙은 YouTube 자막 설정에서 자동 번역을 한국어로 선택했을 때 수신되는 응답을 저장하면 됩니다.

프롬프트를 수정하는 PR을 제출할 때는 [docs/benchmarks.md](docs/benchmarks.md)에 정리된 방식에 따라 프롬프트 튜닝용 문단과 최종 평가용(held-out) 문단을 분리해 비교 결과를 함께 제시해 주시면 좋습니다.
