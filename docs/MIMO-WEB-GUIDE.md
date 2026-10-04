# MiMo Web Bridge Guide (`mimo-web` provider)

This guide explains how to route OpenAI-compatible requests through [MiMo AI Studio](https://aistudio.xiaomimimo.com) — Xiaomi's **free** consumer web chat — using a session captured from your own logged-in browser. No API key, no billing: the web chat is free and this connector speaks its native protocol.

The metered API is a separate connector — see the [MiMo API guide](MIMO-GUIDE.md) for that path.

This is a local, **single-user** path built on your own Xiaomi account. Keep it to one account you own — never expose it as a hosted or multi-user SaaS gateway.

## How It Works

```
client ──▶ miaw-token gateway
                │  resolve model mimo-web/<id>
                │  (on 401) walk the loginUrl the answer carries:
                │     account.xiaomi.com serviceLogin (Xiaomi passport
                │     cookies) → aistudio.xiaomimimo.com /sts mints a
                │     fresh xiaomichatbot_serviceToken (written back to
                │     the token file, rotating the passport's passToken)
                ▼
        POST aistudio.xiaomimimo.com/open-apis/chat/conversation/save
                │  registers a fresh conversation for this turn
                ▼
        POST aistudio.xiaomimimo.com/open-apis/bot/chat?xiaomichatbot_ph=…
                │  plain JSON body; cookie trio auth; ph repeated as a
                │  BARE query param (the stored cookie value is quoted)
                ▼
        named SSE events
                │  event:message  <think>\0…</think>\0 inline →
                │                  reasoning_content / content deltas
                │  event:usage    token counts → closing usage chunk
                │  event:finish   [DONE]
                ▼
        POST /open-apis/chat/conversation/delete  (best-effort cleanup)
```

MiMo AI Studio speaks **plain JSON + named SSE events** — no proof-of-work, no Connect framing, no WebSocket. Plain Node `fetch` passes the gateway (verified live — no TLS wall, no `sec-fetch` requirement), so no resident browser runs for this provider.

Auth is the Xiaomi SSO **cookie trio** (`xiaomichatbot_serviceToken`, `userId`, `xiaomichatbot_ph`), and every POST must repeat the `xiaomichatbot_ph` cookie's value — quote-stripped — as a query parameter. The serviceToken is short-lived; when it expires, the connector re-mints it from the **Xiaomi passport** cookies (the `passToken` jar captured alongside) via the serviceLogin → `/sts` exchange, and writes the minted session back to the token file. Every gateway turn is a fresh AI Studio conversation with the history flattened into one prompt, deleted best-effort afterwards.

## Setup

Quick path — the interactive helper walks you through it:

```bash
npm run setup mimo-web
```

Manual path — run the login capture and sign in by hand:

```bash
npm run auth:mimo-web
```

A Chrome window opens on a persistent profile (`.mimo-web-profile`). Sign in with your Xiaomi account (the same one works as on the API platform) and complete any verification step in the window. The script then sends a short capture message **automatically** — you do not type anything else — and writes:

- `.mimo-web-token.env` (mode 0600, gitignored) — `MIMO_WEB_TOKEN=<session blob>` with the app cookie trio, the Xiaomi passport jar (the mint source), and the captured user agent.
- `.mimo-web-capture-manifest.json` (mode 0600) — a redacted protocol record for the internal research doc.

Then enable the provider (the default is on, so usually nothing to do) and restart the gateway:

```bash
# .env
ENABLE_MIMO_WEB_PROVIDER=true
# MIMO_WEB_TOKEN is read from the environment if set; otherwise the token
# file above is used. MIMO_WEB_BASE_URL overrides the site URL (rarely needed).
```

A manual fallback exists: copy the `Cookie` request header from a signed-in `aistudio.xiaomimimo.com` DevTools request into `MIMO_WEB_SESSION`. A raw cookie paste has no passport, so the auto-mint is unavailable — expect to re-paste when the serviceToken expires.

## Models

Curated to what the **free tier actually completes** (live-verified 2026-10-04), pinned from the live `GET /open-apis/bot/config` catalog:

| Model id | Wire model | Notes |
| --- | --- | --- |
| `mimo-web/mimo-v2.6-flash` | `mimo-v2.6-flash` | daily multimodal, 300B params, 1M ctx |
| `mimo-web/mimo-v2.6-pro` | `mimo-v2.6-pro` | flagship, 1T params, 1M ctx |

Both models **think by default** — reasoning streams as `reasoning_content` deltas, split from the answer inline. There are no `:thinking` variants: the surface's `enableThinking` flag is advisory (verified live — identical traces with the flag either way).

Two catalog entries are deliberately **not** curated: `mimo-v2.6-pro-ultraspeed-studio` (listed by `bot/config` but rejected in-stream with 模型名称错误) and every old model version (`mimo-v2.5`, `v2.1`, `claw-*`, …) — requesting old versions risks **account bans**, so the connector refuses un-pinned ids instead of falling back.

## Token Refresh, Rate Limits & Anti-Abuse

- **Session lifetime**: the `xiaomichatbot_serviceToken` is short-lived (the public "~24h" claim is unverified; treat it as hours). While the Xiaomi passport (`passToken`) on file is valid, the connector **re-mints automatically on 401** and persists the minted session — this is transparent in normal use.
- **Honest re-login**: when the passport itself is rejected (Xiaomi invalidates it after enough unwritten rotations, or a password change), requests fail with `MimoWebSessionExpiredError` naming the fix: `npm run auth:mimo-web`. No silent fallbacks.
- **Rate limits**: the surface is reported to cap concurrency at ~1–2 requests per account; throttle answers arrive as HTTP 429 (surfaced with the named retry time when `Retry-After` is present) or as in-stream error events.
- **History cleanup**: every turn creates a conversation in your AI Studio history; the connector deletes it best-effort after the turn (a leftover "New conversation" is cosmetic and harmless).

## Tradeoffs

- **Flattened multi-turn**: each gateway turn is a fresh conversation with the whole history in one prompt — context is limited by the surface's prompt handling, not a real conversation state.
- **No parameter mapping**: the web surface takes no temperature/max-tokens; requests are mapped to `query` + model only (max_tokens is ignored, like the other web bridges).
- **Usage is real**: unlike some web bridges, AI Studio reports token usage (`event:usage`), which the connector maps to `prompt_tokens`/`completion_tokens` on the closing chunk.

## Common Failures

| Symptom | Cause | Fix |
| --- | --- | --- |
| `MimoWebSessionExpiredError: … no Xiaomi passport cookies are on file` | A raw `MIMO_WEB_SESSION` paste cannot auto-mint | Re-run `npm run auth:mimo-web` for a full capture |
| `MimoWebSessionExpiredError: the Xiaomi passport (passToken) was rejected` | The passport expired/rotated out | Re-run the login capture |
| `Unknown MiMo AI Studio web model "…"` | Un-curated or stale id (old versions risk bans) | Use `mimo-web/mimo-v2.6-flash` or `mimo-web/mimo-v2.6-pro` |
| `MiMo AI Studio rejected the model id (模型名称错误)` | The wire catalog rotated | The curated set needs a bump — see the internal research doc |
| `MimoWebRateLimitError` | Account throttled / concurrency cap | Wait for the named retry time; avoid parallel turns |

## Automated Coverage

- `packages/core/src/mimo-web-provider.test.ts` — credential parsing, the ph-quote trap, the think splitter, the SSE parser (live-fixture pinned), error classification, and the provider behaviors (turn lifecycle, mint-on-401 with write-back, honest re-login, rate limits).
- `packages/ai` completeness/catalog fixtures — the descriptor and enable plumbing light up `mimo-web/mimo-v2.6-flash`.
- `packages/server` — the token-file loader and a `MIAW_INTEGRATION=1` live case (generate + stream + flattened multi-turn + the honest re-login error on a bogus paste).
