# Z.AI Web Chat Guide (zai-web provider)

How to route miaw-token requests through **the Z.AI web chat
([chat.z.ai](https://chat.z.ai)) using your logged-in account** — no API key,
no Coding Plan key. The `zai-web` provider talks to a local
[GLM-Free-API](https://github.com/izaart95-jpg/GLM-Free-API) sidecar that
drives the web session, including the captcha handling the web protocol
requires.

For why a sidecar is needed at all (the protocol, the verified request
signature, and the mandatory single-use captcha), read
[ZAI-WEB-CHAT-RESEARCH.md](https://github.com/mdedirudianto/miaw-token/blob/main/docs/ZAI-WEB-CHAT-RESEARCH.md).

> **Scope & caveats**
>
> - This automates your browser session — a gray area under Z.AI's terms.
>   Intended for local, personal experimentation.
> - Web-chat usage counts against your **chat subscription** rate limits, not
>   API billing.
> - The session token is invalidated when you log out of chat.z.ai or change
>   your password; re-extract it if requests start returning 401.

## Architecture

```
client ──OpenAI protocol──> miaw-token (zai-web provider)
                                │  OpenAI protocol, Bearer ZAI_WEB_API_KEY
                                ▼
                     GLM-Free-API sidecar (localhost:3001)
                                │  chat.z.ai web protocol
                                │  (JWT + signature + captcha)
                                ▼
                            chat.z.ai
```

miaw-token only ever speaks plain OpenAI to the sidecar; all web-protocol
complexity (session handling, `X-Signature`, `X-FE-Version` scraping, the
Aliyun captcha pipeline, model mapping) lives in the sidecar.

## 1. Extract your chat.z.ai session token

**Quick path:** `npm run setup zai-web` probes the sidecar, runs the extractor
below, and writes `ZAI_WEB_API_KEY` / `ZAI_WEB_BASE_URL` / the enable flag for
you.

**Automatic (recommended):** scan your installed browsers for the session and
write a ready-to-use env file:

```bash
python3 scripts/extract-zai-web-token.py --check --write /tmp/zai-web-token.env
```

The script reads the Local Storage LevelDB of Chrome, Edge, Brave, Arc,
Chromium, and the ZCode in-app browser, decodes every chat.z.ai JWT it finds,
validates each against `/api/v1/auths/` (`--check`), and writes the best
non-guest token as `ZAI_TOKEN=...` (mode 0600). Values are never printed in
full — only masked ids/emails.

**Manual:** log in at [chat.z.ai](https://chat.z.ai), open DevTools (F12) →
**Application** → **Local Storage** → `https://chat.z.ai` → copy the value of
the **`token`** key (or run `localStorage.getItem('token')` in the console).

**Pure curl login is not possible:** `POST /api/v1/auths/signin` exists but is
itself captcha-gated (`{"detail":"The captcha verification failed."}` with
email/password credentials, verified 2026-09-08). Accounts that sign in with
Google/GitHub have no password form at all. For a fully automated login flow
you would need browser automation (Playwright) that completes the Aliyun
widget — the same technique GLM-Free-API's `token-collector` uses for device
tokens. Extracting from an existing logged-in browser (the script above) is
far simpler.

The JWT has no expiry claim — it stays valid until you log out or change your
password. Treat it like a password: it *is* your session.

## 2. The embedded sidecar

The sidecar is **vendored into this repository** (`sidecar/glm-free-api`,
upstream pinned in its `VENDOR.md`) and managed by the gateway itself: when
the `zai-web` provider is enabled and nothing is already serving its base
URL, the gateway spawns the sidecar as a child process — one `npm run dev`
brings up everything, and the sidecar dies with the gateway. Its log lines
flow into the gateway log with a `[zai-web]` prefix.

One-time setup (Go toolchain + Playwright chromium for the collector):

```bash
npm run sidecar:build    # builds zai-api + token-collector from the vendored source
npm run sidecar:collect  # seeds the captcha device-token pool (non-interactive)
```

If generations start failing with "captcha generation returned empty
payload", the pool ran dry — re-run `npm run sidecar:collect` and restart the
gateway. Running an **external** sidecar still works (point
`ZAI_WEB_BASE_URL` at it; the gateway detects it and defers).

The sidecar unlocks all models for a logged-in token (guests get only the
free tier). It deletes its throwaway chats after each response, so your web
chat history stays clean.

## 3. Enable the provider in miaw-token

`.env`:

```ini
ENABLE_ZAI_WEB_PROVIDER=true
ZAI_WEB_BASE_URL=http://127.0.0.1:3001/v1   # default; change if the sidecar runs elsewhere
ZAI_WEB_API_KEY=choose-a-sidecar-key         # the sidecar's AUTH_TOKEN — NOT a Z.AI key
```

`ZAI_WEB_API_KEY` can also be set at runtime via the credentials API:

```bash
curl -X PUT http://127.0.0.1:3000/v1/ai/credentials/zai-web \
  -H 'authorization: Bearer dev-local-key' \
  -H 'content-type: application/json' \
  -d '{"type":"api-key","value":"choose-a-sidecar-key"}'
```

## Models

miaw-token keeps three curated aliases — `zai-web/glm-5.3`, `zai-web/glm-5.2`,
and `zai-web/glm-5.3-flash` (mapped to the internal id `x-preview-l`; the
`glm-5.3-flash` name stopped working upstream) — and **auto-syncs the live
catalog** from the sidecar (`GET <sidecar>/v1/models`, 60-second TTL refreshed
lazily on read). Everything the sidecar reports appears as `zai-web/<id>` in
`/v1/models`, `/v1/ai/models`, `/v1/ai/providers`, and the schema document.
Any `zai-web/<id>` also resolves immediately — even before a sync completes —
so brand-new upstream models are callable without waiting or restarting.

Which models the sidecar reports depends on the session level: guest tokens
unlock only some models (Flash, glm-4.7); your logged-in token unlocks
glm-5.3/glm-5.2 and the rest.

Every zai-web model speaks **both client protocols**: OpenAI-compatible
`/v1/chat/completions`, Anthropic-compatible `/v1/messages` (served through
the gateway's cross-protocol emulation), and the unified `/v1/ai/generate`.

## 4. Verify

Through the gateway (OpenAI-compatible):

```bash
curl http://127.0.0.1:3000/v1/chat/completions \
  -H 'authorization: Bearer dev-local-key' \
  -H 'content-type: application/json' \
  -d '{"model":"zai-web/glm-5.2","messages":[{"role":"user","content":"Reply with the single word: pong"}]}'
```

Or the unified API:

```bash
curl http://127.0.0.1:3000/v1/ai/generate \
  -H 'authorization: Bearer dev-local-key' \
  -H 'content-type: application/json' \
  -d '{"model":"zai-web/glm-5.2","prompt":"Reply with the single word: pong"}'
```

Streaming (`"stream": true`) works through the gateway's buffered SSE
fallback, like the other subscription providers.

## Troubleshooting

| Symptom | Likely cause / fix |
| --- | --- |
| 401 from the sidecar | Sidecar `AUTH_TOKEN` ≠ `ZAI_WEB_API_KEY`. |
| 401/403 from Z.AI upstream | Your chat.z.ai token went stale (logout/password change) — re-extract it and restart the sidecar. |
| Captcha generation timeout / 500s | The sidecar's captcha device-token pool is empty — run its Playwright `token-collector` (see the GLM-Free-API README) to refill it. |
| "client version … outdated" (code 426) | Z.AI shipped a new frontend; update the sidecar (it scrapes `X-FE-Version` from the homepage). |
| "Model not available for current user level" (403) | Guest sessions only allow some models (e.g. Flash); set your logged-in token as the sidecar's `ZAI_TOKEN` to unlock `glm-5.3`/`glm-5.2`. |
| Upstream 500 on a model name | Z.AI renamed an internal model id (e.g. Flash is `x-preview-l` now); check the sidecar's `/v1/models` for live ids. |
| Dynamic models missing from `/v1/models` | The sidecar was down during the last sync; it retries on the next read (60s TTL). Check `curl http://127.0.0.1:3001/v1/models`. |
| `zai-web/glm-*` models missing from `/v1/models` | `ENABLE_ZAI_WEB_PROVIDER` is not `true` in the environment the server reads. |

## Trade-offs

- The first response after an idle period can be slow while the sidecar
  regenerates captcha parameters.
- Requests are serialized per web session by Z.AI's rate limits — this is a
  single-user path, not a pool.
- Tool calls are not supported — the provider forwards plain chat
  completions. Since the 2026-10-08 tools round, a request carrying
  `tools` is rejected up front with HTTP 400 `unsupported_operation`
  (capability gate) instead of silently dropped. Vision uploads remain
  sidecar-translated.
- If Z.AI rotates its signing salt or tightens the captcha, only the sidecar
  needs updating — miaw-token's provider is unaffected as long as the sidecar
  keeps an OpenAI-compatible surface.
