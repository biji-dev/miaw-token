# MiniMax Provider Guide (`minimax` provider)

This guide explains how to serve MiniMax's models through miaw-token — the official, pay-as-you-go API surface of the **international MiniMax platform**, defaulting to the OpenAI-compatible gateway at `api.minimax.io/v1` (platform.minimax.io accounts).

MiniMax's upstream API is OpenAI-compatible (`/chat/completions` + `/models`). Miaw Token rides the chat surface: the same thin dedicated adapter used for the DeepSeek, MiMo, OpenRouter, Grok, Kimi, and Hunyuan connectors, pointed at `https://api.minimax.io/v1` by default.

This is a local, single-user path. Do not expose it as a hosted or multi-user SaaS gateway.

## Important Boundary

Miaw Token only reads the API key you put in `MINIMAX_API_KEY`. It does not read your MiniMax account, console session, or billing page for this provider.

Requests are forwarded to the official endpoint:

- OpenAI protocol: `POST https://api.minimax.io/v1/chat/completions` (default)

They authenticate with your MiniMax key as a Bearer token. Nothing else is attached — the request body is plain OpenAI chat completions (`model`, `messages`, `temperature`, `max_tokens`, `stream`, plus `stream_options: { include_usage: true }` on streams). No `GroupId` parameter is attached; the international OpenAI-compatible surface takes the bare key (verify against your account if the console shows a group id).

## Keys and billing

MiniMax issues **two key types** on the international platform — pick the right one:

