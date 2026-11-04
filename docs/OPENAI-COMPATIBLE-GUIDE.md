# OpenAI-compatible Endpoints Guide (`openai-compatible` provider)

Bring **any** OpenAI-compatible endpoint to the gateway: the twelve host
presets below, or a self-hosted vLLM / ollama / LM Studio server. One
connector covers them all — Bearer auth against `<base>/chat/completions`
with real SSE streaming (the same thin-adapter lineage as the nim/mistral
connectors, not the plain OpenAI SDK client).

Two configuration modes:

- **Single endpoint** via env: `OPENAI_COMPATIBLE_BASE_URL` +
  `OPENAI_COMPATIBLE_API_KEY`. The endpoint answers as provider id
  `openai-compatible` with models `openai-compatible/<upstream-id>`.
- **Several endpoints** via a gitignored config file —
  `.miaw/openai-compatible.json` next to your `.env` — mapping endpoint
  names to entries. Each endpoint answers as its own provider id
  `openai-compatible:<name>` with models
  `openai-compatible:<name>/<upstream-id>`, and gets its **own card** in
  the playground Connect drawer (one shared "OpenAI-compatible" group).

## Important Boundary

The gateway reads only what you configure: an API key from the endpoint's
own console in your `.env` (or pasted into the Connect drawer, which
stores it in the runtime credential store on this machine), plus the base
URL(s). This is a local single-user gateway — nothing is proxied through
any third party, and each host bills your account directly.

## Host presets

Presets carry default base URLs, key env vars and display metadata — you
supply the key. All base URLs + curated model ids below were verified
2026-10-26 (the preset-pack round): Novita, DeepInfra, Chutes and
SambaNova catalogs live-fetched from their public `/models` endpoints,
the rest pinned from each host's own docs pages. Free tiers move — the
table notes the 2026-10-26 state.

