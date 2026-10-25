# Claude Credentials Guide (OAuth + Console API Key)

This guide explains both ways Miaw Token authenticates Anthropic requests: Claude OAuth tokens from Claude Code (subscription quota) **and** pay-as-you-go console API keys — plus how the two interact when both are present.

Claude OAuth is for local, single-user use. Hosted or multi-user deployments should use `ANTHROPIC_API_KEY`.

## Credential Precedence

The full chain, highest first:

1. A key pasted into the playground Connect screen (runtime store, persisted encrypted with `MIAW_CREDENTIALS_DB_PASSPHRASE`) — **wins over everything until removed**
2. `ANTHROPIC_AUTH_TOKEN`
3. Claude Code credentials from macOS Keychain service `Claude Code-credentials`
4. Claude Code credentials from `~/.claude/.credentials.json` on non-macOS platforms
5. Miaw Token's own Claude OAuth session from `~/.miaw-token/claude-oauth.json`
6. `ANTHROPIC_API_KEY`

Within the env/OS layer (2–6) OAuth sources always outrank the API key, so a
signed-in developer never spends console credits by accident. The runtime
layer (1) is the deliberate override: saving a console key in the Connect
screen says "bill this key until I remove it" (live-verified through the
gateway 2026-10-25: save → key tier, remove → OAuth tier again).

The implementation lives in:

- [packages/core/src/credentials.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/credentials.ts)
- [packages/ai/src/credentials.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/credentials.ts) (the lib → runtime → env chain)
- [packages/core/src/claude-oauth.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/claude-oauth.ts)
- [packages/core/src/providers.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/providers.ts)
- [packages/core/src/types.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/types.ts)

## Console API Key (pay-as-you-go tier)

The same connector also speaks the direct console API
(`x-api-key` + `anthropic-version: 2023-06-01` on `api.anthropic.com/v1`).
Two ways to enable it:

- **Playground:** Connectors → Claude — paste the key into the key form
  (writes the runtime store; wins over OAuth until removed). The **Get key ↗**
  link opens [console.anthropic.com/settings/keys](https://console.anthropic.com/settings/keys).
- **.env:** set `ANTHROPIC_API_KEY` — the fallback tier, used only when no
  OAuth credential resolves.

Live-pinned direct-tier facts (2026-10-25):

- Bad key: 401 `{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"},"request_id":…}`.
- Rate-limit headers on every response: `anthropic-ratelimit-requests`,
  `anthropic-ratelimit-input-tokens`, `anthropic-ratelimit-output-tokens`,
  `anthropic-ratelimit-tokens`, each with `-limit`/`-remaining`/`-reset`.
- Prompt caching bills through the flat `cache_creation_input_tokens` /
  `cache_read_input_tokens` usage counters (the nested `cache_creation`
  object is only the ephemeral 5m/1h TTL breakdown); a 19K-token cached
  system block writes 19203 then reads 19203 for ~$0.002.
- **Thinking dialect (fleet-wide):** `thinking: {"type":"enabled","budget_tokens":…}`
  is retired — every current model answers 400 *"Use thinking.type.adaptive
  and output_config.effort"*. The gateway maps `reasoning_effort`
  medium/high/max onto `thinking: {"type":"adaptive"}` +
  `output_config.effort` (accepted enum `low|medium|high|max`). On the 5.5
  family the thinking **text is server-redacted**: the block exists and
  tokens bill in `usage.output_tokens_details.thinking_tokens`, but the
  deltas carry empty strings — so `/v1/chat/completions` reasoning stays
  empty and the native `/v1/messages` stream shows the thinking block with
  no visible content. `/v1/messages` also accepts `thinking` +
  `output_config` directly (passed through verbatim).
- `/v1/models` lists 14 ids (haiku-5-5 joined Oct 7 2026; the rolling
  `claude-haiku-4-5` id is gone, only its dated `-20251001` snapshot
  remains). No mythos ids as of 2026-10-25.

## Setup

The quickest setup is the interactive helper, which offers a browser OAuth sign-in and stores the session in Miaw Token's own credential file (Claude Code's keychain entry is never touched):

```bash
npm run setup claude
```

Alternatively, let Miaw Token read Claude Code credentials directly:

```bash
claude auth login
```