| Key type | Where | What it serves |
| --- | --- | --- |
| **API Key (this connector)** | [platform.minimax.io](https://platform.minimax.io) user center | The pay-as-you-go OpenAI-compatible API at `api.minimax.io/v1` |
| Subscription Key | platform.minimax.io → Account → Billing → Token Plan | The Token Plan seat surfaces (activates with a Plus/Max/Ultra seat) — **not** this connector; served by the `minimax-token-plan` provider (see the Token Plan section below) |

The **Subscription Key does not work** here: this connector speaks the PAYG API surface, and the Token Plan rides its own connector (`minimax-token-plan` — see the section below). If a pasted key keeps getting rejected, check you copied the **API Key**, not the Subscription Key.

**Billing is pay-as-you-go** — requests bill per token against your MiniMax account balance. M3 pricing is **tiered by cumulative input** (per 1M tokens, PAYG list prices):

| Model | ≤ 512k input tier | > 512k input tier |
| --- | --- | --- |
| **M3** (thinking flagship) | $0.30 in / $1.20 out / $0.06 cache-read | roughly **2×** both sides |
| **M2.7** | $0.30 in / $1.20 out | — |
| **M2.7-highspeed** | $0.60 in / $2.40 out | — |

M3's list price is $0.60/$2.40 with a "permanent 50% off" tag bringing it to $0.30/$1.20; `service_tier: priority` costs 1.5× when you need it. Miaw Token passes pricing through untouched — there is no client-side tiering; your invoice reflects the tier your cumulative input lands in. M2.5 and below are the previous generations (still listed on the live catalog, un-curated here). M3.1-Flash-Preview is Token-Plan/MiniMax-Code-only and does not appear on the PAYG catalog at all.

CN accounts (`minimaxi.com` family) are a separate account system with separate surfaces and are out of scope for this connector.

## Token Plan (`minimax-token-plan` provider)

MiniMax's **Token Plan** is the flat-fee subscription — **Plus $22 / Max $55 / Ultra $132 per month** — whose usage is metered at PAYG-equivalent rates against quota windows instead of billing per token: a **5-hour rolling** window and a **weekly** window, both starting at first use, resetting independently, with **no carryover** between them. It serves the same `api.minimax.io` bases as the PAYG connector plus the **Token-Plan-only** `MiniMax-M3.1-Flash-Preview`.

The Subscription Key is **not interchangeable** with the PAYG API Key (MiniMax's docs are explicit, and live probes agree): the catalog is key-gated — `MiniMax-M3.1-Flash-Preview` answers 200 under the Subscription Key and 400 `unknown model` under a PAYG key on the identical request. That is why the plan ships as its own connector (`minimax-token-plan`, the zai-subscription twin-connector precedent) rather than as key-type routing inside `minimax`: both key types share one base and one protocol, so a single credential slot cannot serve both catalogs unambiguously.

Miaw Token only reads the key you put in `MINIMAX_TOKEN_PLAN_API_KEY`; it does not read your MiniMax console, session, or billing page.

**Key acquisition:** sign in at [platform.minimax.io](https://platform.minimax.io) → **Account → Billing → Token Plan** (`/user-center/payment/token-plan`) and copy the **Subscription Key** (prefix `sk-cp-` — PAYG keys are `sk-api-`/`sk-`). This is NOT the user-center PAYG API Key this guide's main connector uses, and the key is only usable once a seat (or Credits access) is active. Quick path:

```bash
npm run setup minimax-token-plan
```

Manual setup:

```bash
MINIMAX_TOKEN_PLAN_API_KEY=your-subscription-key
ENABLE_MINIMAX_TOKEN_PLAN_PROVIDER=true
```

Optional overrides (defaults shown):

```bash
# default (leave unset): https://api.minimax.io/v1 — same host as the PAYG connector
MINIMAX_TOKEN_PLAN_BASE_URL=
# Native /v1/messages surface; default: <MINIMAX_TOKEN_PLAN_BASE_URL>/anthropic
MINIMAX_TOKEN_PLAN_ANTHROPIC_BASE_URL=
# Quota-window snapshot; default: https://www.minimax.io/v1/token_plan/remains
# NOTE the www.minimax.io host — the remains endpoint is NOT on the api.minimax.io chat host
MINIMAX_TOKEN_PLAN_REMAINS_URL=
```

**Models.** The curated set (gateway ids):

| Model | Curated id | Surface notes |
| --- | --- | --- |
| MiniMax M3 | `minimax-token-plan/MiniMax-M3` | Thinking flagship; inline ` thinking…` reasoning on `/v1` |
| MiniMax M2.7 | `minimax-token-plan/MiniMax-M2.7` | — |
| MiniMax M3.1-Flash-Preview | `minimax-token-plan/MiniMax-M3.1-Flash-Preview` | **Token-Plan-only** — 200 under the Subscription Key, 400 `unknown model` under a PAYG key |

Live-verified 2026-10-06:

- `/models` returns the identical **8 PAYG capitalized ids under both key types** — the Token-Plan-only id is **never listed**, even under the Subscription Key. The connector's `listModels` appends it statically so the dynamic sync can route it, and the aggregator allowlist keeps exactly the curated trio.
- On `/v1`, **M3.1-Flash-Preview answers without any reasoning** — no ` thinking` block, no `completion_tokens_details.reasoning_tokens` (the adapter needs no change; the inline splitter just never fires). On `/anthropic` it emits **proper Anthropic `thinking` blocks** with `signature` and `usage.output_tokens_details.thinking_tokens`. M3 keeps its PAYG behavior on both surfaces.
- Ids resolve case-insensitively **only with the full `MiniMax-` prefix** (`minimax-m3.1-flash-preview` works and echoes canonical casing; bare `M3.1-Flash-Preview` → 400 `2013`).
- Chat + SSE shapes are **byte-identical to the PAYG surface** the `minimax` connector parses (inline think-tag reasoning on M3; role frame → coarse deltas → finish_reason on the last content delta → trailing choices-empty usage chunk → no `data: [DONE]`), so the streaming and reasoning notes above apply unchanged.

**Quota windows.** Three ways to read them:

| Where | How |
| --- | --- |
| Console | [platform.minimax.io/console/usage](https://platform.minimax.io/console/usage) |
| Connector key-status | `GET https://www.minimax.io/v1/token_plan/remains` (Bearer auth, **www** host) — wired as the provider's `keyStatus` and rendered as the playground Test line |
| MiniMax CLI | `mmx quota` |

The remains response carries one shared `general` pool (all non-video models share the limit) with both windows side by side: `end_time`/`weekly_end_time` (epoch ms) and `current_interval_remaining_percent`/`current_weekly_remaining_percent` (0-100). The playground Test line renders it as e.g. `5h window 99% left (resets 2026-10-06 15:02 UTC) · weekly 99% left (resets …)` — this is MiniMax's one key-status surface (the PAYG `minimax` connector has none), and no `api.minimax.io` usage route exists.

**Window exhaustion.** Burning a window surfaces MiniMax's documented error **code 2056**: `usage limit exceeded — Please wait for the resource release in the next 5-hour window`. The live body shape is **unobserved** (exhaustion cannot be forced honestly), and the connector surfaces upstream error bodies **verbatim** — whatever arrives with 2056 passes through to the client unchanged, and the Test line's reset times are the honest way to see when the window reopens. The documented remedies: purchased **Credits auto-cover** overage within plan coverage; **upgrade** the plan tier; **switch to the PAYG key** (`MINIMAX_API_KEY`, whose billing is independent of the plan windows); or **wait for the window reset**. Request-rate limits (`1002` rate limit, `1041` conn limit) are **separate** from usage windows — "rate limited before reaching your usage limit" is a documented, non-quota condition.

**Live integration + playground.** The integration suite carries a generate + stream case on `minimax-token-plan/MiniMax-M3.1-Flash-Preview` (4096 budget, 300s envelope) plus an identity crosscheck and a native `/anthropic` probe — all gated on `MIAW_INTEGRATION=1` and the Subscription Key in `.env`:

```bash
MIAW_INTEGRATION=1 npm run test:integration
```

In the playground, the card's **Test** action makes a real generation and then adds the quota-window detail line from the remains endpoint (both windows' remaining percent + reset times) — the same result-only Test the PAYG card shows, plus this connector's key-status readout.

## Setup

Quick path — the interactive helper explains the steps, opens the platform, and writes the pasted key:

```bash
npm run setup minimax
```

Manual setup: sign in at [platform.minimax.io](https://platform.minimax.io), create an **API Key** in the user center (not the Subscription Key), and paste it into `.env`:

```bash
MINIMAX_API_KEY=your-minimax-key
ENABLE_MINIMAX_PROVIDER=true
```

Optional base-URL override (CN-account surfaces are out of scope — the default international gateway is what platform.minimax.io keys serve):

```bash
# default (leave unset): https://api.minimax.io/v1
MINIMAX_BASE_URL=
```

Start Miaw Token:

```bash
npm run dev
```

To connect third-party clients to this provider through Miaw Token, see [THIRD-PARTY-CLIENTS.md](THIRD-PARTY-CLIENTS.md).

## Models

The curated static set keeps the sidebar usable before the first live sync:

| Model | Curated id |
| --- | --- |
| MiniMax M3 | `minimax/MiniMax-M3` |
| MiniMax M2.7 | `minimax/MiniMax-M2.7` |

**Live-verified 2026-10-02:** the PAYG `/models` listing carries 8 ids and the canonical casing is **capitalized** — `MiniMax-M2`, `MiniMax-M2.1`, `MiniMax-M2.1-highspeed`, `MiniMax-M2.5`, `MiniMax-M2.5-highspeed`, `MiniMax-M2.7`, `MiniMax-M2.7-highspeed`, `MiniMax-M3`. The chat endpoint accepts ids case-insensitively (a lowercase `minimax-m3` works) but echoes canonical casing, so the dynamic sync is allowlisted to the exact-cased curated pair — the still-listed M2/M2.1/M2.5 generations and the highspeed variants never route (widen the allowlist in `packages/core/src/minimax-provider.ts` to serve them). The curated map is swappable in `packages/core/src/models.ts` when MiniMax ships new ids.

M3 is a **thinking model with a twist**: MiniMax sends **no `reasoning_content` field** — the reasoning arrives INLINE in the content, wrapped in a leading `<think>…</think>` block. The adapter splits it back out: streaming reasoning rides `reasoning_content` deltas (the kimi/hunyuan convention; tags split across chunk boundaries are handled) and non-stream content is stripped to the answer-only text. Reasoning tokens bill as output and are broken out in `usage.completion_tokens_details.reasoning_tokens` (with `prompt_tokens_details.cached_tokens` on the input side). **Reasoning shares the `max_tokens` budget** — live: a 64-token cap came back `finish_reason: "length"` with all 64 tokens spent on reasoning and an empty answer, so budget ≥4096 for anything real (the integration cases use 4096 and 16384).

## Local Integration Test

**All MiniMax surfaces below were crosschecked live with a funded key on 2026-10-02:** `GET /v1/models` (the 8-id capitalized catalog; the allowlist carves out exactly the curated pair), `/v1/chat/completions` non-stream on MiniMax-M3 (model echo, `<think>` block inside the message content, usage with `completion_tokens_details.reasoning_tokens` + `prompt_tokens_details.cached_tokens`, `service_tier`, and MiniMax's legacy `base_resp: {status_code: 0}` envelope), SSE on MiniMax-M3 (role frame → content deltas carrying the `<think>` block → trailing **choices-empty usage chunk** with `usage: null` on the content chunks → **stream ends without `data: [DONE]`**; chunking is coarse — the whole think block and answer arrive in a few large deltas), the bad-key 401 body, the `MIAW_INTEGRATION=1` cases (generate 2.3s + stream + the identity crosscheck: echo `MiniMax-M3`, self-report "created by MiniMax, MiniMax-M3 model family"), the playground Test action ("✓ works · 3.3 s"), and a real streamed chat round-trip through the web UI (2.3s, clean answer — the `<think>` splitter keeps reasoning out of the answer text) plus the gateway's non-stream and `/v1/messages` (Anthropic translation) paths. If a page here 404s after editing guides, rebuild the site (`npm run docs:site`) — the gateway serves the built dist.

The integration suite carries a generate + stream case on `minimax/MiniMax-M3` plus an identity crosscheck; both run only with `MIAW_INTEGRATION=1` and a funded key in `.env`:

```bash
MIAW_INTEGRATION=1 npx vitest run packages/server/src/library-integration.test.ts
```

List models through the gateway:

```bash
curl http://127.0.0.1:3000/v1/models \
  -H "Authorization: Bearer dev-local-key"
```

Expected: the response includes the curated `minimax/MiniMax-M3` and `minimax/MiniMax-M2.7` ids.

Call the OpenAI-compatible endpoint:

```bash
curl http://127.0.0.1:3000/v1/chat/completions \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "minimax/MiniMax-M3",
    "max_tokens": 4096,
    "messages": [{ "role": "user", "content": "Reply with exactly: miaw minimax ok" }]
  }'
```

Expected: HTTP 200, the reply contains the model answer, and `model` echoes the upstream `MiniMax-M3` id. Remember the call bills your MiniMax account.

Both `/v1/chat/completions` (OpenAI clients) and `/v1/messages` (Anthropic clients, served **natively** from MiniMax's `/anthropic` endpoint) work:

```bash
ANTHROPIC_BASE_URL=http://127.0.0.1:3000 \
ANTHROPIC_API_KEY=dev-local-key \
claude -p "hello" --model minimax/MiniMax-M3
```

## Tradeoffs

- **No key-status surface**: the MiniMax API has no credit/usage endpoint wired here, so the playground's Test action shows the chat result only.
- M3 **thinks by default and inline**: MiniMax exposes **no `reasoning_content` field** — reasoning arrives wrapped in `<think>…</think>` inside the content. The adapter splits it out (stream → `reasoning_content` deltas, non-stream → answer-only content); reasoning tokens bill as output and are broken out in `completion_tokens_details.reasoning_tokens`.
- **Reasoning shares `max_tokens`**: a budget smaller than the thinking need returns `finish_reason: "length"` with an empty answer (live-verified at a 64 cap). Keep budgets ≥4096; **thinking latency scales with the budget** (hunyuan precedent — a 16384 budget can run minutes; the integration cases use 4096 with a 300s envelope).
- Streaming usage is requested via `stream_options: { include_usage: true }` from the first call. **Live-verified 2026-10-02:** usage rides ONLY the trailing choices-empty chunk (content chunks carry `usage: null` — no inline copy, unlike Moonshot), and the stream ends **without `data: [DONE]`**, so the closing chunk is emitted after the stream ends.
- Streams arrive in **coarse chunks** (whole reasoning + answer in a few large deltas, ~2-3s for trivial prompts at a 4096 budget) — don't expect token-by-token latency.
- **Tiered M3 pricing is passed through untouched** — no client-side tiering, no cost estimation. Document your cumulative-input tier before large runs.
- Upstream responses carry MiniMax's legacy `base_resp: {status_code, status_msg}` envelope plus `service_tier`/sensitivity fields — ignored; errors are surfaced verbatim: `Minimax request failed (<status>): <body>`.
- Tool calls are forwarded since the 2026-10-08 tools round (live-verified on MiniMax-M3 over `/anthropic`; upstream quirk: the `/anthropic` responses omit `stop_sequence` — tolerated, the gateway's mapping never reads it). `service_tier` forwards on `/v1/chat/completions` since the 2026-10-09 params round (both `minimax` and `minimax-token-plan`; live-verified 2026-10-09 on both keys — `service_tier: "priority"` → 200 and the response echoes `"service_tier": "priority"`). Two upstream realities to know: the response's echoed `service_tier` is **not** returned through the gateway (no mapping — read it only in MiniMax's own console/billing), and **unknown values are silently served as `standard`** — a probed `"bogus-tier"` answered 200 with `"service_tier": "standard"` and `base_resp 0`, no error — so a typo costs nothing but quietly loses the priority lane. Other chat-endpoint extras remain un-forwarded; a per-call effort/quality parameter would be the natural follow-up.
- **The Anthropic-compatible endpoint is wired natively** (live 2026-10-05): `/v1/messages` POSTs to `https://api.minimax.io/anthropic/v1/messages` with Bearer auth — the zai-subscription pattern. Everything crosschecked live: capitalized native ids pass through (`MiniMax-M3`/`MiniMax-M2.7` echoed verbatim); the upstream maps claude-* names to **MiniMax-M3** (echoed as the native id); the surface has **its own model list** (`GET /anthropic/v1/models` — the 8 capitalized ids incl. highspeed variants) and **prompt caching on by default** (a 15-token prompt reported `cache_read_input_tokens: 155`; the gateway sums cache fields into input tokens); thinking arrives as proper Anthropic `thinking` blocks with `signature` — **no inline `<think>` on this surface**, unlike the chat endpoint; streaming passes the vendor lifecycle through verbatim (ping first, `signature_delta` events, `message_delta` with `output_tokens_details.thinking_tokens`) — flushed incrementally, with in-band `event: error` frames for mid-stream failures; a bad key answers `401 {"type":"error","error":{"type":"authentication_error","message":"login fail: Please carry the API secret key in the 'X-Api-Key' field of the request header"},…}` (note: the message recommends `X-Api-Key`, but Bearer works), surfaced verbatim. Tools fully work end to end (live tool-use round trip through the gateway, 2026-10-08). `MINIMAX_ANTHROPIC_BASE_URL` overrides the derived `<MINIMAX_BASE_URL>/anthropic` default.
- **Remaining follow-up surfaces**: a **Responses endpoint** on the OpenAI-compatible base (documented, not wired). The **Token Plan subscription** ($22/$55/$132 per month, 5-hour rolling + weekly windows) shipped as the separate `minimax-token-plan` connector (section above). The web bridge (`agent.minimax.io`) shipped separately as `minimax-web`.

## Common Failures

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `Provider unavailable: minimax` or model not found | `ENABLE_MINIMAX_PROVIDER` is `false`. | Set `ENABLE_MINIMAX_PROVIDER=true` (or remove the opt-out) and restart. |
| 401 `missing_provider_credentials` | `MINIMAX_API_KEY` is unset or empty. | Set it to a PAYG API Key from [platform.minimax.io](https://platform.minimax.io). |
| Key rejected with an auth error (live-verified body) | A **Subscription Key** (Token Plan seat key) was pasted instead of the API Key, or the key is invalid/revoked. | Copy the **API Key** from the user center (not Billing → Token Plan); create a fresh key if revoked. The upstream body is surfaced verbatim: `Minimax request failed (401): {"type":"error","error":{"type":"authorized_error","message":"login fail: Please carry the API secret key in the 'Authorization' field of the request header (1004)","http_code":"401"},"request_id":…}` — note `http_code` is a **string** inside the body and the envelope is MiniMax's own, not OpenAI's. |
| 402 / insufficient balance | Account balance spent. | Top up on the MiniMax billing page. |
| `Minimax request failed (4xx): <body>` | Upstream rejected the request — the body is surfaced verbatim. | Read the body; it names the failing field (usually model id or key). |
| 200 but empty/truncated content | `max_tokens` smaller than the thinking need — reasoning ate the whole budget (live: a 64 cap returns `finish_reason: "length"` with an empty answer). | Raise `max_tokens` (the integration cases use 4096–16384). |

## Automated Coverage

MiniMax provider behavior is covered by unit tests:

- [packages/core/src/minimax-provider.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/minimax-provider.test.ts)
- [packages/ai/src/catalog.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/catalog.test.ts)
- [packages/ai/src/completeness.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/completeness.test.ts)

Run:

```bash
npm test
npm run typecheck
```
