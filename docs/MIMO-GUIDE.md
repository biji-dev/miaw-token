# MiMo API Provider Guide (`mimo` provider)

This guide explains how to route OpenAI-compatible requests through the official [Xiaomi MiMo](https://platform.xiaomimimo.com) API using a pay-as-you-go key.

MiMo's API platform is **not** the same service as [mimo.xiaomi.com](https://mimo.xiaomi.com/zh) / MiMo AI Studio (the consumer web chat). The web surface is a separate connector (`mimo-web`, planned); this provider talks to the metered API platform directly.

This is a local, single-user path. Do not expose it as a hosted or multi-user SaaS gateway.

## Important Boundary

Miaw Token only reads the API key you put in `MIMO_API_KEY`. It does not read your Xiaomi account session or browser credentials for this provider.

Requests are forwarded to the official endpoint:

- OpenAI protocol: `POST https://api.xiaomimimo.com/v1/chat/completions`

It authenticates with your MiMo API key as a Bearer token.

The platform markets "OpenAI & Anthropic compatible" gateways, but **no official Anthropic endpoint URL is published** — this connector ships an OpenAI surface only (`/v1/messages` requests are answered through the chat endpoint, like every other OpenAI-only provider). A community-reported Token-Plan base (`token-plan-cn.xiaomimimo.com`) is unverified and not wired; point `MIMO_BASE_URL` at it only if you have confirmed it yourself.

## Setup

Quick path — the interactive helper explains the steps, opens the platform, and writes the pasted key:

```bash
npm run setup mimo
```

Manual setup: sign in at [platform.xiaomimimo.com](https://platform.xiaomimimo.com) with a Xiaomi account, open the console and create an API key under **API Keys**. New accounts get a small pay-as-you-go credit (~¥10 reported); once it runs out, requests answer `402 Insufficient Balance` until you top up. There is no required subscription — a [Token Plan](https://platform.xiaomimimo.com/token-plan) exists as a separate purchase.

Enable the provider in `.env`:

```bash
MIMO_API_KEY=your-mimo-api-key
ENABLE_MIMO_PROVIDER=true
```

Optional override:

```bash
# Point the provider at a different OpenAI-compatible base URL
MIMO_BASE_URL=https://api.xiaomimimo.com/v1
```

Start Miaw Token:

```bash
npm run dev
```

To connect third-party clients to this provider through Miaw Token, see [THIRD-PARTY-CLIENTS.md](THIRD-PARTY-CLIENTS.md).

## Models

When `ENABLE_MIMO_PROVIDER=true`, Miaw Token adds these model IDs:

| Model | Provider | Notes |
| --- | --- | --- |
| `mimo/mimo-v2.6-flash` | `mimo` | Fast V2.6 tier, **thinking on by default**. |
| `mimo/mimo-v2.6-pro` | `mimo` | Flagship V2.6 tier, thinking on by default. |
| `mimo/mimo-v2.6-pro-ultraspeed` | `mimo` | Same flagship at ~20× output speed (premium rate). |

Only the current V2.6 ids are curated. The V2.5 series is marked **"Offline Soon"** upstream and is deliberately **not** curated or aliased — requesting stale model versions is exactly the kind of drift this provider refuses to paper over. The provider also refreshes the live catalog from `GET /models` (60s TTL), but the dynamic listing is filtered to the curated V2.6 chat ids: the upstream endpoint mixes in the V2.5 family plus `asr`/`tts` voice models this provider cannot serve.

All three models stream their reasoning as separate `reasoning_content` deltas before the answer content. Thinking output counts against `max_tokens`, so give reasoning-heavy calls generous headroom (the integration tests use 4096).

Both `/v1/chat/completions` (OpenAI clients) and `/v1/messages` (Anthropic clients, translated through the chat endpoint) work, so Claude Code can use MiMo through Miaw Token:

```bash
ANTHROPIC_BASE_URL=http://127.0.0.1:3000 \
ANTHROPIC_API_KEY=dev-local-key \
claude -p "hello" --model mimo/mimo-v2.6-pro
```

## Local Integration Test

List models:

```bash
curl http://127.0.0.1:3000/v1/models \
  -H "Authorization: Bearer dev-local-key"
```

Expected: the response includes `mimo/mimo-v2.6-flash`, `mimo/mimo-v2.6-pro`, and `mimo/mimo-v2.6-pro-ultraspeed` — and none of the V2.5 ids.

Call the OpenAI-compatible endpoint:

```bash
curl http://127.0.0.1:3000/v1/chat/completions \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "mimo/mimo-v2.6-flash",
    "max_tokens": 4096,
    "messages": [{ "role": "user", "content": "Reply with exactly: miaw mimo ok" }]
  }'
```

Expected: HTTP 200, the reply contains the model answer, and `model` echoes the upstream model id.

## Tradeoffs

- Pay-as-you-go with a small new-user credit — `402` is the expected failure once the credit empties.
- `mimo-v2.6-pro-ultraspeed` bills at a large multiple of the standard pro rate; use it for latency-sensitive paths only.
- Streaming usage arrives on a trailing `choices: []` chunk *after* the `finish_reason` chunk (unlike DeepSeek, which puts usage on the finish chunk). The adapter defers its closing chunk to stream end so downstream consumers still see usage-on-stop.
- Tools are NOT supported on this connector (upstream tool support unverified): since the 2026-10-08 tools round, a request carrying `tools` is rejected up front with HTTP 400 `unsupported_operation` by the gateway's capability gate instead of silently dropping them. Other advanced fields are not forwarded; only messages, system, temperature, and token limits.

## Common Failures

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `Provider unavailable: mimo` or model not found | `ENABLE_MIMO_PROVIDER` is `false`. | Set `ENABLE_MIMO_PROVIDER=true` (or remove the opt-out) and restart. |
| 401 `missing_provider_credentials` | `MIMO_API_KEY` is unset or empty. | Set it to a key from the platform console. |
| 401 from upstream | Key invalid or revoked. | Create a fresh key at [platform.xiaomimimo.com](https://platform.xiaomimimo.com). |
| 402 `Insufficient Balance` | New-user credit is spent. | Top up the account on the platform. |
| 429 | Rate quota hit. | Back off; check the platform's rate-limit tier. |
| 200 but empty content | `max_tokens` too small — V2.6 models think by default and reasoning consumes the budget first. | Raise `max_tokens` (the integration tests use 4096). |

## Automated Coverage

MiMo provider behavior is covered by unit tests:

- [packages/core/src/mimo-provider.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/mimo-provider.test.ts)
- [packages/ai/src/catalog.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/catalog.test.ts)
- [packages/ai/src/completeness.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/completeness.test.ts)

Run:

```bash
npm test
npm run typecheck
```
