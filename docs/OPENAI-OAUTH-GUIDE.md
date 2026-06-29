# OpenAI OAuth And Workload Identity Guide

This guide explains how Miaw Token authenticates OpenAI-compatible upstream requests with OpenAI bearer credentials while preserving `OPENAI_API_KEY` fallback.

OpenAI OAuth-aware credentials in Miaw Token are for local, single-user use or trusted workload identity setups. Hosted or multi-user deployments should prefer `OPENAI_API_KEY` or their own managed OpenAI service-account strategy.

## Credential Precedence

Miaw Token resolves OpenAI credentials in this order:

1. `OPENAI_ACCESS_TOKEN`
2. OpenAI Workload Identity Federation token exchange
3. `OPENAI_API_KEY`

The implementation lives in:

- [packages/core/src/credentials.ts](../packages/core/src/credentials.ts)
- [packages/core/src/providers.ts](../packages/core/src/providers.ts)
- [packages/core/src/types.ts](../packages/core/src/types.ts)

## Setup

The simplest production-compatible setup remains an OpenAI Platform API key:

```bash
OPENAI_API_KEY=sk-...
```

For a pre-minted OpenAI access token:

```bash
OPENAI_ACCESS_TOKEN=eyJ...
```

`OPENAI_ACCESS_TOKEN` is used as-is and is not refreshed. Replace it before it expires.

For OpenAI Workload Identity Federation, configure the provider and service account mapping in OpenAI, then provide the external subject token and mapping identifiers:

```bash
OPENAI_WORKLOAD_IDENTITY_SUBJECT_TOKEN=...
OPENAI_WORKLOAD_IDENTITY_PROVIDER_ID=...
OPENAI_WORKLOAD_IDENTITY_SERVICE_ACCOUNT_ID=...
```

`OPENAI_WORKLOAD_IDENTITY_SUBJECT_TOKEN_TYPE` is optional and defaults to:

```text
urn:ietf:params:oauth:token-type:jwt
```

Use this optional value for an ID token subject token:

```bash
OPENAI_WORKLOAD_IDENTITY_SUBJECT_TOKEN_TYPE=urn:ietf:params:oauth:token-type:id_token
```

Do not commit `.env`, OAuth tokens, API keys, OIDC subject tokens, or workload identity credentials.

## Important Boundary

Miaw Token does not read `~/.codex/auth.json`, OS keyring Codex credentials, `CODEX_ACCESS_TOKEN`, or ChatGPT session tokens for OpenAI provider calls.

OpenAI documents Codex access tokens for Codex local workflows. For general OpenAI API calls, use OpenAI Platform API keys or short-lived access tokens created with Workload Identity Federation.

## Token Exchange

When Workload Identity Federation variables are configured, Miaw Token exchanges the external subject token at:

```http
POST https://auth.openai.com/oauth/token
content-type: application/json
```

With JSON body:

```json
{
  "grant_type": "urn:ietf:params:oauth:grant-type:token-exchange",
  "subject_token_type": "urn:ietf:params:oauth:token-type:jwt",
  "subject_token": "<external-oidc-jwt>",
  "identity_provider_id": "<openai-workload-identity-provider-id>",
  "service_account_id": "<openai-service-account-id>"
}
```

Successful responses include a short-lived bearer token:

```json
{
  "access_token": "eyJ...",
  "issued_token_type": "urn:ietf:params:oauth:token-type:access_token",
  "token_type": "Bearer",
  "expires_in": 3600,
  "scope": "api.model.request"
}
```

Miaw Token caches the exchanged access token in memory and re-exchanges within 60 seconds of expiry. Workload Identity Federation does not return a refresh token; refresh means running token exchange again with the configured subject token.

If token exchange fails and `OPENAI_API_KEY` is configured, Miaw Token falls back to the API key.

## Required Request Shape

OpenAI API-key requests and access-token requests use the same OpenAI bearer header shape:

```http
Authorization: Bearer <openai-api-key-or-access-token>
content-type: application/json
```

Miaw Token sends those headers for both upstream OpenAI paths:

- `POST /v1/chat/completions`
- `POST /v1/responses`

No Claude-style beta headers, app headers, or system prompt prefixes are added for OpenAI.

## Local Integration Test

Start Miaw Token:

```bash
npm run dev
```

Then call the OpenAI-compatible endpoint through the local gateway:

```bash
curl http://127.0.0.1:3000/v1/chat/completions \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "coding-fast",
    "messages": [
      { "role": "user", "content": "Reply with exactly: miaw openai oauth ok" }
    ]
  }'
```

Expected result:

- HTTP 200
- `choices[0].message.content` is `miaw openai oauth ok`
- `model` is an OpenAI model ID

## Automated Coverage

OpenAI credential behavior is covered by unit tests:

- [packages/core/src/credentials.test.ts](../packages/core/src/credentials.test.ts)
- [packages/core/src/providers.test.ts](../packages/core/src/providers.test.ts)

Run:

```bash
npm test
npm run typecheck
npm run build
```

## Common Failures

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `401 authentication_error` | Access token expired, WIF exchange failed without API-key fallback, or API key invalid. | Replace `OPENAI_ACCESS_TOKEN`, fix WIF configuration, or set `OPENAI_API_KEY`. |
| `400 invalid_request` from token exchange | Missing or malformed WIF request field. | Check subject token, provider ID, service account ID, and subject token type. |
| Token exchange succeeds but model call fails | Minted token lacks endpoint or model permissions. | Check service account mapping permissions and project access. |
| Works with API key but not WIF | External subject token or mapping mismatch. | Decode the subject token claims locally and compare issuer, audience, subject, and mapping attributes. |
