# 기여하기

이슈와 풀 리퀘스트를 환영한다. 버그를 보고할 때는 브라우저와 버전, 쓰는 서비스와 CLI 버전(`claude --version`, `codex --version`, `gemini --version`), 번역하려던 주소(공개 페이지라면), 팝업 아래쪽에 뜬 상태 문구를 함께 적어 주면 원인을 찾기 쉽다.

## 저장소 구성

| 경로 | 내용 |
|---|---|
| `extension/` | 브라우저 확장. 콘텐츠 스크립트, 서비스 워커, 팝업, YouTube 자막 스크립트가 있다 |
| `host/` | 네이티브 메시징 호스트. 프롬프트, 응답 검증, 설치 스크립트가 있다 |
| `host/providers/` | 서비스별 어댑터. 서비스 하나가 파일 하나다(`claude.mjs`, `codex.mjs`, `gemini.mjs`). 프로세스 풀은 `cli.mjs`에 있다 |
| `test/` | 호스트 단위 테스트, 서비스 어댑터 계약 테스트, 실제 Chromium으로 도는 E2E 테스트 |
| `bench/` | 지연 측정 스크립트와 서비스 적합성 검사(`conformance.mjs`) |
| `eval/` | 번역 품질 평가 스크립트 |
| `scripts/` | 아이콘 생성 같은 보조 스크립트 |

설계는 [docs/how-it-works.md](docs/how-it-works.md)에 있다.

## 개발 환경

```sh
npm install                 # 테스트용 playwright-core
npm test                    # 호스트 단위 테스트와 서비스 어댑터 계약 테스트 (모델도 로그인도 쓰지 않는다)
npm run test:e2e            # 실제 Chromium + 확장 + 가짜 번역기 (구독 한도를 쓰지 않는다)
npm run bench               # 실제 claude로 지연 측정
npm run conformance -- --provider codex   # 서비스 하나를 실제 CLI로 검사 (아래 "서비스 추가하기" 참고)
node bench/live-sites.mjs   # 실제 사이트 7곳에서 구조 검사, --host claude를 붙이면 실제 번역
npm run eval -- --model haiku   # FLORES-200 채점 (eval/data에 데이터가 있어야 한다)
node eval/natural.mjs translate --split test --variants v5:sonnet:low,current:sonnet:low
node eval/natural.mjs judge --split test --base v5-sonnet-low --variants current-sonnet-low   # 번역투 비교
node bench/subtitles.mjs --video <영상 id> --from 300      # 자막 번역이 재생을 따라가는지 (실제 claude)
node eval/subs.mjs translate --video <영상 id> --variants subs:sonnet,cue:sonnet
node eval/subs.mjs judge --video <영상 id> --base yt --variants subs-sonnet   # YouTube 자동 번역과 가림 비교
node eval/subs.mjs speed --video <영상 id> --variants yt,cue-sonnet,subs-sonnet   # 읽는 속도 (모델을 부르지 않는다)
```

E2E 테스트는 가짜 번역기를 쓰므로 구독 한도를 쓰지 않는다. `npm run bench`, `npm run conformance`, `eval/` 스크립트는 실제 CLI를 불러서 한도를 쓴다. `bench/subtitles.mjs`와 `eval/` 스크립트는 `--provider codex`처럼 서비스를 바꿔 돌릴 수 있고, 채점은 서비스끼리 비교할 수 있게 늘 Claude(Opus)가 한다.

## 테스트 구조

E2E 테스트는 임시 프로필에 호스트를 등록하고 `AMOLLA_FAKE=1`로 가짜 번역기를 쓴다. 가짜 번역기는 원문 앞에 `[가]`를 붙여 돌려주고(자막 프롬프트로 불리면 `[자]`), 원문의 `__DROP__`, `__BREAKTAG__`, `__FAIL__` 표식으로 고장을 흉내 낸다. 이때 호스트는 모든 서비스를 가짜 번역기로 돌리고, 기본 서비스가 아니면 `[가:codex]`처럼 서비스 이름을 표시에 붙여서 팝업에서 고른 서비스로 요청이 갔는지 볼 수 있다.

