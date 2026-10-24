# Architecture

miaw-token is a monorepo of six packages with a single dependency direction: **server → ai → core**, **client → core**, **cli → ai → core**, and **playground → (a browser SPA that calls into the gateway's HTTP API only)**. All real routing logic lives in `@miaw-token/core`; everything above it is a different lens over the same engine.

| Package | Responsibility |
| --- | --- |
| `@miaw-token/core` | The routing engine: `Aggregator` orchestration, model registry, provider adapters, credential stores, gateway auth, error taxonomy. |
| `@miaw-token/ai` | `MiawAI` — a provider-agnostic facade over the `Aggregator`: generate/stream by model string, provider/model catalogs, runtime credentials, OAuth login. |
| `@miaw-token/server` | Fastify gateway: `/v1` OpenAI- and Anthropic-compatible endpoints (chat, responses, messages, image generation + editing), the unified `/v1/ai` surface, SSE streaming, OpenAPI generation, the docs sites and playground. |
| `@miaw-token/client` | `MiawTokenClient` — embeddable in-process wrapper for apps that want compatibility-surface calls without HTTP. |
| `@miaw-token/cli` | Interactive `npm run setup` / `setup:status` credential wizard (private, `miaw-token` bin). |
| `@miaw-token/playground` | Model comparison chat UI served by the gateway at `/playground` (private; browser SPA over the `/v1/ai` endpoints). |

## The request pipeline

Every generation request — chat completion, responses, Anthropic message, image generation/edit, or unified `generate` — flows through the same `Aggregator` pipeline:

1. **Authenticate** — the gateway token is checked by the configured `GatewayAuthenticator` (local API keys by default, JWT optional).
2. **Resolve the model** — the model registry maps the public `id` or `target` alias to a `ModelDefinition` naming the owning provider and upstream model. Both `coding-fast` and `openai/gpt-6.1-sol` can point at the same upstream.
3. **Resolve the provider** — the provider's `ProviderAdapter` is fetched by name.
4. **Fetch the credential** — the credential store resolves the provider's secret (API-set → environment → OS sources).
5. **Call the adapter** — only the capabilities a provider implements exist on its adapter; anything else surfaces as `UnsupportedOperationError`.
6. **Normalize** — the provider's result is shaped back into the OpenAI or Anthropic response envelope, including streaming variants emitted as SSE.

## Cross-protocol emulation

The gateway is not a dumb proxy per protocol: OpenAI-protocol models (OpenAI API, Codex, ChatGPT subscription, zai-web) can also serve Anthropic-compatible `/v1/messages` requests. The normalization layer in `@miaw-token/core` translates both ways, so an Anthropic-style client can use a model whose upstream only speaks the OpenAI protocol.

## Credentials

Credential resolution is layered and explicit:

- `EnvCredentialStore` (default) reads environment variables; for Anthropic it prefers OAuth (`ANTHROPIC_AUTH_TOKEN`), then Claude Code login credentials (with automatic refresh), then `ANTHROPIC_API_KEY`.
- `EncryptedSqliteCredentialStore` persists API-set credentials as AES-256-GCM encrypted values in a SQLite file (see [Configuration](/configuration) for the passphrase variables).
- `@miaw-token/ai` chains them: credentials set through the library or runtime API win over environment/OS sources.

OAuth browser logins (ChatGPT PKCE, Claude) are generalized in `@miaw-token/ai`; the gateway exposes them as `POST /v1/ai/providers/:provider/login` plus a callback route — the gateway is its own OAuth client.

## The two public surfaces

- **HTTP** — the Fastify gateway maps every `AggregatorError` to a proper HTTP status (401 auth, 404 unknown model, 503 provider unavailable, …) and wraps failures in OpenAI-style error envelopes; `stream: true` requests are emitted as SSE.
- **Library** — `MiawAI` exposes the same capabilities in-process: `generate`/`stream` with one model string, catalogs, masked credentials, and OAuth login. `getAggregator()` hands back the raw `Aggregator` when an embedder needs the compatibility surfaces directly.

Symbol-level detail for the library lives in the [TypeDoc reference](http://127.0.0.1:3000/docs/lib/); endpoint detail lives in the [REST API reference](http://127.0.0.1:3000/docs/api).

## Where to extend

- **Adding or renaming models** → edit the default registry in `packages/core/src/models.ts`.
- **Adding a provider** → implement a `ProviderAdapter` (only the capabilities it supports), register it in the default provider factory, and export it from `@miaw-token/core`.
- **Adding a public core symbol** → export it from `packages/core/src/index.ts`, or the packages above cannot import it.
- **Client-facing errors** → throw an `AggregatorError` subclass so the server maps the intended HTTP status.
