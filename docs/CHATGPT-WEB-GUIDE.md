# ChatGPT Web Guide (chatgpt-web provider)

How to route miaw-token requests through **ChatGPT web
([chatgpt.com](https://chatgpt.com)) using your subscription account** — no
API key, no platform billing. Like `qwen-web`, the bridge speaks the web
protocol itself (sentinel proof-of-work solved in-process, delta SSE parsed
natively) with no sidecar. One difference: **chatgpt.com's Cloudflare
challenges any client whose TLS fingerprint is not a real Chrome's**, so the
default transport is a resident Playwright-driven Chrome the gateway keeps
parked on chatgpt.com — requests execute inside that page, where TLS, cookies,
and Cloudflare clearance are genuine and self-renewing.

> **Scope & caveats**
>
> - This automates your browser session — a gray area under OpenAI's terms.
>   Intended for local, personal experimentation.
> - Web-chat usage counts against your **subscription message caps**, not API
>   billing. When a model's window is exhausted, the gateway surfaces the
>   limit honestly instead of retrying into silence.
> - The session cookie lasts roughly a month but is invalidated when you log
>   out or change your password. Re-run the login capture when requests start
>   returning "session expired".
> - The login capture needs a local Chromium/Chrome binary; the running
>   gateway needs neither.

## Architecture

```
client ──OpenAI protocol──> miaw-token (chatgpt-web provider)
                                │  chatgpt.com backend-api protocol
                                │  (accessToken Bearer + sentinel PoW headers)
                                ├── resident Chrome (Playwright, persistent profile)
                                │     seeded from your extracted cookie jar
                                │     → all requests execute in-page (real TLS)
                                ├── chat-requirements + sha3-512 proof solver
                                ▼
                            chatgpt.com/backend-api/conversation (delta SSE)
```

Per request the provider: exchanges the session for the short-lived
`accessToken` (`GET /api/auth/session`, through the resident browser), asks
for chat requirements (`POST /backend-api/sentinel/chat-requirements`), solves
the proof-of-work (seed + difficulty from the response — a sha3-512 loop,
exactly what the web client does), streams the conversation
(`POST /backend-api/conversation`), translates the delta SSE
(add/append/patch operations) into OpenAI chunks, and hides the throwaway
conversation from your sidebar afterwards
(`history_and_training_disabled: true`, best-effort PATCH). Model discovery
uses `GET /backend-api/models` — your account's slugs arrive as
`chatgpt-web/<slug>` ids.

Three more chatgpt.com quirks the bridge handles: the session cookie is bound
to **companion cookies** (`__Secure-oai-is` and friends — the token alone
authenticates as anonymous); NextAuth **chunks oversized session cookies**
(`.0`/`.1`) which the extractor reassembles — since ~2026-10 the session
cookie carries a five-part **encrypted JWE** (`alg dir`), so it always
overflows the cookie limit and client-side claim decoding is dead (the server
decrypts it; the bridge never parses session-token claims); and the newer
models (the `*-wm` codenames, `gpt-6-pro`, `research`) **hand the turn off
to the celsius WebSocket** — the gateway follows the handoff transparently
(subscribes to the turn's topic and keeps streaming), so those models work
like any other.

One more 2026-10-24 pin: **chatgpt.com's Cloudflare challenges the headless
Chrome fingerprint outright** (`cf-mitigated: challenge` on the parked page
and on `/api/auth/*` + `/sentinel/*`, while `/backend-api/*` passes), and the
seeded `cf_clearance` is bound to the user agent it was earned under. The
resident browser therefore **pins its user agent to the one recorded in your
session blob** — without the pin, a headless resident Chrome presents
`HeadlessChrome/…` and every authed fetch dies in the challenge loop. The
same probe round pinned a second, subtler signal: the transport used to
relay streamed bodies out of the page through a Playwright `exposeFunction`
binding, and the challenge's Turnstile **fails any page carrying that CDP
binding artifact** — the relay now rides plain page `console.log` lines
instead, which leave nothing in the page the site did not create itself.

## 1. Capture your ChatGPT web session

**Quick path:** `npm run setup chatgpt-web` walks you through everything and
writes the enable flag.

**Extract from your logged-in browser (primary route — recommended):**

```bash
node scripts/extract-chatgpt-web-token.mjs --write
```

Reads the chatgpt.com cookies straight from your installed Chrome's cookie
store (decrypting with the Keychain "Chrome Safe Storage" key — the first run
may show one **Allow** prompt), records the full companion jar, and writes
`.chatgpt-web-token.env` (mode 0600). Direct validation from Node is usually
Cloudflare-blocked (that is expected — the gateway's browser transport
validates at request time); `--check` validates only. The recorded user
agent matters twice over: Cloudflare binds the clearance to it, and the
resident browser pins itself to it (see the pin above).

**Browser login capture (fallback — broken for Google SSO):**

```bash
npm run auth:chatgpt-web
```

A Chrome window opens on a **fresh throwaway profile**. Sign in with your
ChatGPT account — email sign-ins work; **Google SSO tends to loop in the
automation-flagged window** ("this browser or app may not be secure"), which
is why the extractor above is the primary route. The capture polls the page's
own `/api/auth/session` until a payload carrying an `accessToken` arrives —
anonymous next-start session cookies are explicitly NOT a login (the poll
keeps waiting and prints `an anonymous session cookie appeared — finish the
real sign-in in the window`); chunked `.0`/`.1` session cookies (the JWE
shape) are recognized and reassembled since the 2026-10-24 fix; if no
signed-in session appears within 10 minutes, the capture fails with an
honest timeout error instead of storing a dead blob. On success it stores
the session cookies plus the user agent they are bound to in
`.chatgpt-web-token.env` (mode 0600, gitignored); progress lines are printed
to the terminal.

**Manual fallback:** from a normal browser where you are signed in to
chatgpt.com, DevTools (F12) → **Application** → **Cookies** →
`https://chatgpt.com` → copy `__Secure-next-auth.session-token`. The bare
cookie works, but prefer the capture: Cloudflare binds the session to the
user agent, and only the captured blob pins it. Paste during setup or set:

```env
CHATGPT_WEB_SESSION=ey...
```

## 2. Enable the provider in miaw-token

`.env` (the file from step 1 is picked up automatically from the repo root
when `CHATGPT_WEB_SESSION` is unset):

```env
ENABLE_CHATGPT_WEB_PROVIDER=true
```

Optional overrides:

- `CHATGPT_WEB_BASE_URL` — default `https://chatgpt.com`.
- `CHATGPT_BROWSER_PATH` — explicit Chromium/Chrome binary for the login
  capture. Discovery order: this variable → `QWEN_BROWSER_PATH` → the
  Playwright browser cache (shared with the zai sidecar's token collector) →
  system Chrome/Chromium/Edge/Brave.
- `CHATGPT_WEB_USER_AGENT` — overrides the user agent the resident browser
  pins itself to (normally the captured jar's UA — see the Cloudflare pin
  above). Only needed for profile-only logins with no session blob.
- `CHATGPT_WEB_HEADLESS=false` — show the resident browser window (hidden
  by default), e.g. to solve a Cloudflare challenge by hand. The window
  also only spawns on the first real generation, never for model listings.

You can also set the session at runtime from the playground's Connect panel
or `PUT /v1/ai/credentials/chatgpt-web` (paste the JSON blob or bare cookie).

## Models

The provider registers `chatgpt-web/auto` and `chatgpt-web/gpt-5-6`
statically and syncs the **full account catalog** from
`GET /backend-api/models` every 60 s (as of writing: 20 slugs — the
`gpt-5-5/6` families, `-instant`, `-thinking`, `-pro`, `-mini`, the `wm`
codenames, `gpt-6-pro`). Any slug your subscription exposes works immediately
via the `chatgpt-web/<slug>` prefix without waiting for a sync. Two upstream
quirks: chatgpt.com **silently aliases unknown slugs to the account default**
(an id that "works" is not proof the slug exists), and `research` is a mode,
not a chat model — it answers 500. Reasoning streams as `reasoning_content` deltas when the model emits
thoughts. A third quirk (pinned 2026-10-24): the **`auto` slug runs the
"instant" experience** (`requested_model_experience: "instant"`, fast convo
turns served by gpt-6) whose whole answer arrives as one bare
`{"v":{"message":…}}` snapshot — no `o` field, no append stream — which the
SSE parser treats as an add; named slugs like `gpt-5-6` still stream the
classic add/append ops.

## 3. Verify

```bash
curl -s http://127.0.0.1:3000/v1/models \
  -H "Authorization: Bearer $AGGREGATOR_API_KEYS" | grep chatgpt-web

curl -s http://127.0.0.1:3000/v1/chat/completions \
  -H "Authorization: Bearer $AGGREGATOR_API_KEYS" \
  -H "Content-Type: application/json" \
  -d '{"model":"chatgpt-web/auto","messages":[{"role":"user","content":"hi"}]}'

# streaming
curl -N http://127.0.0.1:3000/v1/chat/completions \
  -H "Authorization: Bearer $AGGREGATOR_API_KEYS" \
  -H "Content-Type: application/json" \
  -d '{"model":"chatgpt-web/auto","stream":true,"messages":[{"role":"user","content":"hi"}]}'
```

## Troubleshooting

| Symptom | Cause & fix |
|---|---|
| `ChatGPT web credentials are missing` | No `CHATGPT_WEB_SESSION` env, `.chatgpt-web-token.env`, or runtime credential. Run the login capture. |
| `The chatgpt.com web session has expired` | The session cookie was invalidated (logout, password change, ~monthly rotation). Re-run the extractor (`node scripts/extract-chatgpt-web-token.mjs --write`, primary) or the login capture. |
| `chatgpt.com refused the request … cf-mitigated` | Cloudflare challenged the resident browser. With the UA pin in place this means the jar's `cf_clearance` went stale or the abuse layer dislikes the IP: re-run the extractor for a fresh jar; if it persists, set `CHATGPT_WEB_HEADLESS=false` and solve the challenge in the shown window, or switch network. |
| `chatgpt.com refused the request … cf_clearance` | Cloudflare blocked the request — usually a stale clearance or a disliked IP. Re-run the extractor or login capture; if it persists, switch network or wait a few minutes. |
| `usage limit reached` | The subscription message cap for that model/window. Wait for the reset or switch models; the error is surfaced, never retried away. |
| `interactive Cloudflare Turnstile challenge` | Rare for signed-in accounts. Re-run the login capture from a fresh profile; if it persists, your IP is being challenged — try another network. |
| `needs a Chromium/Chrome binary … none was found` | Only the login capture needs it. Install Chrome or set `CHATGPT_BROWSER_PATH` / `QWEN_BROWSER_PATH`; the Playwright cache is picked up automatically. |

## Trade-offs

- **Web semantics, not API semantics**: system prompts are folded into the
  first user turn, requests start a fresh throwaway conversation each time
  (hidden from your sidebar), and web-only features (file uploads, image
  generation, connectors) are not bridged.
- **Unofficial protocol**: the sentinel/PoW scheme and SSE shape can change
  with any site deploy; errors are surfaced honestly rather than retried
  into silence.
- **Session, not key**: like the other web bridges, this is your personal
  logged-in session — don't share the gateway endpoint publicly.

## Reference implementations

The protocol recipe follows the open-source record:
[xqdoo00o/ChatGPT-to-API](https://github.com/xqdoo00o/ChatGPT-to-API) (Go;
chat-requirements + PoW + conversation headers) and
[leetanshaj/openai-sentinel](https://github.com/leetanshaj/openai-sentinel)
(Python; sha3-512 proof config layout), cross-checked against 2026
walkthroughs of the still-current `chat-requirements` flow.
