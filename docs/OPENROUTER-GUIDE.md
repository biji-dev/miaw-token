# OpenRouter Provider Guide (`openrouter` provider)

This guide explains how to route OpenAI-compatible requests through [OpenRouter](https://openrouter.ai) — the API aggregator that fronts 500+ models from 60+ vendors with one key.

OpenRouter is not a model vendor: it routes your request to an upstream provider (DeepInfra, the vendor's official API, and others) behind one OpenAI-compatible surface. That makes it the coverage safety net for every vendor miaw-token doesn't connect natively — Tencent, NVIDIA, Meta, MiniMax, Mistral, the anonymous "Stealth" lab, and the rest of the long tail.

This is a local, single-user path. Do not expose it as a hosted or multi-user SaaS gateway.

## Important Boundary

Miaw Token only reads the API key you put in `OPENROUTER_API_KEY`. It does not read your OpenRouter account, browser session, or credits page for this provider.

Requests are forwarded to the official endpoint:

- OpenAI protocol: `POST https://openrouter.ai/api/v1/chat/completions`

They authenticate with your OpenRouter key (`sk-or-v1-…`) as a Bearer token, and carry attribution headers — `HTTP-Referer: https://github.com/mdedirudianto/miaw-token` and `X-Title: miaw-token` — on every request, so usage is attributed to the app on OpenRouter's dashboards.

Every request body also includes a routing object, `provider: { data_collection: 'deny' }`: prompts are never routed to upstreams that train on them. Per-request routing preferences ride `provider_options` on the chat body — see [Routing preferences](#routing-preferences) below.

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

OpenRouter exposes ~500 models — the full list is fetched live from `GET /api/v1/models` (60s TTL) and joined into the unified catalog; audio-marketed families (audio/tts/realtime/embedding/video plus the omni/voxtral/inkling/muse/perceptron/jev-router/mimo-v2 audio-input set — curated statics only, see "Audio input on chat") are filtered out, while image-output models (the Gemini "nano banana" image family, `openai/gpt-5-image`) are kept — the playground's **image** filter classifies them from the id. Model ids are `vendor/model` pairs under the `openrouter/` provider prefix, so the playground's family picker groups them by vendor (DeepSeek, Z.AI, OpenAI, Anthropic, Google, Qwen, Moonshot, …).

The curated static set (21 chat picks from the live catalog — refreshed 2026-10-07, curation refresh #2 on 2026-11-04 when 5 ids died upstream, each replacement verified with a real generation before curation) keeps the sidebar usable before the first live sync:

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
| Gemini 4 Argon (2026-11-04 — the refresh pick) | `openrouter/google/gemini-4-argon` |
| Nemotron 3 Ultra (free) | `openrouter/nvidia/nemotron-3-ultra-550b-a55b:free` |
| MiMo V2.6 Flash | `openrouter/xiaomi/mimo-v2.6-flash` |
| MiMo V2.6 Pro | `openrouter/xiaomi/mimo-v2.6-pro` |
| Kimi K3 | `openrouter/moonshotai/kimi-k3` |
| Kimi K3.1 Pro (2026-11-04 — the refresh pick) | `openrouter/moonshotai/kimi-k3.1-pro` |
| Qwen3.8 Max | `openrouter/qwen/qwen3.8-max-prime` |
| Grok 4.7 | `openrouter/x-ai/grok-4.7` |
| MiniMax M3 | `openrouter/minimax/minimax-m3` |
| Mistral Large 4 | `openrouter/mistralai/mistral-large-4-0` |
| OpenAI GPT 6.1 Sol | `openrouter/openai/gpt-6.1-sol` |
| OpenAI GPT 6.1 Terra Pro (2026-11-04 — the refresh pick) | `openrouter/openai/gpt-6.1-terra-pro` |

**2026-11-04 drift note:** five curated ids died upstream that day and were un-curated — `bytedance-seed/seedream-5-0-flash` + `black-forest-labs/flux.2-klein-4b` (both vendors departed OpenRouter entirely; the bytedance line continues as `seed-*` and no FLUX ids remain anywhere in the catalog) and the whole TTS/ASR trio (`google/gemini-3.1-flash-tts-preview`, `openai/whisper-large-v3`, `google/chirp-3` — OpenRouter dropped its entire TTS/ASR lane; see [Audio](#audio-tts--asr)). The other 23 pre-drift curated ids all re-verified live in the same probe.

Any upstream id also resolves without a curated entry — `openrouter/<vendor>/<model>` routes straight through (e.g. `openrouter/qwen/qwen3.8-27b`). Thinking models burn reasoning tokens against `max_tokens`, so give them generous headroom (the integration tests use 4096).

Both `/v1/chat/completions` (OpenAI clients) and `/v1/messages` (Anthropic clients, translated through the chat endpoint) work:

```bash
ANTHROPIC_BASE_URL=http://127.0.0.1:3000 \
ANTHROPIC_API_KEY=dev-local-key \
claude -p "hello" --model openrouter/deepseek/deepseek-v4.1-flash
```

## Image generation

Image-capable models — the Gemini "nano banana" family, `openai/gpt-5-image*`, seedream, flux, grok-imagine, and the rest — generate over OpenRouter's dedicated endpoint, `POST https://openrouter.ai/api/v1/images`, with the same `sk-or-v1-…` Bearer key and attribution headers as chat completions. The `provider: { data_collection: 'deny' }` routing default is sent here too (verified tolerated live, 2026-10-09).

On Miaw Token the surface is `POST /v1/images/generations` (the OpenAI images shape), and its `model` field takes any `openrouter/` image-capable id. The curated static set carries **one** image id — `openrouter/google/gemini-nano-banana-2.1` (2026-10-09). The 2026-10-12 statics expansion added `openrouter/bytedance-seed/seedream-5-0-flash` + `openrouter/black-forest-labs/flux.2-klein-4b` (each verified with a real generation before curation), but **both vendors departed OpenRouter entirely by the 2026-11-04 M4 sweep** (no FLUX ids remain; the bytedance line continues as `seed-*`) — the two statics were un-curated and only their pricing/caps rows below remain as history. Every other image id routes after the dynamic `/models` sync, which already keeps image ids.

The adapter forwards `{model, prompt, n?, size?, quality?, output_format?}` plus the routing object, and maps the reply onto the OpenAI response shape: `created` is synthesized locally (upstream's value is unreliable — observed `0` on nano-banana) and each item carries `b64_json` + `revised_prompt?`. Images are **always base64** — OpenRouter never returns hosted URLs. Two upstream response fields have no slot in that shape and are documented only here: per-item `media_type` and `usage.cost` (the observed all-in price, e.g. $0.0357 for a 1376×768 nano-banana image).

`response_format: 'url'` is ignored upstream (it 200s with base64 anyway); the gateway rejects it locally with an honest 400 (`invalid_request`, "OpenRouter image generation returns b64_json only") rather than silently returning a different shape than the client asked for.

Model discovery: `GET /api/v1/images/models` lists the **59 image-capable ids** (2026-10-09), each with `supported_parameters` — per-model `resolution`/`aspect_ratio` enums, `n` range, `input_references` range; on some ids also `output_format`/`size`/`seed`/`quality`/`background`. That endpoint carries **no pricing** — per-unit pricing rides the main `GET /api/v1/models` catalog where present.

Pricing (main-catalog fields, USD: `prompt`/`completion` per 1M tokens, `image_output` per image; probed 2026-10-09):

| Model | prompt/1M | completion/1M | per image | Observed |
| --- | --- | --- | --- | --- |
| `google/gemini-nano-banana-2.1` | $1.50 | $7.50 | $0.00003 | $0.0357 per 1376×768 image (1K default, image_tokens 1120) |
| `google/gemini-3.1-flash-lite-image` | $0.25 | $1.50 | $0.00003 | — |
| `google/gemini-3.1-flash-image` (+`-preview`) | $0.50 | $3.00 | $0.00006 | — |
| `google/gemini-3-pro-image` (+`-preview`) | $2.00 | $12.00 | $0.00012 | — |
| `google/gemini-2.5-flash-image` | $0.30 | $2.50 | $0.00003 | — |
| `openai/gpt-5.4-image-2` | $8.00 | $15.00 | $0.00003 | — |
| `openai/gpt-5-image` | $10.00 | $10.00 | $0.00004 | — |
| `openai/gpt-5-image-mini` | $2.50 | $2.00 | $0.000008 | — |
| ~~`bytedance-seed/seedream-5-0-flash`~~ (curated 2026-10-12; vendor departed 2026-11-04) | — | — | — | historical: $0.018 per 1024×1024 image — billed as **4096 completion tokens per image** (`usage.cost` authoritative); 200/6.4 s, JPEG |
| ~~`black-forest-labs/flux.2-klein-4b`~~ (curated 2026-10-12; vendor departed 2026-11-04) | — | — | — | historical: $0.014 per image (same 4096-token shape); 200/3.9 s, JPEG; honored `output_format` |
| other image ids (gpt-image-2 family, seedream non-flash tiers, flux.1/flux.2 non-klein, grok-imagine, qwen-image, hy-image, mai-image, recraft, krea, riverflow…) | not in main catalog | — | — | per-request `usage.cost` in the /images response is authoritative |

Try it through the gateway (nano-banana's default `media_type` is `image/jpeg`; decode the returned base64 into a file):

```bash
curl http://127.0.0.1:3000/v1/images/generations \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "openrouter/google/gemini-nano-banana-2.1",
    "prompt": "a watercolor cat napping in a sunlit window",
    "n": 1
  }' | jq -r '.data[0].b64_json' | base64 --decode > image.jpg
```

Verified quirks (all live 2026-10-09):

- Default `media_type` on nano-banana is `image/jpeg` (not png) — the per-image `media_type` field is authoritative. `output_format` is honored only by models listing it in `supported_parameters` (ming, riverflow, flux.2 family); nano-banana accepts-and-ignores it.
- `data.length` may be **less than `n`** — seedream-5-0-lite accepted `n: 2` (its max is 4) and returned 1 image (cost $0.035). The adapter maps verbatim: never pads, never errors.
- Text-only model ids on the images endpoint 404 with `No model found for "…"` — the /images catalog knows only the 59 image ids, so a valid chat id looks exactly like a bogus one.
- Parameter violations 400 with a routing-funnel envelope, e.g. `n` beyond the model's max: `{"error":{"message":"No provider for … supports the requested parameter(s): n \"2\". Provider rejections: Google AI Studio: n: must be exactly 1","code":400,"metadata":{…}}}`.
- `usage.cost` (observed $0.0357/image on nano-banana-2.1 at the default 1K size) is the per-image `image_output` list price plus the token components — treat the response's `usage.cost` as truth.

Out of scope for v1 (follow-ups): streaming generation (`partial_image` events), img2img via `input_references`, per-model `resolution`/`aspect_ratio` knobs beyond the `size` passthrough (clients can still reach them by using image-capable chat models on the chat surface where applicable), and chat-surface `modalities`/`message.images` passthrough (still not forwarded — unchanged). Image **edit** via `input_references` shipped — see the next section.

## Image editing

Reference-image editing rides the **same** `POST https://openrouter.ai/api/v1/images` endpoint as generation (there is no `/images/edits` route) with one added body key: `input_references`, an array of `{"type": "image_url", "image_url": {"url": …}}` objects whose `url` takes a **base64 data-URL or an http(s) URL** (both documented; the data-URL form live-verified 2026-10-13). On Miaw Token the surface is `POST /v1/images/edits` (the OpenAI edits shape): every entry in the gateway's `image` field (base64 string or array) becomes one `input_references` entry in order — bare base64 is sniffed to a mime and wrapped into `data:<mime>;base64,…` (upstream **rejects** bare base64: 400 `"Unsupported image URL scheme. … requires base64 data URLs or HTTP/HTTPS URLs."`), `data:` and `http(s)://` strings pass verbatim.

**Reference semantics (disclosure, edit-campaign cross-cutting #2):** OpenRouter edits are reference-conditioned generation — every reference is an image the prompt sees and addresses **in order** ("the first image", "combine both images"), with no prompt rewriting by the gateway. The same body keys as generation (`n?`, `size?`, `quality?`, `output_format?`) ride along with generation-lane semantics: `response_format: 'url'` is an honest 400 (b64-only), `mask` is an honest 400 (the images API has no region mask), and unsupported per-model parameters surface OpenRouter's clean routing-funnel 400.

**Per-model reference caps** come from `GET /api/v1/images/models` → `supported_parameters.input_references` (a per-model range; 59 image ids, most carry one). The gateway pre-validates the **curated statics** with an honest 400 naming the limit and lets everything else through to OpenRouter's own funnel error (also honest — it names the real limit). Pinned 2026-10-13:

| Model (curated static) | input_references | Observed (live 2026-10-13) |
| --- | --- | --- |
| ~~`black-forest-labs/flux.2-klein-4b`~~ (curated until the vendor departed 2026-11-04) | 0–**4** | 1-ref edit $0.015 / 8.1 s, 2-ref $0.016 / 4.1 s (both vision-verified) |
| `google/gemini-nano-banana-2.1` | 0–**14** | — |
| ~~`bytedance-seed/seedream-5-0-flash`~~ (curated until the vendor departed 2026-11-04) | 0–**14** | — |
| other image ids (gpt-image family 0–16, hy-image-v3.5-preview 0–20, grok-imagine-2.0 0–3, qwen-image-3 0–4, ming-design-layer exactly 1…) | per the listing | upstream funnel 400 names the limit |

Over-cap example (upstream, verbatim): 5 refs on klein → 400 `{"error":{"message":"No provider for black-forest-labs/flux.2-klein-4b supports the requested parameter(s): input_references (5 items). Provider rejections: Black Forest Labs: input_references: must have between 0 and 4 items","code":400,"metadata":{"routing_funnel":[…],"failed_routing_step":"Filter by Image Capabilities"}}}`.

Try it through the gateway (synthesize or reuse any small PNG as base64):

```bash
B64=$(base64 -i reference.png | tr -d '\n')
curl http://127.0.0.1:3000/v1/images/edits \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d "{
    \"model\": \"openrouter/google/gemini-nano-banana-2.1\",
    \"prompt\": \"Edit this image: remove the red circle and draw a green square in its place\",
    \"image\": \"$B64\"
  }" | jq -r '.data[0].b64_json' | base64 --decode > edited.jpg
```

Verified quirks (live 2026-10-13):

- The edit response's envelope matches generation's plus a `usage` block: references bill as **input tokens** (observed `prompt_tokens` 246 for 1 ref, 8192 = 2×4096 for 2 refs — counts vary per model) at **$0 prompt cost** on klein; the output image bills via `completion_tokens_details.image_tokens` (4096/image on klein). `usage.cost` is authoritative ($0.015–0.016 on klein, megapixel-priced at $0.014/MP list).
- `created` arrives as literal `0` on the edit lane too — synthesized locally, same as generation.
- The `x-generation-id` response header identifies the upstream generation (not surfaced by the gateway).
- Standing vendor-side issue (re-checked 2026-10-13, unchanged): `openai/*` image ids 401 with OpenRouter's **own** sk-proj key (`"Incorrect API key provided: sk-proj-…"`) — not fixable on our side; every non-openai vendor routes fine.

## Audio (TTS + ASR)

**⚠ LANE DEAD UPSTREAM (2026-11-04 M4 sweep):** OpenRouter dropped its entire TTS/ASR lane — the 453-id public catalog carries **zero** tts/whisper/chirp ids, so the three curated audio statics (`google/gemini-3.1-flash-tts-preview`, `openai/whisper-large-v3`, `google/chirp-3`) were un-curated and the connector's speech-generation/speech-transcription capability claims dropped with them. The `/v1/audio/speech` + `/v1/audio/transcriptions` methods remain wired as explicit-id passthrough — a dead id answers OpenRouter's own model-not-found — and the native connectors (`openai`, `grok`, `mistral`, `minimax`, `gemini`, `mimo`, `qwencloud`, `zai`, `openai-compatible`) cover TTS/ASR through the same gateway routes today. Everything below the drift marker is the 2026-10-26 dialect record, kept for the day OR re-adds audio models:

OpenRouter's announced **Audio APIs** were live 2026-10-26: `POST https://openrouter.ai/api/v1/audio/speech` (raw byte stream out) and `POST https://openrouter.ai/api/v1/audio/transcriptions` (multipart file or JSON `{model, input_audio:{data, format}}` — both verified; the gateway uses multipart). Same `OPENROUTER_API_KEY` and attribution headers as chat. **The announced model set had drifted** (live-probed 2026-10-26): of the announced TTS trio only `google/gemini-3.1-flash-tts-preview` actually served — `openai/gpt-4o-mini-tts-2025-12-15` was a registry miss (`"Model … does not exist"`) and `mistralai/voxtral-mini-tts-2603` routed but its provider 404'd — both stayed un-curated. Of the announced ASR set, `openai/whisper-large-v3` (served via Groq) and `google/chirp-3` worked; `openai/gpt-4o-transcribe` hit the standing `openai/*` provider-401 issue and was not curated.

Curated statics (all `kind:'audio'`, live-verified 2026-10-26):

| Static | Lane | Live pins |
| --- | --- | --- |
| `openrouter/google/gemini-3.1-flash-tts-preview` | TTS | **pcm only** (upstream 400s mp3: `"Gemini TTS only supports response_format=\"pcm\"."` — the gateway pre-400s it); answers `audio/pcm;rate=24000;channels=1` headerless PCM 24 kHz mono; Gemini prebuilt voices (Kore/Puck/Aoede/Charon verified of the 30-voice set); the gateway's default voice `alloy` maps to **Kore**; ~2.6–3.4 s for short inputs; `instructions` and `speed` accepted-and-forwarded; Gemini-side content moderation can 400 (`"Provider blocked this request through content moderation (provider finish reason: PROHIBITED_CONTENT)"`) on innocuous text — the same finicky moderation as the gemini image lane |
| `openrouter/openai/whisper-large-v3` | ASR | `{text}` + OpenRouter's own `usage:{seconds, cost}` block — **metering varies per call on identical input** (the same file billed 2.928 s/$0.00002196 ≈ $0.027/h once and 10 s/$0.000308 ≈ $0.111/h — Groq's list price — the next; treat `usage.cost` as authoritative per call); `verbose_json` passes through with **real Whisper segments** (tokens, avg_logprob, the lot); `response_format` json\|verbose_json only (srt 400s upstream, pre-wired); `prompt`/`language`/`temperature` forwarded; ~0.6–1.9 s |
| `openrouter/google/chirp-3` | ASR | works; observed `usage.cost` **$0.0008 / 3 s ≈ $0.96/h** — ~35× whisper; keep whisper the default |

TTS `response_format` is `mp3 | pcm` at the endpoint's own schema (Zod-rejected otherwise — wav/opus/aac/flac never leave the gateway); ASR `response_format` is `json | verbose_json` (the honest 400s mirror upstream's own messages). Note the OpenAI-compat default (`response_format` omitted → `mp3`) hits the gemini lane's pcm-only wall on purpose: a format-less or explicit-`mp3` request answers the honest 400 naming pcm (verified through the gateway) — **pass `"response_format": "pcm"` explicitly on this model**. Gateway battery pins: 65-char sentence at Kore/pcm → 188 KB in 4.4 s; a "Voice swap probe." at Puck 400'd on Gemini-side content moderation (PROHIBITED_CONTENT — text-triggered, not voice; Puck synthesized a different sentence fine), the moderation error surfacing verbatim. On both routes an un-curated model id passes through — OpenRouter's routing funnel answers with its own clean 400.

Try it through the gateway:

```bash
# TTS — pcm bytes (wrap into a wav container locally if a player needs one)
curl http://127.0.0.1:3000/v1/audio/speech \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "openrouter/google/gemini-3.1-flash-tts-preview",
    "input": "Hello from the OpenRouter audio lane.",
    "voice": "Kore",
    "response_format": "pcm"
  }' -o speech.pcm

# ASR — whisper via Groq (any mp3/wav; raw headerless pcm is NOT a
# Whisper-accepted input — use a container file)
curl http://127.0.0.1:3000/v1/audio/transcriptions \
  -H "Authorization: Bearer dev-local-key" \
  -F model=openrouter/openai/whisper-large-v3 \
  -F file=@any-audio.mp3
```

Non-goals here: streaming audio, realtime anything. The audio-INPUT chat models are NOW WIRED — see "Audio input on chat" below.

## Audio input on chat (Part C)

Audio as chat INPUT rides `POST /v1/chat/completions` as message content
parts (audio roadmap Part C, C-1 — live-verified through the gateway
2026-10-28 on the whisper-verified "marigold seventy-two" fixture).
OpenRouter speaks the verbatim OpenAI `input_audio` dialect — the gateway
normalizes every accepted client shape onto it; see
[AI-API.md](./AI-API.md) for the full boundary contract (shapes, formats,
honest 400s, the capability gate).

Curated audio-in statics (all `kind:'chat'` + the `audioInput` signal;
audio-marketed families stay OUT of the dynamic /models sync — curated
statics only, PC-5):

| Static | Live evidence (2026-10-28) |
| --- | --- |
| `openrouter/qwen/qwen3.8-omni-flash` | transcribes the fixture VERBATIM ("the secret phrase is marigold seventy two.") in 2.5 s — but meters `audio_tokens: 0` through OR (the transcript is this lane's evidence) |
| `openrouter/openai/gpt-audio` + `-mini` | the `openai/*` provider-401 trap does NOT extend to audio chat; `gpt-audio-mini` meters `audio_tokens: 35` on both the `input_audio` and `audio_url` shapes (and canned-deflects on "describe" phrasings while doing it — the self-report trap) |
| `openrouter/mistralai/voxtral-small-24b-2507` | transcribes verbatim, `audio_tokens: 3` |

Two live-round DROPS, pinned: `thinkingmachines/inkling` (Together's audio
pipeline rejects BOTH OpenAI-TTS wav — "Ill-formed WAVE file: data chunk" —
AND mp3 — "only WAV is supported"; re-probe if their decoder matures) and
`nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free` (404 "No endpoints
found matching your data policy (Free model training)" — the `:free`
endpoints require a training allowance the gateway's immutable
`data_collection: 'deny'` privacy default can never grant).

## Routing preferences

The upstream `provider` routing object controls how OpenRouter picks an endpoint: which upstream to prefer (`order`), whether fallbacks may rescue the request (`allow_fallbacks`), and whether prompts may reach training endpoints (`data_collection`). miaw-token always sends `data_collection: 'deny'` (privacy default).

Per-request routing is wired through `provider_options` on the `/v1/chat/completions` body (2026-10-09 params round): the gateway **shallow-merges** your object into the upstream `provider` routing object, and exactly one key is immutable — **`data_collection` always merges last as `'deny'`**, so a request-level `"allow"` is silently overwritten (never an error, never honored). Everything else passes through verbatim:

- `order` / `only` / `ignore` — provider slugs to prefer, restrict to, or exclude (e.g. target `deepinfra/turbo`).
- `allow_fallbacks` — `false` pins routing to the listed `order` instead of letting any other upstream serve.
- `sort` — `price` | `throughput` | `latency`.
- `max_price` — per-token price ceiling.
- `zdr` — zero-data-retention routing.

Worked example (live-verified 2026-10-09): `provider_options: { order: ['DeepInfra'], allow_fallbacks: false }` on `deepseek/deepseek-v4.1-flash` → HTTP 200 with the response's `provider` field reading `"DeepInfra"` — served by exactly the requested upstream:

```bash
curl http://127.0.0.1:3000/v1/chat/completions \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "openrouter/deepseek/deepseek-v4.1-flash",
    "max_tokens": 4096,
    "provider_options": { "order": ["DeepInfra"], "allow_fallbacks": false },
    "messages": [{ "role": "user", "content": "Reply with exactly: miaw openrouter ok" }]
  }'
```

Gotchas (both live-probed 2026-10-09, both consequences of the immutable deny):

| Symptom | Cause | Fix |
| --- | --- | --- |
| 404 `No endpoints found matching your data policy` with `provider_options: { order: ["DeepSeek"] }` | DeepSeek's own endpoints train on request data, so the `data_collection: 'deny'` filter removes every endpoint your `order` asked for — deny wins over routing prefs, by design. | Route an open-weight host instead (e.g. `order: ["DeepInfra"]`), or use the native `deepseek` connector where training filters don't apply. |
| Training-only `:free` ids still 404 under deny even with `provider_options` | `provider_options` cannot relax the data policy (`data_collection` is immutable), so free variants hosted only on training endpoints stay unreachable — `No endpoints found matching your data policy (Free model training)`. | Expected — pick a data-policy-serving `:free` id (e.g. `dots-studio/dots-3-note-preview:free`) or a paid model (same row as the failure table below). |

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
- Image-output models generate over the dedicated `/api/v1/images` endpoint — see [Image generation](#image-generation). Chat-surface `modalities`/`message.images` passthrough remains out of scope.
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
| 400 `invalid_request` "OpenRouter image generation returns b64_json only" | `response_format: 'url'` on the images surface — upstream ignores it and returns base64 anyway; the gateway refuses rather than return a different shape than asked for. | Drop `response_format` (or use `'b64_json'`) and decode `data[].b64_json`. |
| 400 `No provider … supports the requested parameter(s): …` (images surface) | A parameter outside the model's `supported_parameters` — e.g. `n: 2` on nano-banana (its max is 1). | Check the model's `supported_parameters` via `GET https://openrouter.ai/api/v1/images/models`. |
| 404 `No model found for "…"` on the images surface | The id is not one of the 59 image-capable ids — a valid text-only chat id and a bogus one look identical here. | Pick an image-capable id (`openrouter/google/gemini-nano-banana-2.1` works before any sync). |
| Fewer images in `data[]` than the `n` requested | Known upstream quirk — seedream-5-0-lite accepted `n: 2` (max 4) and returned 1 image. | Nothing to fix — the response maps verbatim; read back `data[]` as what was returned. |
| Images: 401 `Incorrect API key provided: sk-proj-…` with `"provider_name":"OpenAI"` in the metadata (surfaces as the gateway's 500 envelope) | OpenRouter-side outage of its OpenAI image endpoints — that `sk-proj-` key is OpenRouter's upstream credential, not yours (observed 2026-10-09 on `openai/gpt-5-image-mini` and `openai/gpt-5.4-image-2`; **re-checked 2026-10-12: STILL RED** on `openai/gpt-5-image-mini`, identical envelope in 0.8 s — the `sk-or-v1-` key itself was accepted for auth, so this is purely vendor-side; Google/seedream/flux ids generate fine). | Vendor-side — retry later or use a non-`openai/*` image id (the nano-banana family is the reliable default). |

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
