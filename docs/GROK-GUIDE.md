# Grok Provider Guide (`grok` provider)

This guide explains how to serve xAI's Grok models through miaw-token — the official, pay-per-token API surface at `api.x.ai/v1`.

xAI's upstream API is Responses-first (`/v1/responses`) and also serves the OpenAI-compatible `/chat/completions` protocol. Miaw Token rides the chat surface: the same thin dedicated adapter used for the DeepSeek, MiMo, and OpenRouter connectors, pointed at `https://api.x.ai/v1`.

This is a local, single-user path. Do not expose it as a hosted or multi-user SaaS gateway.

## Important Boundary

Miaw Token only reads the API key you put in `XAI_API_KEY`. It does not read your xAI account, console session, or billing page for this provider.

Requests are forwarded to the official endpoint:

- OpenAI protocol: `POST https://api.x.ai/v1/chat/completions`
- Images: `POST https://api.x.ai/v1/images/generations`

They authenticate with your xAI key as a Bearer token. Nothing else is attached — no attribution headers, no routing objects — the request body is plain OpenAI chat completions (`model`, `messages`, `temperature`, `max_tokens`, `stream`).

## Keys and billing

Keys live at [console.x.ai](https://console.x.ai) (API Keys). xAI is **pay-per-token with no free tier** — requests bill against your account balance. New accounts sometimes include trial credits; check the console's billing page for your balance.

Reference rates for the curated model (per docs.x.ai, checked 2026-10-01): **grok-4.7** bills $2 / $6 per 1M tokens (input / output) for prompts under 200k tokens, with cached input around $0.50 per 1M. Long-context prompts (≥200k) and the "fast" serving variant bill at higher multipliers — check [docs.x.ai/developers/pricing](https://docs.x.ai/developers/pricing) for the exact current figures.

Unlike the OpenRouter connector, this connector exposes no key-status surface: xAI has no credit/usage endpoint wired here, so `GET /v1/ai/providers/grok/key-status` answers `501 key_status_unsupported`.

## Setup

Quick path — the interactive helper explains the steps, opens the console, and writes the pasted key:

```bash
npm run setup grok
```

Manual setup: sign in at [console.x.ai](https://console.x.ai) with an X account (or email), create an API key under API Keys, and paste it into `.env`:

```bash
XAI_API_KEY=your-xai-key
ENABLE_GROK_PROVIDER=true
```

Optional override:

```bash
# Point the provider at a different OpenAI-compatible base URL
GROK_BASE_URL=https://api.x.ai/v1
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
| Grok 4.7 | `grok/grok-4.7` |
| Grok Imagine Image 2.0 (image generation) | `grok/grok-imagine-image-2.0` (alias `imagine-fast`) |

`grok-4.7` is xAI's current flagship (500k-token context; released ~2026-09-24, successor to grok-4.6 at the same standard rates). The id map is deliberately small and swappable — when Grok 5 ships, curating it is a one-entry change in `packages/core/src/models.ts`.

The full live catalog is fetched from `GET /api.x.ai/v1/models` (60s TTL) and joined into the unified catalog as `grok/<model>` ids. The dynamic sync filters out the non-chat families xAI lists alongside the text models — the Imagine image/video family (`grok-imagine-*`; a `grok-voice-*` family appeared in earlier listings and the filter still covers "voice") — because this chat-completions connector cannot serve them. Any text-model id also resolves without a curated entry — `grok/<model>` routes straight through. The Imagine family stays out of the sync by design — but the flagship image id is now served as a **curated static** through `POST /v1/images/generations` (see [Image generation](#image-generation)); chat completions still cannot serve it.

A "fast" serving variant of grok-4.7 (same model, faster infrastructure, higher multiplier) exists in xAI's pricing, but the live `/models` listing (verified 2026-10-01) has **no separate fast/coding model id** — the catalog is 8 text ids (grok-4.7/-4.6/-4.5/-4.3, the dated grok-4.20 family, grok-build-0.1) plus the `grok-imagine-*` image/video family. Only the fast *billing* differs, so nothing extra to curate.

Reasoning deltas (`reasoning_content`) are forwarded when the model emits them; like the other thinking-by-default flagships, give `max_tokens` generous headroom (the integration tests use 4096).

Both `/v1/chat/completions` (OpenAI clients) and `/v1/messages` (Anthropic clients, translated through the chat endpoint) work:

```bash
ANTHROPIC_BASE_URL=http://127.0.0.1:3000 \
ANTHROPIC_API_KEY=dev-local-key \
claude -p "hello" --model grok/grok-4.7
```

## Image generation

xAI serves image generation over its dedicated endpoint, `POST https://api.x.ai/v1/images/generations` — the Imagine model family — with the same `XAI_API_KEY` Bearer key and `api.x.ai/v1` base as chat completions. On Miaw Token the surface is `POST /v1/images/generations` (the OpenAI images shape), and its `model` field takes the curated static `grok/grok-imagine-image-2.0` or its `imagine-fast` alias.

The adapter translates the OpenAI-shaped body onto xAI's params (live-verified 2026-10-09 through the gateway + direct probes on our key — an unsupportable value is an honest 400 `invalid_request`, never a silent default):

| Gateway param | Upstream | Rule |
| --- | --- | --- |
| `model` | `model` | `grok-imagine-image-2.0` (static + alias) |
| `prompt` | `prompt` | verbatim |
| `n` | `n` | verbatim when set; live-verified `n:2` returns the full 2-image `data[]` — mapped verbatim regardless, never padded |
| `size` `"WxH"` | `aspect_ratio` + `resolution` | nearest aspect ratio of the 15-value set (1:1, 3:4, 4:3, 9:16, 16:9, 2:3, 3:2, 9:19.5, 19.5:9, 9:20, 20:9, 1:2, 2:1, 21:9, 5:2); long edge ≥2048 → `2k`, ≥1500 → `1.5k`, else `1k`; omitted → xAI's own defaults; malformed → honest 400 `invalid_request` naming the supported set |
| `response_format` | `response_format` | `url` and `b64_json` are both native upstream; the gateway defaults to `b64_json` and always sends an explicit value (xAI's own default when the field is omitted is `url` — that never leaks through the gateway) |
| `quality` | — | honest 400 `invalid_request` (xAI has no quality knob) |
| `output_format` | `output_format` | forwarded verbatim; live-verified **accepted-and-ignored** at 1k (requested `png`, got JPEG — same tolerance as OpenRouter's nano-banana) |

Worked snaps: `1024x1024` → 1:1/`1k` · `1536x1024` → 3:2/`1.5k` · `1920x1080` → 16:9/`1.5k` · `2560x1080` → 21:9/`2k` · `2048x2048` → 1:1/`2k`.

The reply maps onto the OpenAI images shape: `data[].url` / `b64_json` per the requested format, and `created` synthesized locally — live probing shows xAI **never sends a `created` field**, so the gateway's value is always local. xAI documents no `revised_prompt` for this endpoint — the gateway maps one only if it ever appears. Two upstream response fields have no slot in that shape and are documented only here: per-item `mime_type` and `usage.cost_in_usd_ticks`.

Billing (live-pinned 2026-10-09, our key): xAI posts **no flat per-image price** — each generated image bills in `usage.cost_in_usd_ticks` (1 USD = 10^10 ticks), scaling linearly with `n`. The gateway response has no field carrying it, so this section is the documentation of record:

| Resolution | Ticks per image | USD | Observed output |
| --- | --- | --- | --- |
| `1k` | 400 000 000 | $0.04 | JPEG, long edge 1024 (exactly 1024×1024 at 1:1) |
| `1.5k` | 500 000 000 | $0.05 | JPEG, long edge 1728 (1728×1152 at 3:2) |
| `2k` | 600 000 000 | $0.06 | **PNG**, long edge 2048 (2048×2048 at 1:1, ~5.3 MB) |

`n:2` billed exactly 2 × the per-image price ($0.08 at 1k). Note the tier's **mime varies**: 1k/1.5k came back JPEG, 2k came back PNG (per-item `mime_type` is authoritative upstream and is dropped by the gateway — sniff the file signature when the extension matters).

Try it through the gateway (the gateway default is `b64_json`; decode the returned base64 into a file):

```bash
curl http://127.0.0.1:3000/v1/images/generations \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "grok/grok-imagine-image-2.0",
    "prompt": "a watercolor cat napping in a sunlit window",
    "size": "1536x1024"
  }' | jq -r '.data[0].b64_json' | base64 --decode > image.jpg
```

Verified quirks (live 2026-10-09 unless stated):

- **`quality` is an honest 400** `invalid_request`: xAI has no quality knob, so the gateway refuses rather than forward a dead parameter.
- **Malformed `size` is an honest 400** `invalid_request` naming the supported aspect-ratio set — never a silent default.
- **`n > 1` returns the full set** — `n:2` produced 2 distinct images both through the gateway and direct. The adapter still maps `data[]` verbatim (never-pad-never-error) as defensive behavior.
- **`size` omitted** → xAI's own default rendered **832×1248** (portrait, ~2:3, ~1k, JPEG) on our probe — not square; pass an explicit `size` when the frame matters.
- **`output_format` is accepted-and-ignored** at 1k (requested `png`, got JPEG) — forwarded verbatim, upstream decides.
- **Upstream default response mode is `url`** when `response_format` is omitted; the gateway always sends an explicit format so this only matters on direct API calls.
- **`mime_type` and `usage.cost_in_usd_ticks` are dropped** — no gateway fields; documented only here.
- **url mode URLs are publicly fetchable** — `https://imgen.x.ai/…` answered plain curl 200 with no auth (1024×1024 JPEG on the probe).
- **Bogus model ids** → upstream 404 `{"code":"not-found","error":"The model … does not exist or your team … does not have access to it…"}` — surfaced verbatim in the error message (the gateway wraps provider-relayed upstream failures in its generic 500 envelope, same as grok chat).
- Image **editing** now ships — see [Image editing](#image-editing); xAI's deferred-async mode remains a non-goal.

Chat completions cannot serve the Imagine family — it stays filtered from the dynamic sync — so this images endpoint is its only surface on Miaw Token.

## Image editing

xAI serves image editing over its dedicated endpoint, `POST https://api.x.ai/v1/images/edits` — same `XAI_API_KEY` Bearer key, `api.x.ai/v1` base, and `grok-imagine-image-2.0` model family as generation. On Miaw Token the surface is `POST /v1/images/edits` (the OpenAI images-edit shape), and its `model` field takes the same curated static `grok/grok-imagine-image-2.0` or its `imagine-fast` alias.

The adapter translates the OpenAI-shaped body onto xAI's edit params (live-verified 2026-10-13 through the gateway + direct probes on our key; an unsupportable value is an honest 400 `invalid_request` before any upstream call, never a silent default):

| Gateway param | Upstream | Rule |
| --- | --- | --- |
| `model` | `model` | `grok-imagine-image-2.0` (static + alias, same as generation) |
| `prompt` | `prompt` | verbatim — references are addressed in-prompt as `<IMAGE_0>`, `<IMAGE_1>`, …; the gateway does NOT rewrite prompts (composing the `<IMAGE_n>` mentions is the caller's job) |
| `image` (string) | `image` | single reference as an **ImageUrl object** `{url, type: "image_url"}` — the object envelope is mandatory upstream (a plain string is a 422 `expected struct ImageUrl`, live-found); bare base64 is auto-wrapped as a `data:` URL inside it with the mime sniffed from the leading base64 magic bytes (png / jpeg / gif / webp; png fallback); an existing `data:` URL or `http(s)://` URL rides the same `url` field verbatim |
| `image` (array) | `images[]` | multi-reference, each element an ImageUrl object normalized like the single form; the array shape is kept even for one reference (the caller chose it); an empty array is an honest 400; **more than 5 references is an honest 400** |
| `mask` | — | honest 400 `invalid_request` — no mask surface upstream; edits are prompt-driven |
| `quality` | — | honest 400 `invalid_request` (xAI has no quality knob) |
| `size` `"WxH"` | `aspect_ratio` + `resolution` | the identical translation as generation — same 15-value aspect-ratio set, same 1k/1.5k/2k snapping, shared worked snaps (see [Image generation](#image-generation)); omitted → xAI's own defaults; malformed → honest 400 `invalid_request` (the message says `Grok image editing`) |
| `n` / `response_format` / `output_format` | same fields | generation semantics: `n` forwarded when set; `url` and `b64_json` are both native upstream (the gateway defaults to an explicit `b64_json`); `output_format` forwarded verbatim |

The reply maps onto the same OpenAI images shape as generation — `data[].url` / `b64_json` per the requested format — with `created` synthesized locally (the gateway's value is always local; the field is never awaited from upstream) and no `revised_prompt` documented for this endpoint. As with generation, the upstream per-item `mime_type` and `usage.cost_in_usd_ticks` have no slot in the gateway shape and are dropped.

**What "edit" means here:** an edit is reference-conditioned re-generation, not compositing. Every provided image is context the new render draws from, addressed by position (`<IMAGE_0>` is the first `image` element, `<IMAGE_1>` the second, …). It is NOT identity preservation and NOT pixel-exact inpainting: xAI re-renders the full frame, so fine detail of unedited regions can drift — the same caveat as every prompt-addressed edit model.

**Reference count:** live-pinned 2026-10-13 at **5 references** — the 6th reference answers upstream 400 `"This model supports at most 5 input image(s), but 6 were provided."` (xAI's docs mention "up to 5 source images" only in passing). The gateway refuses >5 pre-flight with the same limit named, so the honest 400 arrives before any billing.

**Pricing** (live-pinned 2026-10-13, `usage.cost_in_usd_ticks`, 1 USD = 10^10 ticks): edits bill **generation price + $0.03** for the first reference, **+$0.01 per additional reference**:

| Resolution | 1 reference | Each additional reference |
| --- | --- | --- |
| `1k` | 700 000 000 ticks — $0.07 | +100 000 000 — +$0.01 |
| `1.5k` | 800 000 000 ticks — $0.08 | +100 000 000 — +$0.01 |
| `2k` | 900 000 000 ticks — $0.09 | +100 000 000 — +$0.01 |

Observed: 1k single $0.07, 1k ×2 refs $0.08, 1k ×3 refs $0.09, 1.5k single $0.08, 2k single $0.09 — exactly linear. Latency ~8-11s per edit turn. As with generation the ticks have no gateway field and are documented only here.

Try it through the gateway — a single-reference edit that feeds back the image generated above (bare base64 is wrapped for you; the gateway default is `b64_json`, decode the returned base64 into a file):

```bash
curl http://127.0.0.1:3000/v1/images/generations \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "grok/grok-imagine-image-2.0",
    "prompt": "a watercolor cat napping in a sunlit window",
    "size": "1536x1024"
  }' | jq -r '.data[0].b64_json' | base64 --decode > image.jpg

curl http://127.0.0.1:3000/v1/images/edits \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d "$(jq -n --rawfile image image.jpg \
    '{
      "model": "grok/grok-imagine-image-2.0",
      "prompt": "the same watercolor cat, now wearing a tiny red knitted hat",
      "image": ($image | @base64)
    }')" \
  | jq -r '.data[0].b64_json' | base64 --decode > edited.jpg
```

A two-reference edit: the prompt addresses each reference by position, and the gateway forwards it verbatim:

```bash
curl http://127.0.0.1:3000/v1/images/edits \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d "$(jq -n --rawfile cat cat.jpg --rawfile hat hat.jpg \
    '{
      "model": "grok/grok-imagine-image-2.0",
      "prompt": "put the knitted hat from <IMAGE_1> onto the cat in <IMAGE_0>",
      "image": [($cat | @base64), ($hat | @base64)]
    }')" \
  | jq -r '.data[0].b64_json' | base64 --decode > composite.jpg
```

Verified quirks (live 2026-10-13 unless stated):

- **Upstream references are ImageUrl objects, not strings** — `{url, type: "image_url"}` (live-found: the research premise of a string `image` field 422s with `expected struct ImageUrl`; the adapter wraps every reference, so gateway callers never see this). xAI's own docs examples show the object form only in the SDK snippets.
- **`mask` is an honest 400** `invalid_request`: xAI has no mask surface — edits are prompt-driven, so drop `mask` and state the change in the prompt, addressing references as `<IMAGE_0>`, `<IMAGE_1>`, … (live-verified envelope).
- **`quality` is an honest 400** `invalid_request`: same as generation — xAI has no quality knob.
- **A Files-API `file_id` is not accepted**: a `file-`-prefixed reference string is rejected 400 before any upstream call — this gateway wires base64 image data, `data:` URLs, and public `http(s)://` URLs only.
- **Blank references are an honest 400** naming the offending index (`Invalid image reference at index 1 …`).
- **More than 5 references is an honest 400** naming the limit (matches upstream's own `"This model supports at most 5 input image(s)"`).
- **`created` is synthesized locally** — the gateway always fills it; upstream sends none (same as generation).
- **url mode URLs are publicly fetchable** — `https://imgen.x.ai/…` answered plain curl 200 with no auth (226 KB JPEG on the live probe).
- **Very large multi-reference bodies** can exceed the gateway's request-body limit before the 5-ref guard fires (500 `Request body is too large` — a generic gateway constraint, not edit-specific); keep total body size modest.

## Audio (TTS + ASR)

xAI serves speech over two model-less endpoint APIs — `POST https://api.x.ai/v1/tts` (text-to-speech) and `POST https://api.x.ai/v1/stt` (speech-to-text) — with the same `XAI_API_KEY` Bearer key and `api.x.ai/v1` base as chat. Neither shows up in `/models` (they are endpoint APIs, not catalog ids), so the gateway mints two curated statics: `grok/grok-tts` (our named id for the TTS lane) and `grok/grok-voice-transcribe-2.0` (the real STT model id). Wire them through `POST /v1/audio/speech` and `POST /v1/audio/transcriptions` (live-verified 2026-10-26 through direct probes on our key; the gateway battery is recorded below).

TTS param translation (an unsupportable value is an honest 400 `invalid_request`, never a silent default):

| Gateway param | Upstream `/v1/tts` | Rule |
| --- | --- | --- |
| `input` | `text` | verbatim (xAI accepts ≤60,000 chars + speech tags) |
| `voice` | `voice_id` | verbatim against xAI's voice list; the gateway's campaign default `alloy` maps to xAI's own default `eve` (voice-less requests work); unknown ids → upstream **404** `{"error":"TTS synthesis failed: Voice '…' not found"}` (live-pinned — the error code is 404, not 400) surfaced verbatim in the gateway's generic error envelope |
| `response_format` | `output_format.codec` | `mp3` (default) / `wav` / `pcm` — exactly the OpenAI-common codecs; xAI-native `mulaw`/`alaw` and `opus`/`aac`/`flac` are not wired on the OpenAI-mirrored gateway surface → honest 400 naming the set (no server-side transcoding); `sample_rate` is pinned at 24000 (matches the OpenAI mp3/wav profile) |
| `speed` | `speed` | verbatim within **0.7–1.5**; outside → honest 400 naming the range (no clamping — upstream enforces the same, `{"error":"speed must be between 0.7 and 1.5"}`) |
| `instructions` | — | honest 400 `invalid_request` — xAI steers delivery through speech tags inside the text, there is no knob |
| — | `language` | the gateway always sends `"auto"` (xAI requires BCP-47 or `auto`; the gateway surface has no language knob) |

The response is **raw audio bytes** with the upstream content-type (`audio/mpeg` for mp3 — ADTS layer III, 128 kbps, 24 kHz, mono — same profile as OpenAI's mp3). Live snap: a 41-char sentence synthesized in **0.58 s** to a 36.5 KB mp3 — an order of magnitude faster than OpenAI's ~1.6–5.9 s for the same input. Voice inventory: `GET /v1/tts/voices` lists **28 multilingual voices** (live 2026-10-26: altair, ara, atlas, aurora, carina, castor, celeste, cosmo, **eve** (default), helios, helix, iris, kepler, leo, liora, lumen, luna, lux, naksh, orion, perseus, **rex**, rigel, sal, sirius, ursa, zagan, zenith) — the docs pages name only eve/ara/rex; the endpoint is authoritative. WS streaming TTS and the Custom Voices API are non-goals.

ASR (`grok/grok-voice-transcribe-2.0` through `POST /v1/audio/transcriptions`, multipart):

| Gateway param | Upstream `/v1/stt` | Rule |
| --- | --- | --- |
| `file` | `file` | multipart, sent as the **last** form field (xAI's documented constraint); gateway caps uploads at 25 MB (xAI itself accepts ≤500 MB) |
| `model` | `model` | the static's providerModel — `grok-voice-transcribe-2.0` |
| `language` | `language` | forwarded when set; omitted → xAI auto-detects (38+ languages) |
| `response_format` | — | upstream has no such field; the gateway normalizes — `json` keeps xAI's `{text, language, duration, words[]}` envelope (per-word `{text, start, end}` timestamps ride through), `verbose_json` synthesizes per-word `segments[]` from the words, `srt`/`vtt` render cue sheets gateway-side (one cue per word — xAI provides no phrase segmentation), `text` returns the bare transcript |
| `prompt` | — | honest 400 — xAI biases recognition with the repeatable `keyterm` field (not wired on this gateway) |
| `temperature` | — | honest 400 — no sampling knob |

Live snaps (gateway battery 2026-10-26): a 41-char sentence at default voice/eve → **46.8 KB mp3 in 0.66 s**; `"Testing the Rex voice in wave format."` at rex/wav → **122.4 KB RIFF PCM16 mono 24 kHz in 0.85 s**; the same wav round-tripped through ASR in **0.46 s** with exact per-word timestamps (`"Testing the Rex voice in WAV format."` — capitalization normalized). Pricing: xAI's caps pages publish no REST-lane price (the WS lane bills per input character); watch the console until it is documented.

Diarization (per-word `speaker` labels) exists upstream (`diarize` field) but is not wired v1; neither are keyterms, multichannel, or the ITN `format` knob.

Try it through the gateway:

```bash
curl http://127.0.0.1:3000/v1/audio/speech \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "grok/grok-tts",
    "input": "Hello from the Grok audio lane.",
    "voice": "rex",
    "response_format": "mp3"
  }' -o grok.mp3

curl http://127.0.0.1:3000/v1/audio/transcriptions \
  -H "Authorization: Bearer dev-local-key" \
  -F model=grok/grok-voice-transcribe-2.0 \
  -F file=@grok.mp3
```

## Local Integration Test

All of the surfaces below were crosschecked live through the gateway with a funded key on 2026-10-01: `/v1/models`, `/v1/chat/completions` (non-stream + SSE with usage), `/v1/messages` (non-stream + SSE, Anthropic event framing), the key-status route (501 as designed), and this page at `/docs/grok`. The image surface was live-verified 2026-10-09 (see [Image generation](#image-generation)): happy path b64 decode, size-translation probes at all three tiers, url mode + public fetch, `n:2`, alias routing, and both honest-400 envelopes. The image-edit surface was live-verified 2026-10-13 (see [Image editing](#image-editing)): single-ref edit with the instructed change confirmed in the output pixels, two-ref `<IMAGE_0>`/`<IMAGE_1>` composite confirmed, url mode + public fetch, mask/multi-ref honest-400 envelopes, 5-reference limit + edit pricing pinned via direct probes, and the generation surface re-regressioned (1728×1152 translation, both 400s) green. If a page here 404s after editing guides, rebuild the site (`npm run docs:site`) — the gateway serves the built dist.

List models:

```bash
curl http://127.0.0.1:3000/v1/models \
  -H "Authorization: Bearer dev-local-key"
```

Expected: the response includes the curated `grok/grok-4.7` id (and, after a live sync, the rest of xAI's text-model catalog).

Call the OpenAI-compatible endpoint:

```bash
curl http://127.0.0.1:3000/v1/chat/completions \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "grok/grok-4.7",
    "max_tokens": 4096,
    "messages": [{ "role": "user", "content": "Reply with exactly: miaw grok ok" }]
  }'
```

Expected: HTTP 200, the reply contains the model answer, and `model` echoes the upstream `grok-4.7` id. Remember the call bills your xAI balance.

## Tradeoffs

- **The Responses API is not wired natively.** xAI is Responses-first upstream, but miaw-token serves `/v1/responses` through the gateway's chat-completions emulation (same as every connector since deepseek). A native `responses()` adapter mapping the gateway's `ProviderResponseRequest` onto xAI's `/v1/responses` is a possible follow-up; until then the emulation covers the surface. This mirrors the openrouter connector shipping without image generation.
- **No key-status surface**: the playground's Test action shows the chat result only (OpenRouter-style credit lines are an OpenRouter-specific feature).
- grok-4.7 **thinks by default**: reasoning deltas (`reasoning_content`) stream before the answer and reasoning tokens bill as output even for trivial prompts. Streaming usage is only emitted when the adapter requests `stream_options: { include_usage: true }` (it does) and then rides a trailing choices-empty chunk just before `data: [DONE]` — the closing chunk is deferred to the end of the stream so the usage lands on it.
- xAI serves a large server-side default system prompt: a trivial prompt reports ~1.2k prompt tokens (mostly cached) regardless of input length.
- Tool calls are forwarded since the 2026-10-08 tools round (live-verified on grok-4.7 chat; xAI quirk: `tool_calls` items omit the `index` field — the gateway tolerates that). Besides tools, only messages, system, temperature, and token limits are forwarded.
- Model ids rotate: the roadmap spec pins the curation to what the live `/models` listing confirms, and xAI has historically renamed/re-pricing models fast (grok-4.7 replaced grok-4.6 at the same rates in September 2026).

## Common Failures

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `Provider unavailable: grok` or model not found | `ENABLE_GROK_PROVIDER` is `false`. | Set `ENABLE_GROK_PROVIDER=true` (or remove the opt-out) and restart. |
| 401 `missing_provider_credentials` | `XAI_API_KEY` is unset or empty. | Set it to a key from [console.x.ai](https://console.x.ai). |
| 401 `failed to authenticate` / 403 | Key invalid or revoked. | Create a fresh key at console.x.ai → API Keys. |
| 400 `invalid-argument` "Incorrect API key provided…" (live-verified 2026-10-01) | xAI reports a bad key as a 400, not a 401 — the body is surfaced verbatim. | Replace the key (console.x.ai → API Keys); check the playground card shows the right masked value. |
| 402 / 403 insufficient credits or balance | Account balance spent; no trial credits left. | Top up in the xAI console billing page. |
| 429 | Rate limit on your account tier. | Back off; check usage/limits in the console. |
| `Grok request failed (4xx): <body>` | Upstream rejected the request — the body is surfaced verbatim. | Read the body; it names the failing field (usually model id or key). |
| 501 `key_status_unsupported` on the key-status route | Expected — grok has no key-status surface. | Use the console's billing page for balance. |
| 200 but empty content | `max_tokens` too small for a thinking model. | Raise `max_tokens` (the integration tests use 4096). |
| 400 `invalid_request` "Grok image generation does not support the "quality" parameter" | xAI has no quality knob. | Drop `quality`; express size as `WxH` (translated to aspect_ratio + resolution). |
| 400 `invalid_request` "Invalid size "…" — expected "WxH"" | Malformed `size` on `/v1/images/generations`. | Use `WxH` e.g. `1024x1024`, `1536x1024`. |
| `Grok image generation failed (4xx): <body>` on `/v1/images/generations` | Upstream rejected the request (bogus model id, param violation) — body surfaced verbatim. | Read the body; it names the failing field. |
| Fewer images than `n` in `data[]` | Upstream may return fewer than requested. | Known quirk — `data[]` is what was returned; retry or lower `n`. |
| 400 `invalid_request` "Grok image editing does not support the "mask" parameter" | xAI edits have no mask surface — they are prompt-driven. | Drop `mask`; state the change in the prompt and address references as `<IMAGE_0>`, `<IMAGE_1>`, … |
| 400 `invalid_request` "Grok image editing does not support the "quality" parameter" | xAI has no quality knob on edits either. | Drop `quality`; express size as `WxH` (translated to aspect_ratio + resolution). |
| 400 `invalid_request` "Invalid size "…" for Grok image editing — expected "WxH"" | Malformed `size` on `/v1/images/edits`. | Use `WxH` e.g. `1024x1024`, `1536x1024`. |
| `Grok image edit failed (4xx): <body>` on `/v1/images/edits` | Upstream rejected the request (bogus model id, param violation) — body surfaced verbatim. | Read the body; it names the failing field. |
| 400 `invalid_request` "Too many image references for Grok image editing — … provided, at most 5 accepted" | More than the 5-reference upstream limit (the gateway refuses pre-flight). | Drop to ≤5 references (address each in the prompt as `<IMAGE_n>`). |
| 400 `invalid_request` "Grok image editing does not accept a Files API file_id (reference …)" | A `file-`-prefixed reference string was passed. | Pass base64 image data, a `data:` URL, or an `http(s)://` URL instead. |

## Automated Coverage

Grok provider behavior is covered by unit tests:

- [packages/core/src/grok-provider.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/grok-provider.test.ts)
- [packages/ai/src/catalog.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/catalog.test.ts)
- [packages/ai/src/completeness.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/completeness.test.ts)

Run:

```bash
npm test
npm run typecheck
```
