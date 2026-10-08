# Kimi Web Bridge Guide (`kimi-web` provider)

This guide explains how to route OpenAI-compatible requests through [kimi.com](https://www.kimi.com) — Moonshot AI's **free** consumer web chat — using a session captured from your own logged-in browser. No API key, no billing: the web chat is free and this connector speaks its native protocol.

The metered API is a separate connector — see the [Kimi API guide](KIMI-GUIDE.md) for that path.

This is a local, **single-user** path built on your own account. Moonshot has run account-sharing crackdowns around K3, so keep it to one account you own — never expose it as a hosted or multi-user SaaS gateway.

## How It Works

```
client ──▶ miaw-token gateway
                │  resolve model kimi-web/<id>
                │  GET www.kimi.ai/api/auth/token/refresh
                │     Bearer <captured refresh JWT> → access JWT (~30 days,
                │     written back to the token file)
                ▼
        POST www.kimi.ai/apiv2/kimi.gateway.chat.v1.ChatService/Chat
                │  Content-Type: application/connect+json
                │  Connect frame: 0x00 + big-endian length + JSON
                │  (minimal header set — no cookies, no shield data)
                ▼
        framed Connect event stream
                │  block.think.content  → reasoning_content deltas
                │  block.text.content   → content deltas
                │  message.status COMPLETED → finish
```

kimi.com's chat surface is the **Connect protocol** (gRPC-JSON over HTTP), not SSE: the request body is one binary-framed JSON message and the response is a sequence of framed events. Plain Node `fetch` passes the gateway (verified live — Cloudflare fronts the host but does not challenge these calls), so no resident browser runs for this provider. The connector sends a generated browser-shaped device id (`X-Msh-Device-Id`; the captured blob's deviceId is parsed but not replayed) and refreshes the access token automatically; every gateway turn is a fresh kimi.com conversation with the history flattened into one prompt.

## Setup

Quick path — the interactive helper walks you through it:

```bash
npm run setup kimi-web
```

Manual path — run the login capture and sign in by hand:

```bash
npm run auth:kimi-web
```

A Chrome window opens on a persistent profile (`.kimi-web-profile`). Sign in to kimi.com (phone or email; the app routes international accounts to `www.kimi.ai` — the capture targets that origin), then send one or two short messages when the script asks — those messages are only recorded to pin the protocol shapes, with secrets redacted. The script writes the captured session blob (refresh token + access token + device id) to `.kimi-web-token.env` (mode 0600, gitignored) and the gateway picks it up on start.

The environment variable wins over the token file:

```bash
KIMI_WEB_TOKEN=<session blob or a bare refresh-token string>
ENABLE_KIMI_WEB_PROVIDER=true   # opt-out flag; enabled unless "false"
```

Optional overrides:

```bash
# Point the bridge at a different base URL
KIMI_WEB_BASE_URL=https://www.kimi.ai
# Ask for the (not-yet-needed) browser transport; warns and stays on node
# fetch, which passed the live gateway on 2026-10-04
KIMI_WEB_TRANSPORT=browser
```

Start Miaw Token:

```bash
npm run dev
```

To connect third-party clients to this provider through Miaw Token, see [THIRD-PARTY-CLIENTS.md](THIRD-PARTY-CLIENTS.md).

## Models

When `ENABLE_KIMI_WEB_PROVIDER=true`, Miaw Token adds these model IDs. The wire ids are pinned from the live `GetAvailableModels` catalog on the signed-in account — a **free (Adagio)** tier, live-verified 2026-10-04:

| Model | Provider | Notes |
| --- | --- | --- |
| `kimi-web/kimi-chat` | `kimi-web` | The "Instant" chat model (`k2d6-chat`), thinking off. |
| `kimi-web/kimi-chat-thinking` | `kimi-web` | Same wire model with thinking on — reasoning streams as `reasoning_content` before the answer. |
| `kimi-web/kimi-k3` | `kimi-web` | The K3 flagship (`k3-agent`) — thinking-only, verified completing on the free tier. |

