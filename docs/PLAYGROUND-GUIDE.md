# Model Comparison Playground

The playground is a built-in chat UI for trying the models your gateway serves: type **one prompt**, pick any number of models — across OpenAI, Claude, Z.AI, Codex, and the chat.z.ai web bridge — and every selected model answers **in parallel**, side by side, each column showing its own response, wall-clock time, output tokens, and tokens/second.

It is intentionally simpler than Open WebUI: no accounts, no server-side state, one purpose — comparing what your installed models actually return.

## Open it

```bash
npm run playground:build    # build the app (static output, not committed)
npm run dev                 # start the gateway
```

Then open <http://127.0.0.1:3000/playground>. Like the docs sites, the build is optional at runtime — without it the page explains how to generate it.

For UI development with hot reload (Vite dev server on port 5173, proxying API calls to the gateway on 3000):

```bash
npm run dev                 # terminal 1: the gateway
npm run playground:dev      # terminal 2: the playground dev server
```

## Using it

1. **Pick models in the sidebar** — grouped by collapsible provider sections, each with an auth/billing badge (`OAuth · subs`, `API · metered`, `API · plan`, `CLI · subs`, `Web · session`, `OAuth/API · subs/PAYG` on the dual-credential Claude surface). The catalog refreshes from each provider that can list models when the gateway starts (and every minute after), so new upstream releases appear without code changes; the static registry remains the offline fallback. Filters narrow by kind (Chat vs Image vs Audio — the third chip appears once TTS/ASR statics exist), transport (Real API vs Web bridge), billing (Subs / Metered — dual surfaces answer to both), and provider, and **All** selects exactly what is visible. Providers without a credential live in the **Not connected** section with a Connect shortcut. Selections and collapsed sections are remembered across reloads.
2. **Type a prompt** in the composer (Enter to run, Shift+Enter for a newline) and hit **Run**. The same prompt is dispatched to every selected model at the same moment, so the timing comparison is fair. The **Parameters** toggle opens a params row with Temperature and Max-tokens inputs (blank = provider default) and, when at least one selected model is served by a provider that maps the reasoning-effort knob (`deepseek/`, `kimi/`, `nim/` prefixes), an **Effort** select (Auto/Minimal/Low/Medium/High/Max). Auto and blank inputs send nothing; a chosen level flows into `/v1/ai/generate` as `reasoningEffort` on exactly the supporting models — the others never carry the field (see [AI-API: Reasoning effort](/ai-api#reasoning-effort) for each provider's mapping).
3. **Compare** — one column per model with markdown-rendered answers and a metrics footer: total time, output tokens, and tokens/sec (from the gateway's usage reporting), plus a per-column copy button.
4. **Follow up** — each model keeps its own thread (its earlier answers are included as context on the next turn). **New comparison** resets everything.
5. **Failures are per column** — a model that errors (missing credential, revoked token, rate limit) shows its message with a retry button and never blocks the others. A summary strip under the grid names the fastest successful run.

Timing is measured in the browser around `POST /v1/ai/generate`, which streams SSE incrementally — answers render token-by-token as the provider produces them.

## No login — unless the gateway has one

The playground has no accounts. When `AGGREGATOR_API_KEYS` is empty (pure local use) everything just works. When the gateway requires a key, the playground shows a small banner asking for it once; the value is stored in the browser's localStorage and sent as `Authorization: Bearer`.

## Getting credentials: the Connectors screen

The **Connect providers** button (top right, with a badge counting enabled providers that lack a credential) opens the **Connectors** screen — a full-screen settings page (the chat stays alive underneath; Esc or browser-back closes it) that is the browser equivalent of `npm run setup`:

- **Left — one big card per provider** (Z.AI, OpenAI, DeepSeek, …): logo, a `connected/enabled` count, and the connection types it offers (API · Plan · Web). Providers with a missing credential sort to the top. No search or filters — 17 unique provider names don't need them. The pinned **All services** card above them opens an aggregate index of every surface (see below).
- **Right — every connection surface the provider offers**, one compact card each (e.g. Z.AI's Coding Plan, Web chat, and PAYG image API): status dot, a one-line summary + model count, and a lean action row — masked key input (its placeholder shows the current state, e.g. `***abcd · from .env — paste to replace`) with copy-env and show/hide icons, OAuth **Sign in** or the CLI command for Codex-style external auth, a short **Get key ↗** console link, **Guide ↗**, a live **Test**, and the runtime **enable toggle**.

**All services view** — every surface across all providers, grouped by provider in a 2-column grid of full config cards: the same card as the provider detail (key input with masked current state, OAuth sign-in, Get key/Guide links, live Test, enable toggle) minus the one-line description — the card title jumps to the provider detail. A scoped filter bar offers three orthogonal axes — **Connection** (All / Connected / No key), **Status** (All / Active / Off), **Type** (All / API / Plan / Web / Compat), each with counts — plus a name/env search; filters combine and reset when the view closes.

The runtime toggle switches a surface off without a gateway restart: its models disappear from `/v1/models` and its calls answer `409 provider_disabled`. Overrides persist in `~/.miaw-token/provider-state.json` (`MIAW_PROVIDER_STATE_PATH` overrides the location); **reset** clears them. A surface opted out of construction via `ENABLE_*_PROVIDER=false` says so and shows the flag instead of a fake toggle — runtime enables cannot resurrect an unconstructed provider.

| Provider | In the detail | Detail guide |
| --- | --- | --- |
| **Claude / Anthropic** | Dual-credential surface: **Sign in** (tokens land in `~/.miaw-token/claude-oauth.json` and refresh automatically) **or** paste a console API key into the key form — a saved key takes over billing until removed | [CLAUDE-OAUTH-GUIDE.md](CLAUDE-OAUTH-GUIDE.md) |
| **ChatGPT subscription** | **Sign in** — same mechanism against `auth.openai.com`, stored in `~/.miaw-token/openai-subscription.json` | [OPENAI-CHATGPT-SUBSCRIPTION-GUIDE.md](OPENAI-CHATGPT-SUBSCRIPTION-GUIDE.md) |
| **Z.AI GLM Coding Plan** | Paste the key from [z.ai/manage-apikey/apikey-list](https://z.ai/manage-apikey/apikey-list) into the key form — takes effect immediately, no restart needed | [ZAI-SUBSCRIPTION-GUIDE.md](ZAI-SUBSCRIPTION-GUIDE.md) |
| **OpenAI API** | Paste a [platform.openai.com](https://platform.openai.com/api-keys) key into the key form | [keys-and-tokens.md](keys-and-tokens.md) |
| **Codex CLI** | No token to paste — run `codex login` in a terminal; the gateway reuses the CLI's own credentials | [CODEX-SUBSCRIPTION-GUIDE.md](CODEX-SUBSCRIPTION-GUIDE.md) |
| **Z.AI web chat** | Needs the local GLM-Free-API sidecar plus your chat.z.ai session — `npm run setup zai-web` sets both up | [ZAI-WEB-GUIDE.md](ZAI-WEB-GUIDE.md) |

Keys pasted into the screen are set through `PUT /v1/ai/credentials/:provider`; the header states whether they persist — encrypted on disk when `MIAW_CREDENTIALS_DB_PASSPHRASE` is configured, or memory-only until restart otherwise. The sidebar's per-provider **Connect →** shortcut and `?connect=<connector>` URLs deep-link straight to the owning provider's card.

For the full credential map — including the setup CLI, which covers the same ground from the terminal — see [keys-and-tokens.md](keys-and-tokens.md).

## Under the hood

- `packages/playground` — a private `@miaw-token/playground` workspace: React 19 + Vite + Tailwind, built to static files and served by the gateway at `/playground` (same arrangement as the VitePress docs at `/docs`).
- The UI talks to the existing unified API only: `GET /v1/ai/providers` (now carrying `kind`, `enableEnvVar`, `enabledOverridden`) and `GET /v1/ai/credentials` for status, `POST /v1/ai/generate` for runs, `POST /v1/ai/providers/:provider/browser-login` for OAuth triggers, `PUT/DELETE /v1/ai/credentials/:provider` for keys, and `PUT/DELETE /v1/ai/providers/:provider/enabled` for the runtime toggle.
- Client-measured timing wraps each generate call; retry re-sends the same per-model thread.

Next: [setup-and-testing.md](setup-and-testing.md) for the CLI-driven setup walkthrough, or [AI-API.md](AI-API.md) for the unified API the playground is built on.
