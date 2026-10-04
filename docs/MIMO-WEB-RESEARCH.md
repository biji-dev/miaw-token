# MiMo web connector research (internal)

Research record for the `mimo-web` connector (MiMo AI Studio web chat
bridge). The published companion is `MIMO-WEB-GUIDE.md`; wire fixtures for
the offline tests in `packages/core/src/mimo-web-provider.test.ts` are
transcribed from the capture manifest referenced below.

**Internal tier: this file is in `srcExclude` and must never publish.**

Session: 2026-10-04, branch `feat/mimo-web-connector`, main at `1456df3`
(baseline 749 passed / 64 skipped). Account: Xiaomi free tier (confirmed
by the user — no paid MiMo plan).

## Method

Headful Playwright login capture (`packages/server/src/mimo-web-login.ts`)
on a persistent `.mimo-web-profile`: the user signs in by hand, the
recorder watches `/open-apis/` + `/api/` traffic on the xiaomimimo.com
origin, and the manifest lands in `.mimo-web-capture-manifest.json`
(secrets redacted). Live captured traffic is the spec — four consecutive
web connectors (deepseek-web, grok-web, kimi-web + this queue's priors)
found every public reference wrong on the wire.

## Pre-capture hypotheses (from Fly143/MiMo2API, MIT — to verify, not trust)

- Transport: SSE on `POST https://aistudio.xiaomimimo.com/open-apis/bot/chat`;
  non-streaming is emulated by buffering the SSE.
- Model discovery: `GET /open-apis/bot/config`, field `modelConfigListNg`;
  the reference keeps only the highest-version series per category
  (chat/tts/asr) and drops legacy "v2 / v2.1 / claw" ghost names.
- Auth: Xiaomi SSO cookies — `serviceToken` (~24h expiry, the important
  one), `userId` (numeric), `xiaomichatbot_ph` (session marker). No
  PoW/captcha reported.
- No refresh/exchange path reported: after ~24h the fix is a full manual
  logout/login. (Silent-degradation claim: after expiry, plain chat still
  works but image understanding silently fails — watch for it.)
- Model ids: `mimo-v2.5-pro`, `mimo-v2.5` (chat); `-tts`/`-voicedesign`/
  `-voiceclone`/`-asr` siblings. Old model versions risk account bans —
  pin current ids only, never fall back.
- Multi-turn: the reference continues conversations by fingerprinted
  `conversationId` (session store); long contexts auto-compress to ~20K
  tokens. Default for us: flatten unless the capture shows a cheaper
  continuation.
- Concurrency: ~1–2 parallel requests per account server-side.
- Reasoning: `<think>` blocks surfaced from content (not a separate
  field) per the reference's tool-sieve notes — verify at capture.

## Capture record

Two headful captures on `.mimo-web-profile` (2026-10-04, 18:37 + 20:08
local): user signed in by hand (Xiaomi SSO via Google); the script
auto-sent the capture phrase over Playwright (`autoSendCapturePhrase`).
12 protocol requests recorded per capture; manifest at
`.mimo-web-capture-manifest.json`. Sign-in page sets zero cookies until
the SSO completes; login detection therefore polls the cookie jar +
`/open-apis/` traffic.

## Wire truth (verified live)

### `GET /open-apis/bot/config` — anonymous, plain node fetch (2026-10-04)

Answers **200 with no cookies** from plain node fetch (headers: accept +
a Chrome UA only). Server header `MiFE/3.4.29` (Xiaomi FE edge) — **no
Cloudflare, no WAF challenge, no PoW**. Response shape:

```json
{ "code": 0, "msg": "成功", "data": { "modelConfigList": [...15],
  "modelConfigListNg": [...24], "feedbackConfigList": [...],
  "recommendQuestions": ..., "claw": ..., "voiceConfig": ..., "ext": ...,
  "ttsVoices": [...8], "ttsShowCase": ..., "contact": ... } }
```

**Reference break #1:** the current list is `modelConfigList`, NOT
`modelConfigListNg` — the Ng field (which the reference reads) is a
24-entry legacy alias/routing table whose entries carry `redirectTo`
(e.g. `mimo-v2-flash` → `redirectTo: "mimo-v2.6-flash"`).

**Reference break #2:** the web serves the V2.6 family, NOT v2.5. The
`modelConfigList` current chat models (all `thinkingDefaultOn: true`,
scenes `["TRANSLATION","QA","VISION_QA"]`):

| wire model id | display name | nParam | nToken | notes |
| --- | --- | --- | --- | --- |
| `mimo-v2.6-flash` | MiMo-V2.6-Flash | 300B | 1M | daily multimodal; **completes free-tier live** |
| `mimo-v2.6-pro` | MiMo-V2.6-Pro | 1T | 1M | **completes free-tier live** (capture answer observed) |
| `mimo-v2.6-pro-ultraspeed-studio` | MiMo-V2.6-Pro-UltraSpeed | 1T | 1M | **UN-CURATED: bot/chat answers in-stream `event:error` "模型名称错误" (model-name error) despite being listed** |

Also present (the ban-risk "old model versions" — must never be
requested): `mimo-v2.5`, `mimo-v2.5-pro`, `mimo-v2-pro`, `mimo-v2-flash`,
`mimo-v2-flash-studio`, `mimo-v2-omni`, `clawm-alpha`, `clawl-alpha`,
`mimo-v2.1-*`. Config fields per entry: `temperature`, `topP`,
`thinkingDefaultOn`, `showThinking`, `webSearchDefaultStatus`,
`fileUpload` (accept types, max 100MB, 50 files), `enableOCR`,
`enabledSceneTypeList`, `isInPromptNameList`.

### Chat turn — plain JSON + named SSE events (verified node-side)

Auth: **exactly three cookies** on `/open-apis/` (from live traffic):
`xiaomichatbot_serviceToken`, `userId`, `xiaomichatbot_ph`.

**Reference break #3:** the serviceToken cookie is namespaced
`xiaomichatbot_serviceToken` (not bare `serviceToken`).

**Reference break #4 (the big one): every POST must repeat the ph as a
BARE query parameter** — `?xiaomichatbot_ph=<urlencoded>` — and Chrome
stores the ph cookie value DQUOTE-wrapped (`"oEAS…=="`, RFC 6265 quoting
for `=`-containing values) while the URL param carries the **unquoted**
value. Encoding the quoted jar value (`%22…%22`) makes every POST 401
while GETs pass — a trap that masquerades as a POST wall / dead token.
Strip surrounding `"` before percent-encoding.

Turn lifecycle (all POSTs carry the ph param; browser and node
identical):

1. `POST /open-apis/chat/conversation/save` `{conversationId, title:
   "New conversation", type: "chat"}` — registers the conversation.
2. `POST /open-apis/bot/chat?xiaomichatbot_ph=…` — the completion:

```json
{ "msgId": "<32-hex>", "conversationId": "<32-hex>", "query": "<flat prompt string>",
  "isEditedQuery": false,
  "modelConfig": { "enableThinking": false, "webSearchStatus": "disabled", "model": "mimo-v2.6-flash" },
  "multiMedias": [] }
```

3. (browser only, cosmetic) `POST /open-apis/chat/conversation/genTitle`.
4. Cleanup: `POST /open-apis/chat/conversation/delete?xiaomichatbot_ph=…`
   with a **bare JSON array** body `["<conversationId>"]` →
   `{"code":0,"msg":"成功","data":1}` (kimi-web fd30d1c precedent).
   `/conversation/del` does not exist (404 接口不存在).

Minimal node-fetch header set (verified live): `cookie`,
`content-type: application/json`, `user-agent` (captured Chrome UA),
`origin`, `referer`, `x-timezone` — **plain HTTP/1.1 node fetch passes;
no TLS wall, no sec-fetch requirement** (both were tested and are
unnecessary once the ph param is right).

SSE response (`text/event-stream`), named events, NUL-separated inline
thinking (thinking rides `content` regardless of `enableThinking` —
verified identical traces with the flag both ways on flash; the flag is
advisory at best):

```
event:dialogId  data:{"content":"15101925"}
event:message   data:{"type":"text","content":""}
event:message   data:{"type":"text","content":"<think>\u0000The user wants exactly"}
event:message   data:{"type":"text","content":" \"ok\"."}
event:message   data:{"type":"text","content":"</think>\u0000ok"}
event:usage     data:{"promptTokens":2234,"completionTokens":11,"totalTokens":2245,
                     "nativeUsage":{"completion_tokens":11,"prompt_tokens":2234,"total_tokens":2245,
                       "prompt_tokens_details":{"cached_tokens":2176},
                       "completion_tokens_details":{"reasoning_tokens":170}}}
event:finish    data:{"content":"[DONE]"}
```

- Parser: split content on `<think>\u0000` … `</think>\u0000` into
  reasoning vs answer (state machine; NULs stripped; no usage-less
  surface here — **usage EXISTS**, unlike kimi-web).
- In-stream failures arrive as `event:error`
  `{"type":"text","content":"模型名称错误"}` **on HTTP 200** — classify
  structured-first.
- No finish_reason on the wire; `[DONE]`/`finish` closes with `stop`.

### Session validity & the mint (node-side renewal — kimi-web pattern)

- 401s answer JSON `{"code":401,"loginUrl":"https://account.xiaomi.com/
  pass/serviceLogin?callback=…aistudio.xiaomimimo.com/sts?sign=…&
  followup=<denied path>"}` — the URL is a mint instruction.
- Node-side mint walk (verified live, 4 hops): GET loginUrl with the
  Xiaomi passport cookies (`passToken` etc. on account.xiaomi.com /
  .xiaomi.com) → 302 (rotates `passToken`!) → 307 `aistudio.
  xiaomimimo.com/sts` **sets a fresh `xiaomichatbot_serviceToken` +
  `xiaomichatbot_ph` + `xiaomichatbot_slh`×2** → 307 followup → 200.
  The minted trio then authorizes POSTs from plain node fetch
  (verified end-to-end).
- **Every mint rotates the passport `passToken`** — consumers must
  write the rotated passport back (token-file write-back) or the next
  mint with the stale passport dead-ends on the interactive login page
  (verified the hard way: repeated unwritten mints logged the profile
  out and cost one re-login).
- `GET /open-apis/user/mi/get` = cheap session validation (200 +
  userId when the trio is live).
- serviceToken lifetime: **unmeasured** — the capture-minted token
  authorized POSTs ~5 min after capture; the earlier "dead in minutes"
  readout was the ph-quote trap, not expiry (those 401s predate the
  bare-ph fix). Treat lifetime as short-and-unspecified: mint-on-401
  handles any expiry honestly. The reference's ~24h claim is
  unverified.

### Multi-turn

The wire has cheap continuation (`conversationId` carries server-side
context), but the gateway flattens every turn into a fresh conversation
(kimi/deepseek/grok-web template) — stateless, predictable — then
deletes it best-effort.

## Node-fetch replay probe

**Plain node fetch is the transport** (HTTP/1.1, minimal headers: cookie,
content-type, user-agent, origin, referer, x-timezone — no sec-fetch, no
H2, no browser TLS). The investigation that proved it, for the record:

1. Captured-trio replay: GETs 200, POSTs 401 → looked like a POST wall.
2. Node-side mint (loginUrl walk): mints fine, GET validates, POSTs
   still 401 → looked like followup scoping or extra-cookie poisoning.
3. `sec-fetch-*` + `accept-language` headers on H1: still 401.
4. Native `node:http2` with the full browser header set: still 401.
5. **Root cause**: the ph query param was percent-encoded from the
   DQUOTE-wrapped cookie value (`%22…%22`); the browser sends the BARE
   value. With the quotes stripped, save + chat + delete all pass from
   plain fetch. GETs never carried the param, which is exactly why they
   always worked — the "dead token" and "POST wall" readouts were both
   this trap.

## Token expiry & refresh path

See "Session validity & the mint" above for the wire facts: mint-on-401
via the 401's loginUrl, passToken rotation on every mint (write-back is
mandatory), and an unmeasured serviceToken lifetime that mint-on-401
makes irrelevant.

