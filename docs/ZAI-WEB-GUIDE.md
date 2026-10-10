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

Image generation rides the same provider as a curated static —
`zai-web/z-image` (alias `image-fast-free`) serves
`POST /v1/images/generations` via the image.z.ai bridge (see
[Image generation](#image-generation)); it takes no upstream model id.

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

## Image generation

Free **"Z-Image"** generation on [image.z.ai](https://image.z.ai), riding the
same chat.z.ai account the sidecar already uses. The curated model is
`zai-web/z-image` (alias `image-fast-free`), served through the gateway's
`POST /v1/images/generations` (the OpenAI images shape).

One important distinction from chat: **image traffic does not go through the
sidecar**. The gateway talks to image.z.ai and chat.z.ai directly over plain
HTTPS, OAuth-minting an image.z.ai session from the same `ZAI_TOKEN`. The
minted token is cached in memory only and re-minted once on a 401 — after
that, an honest error.

**Credential source:** the bridge reuses `ZAI_TOKEN` exactly like the sidecar
manager — the `ZAI_TOKEN` environment variable first, else
`.zai-web-token.env` at the repo root. It deliberately does **not** touch the
sidecar's `tokens.sqlite` pool: those are Aliyun captcha **device tokens**,
not chat.z.ai bearers. There is no extra setup when the chat sidecar already
works, and a missing token produces an honest "not configured" 400-style
error naming `ZAI_TOKEN`.

The adapter translates the OpenAI-shaped body onto image.z.ai's params:

| Gateway | Upstream | Notes |
| --- | --- | --- |
| `prompt` | `prompt` | — |
| `size` `"WxH"` | `ratio` + `resolution` | log-space snap over `9:16, 9:21, 21:9, 16:9, 3:4, 1:1, 4:3`; `2K` only when the long edge ≥ 2048, else `1K`; omitted `size` → upstream default 1:1 @ 1K (1280×1280) |
| `n` | sequential calls | one image per call, capped at 4 (honest 400 beyond); partial results returned as-is, never padded |
| `response_format` | — | `b64_json` (default) downloads server-side; `url` returns a publicly-fetchable proxy URL (below) |
| `quality` | — | honest 400 `invalid_request` — no quality knob upstream |

The upstream `rm_label_watermark` flag stays `true` — the watermark is KEPT
(the reference default and this round's constant); it is not a gateway
parameter.

**URL + download reality** (the load-bearing live correction): the upstream
`image_url` is an OSS V4-signed URL (`z-ai-audio.oss-cn-hongkong.aliyuncs.com`,
7-day design TTL) that is **NOT publicly fetchable** — every direct fetch
returns 403 `InvalidAccessKeyId` (dead signing key for external callers,
observed on both generate-time and gallery-list URLs). The bridge therefore
routes ALL downloads through image.z.ai's own public image optimizer —
`https://image.z.ai/_next/image?url=<encoded>&w=2048&q=75` — verified as a
pure passthrough (identical bytes at every width/quality; original 1280×1280
JPEG magic `ffd8ffe0`). `response_format: "url"` hands the client that PROXY
URL (publicly fetchable, no session), NOT the raw OSS URL; effective expiry
≤ 7 days (the embedded signature's TTL) — prefer the default b64 mode for
anything durable.

Quirks pinned live (2026-10-10):

- **Latency**: ~50s per 1K image, ~168s per 2K image — `n:4` @ 1K ≈ 3.5
  minutes.
- **The OAuth code-exchange endpoint now requires its trailing slash**
  (`/api/v1/z-image/auth/`; the slashless path 307-redirects) — fixed in the
  port, recorded here because the vendored TUI still carries the old path.
- **Errors ride BOTH channels**: HTTP status AND in-band `{code: N}` on HTTP
  200. 401 specifically can arrive in-band; bogus upstream params (e.g. a
  non-supported ratio past our snap) surface as HTTP 500 `{"code":500}`.
- **No `created` epoch upstream** — synthesized; no `revised_prompt`; no
  model parameter at all (`providerModel: 'z-image'` is decorative).
- **No rate-limit (429) observed** across 7 sequential generates; a minted
  image session stayed valid ≥ 6.5 minutes of active use (exact TTL
  unmeasured — re-mint covers it).
- **Images land in the image.z.ai web gallery** (visible in the account's
  history at image.z.ai) — same account as chat.

Try it through the gateway:

```bash
curl http://127.0.0.1:3000/v1/images/generations \
  -H 'authorization: Bearer dev-local-key' \
  -H 'content-type: application/json' \
  -d '{"model":"zai-web/z-image","prompt":"a watercolor cat astronaut","size":"1024x1024"}'
```

`imageEdit` is deliberately absent — `/v1/images/edits` answers an honest 400
`unsupported_operation`. image.z.ai exposes no edit surface; revisit only if
the product adds one.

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
- The image path mints its own image.z.ai session per gateway process
  (in-memory, refreshed on 401); expect the first call after a restart to
  take a few extra seconds for the OAuth exchange, and every image call to
  be slow (upstream generation ~50s @ 1K).
