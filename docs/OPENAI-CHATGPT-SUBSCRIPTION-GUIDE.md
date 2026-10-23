# OpenAI ChatGPT Subscription Provider Guide

This guide explains Miaw Token's direct ChatGPT subscription provider. It mirrors the same broad approach used by Zed's ChatGPT Subscription provider: a local browser OAuth flow, locally stored refresh credentials, and direct requests to the ChatGPT Codex backend.

This is a local, single-user path. Do not expose it as a hosted or multi-user SaaS gateway.

## Important Boundary

This provider is not the public OpenAI API and does not use `OPENAI_API_KEY`. It uses ChatGPT/Codex subscription authentication and calls the ChatGPT Codex backend.

Miaw Token does not read `~/.codex/auth.json`, OS keyring Codex credentials, `CODEX_ACCESS_TOKEN`, or raw ChatGPT browser session cookies.

Image generation through this provider is experimental. It is useful for local single-user cost control, but it is not covered by the stable public OpenAI API contract and may break if the ChatGPT/Codex backend changes. Use `OPENAI_API_KEY` for stable API-backed image generation or hosted deployments.

## Setup

Enable the direct provider in `.env`:

```bash
ENABLE_OPENAI_SUBSCRIPTION_PROVIDER=true
```

For experimental image generation through the same subscription credentials, also set:

```bash
ENABLE_OPENAI_SUBSCRIPTION_IMAGE_PROVIDER=true
```

Run the local sign-in flow:

```bash
npm run setup chatgpt              # interactive helper (same sign-in, sets the enable flag)
npm run auth:openai-subscription   # sign-in only
```

The command:

- starts a temporary callback server on `localhost:1455` or `localhost:1457`
- opens OpenAI sign-in in your browser
- exchanges the OAuth code with PKCE
- saves credentials locally without printing tokens

By default, credentials are stored at:

```text
~/.miaw-token/openai-subscription.json
```

You can override the location:

```bash
OPENAI_SUBSCRIPTION_CREDENTIALS_PATH=/absolute/path/to/openai-subscription.json
```

Start Miaw Token:

```bash
npm run dev
```

To connect Zed, Cursor, VS Code/Continue, OpenCode, Pi, OpenClaw, Hermes Agent, Paperclip, or another client to this provider, see [THIRD-PARTY-CLIENTS.md](THIRD-PARTY-CLIENTS.md).

## Models

When `ENABLE_OPENAI_SUBSCRIPTION_PROVIDER=true`, Miaw Token adds:

| Model | Provider | Notes |
| --- | --- | --- |
| `chatgpt/gpt-6.1-sol` | `openai-subscription` | Direct ChatGPT subscription backend. |
| `coding-fast-direct-subscription` | `openai-subscription` | Friendly alias for the direct provider. |

The Codex CLI fallback remains separate:

| Model | Provider | Enable with |
| --- | --- | --- |
| `coding-fast-subscription` | `codex` | `ENABLE_CODEX_PROVIDER=true` |
| `codex/gpt-6.1-sol` | `codex` | `ENABLE_CODEX_PROVIDER=true` |

The normal OpenAI API aliases remain API-billed:

| Model | Provider |
| --- | --- |
| `coding-fast` | `openai` |
| `openai/gpt-6-astra` | `openai` |
| `image-fast` | `openai` |
| `openai/gpt-image-1-mini` | `openai` |
| `openai/gpt-image-2.5-flare` | `openai` |
| `openai/gpt-image-2.5-sunburst` | `openai` |

When `ENABLE_OPENAI_SUBSCRIPTION_IMAGE_PROVIDER=true`, Miaw Token also adds:

| Model | Provider | Notes |
| --- | --- | --- |
| `chatgpt-image-subscription` | `openai-subscription` | Experimental local-only image generation through the ChatGPT/Codex Responses backend. |

## Local Integration Test

List models:

```bash
curl http://127.0.0.1:3000/v1/models \
  -H "Authorization: Bearer dev-local-key"
```

Expected: the response includes `chatgpt/gpt-6.1-sol` and `coding-fast-direct-subscription`.

Call chat completions:

```bash
curl http://127.0.0.1:3000/v1/chat/completions \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "coding-fast-direct-subscription",
    "messages": [
      { "role": "user", "content": "Say hello in one short sentence." }
    ]
  }'
```

Call Responses:

```bash
curl http://127.0.0.1:3000/v1/responses \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "chatgpt/gpt-6.1-sol",
    "input": "Reply with exactly: miaw direct subscription ok"
  }'
```

Call experimental image generation:

```bash
curl http://127.0.0.1:3000/v1/images/generations \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "chatgpt-image-subscription",
    "prompt": "A small orange robot cat reading a book",
    "size": "1024x1024",
    "quality": "low",
    "response_format": "b64_json"
  }'
```

## Tradeoffs

- This path depends on ChatGPT/Codex subscription backend behavior, not the stable OpenAI API.
- It is local-only and single-user.
- It stores refresh credentials locally; keep the credential file private.
- It currently converts chat messages into a single prompt and uses a non-streaming gateway response, even though the upstream request is streamed internally.
- Image generation is separately gated by `ENABLE_OPENAI_SUBSCRIPTION_IMAGE_PROVIDER=true` because it is more experimental than text routing.
- If this path breaks, use the Codex CLI fallback or `OPENAI_API_KEY`.

## Common Failures

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| Model not found | `ENABLE_OPENAI_SUBSCRIPTION_PROVIDER` was set to `false`. | Remove the opt-out (or set it to any value other than `false`) and restart the server. |
| `chatgpt-image-subscription` not found | `ENABLE_OPENAI_SUBSCRIPTION_IMAGE_PROVIDER` is not true. | Set it to `true` and restart the server. |
| Missing credentials error | Sign-in has not been run or the credential path differs. | Run `npm run auth:openai-subscription`. |
| Token refresh fails and credentials disappear | Refresh token was revoked or expired. | Run the auth command again. |
| Usage limit error | ChatGPT/Codex subscription quota is exhausted. | Wait for reset or use another provider path. |

## Automated Coverage

Direct subscription behavior is covered by unit tests:

- [packages/core/src/openai-subscription-provider.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/openai-subscription-provider.test.ts)
- [packages/core/src/credentials.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/credentials.test.ts)
- [packages/core/src/aggregator.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/aggregator.test.ts)
- [packages/server/src/server.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/server/src/server.test.ts)

Run:

```bash
npm test
npm run typecheck
npm run build
```
