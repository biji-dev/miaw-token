# OpenAI ChatGPT Subscription Provider Guide

This guide explains Miaw Token's direct ChatGPT subscription provider. It mirrors the same broad approach used by Zed's ChatGPT Subscription provider: a local browser OAuth flow, locally stored refresh credentials, and direct requests to the ChatGPT Codex backend.

This is a local, single-user path. Do not expose it as a hosted or multi-user SaaS gateway.

## Important Boundary

This provider is not the public OpenAI API and does not use `OPENAI_API_KEY`. It uses ChatGPT/Codex subscription authentication and calls the ChatGPT Codex backend.

Miaw Token does not read `~/.codex/auth.json`, OS keyring Codex credentials, `CODEX_ACCESS_TOKEN`, or raw ChatGPT browser session cookies.

## Setup

Enable the direct provider in `.env`:

```bash
ENABLE_OPENAI_SUBSCRIPTION_PROVIDER=true
```

Run the local sign-in flow:

```bash
npm run auth:openai-subscription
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

## Models

When `ENABLE_OPENAI_SUBSCRIPTION_PROVIDER=true`, Miaw Token adds:

| Model | Provider | Notes |
| --- | --- | --- |
| `chatgpt/gpt-5.5` | `openai-subscription` | Direct ChatGPT subscription backend. |
| `coding-fast-direct-subscription` | `openai-subscription` | Friendly alias for the direct provider. |

The Codex CLI fallback remains separate:

| Model | Provider | Enable with |
| --- | --- | --- |
| `coding-fast-subscription` | `codex` | `ENABLE_CODEX_PROVIDER=true` |
| `codex/gpt-5.5` | `codex` | `ENABLE_CODEX_PROVIDER=true` |

The normal OpenAI API aliases remain API-billed:

| Model | Provider |
| --- | --- |
| `coding-fast` | `openai` |
| `openai/gpt-5.5` | `openai` |

## Local Integration Test

List models:

```bash
curl http://127.0.0.1:3000/v1/models \
  -H "Authorization: Bearer dev-local-key"
```

Expected: the response includes `chatgpt/gpt-5.5` and `coding-fast-direct-subscription`.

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
    "model": "chatgpt/gpt-5.5",
    "input": "Reply with exactly: miaw direct subscription ok"
  }'
```

## Tradeoffs

- This path depends on ChatGPT/Codex subscription backend behavior, not the stable OpenAI API.
- It is local-only and single-user.
- It stores refresh credentials locally; keep the credential file private.
- It currently converts chat messages into a single prompt and uses a non-streaming gateway response, even though the upstream request is streamed internally.
- If this path breaks, use the Codex CLI fallback or `OPENAI_API_KEY`.

## Common Failures

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| Model not found | `ENABLE_OPENAI_SUBSCRIPTION_PROVIDER` is not true. | Set it to `true` and restart the server. |
| Missing credentials error | Sign-in has not been run or the credential path differs. | Run `npm run auth:openai-subscription`. |
| Token refresh fails and credentials disappear | Refresh token was revoked or expired. | Run the auth command again. |
| Usage limit error | ChatGPT/Codex subscription quota is exhausted. | Wait for reset or use another provider path. |

## Automated Coverage

Direct subscription behavior is covered by unit tests:

- [packages/core/src/openai-subscription-provider.test.ts](../packages/core/src/openai-subscription-provider.test.ts)
- [packages/core/src/credentials.test.ts](../packages/core/src/credentials.test.ts)
- [packages/core/src/aggregator.test.ts](../packages/core/src/aggregator.test.ts)
- [packages/server/src/server.test.ts](../packages/server/src/server.test.ts)

Run:

```bash
npm test
npm run typecheck
npm run build
```
