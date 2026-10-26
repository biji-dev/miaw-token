# MiniMax Agent Web Bridge Guide (`minimax-web` provider)

This guide explains how to route OpenAI-compatible requests through [MiniMax Agent](https://agent.minimax.io) — MiniMax's **free** consumer chat — using a session captured from your own logged-in browser. No API key, no billing: the web chat is free and this connector speaks its native protocol.

The pay-as-you-go API is a separate connector — see the [MiniMax API guide](MINIMAX-GUIDE.md) for that path. The Agent login is **separate** from your platform.minimax.io account.

This is a local, **single-user** path built on your own MiniMax account. Keep it to one account you own — never expose it as a hosted or multi-user SaaS gateway.

## How It Works

```
client ──▶ miaw-token gateway
                │  resolve model minimax-web/<id>
                │  every request carries TWO rotating JWTs
                │  (header token = localStorage._token; query token =
                │   user_detail_agent.token) + an MD5 signature pair:
                │     x-signature = md5(unixSeconds + salt + body)
                │     yy = md5(encodeURIComponent(url) + "_" + body' +
                │              md5(unixMs) + "ooui")
                │  over a fixed-order fingerprint query (user_id is the
                │  18-digit realUserID, uuid, device_id, screen, …)
                ▼
        GET  agent.minimax.io/minimax-cloud/api/v1/agent        (agent id)
        POST agent.minimax.io/minimax-cloud/api/v1/agent/{id}/session
                │  creates a fresh throwaway chat for this turn
                ▼
        POST agent-stream.minimax.io/minimax-cloud/api/v1/session/{id}/message
                │  SSE data:{…} frames — thinking_content /
                │  msg_content deltas; the role:user echo frame is
                │  dropped; usage rides the final assistant frame
                ▼
        DELETE agent.minimax.io/minimax-cloud/api/v1/session/{id}
                │  best-effort cleanup after every turn (covers
                │  failed turns too)
                ▼
        (on 401) POST /v1/api/user/renewal mints a fresh JWT pair,
        written back to the token file — transparent in normal use
```

Plain Node `fetch` passes the API (verified live — no TLS wall, no `sec-fetch` requirement once the signature pair is correct), so no resident browser runs for this provider. The signature recipe is clean-room derived from the site's own JS bundle and pinned by golden-vector tests; if MiniMax ever rotates it, failures surface as a dedicated `MinimaxWebSignatureRejectedError` pointing at the swap surface (`packages/core/src/minimax-web-signature.ts`), not as mystery 400s.

## Setup

Quick path — the interactive helper walks you through it:

```bash
npm run setup minimax-web
```

Manual path — run the login capture and sign in by hand:

```bash
npm run auth:minimax-web
```

A Chrome window opens on a persistent profile (`.minimax-web-profile`). Sign in with your MiniMax Agent account and complete any verification step in the window. The script then reloads once to record the app's init traffic, sends a short capture message **automatically**, scans the site's own JS bundles for the signing code (the clean-room source), and writes:

- `.minimax-web-token.env` (mode 0600, gitignored) — `MINIMAX_WEB_TOKEN=<session blob>` with the JWT pair, the fingerprint params lifted from live traffic, and the captured user agent.
- `.minimax-web-capture-manifest.json` (mode 0600) — a redacted protocol record for the internal research doc.

Then enable the provider (the default is on, so usually nothing to do) and restart the gateway:

```bash
# .env
ENABLE_MINIMAX_WEB_PROVIDER=true
# MINIMAX_WEB_TOKEN is read from the environment if set; otherwise the token
# file above is used. MINIMAX_WEB_BASE_URL overrides the site URL and moves
# BOTH hosts (the SSE host derives via the agent.→agent-stream. swap; the CN
# endpoint agent.minimaxi.com can be switched here; untested from this repo).
```

A manual fallback exists: paste the JWT from a signed-in tab's `localStorage._token` into `MINIMAX_WEB_TOKEN`. The connector then bootstraps your identity live (realUserID via the user-info endpoint) and synthesizes the remaining fingerprint — but a full capture is preferred because it replays the exact identity the site itself used.

## Models

Curated to what the **free (Go) tier actually completes**, pinned from the live `GET /minimax-cloud/api/v1/config` catalog — **re-pinned 2026-10-22**: `MiniMax-M3.1-Flash` graduated from `-Preview` (same effort-ladder shape, live-verified on the new id) and the M2.7 pair left the registry (session create answers 1406010011 "explicit model is not registered") — both dropped.

| Model id | Wire model | Thinking | Notes |
| --- | --- | --- | --- |
| `minimax-web/minimax-m3.1-flash` | `MiniMax-M3.1-Flash` | forced on (invisible) | 512K ctx (1M option), effort ladder up to `max`; `""`/`thinking` variants upstream |
| `minimax-web/minimax-m3` | `MiniMax-M3` | off | 450K ctx — the plain variant |
| `minimax-web/minimax-m3-thinking` | `MiniMax-M3` + `reasoning: true` | on, streams `thinking_content` | the `:thinking` suffix (kimi-web convention) |
| `minimax-web/image-01` | connector tool (id hidden; image-01 family) | — | image generation — see the Image Generation section below |

Thinking models stream their reasoning as `reasoning_content` deltas, split from the answer. The connector refuses un-curated ids instead of falling back to stale ones.

## Image Generation

`minimax-web/image-01` serves `POST /v1/images/generations` through the SAME
signed chat bridge as the chat models — image generation is an **agentic
tool loop**, not a dedicated endpoint: the chat model (M3.1-Flash)
reads the prompt, calls MiniMax's internal `connector__matrix__generate_image`
tool in its Agent workspace, and the generated JPEG resolves through the
Agent drive to a pre-signed public Aliyun OSS URL (~2 h validity). The
connector extracts the tool's node ids from the turn's SSE frames and
resolves each via the drive download-url API. The composer's "Image
Generation" button in the web UI is cosmetic — the wire is prompt-driven
(which is why the connector works without it).

The model id is ours: the upstream image model id never appears on the wire
(the connector tool hides it); `image-01` is named after the PAYG lane's
image-01 family for recognizability, and its resolution/aspect behavior is
consistent with that family.

Param contract (an unsupportable value is an honest 400, never a silent
default):

| Param | Rule |
| --- | --- |
| `prompt` | required — the agent REWRITES it, and live-verified it can SUBSTITUTE subjects, not just decorate (a "two photos of a blue ceramic coffee mug" prompt produced tabby cats, one with a mug in frame); count/aspect/resolution stay exact, subject fidelity is approximate — if the exact subject matters, prefer the PAYG `minimax` / `minimax-token-plan` image lanes |
| `size` | optional, default `1024x1024` — maps to the tool's aspect ratio (`1:1`, `16:9`, `9:16`, `4:3`, `3:4`, `21:9`) + the resolution ladder (long side <2048 → 1K, <4096 → 2K, else 4K); the ratio must match a served ratio within ~2% — `1536x1024` (3:2) is a 400; verified live: `1024x1024` → 1024×1024, `2752x1536` → 2752×1536, `2400x1792` → 2400×1792 |
| `n` | optional, default 1, max 4 — ONE agentic turn batches the count (the agent issues them as one tool call, live-verified 2/2); if the agent under-delivers, the request fails honestly (no padding) |
| `response_format` | `b64_json` (default — the OSS URL is public, the connector downloads and base64s) or `url` (the pre-signed OSS URL verbatim, valid ~2 h) |
| `quality`, `output_format` | honest 400s (no knobs; the container is upstream-decided per render — JPEG and PNG both live-observed 2026-10-26) |

Latency & cost: ~25 s for one 1K image, ~50 s for a 2×2K batch, 50–85 s for
the full turn (agent-loop overhead). Each turn costs ~19–23k tokens on the
Go tier's `general` window (the Agent system prompt alone is ~16k input) —
image turns DO draw that window down, unlike the PAYG token-plan lane.

Every GENERATION render carries a **baked "Generated by MiniMax AI"
watermark** bottom-center (white text, dark outline; the tool exposes no
toggle) — the web lane differs from the PAYG `/v1/image_generation` lane
here. If clean pixels matter, treat it as a hard constraint (edit renders,
below, came back unwatermarked in live checks — but treat that as observed
behavior, not a promise).

Failure modes: a turn where the agent answers in text instead of generating
is an honest no-image error (the message carries the agent's reply head);
fewer images than requested is an honest undercount error (no padding); the
shared `MinimaxWeb*` error classes cover session/rate/signature failures
exactly like chat — see [Common Failures](#common-failures).

## Image Editing

`minimax-web/image-01` also serves `POST /v1/images/edits` — the SAME
agentic tool loop, with the reference image(s) steering the tool's
`input_urls` parameter (live-captured + wired 2026-10-26, edit-campaign E7;
the E2-era rider probe first spotted the upstream wiring). The connector
builds an edit steering preamble naming the reference URL(s) and resolves
the edited asset exactly like generation (node id → drive download-url →
pre-signed public OSS URL, ~2 h) — both `response_format`s are real.

How references travel (all live-pinned 2026-10-26):

- **`image` must be public http(s) URL(s)** — string or array, 1–4 entries.
  The tool's `input_urls` parameter is a URL-driven string array with NO
  upstream count cap (2 references live-proven in one edit).
- **MiniMax-internal OSS URLs pass through verbatim** (pre-signed `Mavis/…`
  URLs are read directly by the tool's service).
- **Arbitrary external URLs get bridged by the agent**: the tool's service
  fails them per-request ("input_urls could not be read or decoded"), and
  the agent recovers by downloading the file into its workspace, re-uploading
  it via its runtime's `mcode-tools upload-temp-url`, and retrying with the
  returned `temp_url`. The connector's preamble carries that recovery recipe
  explicitly whenever a reference is not on the internal OSS host, so the
  bridge is deterministic rather than agent-initiative.
- **Base64 / data-URLs are an honest 400.** The gateway has no upload lane
  of its own (upload-temp-url lives inside the agent's runtime), and a
  prompt-carried data-URL would force the chat model to emit ~150k tokens
  of tool args against the free tier's ~20k window. Host the reference
  publicly and pass its URL — same posture as the other url/b64-asymmetric
  connectors.

Param contract (edits):

| Param | Rule |
| --- | --- |
| `image` | required — public http(s):// URL(s), 1–4 entries (array or single string); base64/data: entries are a 400 |
| `prompt` | the edit instruction — the agent rewrites it into a detailed tool prompt; identity preservation rides the preamble ("keep the subject recognizable") plus the model's i2i behavior (live-verified: beanie→scarf and scarf→bowtie edits kept the same cat through 3 chained turns, and a 2-ref composite took the cat from one URL and the logo from the other) |
| `size` | same mapping as generation — and it WINS over the reference's own aspect (live: 1:1 reference + `1280x720` steering → 1376×768 output); default `1024x1024` |
| `n` | same as generation — one turn batches edited variants, 1–4 |
| `response_format` | same as generation (`b64_json` default / `url` verbatim) |
| `quality`, `output_format`, `mask` | honest 400s (no knobs; identity-preserving i2i, no region mask) |

Edit-turn facts (live 2026-10-26): ~65–80 s per turn, ~26k tokens drawn from
the same Go-tier window as chat/generation; edits chain (an edit's output
URL feeds the next edit's `image`); edit renders came back **without** the
generation watermark in every live check (3/3 vision-checked); the container
varies per render (JPEG and PNG both observed).

## Token Refresh, Rate Limits & Anti-Abuse

- **Session lifetime**: the JWT pair lives ~40 days. On 401 the connector renews once via `POST /v1/api/user/renewal` and persists the fresh pair — transparent in normal use.
- **Honest re-login**: when renewal cannot restore access (or the egress IP trips the region gate — an empty-body 401), requests fail with `MinimaxWebSessionExpiredError` naming the fix: `npm run auth:minimax-web`. No silent fallbacks.
- **Signature churn**: a `MinimaxWebSignatureRejectedError` means the web bundle rotated its signing recipe — re-derive per the internal research doc; only the isolated signature module changes.
- **Rate limits**: the free tier throttles; 429s surface with the named retry time when `Retry-After` is present, and in-stream errors (rate limits, credit exhaustion) are classified honestly (`MinimaxWebRateLimitError` / `MinimaxWebTierError`).
- **History cleanup**: every turn creates a chat in your Agent history; the connector deletes it best-effort after the turn, including failed turns.

## Tradeoffs

- **Flattened multi-turn**: each gateway turn is a fresh chat with the whole history in one prompt — context is limited by the surface's prompt handling, not a real conversation state.
- **No parameter mapping**: the web surface takes no temperature/max-tokens (max_tokens is ignored, like the other web bridges); model selection is the catalog id, thinking is the `:thinking` suffix.
- **Usage is real**: the final assistant frame carries token usage; the connector maps it to `prompt_tokens = input + cache_read + cache_write` and `completion_tokens = output`.
- **Image turns inherit the agentic loop**: the agent rewrites prompts, the
  watermark is baked in, batching the count into one tool call (vs one image
  per call) is at the agent's discretion, and every turn pays ~16k tokens of
  fixed system-prompt overhead.

## Common Failures

| Symptom | Cause | Fix |
| --- | --- | --- |
| `MinimaxWebSessionExpiredError: … empty 401` | Token spent (or egress-IP region gate) | Re-run `npm run auth:minimax-web`; check your exit IP is overseas for the intl endpoint |
| `MinimaxWebSignatureRejectedError` | The site rotated its signing recipe | Re-derive the signature module (see the internal research doc) |
| `Unknown MiniMax Agent web model "…"` | Un-curated or stale id | Use one of the five curated ids above |
| `MiniMax Agent rejected the model selection (invalid reasoning_effort …)` | The per-model object shape changed upstream | The curated set needs a bump — see the internal research doc |
| `MinimaxWebRateLimitError` | Account throttled / concurrency cap | Wait for the named retry time; avoid parallel turns |

## Automated Coverage

- `packages/core/src/minimax-web-signature.test.ts` — golden vectors pinning the signature recipe (query order, the op_ticket signed-but-not-sent asymmetry, per-family URL scopes, the second-floored clock).
- `packages/core/src/minimax-web-provider.test.ts` — credential parsing, model objects, the SSE parser (live-fixture pinned: echo drop, thinking split, usage math), error classification, and the provider behaviors (turn lifecycle, renewal-on-401 with write-back, delete-after-turn, honest errors).
- `packages/core/src/minimax-web-provider.test.ts` image suite — the steering
  preamble (count/aspect/resolution forms), size mapping (aspect snap +
  resolution ladder), node-id extraction (the 3-level tool-result parse + the
  regex fallback), the b64/url lanes, the guard rejects, no-image/undercount
  honesty, and renewal-on-401.
- `packages/core/src/minimax-web-provider.test.ts` edit suite (E7) — the edit
  steering preamble (internal fast path, external bridge clause, multi-ref
  forms), the internal-URL predicate, the failed-call→re-upload-retry wire
  shape (failed `input_urls` results skipped, only the retry's node id
  resolves), and the edit guard rejects (mask, base64/data:, >4 refs, knobs).
- `packages/ai` completeness/catalog fixtures — the descriptor and enable plumbing light up `minimax-web/minimax-m3`.
- `packages/server` — the token-file loader and a `MIAW_INTEGRATION=1` live case (generate + stream + flattened multi-turn + the honest re-login error on a bogus JWT).
