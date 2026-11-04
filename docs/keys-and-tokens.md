# Keys & Tokens Setup

Everything miaw-token needs to run: one gateway key for clients, plus at least one provider credential. This page is the map — for each credential you need, where to get it and the one command that sets it up.

The interactive helper does most of this for you:

```bash
npm run setup              # guided wizard: gateway key + every provider (skippable)
npm run setup:status       # non-interactive report of what is configured
npm run setup claude       # or: chatgpt, zai, zai-web, openai, codex
```

The wizard writes credentials and enable flags into `.env` (or the provider's own credential store) and never prints token values in full.

Prefer clicking to typing? The **Connect providers** panel in the [playground](PLAYGROUND-GUIDE.md) offers the same triggers in the browser: OAuth sign-in buttons for Claude and the ChatGPT subscription, key forms for OpenAI and Z.AI, and live masked status for every provider.

## Gateway key (required)

`AGGREGATOR_API_KEYS` is the key clients present to *your* gateway — it is not a provider credential. When it is empty the gateway allows all requests, so set it for anything beyond local experimentation.

- **Get it:** nothing to sign up for — it is a random string you own.
- **CLI:** `npm run setup` generates one (`miaw-…`) and writes it to `.env` if missing.
- **Manual:** pick any string, e.g. `AGGREGATOR_API_KEYS=dev-local-key` in `.env`. Multiple keys are comma-separated.

Clients send it as `Authorization: Bearer <key>` (or `x-api-key` for Anthropic-style clients).

## Claude / Anthropic

miaw-token prefers a Claude OAuth session over an API key; either unlocks Claude models through `/v1/messages`. Both paths are first-class: OAuth rides your Claude subscription quota, a console key bills pay-as-you-go.

| Credential | Where it comes from |
| --- | --- |
| Key saved in the Connect screen | Paste into Connectors → Claude (runtime store) — wins over everything until removed |
| Claude OAuth session | Browser sign-in (`npm run setup claude`) or an existing Claude Code login |
| `ANTHROPIC_AUTH_TOKEN` | A pasted OAuth token — works, but expires and must be replaced manually |
| `ANTHROPIC_API_KEY` | [console.anthropic.com](https://console.anthropic.com) → API Keys (pay-per-token) — the fallback tier |

**Recommended — browser sign-in:**

```bash
npm run setup claude      # choose "Browser sign-in"
```

This runs an Anthropic OAuth (PKCE) flow in your browser and stores tokens in `~/.miaw-token/claude-oauth.json`, refreshed automatically. Your Claude Code keychain entry is never touched.

**Already use Claude Code?** Nothing to do — miaw-token reads Claude Code's stored credentials (macOS Keychain or `~/.claude/.credentials.json`) automatically. The CLI can also run `claude auth login` for you.

**Pay-as-you-go instead?** Create a key at [console.anthropic.com/settings/keys](https://console.anthropic.com/settings/keys) and paste it into the Connect screen's key form (takes over until removed), or set `ANTHROPIC_API_KEY` in `.env` (used only when no OAuth credential resolves).

Resolution order and deep detail: [CLAUDE-OAUTH-GUIDE.md](CLAUDE-OAUTH-GUIDE.md).

## ChatGPT subscription (Codex backend)

Routes requests through your ChatGPT subscription instead of pay-per-token API billing. No API key involved — a browser OAuth sign-in:

```bash
npm run setup chatgpt     # same flow as npm run auth:openai-subscription
```

- Opens `auth.openai.com` in your browser and starts a local callback server.
- Saves credentials to `~/.miaw-token/openai-subscription.json` (tokens never printed).
- Sets `ENABLE_OPENAI_SUBSCRIPTION_PROVIDER=true` in `.env`.

Detail: [OPENAI-CHATGPT-SUBSCRIPTION-GUIDE.md](OPENAI-CHATGPT-SUBSCRIPTION-GUIDE.md).

## Z.AI GLM Coding Plan API key

The Coding Plan key routes GLM model usage through your plan quota (Lite/Pro/Max) instead of pay-as-you-go billing.

1. Subscribe to a GLM Coding Plan at [z.ai/subscribe](https://z.ai/subscribe) — plans and limits: [docs.z.ai/devpack/quick-start](https://docs.z.ai/devpack/quick-start).
2. Create a **Coding Plan API key** at [z.ai/manage-apikey/apikey-list](https://z.ai/manage-apikey/apikey-list).
3. Give it to miaw-token:

```bash
npm run setup zai         # explains the steps, opens the console, asks for the key
```

or manually in `.env`:

```ini
ZAI_SUBSCRIPTION_API_KEY=<your key>
ENABLE_ZAI_SUBSCRIPTION_PROVIDER=true
```

Detail: [ZAI-SUBSCRIPTION-GUIDE.md](ZAI-SUBSCRIPTION-GUIDE.md).

## Z.AI web chat session (sidecar)

Uses your logged-in [chat.z.ai](https://chat.z.ai) session through a local [GLM-Free-API](https://github.com/izaart95-jpg/GLM-Free-API) sidecar — no Coding Plan needed. Usage counts against your chat subscription limits.

Two things are required:

- **Your chat.z.ai session token** (a JWT stored in the browser's Local Storage). `npm run setup zai-web` can extract it automatically from installed browsers via `scripts/extract-zai-web-token.py` (needs `python3`), writing a ready-to-use `.zai-web-token.env`. Manual route: chat.z.ai → DevTools → Application → Local Storage → copy the `token` key.
- **The sidecar**, which holds the token and speaks the web protocol (signatures, captcha). Run it with `ZAI_TOKEN=<session token>` and an `AUTH_TOKEN` you choose; the wizard prompts for that same value and writes it as `ZAI_WEB_API_KEY` plus `ENABLE_ZAI_WEB_PROVIDER=true`.

Detail: [ZAI-WEB-GUIDE.md](ZAI-WEB-GUIDE.md).

## Official OpenAI API key (optional)

Only needed if you want pay-per-token OpenAI billing — the ChatGPT subscription sign-in above already covers chat models.

- **Get it:** [platform.openai.com/api-keys](https://platform.openai.com/api-keys).
- **CLI:** `npm run setup openai` (masked paste).
- **Manual:** `OPENAI_API_KEY=sk-...` in `.env`.

## Codex CLI (optional)

miaw-token can shell out to a local Codex CLI; authentication stays inside the CLI:

```bash
npm run setup codex       # detects the CLI, offers codex login, sets ENABLE_CODEX_PROVIDER=true
```

Detail: [CODEX-SUBSCRIPTION-GUIDE.md](CODEX-SUBSCRIPTION-GUIDE.md).

## MiniMax Token Plan subscription key (optional)

The Token Plan routes MiniMax model usage through your flat-fee subscription (Plus $22 / Max $55 / Ultra $132 per month; 5-hour rolling + weekly quota windows) instead of pay-as-you-go billing — including `MiniMax-M3.1-Flash` (originally the Token-Plan-only `-Preview` id; since the 2026-11-04 upstream rename it lists on both plans' catalogs).

1. Subscribe at [platform.minimax.io](https://platform.minimax.io/subscribe/token-plan) and get a seat.
2. Copy the **Subscription Key** (prefix `sk-cp-`) from [Account → Billing → Token Plan](https://platform.minimax.io/user-center/payment/token-plan) — NOT the user-center PAYG API Key, and the two are not interchangeable.
3. Give it to miaw-token:

```bash
npm run setup minimax-token-plan   # explains the steps, opens the console, asks for the key
```

or manually in `.env`:

```ini
MINIMAX_TOKEN_PLAN_API_KEY=<your subscription key>
ENABLE_MINIMAX_TOKEN_PLAN_PROVIDER=true
```

Detail: the Token Plan section of [MINIMAX-GUIDE.md](MINIMAX-GUIDE.md).

## Web-chat bridges (optional, no API keys)

Ten providers bridge provider web chats natively — no sidecar except zai-web's, no API keys; usage counts against the web account's own quota (qoder-web takes a PAT instead of a browser login). Each captures a logged-in browser session via its setup flow:

| Provider | Session source | Setup |
| --- | --- | --- |
| Qwen Web (`qwen-web`) | chat.qwen.ai session token (JWT, ~30 days) | `npm run setup qwen-web` (browser-token extraction) |
| ChatGPT Web (`chatgpt-web`) | chatgpt.com subscription session — the extractor jar (bearer + cookies + bx headers) is the primary capture since 2026-10-24; resident-Chrome browser capture is the fallback | `npm run setup chatgpt-web` |
| Gemini Web (`gemini-web`) | gemini.google.com Google session (headful browser login capture) | `npm run setup gemini-web` |
| QwenCloud Web (`qwencloud-web`) | qwencloud.com /try-ai session (browser login capture) | `npm run setup qwencloud-web` |
| DeepSeek Web (`deepseek-web`) | chat.deepseek.com free web chat userToken (browser login capture; local proof-of-work) | `npm run setup deepseek-web` |
| Grok Web (`grok-web`) | grok.com free web chat session blob (browser login capture; resident Chrome speaks the WebSocket gateway) | `npm run setup grok-web` |
| Kimi Web (`kimi-web`) | kimi.com free web chat session blob — refresh JWT + device id (browser login capture; the Connect-protocol bridge auto-exchanges tokens) | `npm run setup kimi-web` |
| MiMo Web (`mimo-web`) | MiMo AI Studio free web chat session blob — SSO cookie trio + Xiaomi passport (browser login capture; the SSE bridge re-mints the short-lived serviceToken on 401) | `npm run setup mimo-web` |
| MiniMax Web (`minimax-web`) | MiniMax Agent free web chat session blob — JWT pair + fingerprint (browser login capture; the signed-fingerprint bridge auto-renews the tokens on 401) | `npm run setup minimax-web` |
| Qoder Client (`qoder-web`) | Qoder PAT (pt-…) — no browser login: the COSY bridge exchanges it for a short-lived job token automatically (`QODER_WEB_PAT`, falls back to `QODER_API_KEY`) | `npm run setup qoder-web` |

Details: [QWEN-WEB-GUIDE.md](QWEN-WEB-GUIDE.md), [CHATGPT-WEB-GUIDE.md](CHATGPT-WEB-GUIDE.md), [GEMINI-WEB-GUIDE.md](GEMINI-WEB-GUIDE.md), [QWENCLOUD-WEB-GUIDE.md](QWENCLOUD-WEB-GUIDE.md), [DEEPSEEK-WEB-GUIDE.md](DEEPSEEK-WEB-GUIDE.md), [GROK-WEB-GUIDE.md](GROK-WEB-GUIDE.md), [KIMI-WEB-GUIDE.md](KIMI-WEB-GUIDE.md), [MIMO-WEB-GUIDE.md](MIMO-WEB-GUIDE.md), [MINIMAX-WEB-GUIDE.md](MINIMAX-WEB-GUIDE.md), [QODER-WEB-GUIDE.md](QODER-WEB-GUIDE.md). The QwenCloud official API also has its own key flow: [QWENCLOUD-GUIDE.md](QWENCLOUD-GUIDE.md) (`npm run setup qwencloud`), as do DeepSeek: [DEEPSEEK-GUIDE.md](DEEPSEEK-GUIDE.md) (`npm run setup deepseek`), Xiaomi MiMo: [MIMO-GUIDE.md](MIMO-GUIDE.md) (`npm run setup mimo`), MiniMax: [MINIMAX-GUIDE.md](MINIMAX-GUIDE.md) (`npm run setup minimax` for the PAYG API Key, `npm run setup minimax-token-plan` for the Token Plan Subscription Key below) and Qoder: [QODER-GUIDE.md](QODER-GUIDE.md) (`npm run setup qoder` for the Forward-API PAT — the same PAT feeds both Qoder connectors).

## Where credentials live

| Credential | Storage |
| --- | --- |
| Gateway key | `.env` (`AGGREGATOR_API_KEYS`) |
| `OPENAI_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY`, `ZAI_*` | `.env` |
| Claude OAuth (browser sign-in) | `~/.miaw-token/claude-oauth.json` (mode 0600, auto-refreshed) |
| Claude Code session | macOS Keychain / `~/.claude/.credentials.json` (read-only reuse) |
| ChatGPT subscription | `~/.miaw-token/openai-subscription.json` (mode 0600, auto-refreshed) |
| chat.z.ai session token | `.zai-web-token.env` (mode 0600) → passed to the sidecar as `ZAI_TOKEN` |
| Qwen web session token | `.qwen-web-token.env` (mode 0600) |
| ChatGPT web session | `.chatgpt-web-token.env` (mode 0600) + `.chatgpt-web-profile/` (resident browser) |
| Gemini web session | `.gemini-web-token.env` (mode 0600) + `.gemini-web-profile/` (resident browser) |
| QwenCloud web session | `.qwencloud-web-token.env` (mode 0600) + `.qwencloud-web-profile/` |
| DeepSeek web session | `.deepseek-web-token.env` (mode 0600) + `.deepseek-web-profile/` (login profile) |
| Grok web session | `.grok-web-token.env` (mode 0600, the durable credential) + `.grok-web-profile/` (resident browser; sso cookies re-seed from the blob each launch) |
| Kimi web session | `.kimi-web-token.env` (mode 0600, refresh + access JWTs + device id) + `.kimi-web-profile/` (login profile; refresh-minted access tokens are written back) |
| MiMo web session | `.mimo-web-token.env` (mode 0600, cookie trio + Xiaomi passport) + `.mimo-web-profile/` (login profile; minted sessions are written back) |
| MiniMax web session | `.minimax-web-token.env` (mode 0600, JWT pair + fingerprint) + `.minimax-web-profile/` (login profile; renewed tokens are written back) |
| Qoder PAT | `.env` (`QODER_API_KEY` for the Forward API, `QODER_WEB_PAT` for the client bridge — one pt-… minted at qoder.com/account/integrations can feed both; job tokens stay in-memory, never persisted) |
| QwenCloud API key | `.env` (`QWENCLOUD_API_KEY`) — PAYG `sk-ws-…` since 2026-10-24 (the Token Plan lapsed 2026-10-22; the `sk-sp-…` routing lane stays code-supported for when a plan returns) |
| DeepSeek API key | `.env` (`DEEPSEEK_API_KEY`) |
| MiMo API key | `.env` (`MIMO_API_KEY`) |
| Pay-per-token API keys — `OPENROUTER_API_KEY`, `XAI_API_KEY`, `KIMI_API_KEY`, `HUNYUAN_API_KEY`, `MINIMAX_API_KEY`, `MINIMAX_TOKEN_PLAN_API_KEY` (the MiniMax Token Plan **Subscription Key** from Billing → Token Plan — flat fee, not pay-per-token), `MISTRAL_API_KEY`, `NVIDIA_API_KEY`, `PERPLEXITY_API_KEY`, `COHERE_API_KEY` (dashboard.cohere.com → API keys — the connector shipped hermetic-first 2026-10-26; live pins pending a funded key), `GEMINI_API_KEY` (aistudio.google.com → API key — the direct Gemini connector: images + TTS), OpenAI-compatible endpoint keys (`OPENAI_COMPATIBLE_API_KEY`, or per-endpoint vars like `GROQ_API_KEY` named in `.miaw/openai-compatible.json`) | `.env` (or `npm run setup <provider>`) |
| Runtime API-set credentials | encrypted SQLite (`MIAW_CREDENTIALS_DB_*`) when configured |

The native `/anthropic` surfaces (deepseek, kimi, minimax — `/v1/messages` routing) authenticate with each provider's existing pay-per-token API key; the optional `*_ANTHROPIC_BASE_URL` vars override endpoints only, never credentials.

## Security notes

- Never commit `.env`, OAuth tokens, or credential files; all files the CLI writes are mode 0600 and masked in output.
- OAuth subscription paths (Claude, ChatGPT, zai-web) are for local single-user use only — see each provider guide's boundary section.
- Rotate any key you suspect leaked: regenerate at the provider console, re-run the matching `npm run setup <provider>`, and restart the gateway.

Next: verify everything with `npm run setup:status`, then follow [setup-and-testing.md](setup-and-testing.md) to start the gateway and send test requests.
