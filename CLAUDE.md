# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

> Note: a different `CLAUDE.md` exists at the parent path `../CLAUDE.md` and documents an unrelated WhatsApp automation project. It does **not** apply here. This repository (`miaw-token`) is a self-hosted AI endpoint aggregator and is independent of that one.

## Project Overview

**Miaw Token** is a local-first AI endpoint aggregator. It exposes **OpenAI-compatible** and **Anthropic-compatible** HTTP endpoints in front of upstream provider APIs, and also ships an embeddable Node.js library that wraps the same routing core.

The MVP targets official provider API keys, **Claude OAuth** for local Anthropic routing (single-user/local only — not for hosted multi-tenant SaaS), and Zed-compatible endpoint shapes. Credential ownership is explicit and pluggable.

## Commands

This is an npm **workspaces** monorepo (`packages/*`). Run all commands from the repo root unless noted. Node `>=20`.

```bash
npm install               # install all workspaces
npm run build             # tsc -b across core → client → server (project references)
npm run typecheck         # type-check only, no emit
npm run clean             # remove dist/ and coverage/

npm test                  # vitest run (all packages)
npm run test:watch        # vitest watch mode

npm run dev               # start the gateway via tsx — rebuilds @miaw-token/core ONLY;
                          # after changing packages/ai or the guides site also run
                          # `npm --workspace @miaw-token/ai run build` / `npm run docs:site`
npm start                 # run the compiled server (requires npm run build first)

npm run setup             # interactive credential setup wizard (@miaw-token/cli)
npm run setup:status      # non-interactive report of configured credentials

npm run docs:ai           # generate the TypeDoc reference for @miaw-token/ai (served at /docs/lib)
npm run docs:site         # build the VitePress developer guides site (served at /docs)
npm run docs:site:dev     # live-preview the guides site while writing docs

npm run playground:build  # build the model comparison playground (served at /playground)
npm run playground:dev    # hot-reload dev server for the playground (proxies /v1 to the gateway)

npm run sidecar:build     # build the vendored Z.AI web sidecar binaries (needs Go)
npm run sidecar:collect   # refill the sidecar's captcha device-token pool
```

**Run a single test file or test:**
```bash
npx vitest run packages/core/src/aggregator.test.ts        # one file
npx vitest run -t "resolves anthropic"                      # by test name
npx vitest packages/server/src/server.test.ts              # watch one file
```

Tests are colocated with source as `*.test.ts` / `*.test.tsx` (vitest `include: packages/**/*.test.{ts,tsx}`). Vitest aliases `@miaw-token/core` and `@miaw-token/ai` directly to TypeScript source, so tests run against source without a build step.

## Architecture

