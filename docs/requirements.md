# Requirements: Miaw Token AI Endpoint Aggregator

## Goal

Create a Node.js/TypeScript library and self-hosted API gateway that lets other apps consume OpenAI-compatible and Anthropic-compatible endpoints while Miaw Token routes requests to configured provider credentials.

## MVP Scope

- Expose:
  - `GET /healthz`
  - `GET /v1/models`
  - `POST /v1/chat/completions`
  - `POST /v1/responses`
  - `POST /v1/messages`
- Provide `@miaw-token/core` for provider abstractions, model routing, request normalization, credential loading, and error normalization.
- Provide `@miaw-token/server` for Fastify HTTP endpoints.
- Provide `@miaw-token/client` for embeddable Node.js usage.
- Authenticate gateway clients with local API keys from environment configuration.
- Add optional JWT/OIDC validation interfaces, with local JWT validation implemented and full issuer discovery/management kept as a later hardening pass.
- Support official OpenAI and Anthropic API keys as production upstream credentials.
- Support Claude OAuth as a local single-user Anthropic upstream credential, with API-key fallback.
- Route model aliases such as `coding-fast` to provider model IDs such as `openai/gpt-6.1-sol`, `anthropic/claude-fable-5-1`, `anthropic/claude-opus-5-5`, `anthropic/claude-sonnet-5-5`, or `anthropic/claude-haiku-5-5`.
- Preserve streaming boundaries with async iterable events so HTTP endpoints can emit SSE.

## Non-Goals

- Hosted SaaS account management.
- Circumventing provider terms or using personal subscription tokens in a hosted third-party product.
- Multi-user Claude OAuth account management.
- Complete OpenAI Responses feature parity.
- Complete Anthropic token-counting implementation.
- UI dashboard.

## Security Requirements

- Never log provider API keys or client bearer tokens.
- Require API-key auth on all `/v1` endpoints.
- Store provider credentials through abstractions that can support encryption at rest.
- Default implementation reads provider credentials from environment variables.
- Never commit OAuth tokens, provider API keys, or Claude Code credential files.
- Local SQLite credential storage must encrypt secret values before writing them to disk.

## Endpoint Compatibility

- OpenAI-compatible endpoints return OpenAI-shaped success and error bodies.
- Anthropic-compatible endpoints return Anthropic-shaped success and error bodies.
- `stream: true` requests use SSE-compatible async event streams.
- Unknown models fail with a normalized model-not-found error.

## Acceptance Criteria

- `npm install`, `npm run build`, and `npm test` work from the root.
- The server can start with only `AGGREGATOR_API_KEYS` configured.
- `GET /v1/models` returns configured model aliases and provider model IDs.
- `POST /v1/chat/completions` validates auth, routes to a provider, and returns OpenAI-compatible output.
- `POST /v1/messages` validates auth, routes to a provider, and returns Anthropic-compatible output.
- Encrypted SQLite credential storage persists credentials without plaintext provider secrets in the database file.
- Default tests do not require live provider credentials.
- Anthropic requests use Claude OAuth when configured and otherwise fall back to `ANTHROPIC_API_KEY`.
