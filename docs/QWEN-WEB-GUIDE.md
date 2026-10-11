# Qwen Web Chat Guide (qwen-web provider)

How to route miaw-token requests through **Qwen web chat
([chat.qwen.ai](https://chat.qwen.ai)) using your logged-in account** — no
API key, no DashScope key. Unlike `zai-web`, this bridge is **native**: the
gateway speaks the web protocol itself, with no sidecar and no extra
dependencies. Image generation rides the same chat.qwen.ai session in its
"Create Image" (t2i) mode; model `qwen-web/qwen-image` (upstream
`qwen-image-2.0-pro`) serves the images surface (see
[Image generation](#image-generation)).

> **Scope & caveats**
>
> - This automates your browser session — a gray area under Qwen's terms.
>   Intended for local, personal experimentation.
> - Web-chat usage counts against your **chat rate limits**, not API billing.
> - The session token is a ~30-day JWT; it is invalidated when you log out or
>   change your password. Re-extract it when requests start returning 401.
> - Anti-bot clearance requires a local Chromium/Chrome binary (Node ≥ 22 for
>   the built-in DevTools client).

## Architecture

```
client ──OpenAI protocol──> miaw-token (qwen-web provider)
                                │  chat.qwen.ai web protocol
                                │  (Bearer JWT + acw_tc cookie + Baxia headers)
                                ├── anti-bot harvester (on demand, ~20 min cache)
                                │     headless Chromium (throwaway guest profile)
                                │     → bx-ua / bx-umidtoken
                                ▼
                            chat.qwen.ai
```

Per request the provider: creates a chat (`POST /api/v2/chats/new`), sends the
flattened conversation (`POST /api/v2/chat/completions`, SSE), translates the
stream to OpenAI chunks (thinking → `reasoning_content`), and deletes the chat
afterwards. Model discovery uses `GET /api/models` — the full account catalog
arrives as `qwen-web/<model>` ids.

**Why the harvester?** The completions endpoint sits behind Alibaba's Baxia
WAF. Plain requests get a "punish" (captcha) response. Two things clear it:
a fresh `bx-ua` signature from the site's own Baxia SDK (produced by any
browser loading the homepage — no login), plus the `acw_tc` cookie which any
plain GET issues. The gateway harvests both automatically and retries once
with fresh clearance if a punish still slips through.

## 1. Extract your chat.qwen.ai session token

**Quick path:** `npm run setup qwen-web` runs the extractor and writes the
enable flag for you.

**Automatic (recommended):** scan your installed browsers for the session and
write a ready-to-use env file:

```bash
python3 scripts/extract-qwen-web-token.py --check --write .qwen-web-token.env
```

The script reads the Local Storage LevelDB of Chrome, Edge, Brave, Arc, and
Chromium, checks each JWT's expiry, validates it against `/api/v1/auths/`
(`--check`), and writes the best token as `QWEN_WEB_TOKEN=...` (mode 0600).
Values are never printed in full — only masked ids/emails.

**Manual:** log in at [chat.qwen.ai](https://chat.qwen.ai), open DevTools
(F12) → **Application** → **Local Storage** → `https://chat.qwen.ai` → copy
the value of the `token` key.

## 2. Enable the provider in miaw-token

`.env` (the file from step 1 is picked up automatically from the repo root
when `QWEN_WEB_TOKEN` is unset):

```env
ENABLE_QWEN_WEB_PROVIDER=true
QWEN_WEB_TOKEN=eyJhbGciOi...   # or leave unset and use .qwen-web-token.env
```

Optional overrides:

- `QWEN_WEB_BASE_URL` — point at a mirror (default `https://chat.qwen.ai`).
- `QWEN_BROWSER_PATH` — explicit Chromium/Chrome binary for the harvester.
  Discovery order: this variable → the Playwright browser cache (shared with
  the zai sidecar's token collector) → system Chrome/Chromium/Edge/Brave.

You can also set the token at runtime from the playground's Connect panel or
`PUT /v1/ai/credentials/qwen-web`.

## Models

The provider registers `qwen-web/qwen3.8-max`, `qwen-web/qwen3.7-max`, and
`qwen-web/qwen3.7-plus` statically and syncs the **full account catalog**
from `GET /api/models` every 60 s (as of writing: `qwen3.7-plus`,
`qwen3.7-max`, `qwen3.8-max`, `qwen3.8-omni-flash`, `qwen3.6-plus`,
`qwen3.5-plus`, `qwen3.5-omni-plus`). Any new upstream model works
immediately via the `qwen-web/<id>` prefix without waiting for a sync.

Thinking (reasoning) is enabled by default, matching the web UI's "Auto"
mode; reasoning streams as `reasoning_content` deltas. Web search is left
off for deterministic API behavior.

Image generation adds one static outside the chat catalog: `qwen-web/qwen-image`
(upstream `qwen-image-2.0-pro`), kind image — served only by
`POST /v1/images/generations`, not chat completions (see
[Image generation](#image-generation)).

## Image generation

Image generation rides chat.qwen.ai's **"Create Image" mode on the SAME
`/api/v2` chat bridge** the connector already speaks — no new transport, no
sidecar. Each image is a fresh `chat_type:"t2i"` chat turn through the same
Baxia + `acw_tc` clearance dance as every chat turn, and the chat is deleted
afterwards like any other. The curated static is `qwen-web/qwen-image`
(upstream `qwen-image-2.0-pro`) on `POST /v1/images/generations` (the OpenAI
images shape), gateway-key auth like every other provider. Chat completions
cannot serve it, so the images endpoint is its only surface. In the
playground the static carries `kind: 'image'`: image models classify via
model-kind, so the sidebar groups it with the image models.

Try it through the gateway (the gateway default is `b64_json`; decode the
returned base64 into a file):

```bash
curl http://127.0.0.1:3000/v1/images/generations \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "qwen-web/qwen-image",
    "prompt": "a red cube on white background"
  }' | jq -r '.data[0].b64_json' | base64 --decode > image.png
```

How the mode works (captured protocol, live 2026-10-11): the image model
rides the turn's `extra.meta.model = "qwen-image-2.0-pro"` while the turn's
`model` stays a chat model (`qwen3.7-plus`) — there is no dedicated image
chat-model id upstream. The image comes back as a **URL directly in the SSE
delta** (`phase:"image_gen"`, dimensions in the frame's usage) on the same
stream chat turns use. The URL host is `cdn.qwenlm.ai` and is **publicly
fetchable** (plain node fetch answers 200, no cookies) — which is why BOTH
`response_format`s work with no browser byte-walk: `b64_json` downloads the
CDN PNG server-side, `url` hands the client the CDN URL.

Guests can generate — login only adds credits (the post-generation dialog
nudges sign-in for more); our connector uses the logged-in `QWEN_WEB_TOKEN`
session. Latency ≈ 25-30 s per image.

Param contract (an unsupportable value is an honest 400 `invalid_request`,
never a silent default):

| Param | Rule |
| --- | --- |
| `n` | sequential fresh turns, 1–4 (no native count upstream; ~25-30 s each) |
| `response_format` | `b64_json` (default) or `url` — both real (public CDN) |
| `size` | snaps to the mode's aspect ratio: `1024x1024`/`2048x2048`→`1:1`, `1536x1024`→`3:2`, `1024x1536`→`2:3`, `1792x1024`/`1280x720`/`2688x1536`→`16:9`, `1024x1792`/`720x1280`/`1536x2688`→`9:16`, `2368x1728`→`4:3`, `1728x2368`→`3:4`; omitted → `1:1`; anything else 400s. Resolution is upstream-chosen per ratio (16:9 → 2688×1536, 1:1 → 2048×2048 captured) — pixel-exact sizes are not requestable |
| `quality` | 400s always (no quality knob) |
| `output_format` | 400s when set (upstream always serves PNG) |

Failure behavior matches chat and is covered in [Troubleshooting](#troubleshooting):
a Baxia punish is auto re-harvested and retried once (`QwenWebRiskControlError`
if it persists), an expired session is the same ~30-day JWT lifecycle (re-run
the token extraction from step 1), and free-tier generation credits can run
low — the web UI nudges login for more after generating; if upstream refuses
generation, retry later.

## 3. Verify

```bash
curl -s http://127.0.0.1:3000/v1/models \
  -H "Authorization: Bearer $AGGREGATOR_API_KEYS" | grep qwen-web

curl -s http://127.0.0.1:3000/v1/chat/completions \
  -H "Authorization: Bearer $AGGREGATOR_API_KEYS" \
  -H "Content-Type: application/json" \
  -d '{"model":"qwen-web/qwen3.8-max","messages":[{"role":"user","content":"hi"}]}'

# streaming
curl -N http://127.0.0.1:3000/v1/chat/completions \
  -H "Authorization: Bearer $AGGREGATOR_API_KEYS" \
  -H "Content-Type: application/json" \
  -d '{"model":"qwen-web/qwen3.7-plus","stream":true,"messages":[{"role":"user","content":"hi"}]}'
```

## Troubleshooting

| Symptom | Cause & fix |
|---|---|
| `Qwen web credentials are missing` | No `QWEN_WEB_TOKEN` env, `.qwen-web-token.env`, or runtime credential. Re-run the extractor. |
| `risk control (Baxia WAF) blocked the request` | The WAF rejected the clearance pair. The gateway already retried once with fresh tokens; wait a few minutes, and check the harvester's Chromium actually loads chat.qwen.ai (try `QWEN_BROWSER_PATH`, or open the site once in a real browser). |
| `needs a Chromium/Chrome binary … none was found` | Install Chrome or set `QWEN_BROWSER_PATH`; the Playwright cache (`~/Library/Caches/ms-playwright`, `~/.cache/ms-playwright`) is picked up automatically. |
| 401 / `token expired` | The ~30-day JWT expired or the session was logged out. Re-extract. |
| `Node >= 22 (native WebSocket)` | The harvester needs Node's built-in WebSocket; run the gateway on Node 22+. |
| Image request hits `risk control (Baxia WAF) blocked the request` | Image turns ride the same WAF as chat; the gateway auto re-harvests clearance and retries once, then surfaces `QwenWebRiskControlError`. Wait a few minutes and retry. |
| Image request 401s / session expired | The `QWEN_WEB_TOKEN` JWT expired or was logged out — the same ~30-day lifecycle as chat. Re-run the token extraction (step 1). |
| Upstream refuses to generate an image | Free-tier generation credits can run low (the web UI nudges login for more credits after generating). Retry later; log in on chat.qwen.ai for more credits if it persists. |

## Trade-offs

- **One message per request**: chat.qwen.ai's completions endpoint accepts a
  single user message, so conversations are flattened into a
  `[User]:`/`[Assistant]:` transcript (validated to preserve multi-turn
  accuracy). File/multimodal inputs are not bridged (image generation rides
  the same bridge as a separate images surface — see
  [Image generation](#image-generation)).
- **Unofficial protocol**: endpoints can change with any site deploy; errors
  are surfaced honestly rather than retried into silence.
- **Session, not key**: like the z.ai web bridge, this is your personal
  logged-in session — don't share the gateway endpoint publicly.
