# DeepSeek Web — internal protocol research (`deepseek-web`)

Internal notes (excluded from the published site). Everything below was
verified against live traffic captured 2026-10-04 by the capture manifest
recorder built into `packages/server/src/deepseek-web-login.ts`
(`.deepseek-web-capture-manifest.json`, gitignored, secrets redacted).
The public-facing setup path lives in [DEEPSEEK-WEB-GUIDE.md](DEEPSEEK-WEB-GUIDE.md).

## Live-verified protocol constants (2026-10-04)

### Transport and auth

- Base `https://chat.deepseek.com`; the API prefix is `/api/v0/`.
- **Plain node fetch passes.** The site fronts with **AWS WAF + CloudFront**
  (not Cloudflare — the earlier roadmap note was wrong): an `aws-waf-token`
  cookie exists, but the API accepts `Authorization: Bearer <userToken>`
  plus browser-ish headers **without any cookies**. No `bx-ua` /
  `bx-umidtoken` headers ride the requests (that is Qwen's flavor of the
  Baxia SDK), and no `cf_clearance` exists. A resident-browser transport
  is therefore NOT wired; `DEEPSEEK_WEB_TRANSPORT=browser` warns honestly
  and stays on node fetch.
- Request headers that matter (copied from live traffic):
  `x-client-bundle-id: com.deepseek.chat`, `x-client-locale: en_US`,
  `x-client-platform: web`, `x-client-timezone-offset: <seconds>`,
  `x-client-version: 2.5.0`, `x-device-id: <uuid>`, plus the usual UA /
  origin / referer / accept set. A per-provider random UUID device id was
  accepted live.
- **Auth failures are HTTP 200**: the envelope `{"code":40003,"msg":
  "Authorization Failed (invalid token)"}` comes back with status 200.
  Classification must read the JSON, never the status code. Same for the
  `code`/`data.biz_code` pair on success (`0`/`0`).

### The userToken is NOT reliably in localStorage

The roadmap assumed `userToken` from localStorage. Live finding: the
localStorage key `userToken` exists but holds an **appKit wrapper whose
value can be `null` while the site is fully signed in** (the app now keeps
the real token in appKit storage — IndexedDB — and the wrapper does not
mirror it). The first capture therefore grabbed `{"value":null}`.

Robust source (shipped): **lift the Bearer token from a real API request**
the signed-in browser sends (`/api/v0/client/settings` fires constantly),
then validate via `GET /api/v0/users/current` requiring `code === 0`.
The token itself is an opaque base64-ish string (~56 chars), not a JWT.
It is issued by `POST /api/v0/users/oauth/get_token` at login (our user
signed in with Google OAuth) and echoed by `users/current`.

### Session lifecycle

- `POST /api/v0/chat_session/create` with body `{}` →
  `data.biz_data.chat_session.id` (server TTL ~3 days: `ttl_seconds:
  259200`).
- `POST /api/v0/chat_session/delete` with `{chat_session_id}` for
  best-effort cleanup.
- Login flow curiosity: `POST /api/v0/users/auth_token/check_device`
  fires after OAuth; it did not rotate the token during our captures.

### PoW challenge (Baxia per-request)

- `POST /api/v0/chat/create_pow_challenge` — body
  `{"target_path":"/api/v0/chat/completion"}` (the roadmap's "GET with
  Base64 JSON response" was the pre-rotation shape; today it is a POST
  and a plain JSON envelope).
- Challenge envelope:
  `data.biz_data.challenge = {algorithm: "DeepSeekHashV1", challenge,
  salt, signature, difficulty, expire_at, expire_after, target_path}` —
  live values: `difficulty: 144000`, `expire_at` in **milliseconds**
  (`expire_after: 300000`), salt 20 hex chars.
