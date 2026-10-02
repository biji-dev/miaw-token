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
| Subscription Key | platform.minimax.io → Billing → Token Plan | The Token Plan seat surfaces ( activates with a Plus/Max/Ultra seat) — **not** this connector |

The **Subscription Key does not work** here: this connector speaks the PAYG API surface, and the Token Plan seats ride separate subscription routing (a deliberate follow-up, see Tradeoffs). If a pasted key keeps getting rejected, check you copied the **API Key**, not the Subscription Key.

**Billing is pay-as-you-go** — requests bill per token against your MiniMax account balance. M3 pricing is **tiered by cumulative input** (per 1M tokens, PAYG list prices):

| Model | ≤ 512k input tier | > 512k input tier |
| --- | --- | --- |
| **M3** (thinking flagship) | $0.30 in / $1.20 out / $0.06 cache-read | roughly **2×** both sides |
| **M2.7** | $0.30 in / $1.20 out | — |
| **M2.7-highspeed** | $0.60 in / $2.40 out | — |

M3's list price is $0.60/$2.40 with a "permanent 50% off" tag bringing it to $0.30/$1.20; `service_tier: priority` costs 1.5× when you need it. Miaw Token passes pricing through untouched — there is no client-side tiering; your invoice reflects the tier your cumulative input lands in. M2.5 is legacy. **M3.1-Flash-Preview is Token-Plan/MiniMax-Code-only** and stays out of this connector.

CN accounts (`minimaxi.com` family) are a separate account system with separate surfaces and are out of scope for this connector.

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
| MiniMax M3 | `minimax/minimax-m3` |
| MiniMax M2.7 | `minimax/minimax-m2.7` |

The dynamic sync from `GET /models` is allowlisted to `minimax-m3` and `minimax-m2.7`, so churn ids (new previews, relabels, legacy revivals) never route automatically. M2.5 is legacy and stays out; M3.1-Flash-Preview is Token-Plan-only and stays out. The curated map is swappable in `packages/core/src/models.ts` when MiniMax ships new ids.

M3 is a **thinking model**: reasoning deltas stream as `reasoning_content` and are forwarded when present. Reasoning and the answer budget: budget `max_tokens` generously (the integration cases use 4096 for short prompts and 16384 for the identity crosscheck, following the Hunyuan thinking-model precedent); the exact sharing behavior gets recorded here after the live integration run.

## Local Integration Test

The integration suite carries a generate + stream case on `minimax/minimax-m3` plus an identity crosscheck; both run only with `MIAW_INTEGRATION=1` and a funded key in `.env`:

```bash
MIAW_INTEGRATION=1 npx vitest run packages/server/src/library-integration.test.ts
```

List models through the gateway:

```bash
curl http://127.0.0.1:3000/v1/models \
  -H "Authorization: Bearer dev-local-key"
```

Expected: the response includes the curated `minimax/minimax-m3` and `minimax/minimax-m2.7` ids.

Call the OpenAI-compatible endpoint:

```bash
curl http://127.0.0.1:3000/v1/chat/completions \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "minimax/minimax-m3",
    "max_tokens": 4096,
    "messages": [{ "role": "user", "content": "Reply with exactly: miaw minimax ok" }]
  }'
```

Expected: HTTP 200, the reply contains the model answer, and `model` echoes the upstream `minimax-m3` id. Remember the call bills your MiniMax account.

Both `/v1/chat/completions` (OpenAI clients) and `/v1/messages` (Anthropic clients, translated through the chat endpoint) work:

```bash
ANTHROPIC_BASE_URL=http://127.0.0.1:3000 \
ANTHROPIC_API_KEY=dev-local-key \
claude -p "hello" --model minimax/minimax-m3
```

## Tradeoffs

- **No key-status surface**: the MiniMax API has no credit/usage endpoint wired here, so the playground's Test action shows the chat result only.
- M3 **thinks by default**: reasoning deltas (`reasoning_content`) stream before the answer and reasoning tokens bill as output. Streaming usage is requested via `stream_options: { include_usage: true }` from the first call; per the OpenAI convention usage rides a trailing choices-empty chunk just before `data: [DONE]`, so the closing chunk is deferred to the end of the stream to carry it. The parser keeps the **last usage seen** — if MiniMax's surface copies usage inline on earlier chunks (the Moonshot pattern) as well as trailing, the trailing value wins.
- **Tiered M3 pricing is passed through untouched** — no client-side tiering, no cost estimation. Document your cumulative-input tier before large runs.
- Tool calls, `service_tier`, and other advanced fields are not forwarded; only messages, system, temperature, and token limits. A per-call effort/quality parameter would be the natural follow-up.
- Model ids rotate: the curated pair is docs-backed (platform.minimax.io pricing/quickstart) and the live `/models` listing is the final word — the roadmap records the live-verified catalog once confirmed.
- **Follow-up surfaces, deliberately out of scope v1**: MiniMax publishes an official **Anthropic-compatible endpoint** at `https://api.minimax.io/anthropic` (full surface incl. prompt caching + model list — the kimi/grok precedent) and a **Responses endpoint** on the OpenAI-compatible base. Both are documented here as follow-ups; the chat surface covers the gateway's `/v1/messages` translation meanwhile. The **Token Plan subscription** ($22/$55/$132 per month, 5-hour rolling + weekly windows — the zai-subscription shape) is a separate sub-connector decision; web-bridge (`agent.minimax.io`) is clean-room-only and deferred.
- Upstream errors are surfaced verbatim: `Minimax request failed (<status>): <body>`.

## Common Failures

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `Provider unavailable: minimax` or model not found | `ENABLE_MINIMAX_PROVIDER` is `false`. | Set `ENABLE_MINIMAX_PROVIDER=true` (or remove the opt-out) and restart. |
| 401 `missing_provider_credentials` | `MINIMAX_API_KEY` is unset or empty. | Set it to a PAYG API Key from [platform.minimax.io](https://platform.minimax.io). |
| Key rejected with an auth error | A **Subscription Key** (Token Plan seat key) was pasted instead of the API Key, or the key is invalid/revoked. | Copy the **API Key** from the user center (not Billing → Token Plan); create a fresh key if revoked. |
| 402 / insufficient balance | Account balance spent. | Top up on the MiniMax billing page. |
| `Minimax request failed (4xx): <body>` | Upstream rejected the request — the body is surfaced verbatim. | Read the body; it names the failing field (usually model id or key). |
| 200 but empty/truncated content | `max_tokens` too small for the thinking budget. | Raise `max_tokens` (the integration cases use 4096–16384). |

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
