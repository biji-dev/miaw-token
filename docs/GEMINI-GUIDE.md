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

The curated static set keeps the sidebar usable before the first live sync — images on the images surface, TTS on the speech surface:

| Catalog id | Upstream model | Marketing name | Role |
| --- | --- | --- | --- |
| `gemini/gemini-nano-banana-2.1` (+ alias `image-fast-gm`) | `gemini-nano-banana-2.1` | Nano Banana 2.1 | workhorse — 1K/2K/4K |
| `gemini/gemini-3-pro-image` | `gemini-3-pro-image` | Nano Banana Pro | premium — interleaved text+image, 1K/2K/4K |
| `gemini/gemini-3.1-flash-lite-image` | `gemini-3.1-flash-lite-image` | Nano Banana 2 Lite | cheap tier — **1K only**, zero thinking tokens |
| `gemini/gemini-3.8-flash-tts` | `gemini-3.8-flash-tts` | Gemini 3.8 Flash TTS | TTS — 30 prebuilt voices, WAV |
| `gemini/gemini-3.8-flash-lite-tts` | `gemini-3.8-flash-lite-tts` | Gemini 3.8 Flash Lite TTS | TTS — cheaper audio-out tier |

Un-curated upstream image ids (seen live on `/v1beta/models` 2026-10-11, intentionally not routed): `gemini-2.5-flash-image` (legacy), `gemini-3-pro-image-preview`, `nano-banana-pro-preview`, `gemini-3.1-flash-image`, `gemini-3.1-flash-image-preview`. Un-curated TTS ids: `gemini-3.1-flash-tts-preview` + the 2.5 preview pair (older tiers). The dynamic sync filters to exactly the curated image trio (so `nano-banana-pro-preview` — no "image" substring — never misclassifies in the playground); the TTS statics ride the statics registry only. The curated map is swappable in `packages/core/src/models.ts` when Google ships new ids.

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

## Image editing

The same **Interactions API** endpoint also does reference-image editing — on Miaw Token the surface is `POST /v1/images/edits` (the OpenAI images-edits shape) with `model` from the same curated trio / `image-fast-gm` alias. Editing is **STATELESS**: each request is a fresh interaction whose `input` carries the prompt text block followed by one or more INLINE image blocks `{type: 'image', mime_type, data: <base64>}` — the upstream's `previous_interaction_id` conversational form is deliberately not exposed (a follow-up edit is just another request with the prior output as a reference).

What "edit" means here: **reference-conditioned generation** — every provided image conditions the output (identity, objects, style), and the prompt directs the change. This is neither xAI's `<IMAGE_n>` prompt-addressing nor MiniMax's single character-identity i2i: multiple references blend (live-verified: a tabby-with-scarf reference + an autumn-forest watercolor reference → the same cat rendered in that forest, in that style).

| Gateway param | Upstream | Rule |
| --- | --- | --- |
| `image` (string \| string[]) | `input: [text block, …image blocks]` | base64 string collapses to one reference; array keeps order. Per reference: bare base64 → mime sniffed from magic bytes (`iVBOR…` png, `/9j/…` jpeg, `R0lGO…` gif, `UklGR…` webp, default png); `data:<mime>;base64,<payload>` unwraps (declared mime wins); **http(s):// URLs → honest 400** — the Interactions input blocks are inline-only, there is NO URL form (unlike grok/minimax edits; download the image and pass its bytes); `file:` paths, blank entries, and an empty array → honest 400s |
| (count) | — | **NO enforced limit.** Live-pinned 2026-10-13: 30 references returned 200 on both nano-banana-2.1 and flash-lite (usage billed exactly n × 1120 image input tokens). Google's docs mention per-model object/character counts (NB 2.1 ~10 objects + 4 characters, Pro ~6 + 5 + 3 style refs, lite ~14 objects) — those are **semantic guidance about what the model tracks well, not request validation**; the gateway enforces no cap and every reference you send is forwarded and billed |
| `prompt` | first input block | verbatim; address the references in natural language ("the cat in the first image…") |
| `size`, `response_format`, `output_format`, `n` | same as generation | the generation translation table above applies verbatim (aspect snap + 1K/2K/4K tier, b64-only, JPEG-only, sequential n ≤ 4, flash-lite 1K-only pre-empt) |
| `quality`, `mask` | — | honest 400s (`invalid_request`) — no quality knob; edits are prompt-driven with no region mask |

**Pricing**: an edit bills exactly like a generation **plus each reference's input tokens** — a 1K reference costs 1120 input tokens (nb21: 1120 × $1.50/M ≈ $0.0017 per reference), the output image bills the same table as generation, and thinking still bills by default (live blend usage: 2 refs → 2240 image-input + 1120 image-output + 334 thought tokens). Practical nb21 numbers: 1-ref 1K edit ≈ $0.036, 2-ref ≈ $0.037. Latency ~20-23s at 1-2 refs @1K (pro ~25s), growing with reference count (~47s at 30 refs).

