# Grok Provider Guide (`grok` provider)

This guide explains how to serve xAI's Grok models through miaw-token — the official, pay-per-token API surface at `api.x.ai/v1`.

xAI's upstream API is Responses-first (`/v1/responses`) and also serves the OpenAI-compatible `/chat/completions` protocol. Miaw Token rides the chat surface: the same thin dedicated adapter used for the DeepSeek, MiMo, and OpenRouter connectors, pointed at `https://api.x.ai/v1`.

This is a local, single-user path. Do not expose it as a hosted or multi-user SaaS gateway.

## Important Boundary

Miaw Token only reads the API key you put in `XAI_API_KEY`. It does not read your xAI account, console session, or billing page for this provider.

Requests are forwarded to the official endpoint:

- OpenAI protocol: `POST https://api.x.ai/v1/chat/completions`

They authenticate with your xAI key as a Bearer token. Nothing else is attached — no attribution headers, no routing objects — the request body is plain OpenAI chat completions (`model`, `messages`, `temperature`, `max_tokens`, `stream`).

## Keys and billing

Keys live at [console.x.ai](https://console.x.ai) (API Keys). xAI is **pay-per-token with no free tier** — requests bill against your account balance. New accounts sometimes include trial credits; check the console's billing page for your balance.

Reference rates for the curated model (per docs.x.ai, checked 2026-10-01): **grok-4.7** bills $2 / $6 per 1M tokens (input / output) for prompts under 200k tokens, with cached input around $0.50 per 1M. Long-context prompts (≥200k) and the "fast" serving variant bill at higher multipliers — check [docs.x.ai/developers/pricing](https://docs.x.ai/developers/pricing) for the exact current figures.

Unlike the OpenRouter connector, this connector exposes no key-status surface: xAI has no credit/usage endpoint wired here, so `GET /v1/ai/providers/grok/key-status` answers `501 key_status_unsupported`.

## Setup

Quick path — the interactive helper explains the steps, opens the console, and writes the pasted key:

```bash
npm run setup grok
```

Manual setup: sign in at [console.x.ai](https://console.x.ai) with an X account (or email), create an API key under API Keys, and paste it into `.env`:

```bash
XAI_API_KEY=your-xai-key
ENABLE_GROK_PROVIDER=true
```

Optional override:

```bash
# Point the provider at a different OpenAI-compatible base URL
GROK_BASE_URL=https://api.x.ai/v1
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
| Grok 4.7 | `grok/grok-4.7` |

`grok-4.7` is xAI's current flagship (500k-token context; released ~2026-09-24, successor to grok-4.6 at the same standard rates). The id map is deliberately small and swappable — when Grok 5 ships, curating it is a one-entry change in `packages/core/src/models.ts`.

The full live catalog is fetched from `GET /api.x.ai/v1/models` (60s TTL) and joined into the unified catalog as `grok/<model>` ids. The dynamic sync filters out the non-chat families xAI lists alongside the text models — the Imagine image/video family (`grok-imagine-*`) and the voice family (`grok-voice-*`) — because this chat-completions connector cannot serve them. Any text-model id also resolves without a curated entry — `grok/<model>` routes straight through.

A "fast" serving variant of grok-4.7 (same model, faster infrastructure, higher multiplier) exists in xAI's pricing, but the live `/models` listing (verified 2026-10-01) has **no separate fast/coding model id** — the catalog is 8 text ids (grok-4.7/-4.6/-4.5/-4.3, the dated grok-4.20 family, grok-build-0.1) plus the `grok-imagine-*` image/video family. Only the fast *billing* differs, so nothing extra to curate.

Reasoning deltas (`reasoning_content`) are forwarded when the model emits them; like the other thinking-by-default flagships, give `max_tokens` generous headroom (the integration tests use 4096).

Both `/v1/chat/completions` (OpenAI clients) and `/v1/messages` (Anthropic clients, translated through the chat endpoint) work:

```bash
ANTHROPIC_BASE_URL=http://127.0.0.1:3000 \
ANTHROPIC_API_KEY=dev-local-key \
claude -p "hello" --model grok/grok-4.7
```

## Local Integration Test

All of the surfaces below were crosschecked live through the gateway with a funded key on 2026-10-01: `/v1/models`, `/v1/chat/completions` (non-stream + SSE with usage), `/v1/messages` (non-stream + SSE, Anthropic event framing), the key-status route (501 as designed), and this page at `/docs/grok`. If a page here 404s after editing guides, rebuild the site (`npm run docs:site`) — the gateway serves the built dist.

List models:

```bash
curl http://127.0.0.1:3000/v1/models \
  -H "Authorization: Bearer dev-local-key"
```

Expected: the response includes the curated `grok/grok-4.7` id (and, after a live sync, the rest of xAI's text-model catalog).

Call the OpenAI-compatible endpoint:

```bash
curl http://127.0.0.1:3000/v1/chat/completions \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "grok/grok-4.7",
    "max_tokens": 4096,
    "messages": [{ "role": "user", "content": "Reply with exactly: miaw grok ok" }]
  }'
```

Expected: HTTP 200, the reply contains the model answer, and `model` echoes the upstream `grok-4.7` id. Remember the call bills your xAI balance.

## Tradeoffs

- **The Responses API is not wired natively.** xAI is Responses-first upstream, but miaw-token serves `/v1/responses` through the gateway's chat-completions emulation (same as every connector since deepseek). A native `responses()` adapter mapping the gateway's `ProviderResponseRequest` onto xAI's `/v1/responses` is a possible follow-up; until then the emulation covers the surface. This mirrors the openrouter connector shipping without image generation.
- **No key-status surface**: the playground's Test action shows the chat result only (OpenRouter-style credit lines are an OpenRouter-specific feature).
- grok-4.7 **thinks by default**: reasoning deltas (`reasoning_content`) stream before the answer and reasoning tokens bill as output even for trivial prompts. Streaming usage is only emitted when the adapter requests `stream_options: { include_usage: true }` (it does) and then rides a trailing choices-empty chunk just before `data: [DONE]` — the closing chunk is deferred to the end of the stream so the usage lands on it.
- xAI serves a large server-side default system prompt: a trivial prompt reports ~1.2k prompt tokens (mostly cached) regardless of input length.
- Tool calls are forwarded since the 2026-10-08 tools round (live-verified on grok-4.7 chat; xAI quirk: `tool_calls` items omit the `index` field — the gateway tolerates that). Besides tools, only messages, system, temperature, and token limits are forwarded.
- Model ids rotate: the roadmap spec pins the curation to what the live `/models` listing confirms, and xAI has historically renamed/re-pricing models fast (grok-4.7 replaced grok-4.6 at the same rates in September 2026).

## Common Failures

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `Provider unavailable: grok` or model not found | `ENABLE_GROK_PROVIDER` is `false`. | Set `ENABLE_GROK_PROVIDER=true` (or remove the opt-out) and restart. |
| 401 `missing_provider_credentials` | `XAI_API_KEY` is unset or empty. | Set it to a key from [console.x.ai](https://console.x.ai). |
| 401 `failed to authenticate` / 403 | Key invalid or revoked. | Create a fresh key at console.x.ai → API Keys. |
| 400 `invalid-argument` "Incorrect API key provided…" (live-verified 2026-10-01) | xAI reports a bad key as a 400, not a 401 — the body is surfaced verbatim. | Replace the key (console.x.ai → API Keys); check the playground card shows the right masked value. |
| 402 / 403 insufficient credits or balance | Account balance spent; no trial credits left. | Top up in the xAI console billing page. |
| 429 | Rate limit on your account tier. | Back off; check usage/limits in the console. |
| `Grok request failed (4xx): <body>` | Upstream rejected the request — the body is surfaced verbatim. | Read the body; it names the failing field (usually model id or key). |
| 501 `key_status_unsupported` on the key-status route | Expected — grok has no key-status surface. | Use the console's billing page for balance. |
| 200 but empty content | `max_tokens` too small for a thinking model. | Raise `max_tokens` (the integration tests use 4096). |

## Automated Coverage

Grok provider behavior is covered by unit tests:

- [packages/core/src/grok-provider.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/grok-provider.test.ts)
- [packages/ai/src/catalog.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/catalog.test.ts)
- [packages/ai/src/completeness.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/completeness.test.ts)

Run:

```bash
npm test
npm run typecheck
```
