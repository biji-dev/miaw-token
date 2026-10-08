# OpenRouter Provider Guide (`openrouter` provider)

This guide explains how to route OpenAI-compatible requests through [OpenRouter](https://openrouter.ai) — the API aggregator that fronts 500+ models from 60+ vendors with one key.

OpenRouter is not a model vendor: it routes your request to an upstream provider (DeepInfra, the vendor's official API, and others) behind one OpenAI-compatible surface. That makes it the coverage safety net for every vendor miaw-token doesn't connect natively — Tencent, NVIDIA, Meta, MiniMax, Mistral, the anonymous "Stealth" lab, and the rest of the long tail.

This is a local, single-user path. Do not expose it as a hosted or multi-user SaaS gateway.

## Important Boundary

Miaw Token only reads the API key you put in `OPENROUTER_API_KEY`. It does not read your OpenRouter account, browser session, or credits page for this provider.

Requests are forwarded to the official endpoint:

- OpenAI protocol: `POST https://openrouter.ai/api/v1/chat/completions`

They authenticate with your OpenRouter key (`sk-or-v1-…`) as a Bearer token, and carry attribution headers — `HTTP-Referer: https://github.com/mdedirudianto/miaw-token` and `X-Title: miaw-token` — on every request, so usage is attributed to the app on OpenRouter's dashboards.

Every request body also includes a routing object, `provider: { data_collection: 'deny' }`: prompts are never routed to upstreams that train on them. Finer routing preferences are described under [Routing preferences](#routing-preferences) below; plumbing them per-request is a future playground-params iteration.

## Keys, credits, and the free tier

Keys live at [openrouter.ai/keys](https://openrouter.ai/keys). Billing is usage-based — there is no subscription; you buy credits at [openrouter.ai/credits](https://openrouter.ai/credits) and spend them on any routed model. The credit **purchase** itself carries a ~5.5% fee via card ($0.80 minimum; 5% for crypto); inference pricing then passes through at upstream cost with no per-request markup.

Per-key credit limits are first-class: each key can carry a one-time, daily, weekly, or monthly cap you set per key — a good way to bound what any one tool can spend. The connector surfaces the key's credit status through the gateway: `GET /v1/ai/providers/openrouter/key-status` (the playground's **Test** action shows it under the chat result).

Free models — ids ending in `:free` — cost nothing and are the natural way to test this connector:

- 20 requests/minute and 50 requests/day, or
- 1,000 requests/day once your account has purchased ≥ 10 credits (lifetime).

Two `:free` realities (both probed live 2026-09-30, after the Stripe acquisition announcement of 2026-09-19):

- **Shared pools**: popular `:free` models ride a daily pool shared across all OpenRouter users of that upstream provider — expect `429 "temporarily rate-limited upstream"` (`limit_source: upstream_provider_shared_pool`) at peak times even when your own key is fresh. Retry later or pick another `:free` id.
- **Data policy**: some `:free` variants are only hosted on endpoints that train on free-model traffic. With miaw-token's `data_collection: 'deny'` routing default they answer `404 "No endpoints found matching your data policy (Free model training)"` — that is the privacy default working, not a bug. Verified-serving free ids include `dots-studio/dots-3-note-preview:free`, `inclusionai/ling-3.0-flash-sante:free`, and `cohere/north-mini-code:free`; the nemotron/liquid/poolside `:free` variants are training-only.

## Setup

Quick path — the interactive helper explains the steps, opens the keys page, and writes the pasted key:

```bash
npm run setup openrouter
```

Manual setup: sign in at [openrouter.ai](https://openrouter.ai), create a key at [openrouter.ai/keys](https://openrouter.ai/keys), and top up credits if you plan to call paid models.

Enable the provider in `.env`:

```bash
OPENROUTER_API_KEY=your-openrouter-key
ENABLE_OPENROUTER_PROVIDER=true
```

Optional override:

```bash
# Point the provider at a different OpenAI-compatible base URL
OPENROUTER_BASE_URL=https://openrouter.ai/api/v1
```

Regional gateways `us.openrouter.ai` / `eu.openrouter.ai` serve the same paths for in-region routing, but they are **Business/Enterprise-plan only** and fail closed otherwise — set `OPENROUTER_BASE_URL` to one only if your account has that plan. miaw-token does not default to them.

Start Miaw Token:

```bash
npm run dev
```

To connect third-party clients to this provider through Miaw Token, see [THIRD-PARTY-CLIENTS.md](THIRD-PARTY-CLIENTS.md).

## Models

OpenRouter exposes ~500 models — the full list is fetched live from `GET /api/v1/models` (60s TTL) and joined into the unified catalog; only audio/realtime/embedding families are filtered out, while image-output models (the Gemini "nano banana" image family, `openai/gpt-5-image`) are kept — the playground's **image** filter classifies them from the id. Model ids are `vendor/model` pairs under the `openrouter/` provider prefix, so the playground's family picker groups them by vendor (DeepSeek, Z.AI, OpenAI, Anthropic, Google, Qwen, Moonshot, …).

The curated static set (top-20 from the live catalog on 2026-09-30, mirroring the provider roadmap's rankings) keeps the sidebar usable before the first live sync:

| Model | Curated id |
| --- | --- |
| DeepSeek V4.1 Flash | `openrouter/deepseek/deepseek-v4.1-flash` |
| DeepSeek V4 Pro | `openrouter/deepseek/deepseek-v4-pro` |
| Z.AI GLM 5.3 Flash | `openrouter/z-ai/glm-5.3-flash` |
| Tencent Hy4 Preview | `openrouter/tencent/hy4-preview` |
| Z.AI GLM 5.3 Prime | `openrouter/z-ai/glm-5.3-prime` |
| GPT 6 Luna | `openrouter/openai/gpt-6-luna` |
| Claude Opus 5.5 | `openrouter/anthropic/claude-opus-5.5` |
| Claude Sonnet 5.5 | `openrouter/anthropic/claude-sonnet-5.5` |
| Gemini 3.8 Flash | `openrouter/google/gemini-3.8-flash` |
| Nemotron 3 Ultra (free) | `openrouter/nvidia/nemotron-3-ultra-550b-a55b:free` |
| MiMo V2.6 Flash | `openrouter/xiaomi/mimo-v2.6-flash` |
| MiMo V2.6 Pro | `openrouter/xiaomi/mimo-v2.6-pro` |
| Kimi K3 | `openrouter/moonshotai/kimi-k3` |
| Qwen3.8 Max | `openrouter/qwen/qwen3.8-max-prime` |
| Grok 4.7 | `openrouter/x-ai/grok-4.7` |
| MiniMax M3 | `openrouter/minimax/minimax-m3` |
| Mistral Large 4 | `openrouter/mistralai/mistral-large-4-0` |
| OpenAI GPT 6.1 Sol | `openrouter/openai/gpt-6.1-sol` |

Any upstream id also resolves without a curated entry — `openrouter/<vendor>/<model>` routes straight through (e.g. `openrouter/qwen/qwen3.8-27b`). Thinking models burn reasoning tokens against `max_tokens`, so give them generous headroom (the integration tests use 4096).

Both `/v1/chat/completions` (OpenAI clients) and `/v1/messages` (Anthropic clients, translated through the chat endpoint) work:

```bash
ANTHROPIC_BASE_URL=http://127.0.0.1:3000 \
ANTHROPIC_API_KEY=dev-local-key \
claude -p "hello" --model openrouter/deepseek/deepseek-v4.1-flash
```

## Routing preferences

The request-body `provider` object controls how OpenRouter picks an upstream. miaw-token always sends `data_collection: 'deny'` (privacy default). The remaining knobs exist upstream and are documented here for when they land as playground params — they are **not** forwarded today:

- `order` / `only` / `ignore` — provider slugs to prefer, restrict to, or exclude (e.g. target `deepinfra/turbo`).
- `sort` — `price` | `throughput` | `latency`.
- `max_price` — per-token price ceiling.
- `zdr` — zero-data-retention routing.

Model-id suffixes also route upstream: `:nitro` (fastest provider), `:floor` (cheapest — frequently undercuts direct vendor pricing), `:free`, `:batch`. DeepInfra is the largest upstream host.

## Local Integration Test

List models:

```bash
curl http://127.0.0.1:3000/v1/models \
  -H "Authorization: Bearer dev-local-key"
```

Expected: the response includes the curated `openrouter/…` ids (and, after a live sync, the rest of the vendor/model catalog).

Call the OpenAI-compatible endpoint — a `:free` model makes this free (the Stealth space-bunny and `qwen3.8-27b:free` entries left the catalog in October 2026; the example uses `dots-3-note-preview:free` because it serves under the `data_collection: 'deny'` privacy default, which 404s training-only free endpoints like `nemotron-3-ultra:free` — see the failure table below):

```bash
curl http://127.0.0.1:3000/v1/chat/completions \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "openrouter/dots-studio/dots-3-note-preview:free",
    "max_tokens": 4096,
    "messages": [{ "role": "user", "content": "Reply with exactly: miaw openrouter ok" }]
  }'
```

Expected: HTTP 200, the reply contains the model answer, and `model` echoes the upstream `vendor/model` id.

Check the key's credit status:

```bash
curl http://127.0.0.1:3000/v1/ai/providers/openrouter/key-status \
  -H "Authorization: Bearer dev-local-key"
```

## Tradeoffs

- One key covers 500+ models, but credits are bought with the ~5.5% purchase fee (no per-request markup) — for a single vendor used heavily, a native connector (DeepSeek, MiMo, …) avoids that fee.
- Image-output models (nano banana family) appear in the catalog and handle text chat fine, but actual image *generation* is not wired yet: OpenRouter serves it over chat completions via a `modalities: ["image", "text"]` request parameter, replying with `message.images[]` data URLs — the adapter forwards neither the parameter nor the images array today.
- Mid-stream upstream failures arrive as an SSE chunk with a top-level `error` object and `finish_reason: "error"` — the adapter surfaces it as a stream error instead of hanging. It can be the first and only event.
- Upstream SSE streams carry keep-alive comment lines (`: OPENROUTER PROCESSING`); usage arrives on a trailing content-free chunk just before `data: [DONE]`.
- Streaming reasoning deltas (`reasoning_content`) are forwarded when the routed model emits them.
- Tool calls are forwarded since the 2026-10-08 tools round (OpenAI passthrough; hermetic-tested — actual tool support varies per routed model across the 500+ catalog). Besides tools, only messages, system, temperature, and token limits are forwarded.
- Stripe announced an OpenRouter acquisition (~$8B) on 2026-09-19; pricing and free-tier terms may shift — re-check [openrouter.ai/pricing](https://openrouter.ai/pricing) and the limits page if calls start behaving differently.

## Common Failures

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `Provider unavailable: openrouter` or model not found | `ENABLE_OPENROUTER_PROVIDER` is `false`. | Set `ENABLE_OPENROUTER_PROVIDER=true` (or remove the opt-out) and restart. |
| 401 `missing_provider_credentials` | `OPENROUTER_API_KEY` is unset or empty. | Set it to a key from [openrouter.ai/keys](https://openrouter.ai/keys). |
| 401 invalid key (e.g. `User not found.`) | Key invalid or revoked. | Create a fresh key at openrouter.ai/keys. |
| 402 `Insufficient credits` | Credit balance is spent or the key's credit cap is hit. | Top up at openrouter.ai/credits or raise the per-key limit. |
| 404 `No endpoints found matching your data policy (Free model training)` | The `:free` variant only exists on endpoints that train on free-model traffic; `data_collection: 'deny'` filters them out. | Expected under the privacy default — pick a data-policy-serving `:free` id (e.g. `dots-studio/dots-3-note-preview:free`) or a paid model. |
| 429 `temporarily rate-limited upstream` (`upstream_provider_shared_pool`) | The `:free` shared pool for that upstream is exhausted. | Transient — retry later or pick another `:free` id. |
| 429 | Free-model quota (20 RPM / 50 per day) or rate limit. | Back off; buy credits for the 1,000/day free tier. |
| 502 / 503 `no available providers` | All upstreams for the model are down or filtered. | Retry, or pick a different model/provider suffix. |
| Stream dies mid-answer with an error | Upstream `finish_reason: "error"` chunk. | The error message surfaces verbatim — retry or reroute. |
| 200 but empty content | `max_tokens` too small for a thinking model. | Raise `max_tokens` (the integration tests use 4096). |

## Automated Coverage

OpenRouter provider behavior is covered by unit tests:

- [packages/core/src/openrouter-provider.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/openrouter-provider.test.ts)
- [packages/ai/src/catalog.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/catalog.test.ts)
- [packages/ai/src/completeness.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/completeness.test.ts)

Run:

```bash
npm test
npm run typecheck
```
