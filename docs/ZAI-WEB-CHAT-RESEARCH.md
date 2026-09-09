# Z.AI Web Chat (chat.z.ai) Protocol Research

Date of research: **2026-09-08**. All findings below were verified live against
`https://chat.z.ai` — once as an anonymous guest and once with a logged-in
subscriber account — by instrumenting the web client in a real browser session
and replaying requests by hand.

## Verdict

**Calling the Z.AI web chat through plain HTTP with a logged-in account is
possible**, without any API key or Coding Plan subscription key. The account is
authenticated with the browser session JWT, and every other client-side check
(signature, frontend version, fingerprint) can be reproduced offline.

There is exactly one hard blocker: **every completion request must carry a
single-use Aliyun captcha parameter (`captcha_verify_param`)**. It is required
for guests and logged-in subscribers alike, it expires after roughly 75 seconds,
and it is consumed on use. Reproducing the browser's captcha flow headlessly is
the only genuinely hard part of the protocol; everything else in this document
was reimplemented and verified byte-for-byte.

miaw-token therefore bridges to the web chat through a local
[GLM-Free-API](https://github.com/izaart95-jpg/GLM-Free-API) sidecar (which
implements the captcha pipeline) instead of speaking this protocol directly.
See [ZAI-WEB-GUIDE.md](./ZAI-WEB-GUIDE.md).

## Authentication

- The web app is an **Open WebUI fork** ("Powered by Open WebUI" in the auth
  page footer), which is why endpoints follow Open WebUI conventions
  (`/api/v1/auths/`, `/api/v1/chats/...`, `/api/models`).
- The credential is a JWT stored in **`localStorage` under the key `token`**
  (not a cookie). Copy it from a logged-in session via DevTools →
  Application → Local Storage, or `localStorage.getItem('token')` in the
  console. A fresh ~230–240 char ES256 JWT.
- JWT payload contains only `{ "id": "<uuid>", "email": "<email>" }` — **no
  `exp` claim**. `/api/v1/auths/` reports `expires_at: null`. In practice the
  token stays valid until you log out or change your password.
- It is sent as `Authorization: Bearer <token>` and, redundantly, as the
  `token` query parameter on completion requests. No session cookies are
  required (only analytics cookies and a WAF fingerprint cookie
  `ssxmod_itna` ride along in the browser; neither is needed for API calls).
- Guests are auto-issued the same kind of JWT via `GET /api/v1/auths/`
  (bootstrap) — `role: "guest"`, temporary chats enforced, limited models.
- `GET /api/v1/auths/` with the Bearer header returns the account payload and
  doubles as token validation.
- `POST /api/v1/auths/signin` (email/password) exists but is itself
  captcha-gated (`{"detail":"The captcha verification failed."}`), so there is
  no pure-curl login; extract the JWT from a logged-in browser instead
  (`scripts/extract-zai-web-token.py`).

## Endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/` | Homepage; scrape current frontend version (`prod-fe-x.y.z`) |
| GET | `/api/v1/auths/` | Guest bootstrap / token validation / account info |
| GET | `/api/config` | Client configuration |
| GET | `/api/models` | OpenAI-style model catalog with capabilities metadata |
| POST | `/api/v1/chats/new` | Persist a chat (optional for API use — see below) |
| GET | `/api/v1/chats/` | List chats |
| DELETE | `/api/v1/chats/{id}` | Delete a chat |
| POST | `/api/v2/chat/completions?<fingerprint>` | **The completion endpoint (SSE)** |

`chat_id` does **not** have to come from `/api/v1/chats/new`: a locally
generated id (e.g. `chat_<ms>_<random>`) is accepted — requests without any
prior chat creation proceed all the way to the captcha gate. This is what
ZtoApi does; throwaway chats never appear in the web UI's chat list.

## The completion request

### Query string (browser fingerprint)

`POST /api/v2/chat/completions?` with (values URL-encoded):

