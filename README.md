# Miaw Token

Miaw Token is a local-first AI endpoint aggregator. It exposes OpenAI-compatible and Anthropic-compatible HTTP endpoints while also providing a Node.js library API for apps that want to embed routing directly.

The MVP focuses on official provider API keys, direct local ChatGPT subscription routing, local Codex CLI subscription fallback, Claude OAuth for local Anthropic routing, Zed-compatible endpoint shapes, streaming-compatible service boundaries, and explicit credential ownership. Subscription-backed credential paths are intended for local single-user use and are not recommended for hosted third-party SaaS deployments.

## Packages

- `@miaw-token/core`: provider abstractions, routing, request normalization, credential loading, and error normalization.
- `@miaw-token/server`: Fastify HTTP gateway exposing `/v1` compatibility endpoints.
- `@miaw-token/client`: embeddable Node.js client around the same core aggregator.

## Quick Start

```bash
npm install
cp .env.example .env
npm run build
npm test
npm run dev
```

Default local auth accepts keys from `AGGREGATOR_API_KEYS`. Provider keys can be supplied through `OPENAI_API_KEY` and `ANTHROPIC_API_KEY`; OpenAI subscription usage can be routed directly through ChatGPT/Codex OAuth with `ENABLE_OPENAI_SUBSCRIPTION_PROVIDER=true`, or through the local Codex CLI fallback with `ENABLE_CODEX_PROVIDER=true`. Z.AI GLM Coding Plan usage can be routed with `ENABLE_ZAI_SUBSCRIPTION_PROVIDER=true` plus `ZAI_SUBSCRIPTION_API_KEY` (see [docs/ZAI-SUBSCRIPTION-GUIDE.md](docs/ZAI-SUBSCRIPTION-GUIDE.md)). Anthropic supports Claude OAuth via `ANTHROPIC_AUTH_TOKEN` or Claude Code login credentials.

For the full setup and manual testing walkthrough, see [docs/setup-and-testing.md](docs/setup-and-testing.md). For third-party client setup, see [docs/THIRD-PARTY-CLIENTS.md](docs/THIRD-PARTY-CLIENTS.md).

## Implemented Capabilities

- OpenAI-compatible `GET /v1/models`, `POST /v1/chat/completions`, `POST /v1/responses`, `POST /v1/images/generations`, and `POST /v1/images/edits`.
- Anthropic-compatible `POST /v1/messages`.
- Local gateway API-key auth, plus a pluggable JWT authenticator built on `jose`.
- Official OpenAI and Anthropic API-key provider adapters.
- Official OpenAI API-key image generation with `gpt-image-1-mini` as the low-cost default.
- Optional direct ChatGPT subscription provider using local OAuth credentials, with separately gated experimental image generation.
- Optional local Codex CLI provider for ChatGPT/Codex subscription-backed requests.
- Optional Z.AI GLM Coding Plan provider covering both OpenAI- and Anthropic-compatible requests.
- Claude OAuth-first Anthropic credentials with API-key fallback.
- Environment credential loading and encrypted SQLite credential storage through `EncryptedSqliteCredentialStore`.
- Async iterable stream adapters with SSE output for OpenAI-compatible chat completions.

## Connect A Client

Use one of the values from `AGGREGATOR_API_KEYS` as the API key in the consuming app.

OpenAI-compatible clients should use:

```text
http://127.0.0.1:3000/v1
```

Anthropic-compatible clients should use:

```text
http://127.0.0.1:3000
```

For Zed, Cursor, VS Code/Continue, OpenCode, Pi, OpenClaw, Hermes Agent, Paperclip, and generic agent examples, see [docs/THIRD-PARTY-CLIENTS.md](docs/THIRD-PARTY-CLIENTS.md).

## Library Usage

```ts
import { MiawTokenClient } from '@miaw-token/client';

const client = new MiawTokenClient({
  gatewayApiKey: 'dev-local-key',
  gatewayApiKeys: ['dev-local-key']
});

const response = await client.chatCompletions.create({
  model: 'coding-fast',
  messages: [{ role: 'user', content: 'hello' }]
});

console.log(response.choices[0]?.message.content);
```
