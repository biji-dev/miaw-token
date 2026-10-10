# Hunyuan Provider Guide (`hunyuan` provider)

This guide explains how to serve Tencent's Hunyuan models through miaw-token — the official, pay-per-token API surface of Tencent's TokenHub platform, defaulting to the **international gateway** at `tokenhub-intl.tencentcloudmaas.com/v1` (tencentcloud.com accounts).

Tencent's upstream API is OpenAI-compatible (`/chat/completions` + `/models`). Miaw Token rides the chat surface: the same thin dedicated adapter used for the DeepSeek, MiMo, OpenRouter, Grok, and Kimi connectors, pointed at `https://tokenhub-intl.tencentcloudmaas.com/v1` by default.

This is a local, single-user path. Do not expose it as a hosted or multi-user SaaS gateway.

## Important Boundary

Miaw Token only reads the API key you put in `HUNYUAN_API_KEY`. It does not read your Tencent Cloud account, console session, or billing page for this provider.

Requests are forwarded to the official endpoint:

- OpenAI protocol: `POST https://tokenhub-intl.tencentcloudmaas.com/v1/chat/completions` (default)

They authenticate with your Hunyuan key as a Bearer token. Nothing else is attached — the request body is plain OpenAI chat completions (`model`, `messages`, `temperature`, `max_tokens`, `stream`, plus `stream_options: { include_usage: true }` on streams).

## Keys and billing

Tencent runs **three surfaces** for Hunyuan, tied to separate account systems:

