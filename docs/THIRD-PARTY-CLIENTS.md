# Third-Party Client Guide

This guide explains how to point third-party AI clients and agent tools at Miaw Token.

Miaw Token is the local gateway. The client sends a gateway key to Miaw Token, and Miaw Token chooses the upstream provider credentials locally. Do not put OpenAI, ChatGPT subscription, Codex, Claude OAuth, or Anthropic provider credentials into third-party clients.

## Generic Setup

Use one of the values from `AGGREGATOR_API_KEYS` as the client API key.

OpenAI-compatible clients:

```text
Base URL: http://127.0.0.1:3000/v1
API key: dev-local-key
Auth header: Authorization: Bearer dev-local-key
```

Anthropic-compatible clients:

```text
Base URL: http://127.0.0.1:3000
API key: dev-local-key
Auth header: Authorization: Bearer dev-local-key
```

Important: Miaw Token authenticates inbound gateway requests with either `Authorization: Bearer <gateway-key>` or `x-api-key: <gateway-key>` (the Anthropic-style header). When both are present, the bearer token wins.

List current models:

```bash
curl http://127.0.0.1:3000/v1/models \
  -H "Authorization: Bearer dev-local-key"
```

## Model IDs

| Path | Model IDs | Enable with | Upstream billing/auth |
| --- | --- | --- | --- |
| OpenAI API | `coding-fast`, `openai/gpt-6.1-sol` | `OPENAI_API_KEY` | OpenAI API billing |
| Direct ChatGPT subscription | `coding-fast-direct-subscription`, `chatgpt/gpt-6.1-sol` | `ENABLE_OPENAI_SUBSCRIPTION_PROVIDER=true` | Local ChatGPT/Codex subscription auth |
| Codex CLI fallback | `coding-fast-subscription`, `codex/gpt-6.1-sol` | `ENABLE_CODEX_PROVIDER=true` | Local Codex CLI login |
| Z.AI GLM Coding Plan | `coding-fast-glm`, `zai/glm-5.3`, `zai/glm-5.3-flash`, `zai/glm-5.2`, `zai/glm-4.7` | `ENABLE_ZAI_SUBSCRIPTION_PROVIDER=true` + `ZAI_SUBSCRIPTION_API_KEY` | Z.AI GLM Coding Plan quota |
| Z.AI Web Chat (sidecar) | `zai-web/glm-5.3`, `zai-web/glm-5.3-flash`, `zai-web/glm-5.2`, plus every model the sidecar reports (auto-synced; any `zai-web/<id>` resolves) | `ENABLE_ZAI_WEB_PROVIDER=true` + `ZAI_WEB_API_KEY` (sidecar setup: [ZAI-WEB-GUIDE.md](./ZAI-WEB-GUIDE.md)) | Your chat.z.ai web subscription quota |
| Anthropic API or Claude OAuth | `anthropic/claude-fable-5-1`, `anthropic/claude-opus-5-5`, `anthropic/claude-sonnet-5-5`, `anthropic/claude-haiku-5-5` | `ANTHROPIC_AUTH_TOKEN`, Claude Code login, or `ANTHROPIC_API_KEY` | Runtime-saved key wins until removed; otherwise Claude OAuth first, then ANTHROPIC_API_KEY |

Subscription-backed upstream paths are local and single-user. They are not suitable for a hosted multi-user gateway.

OpenAI-protocol models (including all `zai-web/*`) also serve Anthropic-protocol
clients through built-in cross-protocol emulation, and the emulation is
bidirectional: Anthropic-native `anthropic/claude-*` models answer on
`/v1/chat/completions` and `/v1/responses` too, translated locally (with
incremental streaming chunks on both surfaces). Streaming is incremental in both
directions: Anthropic-native models stream real `chat.completion.chunk`
frames on the OpenAI surface, and OpenAI-protocol models with a streaming
method stream the full `message_start`…`message_stop` Anthropic lifecycle on
`/v1/messages` (translated locally, `reasoning_content` surfaced as
`thinking` blocks) — `anthropic/*`, `zai/*` (zai-subscription), and
`qwencloud/*` stream the native lifecycle directly (2026-10-08 round).
Models whose connector has no streaming method on that
surface — `zai-web/*`, `openai/*`, `codex/*`, `chatgpt/*` — still arrive
as one buffered delta there.

## Function Calling (Tools)

Both protocols forward function-calling payloads end to end, so agentic
clients (Claude Code, Cursor, Continue, agent harnesses) can use tools
through Miaw Token.

- **OpenAI-protocol clients** send the standard `tools` / `tool_choice`
  fields plus assistant `tool_calls` / `role:'tool'` history on
  `/v1/chat/completions`; responses carry `message.tool_calls` with
  `finish_reason: "tool_calls"`, and streams carry `delta.tool_calls`
  fragments.
- **Anthropic-protocol clients** send `tools` / `tool_choice` and
  `tool_use` / `tool_result` blocks on `/v1/messages`; responses carry
  `tool_use` blocks with `stop_reason: "tool_use"`, and streams emit
  the `content_block_start` / `input_json_delta` / `content_block_stop`
  lifecycle per call. Claude Code's tool use therefore works against any
  supported model.

