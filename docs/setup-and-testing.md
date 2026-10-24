# Setup And Testing Guide

This guide explains how to run Miaw Token locally, what secrets you need, and how to test the current MVP foundation.

## What You Need To Provide

Minimum for local gateway testing:

- Node.js 20 or newer.
- One local gateway API key value of your choice, for example `dev-local-key`.

For live provider testing:

- OpenAI API credentials through `OPENAI_API_KEY`, direct ChatGPT subscription sign-in, or local Codex CLI login for fallback subscription-backed routing.
- Claude/Anthropic credentials. Miaw Token tries OAuth first, then falls back to `ANTHROPIC_API_KEY`.

The current automated tests do not require live provider keys. They use test provider adapters so the routing, auth, response shape, encrypted storage, and SSE behavior can be verified without spending tokens.

## First-Time Setup

Quick path — the interactive helper creates `.env`, generates a gateway key, and runs each provider's login/key flow:

```bash
npm install
npm run setup             # or: npm run setup claude|chatgpt|zai|zai-web
npm run setup:status      # show what is configured
```

See the [keys & tokens guide](/keys-and-tokens) for what each flow does and where every credential comes from. Manual setup works too:

```bash
npm install
cp .env.example .env
```

Edit `.env`:

```bash
PORT=3000
HOST=127.0.0.1
AGGREGATOR_API_KEYS=dev-local-key
OPENAI_API_KEY=your-openai-api-key
ANTHROPIC_AUTH_TOKEN=optional-claude-oauth-token
ANTHROPIC_API_KEY=your-anthropic-api-key
ZAI_SUBSCRIPTION_API_KEY=your-zai-coding-plan-api-key
ENABLE_OPENAI_SUBSCRIPTION_PROVIDER=false
ENABLE_OPENAI_SUBSCRIPTION_IMAGE_PROVIDER=false
ENABLE_CODEX_PROVIDER=false
ENABLE_ZAI_SUBSCRIPTION_PROVIDER=false
ENABLE_EXPERIMENTAL_PERSONAL_TOKENS=false
```

`AGGREGATOR_API_KEYS` protects this gateway. Apps such as Zed should use one of these values as their API key when calling Miaw Token.

## OpenAI API And Subscription Credentials

Miaw Token has three separate OpenAI-family paths:

- `OPENAI_API_KEY` routes through the normal OpenAI API provider and uses OpenAI API billing, including `/v1/images/generations` and `/v1/images/edits`.
- `ENABLE_OPENAI_SUBSCRIPTION_PROVIDER=true` adds direct ChatGPT subscription aliases that use a local browser OAuth flow and call the ChatGPT Codex backend.
- `ENABLE_OPENAI_SUBSCRIPTION_IMAGE_PROVIDER=true` adds an experimental local-only image alias through the same direct ChatGPT subscription credentials.
- `ENABLE_CODEX_PROVIDER=true` adds fallback local Codex model aliases that invoke `codex exec` and reuse the local Codex CLI login.

For the direct ChatGPT subscription path:

```bash
ENABLE_OPENAI_SUBSCRIPTION_PROVIDER=true
npm run auth:openai-subscription
```

This adds:

- `coding-fast-direct-subscription`
- `chatgpt/gpt-6.1-sol`

For experimental image generation through the direct ChatGPT subscription path, also set:

```bash
ENABLE_OPENAI_SUBSCRIPTION_IMAGE_PROVIDER=true
```

This adds `chatgpt-image-subscription`. This path is not the public OpenAI API, may break if the ChatGPT/Codex backend changes, and should stay local single-user only. Use the official `OPENAI_API_KEY` image route for stable API-backed or multi-user deployments.

The auth command saves refresh credentials locally without printing tokens. By default it writes to `~/.miaw-token/openai-subscription.json`. You can override that with `OPENAI_SUBSCRIPTION_CREDENTIALS_PATH`.

For setup details and manual test commands, see [OPENAI-CHATGPT-SUBSCRIPTION-GUIDE.md](OPENAI-CHATGPT-SUBSCRIPTION-GUIDE.md).

For the Codex CLI fallback path, install Codex and sign in:

```bash
codex login
codex login status
```

Then set:

