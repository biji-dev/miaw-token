# Qwen Web Chat Guide (qwen-web provider)

How to route miaw-token requests through **Qwen web chat
([chat.qwen.ai](https://chat.qwen.ai)) using your logged-in account** — no
API key, no DashScope key. Unlike `zai-web`, this bridge is **native**: the
gateway speaks the web protocol itself, with no sidecar and no extra
dependencies.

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

## Trade-offs

- **One message per request**: chat.qwen.ai's completions endpoint accepts a
  single user message, so conversations are flattened into a
  `[User]:`/`[Assistant]:` transcript (validated to preserve multi-turn
  accuracy). File/multimodal inputs and image generation are not bridged.
- **Unofficial protocol**: endpoints can change with any site deploy; errors
  are surfaced honestly rather than retried into silence.
- **Session, not key**: like the z.ai web bridge, this is your personal
  logged-in session — don't share the gateway endpoint publicly.
