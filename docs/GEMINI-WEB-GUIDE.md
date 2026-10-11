# Gemini Web Bridge

The `gemini-web` provider bridges **gemini.google.com** (the Gemini web app)
into miaw-token natively — no sidecar, no API key, no billing. It rides on a
logged-in Google browser session, exactly like the
[ChatGPT Web bridge](/chatgpt-web) and [Qwen Web bridge](/qwen-web), and
serves the account's Gemini models (including Pro-tier models on AI
Pro/Ultimate subscriptions) through `/v1/chat/completions`,
`/v1/messages`, and the unified `/v1/ai` API with streaming and thinking
output. Image generation (nano banana) rides the same StreamGenerate path;
model `gemini-web/nano-banana` serves the images surface (see
[Image generation](#image-generation)).

```
client ─► /v1/chat/completions ─► gateway
   ├─ resolve model gemini-web/<name>          (static registry + dynamic otAQ7b listing)
   ├─ credential  GEMINI_WEB_SESSION           (token file or env)
   ▼ GeminiWebProvider (packages/core/src/gemini-web-provider.ts)
   ├─ GET  /app?hl=en           → scrape SNlM0e (at), cfb2h (bl), FdrFJe (f.sid)
   ├─ POST …/StreamGenerate     → f.req form payload (81-slot inner array)
   ▼ resident browser (packages/server/src/gemini-web-agent.ts)
   └─ in-page fetch on a Chrome parked at gemini.google.com/app
      (real TLS, Google cookies, PSIDTS rotation handled by the page)
   ◄─ )]}'-prefixed chunked frames → cumulative text/thoughts → OpenAI deltas
```

## Setup

```bash
npm run setup gemini-web
```

The wizard runs the browser login capture (`npm run auth:gemini-web`): a
headful Chrome window opens on gemini.google.com with a **persistent profile**
(`.gemini-web-profile`, gitignored). Sign in with your Google account —
2FA and passkeys work, take your time (10-minute window). The capture:

1. polls for the `__Secure-1PSID` cookie family,
2. **validates** the session by fetching `gemini.google.com/app` and checking
   the page serves the `SNlM0e` access token (Google sets SID cookies long
   before the login actually finishes — the jar alone lies),
3. records the full `.google.com` cookie header plus the user agent it is
   bound to, and the `/u/N/` account slot when you use multiple accounts,
4. writes `.gemini-web-token.env` (`GEMINI_WEB_SESSION=<json>`, mode 0600)
   next to your `.env`.

The profile persists deliberately: the gateway's resident browser reuses the
exact login, so the sign-in survives gateway restarts.

Google sign-ins reject browsers carrying stale session state — if the capture
window lands in a login-error loop, delete `.gemini-web-profile/` and run the
capture again on the fresh profile.

## Models

- `gemini-web/auto` — the account's default model (no model-routing header).
- `gemini-web/<name>` — any model from **your account's** Gemini model
  registry, discovered dynamically. Verified live on a free-tier account:
  `gemini-web/pro` (Gemini 3.1 Pro), `gemini-web/flash` (3.6 Flash),
  `gemini-web/flash-lite` (3.5 Flash-Lite) — subscription tiers add more.
  The registry answer also feeds the model-routing header
  (`x-goog-ext-525001261-jspb`) and the numeric model selector; a name that
  is not in the registry is an honest error, never a silent fallback to the
  default model — Gemini web silently downgrades models after quota
  exhaustion and we refuse to add aliasing on top of that.

The model list differs by account tier (free vs AI Pro vs Ultimate) and
region; `GET /v1/models` shows exactly what your account can select.

## Image generation

Image generation is **default-on** across the web tiers (captured live
2026-10-11: the composer's model dropdown lists only Flash-Lite / Flash /
Pro + thinking levels — no image entry — and the account-default tier
generated images on a plain prompt), so ONE curated static serves it:
`gemini-web/nano-banana` on
`POST /v1/images/generations` (the OpenAI images shape), gateway-key auth
like every other provider. `nano-banana` is not a registry name — the
dynamic `otAQ7b` listing carries only the chat tiers and the image path
never resolves through it — so chat completions cannot serve it; the images
endpoint is its only surface. In the playground the static carries
`kind: 'image'`: image models classify via model-kind, so the sidebar groups
it with the image models even though the id has no "image" substring.

Try it through the gateway (the gateway default is `b64_json`; decode the
returned base64 into a file):

```bash
curl http://127.0.0.1:3000/v1/images/generations \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "gemini-web/nano-banana",
    "prompt": "a red cube on white background"
  }' | jq -r '.data[0].b64_json' | base64 --decode > image.jpg
```

How the image surfaces (captured live 2026-10-11): each turn's
StreamGenerate response carries the generated image at `candidate[12][7][0]`
as a hosted `lh3.googleusercontent.com/gg-dl/…` URL. The bridge walks a
3-hop text-manifest chain **in the resident browser** — `gg-dl` →
`work.fife.usercontent.google.com` → `lh3 …/rd-gg-dl` — and returns
`b64_json`. Every hop is CORS-scoped to `gemini.google.com` and the image
hosts 403 non-Chrome fetches, which is why the bytes can only come from the
resident-browser transport — `GEMINI_WEB_TRANSPORT=node` serves chat but
cannot download image bytes. The first hop's rendition suffix is mandatory:
the bare `gg-dl` URL 302s and the fetch dies.

Param contract (an unsupportable value is an honest 400 `invalid_request`,
never a silent default):

| Param | Rule |
| --- | --- |
| `n` | sequential turns, 1–4; outside the range (or non-integer) 400s — one image per turn upstream, ~12–21 s per image (live: 15–21 s single, 31 s for n=2) + a ~1–3 s download walk; partials are returned, never padded |
| `response_format` | `b64_json` only; `url` 400s (the URLs are browser-session-scoped and useless to API clients) |
| `output_format` | `jpeg` (default, native) / `png` / `webp` (byte-verified rendition re-encodes — `=s1024-rj` / `-rp` / `-rw`, same pixels re-encoded); anything else 400s |
| `size` | 400s always: the generation canvas is prompt-driven (there is no size control in the UI); put aspect/dimensions IN the prompt (e.g. "a 16:9 wide shot of …") — native output observed 1024×572 (~16:9) for a landscape prompt |
| `quality` | 400s always (no quality knob upstream) |
| `model` | `gemini-web/nano-banana` is the only image id — any other id under the `gemini-web/` prefix 400s (the prefix fallback must not silently alias a bogus model onto the default tier) |

In-band failures classify exactly like chat: usage-limit surfaces as
`GeminiWebRateLimitError`, a session-expired turn refreshes the bootstrap
once and retries (see Troubleshooting), and the "answered without generating
an image" case is an honest error asking you to rephrase.

Outputs are ALWAYS watermarked — the upstream filenames say so
(`watermarked_img_*.jpg`) and the bytes carry Gemini's visible AI mark +
SynthID; the bytes are returned as generated, the gateway never strips it.
The native format is JPEG regardless of the rendition codec requested —
`png`/`webp` re-encode the JPEG-native rendition.

Conversational editing ("modify this image") works in the UI through
server-side conversation state — the follow-up request carries a
conversation/candidate reference at `inner[71]`, no image re-upload. This
bridge is stateless (multi-turn flattening, see Caveats), so it cannot
resume conversations; image editing is a separate future round.

## Transport

Like chatgpt-web, the provider speaks plain HTTP through an injectable
`fetch`, and two transports exist:

- **Resident Chrome (default when the login profile exists)** — a
  Playwright-driven Chrome parked on `gemini.google.com/app`, riding the
  **native login** from `.gemini-web-profile`: real TLS, real cookies, and
  credential renewal (PSIDTS) handled by the browser's device-bound channel —
  verified working after 6+ idle hours.
- **Plain Node fetch (pasted sessions, or `GEMINI_WEB_TRANSPORT=node`)** —
  the provider carries the captured cookie header itself. This works only
  within the `__Secure-1PSIDTS` validity window (~30 minutes after capture):
  Google's Device Bound Session Credentials bind the session to the device,
  so `accounts.google.com/RotateCookies` refuses (401) to re-mint a PSIDTS
  for a cookie jar copied out of the browser. Treat the node transport as a
  short-lived experiment path; the login profile is the durable session.

The browser **cannot** be seeded from captured cookies: Google's Device
Bound Session Credentials reject sessions copied into a different Chromium
profile — the page serves its signed-out variant (no SNlM0e). Only a
profile that logged in natively serves the signed-in app.

| Variable | Meaning |
| --- | --- |
| `GEMINI_WEB_SESSION` | session JSON (or raw `Cookie:` header) — the token file fills this |
| `GEMINI_WEB_BASE_URL` | override `https://gemini.google.com` |
| `GEMINI_WEB_TRANSPORT=node` | plain Node fetch instead of the resident browser |
| `GEMINI_WEB_HEADLESS=false` | show the resident browser window (hidden by default) |
| `GEMINI_WEB_PROFILE_DIR` | login profile directory (default `.gemini-web-profile`) |
| `GEMINI_BROWSER_PATH` | Chrome/Chromium binary (falls back to `CHATGPT_BROWSER_PATH` → `QWEN_BROWSER_PATH` → system Chrome → Playwright cache) |

## Caveats

- **One message per request.** StreamGenerate accepts a single message per
  call (the conversation lives server-side), so multi-turn conversations are
  flattened into one `[System]/[User]/[Assistant]` transcript prompt — the
  same approach as the Qwen Web bridge, validated there to preserve
  multi-turn accuracy.
- **Temporary chats.** Requests set the temporary-chat flag so the bridge's
  throwaway conversations do not clutter your Gemini history.
- **Quota.** The web quota (per model/window) applies;
  `USAGE_LIMIT_EXCEEDED` surfaces as an honest usage-limit error (HTTP 500 on
  the non-streaming surface, an in-band SSE error frame once a stream is
  committed — never a 429), `IP_TEMPORARILY_BLOCKED` as a blocked error.
- **Protocol churn.** Google rotates its internal endpoints (the frontend
  itself no longer calls `StreamGenerate` — see
  `docs/GEMINI-WEB-RESEARCH.md`). The protocol constants live in one place
  for quick patching; verified live 2026-09-24.
- **Device-bound sessions.** Google binds browser sessions to the device
  (DBSC): captured cookies work over plain HTTP only inside the PSIDTS
  window, cannot be rotated remotely (401), and never work seeded into
  another Chromium profile. Keep the `.gemini-web-profile` that captured the
  login — it is the durable session; re-run the capture if it is ever
  deleted or Google invalidates the device.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `web session has expired` | re-run `npm run setup gemini-web` |
| `refused the request … IP` | Google's abuse layer dislikes the IP; switch network or wait |
| `usage limit reached` | the account quota; wait for the window or switch models |
| login lands in a loop | delete `.gemini-web-profile/`, retry on the fresh profile |
| resident window needed (solve a check by hand) | `GEMINI_WEB_HEADLESS=false` |
| `Gemini web answered without generating an image` | the turn came back text-only; rephrase to explicitly request an image (e.g. start with "Generate an image of …") and avoid follow-up-style phrasing |
| `Gemini web image download failed at hop …` | the byte walk cannot run on `GEMINI_WEB_TRANSPORT=node` — Google's edge 403s non-Chrome fetches on the image hosts; use the resident browser (default when the login profile exists) |
| 400 `invalid_request` naming `response_format` / `size` / `quality` / `output_format` on an image call | by design — see the [Image generation](#image-generation) param table (`b64_json` only; aspect goes in the prompt; no quality/format knobs beyond jpeg/png/webp) |
| 400 `Unknown model … for Gemini web image generation` | the only image id is `gemini-web/nano-banana` — un-curated ids under the prefix are rejected instead of silently generating on the default tier |

Implementation: `packages/core/src/gemini-web-provider.ts` (protocol),
`packages/server/src/gemini-web-agent.ts` (resident browser),
`packages/server/src/gemini-web-login.ts` (capture). Protocol details and
references: `docs/GEMINI-WEB-RESEARCH.md` (internal, not on the site).