| Preset | Base URL | Key env | Curated models (cold start) | Notes |
| --- | --- | --- | --- | --- |
| `groq` | `https://api.groq.com/openai/v1` | `GROQ_API_KEY` | `openai/gpt-oss-120b`, `openai/gpt-oss-20b`, `qwen/qwen3.8-27b` | Free tier (per-model 30 RPM / 1K RPD caps on the free plan); raw speed. Keys: console.groq.com/keys |
| `cerebras` | `https://api.cerebras.ai/v1` | `CEREBRAS_API_KEY` | `gpt-oss-120b`, `qwen-3.8-27b` | $5 promo credit (30-day expiry after adding a payment method); wafer-scale throughput |
| `together` | `https://api.together.ai/v1` | `TOGETHER_API_KEY` | `deepseek-ai/DeepSeek-V4.1-Flash`, `zai-org/GLM-5.3`, `moonshotai/Kimi-K3` | No free trial — prepaid, min $15 initial credit ($5 after); large open-weight catalog |
| `fireworks` | `https://api.fireworks.ai/inference/v1` | `FIREWORKS_API_KEY` | `accounts/fireworks/models/kimi-k3`, `…/glm-5p3`, `…/gpt-oss-120b` | Ids carry the `accounts/fireworks/models/` prefix; frequent serverless deprecation waves (Sep 2026 removed GLM 5.2-era Kimi/DeepSeek ids); no trial credit found |
| `deepinfra` | `https://api.deepinfra.com/v1/openai` | `DEEPINFRA_API_KEY` | `deepseek-ai/DeepSeek-V4.1-Flash`, `zai-org/GLM-5.3`, `moonshotai/Kimi-K2.6` | Cheapest open-weight host; **note the `/v1/openai` path suffix**; Kimi-K3 left the catalog 2026-10 (K2.6 is the Kimi on-host); public `/models`; pay-per-use, no free tier |
| `novita` | `https://api.novita.ai/v3/openai` | `NOVITA_API_KEY` | `deepseek/deepseek-v4.1-flash`, `zai-org/glm-5.3`, `moonshotai/kimi-k3` | Public `/models` (no key needed to list); `$100` sandbox credits / 90 days at signup; the path has drifted before — `/openai/v1` also answers today |
| `siliconflow` | `https://api.siliconflow.com/v1` | `SILICONFLOW_API_KEY` | `Qwen/Qwen3.8-2.4T-A95B`, `zai-org/GLM-5.3`, `deepseek-ai/DeepSeek-V4.1-Flash` | Cheapest Qwen/GLM/DeepSeek serving; `.cn` twin at `https://api.siliconflow.cn/v1` |
| `chutes` | `https://llm.chutes.ai/v1` | `CHUTES_API_KEY` | `moonshotai/Kimi-K3-TEE`, `Qwen/Qwen3.8-27B-TEE`, `zai-org/GLM-5.2-TEE` | **Free tier discontinued** (Feb 2026 announcement ended the 200 req/day early-access perk; now pay-as-you-go from ~$0.01/1M or ~$20/mo for 5000 req/day); default deployments carry a `-TEE` suffix in ids; public `/models` |
| `sambanova` | `https://api.sambanova.ai/v1` | `SAMBANOVA_API_KEY` | `MiniMax-M3.1-Flash`, `gemma-4-31B-it`, `Meta-Llama-3.3-70B-Instruct`, `gpt-oss-120b` | Fast lane (published ~435 t/s); public `/models`; **no free tier since Aug 2026** — pay-as-you-go credits only; ids are un-namespaced CamelCase. 2026-11-04 refresh: `DeepSeek-V3.1` died upstream — the two live newcomers curated in its place; `Whisper-Large-V3` left too (no ASR id remains — the preset is audio-less, see [Audio](#audio-tts--asr)). Keys: cloud.sambanova.ai/apis |
| `nebius` | `https://api.tokenfactory.nebius.com/v1` | `NEBIUS_API_KEY` | `deepseek-ai/DeepSeek-V4-Pro`, `moonshotai/Kimi-K3`, `MiniMaxAI/MiniMax-M3` | Cost hyperscaler — AI Studio rebranded **Token Factory** (the old `api.studio.nebius.*` hosts are superseded); $1 trial credit (30 days, bank card required at signup); ids are case-sensitive org-prefixed; frequent deprecation waves (Aug 2026 notice); `/models` needs auth |
| `baseten` | `https://inference.baseten.co/v1` | `BASETEN_API_KEY` | `zai-org/GLM-5.3`, `deepseek-ai/DeepSeek-V4-Pro`, `moonshotai/Kimi-K3` | New accounts start with signup credits (amount unlisted); org-prefixed slugs; `/models` needs auth — the curated statics carry the cold start; also serves a beta Anthropic-compatible `/messages` (unwired here). Keys: app.baseten.co/settings/api_keys |
| `hyperbolic` | `https://api.hyperbolic.ai/inference/v1` | `HYPERBOLIC_API_KEY` | `glm-5.3`, `kimi-k3`, `deepseek-v4.1-flash` | **Prepaid balance — no free calls** (inference unlocks with a one-time $5+ deposit); ids are lowercase and un-prefixed; `api.hyperbolic.xyz` was **decommissioned 2026-06-02** — the `/inference/v1` path is the current surface; only `sk_live_`-format keys are accepted. Keys: app.hyperbolic.ai/settings/api-keys |

### Free tiers & self-serve (2026-10-26)

Which hosts you can try without paying first:

- **Real free tier**: `groq` (per-model rate caps, no card).
- **Signup/trial credits**: `cerebras` $5 promo (30-day expiry after
  adding a payment method), `nebius` $1 / 30 days (card required),
  `novita` $100 sandbox / 90 days, `baseten` unlisted signup credits.
- **Prepaid only, no free trial**: `together` (min $15 initial credit),
  `hyperbolic` ($5+ one-time deposit unlocks inference),
  `sambanova` (pay-as-you-go credits since Aug 2026),
  `chutes` (free tier ended Feb 2026), `deepinfra` (pay-per-use),
  `fireworks` (no trial credit found), `siliconflow` (paid per-M pricing).

Casing is per-host and pinned exactly (the minimax lesson): the same Kimi
K3 model is `moonshotai/kimi-k3` on Novita but `moonshotai/Kimi-K3` on
Together (and `accounts/fireworks/models/kimi-k3` on Fireworks, bare
`kimi-k3` on Hyperbolic, `MiniMaxAI/MiniMax-M3`-style capitalized orgs on
Nebius); GLM-5.3 is `zai-org/GLM-5.3` on Together/DeepInfra/SiliconFlow/
Baseten/Nebius but bare `glm-5.3` on Hyperbolic; SambaNova skips
namespaces entirely (`DeepSeek-V3.1`).

## Setup

Quickest path — the wizard writes the config file and `.env` for you:

```bash
npm run setup openai-compatible
```

Pick a host preset (the wizard opens the signup page), or a custom /
self-hosted endpoint. It writes the endpoint into
`.miaw/openai-compatible.json` (gitignored, mode 0600) and the key into
`.env`.

Manual single-endpoint mode — add to `.env`:

```bash
OPENAI_COMPATIBLE_BASE_URL=https://api.groq.com/openai/v1
OPENAI_COMPATIBLE_API_KEY=<key from console.groq.com/keys>
```

Manual multi-endpoint mode — create `.miaw/openai-compatible.json` next
to `.env`:

```json
{
  "groq": { "keyEnv": "GROQ_API_KEY" },
  "siliconflow-cn": {
    "baseUrl": "https://api.siliconflow.cn/v1",
    "keyEnv": "SILICONFLOW_CN_API_KEY"
  },
  "work-vllm": {
    "baseUrl": "http://10.0.0.5:8000/v1",
    "keyEnv": "WORK_VLLM_API_KEY",
    "models": ["Qwen/Qwen3-32B"]
  }
}
```

then put each key in `.env` (`GROQ_API_KEY=…`, `WORK_VLLM_API_KEY=…`).

Entry fields: `baseUrl` (optional when the name matches a preset — the
preset base applies), `keyEnv` (defaults to the preset's, or
`OPENAI_COMPATIBLE_<NAME>_API_KEY`), `label` (display override),
`models` (curated static list override), `streamUsage` (default `true`;
set `false` for hosts that reject `stream_options.include_usage`).
Endpoint names are `[a-z0-9-]`. The file lives at
`OPENAI_COMPATIBLE_ENDPOINTS_FILE` when set (absolute or relative to the
gateway working directory).

Opt out entirely with `ENABLE_OPENAI_COMPATIBLE_PROVIDER=false`. Then:

```bash
npm run dev
```

## Self-hosted endpoints (vLLM, ollama, LM Studio)

Any server that speaks the OpenAI chat-completions protocol works:

- **vLLM**: `baseUrl` `http://<host>:8000/v1` (the server prints the
  exact path at startup). Any API key passes when `--api-key` is unset —
  still set a `keyEnv` value, any non-empty string satisfies the
  connector's credential check.
- **ollama** (OpenAI compatibility): `baseUrl`
  `http://127.0.0.1:11434/v1`; models are `qwen3:32b`-style tags.
- **LM Studio**: `baseUrl` `http://127.0.0.1:1234/v1`.

Custom hosts have no curated statics — the sidebar fills from the live
`/models` sync (when the server offers it), and any model routes
immediately via the `<provider>/<any-id>` prefix fallback.

## Models

- Preset endpoints start with 2-3 curated ids (the table above) so the
  sidebar works cold; every configured endpoint also live-syncs
  `<base>/models` (non-chat families — embedders, speech, image/video
  generation, moderation — are filtered out).
- Identity is what you configured: `openai-compatible:groq/qwen/qwen3.8-27b`
  routes `qwen/qwen3.8-27b` to the `groq` endpoint.
- `stream_options: { include_usage: true }` is sent on streams (most
  hosts omit the usage chunk otherwise); disable per-endpoint with
  `"streamUsage": false` if a host rejects the field.
- Image ids never ride the live sync (the non-chat filter above) — they
  enter only as curated statics, from a preset's image lane or your config
  file's `"imageModels"` array; see [Image generation](#image-generation).

## Image generation

Three presets ship a hosted image lane next to chat. The surface stays
`POST /v1/images/generations` (the OpenAI images shape); the provider
passes your body through to `<endpoint base>/images/generations` with the
endpoint's bearer key. It works wherever the host implements the route —
a host without it answers with its own error, surfaced verbatim (honest,
the chat-surface rule). Three presets carry curated image statics (kind
`image`, so the playground classifies them correctly):

| Preset | Curated image statics |
| --- | --- |
| `together` | `openai-compatible/black-forest-labs/FLUX.1-schnell-Free` (free tier) · `openai-compatible/black-forest-labs/FLUX.2-dev` |
| `siliconflow` | `openai-compatible/black-forest-labs/FLUX.1-schnell` · `openai-compatible/black-forest-labs/FLUX.1-dev` · `openai-compatible/black-forest-labs/FLUX.1-Kontext-dev` (edit-only — see [Image editing](#image-editing)) |
| `novita` | `openai-compatible/ming-image-0.1-design` |

Named endpoints answer as
`openai-compatible:together/black-forest-labs/FLUX.1-schnell-Free` and so
on; the bare env endpoint gets the preset statics too when
`OPENAI_COMPATIBLE_BASE_URL` matches a preset base. **Only one preset key
exists in this repo's `.env` (groq, funded — the audio-round pins below);
the other eleven hosts are hermetic-verified only, doc-verified against
the hosts' current docs (2026-10-26 preset-pack round) and pending
user-supplied keys for live image verification.**

Per-host dialects (the gateway translates, never silently defaults):

| Preset | Upstream images route | `size` | `n` | URL mode |
| --- | --- | --- | --- | --- |
| together | `POST api.together.ai/v1/images/generations` | `WxH` → `width`+`height` ints (omitted → 1024×1024 sent explicit) | native param, documented 1–4 | `url` honored (their CDN needs a non-empty `User-Agent` on download — the gateway's server-side download sends one); default `b64_json` translates to together's `response_format: "base64"` |
| siliconflow | `POST api.siliconflow.com/v1/images/generations` | `WxH` → snapped to `image_size` preset ∈ {1024x1024, 512x1024, 768x512, 768x1024, 1024x576, 576x1024} (log-space nearest; omitted → `1024x1024` — the param is required upstream) | → `batch_size` (max 4) | upstream always returns URLs (`images[]` envelope, no `response_format` param) — **URLs expire ~1 hour**; the default b64 mode downloads server-side at once |
| novita | `POST api.novita.ai/openai/v1/images/generations` (image lane differs from chat's `/v3/openai`) | `size` passes through verbatim (upstream default `auto`, ming requires ≥1k) | sequential calls capped 4 (no upstream `n` documented) | `response_format` is the standard enum; **URLs valid 24 hours** |
| other presets / self-hosted | `<base>/images/generations` passthrough | `size` passed verbatim when present | forwarded verbatim (host governs) | `response_format` forwarded; b64 mode downloads URL responses server-side |

Body rules that hold across every dialect:

- **`quality` is an honest 400** on every dialect — no OpenAI-compatible
  image host in the table has a quality knob, so the gateway refuses
  rather than forward a dead parameter.
- **`output_format`** forwards on together (`jpeg`/`png`) and novita
  (`png`/`jpeg`), accepted-and-ignored elsewhere.
- **Steps are provider constants per model, never client-set** — together
  sends `steps` 4 for the schnell ids and 20 for FLUX.2-dev; siliconflow
  sends `num_inference_steps` 20 for FLUX.1-dev.
- **`created`** is kept when the host sends it (novita) and synthesized
  otherwise (together/siliconflow).

Errors keep the guide's honest-error culture: the upstream body surfaces
verbatim in the
`OpenAI-compatible image generation failed [<endpoint id>] (<status>): <body>`
shape. A host without an images route answers its own 404 (vLLM's plain
`404 page not found`) — that IS the honest signal, no gateway-invented
fallback. The server-side download names itself on failure
(`OpenAI-compatible image download failed …`).

The passthrough row is what serves any vLLM / ollama / LM Studio-style
host that implements the images route: curate your image model id in the
config file's `"imageModels": ["…"]` array (same file,
`.miaw/openai-compatible.json`) and it registers as a `kind:image`
static. The server-side download + b64 default still apply.

Try it through the gateway (the gateway default is `b64_json`; decode the
returned base64 into a file) — **requires `TOGETHER_API_KEY` plus a
`together` entry in `.miaw/openai-compatible.json`; unlike the repo's
other image guides, this one has not been live-run:**

```bash
curl http://127.0.0.1:3000/v1/images/generations \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "openai-compatible:together/black-forest-labs/FLUX.1-schnell-Free",
    "prompt": "a red cube on white background",
    "size": "1024x1024"
  }' | jq -r '.data[0].b64_json' | base64 --decode > image.jpg
```

Quirks (docs 2026-10-10, keyless round — every ⚠ waits for a preset key):

- Together's images catalog moved to FLUX.2 (FLUX.1-dev retired); the
  curated free lane is the explicit `FLUX.1-schnell-Free` id (docs
  2026-10-10).
- Together's request enum is `response_format: "base64"`, not
  `"b64_json"` — translated provider-side.
- Together's docs contain an internal contradiction (prose says schnell
  uses `aspect_ratio`, the model-compatibility table says
  `width`/`height`); the gateway follows the table — ⚠ verify live when a
  preset key lands.
- Siliconflow's readme API manual (stale ~2y) omits `batch_size` for
  schnell; the current capabilities guide documents it (default 1, max 4)
  — the gateway follows the current guide — ⚠ verify live when a preset
  key lands.
- Siliconflow URL expiry is ~1h (research-sourced; exact TTL undocumented).
- Novita's image lane lives at `/openai/v1` while the chat preset uses
  `/v3/openai` (docs note both paths answer for chat; images documented
  only on `/openai/v1`).
- Siliconflow's capability guide shows an OpenAI-SDK example with
  `size`/`n`; the gateway pins the API-manual dialect
  (`image_size`/`batch_size`) — ⚠ verify live when a preset key lands.
- Image families stay filtered from the live `/models` sync (by design,
  the grok/minimax/nim rule) — statics are the only catalog path.

## Image editing

Edit-campaign E5 (2026-10-13): **none of these hosts has a
`/v1/images/edits` route** — hosted Kontext editing rides the SAME
`POST /v1/images/generations` endpoint as generation, with a per-host
image-input field the gateway translates. The gateway surface stays the
standard `POST /v1/images/edits` (`model`, `prompt`, `image`, `n`, …);
the provider maps it per preset. Same hermetic tier as generation —
**no preset key in this repo's `.env`**, everything below is
doc/spec-verified (siliconflow against their published OpenAPI spec,
pinned verbatim; together against their quickstart + reference pages —
2026-10-13), live verification rides the queued preset-key round.

What "edit" means here: **Kontext in-context editing** — exactly ONE
reference image, the prompt describes the whole-image transformation
("make it snowy", "give him a cowboy hat"). A multi-reference request
is an honest 400 on every dialect (unlike grok's 5-ref lane), and so is
`mask` (no host documents region masks) and `quality`.

| Preset | Edit models (upstream ids) | Reference field | Reference dialect | `size` | `n` |
| --- | --- | --- | --- | --- | --- |
| `siliconflow` | `black-forest-labs/FLUX.1-Kontext-dev` (curated static), `…-Kontext-max`, `…-Kontext-pro` (`input_image`), `Qwen/Qwen-Image-Edit` (un-curated) | `image` / `input_image` per model | **base64 data-URL only** (their `upload_image` schema): bare base64 is sniffed to a mime and wrapped (`data:image/jpeg;base64,…`), `data:` URLs pass verbatim, **http(s) URLs are an honest 400** — no URL form documented | honest 400 — the Kontext edit schema has NO size knob: edits match the reference image's dimensions. Omit `size` | sequential calls, cap 4 (no `batch_size` on the edit schema) |
| `together` | `black-forest-labs/FLUX.1-kontext-pro`, `…-kontext-max` (lowercase-k — their casing; no static curated, add via config `"imageModels"`) | `image_url` | **https URLs pass verbatim** (the documented form); bare base64 wraps to a data-URL (⚠ **live-pending** — b64 `image_url` is not documented by together, grok precedent until the preset-key round) | `WxH` → `width`+`height` ints; **omitted sends nothing** (the edit default matches the reference, unlike generation's explicit 1024×1024) | native `n`, documented 1–4 |
| `novita` + other presets / self-hosted | — | — | **no edit lane** — honest 400 (their OpenAI-compat image lane has no image-input param; img2img lives on the separate async v3 surface) | — | — |

Body rules across the edit dialects:

- **One static curated**: 
  `openai-compatible:siliconflow/black-forest-labs/FLUX.1-Kontext-dev`
  (kind `image`). Generation on it is an honest 400 — its upstream
  schema REQUIRES the reference image (`edit-only`), so the t2i lane
  does not exist. Kontext-max/pro and Qwen-Image-Edit are mapped in the
  dialect table but un-curated (config-file `"imageModels"` curation
  turns them on); together's kontext ids are deliberately un-curated
  (premium pricing unverified at the hermetic tier).
- The edit body carries ONLY what the curated schemas document — **no
  steps, no seed, no output_format** (Kontext-dev's schema has none of
  them; together's documented steps default 28 applies on its own).
- Response envelopes are the hosts' generation shapes (siliconflow
  `{images:[{url}]}` with ~1h URLs, together OpenAI `data[]`) — the
  default b64 mode downloads server-side immediately, with the
  User-Agent together's CDN requires; `response_format: "url"` clients
  keep the raw (expiring) URL.
- Errors keep the verbatim culture with the operation named:
  `OpenAI-compatible image editing failed [<endpoint id>] (<status>): <body>`.

Try it through the gateway — **requires `SILICONFLOW_API_KEY` plus a
`siliconflow` entry in `.miaw/openai-compatible.json`; not live-run in
this repo yet** (hermetic tier):

```bash
# reference image as base64 (raw bytes, the gateway sniffs the mime and wraps)
B64=$(base64 -i photo.jpg)
curl http://127.0.0.1:3000/v1/images/edits \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d "{
    \"model\": \"openai-compatible:siliconflow/black-forest-labs/FLUX.1-Kontext-dev\",
    \"prompt\": \"make it snowy\",
    \"image\": \"$B64\"
  }" | jq -r '.data[0].b64_json' | base64 --decode > edited.png
```

Quirks (docs/spec 2026-10-13, keyless round — every ⚠ waits for a
preset key):

- The Kontext casing differs per host on purpose: siliconflow
  `FLUX.1-Kontext-*` (uppercase-K, their OpenAPI enum), together
  `FLUX.1-kontext-*` (lowercase-k, their quickstart). The dialect table
  pins each host's own spelling.
- siliconflow's Kontext-max/pro schema marks `input_image` optional
  while its description says "required field" — the gateway forwards
  your reference either way; ⚠ verify a no-image call's behavior live
  if you ever want it (t2i on a Kontext model is not a documented
  lane).
- Together's docs label FLUX.1 Kontext "the previous generation's
  editing family" — current-gen editing there is FLUX.2
  `reference_images` (multi-image), recorded as a future round's
  candidate, not wired.
- siliconflow Kontext-dev's schema has NO `image_size` — do not send
  `size` on that lane (honest 400 explains why: edits match the
  reference's dimensions).
- Together's `kontext-dev` appears only in a compatibility note, not
  their models table — deliberately absent from the dialect.

## Audio (TTS + ASR)

*Added 2026-10-27 (audio campaign Phase 3, `docs/AUDIO-ROADMAP.md`
spec #10).* The two OpenAI-shaped audio routes replay the image
passthrough's structure: `POST {base}/audio/speech` (TTS, raw audio
bytes back with the upstream content-type) and
`POST {base}/audio/transcriptions` (ASR, multipart; the OpenAI
`{text}` JSON envelope back), translated per preset where the host's
own docs pin a dialect and passed through verbatim everywhere else.

### Which presets serve audio

| Preset | TTS | ASR | Notes |
| --- | --- | --- | --- |
| `groq` | ✓ orpheus pair | ✓ whisper pair | wav-only TTS, 200-char input ceiling; whisper ASR json/verbose_json/text; the orpheus lane is behind Groq's console terms gate (re-probed 2026-11-04: `model_terms_required` on the renamed `canopylabs/orpheus-v1-english`) |
| `deepinfra` | ✓ | ✓ | the audio plane lives on `https://api.deepinfra.com/v1` — NOT the chat preset's `/v1/openai` base (the gateway overrides per request) |
| `siliconflow` | ✓ CosyVoice2 | — | voice ids are `model:voice` strings; their ASR lane is not OpenAI-shaped, not curated |
| ~~`sambanova`~~ | — | — | RETIRED 2026-11-04: `Whisper-Large-V3`, its only ASR id, left the public /models — the preset claims no audio surface (raw passthrough below) |
| together / cerebras / fireworks / chutes / nebius / baseten / hyperbolic / novita / sambanova | — | — | no OpenAI-shaped audio documented; requests pass through and the host's own 404/error surfaces verbatim |
| custom / self-hosted | ✓ (passthrough) | ✓ (passthrough) | every param forwards verbatim — any host implementing the routes works |

Curated audio statics (the `kind:'audio'` catalog entries, TTS + ASR in
one list — statics are the only catalog path; the live-sync non-chat
filter keeps audio families out):

- **groq** — `canopylabs/orpheus-v1-english`,
  `canopylabs/orpheus-arabic-saudi`, `whisper-large-v3`,
  `whisper-large-v3-turbo`
- **deepinfra** — `hexgrad/Kokoro-82M`, `Qwen/Qwen3-TTS`,
  `openai/whisper-large-v3`, `openai/whisper-large-v3-turbo` (ids
  verified against their public `/models`)
- **siliconflow** — `FunAudioLLM/CosyVoice2-0.5B`
- ~~**sambanova** — `Whisper-Large-V3`~~ (retired 2026-11-04 — the id left
  the public /models; historical dialect: ASR-only, json/text, temperature
  rejected)

Custom endpoints curate their own via the `"audioModels"` config field
(the `"imageModels"` analog):

```json
{
  "work-vllm": {
    "baseUrl": "http://10.0.0.5:8000/v1",
    "audioModels": ["whisper-local", "speak-local"]
  }
}
```

### Voices per preset

The gateway's default voice is `alloy` (an OpenAI voice). Each TTS
dialect translates that injected default so voice-less requests work;
any other voice passes through and an unknown id errors upstream
verbatim.

- **groq orpheus** — English (`canopylabs/orpheus-v1-english`):
  `autumn`, `diana`, `hannah` (female) · `austin`, `daniel`, `troy`
  (male) — `alloy` maps to `troy`. Arabic
  (`canopylabs/orpheus-arabic-saudi`): `abdullah`, `fahad`, `sultan`
  (male) · `lulwa`, `noura`, `aisha` (female). Delivery steering rides
  bracketed tags in the text (`[cheerfully]`, `[whisper]`, …) on the
  English model — the `instructions` param honest-400s. Note: the
  orpheus models sit behind a Groq console terms-acceptance gate
  (`model_terms_required`) — accept once per model in the Groq
  playground as the org admin.
- **deepinfra** — voice is optional in their schema: `alloy` is dropped
  (the host's default voice applies); per-model voice lists live on
  each model's page.
- **siliconflow** — voice ids are `model:voice` strings:
  `FunAudioLLM/CosyVoice2-0.5B:alex/benjamin/charles/david` (male) ·
  `:anna/bella/claire/diana` (female); `alloy` maps to
  `FunAudioLLM/CosyVoice2-0.5B:anna`.

### Honest 400s (the dialect table, doc-verified 2026-10-27)

- **groq TTS** — `response_format` wav only (anything else — including
  the route's mp3 default — 400s naming the set; the gateway does not
  transcode); input capped at 200 chars; no `speed` knob, no
  `instructions`. **groq ASR** — `response_format` json | verbose_json
  | text (their own enum; srt/vtt 400 pre-wire); `language`, `prompt`
  and `temperature` forward.
- **deepinfra** — TTS formats mp3 | opus | flac | wav | pcm, speed
  0.25–4; ASR serves the full OpenAI response-format enum.
- ~~**sambanova ASR**~~ — RETIRED 2026-11-04 (`Whisper-Large-V3` left the
  public /models; the preset is audio-less — entry-less raw passthrough).
  Historical dialect for the record: response_format json | text only,
  temperature rejected, the ~30s/448-token community ceiling applied.
- **siliconflow TTS** — formats mp3 | opus | wav | pcm, speed 0.25–4;
  `sample_rate`/`gain`/`references` have no gateway knob and are never
  sent.

Everything not listed forwards verbatim on custom hosts (the
image-lane rule: a host without the route answers its own error, and
that error surfaces verbatim with the endpoint id).

### Live pins (groq, funded key, 2026-10-27)

Through the gateway: `whisper-large-v3` + `-turbo` transcription on
json (`{"text": …}` + groq's own `x_groq` id kept), verbose_json
(`task/language/duration/segments`) and text (`{text}` wrap) all 200;
srt/vtt answered groq's native enum error
(`response_format must be one of [json text verbose_json]`) — the
pre-wire 400 matches it exactly. The orpheus TTS pair reaches Groq but
sits behind the console terms gate above.

## Audio input on the chat lane (Part C)

*Added 2026-10-28 (audio campaign Part C C-3 — the hermetic/keyless
round; `docs/AUDIO-ROADMAP.md` Part C).* Audio rides `/v1/chat/completions`
as message content parts (the same three client shapes every audio-input
connector accepts — `input_audio` b64, `input_audio` data-URL-in-`data`,
`audio_url` data-URL), translated per preset exactly like the TTS/ASR
dialect table:

| Preset | Audio-input chat | Dialect | Notes |
| --- | --- | --- | --- |
| `deepinfra` | ✓ Voxtral pair | `input_audio {data, format}` verbatim | `mistralai/Voxtral-Mini-3B-2507` + `Voxtral-Small-24B-2507`; ids + per-second audio pricing verified on their public `/models` 2026-10-28 ($0.001 / $0.003 per audio minute) |
| `siliconflow` | ✓ Qwen3-Omni pair | `audio_url {url:'data:…'}` re-type | `Qwen/Qwen3-Omni-30B-A3B-Instruct` + `-Thinking`; docs-cited (their chat-completions reference names `audio_url` for the Qwen3-Omni series, ≤30s recommended) |
| groq / together / sambanova / novita / cerebras / fireworks / chutes / nebius / baseten / hyperbolic | — | honest 400 | no audio-input chat ids documented — the gateway's capability gate 400s audio parts naming the audio-capable connectors instead of forwarding them into a silent drop |
| custom / self-hosted | ✓ (passthrough) | `input_audio {data, format}` verbatim | the OpenAI shape IS the self-hosted dialect — any host implementing OpenAI chat + audio (vLLM etc.) |

Curated statics carry the `audioInput` catalog signal (`kind` stays
`chat` — these are chat models, unlike the `kind:'audio'` TTS/ASR
statics above):

- **deepinfra** — `mistralai/Voxtral-Mini-3B-2507`,
  `mistralai/Voxtral-Small-24B-2507`
- **siliconflow** — `Qwen/Qwen3-Omni-30B-A3B-Instruct`,
  `Qwen/Qwen3-Omni-30B-A3B-Thinking` (the `-Captioner` sibling is a
  captioning specialist, left un-curated)

Custom endpoints curate their own via `"audioChatModels"`:

```json
{
  "work-vllm": {
    "baseUrl": "http://10.0.0.5:8000/v1",
    "audioChatModels": ["qwen3-omni-local"]
  }
}
```

**Hermetic by choice (the standing keyless posture)**: neither preset has
a key in this gateway's `.env`, so no live battery ran — the dialects are
id-/docs-verified and the wire shapes are the pinned contract in the
offline suite. If you add a `DEEPINFRA_API_KEY` or `SILICONFLOW_API_KEY`,
the lanes ride as-is; the two ⚠ shape presumptions (deepinfra's
vLLM-style `input_audio`, siliconflow's data-URL form inside
`audio_url`) pin live on first use.

## Local Integration Test

With a real key in `.env` (single-endpoint mode pointed at a preset):

```bash
MIAW_INTEGRATION=1 npx vitest run packages/server/src/library-integration.test.ts
```

Two cases always run — the Groq fake-key honest-error probe and the
Novita public-catalog listing. The real round-trip + identity cases need
`OPENAI_COMPATIBLE_BASE_URL` + `OPENAI_COMPATIBLE_API_KEY`; preset hosts
pick their first curated model automatically, custom hosts (including
self-hosted) name the model explicitly with `OPENAI_COMPATIBLE_MODEL`:

```bash
OPENAI_COMPATIBLE_BASE_URL=https://api.deepseek.com/v1 \
OPENAI_COMPATIBLE_API_KEY=$DEEPSEEK_API_KEY \
OPENAI_COMPATIBLE_MODEL=deepseek-flash \
MIAW_INTEGRATION=1 npx vitest run packages/server/src/library-integration.test.ts -t openai-compatible
```

(Live-verified 2026-10-06 exactly this way: real generate + stream +
identity echo through the generic path in ~1.4s per round-trip.)

## Tradeoffs

- **One connector, many quirks**: error envelopes differ per host (see
  below) and surface verbatim rather than normalized — honest, but
  pattern-matching on error text is host-specific.
- **Catalog size**: DeepInfra/Together/Novita expose 100+ ids; the
  dynamic sync keeps all chat ids (the sidebar has search) rather than
  an allowlist — preset curated ids are the recommendation, the rest is
  bring-your-own.
- **No native Anthropic surface**: the gateway's `/v1/messages` still
  works through the automatic chat-completions translation.
- **Tools are forwarded** (2026-10-08 tools round): `tools`/`tool_choice`
  pass through verbatim next to the rest of the body, and the endpoint
  ids are in the gateway's `supportsTools` set — requests carrying
  `tools` reach the host instead of being gated. Hermetic-tested;
  actual tool support depends on each host/model.

## Common Failures

All shapes live-probed 2026-10-06 with a fake key — each surfaces
verbatim with the endpoint id and status:

| Host | Bad-key response |
| --- | --- |
| groq | 401 `{"error":{"message":"Invalid API Key","type":"invalid_request_error","code":"invalid_api_key"}}` |
| cerebras | 401 `{"message":"Wrong API Key","type":"invalid_request_error","param":"api_key","code":"wrong_api_key"}` |
| together | 401 `{"error":{"message":"Unauthorized"}}` |
| fireworks | 401 `{"error":{"message":"The API key you provided is invalid.","code":"UNAUTHORIZED",…,"request_id":…}}` |
| deepinfra | 401 `{"detail":"User is not authorized to access this resource"}` |
| siliconflow | 401 `{"code":30014,"data":null,"message":"Token is invalid."}` |
| chutes | 401 `{"detail":"Invalid token."}` |
| novita | `/models` is public — chat with a bad key answers 401 `{"code":401,"reason":"FAILED_TO_AUTH","message":"failed to authenticate API key",…}` |

A missing key answers `ProviderCredentialMissingError` naming the
endpoint's env var; a configured-but-empty setup registers nothing (the
Connect drawer shows the familiar not-configured card).

## Automated Coverage

- `packages/core/src/openai-compatible-provider.test.ts` — chat/stream/
  models, per-host error envelopes, preset table casing, config-file
  parse + endpoint resolution, model filtering.
- `packages/ai/src/openai-compatible-endpoints.test.ts` — endpoint
  descriptor synthesis + `MiawAI.listProviders`/`listCredentials`
  surfacing + runtime credential writes.
- `packages/server/src/openai-compatible-endpoints-file.test.ts` —
  config-file loading (default path, override, loud failures).
- `packages/cli/src/wizard.test.ts` — setup flow writes for preset +
  custom endpoints.
- `packages/server/src/library-integration.test.ts` — live round-trips
  (single-endpoint mode) + always-on honest-error/public-catalog cases.
