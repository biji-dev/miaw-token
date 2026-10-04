# Kimi web connector research (internal)

Working notes for the `kimi-web` connector — the reverse-engineering
record behind `docs/KIMI-WEB-GUIDE.md` and the provider's fixture tests.
**Internal tier: this file is in `srcExclude` and must never publish.**

Session: 2026-10-04, branch `feat/kimi-web-connector`, account tier
**Free (Adagio)** (user-confirmed). Baseline main @ `be82d19`
(22 connectors, offline 709 passed / 58 skipped).

## Crosscheck round (2026-10-04, post-merge)

- **Chat-history cleanup (gap fixed)**: every gateway turn creates a
  conversation in the account's kimi.ai history. Live-probed
  `POST /apiv2/kimi.gateway.chat.v1.ChatService/DeleteChat` with plain
  JSON `{chatId}` → `200 {"chatId": …}` — now wired as a best-effort
  delete after each turn (also fires when the stream errors mid-turn);
  the stream parser hands the opening frame's `chat.id` to the provider
  via `onChatId`.
- **Error-classification hardening (be82d19 lesson)**:
  `classifyHttpFailure` is structured-first — kimi's JSON `code` field
  decides (unauthenticated → re-login, resource_exhausted → tier, rate
  limit → throttle); a bare HTML 403 (anti-bot/WAF escalation shape) now
  surfaces as a plain honest error naming the anti-bot possibility
  instead of masquerading as a tier error.
- **dynamicModelProviders deliberately excludes kimi-web** (as it does
  deepseek-web/grok-web): the live GetAvailableModels catalog would
  surface the free-tier-gated `k28-agent-preview` in /v1/models — an id
  that answers `resource_exhausted`. The curated static trio +
  `KIMI_WEB_MODEL_SPECS` pin is the honest list; re-pin on catalog
  rotation.
- keys-and-tokens.md caught up (seven-bridge table + token-file row);
  guide trade-off rewritten for the auto-delete.

## Verification record (2026-10-04)

- Offline: **745 passed / 64 skipped** (baseline 709/58; +36 tests —
  27 core provider fixtures, 2+3 catalog/completeness, 2+3 server env/
  token-file, 2 CLI wizard, +6 gated integration cases skipping
  offline).
- Live (`MIAW_INTEGRATION=1`): kimi cases **8/8** — kimi API regression
  green; kimi-web generate 2.6s "ok" + stream 13 deltas; identity
  echoes exact (`k2d6-chat`, `k2d6-chat:thinking`, `k3-agent` — K3
  self-reports "I'm Kimi K3, developed by Moonshot AI"); multi-turn
  flatten recalls a codename set two turns earlier; bogus token →
  real refresh exchange → honest `KimiWebSessionExpiredError` in 329ms.
- Playground E2E: sidebar Kimi Web Chat group (3 models); Connect
  drawer shows the 23rd platform under Moonshot AI with WEB · SESSION;
  card Test "✓ works · 2.9 s · ok"; streamed compare round-trip
  "miaw kimi web ok" in 3.15 s; `/docs/kimi-web` serves 200 after
  `docs:site`.
- **Write-back verified live**: the gateway's first generation ran the
  refresh exchange and updated `.kimi-web-token.env` — the access
  token went from the expired 900s browser capture to a fresh 30-day
  mint.
- 429/Retry-After could not be triggered on demand without hammering
  the account (single-user framing) — the mapping is pinned by unit
  tests (`KimiWebRateLimitError` carries retryAfterSeconds + retryAt).

## Pre-capture hypotheses (chopper1026/kimi2api, MIT, May 2026 — verify live)

The two previous web sessions proved every public reference wrong on
some wire detail (grok was a WS gateway not REST; deepseek's PoW docs
were wrong on padding AND constants), so everything below is hypothesis
until the capture manifest confirms it:

