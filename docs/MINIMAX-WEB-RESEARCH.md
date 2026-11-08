# MiniMax Agent web bridge — internal research record (`minimax-web`)

**Status: LIVE-VERIFIED 2026-10-05.** Every fact below was derived from traffic we
captured ourselves from `agent.minimax.io` (headful login capture, persistent profile
`.minimax-web-profile/`, manifest `.minimax-web-capture-manifest.json`) and from the
site's **own live JS bundle** — then cross-checked by live node-side replays with
freshly computed signatures. This document is internal (`srcExclude`d from the docs
site).

## Clean-room discipline (license constraint)

The best public reference, `juangchuank-ops/minimax2api`, is **AGPL-3.0**. It was read
for **protocol facts only** (endpoint paths, header names, parameter shapes) to
corroborate what we captured; **no code was copied, translated, or structurally
derived from it**. The implementation derives from:

1. live captured traffic (the manifest, not the reference repo, is the spec — the
   fifth consecutive web connector where public references proved wrong on details),
2. the site's own production JS bundle (`cdn.hailimo.ai`/`cdn.hailuo.ai` chunk
   `99384-89390448ea86f873.js`, build `mavis-chat/prod-web-va-0.1.200`), where the
   signing code, salt, and fingerprint builder live in the clear,
3. live probes against the site using signatures we computed ourselves.

Where the reference and our capture disagreed, the capture won (several examples
below). Facts the reference got right are noted as corroboration.

## Surface

- Consumer chat: **MiniMax Agent** `https://agent.minimax.io` (intl; CN equivalent
  `agent.minimaxi.com` — untested, env-switchable). Login is SEPARATE from
  `platform.minimax.io` (the PAYG API console — different connector, `minimax`).
- Chat messages stream from a dedicated host: `https://agent-stream.minimax.io`
  (the app swaps the `agent.` prefix only for the SSE message POST; everything else
  stays on `agent.minimax.io`).
- No PoW, no captcha at sign-in or on the wire. No Cloudflare/AWS-WAF TLS wall:
  **plain node fetch passes** (live-proven repeatedly). The reference's mainland-CN
  egress block was not hit (capture exit IP is overseas).

## Auth model — TWO rotating JWTs

- `localStorage._token` — the JWT sent as the **`token` header** on every API call.
- `localStorage.user_detail_agent.token` — a **different** JWT sent as the **`token=`
  query param** in the signed URL. The two rotate independently via renewal and can
  lag each other by one renewal; both stay valid across rotation (an hour-old pair
  replayed fine).
- `realUserID` (`user_detail_agent.realUserID`, an 18-digit id **exceeding 2^53** —
  keep it a string everywhere) rides the `user_id` query param. It differs from the
  JWT `user.id` claim. Bootstrap endpoints (`/v1/api/*`) send `user_id=0`; business
  endpoints (`/minimax-cloud/`, `/matrix/`) require the real id.
- **Renewal exists** (the reference was wrong): `POST /v1/api/user/renewal` (empty
  body) returns `{"data":{"token":"<fresh JWT>"}}`. Live-verified. The app calls it
  on load; the returned token becomes the new query/header token. Our provider
  renews on 401 and writes the fresh token back (both slots).
- JWT lifetime ~40 days (`exp` observed 2026-11-14).

## The signature stack (the hard part — fully decoded)

Derived from the site's bundle (module 65776 = fingerprint builder `mC` + URL
builder `wQ`; module 52724 = the `yy` function; module 2503 = the fetch wrapper
`K` + axios interceptor). Verified byte-for-byte against captured requests and
live with fresh signatures.

Two headers per request, both MD5 (node `crypto`, standard):

- **`x-signature`** = `md5("<unixSeconds>" + "I*7Cf%WZ#S&%1RlZJ&C2" + <rawBodyString>)`
  — salt from the bundle, body is `''` when there is no body.
- **`yy`** = `md5(encodeURIComponent(<urlString>) + "_" + <o> + md5("<unixMsString>") + "ooui")`
  where `o` = the **`JSON.stringify` of the body string** for POSTs with a body
  (yes, double-encoded — the site's yy module has no typeof check, unlike
  x-signature), `'{}'` for GETs and empty POSTs.
- **`x-timestamp`** = unix seconds; the `unix` query param = the same clock reading
  in ms. Critically, the site computes `Date.parse(new Date().toString())` —
  `toString()` has second precision, so **the ms value is always `…000`**. Our
  module floors the same way.
- Query params are built in a FIXED ORDER (order is signature-load-bearing; the
  values come from the captured fingerprint): `device_platform=web, biz_id=3,
  app_id=3001, version_code, unix, timezone_offset, sys_language, lang, uuid,
  device_id, os_name, browser_name, device_memory, cpu_core_num, browser_language,
  browser_platform, user_id, [op_ticket], screen_width, screen_height, token,
  client=web[, region=en]`.