## Verification record (all three layers, 2026-10-04)

1. **Offline** — `npm test`: **782 passed / 69 skipped** (baseline
   749/64; +33: 28 core provider tests, 3 token-file tests, completeness
   + catalog + render-test additions).
2. **Live** (`MIAW_INTEGRATION=1`, token-file session):
   generate "ok" (in=2238/out=16), stream 3+ reasoning-then-content
   deltas, identity echoes for both `mimo-v2.6-flash` and `mimo-v2.6-pro`
   (echo-only asserts), flattened multi-turn ("sparrow" codename
   remembered), and the always-run honest re-login error on a bogus
   paste (`MimoWebSessionExpiredError`).
   Gateway curl round-trips also verified: non-stream `"ok"` with usage
   and a streamed SSE with `reasoning_content` deltas.
3. **Playground E2E** (headless Chrome, gateway on :3000, playground
   dist rebuilt): Connect drawer shows the MiMo Web Chat card under the
   Xiaomi group (WEB · SESSION badge, 2/2 connected) — screenshots
   `gui-test-screenshots/m1…m4`; model picked via the sidebar search +
   Web transport chip (display names collide with the API sibling), Run
   via native el.click(), and the streamed round-trip rendered
   "ok" with live metrics (9.46 s, 25 out, 2.6 tok/s).