- Chat runs over the **Connect protocol** (gRPC-JSON over HTTP):
  `POST /apiv2/kimi.gateway.chat.v1.ChatService/Chat` with
  `Content-Type: application/connect+json` +
  `Connect-Protocol-Version: 1`. Request body = connect frames
  (`0x00` flag byte + 4-byte big-endian length + compact JSON).
  Response = framed stream; flag `& 0x80` = end-of-stream trailer.
- Request JSON: `{scenario ("SCENARIO_K2D5"-style), tools, message:
  {role:"user", blocks:[{message_id:"", text:{content}}]},
  options:{thinking}, kimiplusId?, agentMode?}`; multi-turn upstream
  supports `parent_id` continuation.
- Stream events: `event.block.text.content` (content deltas),
  `event.block.think.content` (reasoning deltas), `event.mask`
  (`block.think` | `block.text`), `event.block.multiStage.stages[].{name,
  status}` (`STAGE_NAME_THINKING`), `event.block.text.flags`
  (`thinking` | `answer`), `event.heartbeat`, `event.chat.id`,
  `event.message.{id,role}`, `event.error.message`. No usage field
  observed anywhere.
- Models: `POST /apiv2/kimi.gateway.config.v1.ConfigService/GetAvailableModels`
  body `{}` → `{availableModels: [{scenario, displayName, thinking,
  kimiPlusId, agentMode, description}], defaultScenario}`. kimi2api
  synthesizes ids `kimi-k2.6`, `-thinking`, `-agent`, `-agent-swarm`;
  `-search` = alias with forced `TOOL_TYPE_SEARCH` tool.
- **Token refresh (core design)**: access = JWT (`app_id:"kimi"`,
  `typ:"access"`, `exp`); refresh = opaque string. Exchange:
  `GET /api/auth/token/refresh` with `Authorization: Bearer <refresh>`
  → `{access_token}`; expiry parsed from JWT claims, 300s refresh
  buffer; on 401 → force refresh → retry once.
- Headers: `Authorization: Bearer …`, `X-Msh-Platform: web`,
  `X-Msh-Device-Id` (19-digit numeric, leading 7),
  `X-Msh-Session-Id` (19-digit numeric, leading 17x), `R-Timezone`,
  browser UA, `Origin: https://www.kimi.com`.
- Tier check: `POST /apiv2/kimi.gateway.order.v1.SubscriptionService/GetSubscription`
  body `{}` (truthy `subscription` = valid token).
- Anti-abuse: 429 + `Retry-After` (float seconds or HTTP-date); no
  PoW/captcha documented. kimi2api speaks plain httpx → no TLS wall
  expected; node transport is the default plan, resident Chrome only if
  the live probe is walled.

## Capture log

- **Domain correction (2026-10-04, live):** the roadmap/kimi2api base
  `www.kimi.com` serves the app, but the signed-in session routes to
  **`www.kimi.ai`** client-side for international accounts (both hosts
  answer 200 with the same Express app — kimi.com is the CN-first door,
  kimi.ai the international one; identical `x-internal-adhoc-canary`
  headers). The connector's default base URL is therefore
  `https://www.kimi.ai`; localStorage/cookies for the login live on that
  origin. First capture attempt targeted kimi.com and detected the login
  only via host-agnostic traffic lifting; re-ran against kimi.ai.
- Capture artifacts: `.kimi-web-capture-manifest.json` (59 requests, 1
  Chat exchange — the user sent "miaw" with the default model at default
  settings) + `.kimi-web-token.env` session blob.
- localStorage keys of interest: `access_token`, `refresh_token`,
  `msh_user_id`, `msh_user_subscription_data` (plus analytics noise).
  Cookies are Google SSO + Cloudflare `__cf_bm` — **not needed** by the
  API (probes pass without any cookie).

## Live-verified constants (2026-10-04, free Adagio account)

Every kimi2api hypothesis re-verified; divergences marked ⚠.

### Transport

