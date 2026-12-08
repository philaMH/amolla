# Google에 보낼 문의 초안

Antigravity 약관의 "raw model proxy ... inference backend" 문구가 amolla의 쓰임에 해당하는지 묻는다. 근거와 판단은 `terms.md`에 있다.

보낼 곳 (위에서부터 권하는 순서):

1. 메일: antigravity-support@google.com. Antigravity 약관(https://antigravity.google/terms)에 나오는 유일한 메일 주소다. 약관이 안내하는 용도는 상호작용 데이터 삭제 요청이라, 약관 해석 문의에는 답이 없거나 다른 창구로 안내받을 수 있다.
2. 1~2주 안에 답이 없으면 Google AI 개발자 포럼의 Antigravity 분류에 같은 내용을 올린다: https://discuss.ai.google.dev/c/antigravity/64 (약관과 FAQ가 안내하는 곳이다. 공개 글이고, 직원이 아닌 사람의 답은 근거가 되지 않으므로 답한 사람의 소속을 확인한다)

약관 해석을 전담하는 창구는 공식 문서에서 찾지 못했다. https://antigravity.google/support 는 커뮤니티 안내 페이지이고 문의 양식이 없다(2026-12-08 확인).

답을 받으면 날짜, 답한 사람, 원문을 `terms.md`에 옮겨 적는다.

---

**Subject:** Is calling `agy` headless from a local translation helper permitted under the Antigravity Terms?

Hello,

I maintain amolla, an open-source (MIT) Chromium extension that translates web pages and YouTube subtitles: https://github.com/philaMH/amolla. I'd like to confirm that the way it uses Antigravity CLI is permitted before I publish it on the Chrome Web Store.

How it works:

- A small helper program runs on the user's own machine (a Chrome native messaging host). There is no server of mine involved.
- The helper starts the official, unmodified `agy` binary that the user installed and signed in to themselves, in headless mode: `agy --agent <name> --model <model> --input-format stream-json --output-format stream-json --disable-slash-commands`.
- It configures `agy` only through a documented mechanism: a custom agent file in `.agents/agents/` whose body is the translation instructions.
- That custom agent declares `tools: []`. This is a safety measure. The text being translated comes from arbitrary web pages, so a page could contain instructions aimed at the model. With no tools, a prompt injection cannot read files or run commands on the user's machine.
- The helper never reads, stores or transmits Google credentials or OAuth tokens. Each user's requests go only through their own account, from their own machine. Nothing is pooled, shared or resold.
- Usage is interactive and modest: one short request per batch of paragraphs on a page the user chose to translate.

The Terms say that "using the Antigravity CLI in headless mode" and configuring it through "custom agents" are permitted, and that "repurposing the Antigravity harness to act as a raw model proxy for an external agent loop or inference backend" is not.

My questions:

1. Does the use described above fall under the permitted headless use, or is a tool-less custom agent used only for translation considered a "raw model proxy ... inference backend"?
2. If it is not permitted as described, is there a configuration that would be? For example keeping some tools enabled, or using ACP instead of print mode.
3. Would users of such an extension be at risk of having their Antigravity access suspended?

If this use is not allowed, I will remove the Antigravity integration and point users to a Gemini API key instead.

Thank you.