```
timestamp=<ms>&requestId=<uuid>&user_id=<uuid>&version=0.0.1&platform=web
&token=<JWT>&user_agent=<UA>&language=en-US&languages=en-US,en-ID,id-ID
&timezone=Asia/Jakarta&cookie_enabled=true&screen_width=1920&screen_height=1080
&screen_resolution=1920x1080&viewport_height=720&viewport_width=1280
&viewport_size=1280x720&color_depth=24&pixel_ratio=1
&current_url=https://chat.z.ai/c/<chat_id>&pathname=/c/<chat_id>
&search=&hash=&host=chat.z.ai&hostname=chat.z.ai&protocol=https:&referrer=
&title=<page title>&timezone_offset=-420&local_time=<ISO>&utc_time=<RFC1123>
&is_mobile=false&is_touch=false&max_touch_points=0&browser_name=Chrome
&os_name=Mac OS&signature_timestamp=<ms>
```

Minimal viable subsets (timestamp, requestId, user_id, version, platform,
token, current_url, pathname, signature_timestamp) are sufficient to reach the
captcha gate; the full fingerprint is what the real client sends.

### Headers

| Header | Value | Required? |
| --- | --- | --- |
| `Authorization` | `Bearer <JWT>` | yes |
| `Content-Type` | `application/json` | yes |
| `X-FE-Version` | e.g. `prod-fe-1.1.93` | **yes** — server rejects `< 1.0.91` |
| `X-Signature` | HMAC hex (below) | yes |
| `X-Device-ID` | e.g. `uid_...` (localStorage `_arms_uid`) | optional (accepted without) |
| `Accept-Language` | e.g. `en-US` | cosmetic |
| `Origin` / `Referer` / `User-Agent` | `https://chat.z.ai` / `/c/<chat_id>` / browser UA | sent by proxies defensively |

Without `X-FE-Version` the server replies (HTTP 200, SSE-wrapped):

```json
{ "error": { "detail": "Your client version (unknown) is outdated. Minimum required: 1.0.91. Please refresh the page", "code": 426 } }
```

The current value is scraped from the homepage HTML with
`/prod-fe-(\d+\.\d+\.\d+)/`.

### Signature (`X-Signature`) — verified byte-for-byte

Reimplemented offline and matched against a live captured signature:

1. `bucket = floor(timestamp_ms / 300000)` (5-minute window)
2. `wKey = hex(HMAC-SHA256(key = SALT, message = str(bucket)))` where
   `SALT = "key-@@@@)))()((9))-xxxx&&&%%%%%"` (current as of 2026-09-08;
   originates from the web bundle; also the default in ZtoApi as
   `DEFAULT_SIGNING_KEY`)
3. `payload = "requestId,<requestId>,timestamp,<ts>,user_id,<user_id>"`
   (alphabetically sorted key/value pairs, comma-joined)
4. `signature = hex(HMAC-SHA256(key = utf8(wKey hex string), message = payload + "|" + base64(last_user_message) + "|" + ts))`

The same timestamp goes in `timestamp`/`signature_timestamp` query params; the
signed prompt (`signature_prompt` in the body) must be the base64'd text of the
last user message.

### Body

```jsonc
{
  "stream": true,
  "model": "x-preview-l",          // internal model id, see mapping below
  "messages": [{ "role": "user", "content": "Reply with the single word: pong" }],
  "signature_prompt": "Reply with the single word: pong",
  "params": {},
  "extra": {},
  "features": {
    "image_generation": false, "web_search": false, "auto_web_search": false,
    "preview_mode": true, "flags": [], "vlm_tools_enable": false,
    "vlm_web_search_enable": false, "vlm_website_mode": false,
    "enable_thinking": true, "reasoning_effort": "max"
  },
  "variables": {                   // template vars the server substitutes
    "{{USER_NAME}}": "…", "{{CURRENT_DATETIME}}": "…", "{{USER_TIMEZONE}}": "Asia/Jakarta", …
  },
  "chat_id": "<uuid or chat_<ms>_<rand>>",
  "id": "<uuid>",                  // assistant message id
  "current_user_message_id": "<uuid>",
  "current_user_message_parent_id": null,
  "background_tasks": { "title_generation": true, "tags_generation": true },
  "captcha_verify_param": "<base64 JSON>"   // REQUIRED — see below
}
```

`enable_thinking` / `reasoning_effort` (`low` | `high` | `max`) control
reasoning; `features.web_search` toggles the web-search tool.