After either login, start Miaw Token normally. No OAuth token needs to be copied into `.env`.

To connect third-party clients to Claude models through Miaw Token, see [THIRD-PARTY-CLIENTS.md](THIRD-PARTY-CLIENTS.md).

The quickest manual setup is an env var:

```bash
ANTHROPIC_AUTH_TOKEN=sk-ant-oat01-...
```

Manual env setup is useful for temporary testing, but it is easier to leak because the token is copied into shell history, process environments, or local notes.

Do not commit `.env`, OAuth tokens, API keys, or Claude Code credential files.

## Getting A Claude OAuth Token

Prefer the browser sign-in (`npm run setup claude`) or `claude auth login` with automatic credential reuse. Use the commands below only when you intentionally want to extract the current access token and set `ANTHROPIC_AUTH_TOKEN` yourself.

1. Install Claude Code.
2. Log in:

```bash
claude auth login
```

3. Extract the access token from the Claude Code credential store.

On macOS:

```bash
security find-generic-password -s "Claude Code-credentials" -w \
  | jq -r '.claudeAiOauth.accessToken'
```

On Linux or Windows:

```bash
jq -r '.claudeAiOauth.accessToken' ~/.claude/.credentials.json
```

4. Put the token in `.env`:

```bash
ANTHROPIC_AUTH_TOKEN=sk-ant-oat01-...
```

The access token can expire. If you use `ANTHROPIC_AUTH_TOKEN`, replace it when it expires. If you let Miaw Token read Claude Code credentials directly, Miaw Token can refresh expired credentials when a `refreshToken` is present.

The code that reads and refreshes Claude Code credentials is in [packages/core/src/credentials.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/credentials.ts):

- `EnvCredentialStore` applies the Anthropic credential precedence.
- `readClaudeCodeOAuthCredential` validates and refreshes Claude Code OAuth credentials.
- `MacOsKeychainClaudeCodeCredentialSource` reads/writes macOS Keychain credentials.
- `FileClaudeCodeCredentialSource` reads/writes `~/.claude/.credentials.json`.

The code that turns OAuth credentials into Anthropic request headers and system prompt shape is in [packages/core/src/providers.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/providers.ts):

- `createAnthropicHeaders` sends bearer auth and the required OAuth beta/app headers.
- `wrapOAuthSystemPrompt` prepends the required Claude Code system prompt block.

## Token Shapes

Miaw Token recognizes these Anthropic credential types:

| Credential | Env/config source | Miaw Token type | Notes |
| --- | --- | --- | --- |
| `sk-ant-oat01-...` | `ANTHROPIC_AUTH_TOKEN` | `oauth` | OAuth bearer token, preferred when present. |
| Claude Code `claudeAiOauth.accessToken` | Keychain or `~/.claude/.credentials.json` | `oauth` | Refreshed when expired and `refreshToken` exists. |
| Miaw Token Claude OAuth `claudeAiOauth.accessToken` | `~/.miaw-token/claude-oauth.json` | `oauth` | From the browser sign-in; refreshed the same way. |
| `sk-ant-api03-...` | `ANTHROPIC_API_KEY` | `api-key` | Fallback pay-per-token API key. |

## Required OAuth Request Shape

OAuth requests must use bearer auth and the Claude Code beta/app headers:

```http
Authorization: Bearer <oauth-token>
anthropic-version: 2023-06-01
anthropic-beta: claude-code-20250219,oauth-2025-04-20
user-agent: claude-cli/2.1.75
x-app: cli
content-type: application/json
accept: application/json
```

OAuth requests must not send `x-api-key`.

API-key requests keep the normal Anthropic headers:

```http
x-api-key: <api-key>
anthropic-version: 2023-06-01
content-type: application/json
```

## Required OAuth System Prompt Prefix

For OAuth requests, Miaw Token prepends this text as the first system block:

```text
You are Claude Code, Anthropic's official CLI for Claude.
```

If a caller passes a string system prompt:

```json
"system": "Reply briefly."
```

Miaw Token sends:

```json
"system": [
  {
    "type": "text",
    "text": "You are Claude Code, Anthropic's official CLI for Claude."
  },
  {
    "type": "text",
    "text": "Reply briefly."
  }
]
```

Empty system blocks are omitted. If the prefix is already first, Miaw Token does not duplicate it.