- **Plain node fetch passes** — no TLS wall, no cookies, no
  `x-msh-shield-data`, no `x-traffic-id`. Minimal working header set for
  Chat: `authorization`, `content-type: application/connect+json`,
  `connect-protocol-version: 1`, `x-msh-platform: web`,
  `x-msh-device-id`, `origin`/`referer`. The capture's browser headers
  (`x-msh-shield-data: sg:…`, `x-msh-version: 2.3.0`, `x-language`,
  `x-traffic-id`, `r-timezone`, sec-ch-ua) are browser cosmetics —
  none are required. ⚠ kimi2api sent a fuller set; not needed.
- Cloudflare fronts the host (`server: cloudflare`, `cf-ray`) but does
  not challenge node fetch for these endpoints.

### Auth / tokens (the core)

- Both tokens are **JWTs** (RS256; ⚠ kimi2api treats refresh as opaque):
  claims `{app_id: "kimi", typ: "access"|"refresh", exp, iat}`.
- Browser-minted access token TTL = **900s**; ⚠ **refresh-minted access
  token TTL = 30 days** (2 592 000s) — refresh once, then use for a
  month. Refresh token TTL ≈ 90 days.
- Refresh exchange (verified from node, repeatedly): `GET
  /api/auth/token/refresh` with `Authorization: Bearer <refresh JWT>` →
  `200 {"access_token": "<jwt>"}`.
- Auth failures on API calls: **HTTP 401** + JSON body (content-type
  text/plain) `{"code":"unauthenticated","message":"invalid user token:
  …"}`. Message distinguishes shapes: malformed token, `"token type
  mismatch: got \"refresh\", want \"access\""` (sending the refresh
  token as a chat bearer), expired. → classify on status 401 +
  `code === 'unauthenticated'`: refresh once and retry; refresh failure
  = honest re-login error.
- Device id: the browser's real `X-Msh-Device-Id` (19-digit numeric,
  leading 7) is harvested into the session blob and replayed. Session id
  header (`X-Msh-Session-Id`, 19-digit leading 17x) is minted per
  process; neither is validated for authenticity (random values pass).

### Chat protocol (Connect / gRPC-JSON)

- `POST /apiv2/kimi.gateway.chat.v1.ChatService/Chat`,
  `application/connect+json` + `Connect-Protocol-Version: 1`. Request
  body = ONE connect frame: `0x00` flag byte + 4-byte big-endian length
  + compact JSON (364 bytes captured).
- Request JSON (captured verbatim, then minimized live):
  ```json
  {
    "scenario": "SCENARIO_CHAT",
    "tools": [],
    "message": {
      "role": "user",
      "blocks": [{"message_id": "", "text": {"content": "…"}}],
      "scenario": "SCENARIO_CHAT",
      "is_goal": false
    },
    "options": {"thinking": true, "reasoning_effort": "REASONING_EFFORT_LOW", "model": "k2d6-chat"},
    "project_id": ""
  }
  ```
  Agent models add `"kimiplusId": "ok-computer"` + scenario
  `SCENARIO_OK_COMPUTER`. The browser sent `tools: [TOOL_TYPE_SEARCH,
  TOOL_TYPE_CRON_JOB]`; `[]` works (we send none — no search).
  `options.enable_plugin` is browser-only, omitted. ⚠ kimi2api's
  `SCENARIO_K2D5` and top-level `kimiplusId`/`agentMode` shapes are
  outdated — the live selector is `options.model` + `scenario`.
- Response = framed connect stream (flag byte + BE32 length + JSON per
  frame; flag `& 0x80` = end-of-stream trailer). 82 frames for the
  captured trivial turn:
  - `{"heartbeat": {}}` keepalives
  - `{"op":"set", "chat": {id, name…}}` chat creation (id = UUID)
  - `{"op":"set", "mask":"chat.lastRequest", …}` options echo
  - `{"op":"set", "message": {…}}` system + user echo; assistant
    message appears with `status: "MESSAGE_STATUS_GENERATING"`
  - `{"op":"set", "mask":"block.multiStage"|"block.stage", "block":{…}}`
    — `STAGE_NAME_THINKING` with `STAGE_STATUS_START` → `_END`
  - `{"op":"set", "mask":"block.think", "block":{"id":"3","think":{"content":"The"}}}`
    first reasoning snapshot (new block, initial content)
  - `{"op":"append", "mask":"block.think.content", "block":{"think":{"content":" user"}}}`
    reasoning deltas (content IS the delta)
  - `{"op":"set", "mask":"block.text", …}` + `{"op":"append",
    "mask":"block.text.content", …}` same for content (answer block
    `parentId: ""`)
  - `{"op":"set", "mask":"message.status", "message":{"status":"MESSAGE_STATUS_COMPLETED"}}`
    the completion signal
  - `{"done": {}}` then `{}` (empty frame), then the trailer
