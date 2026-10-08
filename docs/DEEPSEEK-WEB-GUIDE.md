# DeepSeek Web Bridge Guide (`deepseek-web` provider)

This guide explains how to route OpenAI-compatible requests through [chat.deepseek.com](https://chat.deepseek.com) — the **free** consumer web chat — using a session captured from your own logged-in browser. No API key, no billing: the web chat is officially free and this connector drives it natively.

The metered API is a separate connector — see the [DeepSeek API guide](DEEPSEEK-GUIDE.md) for that path.

This is a local, single-user path built on your own account. Do not expose it as a hosted or multi-user SaaS gateway.

## How It Works

```
client ──▶ miaw-token gateway
                │  resolve model deepseek-web/<id>
                │  Bearer <captured userToken>
                ▼
        POST chat.deepseek.com/api/v0/chat_session/create   (fresh chat per request)
        POST chat.deepseek.com/api/v0/chat/create_pow_challenge
                │  Baxia proof-of-work solved locally
                │  (~0.5s average; DeepSeekHashV1 = Keccak-256, SHA3 domain,
                │   23 rounds on RC[1..23])
                ▼
        POST chat.deepseek.com/api/v0/chat/completion       (SSE stream)
                │  X-Ds-Pow-Response: base64(JSON answer)
                ▼
        POST chat.deepseek.com/api/v0/chat_session/delete   (best-effort cleanup)
```

Plain Node `fetch` passes the site's AWS WAF (verified live), so no resident browser runs for this provider. Each request solves the site's short proof-of-work locally — a pure-TypeScript port of the site's own `DeepSeekHashV1` (the algorithm was verified against the browser's own solver before shipping) — and streams the JSON-patch SSE back as OpenAI-style chunks with a thinking/content split.

## Setup

Quick path — the interactive helper walks you through it:

```bash
npm run setup deepseek-web
```

Manual path — run the login capture and sign in by hand:

```bash
npm run auth:deepseek-web
```

A Chrome window opens on a persistent profile (`.deepseek-web-profile`). Sign in to chat.deepseek.com (email or Google), then send one or two short messages when the script asks — those messages are only recorded to pin the protocol shapes, with secrets redacted. The script writes the captured `userToken` to `.deepseek-web-token.env` (mode 0600, gitignored) and the gateway picks it up on start.

The environment variable wins over the token file:

```bash
DEEPSEEK_WEB_TOKEN=your-captured-userToken
ENABLE_DEEPSEEK_WEB_PROVIDER=true   # opt-out flag; enabled unless "false"
```

Optional overrides:

```bash
# Point the bridge at a different base URL
DEEPSEEK_WEB_BASE_URL=https://chat.deepseek.com
# Ask for the (not-yet-needed) browser transport; warns and stays on node
# fetch, which passed the live WAF on 2026-10-04
DEEPSEEK_WEB_TRANSPORT=browser
```

Start Miaw Token:

```bash
npm run dev
```

To connect third-party clients to this provider through Miaw Token, see [THIRD-PARTY-CLIENTS.md](THIRD-PARTY-CLIENTS.md).

## Models

When `ENABLE_DEEPSEEK_WEB_PROVIDER=true`, Miaw Token adds these model IDs. The web surface serves a single upstream model (`model_type: "default"`); thinking is a request toggle, so the two entries differ only in whether reasoning streams first:

| Model | Provider | Notes |
| --- | --- | --- |
| `deepseek-web/deepseek-chat` | `deepseek-web` | Plain chat, thinking off. |
| `deepseek-web/deepseek-reasoner` | `deepseek-web` | Thinking on — reasoning streams as `reasoning_content` before the answer. |

Both `/v1/chat/completions` (OpenAI clients) and `/v1/messages` (Anthropic clients, translated through the chat endpoint) work:

```bash
curl http://127.0.0.1:3000/v1/chat/completions \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "deepseek-web/deepseek-reasoner",
    "messages": [{ "role": "user", "content": "Reply with exactly: miaw deepseek web ok" }]
  }'
```

The whole conversation is flattened into one prompt (the web endpoint takes a single `prompt` string, not a messages array), so multi-turn context is preserved but per-turn token accounting is approximate: the surface reports one accumulated total per turn, which surfaces as `completion_tokens` with a zero prompt side.

## Token Expiry & Anti-Bot Behavior

- **Honest re-login errors.** When the captured token is rejected (envelope code `40003`) or a slider captcha appears, the gateway answers with an error telling you to re-run `npm run auth:deepseek-web` — it never silently falls back to another provider.
- **Proof-of-work retry.** A rejected PoW answer is retried once with a fresh challenge before failing.
- **Re-capture is cheap.** The login profile persists, so a later `npm run auth:deepseek-web` usually validates the still-signed-in session without any manual sign-in.
- **The PoW scheme may rotate.** The solver lives behind a swappable interface (`DeepseekPowSolver` in `packages/core/src/deepseek-web-pow.ts`); if the scheme changes, an honest `DeepseekWebPowUnsolvedError` names the module to swap.

## Tradeoffs

- The web chat is free but rate-limited and unsuitable for heavy or concurrent use; bursts of back-to-back requests can trip the Baxia gate.
- No tool calls, vision, or search — the bridge sends plain text with `search_enabled: false`. Since the 2026-10-08 tools round, a request carrying `tools` is rejected up front with HTTP 400 `unsupported_operation` (capability gate) instead of silently dropped.
- Web-only latency: each request creates a chat session and solves a proof-of-work (~0.3–0.7s) before the first token.
- Session tokens are living credentials: keep `.deepseek-web-token.env` private (it is gitignored and written mode 0600).

## Common Failures

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `DeepSeek web credentials are missing` | No `DEEPSEEK_WEB_TOKEN` and no token file. | Run `npm run auth:deepseek-web`. |
| `The chat.deepseek.com web session has expired` | Token revoked, expired, or signed out. | Re-run `npm run auth:deepseek-web` (the profile usually still signs in). |
| `risk control blocked the request` | Baxia slider/captcha or rate limit. | Wait a few minutes; re-capture if it persists. |
| `DeepSeek PoW not solved within the difficulty limit` | The hash scheme rotated. | Swap the solver module (see the research notes in `docs/DEEPSEEK-WEB-RESEARCH.md`). |
| Model not found | `ENABLE_DEEPSEEK_WEB_PROVIDER=false`. | Remove the opt-out and restart. |

## Automated Coverage

deepseek-web behavior is covered by unit tests and a live integration case:

- [packages/core/src/deepseek-web-provider.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/deepseek-web-provider.test.ts)
- [packages/core/src/deepseek-web-pow.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/deepseek-web-pow.test.ts)
- [packages/server/src/library-integration.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/server/src/library-integration.test.ts) (`MIAW_INTEGRATION=1`)

Run:

```bash
npm test
npm run typecheck
```
