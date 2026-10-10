# Gemini API Provider Guide (`gemini` provider)

This guide explains how to serve Google's Nano Banana image models through miaw-token — the official **Gemini API** (Google's Generative Language API) at `generativelanguage.googleapis.com`, keyed with an **AI Studio** `GEMINI_API_KEY` ([aistudio.google.com](https://aistudio.google.com)).

This is an **image-first connector**: it serves `POST /v1/images/generations` only — Google's Interactions API (`POST /v1beta/interactions`). Chat on the direct API is future scope; nothing on `/v1/chat/completions` routes here yet. It is distinct from the [Gemini Web bridge](/gemini-web) (`gemini-web`, the gemini.google.com chat riding `GEMINI_WEB_SESSION`) — different surface, different credential.

This is a local, single-user path. Do not expose it as a hosted or multi-user SaaS gateway.

## Important Boundary

Miaw Token only reads the API key you put in `GEMINI_API_KEY`. It does not read your Google account, AI Studio session, or billing page for this provider.

Requests are forwarded to the official endpoint:

- Interactions API: `POST https://generativelanguage.googleapis.com/v1beta/interactions` (default)

They authenticate with your AI Studio key in the `x-goog-api-key` header — **not** Bearer. Nothing else is attached — the request body is exactly `{model, input, response_format}` (the Interactions API is strict-schema and rejects any unknown parameter with 400 `"Unknown parameter 'n'."`, so the adapter never sends extras).

## Keys and billing

Google issues API keys from [AI Studio](https://aistudio.google.com) (a free Google account; **Create API key** — the key serves at `generativelanguage.googleapis.com`).

**Billing / free tier:** the image models are **paid only — no free tier**. Image generation bills per output image token (see the pricing table in [Image generation](#image-generation) below); thinking tokens bill by default alongside. Re-verify current terms on [ai.google.dev/gemini-api/docs/pricing](https://ai.google.dev/gemini-api/docs/pricing) — the numbers below are doc-sourced from that page.

## Setup

Quick path — the interactive helper explains the steps, opens AI Studio, and writes the pasted key:

```bash
npm run setup gemini
```

Manual setup: sign in at [aistudio.google.com](https://aistudio.google.com), create an API key, and paste it into `.env`:

```bash
GEMINI_API_KEY=your-gemini-key
ENABLE_GEMINI_PROVIDER=true
```

`ENABLE_GEMINI_PROVIDER` is default-on — set it to `false` to disable the provider. Optional base-URL override:

```bash
# default (leave unset): https://generativelanguage.googleapis.com
GEMINI_BASE_URL=
```

Start Miaw Token:

```bash
npm run dev
```

To connect third-party clients to this provider through Miaw Token, see [THIRD-PARTY-CLIENTS.md](THIRD-PARTY-CLIENTS.md).

## Models

The curated static set keeps the sidebar usable before the first live sync — all `kind: image`, served on the images surface only:

| Catalog id | Upstream model | Marketing name | Role |
| --- | --- | --- | --- |
| `gemini/gemini-nano-banana-2.1` (+ alias `image-fast-gm`) | `gemini-nano-banana-2.1` | Nano Banana 2.1 | workhorse — 1K/2K/4K |
| `gemini/gemini-3-pro-image` | `gemini-3-pro-image` | Nano Banana Pro | premium — interleaved text+image, 1K/2K/4K |
| `gemini/gemini-3.1-flash-lite-image` | `gemini-3.1-flash-lite-image` | Nano Banana 2 Lite | cheap tier — **1K only**, zero thinking tokens |

Un-curated upstream image ids (seen live on `/v1beta/models` 2026-10-11, intentionally not routed): `gemini-2.5-flash-image` (legacy), `gemini-3-pro-image-preview`, `nano-banana-pro-preview`, `gemini-3.1-flash-image`, `gemini-3.1-flash-image-preview`. The dynamic sync filters to exactly the curated trio (so `nano-banana-pro-preview` — no "image" substring — never misclassifies in the playground). The curated map is swappable in `packages/core/src/models.ts` when Google ships new ids.

## Image generation

Google serves image generation on the **Interactions API**, `POST https://generativelanguage.googleapis.com/v1beta/interactions` — same `GEMINI_API_KEY`, `x-goog-api-key` header. On Miaw Token the surface is `POST /v1/images/generations` (the OpenAI images shape), and its `model` field takes one of the curated statics above or the `image-fast-gm` alias.

The adapter validates and forwards the OpenAI-shaped body (an unsupportable value is an honest 400 `invalid_request`, never a silent default):

| Gateway param | Upstream | Rule |
| --- | --- | --- |
| `model` | `model` | curated trio / `image-fast-gm` alias |
| `prompt` | `input: [{type: 'text', text}]` | verbatim. Strict-schema note: the Interactions API rejects ANY unknown parameter with 400 `"Unknown parameter 'n'."` — the adapter sends exactly `{model, input, response_format}` |
| `size` `"WxH"` | `response_format.aspect_ratio` + `response_format.image_size` | TWO upstream keys: aspect_ratio snaps log-space over the 14-value set `1:1, 2:3, 3:2, 3:4, 4:3, 4:5, 5:4, 9:16, 16:9, 21:9, 1:8, 8:1, 1:4, 4:1` (the upstream 400 message enumerates them verbatim); image_size comes from the long edge: ≥4096 → `4K`, ≥2048 → `2K`, else `1K`. Examples: `1024x1024`→1:1@1K, `2752x1536`→16:9@2K, `5504x3072`→16:9@4K, `768x1376`→9:16@1K. Omitted → both keys omitted (upstream default 1K, near-16:9). Malformed → honest 400 `invalid_request` naming the set. **4K is available on our key/tier** (live: nb21 5504×3072, pro 5632×3072 — the roadmap's "4K availability" ⚠ is resolved). One per-model cap: `gemini-3.1-flash-lite-image` + long edge ≥2048 → honest 400 naming the 1K-only cap — its upstream 2K/4K lane answers a MISLEADING 404 `{"error":{"message":"Requested entity was not found.","code":"not_found"}}` (live-pinned); the adapter pre-empts it |
| `quality` | — | honest 400 `invalid_request` (no quality knob; `thinking_level` is a provider constant) |
| `response_format` | — | `b64_json` only, honest 400 on `url` — the Interactions envelope returns inline base64, no URL is ever produced |
| `output_format` | `response_format.mime_type` | `jpeg` (or omitted) only, honest 400 otherwise — the upstream validates `response_format.mime_type` and accepts exactly `'image/jpeg'` (`image/png` → 400 "Supported values: 'image/jpeg'", live-pinned). Output is ALWAYS JPEG |
| `n` | — | sequential server-side calls, cap 4, one image per interaction; partial failures return what succeeded, never padded; an interaction that interleaves multiple image blocks returns all its images (paid bytes never dropped) |
| (response) | `steps[].model_output[].content[]` | every image block (`{type:'image', data, mime_type:'image/jpeg'}`) collected → `data[].b64_json`; `created` synthesized locally — and **every image carries a Google SynthID watermark** (doc-sourced), never stripped |

**Response normalization:** bytes ride `steps[].content[]` blocks (`{type:'image', data: <b64>, mime_type:'image/jpeg'}`) across MULTIPLE `model_output` steps (thoughts arrive as separate signature-only steps); the adapter collects every image block → `data[].b64_json`; `created` is synthesized locally (upstream carries ISO strings). **Every image carries a Google SynthID watermark** (doc-sourced) — it is present in the returned bytes and the gateway does not strip it. Thinking bills by default (usage reports `total_thought_tokens`: observed nb21 284–889, pro 104–131, lite 0) — a per-image cost detail, not a gateway field.

**Observed latency** (live 2026-10-11, "a red cube on white background"): lite ~9s @1K; nb21 ~16-20s @1K, ~25s @2K, ~39s @4K; pro ~19-21s @1K, ~37s @2K, ~40s @4K. Rendered widths vary a little per generation at the same tier — 2K 16:9 came back 2752×1536 and 2816×1536 on different pro/nb21 calls (the tier and aspect were always exact; treat exact pixel counts as approximate, `size` is a two-key translation not a pixel guarantee).

**Pricing** (doc-sourced, [ai.google.dev/gemini-api/docs/pricing](https://ai.google.dev/gemini-api/docs/pricing), USD per 1M tokens; image cost = fixed output-image token count × rate):

| Model | Input | Output text/thinking | Output images | ≈ per image |
| --- | --- | --- | --- | --- |
| nano-banana-2.1 | $1.50 | $7.50 | $30 | 1K $0.034 (1120 tok) · 2K $0.050 (1680) · 4K $0.113 (3780) |
| gemini-3-pro-image | $2 | $12 | $120 | 1K/2K $0.134 (1120 either way) · 4K $0.24 (2000) |
| flash-lite-image | $0.25 | $1.50 | $30 | 1K $0.034 (1120) |

No free tier on the image models (paid only). Live token counts matched the page exactly (nb21 1120/1680/3780; pro 1120@2K, 2000@4K — pro bills 1120 for BOTH 1K and 2K, the page documents it).

Try it through the gateway (the gateway default is `b64_json`; decode the returned base64 into a file — note the `.jpg` extension, the output is always JPEG):

```bash
curl http://127.0.0.1:3000/v1/images/generations \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "gemini/gemini-nano-banana-2.1",
    "prompt": "a red cube on white background",
    "size": "1024x1024"
  }' | jq -r '.data[0].b64_json' | base64 --decode > image.jpg
```

Chat completions cannot serve the image ids — the connector has no chat methods at all (the Interactions API is the only wired surface) — so this images endpoint is their only surface on Miaw Token.

## Tradeoffs

- **b64-only**: the Interactions envelope returns inline base64 and never produces a URL, so `response_format: 'url'` is an honest 400.
- **JPEG-only**: the upstream accepts exactly `image/jpeg` and always returns JPEG — no format knob to expose.
- **No chat surface yet**: the connector is image-first — `POST /v1/images/generations` is its only gateway surface; chat on the direct API is future scope.
- **Edit and `tools` grounding are follow-up rounds per the roadmap**: reference-image input blocks / `previous_interaction_id` conversational editing, and google_search grounding, are documented upstream knobs deliberately not exposed in v1.
- **SynthID watermark**: every returned image carries Google's invisible SynthID watermark (doc-sourced) — it rides in the bytes and the gateway never strips it.
- Thinking bills by default on the paid models (the usage block reports `total_thought_tokens`; the lite tier reports 0) — worth remembering when comparing per-image costs.

## Common Failures

Each row: the trigger → the exact upstream envelope → what the gateway says (errors surface verbatim in the `Gemini image generation failed (<status>): <body>` shape):

| Trigger | Upstream envelope | What the gateway says |
| --- | --- | --- |
| Bad key | 400 classic googleapis envelope `{"error":{"code":400,"message":"API key not valid. Please pass a valid API key.","status":"INVALID_ARGUMENT"}}` — NOTE: numeric code + `status`, unlike the interactions envelope's string `code` | `Gemini image generation failed (400): API key not valid…` — create a fresh key in AI Studio |
| Bogus model id | 404 `not_found` with a helpful message — "Did you mean 'gemini-nano-banana-2.1'?" | Surfaced verbatim through the gateway's generic upstream-error wrap — a 500 `server_error` carrying the full `Gemini image generation failed (404): …` text (the cross-provider image-connector pattern; only the adapter's own param gates answer 400) |
| Content policy (copyright/recitation) | 400 `"Image generation blocked due to copyright/recitation. Please modify your input and retry."` — hit live on the innocuous prompt "a yellow star on white background" (2026-10-11, ~11s in, zero images in the interaction) | Same verbatim wrap — reword the prompt; the block is upstream's, not the key's or the adapter's |
| Invalid aspect ratio (defense-in-depth; the adapter snaps first) | 400 `invalid_request` enumerating the 14 values | Surfaced verbatim |
| Unknown parameter (library users building their own bodies) | 400 `"Unknown parameter 'n'."` | Surfaced verbatim |
| `gemini-3.1-flash-lite-image` at 2K/4K | Upstream answers a MISLEADING 404 `{"error":{"message":"Requested entity was not found.","code":"not_found"}}` — don't chase it | The adapter pre-empts it with its own honest 400 naming the 1K-only cap (see [Image generation](#image-generation)); drop the size to a ≤2048 long edge or pick `gemini-nano-banana-2.1` / `gemini-3-pro-image` for 2K/4K |
| `Provider unavailable: gemini` / model not found | — | `ENABLE_GEMINI_PROVIDER` is `false` — set it to `true` (or remove the opt-out) and restart |
| 401 `missing_provider_credentials` | — | `GEMINI_API_KEY` is unset or empty — set it to an API key from [aistudio.google.com](https://aistudio.google.com) |

## Automated Coverage

Gemini provider behavior is covered by unit tests:

- [packages/core/src/gemini-provider.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/gemini-provider.test.ts)
- [packages/ai/src/catalog.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/catalog.test.ts)
- [packages/ai/src/completeness.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/completeness.test.ts)

Run:

```bash
npm test
npm run typecheck
```