**Degenerate references can trip the recitation lane**: a 1×1 transparent PNG 400'd with the upstream's copyright/recitation message even at ONE reference (live-found; the block is content heuristics, not a count or schema problem — a bad field would 400 instantly with `invalid_request`). Use real image content.

Multi-reference bodies are large — a 1K JPEG reference is ~890KB of base64 — and the gateway accepts edit bodies up to 50MB (raised from Fastify's 1MiB default in this round: a 2-reference edit already exceeded it).

Try it (chain onto a generation — decode the base64 of the first call into `cat.jpg`, then):

```bash
curl http://127.0.0.1:3000/v1/images/edits \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "gemini/gemini-nano-banana-2.1",
    "prompt": "keep the same orange tabby cat with its blue scarf exactly, now riding a red surfboard on a wave",
    "image": "'"$(base64 -i cat.jpg)"'",
    "size": "1024x1024"
  }' | jq -r '.data[0].b64_json' | base64 --decode > edit.jpg
```

## Speech (TTS)

Text-to-speech rides the **SAME Interactions API** endpoint (`POST /v1beta/interactions`, same `GEMINI_API_KEY` / `x-goog-api-key`) — the cheapest architectural win of the audio campaign (audio roadmap Phase 2 spec #6; dialect live-pinned on our key 2026-10-27). On Miaw Token the surface is `POST /v1/audio/speech` with `model` = one of the two TTS statics.

The upstream dialect (pinned by probe — the classic `generateContent` `speech_config.voice.prebuilt_voice_config.voice_name` nesting does NOT apply here):

```json
{
  "model": "gemini-3.8-flash-tts",
  "input": [{ "type": "text", "text": "Say cheerfully: Have a wonderful day!" }],
  "response_format": { "type": "audio" },
  "generation_config": {
    "structured_speech_config": { "speakers": [{ "voice": "Kore" }] }
  }
}
```

`speakers[0].voice` is a **plain string** voice name — the nested-object form 400s upstream with `"Unknown parameter 'voice' at 'generation_config.structured_speech_config'"` (that probe trail is what pinned the shape). The reply rides the same steps envelope as images: `steps[].model_output[].content[]` blocks `{type:'audio', data: <b64>, mime_type: 'audio/wav'}`, unwrapped to raw bytes by the adapter.

| Gateway param | Upstream | Rule |
| --- | --- | --- |
| `input` | `input[0].text` | verbatim — style steering rides the text itself ("Say cheerfully: …"), the documented Gemini TTS convention |
| `voice` | `speakers[0].voice` | verbatim against the 30 prebuilt voices (Kore, Puck, Aoede, Charon, Fenrir, …); the gateway's campaign default `alloy` maps to **Kore** (the same mapping as the OpenRouter gemini-TTS lane) |
| `response_format` | — | **`wav` only** — the unary Interactions lane answers RIFF PCM16 mono 24kHz WAV; every other value (INCLUDING the route's format-less `mp3` default) is an honest 400 naming wav — no silent substitution, no server-side transcoding (roadmap decision #3). Streaming/raw-PCM is the SSE lane, a non-goal |
| `speed` | — | honest 400 — no speed knob |
| `instructions` | — | honest 400 — fold delivery steering into the input text ("Say cheerfully: …") |

**Live pins (2026-10-27):** "Say cheerfully: Have a wonderful day!" on `gemini-3.8-flash-tts`/Kore → **155.9 KB RIFF WAV**, usage `9 text-in + 78 audio-out tokens` ≈ **$0.0007**. Errors share the two image-lane envelope shapes (interactions string-code / classic googleapis numeric) surfaced verbatim as `Gemini speech failed (<status>): <message>`.

**Pricing** (doc-sourced pricing page, standard tier, per 1M tokens; audio output bills at **25 tokens per second** of audio): `gemini-3.8-flash-tts` $0.50 text-in + **$9.00** audio-out (equivalent to $0.00225 per 10s of audio in 2026 — both rates double Jan 1, 2027); `gemini-3.8-flash-lite-tts` $0.50 + **$6.00**. Voice design / replication / the Extended Voice Library (GET/POST `/v1beta/voices`) and multi-speaker `{speakers:[…]}` style tags are non-goals v1 — plain named voices only.

Try it (note `"response_format": "wav"` is required — the OpenAI-default mp3 honest-400s here):

```bash
curl http://127.0.0.1:3000/v1/audio/speech \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "gemini/gemini-3.8-flash-tts",
    "input": "Say cheerfully: Have a wonderful day!",
    "voice": "Puck",
    "response_format": "wav"
  }' -o gemini-tts.wav
```

Audio-INPUT (interactions `{type:'audio'}` blocks) and the omni family are Part C of the audio campaign — **verdict: DEFERRED/future-scope, resolved 2026-10-28 (decision PC-9)**. The dialect is live-pinned and waiting (gemini-3.8-flash 200 on a speech fixture, `{type:'audio', data:<b64>, mime_type}` input blocks, `input_tokens_by_modality` meters `{modality:'audio', tokens:88}`, transcript verbatim), but serving chat-with-audio means giving this connector a CHAT lane first — its own campaign-grade scope decision, never bolted onto the image-first connector. Re-open trigger: a gemini chat-surface round (or explicit user ask). `gemini-omni-1.1-flash` is VIDEO-with-audio generation, not an audio-chat model — deliberately not routed.

## Tradeoffs

- **b64-only**: the Interactions envelope returns inline base64 and never produces a URL, so `response_format: 'url'` is an honest 400.
- **JPEG-only**: the upstream accepts exactly `image/jpeg` and always returns JPEG — no format knob to expose.
- **No chat surface yet**: the connector is image-first — `POST /v1/images/generations`, `POST /v1/images/edits`, and `POST /v1/audio/speech` (TTS, WAV-only) are its only gateway surfaces; chat on the direct API is future scope.
- **Editing is stateless and inline-only**: `previous_interaction_id` conversational editing and `tools` google_search grounding remain documented-upstream knobs deliberately not exposed; reference images must arrive as base64 (http(s) URLs are an honest 400 — there is no URL form in the Interactions input).
- **SynthID watermark**: every returned image carries Google's invisible SynthID watermark (doc-sourced) — it rides in the bytes and the gateway never strips it.
- Thinking bills by default on the paid models (the usage block reports `total_thought_tokens`; the lite tier reports 0) — worth remembering when comparing per-image costs.

## Common Failures

Each row: the trigger → the exact upstream envelope → what the gateway says (errors surface verbatim in the `Gemini image generation failed (<status>): <body>` shape):

| Trigger | Upstream envelope | What the gateway says |
| --- | --- | --- |
| Bad key | 400 classic googleapis envelope `{"error":{"code":400,"message":"API key not valid. Please pass a valid API key.","status":"INVALID_ARGUMENT"}}` — NOTE: numeric code + `status`, unlike the interactions envelope's string `code` | `Gemini image generation failed (400): API key not valid…` — create a fresh key in AI Studio |
| Bogus model id | 404 `not_found` with a helpful message — "Did you mean 'gemini-nano-banana-2.1'?" | Surfaced verbatim through the gateway's generic upstream-error wrap — a 500 `server_error` carrying the full `Gemini image generation failed (404): …` text (the cross-provider image-connector pattern; only the adapter's own param gates answer 400) |
| Content policy (copyright/recitation) | 400 `"Image generation blocked due to copyright/recitation. Please modify your input and retry."` — hit live on the innocuous prompt "a yellow star on white background" (2026-10-11, ~11s in, zero images in the interaction); on the EDIT lane a degenerate reference (1×1 transparent PNG) trips the same block even at one reference (2026-10-13) — content heuristics, not schema or count | Same verbatim wrap (the edit lane prefixes `Gemini image editing failed (400): …`) — reword the prompt / use real image content; the block is upstream's, not the key's or the adapter's |
| Invalid aspect ratio (defense-in-depth; the adapter snaps first) | 400 `invalid_request` enumerating the 14 values | Surfaced verbatim |
| Unknown parameter (library users building their own bodies) | 400 `"Unknown parameter 'n'."` | Surfaced verbatim |
| `gemini-3.1-flash-lite-image` at 2K/4K | Upstream answers a MISLEADING 404 `{"error":{"message":"Requested entity was not found.","code":"not_found"}}` — don't chase it | The adapter pre-empts it with its own honest 400 naming the 1K-only cap (see [Image generation](#image-generation)); drop the size to a ≤2048 long edge or pick `gemini-nano-banana-2.1` / `gemini-3-pro-image` for 2K/4K |
| `Provider unavailable: gemini` / model not found | — | `ENABLE_GEMINI_PROVIDER` is `false` — set it to `true` (or remove the opt-out) and restart |
| 401 `missing_provider_credentials` | — | `GEMINI_API_KEY` is unset or empty — set it to an API key from [aistudio.google.com](https://aistudio.google.com) |

## Automated Coverage

Gemini provider behavior is covered by unit tests:

- [packages/core/src/gemini-provider.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/gemini-provider.test.ts) — generation envelope/translation suite + the `imageEdit` describe (strict edit body, mime sniffing, data-URL unwrap, http(s)/file/blank/empty honest 400s, NO local count cap, error mapping with the editing wording, n-loop semantics)
- [packages/core/src/aggregator.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/aggregator.test.ts) — edit routing for the trio static, the `image-fast-gm` alias, and pro multi-reference passthrough
- [packages/server/src/server.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/server/src/server.test.ts) — the multi-MB edit-body regression (Fastify bodyLimit 50MB)
- [packages/ai/src/catalog.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/catalog.test.ts)
- [packages/ai/src/completeness.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/completeness.test.ts)

Run:

```bash
npm test
npm run typecheck
```
