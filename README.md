# Miaw Token

Miaw Token is a local-first AI endpoint aggregator. It exposes OpenAI-compatible and Anthropic-compatible HTTP endpoints while also providing a Node.js library API for apps that want to embed routing directly.

The MVP focuses on official provider API keys, direct local ChatGPT subscription routing, local Codex CLI subscription fallback, Claude OAuth for local Anthropic routing, Zed-compatible endpoint shapes, streaming-compatible service boundaries, and explicit credential ownership. Subscription-backed credential paths are intended for local single-user use and are not recommended for hosted third-party SaaS deployments.

## Packages

- `@miaw-token/core`: provider abstractions, routing, request normalization, credential loading, and error normalization.
- `@miaw-token/ai`: simplified unified AI abstraction (`MiawAI`) — generate/stream on any provider by model string, provider/model catalogs, self-describing schema, runtime credentials, and OAuth login.
- `@miaw-token/server`: Fastify HTTP gateway exposing `/v1` compatibility endpoints and the unified `/v1/ai` API.
- `@miaw-token/client`: embeddable Node.js client around the same core aggregator.
- `@miaw-token/cli`: interactive `npm run setup` / `setup:status` helper for gateway and provider credentials.
- `@miaw-token/playground` (private): model comparison chat UI served by the gateway at `/playground`.

## Quick Start

```bash
npm install
npm run setup            # interactive: gateway key + provider credentials (see below)
npm run build
npm test
npm run dev
```

## Setup CLI

`npm run setup` opens a wizard that automates every credential — it creates `.env`, generates a gateway key, and runs each provider's flow: Claude browser OAuth (or Claude Code reuse), the ChatGPT OAuth sign-in, the Z.AI Coding Plan key (explains the console steps and opens [z.ai/manage-apikey/apikey-list](https://z.ai/manage-apikey/apikey-list)), and the zai-web sidecar including chat.z.ai session-token extraction. `npm run setup:status` prints a masked report of what is configured. Per-provider: `npm run setup claude|chatgpt|zai|zai-web|openai|codex`. See [docs/keys-and-tokens.md](docs/keys-and-tokens.md) for what each flow does and where every key comes from.

Default local auth accepts keys from `AGGREGATOR_API_KEYS`. Provider keys can be supplied through each provider's documented env var (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `DEEPSEEK_API_KEY`, `OPENROUTER_API_KEY`, …); the optional providers are enabled by default and each is disabled with its `ENABLE_..._PROVIDER=false` flag. OpenAI subscription usage can be routed directly through ChatGPT/Codex OAuth, or through the local Codex CLI fallback. Z.AI GLM Coding Plan usage routes with `ZAI_SUBSCRIPTION_API_KEY` (see [docs/ZAI-SUBSCRIPTION-GUIDE.md](docs/ZAI-SUBSCRIPTION-GUIDE.md)). The Z.AI web chat can be used with a logged-in session through a local GLM-Free-API sidecar with `ZAI_WEB_API_KEY` (see [docs/ZAI-WEB-GUIDE.md](docs/ZAI-WEB-GUIDE.md)). Anthropic supports Claude OAuth via `ANTHROPIC_AUTH_TOKEN` or Claude Code login credentials.

For the full setup and manual testing walkthrough, see [docs/setup-and-testing.md](docs/setup-and-testing.md). For third-party client setup, see [docs/THIRD-PARTY-CLIENTS.md](docs/THIRD-PARTY-CLIENTS.md).

## Documentation

With the gateway running (`npm run dev`):