Tools are supported on: `openai`, `anthropic`, `deepseek`, `kimi`,
`minimax`, `minimax-token-plan`, `qwencloud`, `zai-subscription`,
`grok`, `mistral`, `nim`, `hunyuan`, `openrouter`, `perplexity`,
`cohere`, `qoder-web`, and `openai-compatible` (+ its config-file
endpoints); the other `*-web` bridges, `mimo`, `codex`,
`openai-subscription`, and `zai-web` refuse `tools` with an honest 400.
Live-verified with
real tool round-trips 2026-10-08 (anthropic direct, deepseek/kimi/
minimax `/anthropic`, glm-5.3, mistral-large-4, grok-4.7 chat).

On every other model — `mimo/*`, all `*-web` web-session bridges,
`codex/*`, `openai-subscription`/`chatgpt/*`, `zai-web/*` — a request
carrying `tools` is rejected up front with **HTTP 400**
(`unsupported_operation` on the OpenAI surface, `invalid_request_error`
on the Anthropic surface) instead of silently dropping the tools. If an
agent needs tools, point it at one of the supported models above.

**OpenAI Responses clients** (`POST /v1/responses`) get the same tools
story in flat Responses shapes: send `tools: [{type:'function', name,
description?, parameters?}]` + `tool_choice`, and continue the loop by
appending `{type:'function_call', call_id, name, arguments}` (echoed
from the response's `output`) and `{type:'function_call_output',
call_id, output}` items to `input`, keyed by `call_id`. Native on the
Responses-native providers (`openai`, `perplexity`); translated to chat
tools on emulated providers; the same `supportsTools` 400 gate applies.
The response carries the structured result in `output` items + `usage`,
while `output_text` stays the flattened text for older clients.

`/v1/responses` also streams for OpenAI SDK users: `stream: true` works
on every model — named SSE events (`response.created`,
`response.output_text.delta`, `response.completed`, …) with **no
`[DONE]` sentinel** (the stream ends after `response.completed`, usage
inside the final `response` object). Responses-native providers
(`openai`, `perplexity`) pass their upstream stream through verbatim;
other providers translate their chat stream locally; stream-less
connectors (`codex`, `openai-subscription`, `zai-subscription`) replay a
buffered created → full-text delta → completed lifecycle.

## Claude Code

Claude Code talks the Anthropic protocol and authenticates with `x-api-key`, which Miaw Token accepts directly. Point it at the gateway with environment variables:

```bash
ANTHROPIC_BASE_URL=http://127.0.0.1:3000 \
ANTHROPIC_API_KEY=dev-local-key \
claude -p "hello" --model zai/glm-5.3
```

Any model ID from the table above works, including `zai/glm-5.3` (Z.AI Coding Plan), `zai-web/glm-5.2` (Z.AI Web Chat via the sidecar — served to Anthropic-protocol clients through cross-protocol emulation), `chatgpt/gpt-6.1-sol` (ChatGPT subscription), and `anthropic/claude-*` models. Claude Code may warn that non-Claude model IDs are not in its model catalog; the request still routes normally through Miaw Token.

## Zed

Zed supports custom OpenAI and Anthropic provider URLs in `language_models` settings.

OpenAI-compatible example:

```json
{
  "language_models": {
    "openai": {
      "api_url": "http://127.0.0.1:3000/v1",
      "available_models": [
        {
          "name": "coding-fast-direct-subscription",
          "display_name": "Miaw ChatGPT Subscription",
          "max_tokens": 128000
        },
        {
          "name": "coding-fast",
          "display_name": "Miaw OpenAI API",
          "max_tokens": 128000
        }
      ]
    }
  }
}
```

Anthropic-compatible example:

```json
{
  "language_models": {
    "anthropic": {
      "api_url": "http://127.0.0.1:3000",
      "available_models": [
        {
          "name": "anthropic/claude-sonnet-5-5",
          "display_name": "Miaw Claude Sonnet",
          "max_tokens": 200000
        }
      ]
    }
  }
}
```

Use the gateway key from `AGGREGATOR_API_KEYS` in Zed's API key field. The gateway accepts `x-api-key` (bearer wins when both are sent), so the Anthropic custom URL works regardless of which header your Zed version sends.

Reference: [Zed API access docs](https://zed.dev/docs/ai/use-api-access).

## Cursor

Cursor supports OpenAI-compatible custom base URLs through its model settings. Configure:

```text
OpenAI API key: dev-local-key
Override OpenAI Base URL: http://127.0.0.1:3000/v1
Model: coding-fast-direct-subscription
```

Use OpenAI-compatible models for Cursor. Claude models work directly through the same OpenAI base URL — set the model to an `anthropic/claude-*` id (e.g. `anthropic/claude-sonnet-5-5`); Miaw Token translates the OpenAI request to Anthropic locally.

Reference: [Cursor models docs](https://docs.cursor.com/settings/models).

## VS Code And Continue

Continue and similar VS Code agents usually support OpenAI-compatible custom base URLs. Configure:

```yaml
models:
  - name: Miaw ChatGPT Subscription
    provider: openai
    model: coding-fast-direct-subscription
    apiBase: http://127.0.0.1:3000/v1
    apiKey: dev-local-key