## Refresh Behavior

Claude Code credential payloads look like this:

```json
{
  "claudeAiOauth": {
    "accessToken": "sk-ant-oat01-...",
    "refreshToken": "sk-ant-ort01-...",
    "expiresAt": 1735000000000,
    "scopes": [],
    "subscriptionType": "max",
    "rateLimitTier": "..."
  }
}
```

`expiresAt` is milliseconds since epoch. When the access token is expired and a refresh token is available, Miaw Token calls:

```http
POST https://console.anthropic.com/v1/oauth/token
content-type: application/x-www-form-urlencoded
```

With form body:

```text
grant_type=refresh_token&client_id=9d1c250a-<claude-code-public-client-id>&refresh_token=<refresh-token>
```

The response uses seconds:

```json
{
  "access_token": "sk-ant-oat01-...",
  "refresh_token": "sk-ant-ort01-...",
  "expires_in": 28800
}
```

Miaw Token computes the new `expiresAt`, updates `accessToken`, persists the rotated `refreshToken`, and writes the payload back to the same source.

## Local Integration Test

Start Miaw Token:

```bash
npm run dev
```

Then call the Anthropic-compatible endpoint for each current Anthropic model alias:

```bash
for model in \
  anthropic/claude-fable-5-1 \
  anthropic/claude-opus-5-5 \
  anthropic/claude-sonnet-5-5 \
  anthropic/claude-haiku-4-5; do
  curl http://127.0.0.1:3000/v1/messages \
    -H "Authorization: Bearer dev-local-key" \
    -H "Content-Type: application/json" \
    -d "{
      \"model\": \"$model\",
      \"max_tokens\": 32,
      \"system\": \"Reply with exactly: miaw oauth ok\",
      \"messages\": [
        { \"role\": \"user\", \"content\": \"Integration test.\" }
      ]
    }"
done
```

Expected result:

- HTTP 200
- `content[0].text` is `miaw oauth ok`
- `model` is an Anthropic Claude model ID

The same Claude models and the same OAuth credential also serve the OpenAI-compatible endpoint:

```bash
curl http://127.0.0.1:3000/v1/chat/completions \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{"model": "anthropic/claude-sonnet-5-5", "messages": [{ "role": "user", "content": "Integration test." }]}'
```

Expected: HTTP 200 with a `chat.completion` object.

Note: on this OAuth (Claude Code subscription) surface Anthropic ignores the
`thinking` field — `reasoning_effort` requests still succeed, but no thinking
blocks are produced (verified 2026-10-08: the same request shape returns a
`thinking` block on the `ANTHROPIC_API_KEY` tier). Streaming, translation, and
everything else behave identically on both tiers — `/v1/messages` streams
natively on either credential (`stream: true` passes the real Anthropic SSE
lifecycle through, including `ping` frames and per-delta text blocks). One
upstream quirk to know when sending `thinking` yourself (verified 2026-10-08):
newer Claude models such as `claude-sonnet-5-5` reject `thinking.type.enabled`
with 400 `invalid_request_error` — upstream wants `thinking.type.adaptive`
(plus `output_config.effort`); `{"type":"adaptive"}` streams fine, and the
model may still spend 0 thinking tokens on easy prompts. Miaw Token forwards
`thinking` verbatim.

## Automated Coverage

OAuth behavior is covered by unit tests:

- [packages/core/src/credentials.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/credentials.test.ts)
- [packages/core/src/providers.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/providers.test.ts)
- [packages/core/src/aggregator.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/aggregator.test.ts)

Run:

```bash
npm test
npm run typecheck
npm run build
```

## Common Failures

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `401 OAuth authentication is currently not supported` | Missing one of the two `anthropic-beta` flags. | Use the OAuth header set from this guide. |
| Generic `400 Error` | OAuth system prompt prefix missing or not first. | Let `AnthropicProvider` wrap the system prompt. |
| `401 authentication_error` | Token expired, revoked, or refresh failed. | Run `claude auth login` again or replace `ANTHROPIC_AUTH_TOKEN`. |
| `403 permission_denied` | Account lacks subscription or model access. | Check Claude account and model availability. |
| `429` with subscription or daily/monthly limit language | Claude Pro/Max quota exhausted. | Wait for quota reset or use `ANTHROPIC_API_KEY`. |
