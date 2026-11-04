# Configuration

miaw-token is configured through environment variables. On startup the server walks up from its working directory to find the nearest `.env` file and loads it, so you can keep configuration at the repository root.

Start from the template:

```bash
cp .env.example .env
```

## Server & network

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3000` | Gateway listen port. |
| `HOST` | `127.0.0.1` | Gateway bind address. Keep it local unless you deliberately expose the gateway. |

## Gateway authentication

| Variable | Default | Description |
| --- | --- | --- |
| `AGGREGATOR_API_KEYS` | _(unset)_ | CSV of accepted gateway keys. Consuming apps send one of them as `Authorization: Bearer <key>` or `x-api-key: <key>`. **Empty or unset means allow all requests** — fine for local use, never for an exposed deployment. |

The key check is pluggable: the server ships a local API-key authenticator and a JWT authenticator built on `jose`; embedders can supply their own through the library APIs.

## Official provider API keys

| Variable | Description |
| --- | --- |
| `OPENAI_API_KEY` | Official OpenAI platform key for chat, responses, and image endpoints. |
| `ANTHROPIC_AUTH_TOKEN` | Claude OAuth bearer token — the **preferred** Anthropic credential when set. |
| `ANTHROPIC_API_KEY` | Official Anthropic console key (pay-as-you-go) — used when no OAuth credential is available. |

For Anthropic, resolution order is: a key saved in the playground Connect screen (runtime store; wins until removed) → `ANTHROPIC_AUTH_TOKEN` → Claude Code login credentials (macOS Keychain on darwin, `~/.claude/.credentials.json` elsewhere, with automatic token refresh) → Miaw Token's own Claude OAuth session (`~/.miaw-token/claude-oauth.json`) → `ANTHROPIC_API_KEY`. See the [Claude credentials guide](/claude-oauth).

## Subscription providers

Optional providers are **enabled by default** — set a flag to `false` to turn one off. Until a credential is configured they simply answer "no credential configured". Subscription-backed paths rely on personal account credentials and are intended for **single-user local use** — not hosted multi-tenant deployments.

| Variable | Companion settings | Description |
| --- | --- | --- |
| `ENABLE_OPENAI_SUBSCRIPTION_PROVIDER` | `ENABLE_OPENAI_SUBSCRIPTION_IMAGE_PROVIDER` (experimental images; still opt-in) | Routes requests through your ChatGPT/Codex subscription using local OAuth credentials. See the [ChatGPT subscription guide](/openai-chatgpt-subscription). |
| `ENABLE_CODEX_PROVIDER` | — | Fallback routing through the locally installed Codex CLI, which owns auth and request execution. See the [Codex CLI guide](/codex-subscription). |
| `ENABLE_ZAI_PROVIDER` | `ZAI_API_KEY`, `ZAI_API_BASE_URL` | Z.AI PAYG open-platform connector (console API key) — image generation on api.z.ai: glm-image + cogview-4, quality-real, 30-day URLs. See the [Z.AI API guide](/zai-api). |
| `ENABLE_ZAI_SUBSCRIPTION_PROVIDER` | `ZAI_SUBSCRIPTION_API_KEY` | Z.AI GLM Coding Plan usage on both OpenAI- and Anthropic-compatible endpoints. See the [Z.AI subscription guide](/zai-subscription). |
| `ENABLE_ZAI_WEB_PROVIDER` | `ZAI_WEB_BASE_URL`, `ZAI_WEB_API_KEY` | Bridges the Z.AI web chat through a local GLM-Free-API sidecar holding your logged-in chat.z.ai session; models auto-sync from the sidecar catalog. `ZAI_WEB_API_KEY` is the sidecar's `AUTH_TOKEN`, not a Z.AI key. See the [Z.AI web guide](/zai-web). |
| `ENABLE_QWEN_WEB_PROVIDER` | `QWEN_WEB_TOKEN`, `QWEN_WEB_BASE_URL` | Bridges chat.qwen.ai natively (no sidecar); anti-bot clearance is harvested from a local Chromium. See the [Qwen web guide](/qwen-web). |
| `ENABLE_CHATGPT_WEB_PROVIDER` | `CHATGPT_WEB_SESSION`, `CHATGPT_WEB_BASE_URL`, `CHATGPT_WEB_TRANSPORT`, `CHATGPT_WEB_HEADLESS` | Bridges chatgpt.com (subscription) natively through a resident Chrome on a persistent login profile. See the [ChatGPT web guide](/chatgpt-web). |
| `ENABLE_GEMINI_WEB_PROVIDER` | `GEMINI_WEB_SESSION`, `GEMINI_WEB_BASE_URL`, `GEMINI_WEB_TRANSPORT`, `GEMINI_WEB_HEADLESS` | Bridges gemini.google.com natively; resident Chrome on the login profile, or plain-Node fetch for pasted sessions (PSIDTS auto-rotation). See the [Gemini web guide](/gemini-web). |
| `ENABLE_QWENCLOUD_PROVIDER` | `QWENCLOUD_API_KEY`, `QWENCLOUD_BASE_URL`, `QWENCLOUD_ANTHROPIC_BASE_URL` | Official QwenCloud API; sk-… pay-as-you-go and sk-sp-… Token Plan keys route to their own endpoints. See the [QwenCloud guide](/qwencloud). |
| `ENABLE_QWENCLOUD_WEB_PROVIDER` | `QWENCLOUD_WEB_SESSION`, `QWENCLOUD_WEB_BASE_URL` | Bridges the qwencloud.com /try-ai web chat natively. See the [QwenCloud web guide](/qwencloud-web). |
| `ENABLE_DEEPSEEK_PROVIDER` | `DEEPSEEK_API_KEY`, `DEEPSEEK_BASE_URL`, `DEEPSEEK_ANTHROPIC_BASE_URL` | Official DeepSeek API (pay-as-you-go; balance required); `/v1/messages` served natively from DeepSeek's `/anthropic` endpoint. See the [DeepSeek guide](/deepseek). |
| `ENABLE_DEEPSEEK_WEB_PROVIDER` | `DEEPSEEK_WEB_TOKEN`, `DEEPSEEK_WEB_BASE_URL`, `DEEPSEEK_WEB_TRANSPORT` | Bridges the free chat.deepseek.com web chat natively (login capture; local Baxia proof-of-work). See the [DeepSeek Web guide](/deepseek-web). |
| `ENABLE_MIMO_PROVIDER` | `MIMO_API_KEY`, `MIMO_BASE_URL` | Official Xiaomi MiMo API (pay-as-you-go; V2.6 ids only — V2.5 is offline soon). See the [MiMo guide](/mimo). |
| `ENABLE_MIMO_WEB_PROVIDER` | `MIMO_WEB_TOKEN`, `MIMO_WEB_SESSION`, `MIMO_WEB_BASE_URL` | Bridges the free MiMo AI Studio web chat natively over plain JSON + named SSE events (login capture; the short-lived serviceToken is re-minted from the Xiaomi passport on 401 and written back). See the [MiMo Web guide](/mimo-web). |
| `ENABLE_OPENROUTER_PROVIDER` | `OPENROUTER_API_KEY`, `OPENROUTER_BASE_URL` | Official OpenRouter aggregator API (usage-based credits; 500+ models incl. free variants). See the [OpenRouter guide](/openrouter). |
| `ENABLE_GROK_PROVIDER` | `XAI_API_KEY`, `GROK_BASE_URL` | Official xAI Grok API (pay-per-token; no free tier). See the [Grok guide](/grok). |
| `ENABLE_GROK_WEB_PROVIDER` | `GROK_WEB_SESSION`, `GROK_WEB_BASE_URL`, `GROK_WEB_TRANSPORT`, `GROK_WEB_HEADLESS` | Bridges the free grok.com web chat through a resident Chrome speaking the WebSocket gateway (login capture; tier-honest mode list). See the [Grok Web guide](/grok-web). |
| `ENABLE_KIMI_PROVIDER` | `KIMI_API_KEY`, `KIMI_BASE_URL`, `KIMI_ANTHROPIC_BASE_URL` | Official Moonshot Kimi API (pay-per-token; kimi-k3 needs a $1 minimum top-up); `/v1/messages` served natively from Moonshot's `/anthropic` endpoint (CN twin derives from `KIMI_BASE_URL`). See the [Kimi guide](/kimi). |
| `ENABLE_KIMI_WEB_PROVIDER` | `KIMI_WEB_TOKEN`, `KIMI_WEB_BASE_URL`, `KIMI_WEB_TRANSPORT` | Bridges the free kimi.com web chat natively over its Connect protocol (login capture; refresh token auto-exchanged for access tokens). See the [Kimi Web guide](/kimi-web). |
| `ENABLE_HUNYUAN_PROVIDER` | `HUNYUAN_API_KEY`, `HUNYUAN_BASE_URL` | Official Tencent Hunyuan API via the international TokenHub gateway (pay-per-token; models gated behind per-model Online Inference Services). See the [Hunyuan guide](/hunyuan). |
| `ENABLE_MINIMAX_PROVIDER` | `MINIMAX_API_KEY`, `MINIMAX_BASE_URL`, `MINIMAX_ANTHROPIC_BASE_URL` | Official MiniMax PAYG API (M3 flagship; reasoning rides inline `<think>` on chat and shares max_tokens); `/v1/messages` served natively from MiniMax's `/anthropic` endpoint. See the [MiniMax guide](/minimax). |
| `ENABLE_MINIMAX_TOKEN_PLAN_PROVIDER` | `MINIMAX_TOKEN_PLAN_API_KEY`, `MINIMAX_TOKEN_PLAN_BASE_URL`, `MINIMAX_TOKEN_PLAN_ANTHROPIC_BASE_URL`, `MINIMAX_TOKEN_PLAN_REMAINS_URL` | MiniMax Token Plan subscription (flat-fee Plus $22 / Max $55 / Ultra $132; 5-hour rolling + weekly quota windows) on the same `api.minimax.io` bases; carries `MiniMax-M3.1-Flash` (originally the Token-Plan-only `-Preview` id — since the 2026-11-04 rename it lists on both plans' /models); quota windows read from `www.minimax.io/v1/token_plan/remains`. See the [MiniMax guide](/minimax). |
| `ENABLE_MINIMAX_WEB_PROVIDER` | `MINIMAX_WEB_TOKEN`, `MINIMAX_WEB_BASE_URL` | MiniMax Agent free web chat (signed-fingerprint bridge; JWT pair auto-renews on 401). See the [MiniMax Agent web guide](/minimax-web). |
| `ENABLE_MISTRAL_PROVIDER` | `MISTRAL_API_KEY`, `MISTRAL_BASE_URL` | Official Mistral La Plateforme API (pay-as-you-go; Vibe subscription credits spend from the same key). See the [Mistral guide](/mistral). |
| `ENABLE_COHERE_PROVIDER` | `COHERE_API_KEY`, `COHERE_BASE_URL` | Cohere on the OpenAI-compat Chat lane (`api.cohere.com/compatibility/v1`, pay-as-you-go; funded-key verification still pending — the connector shipped hermetic-first). See the [Cohere guide](/cohere). |
| `ENABLE_PERPLEXITY_PROVIDER` | `PERPLEXITY_API_KEY`, `PERPLEXITY_BASE_URL` | Official Perplexity Agent API (Responses protocol; pay-as-you-go). See the [Perplexity guide](/perplexity). |
| `ENABLE_QODER_PROVIDER` | `QODER_API_KEY` | Qoder Forward API (PAT `pt-…`, plan credits; api.qoder.com/v1). See the [Qoder guide](/qoder). |
| `ENABLE_QODER_WEB_PROVIDER` | `QODER_WEB_PAT` (falls back to `QODER_API_KEY`) | qoder-web — the COSY-signed client protocol the Qoder IDE/CLI speak (jobToken exchange, re-auth retry; live-verified statics). See the [Qoder web guide](/qoder-web). |
| `ENABLE_NVIDIA_PROVIDER` | `NVIDIA_API_KEY`, `NVIDIA_BASE_URL` | Official NVIDIA NIM API (Nemotron family; default-on reasoning). See the [NIM guide](/nim). |
| `ENABLE_GEMINI_PROVIDER` | `GEMINI_API_KEY`, `GEMINI_BASE_URL` | Google AI direct connector (aistudio.google.com key) — image generation on the Interactions API: the Nano Banana family, b64 JPEG inline, SynthID-watermarked. See the [Gemini guide](/gemini). |
| `ENABLE_OPENAI_COMPATIBLE_PROVIDER` | `OPENAI_COMPATIBLE_BASE_URL`, `OPENAI_COMPATIBLE_API_KEY`, `OPENAI_COMPATIBLE_ENDPOINTS_FILE`, per-endpoint key vars (e.g. `GROQ_API_KEY`) | Generic OpenAI-compatible endpoints — twelve host presets (Groq, Cerebras, Together, Fireworks, DeepInfra, Novita, SiliconFlow, Chutes, SambaNova, Nebius Token Factory, Baseten, Hyperbolic) or self-hosted vLLM/ollama; single endpoint via env, several via `.miaw/openai-compatible.json`. See the [OpenAI-compatible guide](/openai-compatible). |
| `ENABLE_EXPERIMENTAL_PERSONAL_TOKENS` | — | Opt-in experimental personal token store. Off by default. |

## Credential persistence

Credentials set through the runtime API (`PUT /v1/ai/credentials/:provider`) or the `MiawAI` library can persist to an encrypted SQLite database:

| Variable | Default | Description |
| --- | --- | --- |
| `MIAW_CREDENTIALS_DB_PATH` | `~/.miaw-token/credentials.db` | Location of the credential database file. |
| `MIAW_CREDENTIALS_DB_PASSPHRASE` | _(unset)_ | Passphrase for AES-256-GCM encryption. **Unset means API-set credentials are kept in memory only** and disappear on restart. |

Precedence for lookups is explicit: credentials set through the library/API win over environment variables, which win over OS-level sources (keychain, Claude Code login).

## Checking what the gateway sees

With the gateway running, the masked credentials API shows which providers are configured without exposing secret values, and the provider catalog lists every provider with its enable flag and auth methods. Both are documented in the [REST API reference](http://127.0.0.1:3000/docs/api) — look for the `Credentials & OAuth` and `Unified AI` tags.