```

Claude models no longer need a `/v1/messages`-capable configuration — any OpenAI-compatible config reaches them: keep `apiBase: http://127.0.0.1:3000/v1` and set `model` to an `anthropic/claude-*` id (e.g. `anthropic/claude-sonnet-5-5`).

Reference: [Continue model provider docs](https://docs.continue.dev/customize/model-providers).

## OpenCode

OpenCode supports custom provider configuration for OpenAI-compatible APIs. Configure the equivalent of:

```json
{
  "provider": {
    "miaw": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "Miaw Token",
      "options": {
        "baseURL": "http://127.0.0.1:3000/v1",
        "apiKey": "dev-local-key"
      },
      "models": {
        "coding-fast-direct-subscription": {}
      }
    }
  }
}
```

Use OpenAI-compatible models unless your OpenCode setup can set custom headers for the Anthropic route.

Reference: [OpenCode providers docs](https://opencode.ai/docs/providers/).

## Pi

Pi-style agent harnesses typically let you define custom providers and model names. Use the OpenAI-compatible settings:

```text
Provider type: OpenAI-compatible
Base URL: http://127.0.0.1:3000/v1
API key: dev-local-key
Model: coding-fast-direct-subscription
```

For Claude models, the OpenAI-compatible route above reaches them too — set the model to an `anthropic/claude-*` id. Use the Anthropic-compatible route only if the harness can send `Authorization: Bearer dev-local-key` and you prefer it.

Reference: [Pi custom models docs](https://pi.dev/docs/latest/models).

## OpenClaw

Use OpenClaw's OpenAI-compatible or custom provider support:

```text
Base URL: http://127.0.0.1:3000/v1
API key: dev-local-key
Model: coding-fast-direct-subscription
```

If OpenClaw exposes Anthropic-compatible provider settings with custom headers, point it at `http://127.0.0.1:3000` and send `Authorization: Bearer dev-local-key`. Otherwise, use OpenAI-compatible routing.

Reference: [OpenClaw model provider docs](https://docs.openclaw.ai/concepts/model-providers).

## Hermes Agent

Use Hermes Agent's custom OpenAI-compatible provider settings:

```text
Base URL: http://127.0.0.1:3000/v1
API key: dev-local-key
Model: coding-fast-direct-subscription
```

Use Anthropic-compatible routing only when Hermes can send a bearer `Authorization` header to the gateway.

Reference: [Hermes custom provider docs](https://hermes-agent.nousresearch.com/docs/developer-guide/adding-providers/).

## Paperclip Agent

Use Paperclip's bring-your-own-provider or custom adapter path:

```text
Protocol: OpenAI-compatible
Base URL: http://127.0.0.1:3000/v1
API key: dev-local-key
Model: coding-fast-direct-subscription
```

For Claude models, the OpenAI-compatible route above works too — set `model` to an `anthropic/claude-*` id. The Anthropic-shaped path is `POST http://127.0.0.1:3000/v1/messages` with `Authorization: Bearer dev-local-key`.

Reference: Paperclip's agent-adapters docs (the vendor page moved — link dead as of 2026-11-04; search "Paperclip agent adapters") and [custom local LLM adapter](https://github.com/codeg-dev/paperclip-adapter-custom-llm-local).

## Generic AI Agents

Choose OpenAI-compatible mode first. It is the most widely supported third-party integration shape.

Required request shape:

```http
POST http://127.0.0.1:3000/v1/chat/completions
Authorization: Bearer dev-local-key
Content-Type: application/json
```

Example body:

```json
{
  "model": "coding-fast-direct-subscription",
  "messages": [
    { "role": "user", "content": "Say hello." }
  ]
}
```

For Anthropic-compatible clients, use:

```http
POST http://127.0.0.1:3000/v1/messages
Authorization: Bearer dev-local-key
Content-Type: application/json
```

Example body:

```json
{
  "model": "anthropic/claude-sonnet-5-5",
  "max_tokens": 128,
  "messages": [
    { "role": "user", "content": "Say hello." }
  ]
}
```

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `401 Missing or invalid gateway API key` | Client did not send `Authorization: Bearer <gateway-key>`. | Check the client API key/header settings. |
| Model not found | The provider flag is disabled or the model ID is misspelled. | Call `/v1/models` and use one of the returned IDs. |
| OpenAI API key error from upstream | You used `coding-fast` or `openai/gpt-6.1-sol` without `OPENAI_API_KEY`. | Use a subscription alias or configure `OPENAI_API_KEY`. |
| Missing ChatGPT subscription credentials | Direct subscription auth has not been run. | Run `npm run auth:openai-subscription`. |
| Codex CLI failure | Codex provider is enabled but Codex is missing, logged out, or quota-limited. | Run `codex login status` and retry later if quota-limited. |
| Claude auth or quota failure | Claude OAuth credentials are expired, unavailable, or quota-limited. | Run `claude auth login` or use `ANTHROPIC_API_KEY`. |
