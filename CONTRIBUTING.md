# 기여하기

이슈와 풀 리퀘스트를 환영한다. 버그를 보고할 때는 브라우저와 버전, `claude --version`, 번역하려던 주소(공개 페이지라면), 팝업 아래쪽에 뜬 상태 문구를 함께 적어 주면 원인을 찾기 쉽다.

## 저장소 구성

| 경로 | 내용 |
|---|---|
| `extension/` | 브라우저 확장. 콘텐츠 스크립트, 서비스 워커, 팝업, YouTube 자막 스크립트가 있다 |
| `host/` | 네이티브 메시징 호스트. `claude -p` 프로세스 풀, 프롬프트, 응답 검증, 설치 스크립트가 있다 |
| `test/` | 호스트 단위 테스트와 실제 Chromium으로 도는 E2E 테스트 |
| `bench/` | 지연 측정 스크립트 |
| `eval/` | 번역 품질 평가 스크립트 |
| `scripts/` | 아이콘 생성 같은 보조 스크립트 |

설계는 [docs/how-it-works.md](docs/how-it-works.md)에 있다.

## 개발 환경

```sh
npm install                 # 테스트용 playwright-core
npm test                    # 호스트 단위 테스트
npm run test:e2e            # 실제 Chromium + 확장 + 가짜 번역기 (구독 한도를 쓰지 않는다)
npm run bench               # 실제 claude로 지연 측정
node bench/live-sites.mjs   # 실제 사이트 7곳에서 구조 검사, --host claude를 붙이면 실제 번역
npm run eval -- --model haiku   # FLORES-200 채점 (eval/data에 데이터가 있어야 한다)
node eval/natural.mjs translate --split test --variants v5:sonnet:low,current:sonnet:low
node eval/natural.mjs judge --split test --base v5-sonnet-low --variants current-sonnet-low   # 번역투 비교
node bench/subtitles.mjs --video <영상 id> --from 300      # 자막 번역이 재생을 따라가는지 (실제 claude)
node eval/subs.mjs translate --video <영상 id> --variants subs:sonnet,cue:sonnet
node eval/subs.mjs judge --video <영상 id> --base yt --variants subs-sonnet   # YouTube 자동 번역과 가림 비교
node eval/subs.mjs speed --video <영상 id> --variants yt,cue-sonnet,subs-sonnet   # 읽는 속도 (모델을 부르지 않는다)
```

E2E 테스트는 가짜 번역기를 쓰므로 구독 한도를 쓰지 않는다. `npm run bench`와 `eval/` 스크립트는 실제 `claude`를 불러서 한도를 쓴다.

## 테스트 구조

E2E 테스트는 임시 프로필에 호스트를 등록하고 `AMOLLA_FAKE=1`로 가짜 번역기를 쓴다. 가짜 번역기는 원문 앞에 `[가]`를 붙여 돌려주고(자막 프롬프트로 불리면 `[자]`), 원문의 `__DROP__`, `__BREAKTAG__`, `__FAIL__` 표식으로 고장을 흉내 낸다.

YouTube 자막 E2E(`test/e2e/youtube.test.mjs`)는 `www.youtube.com` 요청을 가짜 플레이어 페이지(`test/fixtures/youtube/`)로 돌려준다. 가짜 플레이어는 확장이 기대는 것만 흉내 낸다. `#movie_player`의 공개 메서드, 토큰이 붙은 자막 요청(토큰이 없으면 빈 응답), 자막 창과 컨트롤 막대, 페이지를 새로 읽지 않는 영상 전환, 광고 표시다.

## 번역 품질 평가

자막 평가와 측정은 `eval/data/subs/<영상 id>.src.json`(번역할 트랙의 json3), `.yt-ko.json`(자동 번역 트랙), `.meta.json`(`{"title", "author"}`)을 읽는다. YouTube가 토큰 없는 요청에 빈 응답을 주므로 스크립트로 받을 수 없다. 브라우저 개발자 도구의 네트워크 탭에서 `timedtext` 응답을 저장해 넣는다. 자동 번역 트랙은 YouTube 자막 설정에서 자동 번역을 한국어로 골랐을 때의 응답이다.

프롬프트를 바꾸는 PR은 [docs/benchmarks.md](docs/benchmarks.md)의 방식대로, 프롬프트를 다듬을 때 본 문단과 확정 뒤에만 채점하는 문단을 나눠서 비교해 주면 좋다.