- **The `op_ticket` asymmetry** (the trap that cost the most RE time): the site's
  fingerprint map sets `op_ticket` from `user_detail_agent`; when undefined (our
  account), the SIGNED string contains `op_ticket=undefined` (raw
  `URLSearchParams` stringifies undefined) while the SENT URL **drops** it (the
  send path filters null/undefined). Sign-with, send-without.
- **`<urlString>` scope depends on the call family** (server-side canonicalization
  enforces this — wrong scope = `400 invalid signature`):
  - `/minimax-cloud/*` on `agent.minimax.io`: **relative** `path?query`, params
    include `region=en` ("cloud" family).
  - the SSE message POST on `agent-stream.minimax.io`: **absolute**
    `https://agent-stream.minimax.io/path?query`, params include `region=en`
    ("sse" family — the only absolute one).
  - `/v1/api/*` and `/matrix/*` on `agent.minimax.io`: **relative**, params
    WITHOUT `region` ("account" family).
- The JWT itself must appear in the query (`token=`) AND the `token` header — and
  they are the two DIFFERENT JWTs described above.
- Signatures are deterministic and **not freshness-gated**: a byte-exact replay of a
  one-hour-old request (same URL incl. old `unix`, old signatures) returns 200.

## Chat flow (live-verified end to end from node)

1. `GET /minimax-cloud/api/v1/config` — model list (auth-optional; bogus token
   still 200). Per-account models observed on the free tier (see curation below).
2. `GET /minimax-cloud/api/v1/agent?limit=20…` — per-account agent list; the
   agent id is the misleadingly named `name` field (numeric). The capture account's
   first agent `449132156026985` (display "Mavis") is what the UI's new chats use.
   We reuse the first agent (matches the site's default; `sessionStorage
   mavis:activeAgentId` holds the UI's current one).
3. `POST /minimax-cloud/api/v1/agent/{agent_id}/session` body
   `{"model":{...}}` → `{"session_id":"…","base_resp":{"status_code":0}}`.
4. `POST https://agent-stream.minimax.io/minimax-cloud/api/v1/session/{session_id}/message`
   body `{"content":"<flattened prompt>","model":{...},"turn_id":"<fresh UUID>",
   "worktreeMode":false}` → SSE.
5. **`DELETE /minimax-cloud/api/v1/session/{session_id}`** works
   (`{"success":true}`) — delete-after-turn cleanup is implemented (mimo/kimi
   precedent), covering success, mid-stream errors, and pre-stream exits.

The reference's init-trio requirement (config → agent → channel/connections before
the first message) did not matter for our flow — session create + message worked
without the extra calls.

## SSE frame shapes (captured + replayed)

`data:{...}` frames, blank-line separated, no `[DONE]`. Dispatch by payload keys,
NOT the numeric `type` (the reference warns codes renumber). Frame kinds observed:

- `{"type":10}` — keep-alive, ignore.
- `query_collapse_view` — UI noise, ignore.
- `agent_message` with `role:"user"` — **an echo of our own prompt; must be
  dropped** or the prompt comes back as the answer.
- `agent_message_chunk` — deltas. `msg_content` → content,
  `thinking_content` → reasoning_content (reasoning models only), `thinking_duration_ms`
  rides chunks, `finish:true` + `finish_reason:"stop"` terminates. The terminating
  chunk carries no text.
- `agent_message` with `role:"assistant"` — final restatement with
  `usage:{total_tokens, context_window, input_tokens, output_tokens, cache_read?,
  cache_write?}`. Usage math: `total = (input + cache_read + cache_write) + output`;
  we report `prompt_tokens = input + cache_read + cache_write`,
  `completion_tokens = output_tokens`. Text from chunks is the source of truth; the
  final restatement only contributes usage/finish.
- **In-stream errors**: a `finish_reason:"error"` chunk plus a final assistant
  `agent_message` whose `msg_content` starts with `[Error] 400 {"type":"error",...}`
  (e.g. `invalid reasoning_effort` when the model object is wrong). The parser
  detects this and throws honestly instead of returning the error text as chat.
  **Drift 2026-11-08 (M1 round)**: error restatements no longer carry the
  `[Error]` prefix — the Token Plan 2067 wall arrives bare, `msg_content`
  `"42212:The Token Plan usage limit has been reached. … (2067)"` on a
  restatement whose own `finish_reason` is `"error"`. The classifier now keys
  on the restatement's error finish (prefix optional); answers finish
  stop/normal and never classify. Without the fix the quota wall surfaced as
  the generic "in-stream error before any message text" instead of
  `MinimaxWebTierError` with the upstream detail.

## Models (free tier, live-probed 2026-10-05 — all five complete)

`GET /minimax-cloud/api/v1/config` `models[]` for the account:

| upstream model_id | ctx | thinking | notes |
|---|---|---|---|
| `MiniMax-M3.1-Flash-Preview` | 512000 (1M opt) | forced on, effort ladder `default/low/medium/high/xhigh/max` | NO visible `thinking_content` in chunks; accepts `thinking:{effort}` |
| `MiniMax-M3` | 450000 | switchable, default on | `reasoning:true` emits `thinking_content`; **`thinking:{effort}` is REJECTED** (`invalid reasoning_effort` in-stream) |
| `MiniMax-M2.7` | 200000 | forced on | emits `thinking_content`; minimal object `{provider_id,model_id}` works |
| `MiniMax-M2.7-highspeed` | 200000 | forced on | same |