```bash
ENABLE_CODEX_PROVIDER=true
```

This adds:

- `coding-fast-subscription`
- `codex/gpt-6.1-sol`

Miaw Token never reads or exports `~/.codex/auth.json`, `CODEX_ACCESS_TOKEN`, raw ChatGPT session cookies, or browser session tokens. The Codex CLI fallback shells out to the official `codex exec` command and reads only the final response text. Subscription paths are local-only, single-user, and not suitable for a hosted public gateway.

For setup details and manual test commands, see [CODEX-SUBSCRIPTION-GUIDE.md](CODEX-SUBSCRIPTION-GUIDE.md).

## Z.AI GLM Coding Plan Credentials

Miaw Token can route through the Z.AI GLM Coding Plan subscription endpoints with a Coding Plan API key:

```bash
ZAI_SUBSCRIPTION_API_KEY=your-coding-plan-api-key
ENABLE_ZAI_SUBSCRIPTION_PROVIDER=true
```

This adds:

- `coding-fast-glm`
- `zai/glm-5.3`
- `zai/glm-5.3-flash`
- `zai/glm-5.2` (auto-routed to GLM 5.3 by Z.AI)
- `zai/glm-4.7` (auto-routed to GLM 5.3 Flash by Z.AI)

These aliases work on both `/v1/chat/completions` and `/v1/messages`. Create the API key in the Z.AI console after subscribing at [z.ai/subscribe](https://z.ai/subscribe). The Coding Plan endpoints follow Z.AI's coding-tool usage policy and are metered in credits over 5-hour and weekly windows.

For setup details and manual test commands, see [ZAI-SUBSCRIPTION-GUIDE.md](ZAI-SUBSCRIPTION-GUIDE.md).

## Claude OAuth Credentials

Anthropic requests use OAuth first when available:

1. `ANTHROPIC_AUTH_TOKEN`
2. Claude Code credentials from macOS Keychain service `Claude Code-credentials`
3. Claude Code credentials from `~/.claude/.credentials.json` on non-macOS platforms
4. `ANTHROPIC_API_KEY`

For the recommended local setup, install Claude Code, run:

```bash
claude auth login
```

Then start Miaw Token normally. If the Claude Code access token is expired, Miaw Token refreshes it with the stored refresh token and writes the rotated token back to the same credential source.

For manual token extraction commands and the implementation references, see [CLAUDE-OAUTH-GUIDE.md](CLAUDE-OAUTH-GUIDE.md).

Claude OAuth uses a single human Claude Pro/Max subscription session. Treat it as local, single-user authentication only; do not use this path for hosted multi-user services. Use `ANTHROPIC_API_KEY` for pay-per-token or multi-tenant deployments.

## Verify The Project

Run these before trusting a local change:

```bash
npm test
npm run build
npm run typecheck
npm audit --audit-level=high
```

Expected result for the current baseline:

- The test suite passes.
- TypeScript build succeeds.
- Typecheck succeeds.
- Audit reports `found 0 vulnerabilities`.

## Run The Server

```bash
npm run dev
```

The server listens on `http://127.0.0.1:3000` by default.

`npm run dev` loads the repo-root `.env` file even though the server runs from the `packages/server` workspace.

Health check:

```bash
curl http://127.0.0.1:3000/healthz
```

Expected:

```json
{"ok":true}
```

## Test OpenAI-Compatible Routes

List models:

```bash
curl http://127.0.0.1:3000/v1/models \
  -H "Authorization: Bearer dev-local-key"
```

Send a chat completion request:

```bash
curl http://127.0.0.1:3000/v1/chat/completions \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "coding-fast",
    "messages": [
      { "role": "user", "content": "Say hello in one short sentence." }
    ]
  }'
```

Send a Responses-style request:

```bash
curl http://127.0.0.1:3000/v1/responses \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "coding-fast",
    "input": "Say hello in one short sentence."
  }'
```

Generate an image through the official OpenAI API path:

```bash
curl http://127.0.0.1:3000/v1/images/generations \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "prompt": "A small orange robot cat reading a book",
    "size": "1024x1024",
    "quality": "low",
    "response_format": "b64_json"
  }'
```

If `model` is omitted, Miaw Token uses `openai/gpt-image-1-mini` to minimize API cost. You can override with `openai/gpt-image-2.5-flare`, `openai/gpt-image-2.5-sunburst`, or another configured image model alias.

## Test Codex Subscription Routes

First confirm the local Codex CLI is signed in:

```bash
codex login status
```

Then set:

```bash
ENABLE_CODEX_PROVIDER=true
```

Restart Miaw Token and send a Responses-style request:

```bash
curl http://127.0.0.1:3000/v1/responses \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "codex/gpt-6.1-sol",
    "input": "Reply with exactly: miaw codex ok"
  }'
```

This path shells out to `codex exec` and uses the local Codex login. It does not use `OPENAI_API_KEY`.

## Test Direct ChatGPT Subscription Routes

First sign in:

```bash
npm run auth:openai-subscription
```

Then set:

```bash
ENABLE_OPENAI_SUBSCRIPTION_PROVIDER=true
```

Restart Miaw Token and send a chat completion request:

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

This path uses local ChatGPT subscription OAuth credentials and the ChatGPT Codex backend. It does not use `OPENAI_API_KEY` or shell out to `codex exec`.

For the experimental subscription image path, set both direct subscription credentials and:

```bash
ENABLE_OPENAI_SUBSCRIPTION_IMAGE_PROVIDER=true
```

Then call:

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

This can reduce API spend by using the local ChatGPT subscription route, but it is experimental, quota-bound, unsupported by the public OpenAI API contract, and not recommended for hosted or shared gateways.

## Test Anthropic-Compatible Routes

```bash
curl http://127.0.0.1:3000/v1/messages \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "anthropic/claude-sonnet-5-5",
    "max_tokens": 128,
    "messages": [
      { "role": "user", "content": "Say hello in one short sentence." }
    ]
  }'
```

## Test Streaming

OpenAI-compatible SSE:

```bash
curl -N http://127.0.0.1:3000/v1/chat/completions \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "coding-fast",
    "stream": true,
    "messages": [
      { "role": "user", "content": "Count to three." }
    ]
  }'
```

Anthropic-compatible SSE:

```bash
curl -N http://127.0.0.1:3000/v1/messages \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "anthropic/claude-sonnet-5-5",
    "max_tokens": 128,
    "stream": true,
    "messages": [
      { "role": "user", "content": "Count to three." }
    ]
  }'
```

## Connect A Client

Use one of the values from `AGGREGATOR_API_KEYS` as the API key in a third-party client.

OpenAI-compatible clients should use:

```text
http://127.0.0.1:3000/v1
```

Anthropic-compatible clients should use:

```text
http://127.0.0.1:3000
```

List available model IDs:

```bash
curl http://127.0.0.1:3000/v1/models \
  -H "Authorization: Bearer dev-local-key"
```

For Zed, Cursor, VS Code/Continue, OpenCode, Pi, OpenClaw, Hermes Agent, Paperclip, and generic agent setup notes, see [THIRD-PARTY-CLIENTS.md](THIRD-PARTY-CLIENTS.md).

## Current Limitations

- Model aliases are currently hardcoded in `@miaw-token/core`.
- Default automated tests do not make live provider calls.
- Provider streaming adapters are shaped and tested, but full live-provider streaming parity needs another implementation pass.
- `/v1/messages/count_tokens` returns `501` in this MVP foundation.
- Direct ChatGPT subscription routing depends on ChatGPT/Codex backend behavior and is local single-user upstream auth.
- Direct ChatGPT subscription image routing is experimental and separately gated with `ENABLE_OPENAI_SUBSCRIPTION_IMAGE_PROVIDER`.
- Codex subscription fallback shells out to `codex exec`; it is not a raw OpenAI API replacement and is slower than direct provider calls.
- Claude OAuth is local single-user upstream auth; hosted or multi-user deployments should use provider API keys.

## Good Next Manual Test

After setting real provider keys, start the server and run:

```bash
curl http://127.0.0.1:3000/v1/models \
  -H "Authorization: Bearer dev-local-key"
```

Then run one OpenAI-compatible request and one Anthropic-compatible request. If either fails, capture:

- The exact curl command.
- The HTTP status.
- The JSON response body.
- Which provider key was configured.
