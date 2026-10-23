# Codex Subscription Provider Guide

This guide explains how Miaw Token can route OpenAI-compatible requests through the local Codex CLI so usage follows your local Codex login instead of `OPENAI_API_KEY`.

This is a local, single-user path. Do not expose it as a hosted or multi-user SaaS gateway.

For the faster direct ChatGPT/Codex backend path, see [OPENAI-CHATGPT-SUBSCRIPTION-GUIDE.md](OPENAI-CHATGPT-SUBSCRIPTION-GUIDE.md). Keep this Codex CLI provider enabled as a fallback when you want the official CLI to own auth and request execution.

## Important Boundary

Miaw Token does not read `~/.codex/auth.json`, OS keyring Codex credentials, `CODEX_ACCESS_TOKEN`, or raw ChatGPT tokens.

Instead, Miaw Token shells out to the official Codex CLI:

```bash
codex exec --ephemeral --sandbox read-only --model <model> --output-last-message <tmpfile> -
```

The prompt is passed on stdin. Miaw Token reads the final message from the temp file and returns it in the existing OpenAI-compatible response shape.

## Setup

Install and authenticate Codex:

```bash
codex login
codex login status
```

`codex login status` should report that you are logged in using ChatGPT.

The provider is enabled by default; to disable it, set `ENABLE_CODEX_PROVIDER=false` in `.env`.

Start Miaw Token:

```bash
npm run dev
```

To connect third-party clients to this provider through Miaw Token, see [THIRD-PARTY-CLIENTS.md](THIRD-PARTY-CLIENTS.md).

## Models

When `ENABLE_CODEX_PROVIDER=true`, Miaw Token adds these model IDs:

| Model | Provider | Notes |
| --- | --- | --- |
| `coding-fast-subscription` | `codex` | Friendly alias for subscription-backed local Codex routing. |
| `codex/gpt-6.1-sol` | `codex` | Direct Codex provider model alias. |

The normal OpenAI API aliases remain available and still use `OPENAI_API_KEY`:

| Model | Provider | Notes |
| --- | --- | --- |
| `coding-fast` | `openai` | OpenAI API billing. |
| `openai/gpt-6.1-sol` | `openai` | OpenAI API billing. |

## Local Integration Test

List models:

```bash
curl http://127.0.0.1:3000/v1/models \
  -H "Authorization: Bearer dev-local-key"
```

Expected: the response includes `coding-fast-subscription` and `codex/gpt-6.1-sol`.

Call the Responses-compatible endpoint:

```bash
curl http://127.0.0.1:3000/v1/responses \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "codex/gpt-6.1-sol",
    "input": "Reply with exactly: miaw codex ok"
  }'
```

Expected:

- HTTP 200
- `output_text` contains the Codex final answer
- `model` is `gpt-6.1-sol`

## Tradeoffs

- Codex is an agent CLI, not a raw completions API.
- Requests are slower than direct OpenAI API calls.
- Streaming currently falls back to the gateway's non-streaming response path.
- The provider runs in Codex read-only sandbox mode.
- Do not use this path for untrusted public traffic.

## Common Failures

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `Provider unavailable: codex` or model not found | `ENABLE_CODEX_PROVIDER` was set to `false`. | Remove the opt-out (or set it to any value other than `false`) and restart the server. |
| `Codex CLI executable was not found` | `codex` is not installed or not on `PATH`. | Install Codex and confirm `codex --version` works. |
| `not logged in` or auth failure from Codex | Codex CLI has no active ChatGPT login. | Run `codex login`, then `codex login status`. |
| Request times out | Codex took too long to finish. | Retry with a smaller prompt or use direct `OPENAI_API_KEY` for low-latency API use. |
| Empty response | Codex completed without writing a final answer. | Retry and check Codex CLI diagnostics. |

## Automated Coverage

Codex provider behavior is covered by unit tests:

- [packages/core/src/codex-provider.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/codex-provider.test.ts)
- [packages/core/src/aggregator.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/aggregator.test.ts)
- [packages/server/src/server.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/server/src/server.test.ts)

Run:

```bash
npm test
npm run typecheck
npm run build
```