서비스 어댑터 계약 테스트(`test/unit/providers.test.mjs`)는 CLI 자리에 가짜 CLI(`test/fixtures/providers/stub-cli.mjs`)를 놓고 녹화해 둔 출력 스트림을 흘려 준다. 서비스마다 같은 검사를 돈다. 정상 스트림에서 본문과 사용량 꺼내기, `translateBatch`로 검증까지 마치기, 로그인 없음, 취소, 답 없이 죽는 경우, 실행 파일 없음이다. 픽스처가 실제 녹화인지 손으로 만든 것인지는 `test/fixtures/providers/README.md`에 적어 두었다.

YouTube 자막 E2E(`test/e2e/youtube.test.mjs`)는 `www.youtube.com` 요청을 가짜 플레이어 페이지(`test/fixtures/youtube/`)로 돌려준다. 가짜 플레이어는 확장이 기대는 것만 흉내 낸다. `#movie_player`의 공개 메서드, 토큰이 붙은 자막 요청(토큰이 없으면 빈 응답), 자막 창과 컨트롤 막대, 페이지를 새로 읽지 않는 영상 전환, 광고 표시다.

## 서비스 추가하기

서비스 하나는 `host/providers/`의 파일 하나다. 확장은 서비스 목록과 모델 목록을 호스트에서 받아 그리므로 확장 쪽은 고칠 것이 없다.

1. `host/providers/<id>.mjs`를 만든다. `id`, `label`, `cli`, `connect`, `find()`, `create()`를 내보내고, `cli.mjs`의 `CliPool`을 물려받아 `args`(인자), `write`(요청 쓰기), `read`(출력 한 줄 해석)를 채운다. `codex.mjs`와 `gemini.mjs`가 본이다. CLI 없이 HTTP로 부르는 서비스는 `chatgpt.mjs`가 본이다. `run`, `authStatus`, `models`, `login`을 직접 구현한다.
2. `host/providers/index.mjs`의 `PROVIDERS`에 넣는다.
3. `test/unit/providers.test.mjs`의 `CASES`에 한 줄을 더하고, 그 CLI의 출력 스트림을 `test/fixtures/providers/`에 넣는다. 될 수 있으면 실제로 녹화한 것을 쓰고, 출처를 그 폴더의 README에 적는다.
4. `npm run conformance -- --provider <id>`를 통과시키고 출력을 PR에 붙인다.

어댑터를 쓸 때 지킬 것:

- 문서나 기억이 아니라 설치한 바이너리에서 확인한다. `--help`, 로그인 없이 도는 진단 명령, 로그인 없이 돌렸을 때의 실제 출력에서 인자와 이벤트 이름을 얻는다. 모델 이름은 CLI가 알려 주면 CLI에 묻는다.
- 에이전트 CLI라면 도구를 끄는 것이 먼저다. 모델에게 실제로 무엇이 보이는지 확인할 방법을 찾는다. codex는 `debug prompt-input`으로 봤고, agy는 도구 없는 에이전트와 도구를 허용한 대조군에게 같은 파일을 읽으라고 시켜 비교했다. 확인할 방법이 없으면 그 사실을 적는다.
- 로그인은 그 회사의 공식 경로로만 한다. CLI가 있으면 CLI의 로그인 명령에 맡기고(`loginWith`), CLI의 토큰 파일을 읽거나 복사하지 않는다. 호스트가 직접 로그인을 받아도 되는 것은 그 회사가 외부 앱에 OAuth를 열어 둔 경우뿐이다. Anthropic과 Google은 이것을 금지한다.
- 환경 변수의 API 키가 CLI로 넘어가 구독 대신 과금되지 않게 `childEnv`에서 뺀다.
- 로그인이 없을 때 빨리 실패하게 한다. codex는 그냥 두면 재접속을 열 번 해 본 뒤 16초 만에 실패한다.

## 번역 품질 평가

자막 평가와 측정은 `eval/data/subs/<영상 id>.src.json`(번역할 트랙의 json3), `.yt-ko.json`(자동 번역 트랙), `.meta.json`(`{"title", "author"}`)을 읽는다. YouTube가 토큰 없는 요청에 빈 응답을 주므로 스크립트로 받을 수 없다. 브라우저 개발자 도구의 네트워크 탭에서 `timedtext` 응답을 저장해 넣는다. 자동 번역 트랙은 YouTube 자막 설정에서 자동 번역을 한국어로 골랐을 때의 응답이다.

프롬프트를 바꾸는 PR은 [docs/benchmarks.md](docs/benchmarks.md)의 방식대로, 프롬프트를 다듬을 때 본 문단과 확정 뒤에만 채점하는 문단을 나눠서 비교해 주면 좋다.