| Surface | Base URL | Key console | Error style |
| --- | --- | --- | --- |
| **TokenHub international (default here)** | `https://tokenhub-intl.tencentcloudmaas.com/v1` | [console.tencentcloud.com/tokenhub/apikey](https://console.tencentcloud.com/tokenhub/apikey) | gateway-style `401001`/`401002`, `source: "gateway"` |
| CN TokenHub platform | `https://tokenhub.tencentmaas.com/v1` | [console.cloud.tencent.com/tokenhub/apikey](https://console.cloud.tencent.com/tokenhub/apikey) | gateway-style `401001`/`401002` |
| CN Hunyuan console | `https://api.hunyuan.cloud.tencent.com/v1` | [console.cloud.tencent.com/hunyuan/api-key](https://console.cloud.tencent.com/hunyuan/api-key) | OpenAI-style (`invalid_api_key`) |

**International accounts (tencentcloud.com)** — the default path: sign in at [console.tencentcloud.com](https://console.tencentcloud.com), open the [TokenHub API Key page](https://console.tencentcloud.com/tokenhub/apikey), **select your region at the top**, click **Create a Key**, and copy it. Requires the TokenHub service activated on the account. Hunyuan is **pay-per-token** — requests bill against your Tencent Cloud account (TokenHub's tagline: one OpenAI-compatible API, one key, one bill — it also brokers DeepSeek/GLM/Kimi/MiniMax, which this connector deliberately stays out of; those have their own connectors).

**CN accounts (cloud.tencent.com)** are a separate account system needing CN-ID real-name verification; a CN key rides one of the two CN surfaces above via `HUNYUAN_BASE_URL`.

**Model access is service-gated.** A valid key alone is not enough: TokenHub routes every call through an **Online Inference Service**, and the platform default service carries the model's own name. Before calling a model, **activate TokenHub** ([console.tencentcloud.com/tokenhub/models](https://console.tencentcloud.com/tokenhub/models), on-screen prompts) and **enable pay-as-you-go for each model** in the console's Online Inference list. Also check the key's **Accessible Range** (`Select All` covers every model/service under the account; `Defined Range` only the picked ones) and keep the key's **region** consistent with where the services live — otherwise calls answer **HTTP 402 `401006`** ("The service ID does not exist, or the model does not match the service") even though `GET /models` lists the model. The `/models` listing itself needs only the key.

**Legacy TC3 API decommission — 2026-12-21.** The old TC3-signed OpenAPI at `hunyuan.tencentcloudapi.com` (authenticated with a SecretId/SecretKey pair from the CAM console) **decommissions 2026-12-21**. This connector does not use it, and TC3 credential pairs **do not work** as Bearer keys on any of the new endpoints — live-verified 2026-10-01 (a SecretId/SecretKey pair pasted as a Bearer key gets a 401). If you are still on TC3 keys, migrate: create a TokenHub API key as above.

## Setup

Quick path — the interactive helper explains the steps, opens the console, and writes the pasted key:

```bash
npm run setup hunyuan
```

Manual setup: sign in at the [TokenHub API Key page](https://console.tencentcloud.com/tokenhub/apikey) (international) or the [CN Hunyuan console](https://console.cloud.tencent.com/hunyuan/api-key), create an API key, and paste it into `.env`:

```bash
HUNYUAN_API_KEY=your-hunyuan-key
ENABLE_HUNYUAN_PROVIDER=true
```

Optional override (required for CN-account keys, which the default international gateway rejects):

```bash
# CN Hunyuan console: https://api.hunyuan.cloud.tencent.com/v1
# CN TokenHub platform: https://tokenhub.tencentmaas.com/v1
HUNYUAN_BASE_URL=https://api.hunyuan.cloud.tencent.com/v1
```

Start Miaw Token:

```bash
npm run dev
```

To connect third-party clients to this provider through Miaw Token, see [THIRD-PARTY-CLIENTS.md](THIRD-PARTY-CLIENTS.md).

## Models

The curated static set keeps the sidebar usable before the first live sync:

| Model | Curated id |
| --- | --- |
| Tencent Hy4 Preview | `hunyuan/hy4-preview` |
| Tencent Hy3 | `hunyuan/hy3` |
| Tencent Hy-Image 3.0 (image) | `hunyuan/hy-image-v3` (+ `image-fast-hy` alias) |

The dynamic sync from `GET /models` is allowlisted to `hy4-preview`, `hy3`, and `hy3-preview` — the international docs (product/1300 Hy API Guide) list only the first two, while `hy3-preview` exists on the CN surfaces, so it routes only when the live catalog actually lists it. TokenHub's catalog also carries translation-only (`hy-mt2-*`) and roleplay (`hy-role` / `hunyuan-role-*`) families, which stay out. The curated map is swappable in `packages/core/src/models.ts` when Tencent ships new ids. The hy-image-v3 image static rides the same curated set (2026-10-10 image round) — image ids never enter the dynamic sync.

hy4-preview is the flagship (770B total / 49B active parameters; 1M context, 960k max input, 64k max output; agent/coding-oriented per Tencent's release notes) and also speaks the OpenAI Responses and Anthropic Messages protocols upstream. hy3 is the balanced workhorse (256k context). The chat models think by default — the international docs put the default reasoning effort at **high** (the CN doc documents `low` for hy3/hy3-preview); reasoning deltas stream as `reasoning_content` and are forwarded when present. **Reasoning and the answer share the `max_tokens` budget** (the CN guide recommends ≥16000 tokens on thinking-enabled ids; the integration generate+stream cases budget 4096 to keep thinking latency in seconds, while the identity crosscheck keeps 16384) — a small budget truncates or empties the answer.

## Image generation

Tencent serves image generation on TokenHub's wand endpoint, `POST https://tokenhub-intl.tencentcloudmaas.com/v1/wand/hunyuan-image/v3-generation` — model `hy-image-v3` — with the same `HUNYUAN_API_KEY` Bearer key and TokenHub base as chat completions. Note the endpoint difference vs chat: the image surface lives under `/v1/wand/hunyuan-image/`, not an OpenAI-style `/v1/images` path. On Miaw Token the surface is still `POST /v1/images/generations` (the OpenAI images shape), and its `model` field takes the curated static `hunyuan/hy-image-v3` or the `image-fast-hy` alias. The service gate that gates chat models also gates this one — it was open on our account 2026-10-10 (a bare probe answered 200 in ~10s).

The adapter validates and forwards the OpenAI-shaped body (an unsupportable value is an honest 400 `invalid_request`, never a silent default):

| Gateway param | Upstream | Rule |
| --- | --- | --- |
| `model` | `model` | `hy-image-v3` (static + alias) |
| `prompt` | `prompt` | verbatim; documented ceiling 8192 characters |
| `size` `"WxH"` | `size` | validated then passed through VERBATIM — each side 512–2048 and total pixels at most 1,048,576 (the documented 1024×1024 area cap; `2048x512` and `512x2048` are the legal extremes, `2048x1024` is over). No snapping: upstream takes any legal pixel pair, not just presets. Omitted → no key, and the model picks from its 37-preset menu by aspect-ratio hints in the prompt (a neutral prompt yields 1024×1024, live-probed). Malformed or out-of-rule → honest 400 `invalid_request` naming the rules |
| `response_format` | — | `b64_json` only. The upstream always returns a **12-hour signed Tencent COS URL**; the gateway downloads it server-side (node fetch needs no auth — the signature is self-contained) and inlines the bytes. `url` is an honest 400: the links carry no `Access-Control-Allow-Origin` (live-probed 2026-10-10 — browser `fetch()` from a client app is CORS-blocked, matching Tencent's "browser access may be rejected" warning) and expire in 12 hours, so they are not stable client currency |
| `quality` | — | honest 400 `invalid_request` (hy-image-v3 has no quality knob) |
| `n` | — | honest 400 `invalid_request` — hy-image-v3 generates **one image per call** (n is not an upstream parameter; a server-side loop is a possible follow-up) |
| `output_format` | `output_format` | forwarded verbatim when set (grok/minimax-round precedent) |

The reply arrives synchronously and the gateway maps it onto the OpenAI images shape: each `data[].url` becomes a `data[].b64_json` (server-side download), and `data[].revised_prompt` rides along when present — note it is an ECHO of the prompt unless the upstream rewrite ran (live-probed: the field is present even with no `revise` requested). `created` comes from the upstream envelope. The envelope's `id`, `request_id`, and `tokenhub_usage` have no gateway fields — documented only here.

Errors surface verbatim in the `Hunyuan image generation failed (<status>): <body>` shape (the body carries `request_id` for Tencent support). The documented codes:

| Code | Meaning |
| --- | --- |
| `400` | request format incorrect (size rules, prompt length, model name) — live-observed on the area cap: `{"error":{"code":"400","message":"图片面积不能超过1024x1024"},"request_id":…}` in ~3s |
| `401` | authentication failed |
| `422` | input/output moderation failed (content safety block) — documented but NOT observed live; see the 200 in-band channel below |
| `429` | concurrent-request limit exceeded |
| `500` | internal error — retry, then contact support with `request_id` |
| `200` + `error` envelope | **in-band failure channel (live-found 2026-10-10)** — content-moderation rejections arrive as HTTP **200** with `{"RequestId":…,"error":{"message":"type:business, code:1002, msg:Input Prompt violates policy","type":"server_error","code":"internal_server_error"}}` and no `data[]` (~1s, unbilled). The gateway surfaces the body verbatim, so the policy message and the capitalized `RequestId` trace ride along. Note the trace field is `RequestId` here vs `request_id` on real HTTP errors |

Billing: **20,000 tokens per image at USD 1.6/million tokens = USD 0.032/image** (TokenHub model pricing, product 1300/78937) — hy-image-v3 has one token price regardless of size. The live probe's `tokenhub_usage.total_tokens` matched exactly (20,000 on a 1024×1024 default). Postpaid mode settles hourly against the Tencent Cloud account.

Try it through the gateway (the gateway default is `b64_json`; decode the returned base64 into a file):

```bash
curl http://127.0.0.1:3000/v1/images/generations \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "hunyuan/hy-image-v3",
    "prompt": "a red cube on white background",
    "size": "1024x1024"
  }' | jq -r '.data[0].b64_json' | base64 --decode > image.png
```

Notes and quirks (live-probed 2026-10-10 unless stated):

- **`quality`, `n > 1`, and `response_format: "url"` are honest 400s** `invalid_request` — hy-image-v3 has no quality knob, generates one image per call, and its signed URLs are not client currency.
- **The area cap is the trap** — sides may span 512–2048 but total pixels may not exceed 1,048,576: `2048x512` is legal, `2048x1024` is not. The 400 message names this.
- **`size` is passthrough, not snap** — unlike grok/minimax/zai-web (ratio-snapping providers), upstream takes any legal pixel pair; the gateway validates and forwards verbatim. Live-proof 2026-10-10: an off-preset `1448x724` request returned exactly 1448×724 px, and `2048x512` returned exactly 2048×512.
- **Latency ~10s** for the size-omitted 1024×1024 default on the 2026-10-10 probe; the documented `revise` rewrite adds ~11s. `revise`, `seed`, and `footnote` (≤16-char watermark) are provider constants in v1 — never sent; the default output carries Tencent's watermark.
- **The signed URL works from servers, not browser JS** — plain node fetch/curl GET the COS link fine (no auth), but no `Access-Control-Allow-Origin` rides along and `Content-Disposition: attachment` is set; hence the b64-only gateway surface.
- **Moderation rides an in-band 200 channel, not 422** — live 2026-10-10: a policy-violating prompt was rejected in ~1s (unbilled) as HTTP 200 + the `error` envelope above; the documented 422 never appeared. Same tolerance class as MiniMax's in-band `base_resp` failures.
- **`output_format` is accepted-and-ignored** — live 2026-10-10: requested `jpeg`, got PNG (`.png` URL, `image/png`, PNG magic bytes) — same tolerance as xAI at 1k/1.5k, MiniMax image-01, and OpenRouter's nano-banana.
- **Pricing is flat per image** — live 2026-10-10: `tokenhub_usage.total_tokens` = 20,000 identically at 1024×1024, 1448×724, and 2048×512 — hy-image-v3 has no size tiers (the pricing doc confirms: no resolution distinction, unlike v3.5's 1K/2K/4K ladder).
- Image **edit** is a follow-up round, not shipped here: `hy-image-v3.5-preview` on `/v1/wand/hunyuan-image/v35-generation` (chat-protocol multi-turn editing, up to 20 refs ≤10MB, 4K sizes) — plus v3's own `images` reference param (0–3).
- The `image` reference params, `seed`, `footnote`, and `revise` are documented upstream knobs deliberately not exposed as gateway params in v1.
- A `HUNYUAN_BASE_URL` override moves the image path with chat — the `/wand/hunyuan-image/v3-generation` path rides the same base (CN-surface routing is hermetic-tested only; no CN key exercised).

Chat completions cannot serve `hy-image-v3` — the id never enters the dynamic sync (the allowlist keeps the chat pair) — so this images endpoint is its only surface on Miaw Token.

## Local Integration Test

All hunyuan surfaces below were crosschecked live with a funded key on 2026-10-02 (intl TokenHub, Singapore; re-verified end-to-end 2026-10-06 with the same key — catalog unchanged, integration 2/2, card Test, streamed round-trip): `GET /v1/models` (the 86-id multi-vendor TokenHub catalog; the allowlist carves out exactly the Hunyuan chat pair), `/v1/chat/completions` non-stream on hy4-preview (model echo, `reasoning_content` in the message, usage with `completion_tokens_details.reasoning_tokens` + `prompt_tokens_details.cached_tokens`), SSE on hy4-preview (role frame → `reasoning_content` deltas → content deltas → finish_reason frame → **trailing choices-empty usage chunk** — usage rides ONLY there, no inline copy like kimi's — then `data: [DONE]`), the bad-key bodies per surface, the `MIAW_INTEGRATION=1` cases (2/2), the playground Test action ("✓ works") and a real streamed chat round-trip through the web UI, and this page at `/docs/hunyuan`. The image surface was live-verified 2026-10-10 (see [Image generation](#image-generation)): service-gate probe GREEN, gateway happy path (11s → real 1024×1024 PNG), size passthrough exact at off-preset 1448×724 and extreme 2048×512, alias routing, all five honest-400 envelopes, the in-band moderation channel surfaced verbatim end-to-end, `kind` + capabilities on `/v1/ai/providers`, and a hy4-preview chat regression. If a page here 404s after editing guides, rebuild the site (`npm run docs:site`) — the gateway serves the built dist.

**Thinking latency scales with `max_tokens`.** Reasoning and the answer share the budget, and the model allocates thinking proportional to it: with `max_tokens: 16384` a trivial prompt ran 175-300s+; at `4096` the same prompt answers in ~3-7s. Budget tightly for short tasks. Also note each model is a **separately gated Online Inference Service**: a key with only hy4-preview enabled gets `402 401006` on hy3 until that service is enabled too.

The integration suite carries a generate + stream case on `hunyuan/hy4-preview` plus an identity crosscheck; both run only with `MIAW_INTEGRATION=1` and a funded key in `.env`:

```bash
MIAW_INTEGRATION=1 npx vitest run packages/server/src/library-integration.test.ts
```

List models through the gateway:

```bash
curl http://127.0.0.1:3000/v1/models \
  -H "Authorization: Bearer dev-local-key"
```

Expected: the response includes the curated `hunyuan/hy4-preview` and `hunyuan/hy3` ids (`hy3-preview` stays curated but only routes when the live catalog lists it — the international TokenHub surface does not; verified 2026-10-07).

Call the OpenAI-compatible endpoint:

```bash
curl http://127.0.0.1:3000/v1/chat/completions \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "hunyuan/hy4-preview",
    "max_tokens": 16384,
    "messages": [{ "role": "user", "content": "Reply with exactly: miaw hunyuan ok" }]
  }'
```

Expected: HTTP 200, the reply contains the model answer, and `model` echoes the upstream `hy4-preview` id. Remember the call bills your Tencent Cloud account.

Both `/v1/chat/completions` (OpenAI clients) and `/v1/messages` (Anthropic clients, translated through the chat endpoint) work:

```bash
ANTHROPIC_BASE_URL=http://127.0.0.1:3000 \
ANTHROPIC_API_KEY=dev-local-key \
claude -p "hello" --model hunyuan/hy4-preview
```

## Tradeoffs

- **No key-status surface**: the Hunyuan API has no credit/usage endpoint wired here, so the playground's Test action shows the chat result only.
- Hunyuan chat models **think by default** (reasoning effort defaults to **high** per the international docs; `low` on CN hy3 ids): reasoning deltas (`reasoning_content`) stream before the answer and reasoning tokens bill as output. Streaming usage is requested via `stream_options: { include_usage: true }` from the first call; per the TokenHub docs usage rides a trailing choices-empty chunk just before `data: [DONE]` (OpenAI convention), so the closing chunk is deferred to the end of the stream to carry it. **Live-verified 2026-10-02:** usage rides ONLY the trailing chunk (no inline copy on the finish frame, unlike Moonshot), and `reasoning_tokens` is broken out in `completion_tokens_details`.
- **Thinking latency scales with `max_tokens`**: 16384-budget calls on trivial prompts ran minutes; a 4096 budget answers in seconds. Keep budgets tight for short tasks (the integration cases use 4096).
- **`max_tokens` is shared** between reasoning and the answer on thinking-enabled ids — budget ≥16000 or answers come back empty/truncated.
- Tool calls are forwarded since the 2026-10-08 tools round (OpenAI passthrough, hermetic-tested — no live tool round trip yet). `reasoning_effort` and other advanced fields are still not forwarded — a per-call effort parameter like deepseek's would be the natural follow-up.
- Model ids rotate: the curated trio is docs-backed (TokenHub 混元调用指南) and the live `/models` listing is the final word — the roadmap records the live-verified catalog once confirmed.
- The yuanbao web-chat bridge (`yuanbao.tencent.com` free-tier riding) is deliberately deferred; see the provider roadmap, Surface B.

## Common Failures

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `Provider unavailable: hunyuan` or model not found | `ENABLE_HUNYUAN_PROVIDER` is `false`. | Set `ENABLE_HUNYUAN_PROVIDER=true` (or remove the opt-out) and restart. |
| 401 `missing_provider_credentials` | `HUNYUAN_API_KEY` is unset or empty. | Set it to a key from the [TokenHub API Key page](https://console.tencentcloud.com/tokenhub/apikey). |
| 401 `401001`/`401002` `source: "gateway"` (live-verified on the intl default) | Key invalid — including legacy TC3 SecretId/SecretKey pairs, which never work here — or a CN key hitting the international default. | Create a key in the matching console; for a CN-account key set `HUNYUAN_BASE_URL` to that CN surface (see the table above). |
| 401 `invalid_api_key` "Incorrect API key provided" (live-verified on the CN Hunyuan surface) | CN Hunyuan-console key rejected — invalid, revoked, or used against the wrong surface. | Replace the key (console → API Key Management) or point `HUNYUAN_BASE_URL` at the surface that issued it. |
| Console won't let you create a key | CN console needs CN-ID real-name verification; intl console needs the TokenHub service activated. | Use the console matching your account system (intl: tencentcloud.com; CN: cloud.tencent.com), or route via OpenRouter's `tencent/hy4-preview`. |
| 402 `401006` `CodeInvalidEndpoint` "The service ID does not exist…" (live-verified 2026-10-02) | Model access is service-gated: TokenHub not activated, pay-as-you-go not enabled for the model, or the key's Accessible Range/region excludes the service. | Activate TokenHub ([console.tencentcloud.com/tokenhub/models](https://console.tencentcloud.com/tokenhub/models)), enable the model in the Online Inference list, and re-create the key with `Select All` in the matching region. `GET /models` can list a model that is not yet callable. |
| 402 / insufficient balance | Account balance spent. | Top up on the Tencent Cloud billing page. |
| `Hunyuan request failed (4xx): <body>` | Upstream rejected the request — the body is surfaced verbatim. | Read the body; it names the failing field (usually model id or key). |
| 200 but empty content | `max_tokens` too small for the shared reasoning budget. | Raise `max_tokens` to ≥16000 (the integration tests use 16384). |

## Automated Coverage

Hunyuan provider behavior is covered by unit tests:

- [packages/core/src/hunyuan-provider.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/hunyuan-provider.test.ts)
- [packages/ai/src/catalog.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/catalog.test.ts)
- [packages/ai/src/completeness.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/completeness.test.ts)

Run:

```bash
npm test
npm run typecheck
```
