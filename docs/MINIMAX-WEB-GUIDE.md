# MiniMax Agent Web Bridge Guide (`minimax-web` provider)

This guide explains how to route OpenAI-compatible requests through [MiniMax Agent](https://agent.minimax.io) — MiniMax's **free** consumer chat — using a session captured from your own logged-in browser. No API key, no billing: the web chat is free and this connector speaks its native protocol.

The pay-as-you-go API is a separate connector — see the [MiniMax API guide](MINIMAX-GUIDE.md) for that path. The Agent login is **separate** from your platform.minimax.io account.

This is a local, **single-user** path built on your own MiniMax account. Keep it to one account you own — never expose it as a hosted or multi-user SaaS gateway.

## How It Works

```
client ──▶ miaw-token gateway
                │  resolve model minimax-web/<id>
                │  every request carries TWO rotating JWTs
                │  (header token = localStorage._token; query token =
                │   user_detail_agent.token) + an MD5 signature pair:
                │     x-signature = md5(unixSeconds + salt + body)
                │     yy = md5(encodeURIComponent(url) + "_" + body' +
                │              md5(unixMs) + "ooui")
                │  over a fixed-order fingerprint query (user_id is the
                │  18-digit realUserID, uuid, device_id, screen, …)
                ▼
        GET  agent.minimax.io/minimax-cloud/api/v1/agent        (agent id)
        POST agent.minimax.io/minimax-cloud/api/v1/agent/{id}/session
                │  creates a fresh throwaway chat for this turn
                ▼
        POST agent-stream.minimax.io/minimax-cloud/api/v1/session/{id}/message
                │  SSE data:{…} frames — thinking_content /
                │  msg_content deltas; the role:user echo frame is
                │  dropped; usage rides the final assistant frame
                ▼
        DELETE agent.minimax.io/minimax-cloud/api/v1/session/{id}
                │  best-effort cleanup after every turn (covers
                │  failed turns too)
                ▼
        (on 401) POST /v1/api/user/renewal mints a fresh JWT pair,
        written back to the token file — transparent in normal use
```

Plain Node `fetch` passes the API (verified live — no TLS wall, no `sec-fetch` requirement once the signature pair is correct), so no resident browser runs for this provider. The signature recipe is clean-room derived from the site's own JS bundle and pinned by golden-vector tests; if MiniMax ever rotates it, failures surface as a dedicated `MinimaxWebSignatureRejectedError` pointing at the swap surface (`packages/core/src/minimax-web-signature.ts`), not as mystery 400s.

## Setup

Quick path — the interactive helper walks you through it:

```bash
npm run setup minimax-web
```

Manual path — run the login capture and sign in by hand:

```bash
npm run auth:minimax-web
```

A Chrome window opens on a persistent profile (`.minimax-web-profile`). Sign in with your MiniMax Agent account and complete any verification step in the window. The script then reloads once to record the app's init traffic, sends a short capture message **automatically**, scans the site's own JS bundles for the signing code (the clean-room source), and writes:

- `.minimax-web-token.env` (mode 0600, gitignored) — `MINIMAX_WEB_TOKEN=<session blob>` with the JWT pair, the fingerprint params lifted from live traffic, and the captured user agent.
- `.minimax-web-capture-manifest.json` (mode 0600) — a redacted protocol record for the internal research doc.

Then enable the provider (the default is on, so usually nothing to do) and restart the gateway:

```bash
# .env
ENABLE_MINIMAX_WEB_PROVIDER=true
# MINIMAX_WEB_TOKEN is read from the environment if set; otherwise the token
# file above is used. MINIMAX_WEB_BASE_URL overrides the site URL and moves
# BOTH hosts (the SSE host derives via the agent.→agent-stream. swap; the CN
# endpoint agent.minimaxi.com can be switched here; untested from this repo).
```

A manual fallback exists: paste the JWT from a signed-in tab's `localStorage._token` into `MINIMAX_WEB_TOKEN`. The connector then bootstraps your identity live (realUserID via the user-info endpoint) and synthesizes the remaining fingerprint — but a full capture is preferred because it replays the exact identity the site itself used.

## Models

Curated to what the **free (Go) tier actually completes** (live-verified 2026-10-05), pinned from the live `GET /minimax-cloud/api/v1/config` catalog:

| Model id | Wire model | Thinking | Notes |
| --- | --- | --- | --- |
| `minimax-web/minimax-m3.1-flash-preview` | `MiniMax-M3.1-Flash-Preview` | forced on (invisible) | 512K ctx (1M option), effort ladder up to `max` |
| `minimax-web/minimax-m3` | `MiniMax-M3` | off | 450K ctx — the plain variant |
| `minimax-web/minimax-m3-thinking` | `MiniMax-M3` + `reasoning: true` | on, streams `thinking_content` | the `:thinking` suffix (kimi-web convention) |
| `minimax-web/minimax-m2.7` | `MiniMax-M2.7` | forced on, visible | 200K ctx |
| `minimax-web/minimax-m2.7-highspeed` | `MiniMax-M2.7-highspeed` | forced on, visible | 200K ctx |

Thinking models stream their reasoning as `reasoning_content` deltas, split from the answer. The connector refuses un-curated ids instead of falling back to stale ones.

## Token Refresh, Rate Limits & Anti-Abuse

- **Session lifetime**: the JWT pair lives ~40 days. On 401 the connector renews once via `POST /v1/api/user/renewal` and persists the fresh pair — transparent in normal use.
- **Honest re-login**: when renewal cannot restore access (or the egress IP trips the region gate — an empty-body 401), requests fail with `MinimaxWebSessionExpiredError` naming the fix: `npm run auth:minimax-web`. No silent fallbacks.
- **Signature churn**: a `MinimaxWebSignatureRejectedError` means the web bundle rotated its signing recipe — re-derive per the internal research doc; only the isolated signature module changes.
- **Rate limits**: the free tier throttles; 429s surface with the named retry time when `Retry-After` is present, and in-stream errors (rate limits, credit exhaustion) are classified honestly (`MinimaxWebRateLimitError` / `MinimaxWebTierError`).
- **History cleanup**: every turn creates a chat in your Agent history; the connector deletes it best-effort after the turn, including failed turns.

## Tradeoffs

- **Flattened multi-turn**: each gateway turn is a fresh chat with the whole history in one prompt — context is limited by the surface's prompt handling, not a real conversation state.
- **No parameter mapping**: the web surface takes no temperature/max-tokens (max_tokens is ignored, like the other web bridges); model selection is the catalog id, thinking is the `:thinking` suffix.
- **Usage is real**: the final assistant frame carries token usage; the connector maps it to `prompt_tokens = input + cache_read + cache_write` and `completion_tokens = output`.

## Common Failures

| Symptom | Cause | Fix |
| --- | --- | --- |
| `MinimaxWebSessionExpiredError: … empty 401` | Token spent (or egress-IP region gate) | Re-run `npm run auth:minimax-web`; check your exit IP is overseas for the intl endpoint |
| `MinimaxWebSignatureRejectedError` | The site rotated its signing recipe | Re-derive the signature module (see the internal research doc) |
| `Unknown MiniMax Agent web model "…"` | Un-curated or stale id | Use one of the five curated ids above |
| `MiniMax Agent rejected the model selection (invalid reasoning_effort …)` | The per-model object shape changed upstream | The curated set needs a bump — see the internal research doc |
| `MinimaxWebRateLimitError` | Account throttled / concurrency cap | Wait for the named retry time; avoid parallel turns |

## Automated Coverage

- `packages/core/src/minimax-web-signature.test.ts` — golden vectors pinning the signature recipe (query order, the op_ticket signed-but-not-sent asymmetry, per-family URL scopes, the second-floored clock).
- `packages/core/src/minimax-web-provider.test.ts` — credential parsing, model objects, the SSE parser (live-fixture pinned: echo drop, thinking split, usage math), error classification, and the provider behaviors (turn lifecycle, renewal-on-401 with write-back, delete-after-turn, honest errors).
- `packages/ai` completeness/catalog fixtures — the descriptor and enable plumbing light up `minimax-web/minimax-m3`.
- `packages/server` — the token-file loader and a `MIAW_INTEGRATION=1` live case (generate + stream + flattened multi-turn + the honest re-login error on a bogus JWT).
