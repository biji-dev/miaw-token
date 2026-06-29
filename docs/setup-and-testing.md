# Setup And Testing Guide

This guide explains how to run Miaw Token locally, what secrets you need, and how to test the current MVP foundation.

## What You Need To Provide

Minimum for local gateway testing:

- Node.js 20 or newer.
- One local gateway API key value of your choice, for example `dev-local-key`.

For live provider testing:

- OpenAI credentials. Miaw Token tries `OPENAI_ACCESS_TOKEN`, then OpenAI Workload Identity Federation, then falls back to `OPENAI_API_KEY`.
- Claude/Anthropic credentials. Miaw Token tries OAuth first, then falls back to `ANTHROPIC_API_KEY`.

The current automated tests do not require live provider keys. They use test provider adapters so the routing, auth, response shape, encrypted storage, and SSE behavior can be verified without spending tokens.

## First-Time Setup

```bash
npm install
cp .env.example .env
```

Edit `.env`:

```bash
PORT=3000
HOST=127.0.0.1
AGGREGATOR_API_KEYS=dev-local-key
OPENAI_ACCESS_TOKEN=optional-openai-access-token
OPENAI_WORKLOAD_IDENTITY_SUBJECT_TOKEN=optional-external-oidc-jwt
OPENAI_WORKLOAD_IDENTITY_PROVIDER_ID=optional-openai-wif-provider-id
OPENAI_WORKLOAD_IDENTITY_SERVICE_ACCOUNT_ID=optional-openai-service-account-id
OPENAI_WORKLOAD_IDENTITY_SUBJECT_TOKEN_TYPE=
OPENAI_API_KEY=your-openai-api-key
ANTHROPIC_AUTH_TOKEN=optional-claude-oauth-token
ANTHROPIC_API_KEY=your-anthropic-api-key
ENABLE_EXPERIMENTAL_PERSONAL_TOKENS=false
```

`AGGREGATOR_API_KEYS` protects this gateway. Apps such as Zed should use one of these values as their API key when calling Miaw Token.

## OpenAI OAuth And Workload Identity Credentials

OpenAI-compatible requests use bearer credentials. Miaw Token resolves OpenAI credentials in this order:

1. `OPENAI_ACCESS_TOKEN`
2. Workload Identity Federation token exchange
3. `OPENAI_API_KEY`

For Workload Identity Federation, configure a trusted provider and service account mapping in OpenAI, then set:

```bash
OPENAI_WORKLOAD_IDENTITY_SUBJECT_TOKEN=...
OPENAI_WORKLOAD_IDENTITY_PROVIDER_ID=...
OPENAI_WORKLOAD_IDENTITY_SERVICE_ACCOUNT_ID=...
```

`OPENAI_WORKLOAD_IDENTITY_SUBJECT_TOKEN_TYPE` is optional and defaults to `urn:ietf:params:oauth:token-type:jwt`.

Miaw Token exchanges those values at OpenAI's token endpoint, caches the short-lived access token in memory, and re-exchanges within 60 seconds of expiry. If exchange fails, it falls back to `OPENAI_API_KEY` when configured.

Miaw Token does not read Codex or ChatGPT auth caches for OpenAI provider calls. OpenAI documents Codex access tokens for Codex local workflows, while general OpenAI API calls should use Platform API keys or Workload Identity Federation access tokens.

For setup details and manual test commands, see [OPENAI-OAUTH-GUIDE.md](OPENAI-OAUTH-GUIDE.md).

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

- 27 tests pass.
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

## Test Anthropic-Compatible Routes

```bash
curl http://127.0.0.1:3000/v1/messages \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "anthropic/claude-sonnet-4-6",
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
    "model": "anthropic/claude-sonnet-4-6",
    "max_tokens": 128,
    "stream": true,
    "messages": [
      { "role": "user", "content": "Count to three." }
    ]
  }'
```

## Zed Setup

Use the local gateway key from `AGGREGATOR_API_KEYS` as the API key in Zed.

OpenAI-compatible base URL:

```text
http://127.0.0.1:3000/v1
```

Recommended model ID for the current default alias:

```text
coding-fast
```

Anthropic-compatible base URL:

```text
http://127.0.0.1:3000
```

Recommended Anthropic-compatible model IDs:

```text
anthropic/claude-fable-5
anthropic/claude-opus-4-8
anthropic/claude-sonnet-4-6
anthropic/claude-haiku-4-5
```

## Current Limitations

- Model aliases are currently hardcoded in `@miaw-token/core`.
- Default automated tests do not make live provider calls.
- Provider streaming adapters are shaped and tested, but full live-provider streaming parity needs another implementation pass.
- `/v1/messages/count_tokens` returns `501` in this MVP foundation.
- OpenAI OAuth support uses official access-token bearer credentials or Workload Identity Federation, not Codex or ChatGPT auth cache tokens.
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
