# DeepSeek API Provider Guide (`deepseek` provider)

This guide explains how to route OpenAI-compatible requests through the official [DeepSeek](https://platform.deepseek.com) API using a pay-as-you-go key.

DeepSeek's API is **not** the same service as [chat.deepseek.com](https://chat.deepseek.com) (the free consumer web chat). The web surface is a separate connector — see the [DeepSeek Web bridge guide](DEEPSEEK-WEB-GUIDE.md); this provider talks to the metered API platform directly.

This is a local, single-user path. Do not expose it as a hosted or multi-user SaaS gateway.

## Important Boundary

Miaw Token only reads the API key you put in `DEEPSEEK_API_KEY`. It does not read your DeepSeek browser session or account credentials for this provider.

Requests are forwarded to the official endpoint:

- OpenAI protocol: `POST https://api.deepseek.com/chat/completions`

It authenticates with your DeepSeek API key as a Bearer token.

DeepSeek also publishes an Anthropic-compatible endpoint at `https://api.deepseek.com/anthropic`; `/v1/messages` requests through this connector route to it **natively** (the zai-subscription pattern — see [Native Anthropic surface](#native-anthropic-surface) below; Responses requests are emulated through the chat endpoint).

## Setup

Quick path — the interactive helper explains the steps, opens the console, and writes the pasted key:

```bash
npm run setup deepseek
```

Manual setup: sign up at [platform.deepseek.com](https://platform.deepseek.com), create an API key at [platform.deepseek.com/api_keys](https://platform.deepseek.com/api_keys), and **top up your account balance** — the API is strictly pay-as-you-go and answers `402 Insufficient Balance` once the balance runs out. There is no subscription tier.

Enable the provider in `.env`:

```bash
DEEPSEEK_API_KEY=your-deepseek-api-key
ENABLE_DEEPSEEK_PROVIDER=true
```

Optional override:

```bash
# Point the provider at a different OpenAI-compatible base URL
DEEPSEEK_BASE_URL=https://api.deepseek.com
```

Start Miaw Token:

```bash
npm run dev
```

To connect third-party clients to this provider through Miaw Token, see [THIRD-PARTY-CLIENTS.md](THIRD-PARTY-CLIENTS.md).

## Models

When `ENABLE_DEEPSEEK_PROVIDER=true`, Miaw Token adds these model IDs:

| Model | Provider | Notes |
| --- | --- | --- |
| `deepseek/deepseek-flash` | `deepseek` | V4.1-Flash: vision + FIM, 1M context / 384K output, **thinking on by default**. |
| `deepseek/deepseek-v4-pro` | `deepseek` | V4-Pro-0813: 1M context, text only. |

Only DeepSeek's current model ids are curated. The retired legacy names (`deepseek-chat`, `deepseek-reasoner`, and the accepted-but-retired `deepseek-v4-flash` family) are deliberately **not** aliased — old ids keep working upstream where noted, but requests through this provider should use the current names. The provider also refreshes the live catalog from `GET /models` (60s TTL, retired ids and non-chat entries filtered), so new upstream models appear as `deepseek/<upstream-id>` automatically.

`deepseek-flash` streams its reasoning as separate `reasoning_content` deltas before the answer content. Thinking output counts against `max_tokens`, so give reasoning-heavy calls generous headroom (a few thousand tokens for hard prompts).

**Reasoning effort**: requests carrying `reasoning_effort` (OpenAI-compatible surface) or `reasoningEffort` (`/v1/ai/generate`, the library, the playground's Effort select) are forwarded as DeepSeek's native `effort` field — `minimal`/`low` → `low`, `medium`/`high` → `high`, `max` → `max`; omitted when the request has no effort hint, preserving the upstream default (`high`). Live round-trips at both ladder ends verified 2026-10-06.

Both `/v1/chat/completions` (OpenAI clients) and `/v1/messages` (Anthropic clients, served **natively** from DeepSeek's `/anthropic` endpoint) work, so Claude Code can use DeepSeek through Miaw Token:

```bash
ANTHROPIC_BASE_URL=http://127.0.0.1:3000 \
ANTHROPIC_API_KEY=dev-local-key \
claude -p "hello" --model deepseek/deepseek-v4-pro
```

## Native Anthropic surface

`/v1/messages` for `deepseek/*` models is served by DeepSeek's official Anthropic-compatible endpoint — `POST https://api.deepseek.com/anthropic/v1/messages` — not by translating through the chat endpoint. Everything live-verified 2026-10-05:

- **Model names**: native ids pass through unchanged (`deepseek-flash`, `deepseek-v4-pro` are echoed verbatim). The upstream also accepts claude-* names and maps them — `claude-opus*` → `deepseek-v4-pro`, `claude-haiku*`/`claude-sonnet*` → `deepseek-flash` — but the gateway always sends native ids.
- **Streaming** (`"stream": true`): real Anthropic SSE passthrough — `message_start` → `content_block_start` (a `thinking` block with `signature` first when the model reasons) → `thinking_delta`/`text_delta` → `content_block_stop` → `message_delta` (stop reason + usage) → `message_stop`, with `ping` keep-alives. No `[DONE]` sentinel. Frames flush to the client incrementally as the vendor produces them; pre-flight failures (bad key, unknown model) keep the JSON Anthropic error envelope, while failures after the stream starts arrive as in-band `event: error` frames.
- **Ignored upstream**: `thinking.budget_tokens` and `top_k` are silently dropped by the upstream (documented by DeepSeek); `max_tokens` still applies and is shared with thinking output.
- **Prompt caching**: usage reports `cache_creation_input_tokens`/`cache_read_input_tokens`; the gateway sums them into input tokens.
- **Errors**: a bad key answers `401` with `{"error":{"message":"Authentication Fails, Your api key: ****XXXX is invalid (request_id: …)","type":"authentication_error","code":"invalid_request_error"}}` — surfaced verbatim in the gateway error envelope.
- **Tools**: fully forwarded (2026-10-08 tools round, live-verified with a `deepseek-flash` tool round trip through the gateway). `/v1/messages` carries Anthropic `tools`/`tool_choice`/`tool_use`/`tool_result` straight to the upstream; `/v1/chat/completions` forwards OpenAI `tools`/`tool_choice` natively.
- **Base URL override**: `DEEPSEEK_ANTHROPIC_BASE_URL` replaces the derived default (`<DEEPSEEK_BASE_URL>/anthropic`).

## Local Integration Test

The `MIAW_INTEGRATION=1` suite carries a generate + stream case on `deepseek/deepseek-flash` plus a reasoning-effort case hitting both ladder ends (`low` and `max`, live-verified 2026-10-06); they skip without `DEEPSEEK_API_KEY`. The curl round-trips:

List models:

```bash
curl http://127.0.0.1:3000/v1/models \
  -H "Authorization: Bearer dev-local-key"
```

Expected: the response includes `deepseek/deepseek-flash` and `deepseek/deepseek-v4-pro`.

Call the OpenAI-compatible endpoint:

```bash
curl http://127.0.0.1:3000/v1/chat/completions \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "deepseek/deepseek-flash",
    "max_tokens": 4096,
    "messages": [{ "role": "user", "content": "Reply with exactly: miaw deepseek ok" }]
  }'
```

Expected: HTTP 200, the reply contains the model answer, and `model` echoes the upstream model id.

## Tradeoffs

- Pay-as-you-go only — a positive balance is a hard requirement, and `402` is the expected failure once it empties.
- Off-peak discount: DeepSeek bills 50% less during off-peak windows (UTC nights + weekends); there is no client-side flag, the discount applies automatically server-side.
- Requests through the direct connector are cheaper than the same models via `qwencloud/deepseek-v4-pro` (QwenCloud's serving surcharge) when you already hold a DeepSeek balance.
- Tool calls are forwarded since the 2026-10-08 tools round (live-verified on the `/anthropic` surface). The accepted request fields remain messages, system, temperature, token limits, tools, and the reasoning-effort hint (`reasoning_effort`, mapped to the native `effort`).

## Common Failures

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `Provider unavailable: deepseek` or model not found | `ENABLE_DEEPSEEK_PROVIDER` is `false`. | Set `ENABLE_DEEPSEEK_PROVIDER=true` (or remove the opt-out) and restart. |
| 401 `missing_provider_credentials` | `DEEPSEEK_API_KEY` is unset or empty. | Set it to a key from [platform.deepseek.com/api_keys](https://platform.deepseek.com/api_keys). |
| 401 from upstream, `Authentication Fails` | Key invalid or revoked. | Create a fresh key at [platform.deepseek.com/api_keys](https://platform.deepseek.com/api_keys). |
| 402 `Insufficient Balance` | Account balance is empty. | Top up at [platform.deepseek.com/usage](https://platform.deepseek.com/usage). |
| 429 | Rate quota hit. | Back off; limits scale with your top-up tier. |
| 200 but empty content | `max_tokens` too small — `deepseek-flash` thinks by default and reasoning consumes the budget first. | Raise `max_tokens` (the integration tests use 4096). |

## Automated Coverage

DeepSeek provider behavior is covered by unit tests:

- [packages/core/src/deepseek-provider.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/deepseek-provider.test.ts)
- [packages/ai/src/catalog.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/catalog.test.ts)
- [packages/ai/src/completeness.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/completeness.test.ts)

Run:

```bash
npm test
npm run typecheck
```