- **Model comparison playground:** `http://127.0.0.1:3000/playground` — one prompt broadcast to every selected model in parallel, with per-model responses, timing, and token metrics, plus a Connect panel that triggers OAuth sign-ins (Claude, ChatGPT) and key forms (OpenAI, Z.AI). Build it with `npm run playground:build` (output is not committed); `npm run playground:dev` gives a hot-reload dev server. See [docs/PLAYGROUND-GUIDE.md](docs/PLAYGROUND-GUIDE.md).
- **Developer guides:** `http://127.0.0.1:3000/docs` — the VitePress site built from `docs/`: what miaw-token is, setup, configuration, architecture, and client guides. Generate it with `npm run docs:site` (output is not committed); use `npm run docs:site:dev` for a live preview while writing.
- **Runnable API reference:** `http://127.0.0.1:3000/docs/api` — [Scalar](https://github.com/scalar/scalar): browse every REST endpoint and execute real requests from the built-in API client (paste a gateway key from `AGGREGATOR_API_KEYS` into the auth sidebar once).
- **OpenAPI document:** `http://127.0.0.1:3000/openapi.json` — generated live from the Fastify route schemas, so it always matches the running server.
- **Library API reference:** `http://127.0.0.1:3000/docs/lib` — the TypeDoc reference for `@miaw-token/ai`, generated with `npm run docs:ai` (the former `/docs/ai` path redirects here).

The unified `/v1/ai` surface is additionally self-describing at `GET /v1/ai/schema`; the prose guide lives in [docs/AI-API.md](docs/AI-API.md).

## Implemented Capabilities

- Unified AI API: `GET /v1/ai/schema`, `GET /v1/ai/providers`, `GET /v1/ai/models`, `POST /v1/ai/generate` (with SSE streaming), a masked credentials API, and OAuth login endpoints — all mirrored by the `@miaw-token/ai` library. See [docs/AI-API.md](docs/AI-API.md).
- Model comparison playground at `/playground`: parallel multi-model chat with per-model timing and token metrics, no login, and in-browser credential connect flows. See [docs/PLAYGROUND-GUIDE.md](docs/PLAYGROUND-GUIDE.md).
- OpenAI-compatible `GET /v1/models`, `POST /v1/chat/completions`, `POST /v1/responses`, `POST /v1/images/generations`, and `POST /v1/images/edits`.
- Anthropic-compatible `POST /v1/messages`.
- Local gateway API-key auth, plus a pluggable JWT authenticator built on `jose`.
- Official OpenAI and Anthropic API-key provider adapters, with official OpenAI image generation (`gpt-image-1-mini` as the low-cost default).
- Image generation wired and live-verified on 18 connectors, plus reference-based image editing on 10 (`openai`, `openai-subscription`, `qwencloud`, `openrouter`, `grok`, `hunyuan`, `minimax` + Token Plan twin, `gemini`, `openai-compatible`) — all served through the provider-agnostic `POST /v1/images/generations` / `POST /v1/images/edits` routes. Campaign status: [docs/IMAGE-GENERATION-ROADMAP.md](docs/IMAGE-GENERATION-ROADMAP.md).
- Fifteen first-party API-key connectors: OpenAI, Anthropic, QwenCloud, DeepSeek, Grok (xAI), Kimi (Moonshot), Hunyuan (Tencent TokenHub), MiniMax, MiMo (Xiaomi), Mistral, NVIDIA NIM, Gemini, Z.AI PAYG, OpenRouter, and Perplexity.
- Subscription connectors: Z.AI GLM Coding Plan, MiniMax Token Plan, and Qoder Forward API keys, plus direct ChatGPT subscription routing (OAuth, with separately gated experimental image generation) and the local Codex CLI provider.
- Eleven web/client-protocol bridges riding free tiers with your logged-in sessions: ChatGPT, Gemini, Qwen, QwenCloud, Z.AI (via a local GLM-Free-API sidecar), DeepSeek, Grok, Kimi, MiMo, and MiniMax web chats, plus Qoder's COSY-signed client protocol.
- A generic OpenAI-compatible endpoint connector with built-in presets for Groq, Cerebras, Together, Fireworks, DeepInfra, Novita, SiliconFlow, and Chutes, plus self-hosted vLLM/ollama endpoints.
- Cross-protocol emulation: OpenAI-protocol models also serve Anthropic-compatible `/v1/messages` requests, with native Anthropic upstreams for DeepSeek, Kimi, MiniMax, QwenCloud, and the Z.AI Coding Plan — and Anthropic-native Claude models now also serve the OpenAI-compatible surface (`/v1/chat/completions` with native chunk streaming, `/v1/responses`) through local translation.
- The full 32-connector inventory, per-provider model catalogs, and surface-coverage matrix live in [docs/PROVIDER-COVERAGE-REPORT.md](docs/PROVIDER-COVERAGE-REPORT.md).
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

For the simplified, provider-agnostic surface, import `@miaw-token/ai` instead and switch providers by changing one model string:

```ts
import { MiawAI } from '@miaw-token/ai';

const ai = new MiawAI({
  credentials: { 'zai-subscription': { type: 'api-key', value: process.env.ZAI_SUBSCRIPTION_API_KEY! } },
  enableZaiSubscriptionProvider: true
});

const result = await ai.generate({ model: 'zai/glm-5.3', prompt: 'hello' });
console.log(result.content, result.provider, result.usage);
```

See [docs/AI-API.md](docs/AI-API.md) for the full unified library and HTTP reference.
