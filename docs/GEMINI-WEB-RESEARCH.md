# Gemini Web protocol research (internal)

Working notes for the `gemini-web` bridge. Not part of the published site.
Verified against the live frontend during development; sources listed at the
bottom. **Update this file when live verification changes any constant.**

## Live-verified facts (2026-09-24, free-tier account)

- Plain **Node fetch (undici) is NOT TLS-walled** by gemini.google.com —
  the node transport works; the browser transport stays the default for
  resilience only. (Playwright's `context.request` API context, however, IS
  rejected connectionless — the login capture validates via the parked page,
  never via `context.request`.)
- **DBSC: cookie seeding into Chromium fails** — seeding the captured
  `.google.com` jar into a fresh Chromium profile leaves the cookies intact
  in the jar, but Google serves the SIGNED-OUT app variant (WIZ_global_data
  carries cfb2h/FdrFJe but no SNlM0e; landing-page content in the shell).
  Device Bound Session Credentials bind the browser session to the device.
  Consequence: the resident agent never seeds — it rides the native login
  profile; pasted sessions use the node transport.
- **RotateCookies 401s for copied jars (verified 6h post-capture)** — the
  node transport works only inside the PSIDTS validity window (~30 min);
  `POST /RotateCookies` with the captured jar answers 401, so remote
  re-minting is impossible for DBSC-bound sessions. The rotation code stays
  as best-effort (harmless 401 → keeps old cookies) but the **durable
  session is the native login profile**: the resident browser renewed its
  credentials automatically after 6+ idle hours and answered normally.
- Bootstrap scrape: the `/app` HTML matched `"SNlM0e"\s*[:,]\s*"…"` (accept
  both separators; a colon-only regex failed live).
- `otAQ7b` registry returned 3 entries on a free-tier account:

  | name | display | modelId | modelNumber | capacity/field |
  | --- | --- | --- | --- | --- |
  | `flash-lite` | 3.5 Flash-Lite | `8c46e95b1a07cecc` | 6 | 4/12 |
  | `flash` | 3.6 Flash | `56fdd199312815e2` | 1 | 4/12 |
  | `pro` | 3.1 Pro | `e6fa609c3fa255c0` | 3 | 4/12 |

- Named-model routing (header `x-goog-ext-525001261-jspb` + inner[79]) and
  the `auto` no-header path both answer correctly; `pro` streamed one
  thoughts chunk (candidate[37] parsing confirmed).
- Temporary-chat flag inner[45]=1 caused no model restriction.
- Multi-turn flatten ("capital of France" → Paris → "what river" → Seine)
  preserved context correctly.

## The wire protocol (batchexecute family)

Everything rides on Google's internal RPC-over-HTTP ("batchexecute")
protocol:

- **Init/bootstrap** — `GET https://gemini.google.com/app?hl=en` returns the
  SPA shell; `WIZ_global_data` (serialized either as `{"key":"value"}` or
  `["key","value"]` arrays — parse both) carries:
  - `SNlM0e` → the `at` access token (missing ⇒ signed out)
  - `cfb2h` → build label (`bl` query param)
  - `FdrFJe` → session id (`f.sid` query param)
  - `qKIAYe` push id, `TuX5cc` language (unused by the bridge)
- **Generate** — `POST
  …/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate`
  with query `at, hl=en, _reqid=<rand 10000-99999>, rt=c, bl, f.sid` and a
  form body `at=…&f.req=<json>`.
- **Model registry** — `POST …/_/BardChatUi/data/batchexecute?rpcids=otAQ7b`
  (`source-path=/app`) with `f.req=[[["otAQ7b","[]",null,"generic"]]]`.
- **Cookie rotation** — `POST https://accounts.google.com/RotateCookies`
  with the exact body `[000,"-0000000000000000000"]`, content-type JSON,
  origin `https://accounts.google.com`; the new `__Secure-1PSIDTS` arrives in
  `Set-Cookie`. ~30-minute cadence in the web app; 200-without-cookie means
  still valid. The bridge rotates every 25 min in node transport; the
  resident browser rotates by itself.
- **Multi-account** — secondary accounts rewrite paths to
  `gemini.google.com/u/N/…`; the login capture records the slot from the
  post-login page URL.

### f.req payload

`f.req = [null, "<inner JSON string>"]` where inner is an **81-slot sparse
array** (unknown slots stay null). Slots the bridge sets:

| slot | value |
| --- | --- |
| 0 | `[prompt, 0, null, null, null, null, 0]` (message content) |
| 1 | `['en']` (language) |
| 2 | `['','','',null,null,null,null,null,null,'']` (conversation metadata; empty = new chat) |
| 6 | `[1]` |
| 7 | `1` (streaming flag) |
| 10/11 | `1` / `0` |
| 17 | `[[0]]` |
| 18 | `0` |
| 27 | `1` |
| 30 | `[4]` |
| 41 | `[1]` |
| 45 | `1` (temporary chat — keeps the account history clean) |
| 53 | `0` |
| 59 | request id (uppercased UUID4) |
| 61 | `[]` |
| 68 | `1` |
| 79 | model number (registry `ModelNumber`, default 1) |
| 80 | `1` (thinking flag; `2` = extended thinking) |

