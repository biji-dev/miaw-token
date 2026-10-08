# QwenCloud API Provider Guide (`qwencloud` provider)

This guide explains how to route OpenAI- and Anthropic-compatible requests through the official [QwenCloud](https://www.qwencloud.com) API — Alibaba's international model platform — using either a pay-as-you-go key or a Token Plan subscription key.

QwenCloud is **not** the same service as [chat.qwen.ai](https://chat.qwen.ai) (the consumer Qwen Chat, covered by the `qwen-web` provider). It is a Model-as-a-Service platform that also hosts DeepSeek, Kimi, and GLM models alongside Qwen, and it is the international counterpart of Alibaba's DashScope/Model Studio.

This is a local, single-user path. Do not expose it as a hosted or multi-user SaaS gateway.

## Important Boundary

Miaw Token only reads the API key you put in `QWENCLOUD_API_KEY`. It does not read your QwenCloud browser session or account credentials for this provider.

Requests are forwarded to the official QwenCloud endpoints:

- OpenAI protocol: `POST https://maas.qwencloudapi.com/compatible-mode/v1/chat/completions`
- Anthropic protocol: `POST https://maas.qwencloudapi.com/apps/anthropic/v1/messages`

Both authenticate with your QwenCloud API key.

## Two key types, routed automatically

QwenCloud issues two kinds of API keys, and each is bound to its own serving host (they are **not** interchangeable):

| Key format | Billing | Endpoint host |
| --- | --- | --- |
| `sk-…` | Pay-as-you-go, billed per token | `maas.qwencloudapi.com` |
| `sk-sp-…` | Token Plan subscription (from ~$6/month) | `token-plan.maas.qwencloudapi.com` |

You never pick a base URL by hand: the provider looks at the key prefix and routes to the right host. An explicit `QWENCLOUD_BASE_URL` override always wins (useful for DashScope-intl compatibility experiments).

## Setup

Quick path — the interactive helper explains the steps, opens the console, and writes the pasted key:

```bash
npm run setup qwencloud
```

Manual setup: sign up at [qwencloud.com](https://www.qwencloud.com) (email + verification code), then create an API key at [home.qwencloud.com/api-keys](https://home.qwencloud.com/api-keys). Pay-as-you-go needs a payment method; the free tier (70M+ tokens, ~90 days) also requires payment information to activate. Token Plans start around $6/month at [qwencloud.com/pricing/token-plan](https://www.qwencloud.com/pricing/token-plan).

Enable the provider in `.env`:

```bash
QWENCLOUD_API_KEY=your-qwencloud-api-key
ENABLE_QWENCLOUD_PROVIDER=true
```

Optional overrides:

```bash
# Pin the OpenAI-compatible base URL instead of routing by key prefix
QWENCLOUD_BASE_URL=https://maas.qwencloudapi.com/compatible-mode/v1
QWENCLOUD_ANTHROPIC_BASE_URL=https://maas.qwencloudapi.com/apps/anthropic
```

Start Miaw Token:

```bash
npm run dev
```

To connect third-party clients to this provider through Miaw Token, see [THIRD-PARTY-CLIENTS.md](THIRD-PARTY-CLIENTS.md).

## Models

When `ENABLE_QWENCLOUD_PROVIDER=true`, Miaw Token adds these model IDs:

| Model | Provider | Notes |
| --- | --- | --- |
| `qwen-fast` | `qwencloud` | Friendly alias for `qwencloud/qwen3.8-flash`. |
| `qwencloud/qwen3.8-max` | `qwencloud` | Qwen3.8 Max flagship (thinking enabled). |
| `qwencloud/qwen3.8-flash` | `qwencloud` | Fast tier. |
| `qwencloud/qwen3.7-max` | `qwencloud` | Previous generation flagship. |
| `qwencloud/deepseek-v4-pro` | `qwencloud` | DeepSeek V4 Pro. |

Only verified-live models are pinned (kimi-k3 answers 404 and stays un-pinned; qwen3.7-plus failed upstream with a serving error at curation time but is listed again on the Token Plan catalog as of 2026-10-07 — it still does not route on the PAYG host, so it stays un-pinned). The provider also refreshes the live catalog from `GET /compatible-mode/v1/models` (60s TTL, image/audio/realtime entries filtered out), so new upstream models appear as `qwencloud/<upstream-id>` automatically — `glm-5.3`, `deepseek-v4.1-flash`, and `qwencloud/auto` show up this way today.

Qwen3-family requests send `enable_thinking: true` (matching the QwenCloud playground's default); reasoning arrives as `reasoning_content` deltas on the `/v1/chat/completions` streaming surface, and as Anthropic `thinking` blocks on `/v1/messages` streaming. Thinking output counts against `max_tokens`, so give reasoning models a few hundred tokens of headroom.

Both `/v1/chat/completions` (OpenAI clients, `Authorization: Bearer`) and `/v1/messages` (Anthropic clients, `x-api-key`) work. `/v1/messages` also streams now (`stream: true`): pay-as-you-go keys stream natively through the `apps/anthropic` endpoint, while Token Plan `sk-sp-…` keys stream incrementally through miaw-token's local OpenAI-chunk translation (the `sk-sp-` streaming path is live-verification-pending — Token Plan quota exhausted until 2026-10-22 16:00 UTC). Either surface works for Claude Code through Miaw Token:

```bash
ANTHROPIC_BASE_URL=http://127.0.0.1:3000 \
ANTHROPIC_API_KEY=dev-local-key \
claude -p "hello" --model qwencloud/qwen3.8-max
```

## Local Integration Test

List models:

```bash
curl http://127.0.0.1:3000/v1/models \
  -H "Authorization: Bearer dev-local-key"
```

Expected: the response includes `qwen-fast` and `qwencloud/qwen3.8-max`.

Call the OpenAI-compatible endpoint:

```bash
curl http://127.0.0.1:3000/v1/chat/completions \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "qwencloud/qwen3.8-flash",
    "messages": [{ "role": "user", "content": "Reply with exactly: miaw qwencloud ok" }]
  }'
```

Call the Anthropic-compatible endpoint:

```bash
curl http://127.0.0.1:3000/v1/messages \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "qwencloud/qwen3.8-flash",
    "max_tokens": 256,
    "messages": [{ "role": "user", "content": "Reply with exactly: miaw qwencloud ok" }]
  }'
```

Expected for both: HTTP 200, the reply contains the model answer, and `model` echoes the upstream model id.

## Tradeoffs

- Rate limits are per account (RPM/TPM shared across keys and workspaces); 429 responses surface the upstream `Throttling.*` code verbatim.
- The Anthropic-compatible endpoint only accepts pay-as-you-go keys — Token Plan `sk-sp-…` keys get 401 `InvalidApiKey` there. miaw-token translates `/v1/messages` through the OpenAI-compatible endpoint for Token Plan keys automatically, so the surface works either way (verified live). Both key types stream on `/v1/messages` — PAYG natively via `apps/anthropic`, `sk-sp-` incrementally via the local translation — but the `sk-sp-` streaming path is live-verification-pending (Token Plan quota exhausted until 2026-10-22 16:00 UTC).
- Tool calls are forwarded since the 2026-10-08 tools round — PAYG keys natively via `apps/anthropic` (Anthropic tools passthrough), Token Plan `sk-sp-` keys via the local translation to OpenAI tools; hermetic-tested only so far (live round trip pending the quota reset 2026-10-22). Besides tools, only messages, system, temperature, and token limits are forwarded.

## Common Failures

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `Provider unavailable: qwencloud` or model not found | `ENABLE_QWENCLOUD_PROVIDER` is `false`. | Set `ENABLE_QWENCLOUD_PROVIDER=true` (or remove the opt-out) and restart. |
| 401 `missing_provider_credentials` | `QWENCLOUD_API_KEY` is unset or empty. | Set it to a key from [home.qwencloud.com/api-keys](https://home.qwencloud.com/api-keys). |
| 401/403 from upstream, `InvalidApiKey` or similar | Wrong key for that endpoint — e.g. an `sk-sp-…` Token Plan key used where a PAYG key is required (or vice versa). | Let the provider route by key prefix (remove `QWENCLOUD_BASE_URL`), or use the matching key type. |
| 403 `AllocationQuota.FreeTierOnly` | The model's free tier is exhausted. | Add payment info / billing, or switch to a Token Plan key. |
| 429 with a `Throttling.*` code | Rate quota (RPM/TPM) hit. | Back off; quotas scale with monthly consumption tiers. |
| 200 but empty content | `max_tokens` too small — thinking models spend the budget on reasoning first. | Raise `max_tokens` to a few hundred. |

## Automated Coverage

QwenCloud provider behavior is covered by unit tests:

- [packages/core/src/qwencloud-provider.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/qwencloud-provider.test.ts)
- [packages/ai/src/catalog.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/catalog.test.ts)
- [packages/ai/src/completeness.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/completeness.test.ts)

Run:

```bash
npm test
npm run typecheck
```