Six packages, with a single dependency direction: **server → ai → core**, **client → core**, **cli → ai → core**, and **playground → (browser calls into the gateway's HTTP API only)**.

### `@miaw-token/core` — the routing engine
The only package with real logic. Everything flows through one class.

- **`Aggregator`** (`aggregator.ts`) — the orchestrator. Each public method (`createChatCompletion`, `streamChatCompletion`, `createResponse`, `createAnthropicMessage`, `streamAnthropicMessage`) follows the same pipeline:
  1. `assertAuthenticated(authToken)` via the `GatewayAuthenticator`
  2. `resolveModel(id)` via the `ModelRegistry` → `ModelDefinition`
  3. `resolveProvider(model.provider)` → `ProviderAdapter`
  4. fetch the provider credential from the `CredentialStore`
  5. call the adapter and normalize its `ProviderTextResult` back into the OpenAI/Anthropic response shape.

  All four collaborators (registry, authenticator, providers, credentialStore) are injected via `AggregatorOptions` and fall back to defaults — this is the main extension seam.

- **`models.ts`** — `StaticModelRegistry` + `createDefaultModelRegistry()`. A model has a public `id`, a `provider`, the upstream `providerModel`, and an optional `target` alias. `resolve()` matches on either `id` or `target`, so e.g. both `coding-fast` and `openai/gpt-6.1-sol` route to the same upstream model. **Adding/renaming models happens here.**

- **`providers.ts`** — `createDefaultProviders()` assembles all 32 connectors: `OpenAIProvider` and `AnthropicProvider` plus the per-provider `*-provider.ts` adapters, all `fetch`-based `ProviderAdapter`s. Capabilities are optional methods on the adapter (`chatCompletion`, `responses`, `messages`, `stream*`, `imageGeneration`, `imageEdit`, `keyStatus`); missing capabilities surface as `UnsupportedOperationError`. The Anthropic adapter branches on `credential.type === 'oauth'`: OAuth requests use `Bearer` auth + Claude Code beta headers + a CLI user-agent, and prepend the `"You are Claude Code…"` system block (`wrapOAuthSystemPrompt`); API-key requests use the plain `x-api-key` path. Optional providers (everything beyond openai/anthropic) are registered behind their `ENABLE_*_PROVIDER` flags.

- **`credentials.ts`** — `CredentialStore` implementations:
  - `EnvCredentialStore` (default): reads `OPENAI_API_KEY`; for Anthropic prefers `ANTHROPIC_AUTH_TOKEN` (oauth) → **Claude Code login credentials** → **miaw-token's own Claude OAuth store** (`~/.miaw-token/claude-oauth.json`, written by the browser sign-in; see `claude-oauth.ts`) → `ANTHROPIC_API_KEY` (api-key). Claude Code creds are read from the macOS Keychain (`security`) on darwin, or `~/.claude/.credentials.json` elsewhere; expired OAuth tokens are auto-refreshed against `console.anthropic.com` and written back to whichever source produced them.
  - `EncryptedSqliteCredentialStore`: AES-256-GCM encrypted values in a `sql.js` SQLite file (`open()` factory, async persist on every write).
  - `ExperimentalPersonalTokenStore`: gated, off by default.

- **`auth.ts`** — `GatewayAuthenticator`s: `LocalApiKeyAuthenticator` (allow-all when no keys configured, otherwise set membership) and `JwtGatewayAuthenticator` (`jose` HS verification).

- **`errors.ts`** — `AggregatorError` base with `code` + `statusCode`; subclasses (`AuthError` 401, `ModelNotFoundError` 404, `ProviderUnavailableError` 503, `UnsupportedOperationError` 400) drive HTTP status mapping in the server.

- **`types.ts`** — all shared interfaces and the public/provider request-response shapes. `index.ts` is the package's public API barrel.

### `@miaw-token/ai` — simplified unified abstraction
- **`miaw-ai.ts`** — `MiawAI`, the provider-agnostic facade over `Aggregator`. `generate`/`stream` take one model string (id or alias) and route by adapter capability (chat vs messages), normalizing to a unified `ai.generation` result with provider info and usage. Also exposes `listProviders`, `listModels`, `getSchema`, `setCredential`/`deleteCredential`/`listCredentials` (masked), and OAuth `login`/`startLogin`/`completeLogin`. `getAggregator()` hands back the underlying `Aggregator` for the compatibility surfaces.
- **`catalog.ts`** — declarative `ProviderDescriptor` registry: auth methods (OAuth preferred for Claude and ChatGPT sign-in, API keys for Z.AI and the OpenAI platform), env vars, capabilities, and enable flags per provider.
- **`credentials.ts`** — `ChainedCredentialStore` (lib > API-set > env/OS precedence) and `RuntimeCredentialManager` (encrypted SQLite persistence behind `MIAW_CREDENTIALS_DB_PASSPHRASE`/`MIAW_CREDENTIALS_DB_PATH`, memory-only without a passphrase).
- **`schema.ts`** — `buildSchemaDocument()`: the self-describing catalog served at `GET /v1/ai/schema` (endpoints + JSON Schemas + live provider/model lists).
- **`oauth-login.ts`** — generalized PKCE browser sign-ins: `runOpenAISubscriptionBrowserLogin` (ChatGPT, used by the auth CLI) and `runClaudeBrowserLogin` (Anthropic OAuth, stores to miaw-token's own claude-oauth file), plus `start`/`complete…Login` pairs for the gateway's login/callback endpoints.

### `@miaw-token/server` — Fastify HTTP gateway
- **`index.ts`** — `buildServer(options)` returns a `FastifyInstance` wrapping one `MiawAI` facade (whose `Aggregator` serves the compatibility routes). Routes: `GET /healthz`, `GET /v1/models`, `POST /v1/chat/completions`, `POST /v1/responses`, `POST /v1/messages` (Anthropic), a `501` stub for `/v1/messages/count_tokens`, `POST /v1/images/generations` + `POST /v1/images/edits` (provider-agnostic, 50MB bodyLimit), plus the unified surface: `GET /v1/ai/schema`, `GET /v1/ai/providers`, `GET /v1/ai/models`, `POST /v1/ai/generate` (SSE via `encodeUnifiedSse` when `stream`), masked `GET/PUT/DELETE /v1/ai/credentials(/:provider)`, `GET /v1/ai/providers/:provider/key-status`, and `POST /v1/ai/providers/:provider/login` (+`/browser-login`) + `GET /v1/ai/auth/callback` (the gateway is its own OAuth client). Gateway tokens are extracted from `Authorization: Bearer` or, as a fallback for Anthropic-style clients, the `x-api-key` header; `stream: true` requests are collected and emitted as SSE (`encodeSse`, with `[DONE]` for OpenAI and named `event:` lines for Anthropic). `setErrorHandler` maps `AggregatorError` → OpenAI-style error JSON. `readServerOptionsFromEnv` maps env → `ServerOptions`.
- **`env.ts`** — walks up from cwd to find the nearest `.env` and loads it via dotenv.
- **`cli.ts`** — the `miaw-token-server` bin entry: load env, read `HOST`/`PORT`, `buildServer`, `listen`.

### `@miaw-token/client` — embeddable library
- **`MiawTokenClient`** (`index.ts`) — thin wrapper that constructs an in-process `Aggregator` and exposes `chatCompletions.create`, injecting the configured `gatewayApiKey` as the auth token. No HTTP — calls the core directly.

### `@miaw-token/cli` — setup helper (private, `miaw-token` bin)
- **`src/cli.ts`** — dispatches `setup [target]` / `status`. `src/wizard.ts` runs preflight (ensure `.env`, generate `AGGREGATOR_API_KEYS`) then per-provider flows in `src/flows.ts` (Claude browser OAuth or Claude Code reuse/paste, ChatGPT sign-in, Z.AI Coding Plan key, zai-web sidecar + token extraction, OpenAI key, codex login), ending with a masked summary. `src/status.ts` reports credential sources per provider; `src/env-file.ts` updates `.env` preserving layout; `src/prompts.ts` is the readline prompt set. All side effects (prompts, browser, commands, fetch) are injectable for tests.

### `@miaw-token/playground` — model comparison UI (private)
- A React 19 + Vite + Tailwind SPA built to `packages/playground/dist` and served statically by the gateway at `/playground` (same optional-output arrangement as the docs sites). No login: it calls the unified API (`/v1/ai/providers`, `/v1/ai/generate`, credentials and OAuth login endpoints) directly from the browser, prompting for a gateway key only on 401. `src/comparison/runner.ts` is the pure fan-out/timing core (unit-tested); components have SSR render smoke tests. Vite `resolve.dedupe` keeps the hoisted react@18 (vitepress docsearch) out of the react@19 bundle — keep it when touching the config.

### `sidecar/glm-free-api` — vendored Z.AI web bridge (Go)
- The MIT-licensed GLM-Free-API engine (upstream pinned in its `VENDOR.md`) that drives chat.z.ai behind the `zai-web` provider. Built locally via `npm run sidecar:build` (binaries and the harvested `tokens.sqlite` are gitignored); the captcha pool is refilled with `npm run sidecar:collect`. The gateway owns its lifecycle (`packages/server/src/zai-web-sidecar.ts`, wired in `cli.ts`): it spawns the binary as a child when the provider is enabled and no external sidecar answers at `ZAI_WEB_BASE_URL`, pipes its output into the log with a `[zai-web]` prefix, and kills it on shutdown.

## Conventions

- **ESM throughout** (`"type": "module"`, `module: NodeNext`). Relative imports **must** use explicit `.js` extensions even in `.ts` source (e.g. `import { Aggregator } from './aggregator.js'`).
- **Adding a new model** → edit `createDefaultModelRegistry()` in `core/src/models.ts`.
- **Adding a new provider** → implement `ProviderAdapter` in `core/src/providers.ts`, register it in `createDefaultProviders()`, and export from `core/src/index.ts`. Implement only the capability methods it supports.
- **Adding a public core symbol** → export it (and its types) from `core/src/index.ts`, or server/client can't import it.
- **Errors that should reach clients** → throw an `AggregatorError` subclass so the server maps the right HTTP status.

## Environment Variables (server)

```bash
PORT=3000
HOST=127.0.0.1
AGGREGATOR_API_KEYS=dev-local-key      # CSV of accepted gateway keys; empty = allow all
OPENAI_API_KEY=
ANTHROPIC_AUTH_TOKEN=                   # Claude OAuth bearer (preferred for Anthropic)
ANTHROPIC_API_KEY=                      # fallback if no OAuth
ZAI_SUBSCRIPTION_API_KEY=               # Z.AI GLM Coding Plan key
ENABLE_EXPERIMENTAL_PERSONAL_TOKENS=false
# Optional providers default to enabled; set a flag to "false" to disable.
ENABLE_CODEX_PROVIDER=true
ENABLE_OPENAI_SUBSCRIPTION_PROVIDER=true
ENABLE_OPENAI_SUBSCRIPTION_IMAGE_PROVIDER=false
ENABLE_ZAI_SUBSCRIPTION_PROVIDER=true
ENABLE_ZAI_WEB_PROVIDER=true
ENABLE_QWEN_WEB_PROVIDER=true            # chat.qwen.ai bridge (QWEN_WEB_TOKEN)
ENABLE_CHATGPT_WEB_PROVIDER=true         # chatgpt.com bridge (CHATGPT_WEB_SESSION)
ENABLE_GEMINI_WEB_PROVIDER=true          # gemini.google.com bridge (GEMINI_WEB_SESSION)
ENABLE_QWENCLOUD_PROVIDER=true           # QwenCloud official API (QWENCLOUD_API_KEY)
ENABLE_QWENCLOUD_WEB_PROVIDER=true       # qwencloud.com /try-ai bridge (QWENCLOUD_WEB_SESSION)
ENABLE_DEEPSEEK_PROVIDER=true            # DeepSeek official API (DEEPSEEK_API_KEY)
ENABLE_DEEPSEEK_WEB_PROVIDER=true        # chat.deepseek.com free web bridge (DEEPSEEK_WEB_TOKEN)
ENABLE_MIMO_PROVIDER=true                # Xiaomi MiMo official API (MIMO_API_KEY)
ENABLE_OPENROUTER_PROVIDER=true          # OpenRouter aggregator (OPENROUTER_API_KEY)
ENABLE_GROK_PROVIDER=true                # xAI Grok official API (XAI_API_KEY)
ENABLE_GROK_WEB_PROVIDER=true            # grok.com free web bridge (GROK_WEB_SESSION, resident Chrome)
ENABLE_KIMI_PROVIDER=true                # Moonshot Kimi official API (KIMI_API_KEY)
ENABLE_KIMI_WEB_PROVIDER=true            # kimi.com free web bridge (KIMI_WEB_TOKEN, Connect protocol)
ENABLE_HUNYUAN_PROVIDER=true             # Tencent Hunyuan official API (HUNYUAN_API_KEY)
ENABLE_MINIMAX_PROVIDER=true             # MiniMax official API (MINIMAX_API_KEY)
ENABLE_MINIMAX_TOKEN_PLAN_PROVIDER=true   # MiniMax Token Plan subscription (MINIMAX_TOKEN_PLAN_API_KEY)
ENABLE_MISTRAL_PROVIDER=true             # Mistral La Plateforme official API (MISTRAL_API_KEY)
ENABLE_COHERE_PROVIDER=true              # Cohere official API, compatibility/v1 Chat lane (COHERE_API_KEY)
ENABLE_NVIDIA_PROVIDER=true              # NVIDIA NIM official API (NVIDIA_API_KEY)
ENABLE_GEMINI_PROVIDER=true              # Gemini direct API — Nano Banana image generation (GEMINI_API_KEY)
ENABLE_ZAI_PROVIDER=true                 # Z.AI PAYG API — image generation (ZAI_API_KEY)
ENABLE_PERPLEXITY_PROVIDER=true          # Perplexity Agent API, Responses protocol (PERPLEXITY_API_KEY)
ENABLE_QODER_PROVIDER=true                # Qoder Forward API (QODER_API_KEY PAT; live-blocked for the current PAT class)
ENABLE_QODER_WEB_PROVIDER=true            # qoder-web COSY client-protocol bridge (QODER_WEB_PAT)
ENABLE_MIMO_WEB_PROVIDER=true             # aistudio.xiaomimimo.com free web bridge (MIMO_WEB_TOKEN)
ENABLE_MINIMAX_WEB_PROVIDER=true          # MiniMax Agent free web bridge (MINIMAX_WEB_TOKEN)
ENABLE_OPENAI_COMPATIBLE_PROVIDER=true   # generic OpenAI-compatible endpoints (OPENAI_COMPATIBLE_BASE_URL + OPENAI_COMPATIBLE_API_KEY, or .miaw/openai-compatible.json)
QWENCLOUD_API_KEY=                       # sk-… pay-as-you-go or sk-sp-… Token Plan; routed by prefix
DEEPSEEK_API_KEY=                        # pay-as-you-go; balance must be topped up (402 otherwise)
DEEPSEEK_WEB_TOKEN=                      # userToken from npm run auth:deepseek-web (or .deepseek-web-token.env)
MIMO_API_KEY=
MIMO_WEB_TOKEN= # session blob from npm run auth:mimo-web (cookies + passport)
MIMO_WEB_SESSION= # raw Cookie-header paste fallback (no auto-mint)                            # pay-as-you-go; platform.xiaomimimo.com (402 when credit empties)
OPENROUTER_API_KEY=                      # sk-or-v1-… usage-based aggregator; openrouter.ai/keys (per-key credit caps)
XAI_API_KEY=                             # pay-per-token, no free tier; console.x.ai
GROK_WEB_SESSION=                        # session blob from npm run auth:grok-web (or .grok-web-token.env; the blob is the durable credential — sso cookies are session-scoped)
KIMI_API_KEY=                            # pay-per-token; platform.kimi.ai (kimi-k3 needs a $1 top-up)
KIMI_WEB_TOKEN=                          # session blob from npm run auth:kimi-web (or .kimi-web-token.env; refresh JWT ~90d)
HUNYUAN_API_KEY=                         # pay-per-token; console.cloud.tencent.com/hunyuan/api-key (CN-ID accounts; TC3 pairs don't work)
MINIMAX_API_KEY=                         # pay-as-you-go; platform.minimax.io PAYG API Key (NOT the Token Plan Subscription Key)
MINIMAX_TOKEN_PLAN_API_KEY=               # Subscription Key (sk-cp-…); platform.minimax.io Billing → Token Plan — NOT the PAYG key
MINIMAX_WEB_TOKEN=                       # session blob from npm run auth:minimax-web (JWT pair + fingerprint; auto-renews on 401)
MISTRAL_API_KEY=                         # pay-as-you-go; console.mistral.ai (La Plateforme; Vibe Pro's $30/mo credits spend from the same key)
COHERE_API_KEY=                          # pay-as-you-go (trial keys self-serve); dashboard.cohere.com — compatibility/v1 Chat lane, Command A family
NVIDIA_API_KEY=                          # nvapi-… key from build.nvidia.com (trial ~1k credits historically, migrating to PAYG)
PERPLEXITY_API_KEY=                      # pay-as-you-go; console.perplexity.ai (Agent API at api.perplexity.ai/v1; Router API is separate limited-preview)
QODER_API_KEY=                            # Qoder PAT (pt-…); api.qoder.com/v1 Forward API, plan credits — Bearer-rejected for this PAT class (qoder-web serves the same PAT)
QODER_WEB_PAT=                            # same Qoder PAT driving the qoder-web client-protocol bridge (falls back to QODER_API_KEY)
OPENAI_COMPATIBLE_API_KEY=               # key for the single OpenAI-compatible endpoint (when OPENAI_COMPATIBLE_BASE_URL is set)
OPENAI_COMPATIBLE_BASE_URL=               # bring any OpenAI-compatible host (groq/cerebras/together/… or self-hosted vLLM); see docs/OPENAI-COMPATIBLE-GUIDE.md
MIAW_CREDENTIALS_DB_PATH=            # default ~/.miaw-token/credentials.db
MIAW_CREDENTIALS_DB_PASSPHRASE=      # unset = API-set credentials stay in memory
```

## Further Docs

The `docs/` directory doubles as the source of the VitePress developer-guides site (`npm run docs:site`, served at `/docs` on the gateway; `/docs/api` is Scalar, `/docs/lib` is the TypeDoc reference — internal design notes like `requirements.md` are excluded from the site).

- `docs/setup-and-testing.md` — full setup + manual testing walkthrough
- `docs/keys-and-tokens.md` — where every key/token comes from and how the setup CLI gets it
- `docs/PLAYGROUND-GUIDE.md` — the model comparison playground at `/playground`
- `docs/AI-API.md` — unified AI library + `/v1/ai` API reference
- `docs/CLAUDE-OAUTH-GUIDE.md` — Claude OAuth token extraction/setup
- `docs/QWEN-WEB-GUIDE.md`, `docs/CHATGPT-WEB-GUIDE.md`, `docs/GEMINI-WEB-GUIDE.md` — native web-chat bridges
- `docs/QWENCLOUD-GUIDE.md`, `docs/QWENCLOUD-WEB-GUIDE.md` — QwenCloud API and /try-ai bridge
- `docs/DEEPSEEK-GUIDE.md` — DeepSeek official API (pay-as-you-go)
- `docs/DEEPSEEK-WEB-GUIDE.md` — chat.deepseek.com free web bridge (login capture + local PoW)
- `docs/MIMO-GUIDE.md`
- `docs/MIMO-WEB-GUIDE.md` — Xiaomi MiMo official API (pay-as-you-go, V2.6 ids only)
- `docs/OPENROUTER-GUIDE.md` — OpenRouter aggregator (usage-based credits, 500+ models, free-tier notes, routing prefs)
- `docs/GROK-GUIDE.md` — xAI Grok official API (pay-per-token flagship, swappable id map)
- `docs/GROK-WEB-GUIDE.md` — grok.com free web bridge (resident Chrome, WebSocket gateway, tier-honest mode list)
- `docs/KIMI-GUIDE.md` — Moonshot Kimi official API (pay-per-token, kimi-k3 top-up gate, Anthropic-compat follow-up surface)
- `docs/KIMI-WEB-GUIDE.md` — kimi.com free web bridge (Connect protocol, refresh-token exchange, tier-honest model list)
- `docs/HUNYUAN-GUIDE.md` — Tencent Hunyuan official API (pay-per-token, TokenHub, TC3 decommission note, two console surfaces)
- `docs/MINIMAX-GUIDE.md` — MiniMax official API (PAYG API Key vs Token Plan Subscription Key, M3 tiered pricing, Token Plan connector section, Anthropic-compat + Responses follow-up surfaces)
- `docs/MINIMAX-WEB-GUIDE.md` — MiniMax Agent free web chat (signed-fingerprint bridge, JWT pair + renewal, M3.1-Flash-Preview/M3/M2.7 free-tier curation)
- `docs/MISTRAL-GUIDE.md` — Mistral La Plateforme official API (pay-as-you-go, Vibe credits note, deprecated Magistral/Devstral/Pixtral warning)
- `docs/COHERE-GUIDE.md` — Cohere official API (compatibility/v1 Chat lane, pay-as-you-go, 2025-09 deprecation-wave curation, 401 {id,message} envelope)
- `docs/NIM-GUIDE.md` — NVIDIA NIM official API (Nemotron family, default-on reasoning, public /models catalog, 403 problem+json bad-key shape)
- `docs/PERPLEXITY-GUIDE.md` — Perplexity Agent API (Responses protocol, curated open-weight quartet, Router preview note)
- `docs/QODER-GUIDE.md` — Qoder Forward API (PAT, plan credits, tier vocabulary, live-block note)
- `docs/QODER-WEB-GUIDE.md` — qoder-web COSY client-protocol bridge (live-verified statics, quota route)
- `docs/PROVIDER-COVERAGE-REPORT.md` — the 32-connector master inventory + have/open/hold status accounting
- `docs/IMAGE-GENERATION-ROADMAP.md` — image generation + editing campaign (18 gen / 10 edit connectors)
- `docs/requirements.md`, `docs/research.md` — design background
