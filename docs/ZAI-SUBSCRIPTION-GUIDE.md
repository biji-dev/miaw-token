# Z.AI Coding Plan Subscription Provider Guide

This guide explains how Miaw Token can route OpenAI- and Anthropic-compatible requests through the Z.AI GLM Coding Plan subscription endpoint so usage follows your Coding Plan quota instead of pay-as-you-go billing.

This is a local, single-user path. Do not expose it as a hosted or multi-user SaaS gateway.

## Important Boundary

Miaw Token only reads the Coding Plan API key you put in `ZAI_SUBSCRIPTION_API_KEY`. It does not read your Z.AI browser session, account password, or any other Z.AI credential.

Requests are forwarded to the official Z.AI Coding Plan endpoints:

- OpenAI protocol: `POST https://api.z.ai/api/coding/paas/v4/chat/completions`
- Anthropic protocol: `POST https://api.z.ai/api/anthropic/v1/messages`

Both endpoints authenticate with `Authorization: Bearer <ZAI_SUBSCRIPTION_API_KEY>`. Per the Z.AI usage policy, the Coding Plan endpoints are for coding scenarios only.

## Setup

Quick path — the interactive helper explains the steps, opens the console, and writes the pasted key:

```bash
npm run setup zai
```

Manual setup: subscribe to a GLM Coding Plan (Lite, Pro, or Max) at [z.ai/subscribe](https://z.ai/subscribe), then create a Coding Plan API key at [z.ai/manage-apikey/apikey-list](https://z.ai/manage-apikey/apikey-list).

Set the key in `.env` (the provider is enabled unless you explicitly opt out with `ENABLE_ZAI_SUBSCRIPTION_PROVIDER=false`):

```bash
ZAI_SUBSCRIPTION_API_KEY=your-coding-plan-api-key
```

Start Miaw Token:

```bash
npm run dev
```

To connect third-party clients to this provider through Miaw Token, see [THIRD-PARTY-CLIENTS.md](THIRD-PARTY-CLIENTS.md).

## Models

When `ENABLE_ZAI_SUBSCRIPTION_PROVIDER=true`, Miaw Token adds these model IDs:

| Model | Provider | Notes |
| --- | --- | --- |
| `coding-fast-glm` | `zai-subscription` | Friendly alias for `zai/glm-5.3`. |
| `zai/glm-5.3` | `zai-subscription` | Flagship GLM 5.3. |
| `zai/glm-5.3-flash` | `zai-subscription` | Faster GLM 5.3 Flash. |
| `zai/glm-5.3-flashx` | `zai-subscription` | Fastest tier: GLM 5.3 FlashX. |
| `zai/glm-5.2` | `zai-subscription` | Legacy name; Z.AI routes to GLM 5.3. |
| `zai/glm-4.7` | `zai-subscription` | Legacy name; Z.AI routes to GLM 5.3 Flash. |

Coding Plan quota is metered in credits over rolling 5-hour and weekly windows; off-peak usage is discounted. See the [Z.AI Coding Plan docs](https://docs.z.ai/devpack/overview) for current limits per tier.

These aliases work on both `/v1/chat/completions` (OpenAI clients, `Authorization: Bearer`) and `/v1/messages` (Anthropic clients, `Authorization: Bearer` or `x-api-key`), so Claude Code can use the Coding Plan directly through Miaw Token:

```bash
ANTHROPIC_BASE_URL=http://127.0.0.1:3000 \
ANTHROPIC_API_KEY=dev-local-key \
claude -p "hello" --model zai/glm-5.3
```

## Local Integration Test

List models:

```bash
curl http://127.0.0.1:3000/v1/models \
  -H "Authorization: Bearer dev-local-key"
```

Expected: the response includes `coding-fast-glm` and `zai/glm-5.3`.

Call the OpenAI-compatible endpoint:

```bash
curl http://127.0.0.1:3000/v1/chat/completions \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "zai/glm-5.3",
    "messages": [{ "role": "user", "content": "Reply with exactly: miaw glm ok" }]
  }'
```

Call the Anthropic-compatible endpoint:

```bash
curl http://127.0.0.1:3000/v1/messages \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "zai/glm-5.3",
    "max_tokens": 64,
    "messages": [{ "role": "user", "content": "Reply with exactly: miaw glm ok" }]
  }'
```

Expected for both:

- HTTP 200
- The reply content contains the model answer
- `model` is `glm-5.3`

## Tradeoffs

- `/v1/messages` streams natively through Z.AI's own Anthropic endpoint — `glm-5.3` opens a thinking block (with `signature`) at index 0 by default (no thinking parameter needed), text follows at index 1, and usage rides `message_delta`. `/v1/chat/completions` still has no streaming method on this provider and falls back to the gateway's non-streaming response path.
- The Coding Plan endpoints are restricted to coding-tool usage by the Z.AI usage policy.
- 5-hour and weekly credit windows apply; heavy bursts can hit the quota mid-session.
- Tool-call payloads are forwarded since the 2026-10-08 tools round (live-verified on glm-5.3 through `/api/anthropic`); the remaining accepted fields are messages, system, temperature, and token limits.

## Common Failures

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `Provider unavailable: zai-subscription` or model not found | `ENABLE_ZAI_SUBSCRIPTION_PROVIDER` was set to `false`. | Remove the opt-out (or set it to any value other than `false`) and restart the server. |
| 401 `missing_provider_credentials` | `ZAI_SUBSCRIPTION_API_KEY` is unset or empty. | Set it to the API key from your GLM Coding Plan console. |
| 401/403 from upstream | The key is invalid, expired, or has no active Coding Plan. | Recreate the key in the Z.AI console and confirm the subscription is active. |
| 401 with error code `1000` "Authentication Failed" on **every** endpoint (coding, paas, anthropic) and every header style | Account-side rejection: the auth service does not accept the key at all — not a request-format problem. | Confirm the key was created on the same account that holds the active Coding Plan (Google-SSO and email logins are separate Z.AI accounts), and that the plan shows Active. If Claude Code configured per [Z.AI's own instructions](https://docs.z.ai/devpack/tool/claude) also gets 401 with the same key, the request side is fully ruled out — escalate to Z.AI support with the key ID. |
| 429 from upstream | Coding Plan credit quota exhausted (5-hour or weekly window). | Wait for the window to reset or upgrade the plan tier. |
| 200 but empty content | `max_tokens` too small; GLM spends the budget on internal reasoning before the final answer. | Raise `max_tokens` (hundreds or more) and retry. |
| Wrong model in response for `zai/glm-5.2` or `zai/glm-4.7` | Expected behavior; Z.AI auto-routes legacy names. | Use `zai/glm-5.3`, `zai/glm-5.3-flash`, or `zai/glm-5.3-flashx` for explicit routing. |

## Automated Coverage

Z.AI provider behavior is covered by unit tests:

- [packages/core/src/zai-subscription-provider.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/zai-subscription-provider.test.ts)
- [packages/core/src/aggregator.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/aggregator.test.ts)
- [packages/core/src/credentials.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/credentials.test.ts)
- [packages/server/src/server.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/server/src/server.test.ts)

Run:

```bash
npm test
npm run typecheck
npm run build
```