### Model ids

`/api/models` returns an OpenAI-style list where `id` is the internal name and
`info.name` the display name. Observed: `x-preview-l` = **GLM-5.3-Flash**
(guest default; `max_tokens: 128000`, vision + reasoning_effort capabilities).
Other GLM models (glm-5.2, glm-5.3, …) appear for logged-in accounts and are
mapped by the sidecar to their `/v1/models` names.

## The captcha gate (the blocker)

`captcha_verify_param` is base64 JSON produced by the embedded **Aliyun
captcha** widget:

```json
{ "certifyId": "…", "sceneId": "didk33e0", "isSign": true, "securityToken": "…" }
```

Verified live on 2026-09-08 with a logged-in subscriber account:

- **Omitted** → `FRONTEND_CAPTCHA_REQUIRED`, `captcha_error_type:
  "missing_param"`, "Please refresh the page to update the app, then try
  again." (Signature and version checks passed; the request got as far as
  captcha validation.)
- **Reused** (a valid param captured from a real browser send, replayed ~3
  minutes later) → `FRONTEND_CAPTCHA_REQUIRED`, `captcha_error_type:
  "verify_failed"`, `verify_code: "F018"`, "Captcha verification failed.
  Please verify again and retry."
- The web client itself sends a fresh param on **every** completion, guest or
  subscriber.
- GLM-Free-API, which generates params synthetically, treats them as
  single-use with a ~75 s lifetime.

Errors arrive inside an HTTP 200 SSE body (`data: {"data":{"error":…}}`) —
always parse the stream, don't trust the status code.

## Streaming response

`text/event-stream`, `data: ` lines, no named events:

```
data: {"type":"chat:completion","data":{"delta_content":"The user's request is","phase":"thinking"}}
data: {"type":"chat:completion","data":{"delta_content":" simple: reply with the","phase":"thinking"}}
data: {"type":"chat:completion","data":{"delta_content":"pong","phase":"answer"}}
data: [DONE]
```

- `phase` distinguishes reasoning (`thinking`) from content (`answer`).
- Besides `delta_content` (append), the client handles `content` (full
  replacement) and `edit_content` with `edit_index` — a **UTF-16 code-unit
  offset** into the accumulated text (truncate-and-splice semantics).
- Terminal signal is `phase == "done"` inside `data.data`, then `data: [DONE]`.

## Prior art (open-source)

| Project | Stack | Signature | Captcha | Status |
| --- | --- | --- | --- | --- |
| [GLM-Free-API](https://github.com/izaart95-jpg/GLM-Free-API) | Go | yes | **yes** — synthetic Aliyun pipeline (RC4-variant + zlib + HMAC-SHA1, device tokens harvested by a Playwright collector into SQLite) + session pool, OpenAI **and** Anthropic endpoints | working (basis for our sidecar) |
| [ZtoApi-Deno](https://github.com/notlousybook/ZtoApi-Deno) (fork of roseforyou/ZtoApi) | Deno/TS | yes (`src/services/signature.ts`) | **no** | broken by the current captcha gate (verified server-side) |
| [glm-proxy](https://github.com/ajianaz/glm-proxy) | — | — | — | proxies the official API, not the web chat |
| [OmniRoute discussion #2682](https://github.com/diegosouzapw/OmniRoute/discussions/2682) | — | — | — | feature request for the same "web cookie provider" idea |

A native TypeScript implementation would have to port the whole captcha
pipeline (including the Playwright device-token harvester). That is the
documented future path if the sidecar ever needs to be dropped; it is
deliberately out of scope for now.

## Caveats

- **ToS**: automating the web session is a gray area in Z.AI's terms. Treat
  this as personal experimentation, not production infrastructure.
- **Quota**: web-chat usage counts against your chat subscription's
  rate limits, not API billing.
- **Token lifetime**: the JWT is invalidated by logout or password change;
  re-extract it from the browser when that happens.
- **Volatility**: the salt, FE-version floor, captcha scene, and endpoint
  shapes can change at any time without notice (the FE version moved from
  1.0.95 defaults to 1.1.93 within weeks). The sidecar absorbs most of this;
  miaw-token only speaks plain OpenAI to localhost.
