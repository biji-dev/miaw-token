# Gemini Web Bridge

The `gemini-web` provider bridges **gemini.google.com** (the Gemini web app)
into miaw-token natively — no sidecar, no API key, no billing. It rides on a
logged-in Google browser session, exactly like the
[ChatGPT Web bridge](/chatgpt-web) and [Qwen Web bridge](/qwen-web), and
serves the account's Gemini models (including Pro-tier models on AI
Pro/Ultimate subscriptions) through `/v1/chat/completions`,
`/v1/messages`, and the unified `/v1/ai` API with streaming and thinking
output.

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

Implementation: `packages/core/src/gemini-web-provider.ts` (protocol),
`packages/server/src/gemini-web-agent.ts` (resident browser),
`packages/server/src/gemini-web-login.ts` (capture). Protocol details and
references: `docs/GEMINI-WEB-RESEARCH.md` (internal, not on the site).