- **No usage anywhere** on the surface (grok-web precedent: no token
  counts).
- In-stream errors arrive as a normal frame:
  `{"error":{"code":"resource_exhausted","details":[{"type":"common.error.v1.ErrorDetail","value":"<base64 protobuf: locale + message>"}]}}`
  — free-tier K2.8 answered `resource_exhausted` decoding to "Too many
  people are chatting with Kimi; a subscription will grant you
  priority…". Decode by stripping non-printable bytes from the base64
  payload (fields: locale string + message string).

### Model catalog (GetAvailableModels, live 2026-10-04)

`POST /apiv2/kimi.gateway.config.v1.ConfigService/GetAvailableModels`
body `{}` (plain `application/json` works for unary calls) → 3 models on
the free account — ⚠ the roadmap's observed ids (`kimi-k2.6*`) are all
dead, and so are kimi2api's:

| id | displayName | scenario | reasoning efforts | notes |
| --- | --- | --- | --- | --- |
| `k2d6-chat` | Instant | `SCENARIO_CHAT` | NONE, LOW (default LOW) | default chat model; verified completing thinking-off AND thinking-on |
| `k3-agent` | K3 | `SCENARIO_OK_COMPUTER` (+`kimiplusId:"ok-computer"`) | LOW, HIGH (default), MAX | flagship; **verified completing on free tier** (think + text); XL context 1M needs LEVEL_ADVANCED; swarm needs LEVEL_BASIC |
| `k28-agent-preview` | K2.8 Preview | `SCENARIO_OK_COMPUTER` | LOW, HIGH, MAX | **free-tier gated**: `resource_exhausted` → un-curated |

Plus `defaultScenario: {scenario: SCENARIO_CHAT, model: k2d6-chat}`,
`defaultAgentModel: k3-agent`.

### Tier check (honest errors)

`POST /apiv2/kimi.gateway.membership.v2.MembershipService/GetSubscription`
body `{}` (⚠ v2 membership service, not kimi2api's order.v1) →
`subscription.goods.title: "Adagio"`, `membershipLevel: "LEVEL_FREE"`,
`useRegion: "REGION_OVERSEA"`, `balances[]` (FEATURE_OMNI credits).
Curration reflects LEVEL_FREE reach, verified by completing turns.

### Curation (free Adagio, live-verified)

- `kimi-web/kimi-chat` → providerModel `k2d6-chat` (thinking false,
  effort NONE) — completes, exact echo
- `kimi-web/kimi-chat-thinking` → `k2d6-chat:thinking` (thinking true,
  effort LOW — the browser default) — completes with reasoning split
- `kimi-web/kimi-k3` → `k3-agent` (thinking true, effort HIGH — catalog
  default) — completes on free tier with reasoning split
- `k28-agent-preview` reachable but `resource_exhausted` on free →
  un-curated; errors surface the decoded upstream message honestly

## Live-verified constants

See "Live-verified constants (2026-10-04, free Adagio account)" above —
update `docs/PROVIDER-ROADMAP.md` §5 Surface B from that section when
the connector ships.

## Decoder notes

The login capture's recorder decodes connect frames for the manifest
(`decodeConnectFrames` in `packages/server/src/kimi-web-login.ts`):
walk `[flag(1) | len(4 BE) | payload]`, skip frames with `flag &
0x80`, UTF-8 + JSON.parse each payload. Fixtures for the provider
tests are lifted verbatim from the manifest's decoded frames.
