# Provider & Model Coverage Report

> Snapshot date: 2026-10-08 · 28 connectors shipped · roadmap queue fully drained · §4 model-freshness sweep added 2026-10-07 · §3c tools-forwarding row closed 2026-10-08 · Perplexity Agent API connector added 2026-10-08 · /v1/responses streaming+tools closed 2026-10-09 · §3c param-forwarding row closed 2026-10-09 · image-generation campaign queued 2026-10-09 (`docs/IMAGE-GENERATION-ROADMAP.md`) · grok image generation wired + live-verified 2026-10-09 (campaign Phase 1 round 1) · minimax image generation wired + live-verified 2026-10-10 (campaign Phase 1 round 2) · zai-web image generation wired + live-verified 2026-10-10 (campaign Phase 1 round 3 — **Phase 1 complete**) · hunyuan image generation wired + live-verified 2026-10-10 (campaign Phase 2 round 1, with playground model-kind classification — decision #7 — folded in) · nim (NVIDIA hosted FLUX) image generation wired + live-verified 2026-10-10 (campaign Phase 2 round 2)
>
> Sources: `packages/ai/src/catalog.ts` (28 entries), `packages/core/src/providers.ts`,
> `packages/core/src/models.ts`, `packages/core/src/aggregator.ts`, gateway routes in
> `packages/server/src/index.ts` + `openapi.ts`, `docs/PROVIDER-ROADMAP.md`, per-provider guides.

## TL;DR

- **28 connectors shipped and registered** — the roadmap queue is fully drained: intended = shipped, zero stubs, zero silently-missing providers.
- **Type breakdown:** 13 API (PAYG key) · 2 subscription-key · 2 OAuth/CLI-subscription · 10 web-session · 1 generic OpenAI-compatible (expands to 8 host presets + N self-hosted endpoints).
- **~115 curated model ids** across all connectors (≈91 on named connectors + 24 across the 8 presets), plus live `/models` dynamic sync per provider (OpenRouter alone exposes ~465 live ids, NIM ~78).
- **Every provider is reachable through the OpenAI-compatible surface** (`/v1/chat/completions`). **Every provider is reachable through the Anthropic surface** (`/v1/messages`), but only 6 go upstream natively; the rest are translated locally, and since 2026-10-08 `/v1/messages` streaming is incremental for every connector with a streaming method — native passthrough (anthropic, zai-subscription, qwencloud-PAYG included) or local translation — buffered single-delta only for `codex` and `openai-subscription`, which have no streaming method.
- **Missing:** Doubao/StepFun (conditional) and audio models anywhere — all detailed below. (Tools forwarding is **closed** as of 2026-10-08, OpenRouter image generation is **closed** as of 2026-10-09, and the param-forwarding row — MiniMax `service_tier` + OpenRouter per-request routing, with DeepSeek/Kimi effort already riding `reasoning_effort` — is **closed** as of 2026-10-09 — §3c.) Image generation beyond the three wired connectors is a **phased campaign** (2026-10-09; Phase 1 complete — round 1 grok 2026-10-09, round 2 minimax 2026-10-10, round 3 zai-web 2026-10-10; Phase 2 — round 1 hunyuan 2026-10-10 with decision #7's capability-driven playground classification folded in, round 2 nim 2026-10-10) — §3c image row + `docs/IMAGE-GENERATION-ROADMAP.md`.
- **Freshness (§4, 2026-10-07):** every curated id is still served upstream, but the Claude/OpenAI flagships are 1–2 generations behind, Mistral Large 4 shipped Oct 6, `glm-5.3-flashx` is live on our Z.AI key, and the groq + siliconflow host presets are broken. No model-sync script exists — this sweep is the manual sync.

## 1. API surfaces the gateway exposes

| Surface | Routes | Notes |
|---|---|---|
| **OpenAI-compatible** | `POST /v1/chat/completions` (incremental SSE stream ✓) · `GET /v1/models` · `POST /v1/responses` (incremental SSE stream ✓) · `POST /v1/images/generations` · `POST /v1/images/edits` | Function tools (`tools`/`tool_choice`) forwarded on the 15 `supportsTools` connectors (§3c); anything else → 400 `unsupported_operation` — the same gate now guards `/v1/responses`, which also takes flat Responses tools (`function_call`/`function_call_output` history items) and streams incrementally in three tiers (native `openai`/`perplexity` passthrough, translated-from-chat, buffered lifecycle). No legacy `/v1/completions`, no `/v1/embeddings`. |
| **Anthropic-compatible** | `POST /v1/messages` (incremental SSE `message_start`…`message_stop` ✓) · `POST /v1/messages/count_tokens` → **501 permanent** | Anthropic `tools`/`tool_choice` + `tool_use`/`tool_result` history blocks forwarded on the same `supportsTools` gate (§3c); no Anthropic-native `/v1/models` (the OpenAI-shaped one serves both auth styles). |
| **Unified / internal** | `/v1/ai/generate` · `/v1/ai/models` · `/v1/ai/providers` (+`/key-status`) · `/v1/ai/credentials` · `/v1/ai/schema` · OAuth login routes · `/openapi.json` | This is what the playground and the `@miaw-token/ai` library use. |

Model ids are `provider/model` everywhere (e.g. `deepseek/deepseek-flash`), with 8 global aliases (`coding-fast`, `qwen-fast`, `coding-fast-glm`, …). The same id works on every surface.

## 2. Master inventory — all 28 connectors

Legend — **OC** = reachable via `/v1/chat/completions`: ✅ native streaming · ⚠️ works but stream emulated/buffered · ❌ not reachable. **AC** = reachable via `/v1/messages`: ★ native upstream Anthropic (native `streamMessages` SSE — incremental since 2026-10-08) · ✓ translated locally (streams incrementally since 2026-10-08; single-buffered-delta only for codex/openai-subscription, which have no streaming method). All rows are also on `/v1/ai/generate` + `GET /v1/models`.

### Group A — API connectors (PAYG key) · 13

| Provider | Key / flag | Curated models | OC | AC | Notes |
|---|---|---|---|---|---|
| `openai` | `OPENAI_API_KEY` | gpt-5.5, gpt-image-1-mini, gpt-image-1.5, gpt-image-2 (+`coding-fast`, `image-fast`) | ✅ | ✓ | Native `/v1/responses` — native SSE passthrough streaming since 2026-10-09; only provider with image gen+edit wired; native chat streaming since 2026-10-08 |
| `anthropic` | OAuth or `ANTHROPIC_API_KEY` | claude-opus-5-5, claude-sonnet-5-5, claude-fable-5-1, claude-haiku-4-5 | ✅ | ★✦ | Local OpenAI→Anthropic translation (chat bridge, native incremental SSE → `chat.completion.chunk`); `reasoning_effort` → thinking budgets; native `/v1/messages` SSE on both tiers (API key + OAuth) |
| `qwencloud` | `QWENCLOUD_API_KEY` | qwen3.8-max, qwen3.8-flash, qwen3.7-max, deepseek-v4-pro (+`qwen-fast`) | ✅ | ★✦ᐟ | Native `apps/anthropic` + incremental SSE for PAYG keys; `sk-sp-` Token-Plan keys ✓ incremental via the local OpenAI-chunk translator (sk-sp- live streaming verification pending quota reset 2026-10-22) |
| `deepseek` | `DEEPSEEK_API_KEY` | deepseek-flash (thinking default), deepseek-v4-pro | ✅ | ★✦ | Native `/anthropic` **with native SSE passthrough** — best-in-class AC |
| `grok` (xAI) | `XAI_API_KEY` | grok-4.7, grok-imagine-image-2.0 (+`imagine-fast`) | ✅ | ✓ | Image generation via `/v1/images/generations` ✓ (2026-10-09, campaign Phase 1: size WxH → aspect_ratio+resolution, $0.04/$0.05/$0.06 per 1k/1.5k/2k image); other imagine ids + audio stay filtered from dynamic sync |
| `kimi` (Moonshot) | `KIMI_API_KEY` | kimi-k3 (thinking-only), kimi-k2.7-code, kimi-k2.7-code-highspeed | ✅ | ★✦ | Native `/anthropic` + SSE passthrough; kimi-k2.6 un-curated |
| `hunyuan` (Tencent) | `HUNYUAN_API_KEY` | hy4-preview, hy3, hy-image-v3 (+`image-fast-hy`) | ✅ | ✓ | Image generation via `/v1/images/generations` ✓ (2026-10-10, campaign Phase 2 round 1: size WxH passthrough validated 512–2048/side ≤1024×1024 px, b64-only — 12h signed COS URLs have no ACAO, in-band 200 moderation channel, $0.032/image flat); hy3-preview is dynamic-sync-only (CN); hy3 chat service gate OFF again upstream (402 401006) — the IMAGE service gate is open |
| `minimax` (PAYG) | `MINIMAX_API_KEY` | MiniMax-M3, MiniMax-M2.7, image-01 (+`image-fast-mm`) | ✅ | ★✦ | Native `/anthropic` + SSE passthrough; image generation via `/v1/image_generation` ✓ (2026-10-10, campaign Phase 1: size WxH → 8-value aspect_ratio snap, in-band `base_resp` errors, $0.0035/image list) |
| `mimo` (Xiaomi) | `MIMO_API_KEY` | mimo-v2.6-flash, -pro, -pro-ultraspeed (all thinking) | ✅ | ✓ | |
| `mistral` | `MISTRAL_API_KEY` | mistral-large-2512, mistral-medium-3.5 | ✅ | ✓ | Deprecated Magistral/Devstral/Pixtral un-curated |
| `nim` (NVIDIA) | `NVIDIA_API_KEY` | nvidia/nemotron-3-ultra-550b-a55b, nvidia/nemotron-3.5-lightning-30b-a3b, flux.1-schnell, flux.1-dev | ✅ | ✓ | Image generation via per-model `ai.api.nvidia.com/v1/genai/` endpoints ✓ (2026-10-10, campaign Phase 2: different host from chat, same key; per-side 10-value ladder snap — the docs' 7 combos are a subset; b64-JPEG-only envelope, no usage fields; size-omitted sends explicit 1024×1024 — the size-less lane is 5–60× slower; **schnell endpoint 504ing upstream 2026-10-10** — wiring live, honest error); ~78 other public ids allowlisted out |
| `openrouter` | `OPENROUTER_API_KEY` | 18 curated live ids (deepseek v4.1-flash/pro, glm-5.3-flash, hy4-preview, gpt-5.6-luna, gpt-6-luna, claude-opus-5.5, claude-sonnet-5.5, gemini-3.8-flash, nemotron-3-ultra:free, mimo flash/pro, kimi-k3, qwen3.8-max-prime, grok-4.7, minimax-m3, mistral-large-2512, llama-4-maverick) + the `google/gemini-nano-banana-2.1` image static | ✅ | ✓ | `keyStatus` credits route ✓; image generation via dedicated /images endpoint ✓ (2026-10-09) |
| `perplexity` | `PERPLEXITY_API_KEY` | perplexity/kimi-k3, perplexity/glm-5.3, perplexity/glm-5.3-flash, perplexity/nemotron-3-ultra-550b-a55b | ✅ | ✓ | Perplexity **Agent API** (Responses protocol) — `/v1/responses` is native passthrough for BOTH buffered and streaming (native SSE since 2026-10-09, tools/tool_choice/reasoning.effort included); `/v1/chat/completions` surfaces through in-provider chat→Responses translation; `/v1/messages` via the generic chat emulation (no native chat/messages upstream, by design); the Router API (native chat/messages protocols) is separate limited-preview access |

### Group B — Subscription-key connectors · 2

| Provider | Key | Curated models | OC | AC | Notes |
|---|---|---|---|---|---|
| `zai-subscription` (GLM Coding Plan) | `ZAI_SUBSCRIPTION_API_KEY` | glm-5.3, glm-5.3-flash, glm-5.2, glm-4.7 (+`coding-fast-glm`) | ⚠️ (no streaming at all on this surface) | ★✦ | Origin of the vendor-`/anthropic` pattern (`api.z.ai/api/anthropic`); native incremental `/v1/messages` SSE |
| `minimax-token-plan` | `MINIMAX_TOKEN_PLAN_API_KEY` | MiniMax-M3, MiniMax-M2.7, **MiniMax-M3.1-Flash-Preview** (token-plan-only) | ✅ | ★✦ | Inherits minimax native AC; adds token-plan quota `keyStatus`; the Subscription Key is also **accepted by `/v1/image_generation`** (live 2026-10-10 — a `minimax-token-plan/image-01` static is a cheap follow-up; billing attribution console-only) |

### Group C — OAuth / external-CLI subscription connectors · 2

| Provider | Auth | Curated models | OC | AC | Notes |
|---|---|---|---|---|---|
| `codex` | `codex login` owns auth | gpt-5.5 (+`coding-fast-subscription`) | ⚠️ | ✓ | Native `/v1/responses` (buffered; streams as the buffered created→delta→completed lifecycle since 2026-10-09 — no streaming method); listModels reads `~/.codex/models_cache.json` |
| `openai-subscription` (ChatGPT) | OAuth PKCE (browser-login route ✓) | gpt-5.5 (+`coding-fast-direct-subscription`); `image-generation` behind `ENABLE_OPENAI_SUBSCRIPTION_IMAGE_PROVIDER=true` | ⚠️ | ✓ | Native `/v1/responses` (buffered SSE lifecycle on stream since 2026-10-09 — no streaming method); ⚠️ session currently env-pending re-login (M1) |

### Group D — Web / session-automation connectors · 10 (all free-tier riding)

| Provider | Credential | Curated models | OC | AC | Notes |
|---|---|---|---|---|---|
| `zai-web` | sidecar-managed | glm-5.3, glm-5.3-flash, glm-5.2, z-image (+`image-fast-free`) | ✅ | ✓ | Rides the vendored Go sidecar (`sidecar/glm-free-api`); image generation via the direct image.z.ai bridge ✓ (2026-10-10, campaign Phase 1: OAuth-minted session from `ZAI_TOKEN`, 7-value ratio snap, `_next/image` proxy download — raw OSS URLs 403 publicly, ~50s @1K / ~168s @2K) |
| `qwen-web` | `QWEN_WEB_TOKEN` | qwen3.8-max, qwen3.7-max, qwen3.7-plus | ✅ | ✓ | Baxia anti-bot harvested headlessly |
| `chatgpt-web` | `CHATGPT_WEB_SESSION` | auto, gpt-5-6 | ✅ | ✓ | ⚠️ session expired — re-run `npm run auth:chatgpt-web` |
| `gemini-web` | `GEMINI_WEB_SESSION` | auto, pro, flash, flash-lite | ✅ | ✓ | |
| `qwencloud-web` | `QWENCLOUD_WEB_SESSION` | qwen3.8-max, qwen3.8-flash, qwen3.7-plus | ✅ | ✓ | Static-only (no listModels); qwen3.7-max deliberately dropped (broken upstream) |
| `deepseek-web` | `DEEPSEEK_WEB_TOKEN` | deepseek-chat, deepseek-reasoner | ✅ | ✓ | |
| `grok-web` | `GROK_WEB_SESSION` | grok-chat-fast(+`:thinking`), grok-chat-auto(+`:thinking`) | ✅ | ✓ | expert/heavy tiers subscription-gated → un-curated |
| `kimi-web` | `KIMI_WEB_TOKEN` | kimi-chat, kimi-chat-thinking, kimi-k3 | ✅ | ✓ | k28-agent-preview free-tier-gated → un-curated |
| `mimo-web` | `MIMO_WEB_TOKEN` | mimo-v2.6-flash, mimo-v2.6-pro | ✅ | ✓ | ultraspeed-studio rejected in-stream → un-curated |
| `minimax-web` | `MINIMAX_WEB_TOKEN` | minimax-m3.1-flash-preview, minimax-m3, minimax-m3:thinking, minimax-m2.7, minimax-m2.7-highspeed | ✅ | ✓ | Two rotating JWTs + MD5 signature; agent.minimax.io UI exposes an "Image Generation" mode (live-checked 2026-10-10) — image-mode discovery round queued |

### Group E — Generic connector · 1 (expands to 8+N)

| Provider | Config | Curated models | OC | AC |
|---|---|---|---|---|
| `openai-compatible` | env single endpoint, or `.miaw/openai-compatible.json` multi-endpoint, or **8 built-in presets**: groq, cerebras, together, fireworks, deepinfra, novita, siliconflow, chutes (each with own key env + 2–3 curated ids, e.g. groq `llama-3.3-70b-versatile`, together `zai-org/GLM-5.3`); self-hosted vLLM/ollama supported | ✅ | ✓ |

★ = native vendor Anthropic upstream · ★✦ = native **and** truly incremental `/v1/messages` streaming · ✓/⚠️ OC/AC as defined in the legend.

## 3. What's missing

### 3a. Providers deliberately not built (roadmap verdicts)

| Provider | Type it would be | Status | Reason |
|---|---|---|---|
| **Perplexity** | API | ✅ **Shipped 2026-10-08** — moved to Group A | Built on the generally-available **Agent API** (OpenAI Responses protocol, `api.perplexity.ai/v1`) after the **Router API** 403'd on our key (limited preview — api@perplexity.ai); re-verdict round 2026-10-08. Curated quartet: `perplexity/kimi-k3`, `perplexity/glm-5.3`, `perplexity/glm-5.3-flash`, `perplexity/nemotron-3-ultra-550b-a55b`. Router surfaces (native chat/messages) stay a future add-on behind preview access |
| **Doubao** (Volcengine Ark) | API / Coding-Plan subscription | Conditional | Requires a CN Volcengine account. Current flagships to target (2026-10-07): `doubao-seed-2-1-pro-260915`, `doubao-seed-evolving`; the Anthropic-compatible Coding Plan has been live since 2025-11 |
| **StepFun Step Plan** | Subscription | Conditional (marginal) | Only interesting as a Claude-Code-compatible subscription base. Note: `step-5-preview` is now served on Tencent TokenHub (seen live in the hunyuan /models probe) — reachable through the existing `hunyuan` connector's dynamic sync if allowlisted |
| **Hunyuan web** (Yuanbao) | Web | Deferred | Official API + OpenRouter cover demand |
| Baidu ERNIE, iFlytek Spark | API | Skip | Rankings/friction/niche |
| 01.AI | API | Never | Pretraining halted |

### 3b. Never-implemented backlog (mentioned in docs, no code)

- **"zen" free upstream** (OpenCode free tier proxying DeepSeek/MiniMax/Qwen) and **dsh no-login free MiMo** — investigated, not built.
- **MiMo Token Plan** (CN base, community-reported) + **MiMo Anthropic endpoint** (marketed but unpublished) + **MiMo Code CLI credential bridge** — blocked on upstream confirmation.
- **Audio models anywhere** — mimo `-asr`/`-tts` and OpenRouter audio/realtime families are explicitly filtered out; no audio connector exists.

### 3c. Shipped-but-not-wired functional gaps

| Gap | Where | Impact |
|---|---|---|
| ✅ **OpenRouter image generation** — CLOSED 2026-10-09 (was "not wired") | Dedicated upstream `POST /api/v1/images` wired as `imageGeneration` on `OpenrouterProvider`; gateway surface `POST /v1/images/generations` accepts any `openrouter/` image-capable id — `openrouter/google/gemini-nano-banana-2.1` is the curated static, the rest of the 59 upstream image ids (2026-10-09) route after the dynamic /models sync | Live-verified 2026-10-09: jpeg/b64 happy path ($0.0357/img on nano-banana-2.1), `n`/`size`/`output_format` probes, failure envelopes; quirks pinned — `data[]` may come back shorter than `n` (mapped verbatim, never padded), per-image `media_type` authoritative, `created` synthesized locally, honest 400 on `response_format:'url'` — endpoint, pricing, and the full quirk list in `docs/OPENROUTER-GUIDE.md` → "Image generation" |
| ✅ **Tools forwarding** — CLOSED 2026-10-08 (was "nowhere") | Both surfaces' request schemas now carry the full tool payloads: OpenAI `tools`/`tool_choice` + assistant `tool_calls` history + `role:'tool'` messages on `/v1/chat/completions`; Anthropic `tools`/`tool_choice` + `tool_use`/`tool_result` blocks on `/v1/messages` | Capability-gated by `supportsTools` — **15 connectors**: openai, anthropic, deepseek, kimi, minimax, minimax-token-plan, qwencloud, zai-subscription, grok, mistral, nim, hunyuan, openrouter, perplexity, openai-compatible (+ its config-file endpoints). `tools` on anything else (mimo, the ten `*-web` bridges, codex, openai-subscription, zai-web) → HTTP 400 `unsupported_operation` (OpenAI envelope) / `invalid_request_error` (Anthropic envelope) — an honest refusal, never silently dropped tools. **Live 2026-10-08 (Phase 0):** real tool_use/tool_calls round-trips on anthropic direct (claude-sonnet-5-5), deepseek-flash / kimi-k2.7-code / MiniMax-M3 `/anthropic`, glm-5.3 `/api/anthropic`, and mistral-large-4 + grok-4.7 + kimi-k2.7-code chat; qwencloud hermetic-only this round (Token-Plan quota blocked until 2026-10-22 16:00 UTC). `/v1/ai/generate` stays tools-unwired (v1 out of scope); `/v1/responses` joined the tools surfaces 2026-10-09 — see the row below |
| ✅ **`/v1/responses` streaming + tools** — CLOSED 2026-10-09 (was "streaming unwired; no `tools` field") | gateway route + `Aggregator.streamResponse`/`createResponse` | Streaming in three serving tiers — native passthrough on the two `streamResponses` connectors (`openai`, `perplexity`), translated-from-chat (`chatChunksToResponsesEvents`) for every streaming-chat connector, buffered created → full-text delta → completed lifecycle for the stream-less trio (`codex`, `openai-subscription`, `zai-subscription`); tools end-to-end — flat `{type:'function', name, …}` defs + `tool_choice` + `reasoning.effort` in, `output` `function_call` items + `usage` out, `function_call`/`function_call_output` history keyed by `call_id` — forwarded verbatim on native providers, translated to chat tools on emulated ones, gated by the same `supportsTools` 400 (`responses.tools`). Named SSE events, no `[DONE]`; usage `{input_tokens, output_tokens}` inside `response.completed`. Out of scope v1: Grok/MiniMax native upstreams (row below), `parallel_tool_calls`, reasoning output blocks beyond `response.reasoning_text.delta` |
| ✅ **Grok + MiniMax native `/v1/responses`** — CLOSED-with-scope 2026-10-09 (was "emulated via chat instead") | guides | Still emulated via chat — their `/v1/responses` requests translate onto their chat connectors locally; the native Responses upstreams are documented, not wired. Deliberate v1 scope, not a gap |
| ✅ **Param forwarding: MiniMax `service_tier` + OpenRouter per-request routing prefs** — CLOSED 2026-10-09 (was "accepted but not forwarded upstream") | `/v1/chat/completions` bodies | Split truth, ticked honestly: MiniMax `service_tier` (both `minimax` and `minimax-token-plan`; live-verified 2026-10-09 on both keys — `priority` → 200 + echoed `service_tier`; unknown values silently served as `standard`, no error) and OpenRouter per-request routing (`provider_options` shallow-merged into the upstream `provider` routing object with `data_collection: 'deny'` immutable-merged last; live `order:["DeepInfra"]` + `allow_fallbacks:false` → 200 served by `provider:"DeepInfra"`) **forwarded 2026-10-09**; `openai` takes `service_tier` verbatim too (`flex` → 200 + echo); `openai-compatible` endpoints take `provider_options` as a sanitized top-level body merge (`model`/`messages`/`tools`/`tool_choice`/`stream`/`max_tokens`/`stream_options` blocklisted). The row's effort half — DeepSeek `effort` / Kimi `reasoning_efforts` — was **already shipped 2026-10-06**: both forward via the unified `reasoning_effort` knob (AI-API "Reasoning effort" table), not this round's work. Chat surface only in v1 — `/v1/messages`, `/v1/responses`, and `/v1/ai/generate` do not carry the fields |
| **Image generation beyond the wired connectors** — OPEN, Phase 2 in progress (Phase 1 complete 2026-10-10; queued 2026-10-09) | `POST /v1/images/generations` + `/edits` are provider-agnostic; `openai` (gpt-image family), `openai-subscription` (ChatGPT Responses tool), `openrouter` (dedicated `/api/v1/images`, 2026-10-09), **`grok` (2026-10-09, campaign Phase 1 round 1: `grok-imagine-image-2.0` static + `imagine-fast` alias, size WxH → aspect_ratio/resolution translation, ticks pricing $0.04/$0.05/$0.06 per 1k/1.5k/2k image, live-verified — GROK-GUIDE.md "Image generation")**, and **`minimax` (2026-10-10, campaign Phase 1 round 2: `image-01` static + `image-fast-mm` alias, size WxH → 8-value aspect_ratio snap, `b64_json`→`base64` translation, native `n` 1–9, in-band `base_resp` error channel, publicly-fetchable url mode, $0.0035/image list, live-verified — MINIMAX-GUIDE.md "Image generation")**, and **`zai-web` (2026-10-10, campaign Phase 1 round 3: `z-image` static + `image-fast-free` alias, direct image.z.ai OAuth bridge reusing `ZAI_TOKEN`, 7-value ratio snap, `_next/image` proxy download — raw OSS URLs 403 publicly, `n` sequential ≤4, ~50s @1K / ~168s @2K per image, live-verified — ZAI-WEB-GUIDE.md "Image generation")**, and **`hunyuan` (2026-10-10, campaign Phase 2 round 1: `hy-image-v3` static + `image-fast-hy` alias on the TokenHub `/wand/` endpoint, size WxH validate-and-passthrough over 512–2048/side ≤1024×1024 px — live-proven exact at off-preset sizes, b64-only via server-side download — 12h signed COS URLs carry no ACAO so url mode is an honest 400, in-band HTTP-200 moderation channel surfaced verbatim, flat $0.032/image, ~8–11s/image, live-verified — HUNYUAN-GUIDE.md "Image generation"; the same round shipped decision #7's `ModelInfo.kind` model-kind signal end-to-end into the playground)**, and **`nim` (2026-10-10, campaign Phase 2 round 2: `flux.1-schnell` + `flux.1-dev` statics on per-model `ai.api.nvidia.com/v1/genai/` endpoints — a different host from chat, same `NVIDIA_API_KEY`; size WxH snaps per-side to the 422 validator's 10-value ladder (the docs' 7 fixed combos are a subset — 960×960/1344×1344 live-200), b64-JPEG-only `artifacts[]` envelope with no usage fields, `n` sequential ≤4, quality/url-mode honest 400s, size-omitted sends explicit 1024×1024 because the size-less upstream lane is 5–60× slower, schnell endpoint 504ing upstream that day — wiring live, error honest, live-verified — NIM-GUIDE.md "Image generation")** implement the hooks — every other connector answers 400 `unsupported_operation` | Phased campaign speced in **`docs/IMAGE-GENERATION-ROADMAP.md`** (researched 2026-10-09, corrected by live rounds): 14 of 28 connectors can serve images (+3 conditional) — Phase 1 quick wins `grok` ✅ / `minimax` ✅ / `zai-web` ✅ (**complete 2026-10-10**), Phase 2 `hunyuan` ✅ (2026-10-10, decision #7 folded in) / `nim` ✅ (2026-10-10) / `openai-compatible` + confirmed `gemini`-direct and Z.AI PAYG (keys in `.env` since 2026-10-09), Phase 3 web protocols `gemini-web`/`grok-web`/`qwen-web`, Phase 4 conditionals (`qwencloud` DashScope-native, `mistral` agent-tool, `minimax-web` image-mode discovery — UI confirmed exposing it 2026-10-10, `minimax-token-plan` image static — Subscription Key confirmed accepted 2026-10-10). Permanent N/A (no upstream image model): anthropic, codex, zai-subscription, deepseek(+web), mimo(+web), kimi(+web), perplexity. OR `openai/*` image-endpoint 401 re-check rides Phase 0/4 |
| No `/v1/embeddings`, no legacy `/v1/completions`, `count_tokens` = 501 | server routes | Coverage holes vs full OpenAI/Anthropic client compat |

**Perplexity shape note (2026-10-08, not a gap):** streaming chat on this connector is translated Responses-SSE (`response.output_text.delta` → chat chunks), and there is **no native `/v1/messages` upstream** (by design — the Agent API is Responses-only; the generic chat emulation serves the Anthropic surface). Tool calls arrive whole in `output_item.added`, so no delta accumulator is needed.

Tool-forwarding vendor quirks — one line each, all tolerated by the gateway (live 2026-10-08 unless noted):

- **anthropic** puts an extra `caller` field on `tool_use` blocks — simply ignored (`anthropic-chat-bridge.ts` / `anthropic-sse.ts`).
- **grok** `tool_calls` omit `index` — the shared normalizer (`toProviderToolCalls`) tolerates its absence (and drops mistral's extra one); the OpenAI→Anthropic stream translator keys un-numbered fragments by arrival ordinal.
- **mistral** adds an `index` field to each tool_calls item, and thinking models answer with `content` as an array of thinking blocks (left raw; only `tool_calls`/`finish_reason` are normalized).
- **minimax** `/anthropic` omits `stop_sequence` — the gateway's `/v1/messages` mapping never reads it (its own responses hard-code `stop_sequence: null`).
- **kimi** `/anthropic` opens thinking blocks without `signature` — harmless, the native SSE passthrough forwards events verbatim.

### 3d. Known model-coverage gaps inside shipped providers

Un-curated (present upstream, deliberately not exposed): kimi `kimi-k2.6` · grok-web expert/heavy · kimi-web `k28-agent-preview` · mimo-web `ultraspeed-studio` · minimax M2/M2.1/M2.5 · mistral deprecated families · NIM ~78 ids · hunyuan `hy3-preview` (CN-only) · qwencloud-web `qwen3.7-max` (broken upstream).

Also: `README.md` and `docs/index.md` advertised only the original 6 providers — **fixed 2026-10-07** (both now enumerate the full 28).

## 4. Latest-model freshness sweep (2026-10-07)

Method: authenticated live `/models` probes with the project's own `.env` keys (13 providers, keys in headers only) + the public OpenRouter catalog (465 ids, every curated/new candidate checked LIVE or ABSENT) + official vendor docs via research agents. **No model-sync script exists in the repo** — `scripts/` holds only token-extraction helpers and no package task touches models; the Aggregator's dynamic sync is runtime-only, and the curated `models.ts` catalogs are hand-maintained. This sweep *is* the sync.

**Headline: every curated id on every provider is still served upstream — nothing is broken at the model-id level except two host presets (Groq, SiliconFlow). The real gaps are missing NEW flagships: the entire Claude lineup is 1–2 generations behind, OpenAI is two generations behind, and Mistral shipped a new flagship yesterday.**

### 4a. Live-probe ground truth (our keys, 2026-10-07)

| Provider | Our curated ids — live? | Newer / untracked ids now served upstream (probed live unless noted) | Verdict |
|---|---|---|---|
| `anthropic` | all 4 live (`/models` = 13 ids) | `claude-opus-5-5` (flagship, Sep 22), `claude-sonnet-5-5` (Sep 28), `claude-fable-5-1` (Sep 1), `claude-opus-5`, `claude-sonnet-5`, `claude-fable-5` — all live on our key. `claude-mythos-5-1` is docs/pricing-only, **not** in `/models`. `claude-haiku-4-5` retiring ~Oct 15–19 per Anthropic docs, no successor named | 🔴 lineup 1–2 generations behind |
| `openai` | all 4 live | `gpt-6-astra` (flagship), `gpt-6-sol`, `gpt-6.1-sol`, `gpt-6-luna`, `gpt-5.6-sol`/`-terra`/`-luna`, `gpt-5.5-pro`, `gpt-image-2.5-flare`, `gpt-image-2.5-sunburst`, `chatgpt-image-latest` — all live on our key | 🔴 flagship 2 gens behind; whole image line superseded by 2.5 |
| `grok` | `grok-4.7` live, still flagship | `grok-build-0.1` newer-ish; `grok-imagine-image-2.0`, `-video-1.5` (image/video, filtered by design) | 🟢 current |
| `deepseek` | both live — `/models` returns **exactly** our 2 ids | none. `deepseek-v4.1-pro` announced but not launched; official news says `deepseek-v4-pro` is a transitional alias routing to V4.1-Flash until then | 🟢 current (watch v4.1-pro) |
| `kimi` | all 3 live (+ un-curated `kimi-k2.6`) | none (no k3.5/k4) | 🟢 current |
| `hunyuan` | `hy4-preview`, `hy3` live; `hy3-preview` absent (dead on intl, as modeled) | TokenHub intl is now a **multi-vendor mall**: `glm-5.3`/`-flash`/`-flashx`, `deepseek-v4.1-flash`, `deepseek-v4-pro-0813`, `kimi-k3`, **`kimi-k2.8-preview`**, `minimax-m3`/`m2.7`, `mimo-v2.6-pro`/`-flash`, **`step-5-preview`**, `glm-5.1`/`5`, plus image/video/3D/audio families (kling, seedream, mureka, wand, hy-image…) | 🟢 ours current; catalog richness notable |
| `minimax` (PAYG + token-plan) | ours live under **both** keys; the two `/models` lists are identical (8 M-family ids) | none — `MiniMax-M3.1-Flash-Preview` absent from `/models` under both keys and from OpenRouter (token-plan-only, appended by our `listModels`, as modeled) | 🟢 current |
| `mimo` | all 3 live | `mimo-v2.5` family + `-asr`/`-tts` (filtered by design) | 🟢 current |
| `mistral` | both live | **`mistral-large-4` + `mistral-large-4-0` (new flagship, released 2026-10-06, live on our key)**; also `mistral-large-latest`, `mistral-medium-2604`, `mistral-small-2603`, hosted `zai-glm-5-3`/`zai-glm-latest`, `mistral-ocr-4-1`, voxtral/codestral families | 🔴 new flagship untracked |
| `nim` | both live | `nvidia/nemotron-4-340b-instruct`/`-reward` are **legacy 2024 relics, not a new generation**; un-curated: `nemotron-3-super-120b-a12b`, `nemotron-nano-3-30b-a3b`, parse/safety/embed | 🟢 current (3.5 Lightning is still newest gen) |
| `qwencloud` (Token-Plan key) | all 4 live on the token-plan host (`sk-sp-` keys are rejected by the PAYG host — routing as designed) | third-party on token-plan: `glm-5.3`, `glm-5.2`, `deepseek-v4-pro`, `deepseek-v4.1-flash`, `deepseek-v4-flash-0731`; plus `qwen3.7-plus`, `qwen3.6-flash`, `auto` router, `wan2.7-image`, qwen-audio. **`qwen3.7-max` survives on Token-Plan** despite its retirement from the Model Studio PAYG catalog — our curation stays valid | 🟢 current (no `qwen3.8-max-prime` on token-plan — that id is PAYG/OpenRouter) |
| `zai-subscription` | all 4 live | **`glm-5.3-flashx` live on our key** (official pricing tier). `glm-5.3-prime` is LIVE on OpenRouter but absent from docs.z.ai pricing and our `/models` — verify before adding | 🟡 add flashx |
| `openrouter` (18 curated) | **all 18 LIVE, none expiring** (public catalog, 465 ids) | stale picks: `openai/gpt-5.6-luna` (superseded by `gpt-6-luna`/`-luna-pro`), `mistralai/mistral-large-2512` (→ `mistralai/mistral-large-4-0`), `meta-llama/llama-4-maverick` (OR-only relic — dead on Groq/Novita). Candidates (all verified LIVE): `openai/gpt-6.1-sol`(+`-pro`), `openai/gpt-6-astra`, `z-ai/glm-5.3-prime`/`-flashx`, `qwen/qwen3.8-omni-flash`, `xiaomi/mimo-v2.6-pro-ultraspeed`, `google/gemini-nano-banana-2.1`, `fireworks/ember-1`, `meta/muse-spark-1.3`. **`stealth/space-bunny-alpha` is now #1 weekly usage (33T tokens) but absent from the public `/models` list — a connector must hardcode it** | 🟡 works; picks stale |
| Gemini surfaces | `google/gemini-3.8-flash` LIVE on OR; web tiers current | `google/gemini-nano-banana-2.1` (Oct 6, image); no Gemini 4 exists | 🟢 current |

### 4b. Host-preset status (research-based — no preset keys in `.env`, not live-probed)

| Preset | Status |
|---|---|
| `groq` | 🔴 **BROKEN** — `llama-3.3-70b-versatile` shut down 2026-08-16 (enterprise-only now). Replace with `qwen/qwen3.8-27b`; `openai/gpt-oss-120b` still fine |
| `cerebras` | 🔴 one dead id — shared inference now serves only `gpt-oss-120b` + `qwen-3.8-27b`; drop `llama-3.3-70b` |
| `siliconflow` | 🔴 **BROKEN** — all three curated ids (`Qwen3-235B…`, `DeepSeek-V3.2`, `GLM-4.6`) delisted from the catalog. Replace with `Qwen/Qwen3.8-2.4T-A95B`, `zai-org/GLM-5.3`(-`Flash`), `deepseek-ai/DeepSeek-V4.1-Flash` |
| `fireworks` | 🟡 `glm-5p2` superseded by `glm-5p3`(+`-flash`); new first-party flagship `accounts/fireworks/models/ember-1` |
| `together`, `deepinfra`, `novita`, `chutes` | 🟢 curated ids still listed (chutes TEE trio alive; novita still recommends our picks) |

### 4c. Catalog-update queue (code changes — each needs its own live-verified session per repo convention)

1. ✅ **DONE 2026-10-07 (catalog-update round)** — **Broken presets**: groq → `openai/gpt-oss-120b`/`gpt-oss-20b`/`qwen/qwen3.8-27b`, cerebras → `gpt-oss-120b`/`qwen-3.8-27b`, siliconflow → `Qwen/Qwen3.8-2.4T-A95B`/`zai-org/GLM-5.3`/`deepseek-ai/DeepSeek-V4.1-Flash`, plus fireworks `glm-5p2`→`glm-5p3`. Preset hosts stay keyless in `.env` — docs-verified per §4b.
2. ✅ **DONE 2026-10-07 (catalog-update round)** — **New flagships**: anthropic opus-5-5/sonnet-5-5/fable-5-1 (old 4.x replaced outright — they keep routing via prefix fallback + dynamic sync while upstream serves them; haiku-4-5 kept with a retire-comment ~Oct 15-19), openai gpt-6-astra + gpt-6.1-sol (`coding-fast`→`openai/gpt-6.1-sol`; `image-fast`/DEFAULT_OPENAI_IMAGE_MODEL deliberately stay on gpt-image-1-mini) + images gpt-image-2.5-flare/sunburst (1.5/2 dropped), mistral mistral-large-4 (no -4-0 fallback needed), zai-subscription glm-5.3-flashx (chat plan-gated code 1311 on our key — listed and routed, needs a higher tier).
3. ✅ **DONE 2026-10-07 (catalog-update round)** — **OpenRouter curation refresh**: three swaps (gpt-5.6-luna→`z-ai/glm-5.3-prime`, mistral-large-2512→`mistralai/mistral-large-4-0`, llama-4-maverick removed→`openai/gpt-6.1-sol`); gpt-6-luna already curated; space-bunny-alpha deliberately deferred to a separate intake investigation.
4. 🟡 **Watch**: deepseek-v4.1-pro launch; haiku successor; qwen3.7-max PAYG retirement (token-plan unaffected); Qwen4 (announced "in training"); GLM-5.4/5.5 (rumor only); `glm-5.3-prime` upstream availability.

## Bottom line

Everything the roadmap promised is implemented and live-verified (28/28). After the 2026-10-07 freshness sweep (§4) and its executed §4c catalog round, plus the Anthropic OpenAI-surface bridge, the remaining gaps in priority order are:

1. image/audio coverage (tools closed 2026-10-08 — §3c; image generation queued as the phased campaign in `docs/IMAGE-GENERATION-ROADMAP.md`, 2026-10-09 — §3c),
2. unbuilt providers that are account-gated (Doubao).

Streaming is off this list as of 2026-10-08: it is incremental everywhere a stream exists — `/v1/chat/completions` flushes per chunk for every provider on the route, and `/v1/messages` streams the full lifecycle through the native `/anthropic` passthrough (the native-upstream trio anthropic/qwencloud-PAYG/zai-subscription included since their 2026-10-08 `streamMessages` round; qwencloud `sk-sp-` Token-Plan keys via the local OpenAI-chunk translator) or the local OpenAI-chunk translator.
`openai` and `zai-web` stream via `OpenAIProvider.streamChatCompletion` (the shared `openai-chat-sse.ts` parser) and get translated incremental `/v1/messages` through the existing `openaiChunksToAnthropicEvents` branch.
The only connectors keeping buffered single-delta responses on that surface are `codex` and `openai-subscription` — separate CLI/OAuth transports, deliberately out of this round.
