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
| Tencent Hy-Image 3.5 Preview (image) | `hunyuan/hy-image-v3.5-preview` (2026-10-24 edit round — serves generation AND editing) |

The dynamic sync from `GET /models` is allowlisted to `hy4-preview` and `hy3` — `hy3-preview` was the third entry until the 2026-11-04 M4 sweep dropped it (absent from the intl 98-id catalog; it only ever existed on CN surfaces). `hy4` went GA upstream beside `hy4-preview` but is NOT curated: the chat pin hit 401006 (model not in this account's Online-Inference-Service console list — the per-model gate; flip the model's service on in the console and re-probe before curating). TokenHub's catalog also carries translation-only (`hy-mt2-*`) and roleplay (`hy-role` / `hunyuan-role-*`) families, which stay out. The curated map is swappable in `packages/core/src/models.ts` when Tencent ships new ids. The hy-image-v3 image static rides the same curated set (2026-10-10 image round) — image ids never enter the dynamic sync.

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
- Image **edit** is shipped — see [Image editing](#image-editing) below: `hy-image-v3` reference-conditioned editing on this same endpoint (its `images` param, 0–3 refs) plus the `hy-image-v3.5-preview` chat-protocol lane on `/v1/wand/hunyuan-image/v35-generation` (which also serves v3.5 **generation** — the static `hunyuan/hy-image-v3.5-preview` answers both surfaces; live-verified 2026-10-24).
- The `image` reference params, `seed`, `footnote`, and `revise` are documented upstream knobs deliberately not exposed as gateway params in v1.
- A `HUNYUAN_BASE_URL` override moves the image path with chat — the `/wand/hunyuan-image/v3-generation` and `/v35-generation` paths ride the same base (CN-surface routing is hermetic-tested only; no CN key exercised).

Chat completions cannot serve `hy-image-v3` — the id never enters the dynamic sync (the allowlist keeps the chat pair) — so this images endpoint is its only surface on Miaw Token.

## Image editing

Shipped 2026-10-24 (edit campaign E4; every fact below live-probed on our key that day). Hunyuan edits are **reference-conditioned**: every provided image conditions the render and the prompt describes the change — there is no region mask (`mask` → honest 400). Two lanes sit behind the same `POST /v1/images/edits` gateway surface, dispatched on the model id:

| Lane | Static | Upstream endpoint | References | What "edit" means |
| --- | --- | --- | --- | --- |
| v3 | `hunyuan/hy-image-v3` (+`image-fast-hy` alias) | same `/v1/wand/hunyuan-image/v3-generation` body plus `images[]` | **≤3** (live-pinned: 4 refs → 400 `"image count should be less than 3"` — the upstream message is loosely worded; 3 refs returned 200) | the references condition the generation; identity preserved, scene follows the prompt (vision-verified live: blue-circle subject kept, red party hat added) |
| v3.5 | `hunyuan/hy-image-v3.5-preview` | `/v1/wand/hunyuan-image/v35-generation` — chat-protocol | **≤20** (documented; live-verified at 1) | same reference-conditioning, but the v3.5 upstream is **agentic**: it reasons, calls an internal `generate` tool with its own recaption, and answers with the edited image |

Gateway parameter mapping (both lanes):

| Gateway param | Rule |
| --- | --- |
| `image` | base64 string or array; **raw base64 passes upstream verbatim** (both lanes accepted it live), `data:` URLs unwrap to the raw payload, `http(s)://` URLs pass verbatim (documented upstream). Empty/blank references → honest 400 naming the index; over the lane's ceiling → honest 400 naming the limit |
| `mask` | honest 400 — reference-conditioned editing, no region mask upstream |
| `quality` | honest 400 (no knob on either model) |
| `n` | honest 400 unless 1/omitted — one image per call |
| `response_format` | `b64_json` only. v3 links are the 12-hour signed no-ACAO COS URLs (see generation); the v3.5 links proved **single-use-ish** — a re-fetch minutes after the first download answered 403 `SignatureDoesNotMatch` while v3 links stayed fetchable (live 2026-10-24). The gateway downloads inline in the same call, so clients are unaffected either way |
| `size` | validated then passed through verbatim — v3 rules (512–2048/side, ≤1,048,576 px) on the v3 lane; **v3.5 rules 256–8192/side, ≤16,777,216 px (4K)** on the v3.5 lane |
| `output_format` | forwarded verbatim (accepted-and-ignored upstream — live 200 on v3.5 with `jpeg` requested, PNG returned, same tolerance as v3) |

**The v3.5 response is a chat-shaped JSON.** The reply is a single JSON body shaped like one SSE chunk (`object: "image.chat.completion.chunk"`, `round: 0`): the final image rides `choices[0].delta.image` (`url`, `width`, `height`, `source`), and an `assembled_history` array carries the agentic transcript (assistant reasoning + the internal `generate` tool call with its recaption + the tool's intermediate image + a closing assistant message). The gateway maps `delta.image.url` → `data[0].b64_json` (server-side download, immediately) and drops the transcript — no `revised_prompt` field exists on this lane. The upstream `model` echo drifts across internal builds (`HY-Image-3.5-Preview-4090-Tob-v1.1` / `-v1.2` observed within one session) — cosmetic, not mapped.

Errors: both lanes share generation's channels — real HTTP errors verbatim (`Hunyuan image editing failed (<status>): <body>`, the body carries `request_id`), the in-band HTTP-200 `error` envelope (moderation, code 1002) surfaced verbatim, and an image-less agentic answer (text-only refusal) surfaces as an honest `response contained no image` error instead of an empty success.

**Pricing (flat per image, refs included):** v3 edits bill the same 20,000 tokens = **$0.032** as generation — 1 ref and 3 refs both billed exactly 20,000 live; v3.5 bills **15,000 tokens = $0.024** for both generation and editing (at USD 1.6/M) — the newer model is cheaper AND faster (~8–10s vs ~13–15s live). The v3.5 lane rewrites prompts intrinsically (the agentic recaption) — `revise`-style behavior without the flag; v3 keeps its `revise` constant off.

**v3.5 generation note:** the same static serves `POST /v1/images/generations` — the body is the chat protocol with a single text part, the envelope mapping identical to edits. When `size` is omitted the model picks within its `generate_max_pixels` tier (default ~2.25MP; 4K needs an explicit `size`).

Try an edit through the gateway (decode the returned base64 into a file):

```bash
curl http://127.0.0.1:3000/v1/images/edits \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "hunyuan/hy-image-v3.5-preview",
    "prompt": "put a red party hat on the subject",
    "image": "data:image/png;base64,<YOUR_IMAGE>",
    "size": "1024x1024"
  }' | jq -r '.data[0].b64_json' | base64 --decode > edited.png
```

Notes and quirks (live-probed 2026-10-24 unless stated):

- **Raw base64 is the native reference dialect** — v3's `images[]` and v3.5's `image_url.url` both took unwrapped base64 live; the adapter still accepts `data:` URLs (unwrapped) and passes `http(s)` through for callers who already host images.
- **The v3 ref-cap message is off by one in wording** — 4 refs answer `"image count should be less than 3"` yet 3 refs succeed; the real ceiling is ≤3 (docs' 0–3 confirmed).
- **v3.5 links are not currency** — beyond the no-ACAO issue shared with v3, a v3.5 final URL 403'd (`SignatureDoesNotMatch`) on a second fetch minutes after its first download, while a v3 URL from the same session stayed fetchable. b64-only is the only honest surface; the gateway's same-call download makes this invisible to clients.
- **The agentic transcript is droppable weight** — `assembled_history` (reasoning, recaption, intermediate tool image on an internal Guangzhou bucket) has no gateway mapping; only `choices[0].delta.image` does.
- **Multi-turn editing exists upstream but is out of scope** — v3.5 documents feeding the response's `assembled_history` back for iterative edits; the gateway surface is stateless (single-turn reference-conditioned editing), like every other edit connector.
- The intermediate tool image URL inside `assembled_history` points at an internal `hunyuan-image-result-tob-*.cos.ap-guangzhou.myqcloud.com` bucket — never fetched by the gateway.

## Audio (TTS + ASR) — not served (parked, probe-pinned 2026-10-27)

TokenHub's /models lists a 15-id audio mall on our key (`indextts-2`,
`mureka-music-v9`, `wand-dubbing-sts-v1`, `wand-dubbing-clone-v1/v2`,
`hy-asr-3.0-preview`, `wand-asr-v1`, the `minimax-speech-02/2.6/2.8`
family, `minimax-voice-clone/design` — all `"online"` and priced, e.g.
indextts-2 ≈ $1.6/1M tokens), and the audio campaign's Phase 4 round
probed every plausible serving lane on the funded key. **None is
publicly callable** — the connector has no audio methods and its honest
`unsupported_operation` 400 is the truthful answer:

- **Chat lane**: `/v1/chat/completions` with `model:"indextts-2"` → 400
  `"The model or service ID indextts-2 does not exist"` — the audio ids
  are not chat-routable services.
- **OpenAI-shaped audio**: `/v1/audio/speech` + `/v1/audio/transcriptions`
  → `404 page not found` (no route on the gateway host).
- **The `/api/` async task family** (documented for video:
  `/api/video/submit` + `/api/video/query`) rejects audio models as
  nonexistent services, and no `/api/audio|tts|speech|asr/…` route
  exists — the family is video-only.
- **The `/wand/` router** (our image lane's family) has an audio
  service skeleton registered — families `tts`, `dubbing`,
  `minimax-tts`, with a `POST /v1/wand/<service>/<request_type>_<version>`
  submit shape (GET answers `"submit requires POST"`, so a task-query
  shape exists too) — but every action form probed (sync/async × v0–v9
  across all three services and ~70 other request_type words) answers
  `400 {"code":"400001","message":"service \"tts\": action \"…\" not
  allowed"}`. The vocabulary is unpublished; nothing is enabled.
- Nothing in the CN or intl docs (invocation guides cover
  text/image/video/3D only), the TokenHub CLI states text-to-speech
  models are unsupported, and the community (Cherry Studio, MaxKB,
  GitHub at large) has no mall-audio calls.

**Re-open triggers**: a TokenHub audio invocation guide (CN product 1823
or intl product 1300), or the wand actions lighting up (a one-probe
re-check: `POST /v1/wand/tts/sync_v1` — "not allowed" flipping to a
param error is the signal). Full probe trail in
`docs/AUDIO-ROADMAP.md` spec #11.

## Local Integration Test

All hunyuan surfaces below were crosschecked live with a funded key on 2026-10-02 (intl TokenHub, Singapore; re-verified end-to-end 2026-10-06 with the same key — catalog unchanged, integration 2/2, card Test, streamed round-trip): `GET /v1/models` (the 86-id multi-vendor TokenHub catalog; the allowlist carves out exactly the Hunyuan chat pair), `/v1/chat/completions` non-stream on hy4-preview (model echo, `reasoning_content` in the message, usage with `completion_tokens_details.reasoning_tokens` + `prompt_tokens_details.cached_tokens`), SSE on hy4-preview (role frame → `reasoning_content` deltas → content deltas → finish_reason frame → **trailing choices-empty usage chunk** — usage rides ONLY there, no inline copy like kimi's — then `data: [DONE]`), the bad-key bodies per surface, the `MIAW_INTEGRATION=1` cases (2/2), the playground Test action ("✓ works") and a real streamed chat round-trip through the web UI, and this page at `/docs/hunyuan`. The image surface was live-verified 2026-10-10 (see [Image generation](#image-generation)): service-gate probe GREEN, gateway happy path (11s → real 1024×1024 PNG), size passthrough exact at off-preset 1448×724 and extreme 2048×512, alias routing, all five honest-400 envelopes, the in-band moderation channel surfaced verbatim end-to-end, `kind` + capabilities on `/v1/ai/providers`, and a hy4-preview chat regression. The image-EDIT surface was live-verified 2026-10-24 (edit campaign E4 — see [Image editing](#image-editing)): both lanes round-tripped through the gateway (v3 200/11.5s with the `revised_prompt` echo; v3.5 200/9.2s), both edits vision-verified, all honest-400 envelopes verbatim, the `MIAW_INTEGRATION=1` suite gained two edit cases (hunyuan 4/4 with the chat regression + identity crosscheck), and the playground lists the new `hunyuan/hy-image-v3.5-preview` static (Tencent family, image classification) with the card Test action green. If a page here 404s after editing guides, rebuild the site (`npm run docs:site`) — the gateway serves the built dist.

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

Expected: the response includes the curated `hunyuan/hy4-preview` and `hunyuan/hy3` ids (`hy3-preview` left the allowlist 2026-11-04 — the international TokenHub surface never listed it).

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