The web catalog also lists a K2.8 Preview model, but it answers `resource_exhausted` ("Too many people are chatting with Kimi; a subscription will grant you priority…") on free accounts, so it stays un-curated — the gateway surfaces that error verbatim rather than pretending the model works.

Both `/v1/chat/completions` (OpenAI clients) and `/v1/messages` (Anthropic clients, translated through the chat endpoint) work:

```bash
curl http://127.0.0.1:3000/v1/chat/completions \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "kimi-web/kimi-chat-thinking",
    "messages": [{ "role": "user", "content": "Reply with exactly: miaw kimi web ok" }]
  }'
```

The whole conversation is flattened into one prompt with `ROLE: content` blocks (the Connect call takes a single user message, not a history array), so multi-turn context is preserved across turns. The surface reports **no token usage** — the gateway returns no usage block for kimi-web turns.

## Token Refresh, Rate Limits & Anti-Abuse

- **Automatic refresh.** The captured refresh JWT (valid ~90 days) is exchanged for an access JWT whenever one is needed; minted access tokens live ~30 days and are written back to the token file so restarts skip the exchange. A 401 mid-call triggers exactly one forced refresh-and-retry.
- **Honest re-login errors.** When the refresh exchange itself is rejected, the gateway answers with `KimiWebSessionExpiredError` telling you to re-run `npm run auth:kimi-web` — it never silently falls back to another provider.
- **Rate limits.** kimi.com throttles with `429` + `Retry-After` cooldowns plus per-account device-id/concurrency checks. The connector honors the header: `KimiWebRateLimitError` names the exact retry time. Keep request volume single-user-shaped.
- **Tier gating.** Free-tier refusals (like the K2.8 capacity gate) surface as `KimiWebTierError` with the upstream message decoded and quoted.
- **Re-capture is cheap.** The login profile persists, so a later `npm run auth:kimi-web` usually validates the still-signed-in session without any manual sign-in.

## Tradeoffs

- The web chat is free but rate-limited; it is meant for one user's interactive volume, not agent hammering.
- No tool calls, vision, or web search — the bridge sends plain text with an empty tools list. Since the 2026-10-08 tools round, a request carrying `tools` is rejected up front with HTTP 400 `unsupported_operation` (capability gate) instead of silently dropped.
- No usage counts: the surface never reports token usage, so cost/telemetry views show blanks for kimi-web.
- Gateway turns each create a conversation server-side; the bridge deletes it best-effort right after the turn (`ChatService/DeleteChat`), so your kimi.ai history stays clean — a failed delete only leaves one extra "Untitled Chat".
- Session tokens are living credentials: keep `.kimi-web-token.env` private (it is gitignored and written mode 0600).

## Common Failures

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `Kimi web credentials are missing` | No `KIMI_WEB_TOKEN` and no token file. | Run `npm run auth:kimi-web`. |
| `The kimi.com web session is no longer valid` | Refresh token expired or the sign-in was revoked. | Re-run `npm run auth:kimi-web` (the profile usually still signs in). |
| `kimi.com rate-limited this account; retry at …` | 429 with a Retry-After cooldown. | Wait for the named time; keep usage single-user-shaped. |
| `kimi.com refused this model for the current account tier` | Free-tier capacity gate (e.g. K2.8 Preview). | Use the curated ids; a membership unlocks the gated models. |
| `Unknown kimi.com web model` | The web catalog rotated its ids. | Re-pin `KIMI_WEB_MODEL_SPECS` from the live catalog (research notes in `docs/KIMI-WEB-RESEARCH.md`, internal). |
| Model not found | `ENABLE_KIMI_WEB_PROVIDER=false`. | Remove the opt-out and restart. |

## Automated Coverage

kimi-web behavior is covered by unit tests and a live integration case:

- [packages/core/src/kimi-web-provider.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/kimi-web-provider.test.ts)
- [packages/server/src/kimi-web-token-file.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/server/src/kimi-web-token-file.test.ts)
- [packages/server/src/library-integration.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/server/src/library-integration.test.ts) (`MIAW_INTEGRATION=1`)

Run:

```bash
npm test
npm run typecheck
```