### Headers

- `content-type: application/x-www-form-urlencoded;charset=utf-8`,
  `x-same-domain: 1`, origin/referer `https://gemini.google.com`, a real
  Chrome UA, the full `.google.com` cookie header.
- Model routing: `x-goog-ext-525001261-jspb` — a JSPB array built as:
  `[0]=1`, `[4]=<ModelID>`, `[8]=[4,5,6,8]`, `[capacityField-1]=capacity`,
  `[capacityField+2]=ModelNumber`, `[capacityField+3]=1`,
  `[capacityField+4]=<uppercased UUID generation id>` (capacityField is 12 or
  13 from the tier matrix below). Without an entry the header carries only
  the generation id (used for the discovery call too).
- `x-goog-ext-525005358-jspb: ["<uuid>",1]` (per-request tracing),
  `x-goog-ext-73010989-jspb: "[0]"`, `x-goog-ext-73010990-jspb: "[0,0,0]"`.

### Response framing

Body starts with the XSSI prefix `)]}'`. Frames follow either
**newline-delimited** or as a length-prefixed stream (first line is a plain
number array = byte lengths, frames concatenated without separators). The
bridge's scanner (`scanGeminiFrames`) tracks bracket depth outside strings
and handles both. Each frame is a batchexecute envelope array;
`wrb.fr`-tagged records carry the payload at index 2 as a JSON string
(sometimes pre-decoded).

Generation payload layout (indices that matter):

- `[1]` conversation id, `[2]` response id
- `[4][0]` first candidate: `[0]` candidate id, `[1]` text parts (array of
  strings — **cumulative** across frames), `[37][0][0]` thoughts (also
  cumulative)
- `[8][0] === 2` ⇒ final frame
- `[5][0] === 7` ⇒ unauthenticated; `[5][2][0][1][0]` failure string:
  `USAGE_LIMIT_EXCEEDED`, `IP_TEMPORARILY_BLOCKED`, `MODEL_INCONSISTENT`,
  `MODEL_HEADER_INVALID`, …

Deltas are computed client-side by diffing the cumulative text/thoughts —
the same shape chatgpt-web's `add` snapshots use.

### Model registry (rpcid `otAQ7b`)

The user-status payload (JSON string at record index 2):

- `[14]` must be `1000`, else the account cannot select models (blocked).
- `[15]` model entries; per entry: `[0]` opaque ModelID, `[9]`/`[17]`
  ModelNumber (protocol default 1), `[10]`/`[1]` public name,
  `[11]`/`[19]`/`[1]` display name.
- Tier/capacity flags: `[16]` tiers, `[17]` capabilities →
  `(capacity, capacityField)`: tiers 21/22 → (1|2, 13); cap 115 → (4, 12);
  tiers 16 / cap 106 → (3, 12); tiers 8 / cap 19 → (2, 12); else (1, 12).
- Discovery request headers: the model header above (generation id only) +
  `x-goog-ext-73010989-jspb: "[0]"`.

### Session

`GeminiWebSession = { cookie | cookies | psid, psidts?, userAgent?, authUser?, email? }`.
The login capture records the full `.google.com` jar (minus `_ga*`/`__utm*`
analytics) as a raw cookie header. Chromium's Device Bound Session
Credentials make Chromium-extracted cookies short-lived — the bridge's own
persistent profile sidesteps this.

## Endpoint-churn risk (why the browser transport is the default)

- 2026-08: OmniRoute #10751 — the frontend no longer issues requests whose
  URL contains `StreamGenerate`; the app now sends chat traffic through the
  generic `batchexecute?rpcids=<opaque>` dispatcher (observed `PCck7e` in a
  signed-out session).
- Direct POSTs to `StreamGenerate` still work as of 2026-09 (HanaokaYuzu's
  client and the Go proxy both rely on it, both actively maintained).
- Hedge: the resident Chrome runs the fetch in-page on the real origin, and
  all protocol constants live at the top of `gemini-web-provider.ts` — if
  StreamGenerate dies server-side, harvest the new rpcid from the parked
  page's own composer traffic and patch one constant.

## Sources

- HanaokaYuzu/Gemini-API (Python, AGPL — studied, not copied): client +
  constants.py were the source for endpoints, rpcids, header names
  (`x-goog-ext-525001261-jspb`), DEFAULT_METADATA, flag indices, response
  indices, and the PSIDTS auto-refresh design.
- ntthanh2603/gemini-web-to-api (Go, MIT): the 81-slot inner template,
  RotateCookies exact body, `otAQ7b` discovery call + tier/capacity matrix,
  model-downgrade detection notes.
- OmniRoute issue #10751: endpoint-churn evidence.
- dsdanielpark/Gemini-API: cookie-lifetime behavior notes.