Model objects that work (verified): M3.1-FP
`{provider_id:"minimax",model_id:"MiniMax-M3.1-Flash-Preview",reasoning:true,thinking:{effort:"default"},context_limit:512000}`;
M3 `{…,reasoning:true|false,context_limit:450000}` (no thinking key); M2.7 pair
`{provider_id,model_id,context_limit:200000}`.

**Curated ids** (kimi-web `:thinking` suffix convention): `minimax-m3.1-flash-preview`
(effort forwarded), `minimax-m3` (reasoning:false), `minimax-m3:thinking`
(reasoning:true, reasoning_content streams), `minimax-m2.7`, `minimax-m2.7-highspeed`.

## Error paths (live-probed)

- **401 with EMPTY body** = identity problem (bad/expired token, wrong `user_id`) or
  egress-IP gate → session-expired error covering both causes, pointing at
  `npm run auth:minimax-web`.
- **400 `{"error":"invalid signature"}`** = signature churn surface (salt/recipe/
  bundle rotation) → dedicated error pointing at this doc.
- **429** = account cooldown (treated as rate limit; parse retry hints when present).
- In-stream `[Error] …` restatements (see above) → upstream errors surfaced as chat
  text; mapped to honest failures.

## Membership / tier facts (capture)

`POST /matrix/api/v1/commerce/get_membership_info` → `plan_type:3`, `has_token_plan:
true`, `token_plan_tier:"Go"`, `tp_remains:420000000000`, expiry ~2026-11-29 —
dedi's account self-reports as the free/Go consumer tier; all four config models
complete on it.

## Storage keys (live)

`_token`, `user_detail_agent` (token/realUserID), `UNIQUE_USER_ID` (uuid),
`sessionStorage tab_device_id` (per-tab 8-digit; the bundle fallback generates
`1e7+rand(9e7)`), `mavis:activeAgentId`. The `mmx_account_*` prefixed keys appeared
pre-login only.

## Crosscheck round (2026-10-05, commit 7a2813b) — live-proven surfaces

- **Stream-host derivation fix**: `MINIMAX_WEB_BASE_URL` previously moved only
  the agent-host calls; the SSE POST stayed on intl `agent-stream.minimax.io`.
  The stream base now derives via the site's own `agent.` → `agent-stream.`
  host swap (explicit `streamBaseUrl` still wins); CN-case pinned offline.
- **Gateway surfaces (real calls)**: `/v1/models` (5 ids), non-stream chat
  (usage real), streamed chat incl. `minimax-m3:thinking` reasoning_content
  (86 chars on a math turn), and the **Anthropic `/v1/messages` bridge**
  (correct message envelope, input/output tokens).
- **Renewal + write-back chain live-proven**: real `POST /v1/api/user/renewal`
  → fresh JWT → server-identical merge → token file rewritten (0600) →
  gateway restart → live turn OK on the renewed pair; the integration suite
  then re-passed 8/8 on the renewed file.
- **Corrupted-header scenario** (valid query JWT + garbage header JWT): business
  calls 401 AND renewal rejects the garbage header with a structured body
  `{"statusInfo":{"code":1000021,"message":"Login failed, please try again
  later"}}` — surfaced honestly as `MinimaxWebSessionExpiredError`. So renewal
  requires a still-valid pair; the write-back trigger in practice is a server
  401 while the pair is merely stale, not corrupted.
- **Bare-JWT bootstrap success path live-proven**: pasting only the header JWT
  discovers realUserID via user/info, synthesizes uuid/device_id, and completes
  a real turn (synthetic fingerprints pass upstream, as the reference claimed).
- **Playground**: Connect card Test ✓ 7.0s ("ok"), streamed round-trip 3.99s
  after the fix.

## Gotchas for future maintainers

- `user_id` as a JS number silently maps to a different account (float64 rounding
  of an 18-digit id) — strings everywhere.
- The `Date.parse(new Date().toString())` second-flooring is load-bearing (ms always
  `…000`); don't "fix" it to `Date.now()`.
- Replay probes must attach the body to fetch — a signature over a body the request
  never carried is the classic false "invalid signature" (cost us an hour here).
- The bundle is unminified-enough to read (`99384-*.js` chunks; search terms: the
  salt, `ooui`, `hasSearchParamsPath`). If `400 invalid signature` ever appears with
  our current recipe, re-capture the bundle and re-derive; the signature module is
  deliberately isolated in `packages/core/src/minimax-web-signature.ts` for exactly
  that swap.
- Reference-corroboration notes: the AGPL repo's endpoint paths, salt, yy/x-signature
  split, user-echo frame, and 401-empty identity signature all matched; its "no
  refresh endpoint", "model object only via operator template", "init trio required",
  and Windows/zh-CN fingerprint defaults did not match our capture.