- Solved answer header (decoded from the browser's own traffic):
  `X-Ds-Pow-Response: base64(JSON {algorithm, challenge, salt, answer,
  signature, target_path})` — `answer` is the found nonce (integer).
- Rejection marker: body contains `INVALID_POW_RESPONSE` → retry once
  with a fresh challenge (TQZHR/deepseek2api behavior, kept).
- Freshness: challenges stay usable while `expire_at - 30s > now`
  (port of deepseek2api `pow-utils.js`).

### DeepSeekHashV1 — the actual algorithm (reverse-engineered)

The references disagreed with each other and with the live site:

- `boykopovar/aiodeepseek docs/en/pow.md` claims "Keccak-256" with "23
  rounds instead of 24" and a **leading-zeros**-flavored description; its
  C++ solver is not public.
- Neither plain Keccak-256 (24 rounds) nor SHA3-256 nor any
  rounds×domain×input-template sweep matched the browser's solved
  challenge/nonce pairs.

Ground truth came from the site's own WASM
(`fe-static.deepseek.com/chat/static/sha3_wasm_bg.7b9ca65ddd.wasm`,
public static CDN, zero imports, exports `wasm_deepseek_hash_v1`,
`wasm_solve`, and wasm-bindgen malloc/stack helpers — signatures dumped
with a small section parser):

1. **Input template is canonical**: `salt + "_" + expire_at + "_" + nonce`
   (confirmed by hashing that string through the site's own wasm and
   getting the exact challenge back).
2. **The data section embeds exactly 23 u64 round constants at offset
   26202: the standard Keccak RC table entries RC[1..23]** — the table
   with its FIRST entry dropped, not the first 23 of 24.
3. The final construction (verified against the wasm's own digest of
   `"abc"` and two browser-solved live pairs, all pinned as unit-test
   vectors in `deepseek-web-pow.test.ts`):

   **DeepSeekHashV1 = Keccak-256 sponge with the SHA3-256 domain
   separator (0x06), permutation run 23 rounds driven by RC[1..23].**

   (The "sha3_wasm" filename was the honest hint: SHA3 padding, not the
   original Keccak padding the references implied.)

The pure-TS port solves a worst-case difficulty-144000 challenge in
~630ms (~4.8µs/hash) — no WASM needed at runtime. The wasm-glue fallback
was prototyped during RE (malloc = `__wbindgen_export_0(size, 1)`,
`wasm_deepseek_hash_v1(retptr, ptr, len)`, `wasm_solve(retptr, …) ->
[i32 code, f64 answer]` at stack pointer) and is documented here in case
the scheme rotates again.

### Completion request

```json
POST /api/v0/chat/completion
{
  "chat_session_id": "<uuid>",
  "parent_message_id": null,
  "model_type": "default",
  "prompt": "<flattened conversation>",
  "ref_file_ids": [],
  "thinking_enabled": false,
  "search_enabled": false,
  "action": null,
  "preempt": false
}
```

- **`model_type` is literally `"default"`** for both thinking on and off
  (live bodies) — the web surface exposes ONE model with a thinking flag.
  The two curated public models therefore differ only by the
  `:thinking` providerModel suffix, stripped before sending.
- Multi-turn flatten (TQZHR `utils/prompt.js` template, MIT, confirmed
  live): `messages.map(m => `${ROLE.toUpperCase()}: ${content}`).join("\n\n")`
  with `parent_message_id: null`.
- `search_enabled: false` accepted live (the web UI defaults it ON for
  consumer search; the bridge does not want web-search citations).

### SSE stream shape

`text/event-stream`, `event:` names `ready` / `update_session` / `title`
/ `close` (plus `hint`/`toast` for errors per TQZHR). `data:` frames are
JSON-patch-like:

- Initial snapshot: `{"v":{"response":{...,"fragments":[{"type":
  "RESPONSE"|"THINK","content":"first text",...}],"status":"WIP"}}}`.
- Bare appends: `{"v":" text"}` — appends to the LAST fragment (no `p`,
  no `o`).
- Path append: `{"p":"response/fragments/-1/content","v":"text"}` — note
  **`o` is OMITTED on this path**; an omitted `o` means APPEND, and
  explicit `SET`/`REPLACE` carries a full snapshot to diff (the parser
  initially got this wrong and dropped deltas — caught by replaying the
  recorded frames as fixtures).
- Fragment handover: `{"p":"response/fragments","o":"APPEND","v":[{
  "type":"RESPONSE","content":"M",...}]}` — THINK yields to RESPONSE.
- Housekeeping: `response/fragments/-1/elapsed_secs` (ignore),
  `{"p":"response","o":"BATCH","v":[{"p":"accumulated_token_usage","v":N},
  {"p":"quasi_status","v":"FINISHED"}]}`, then
  `{"p":"response/status","o":"SET","v":"FINISHED"}`, then
  `event: close`.
- Statuses: `FINISHED`, `CONTENT_FILTER`, `CONTEXT_LENGTH_EXCEEDED`,
  `INCOMPLETE`, `TIMEOUT`, `WIP`.
- Usage: `accumulated_token_usage` is the **turn total** (prompt +
  completion, no split) — surfaced as `completion_tokens` with a zero
  prompt and documented as such.

## Reference-project deltas (what the references got wrong)

| Claim | Source | Live truth |
| --- | --- | --- |
| Challenge via GET, Base64 JSON response | roadmap (pre-rotation lore) | POST with `{target_path}` body, plain JSON envelope |
| PoW answer lacks `target_path` / has `datetime` | older write-ups | `{algorithm, challenge, salt, answer, signature, target_path}` exactly |
| "23 rounds" of plain Keccak-256 | aiodeepseek pow.md | 23 rounds but **RC[1..23]** (first constant dropped) and **SHA3 domain 0x06** |
| `userToken` readable from localStorage | roadmap / older projects | appKit wrapper can hold `null` while signed in; lift from live Bearer header instead |
| Cloudflare + `cf_clearance` in front | roadmap | AWS WAF + CloudFront; plain node fetch passes with no cookies |
| `bx-ua`/`bx-umidtoken` needed | qwen precedent | not present on deepseek traffic |

## Verification record (2026-10-04)

- Keccak port: public Keccak-256/SHA3-256 vectors + 2 browser-solved live
  pairs (unit tests).
- Live probe with node fetch: `users/current` 200, challenge → local
  solve (nonce 132267, 602ms) → session create → completion SSE
  "pong" with usage 42 → FINISHED → close; session deleted.
- Full layers: offline suites, `MIAW_INTEGRATION=1` live cases, playground
  E2E — see the roadmap status note (Part B §1, Surface B).