Operational note discovered during E2E: a rate-limited turn mid-SSE
trips a PRE-EXISTING shared error-handler flaw — the Fastify error
path sends a JSON object on an SSE-typed reply
(`FST_ERR_REP_INVALID_PAYLOAD_TYPE`, packages/server/src/index.ts:687),
masking the real upstream error. Not introduced by this connector
(affects any streaming provider's failure path); backlog candidate.

## Crosscheck round (2026-10-04, post-merge)

Audit + fixes + live re-verification on main:

- **Fix (orphaned conversations)**: the delete-after-turn guard
  previously wrapped only the stream parse — a turn that died after
  `conversation/save` but before streaming (401→mint retry, 429,
  non-ok, missing body) leaked a "New conversation" into the account
  history. The guard now covers the whole post-registration turn and
  resolves the cookie jar at cleanup time so a 401→mint retry deletes
  with the fresh cookies (fd30d1c lesson applied one step wider).
- **Anthropic bridge live-verified** (the catalog claims `messages`;
  the aggregator adapts messages→chatCompletion generically):
  `POST /v1/messages` non-stream → `type: message`, content `["ok"]`,
  usage `{input_tokens, output_tokens}`; stream → full event sequence
  (message_start → content_block_delta → message_delta with usage).
- **Forced mint + write-back live-verified through the gateway**:
  gateway booted with a corrupted serviceToken (passport intact) → a
  chat call still answered "ok" (401 → node-side mint → retry,
  transparent), and `.mimo-web-token.env` was rewritten with the
  minted trio (capturedAt = mint time, mode 0600). This mint's
  serviceLogin hop re-issued the same passToken — rotation is not
  guaranteed every walk, and the write-back persists whatever the
  walk produced.
- **CLI status row live-verified**: `✓ MiMo Web Chat (free, AI Studio
  SSE bridge)` / `.mimo-web-token.env — captured 2026-10-04, passport
  on file`.
- **Card Test button live-verified** (screenshot m5): `✓ works · 1.9 s
  · "ok"` through the real /v1/ai/generate path.
- Offline suite after the fix: **783 passed / 69 skipped**; the
  MIAW_INTEGRATION mimo-web cases re-passed 5/5 against the minted
  session.
