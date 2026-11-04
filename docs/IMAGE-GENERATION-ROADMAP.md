# Image-generation roadmap (internal)

Working notes for the image-generation campaign across all 30 connectors
as framed 2026-10-09 (the 2026-10-21 qoder/qoder-web intake postdates the
campaign — both are chat-only upstream, image N/A by the same matrix
logic — as does cohere 2026-10-26; the framing holds at 33 connectors).
Not part of the published site. Researched 2026-10-09 against live sources
(official vendor docs, the vendored sidecar reference, OpenRouter's catalog,
OSS gateway projects); sources per provider in Part B and the list at the
bottom. Companion to `PROVIDER-ROADMAP.md` — that file owns the chat-side
connector specs; this file owns everything `/v1/images/generations` and
`/v1/images/edits`.

**Update this file when live verification during implementation changes any
constant** — same discipline as `PROVIDER-ROADMAP.md`. Each provider section
below is the spec for its implementation session; facts marked ⚠ *verify
live* come from third-party sources or undocumented surfaces and must be
confirmed with our own key before being treated as truth.

## Current state (2026-10-09)

The gateway surface is already provider-agnostic and shipped:

- `POST /v1/images/generations` + `POST /v1/images/edits` →
  `Aggregator.createImageGeneration` / `createImageEdit` → optional
  `provider.imageGeneration` / `provider.imageEdit` hooks
  (`packages/core/src/types.ts`, `aggregator.ts:745-791`). A provider
  without the method gets an honest 400 `unsupported_operation` — same
  gate pattern as tools. Default model `openai/gpt-image-1-mini`
  (`DEFAULT_OPENAI_IMAGE_MODEL`), default `response_format: 'b64_json'`.
- Image capability is **structural** (does the provider implement the
  method?) — there is no `supportsImages` boolean on `ProviderAdapter`, and
  none should be added. Client-side visibility rides the
  `PROVIDER_CATALOG` capabilities arrays (`packages/ai/src/catalog.ts`):
  `image-generation` / `image-edit` flags exist there, currently set only
  for `openai` and `openai-subscription`.

Image-capable connectors wired through the gateway (12 rows here; the web-tier and token-plan twins are in the capability matrix below):

| Provider | Models | Notes |
| --- | --- | --- |
| `openai` | `gpt-image-1-mini` (+`image-fast` alias), `gpt-image-2.5-flare`, `gpt-image-2.5-sunburst` (statics, `models.ts:83-106`); dynamic `/models` keeps `gpt-image*` / `dall-e-3` families | generation + edit; `response_format` suppressed on gpt-image ids (`supportsImageResponseFormat`) |
| `openai-subscription` | `chatgpt-image-subscription` alias → `chatgpt/image-generation` | generation + edit via the Responses API `image_generation` tool, `ENABLE_OPENAI_SUBSCRIPTION_IMAGE_PROVIDER`-gated |
| `openrouter` | `google/gemini-nano-banana-2.1` + `bytedance-seed/seedream-5-0-flash` + `black-forest-labs/flux.2-klein-4b` statics (2026-10-12 expansion, each verified with a real generation before curation) + all dynamic-sync image ids (59 on 2026-10-12) | dedicated upstream `POST /api/v1/images`, b64-only (`response_format:'url'` → honest 400); quirks in OPENROUTER-GUIDE.md "Image generation" |
| `grok` | `grok-imagine-image-2.0` static (+`imagine-fast` alias); dynamic sync keeps filtering imagine ids by design | generation (edit = follow-up); `size` WxH translates provider-side to `aspect_ratio` + `resolution` (log-space snap over the 15-value set; ≥2048→2k, ≥1500→1.5k, else 1k); both response modes native; ticks pricing 1k/1.5k/2k = $0.04/$0.05/$0.06 per image; quirks in GROK-GUIDE.md "Image generation" (2026-10-09) |
| `minimax` | `image-01` static (+`image-fast-mm` alias); dynamic-sync allowlist keeps image-01 out by design | generation (edit = follow-up); `size` WxH → `aspect_ratio` snap over MiniMax's 8-value set; `b64_json`→`base64` enum translation; both response modes native (OSS URLs publicly fetchable); `n` native 1–9; errors ride in-band `base_resp` (200 + status_code≠0); $0.0035/image list; quirks in MINIMAX-GUIDE.md "Image generation" (2026-10-10) |
| `zai-web` | `z-image` static (+`image-fast-free` alias); no dynamic image sync by design | generation (no edit surface upstream); TS-side OAuth bridge reusing `ZAI_TOKEN` (env > `.zai-web-token.env`); `size` WxH → 7-value `ratio` snap + 1K/2K from long edge; `n` sequential ≤4; b64 via the `_next/image` passthrough proxy (raw OSS URLs 403 publicly); url mode returns the proxy URL (≤7-day TTL); ~50s @1K / ~168s @2K per image; quirks in ZAI-WEB-GUIDE.md "Image generation" (2026-10-10) |
| `hunyuan` | `hy-image-v3` + `hy-image-v3.5-preview` statics (+`image-fast-hy` alias); dynamic sync allowlist keeps hy-image ids out by design | generation **+ editing** (E4, 2026-10-24); TokenHub `/wand/` endpoints on the chat key/base — v3 `size` WxH **validated + passed through verbatim** (512–2048/side, ≤1024×1024 total px — no snapping, live-proven exact at off-preset 1448×724), v3.5 256–8192/side ≤16.7M px (4K via explicit size); `quality`/`n>1`/`response_format:'url'` honest 400s (signed COS URLs carry no ACAO — b64 server-side download only; the v3.5 links even 403 on re-fetch after first download); moderation arrives **in-band on HTTP 200** (`error` envelope, code 1002 policy, ~1s unbilled — not the documented 422); flat pricing — v3 20,000 tokens = **$0.032/image**, v3.5 15,000 tokens = **$0.024/image** (both lanes, edit AND generation, refs included); edits are reference-conditioned — v3 `images[]` raw-b64/URL ≤3 refs on the same endpoint, v3.5 chat-protocol `image_url` parts ≤20 refs (agentic upstream: internal generate tool + recaption for both surfaces); quirks in HUNYUAN-GUIDE.md "Image generation"/"Image editing" (2026-10-10/24) |
| `nim` | `flux.1-schnell` + `flux.1-dev` statics (both `kind: image`, no alias); dynamic sync allowlist keeps genai ids out by design | generation (no edit surface upstream); per-model **genai endpoints on a different host from chat** (`ai.api.nvidia.com`, same `NVIDIA_API_KEY`); `size` WxH snaps **per-side** to the 422 validator's 10-value ladder 768–1344 (ties round up; the docs' 7 fixed combos are a subset — 960×960 and 1344×1344 live-200); size omitted → explicit 1024×1024 (the size-less upstream lane returns the same image **5–60× slower**: 26s clean, 310s concurrent, vs ~4s); `quality`/`response_format:'url'`/`n>4` honest 400s; `n` sequential ≤4, partials never padded; output always JPEG (`output_format` ignored); envelope `artifacts[0].base64` b64-only, no usage fields (credits console-only); **schnell endpoint 504ing upstream 2026-10-10, re-checked STILL DOWN 2026-10-12** (303 s hang → 504, no body; flux.1-dev control green 200/4.3 s same key/host — schnell-specific upstream reprovision still missing); quirks in NIM-GUIDE.md "Image generation" (2026-10-10) |
| `openai-compatible` | together preset `black-forest-labs/FLUX.1-schnell-Free` + `FLUX.2-dev`, siliconflow `black-forest-labs/FLUX.1-schnell` + `FLUX.1-dev`, novita `ming-image-0.1-design` (all `kind: image` statics, per-endpoint ids `openai-compatible:<name>/<id>`; custom hosts curate via config-file `"imageModels"`); dynamic sync already strips image families — statics only | generation (no edit surface this round); generic `POST {base}/images/generations` passthrough + per-preset dialect table (together: width/height + per-model steps + OWN `response_format: "base64"\|"url"` enum + native `n` 1–4 + `output_format` jpeg/png, CDN downloads need a non-blank User-Agent; siliconflow: REQUIRED `image_size` 6-value enum snapped log-space, `batch_size` ≤4, URL-only `{images:[{url}]}` envelope ~1h expiry; novita: OpenAI-standard enums on the SPLIT image base `api.novita.ai/openai/v1` (chat preset is `/v3/openai`), `n` sequential ≤4, urls 24h; unknown/custom hosts: `size`/`n`/`response_format` verbatim passthrough, host errors verbatim); b64 default with server-side download; `quality` honest 400 on every dialect; **hermetic-verified only — no preset key in `.env`, live verification pending** (the config-`imageModels` statics lane, the verbatim host-error passthrough via the deepseek key — real 404 — and the keyless-preset credential gate were live-proven 2026-10-10); quirks in OPENAI-COMPATIBLE-GUIDE.md "Image generation" (2026-10-10) |
| `gemini` | `gemini-nano-banana-2.1` + `gemini-3-pro-image` + `gemini-3.1-flash-lite-image` statics (+`image-fast-gm` alias); dynamic sync filters to exactly the curated trio by design | generation (edit = follow-up: reference-image input blocks / `previous_interaction_id` conversational editing; `tools` grounding also follow-up); Google Generative Language **Interactions API** `/v1beta/interactions` — image-first connector, no chat surface (`x-goog-api-key` header, not Bearer); strict schema — the adapter sends exactly `{model, input, response_format}` (any unknown param → upstream 400 "Unknown parameter 'n'."); `size` WxH → aspect_ratio log-space snap (14-value set) + image_size 1K/2K/4K from the long edge (4K live-green on our key); flash-lite 1K-only honest 400 — its upstream 2K/4K lane answers a misleading 404 "Requested entity was not found"; b64-only (url honest 400); jpeg-only (`output_format` non-jpeg honest 400 — upstream mime accepts exactly `'image/jpeg'`); quality honest 400; n sequential ≤4, partials never padded, multi-image interactions keep every image block; thinking billed by default (`total_thought_tokens`); SynthID watermark on every image; quirks in GEMINI-GUIDE.md "Image generation" (2026-10-11) |
| `zai` | `glm-image` + `cogview-4-250304` statics (+`image-fast-zai` alias); no dynamic image sync (`/api/paas/v4/models` lists only the chat fleet — the statics are the catalog) | generation (no edit surface upstream); upstream `POST api.z.ai/api/paas/v4/images/generations` (Bearer `ZAI_API_KEY`, PAYG — the account balance must be positive: unfunded → 429 code 1113 on every call); `size` WxH snaps to the two 7-value preset tables (glm-image `1280x1280, 1568x1056, 1056x1568, 1472x1088, 1088x1472, 1728x960, 960x1728` default 1280x1280; cogview `1024x1024, 768x1344, 864x1152, 1344x768, 1152x864, 1440x720, 720x1440` default 1024x1024) — upstream's real validator is per-side 512–2880px, multiple of 32, ≤2²² px and custom legal sizes ARE honored (1472x1472 live-exact; the docs' 512–2048 is stale) but the gateway deliberately snaps; `quality` REAL on glm-image (hd\|standard forwarded verbatim — upstream 400s code 1214 otherwise) / honest 400 on cogview (upstream silently accepts it there); `response_format` both honored — `url` returns the 30-day (doc-sourced) public `mfile.z.ai` URL, b64 default downloads server-side; bytes ALWAYS JPEG behind `.png` URLs/`image/png` content-type, `_watermark` on every output; `output_format` jpeg-only honest 400; `n` sequential ≤4, partials never padded (upstream IGNORES n — even n:0 bills one image); envelope `{created, data:[{url}]}` (epoch `created` passthrough; `id`/`request_id` dropped; no usage fields — billing console-side); errors `{"error":{code,message}}` string codes; latency 7.5–90s; $0.015/$0.01 per image; quirks in ZAI-API-GUIDE.md "Image generation" (2026-10-11) |
| `qwencloud` | `qwen-image-3.0-pro` + `wan2.7-image` + `z-image-turbo` statics (kind image); dynamic sync keeps filtering image ids by design (statics are the image catalog, `<provider>/<id>` covers the rest incl. dated snapshots) | generation **+ editing** (2026-10-24, PAYG key); DashScope-native `POST /api/v1/services/aigc/multimodal-generation/generation` on the per-key-type host (NOT compatible-mode); envelope `output.choices[].message.content[]` `{image}` items — n>1 = one choice per image, z-turbo's `{text}` echo skipped; sizes arbitrary W*H honored EXACTLY (2.0-pro 1023×1025 verbatim) except **z-turbo silently snaps to 1024×1024**; per-family area bounds + n caps (1–6 qwen-image, 1–12 wan, 1 z-turbo) enforced upstream with precise 400s surfaced verbatim; edits = reference-conditioned `{image}` content items (data-URL refs live-verified on 2.0-pro + 3.0-pro, vision-verified; mask honest-400); signed dashscope-oss URLs publicly fetchable + reusable but no ACAO → b64 default server-side download, url mode passes the link (qwencloud-web precedent); `quality`/`output_format` honest 400; watermark/prompt_extend/negative_prompt/seed accepted silently (not on the OpenAI surface); pricing 3.0-pro $0.003/in + $0.04/1K, wan $0.03, z-turbo $0.015–0.03, 2.0-pro $0.075; latency z ~4s … 3.0-pro 39–54s; quirks in QWENCLOUD-GUIDE.md "Image generation" (2026-10-24) |

Carried open item from the 2026-10-09 OR round: **OpenRouter's `openai/*`
image endpoints 401 upstream with OR's own `sk-proj-` credential** (hit on
`gpt-5-image-mini` and `gpt-5.4-image-2`) — vendor-side, re-check before
curating any `openai/*` image id on OR. **Re-checked 2026-10-12: STILL
RED** — `openai/gpt-5-image-mini` on `/api/v1/images/generations` answers
401 `{"error":{"message":"Incorrect API key provided:
sk-proj-********************************************************************************************************************************************************8V8A. You c…","code":401,"metadata":{"provider_name":"OpenAI"}}`
in 0.8 s — OpenAI rejects OpenRouter's internal `sk-proj-` credential, not
ours (`sk-or-v1-…` was accepted for auth). Keep re-checking opportunistically;
curate `openai/*` image ids only when it turns green.

## Capability matrix — all 30 connectors

Verdicts researched 2026-10-09. "Key in hand" = a credential in `.env` /
sidecar today already works for the image path, no user action needed.

| Provider | Tier | Upstream image capability | Path | Key in hand | Verdict | Phase |
| --- | --- | --- | --- | --- | --- | --- |
| `openai` | API | gpt-image family, gen + edit | wired | ✅ | ✅ **shipped** | 0 |
| `openai-subscription` | OAuth sub | ChatGPT image gen via Responses tool, gen + edit | wired | ✅ | ✅ **shipped** | 0 |
| `openrouter` | API | 59 image ids incl. nano-banana-2.1 | wired | ✅ | ✅ **shipped**; expansion = more statics + `openai/*` 401 re-check | 0/4 |
| `grok` (xAI) | API | `grok-imagine-image-2.0` live upstream (seen in /models 2026-10-07, filtered by design); gen + edit + deferred-async | `POST /v1/images/generations` + `/edits` on api.x.ai | ✅ `XAI_API_KEY` | ✅ **shipped + live-verified 2026-10-09** (generation; edit = follow-up round) | **1** |
| `minimax` | API | `image-01` t2i + i2i subject-reference | `POST /v1/image_generation` on api.minimax.io | ✅ `MINIMAX_API_KEY` | ✅ **shipped + live-verified 2026-10-10** (generation; `subject_reference` i2i probe-confirmed → edit follow-up) | **1** |
| `zai-web` | Web (sidecar) | image.z.ai "Z-Image" product — free with chat.z.ai account | OAuth `ZAI_TOKEN` → session → `POST image.z.ai/api/proxy/images/generate` | ✅ `ZAI_TOKEN` (sidecar env) | ✅ **shipped + live-verified 2026-10-10** (generation; no edit surface upstream — N/A) | **1** |
| `hunyuan` | API | `hy-image-v3` + `hy-image-v3.5-preview` (multi-turn edit, 4K); image families confirmed live in intl /models | `/v1/wand/hunyuan-image/v3-generation` + `/v35-generation` on TokenHub intl | ✅ `HUNYUAN_API_KEY` | ✅ **shipped + live-verified 2026-10-10 (generation) + 2026-10-24 (editing, E4 — v3 `images[]` refs + the v3.5 chat-protocol lane, both statics curate)** | **2** |
| `nim` | API | FLUX.1-schnell/-dev hosted (genai endpoints, custom payload) | `POST ai.api.nvidia.com/v1/genai/black-forest-labs/flux.1-schnell` | ✅ `NVIDIA_API_KEY` | ✅ **shipped + live-verified 2026-10-10** (generation; schnell endpoint was 504ing upstream that day — wiring live + error honest, re-check when NVIDIA reprovisions; no edit surface upstream — N/A) | **2** |
| `openai-compatible` | Generic | together (FLUX.1-schnell-**Free** + FLUX.2-dev, width/height/steps, own `base64` enum), siliconflow (FLUX.1-schnell/-dev, `image_size` presets, URL 1h expiry), novita (`ming-image-0.1-design`, OpenAI enums) | generic `POST {base}/v1/images/generations` passthrough | ✅ per-preset `keyEnv` (presets currently keyless in `.env`) | ✅ **shipped 2026-10-10, hermetic-verified** — live verification pending (preset keyless); host-error/statics/keyless lanes live-proven via the deepseek key | **2** |
| `gemini` (direct) | API — **new connector** | Nano Banana family via the Interactions API (see spec) | `POST generativelanguage.googleapis.com/v1beta/interactions` | ✅ `GEMINI_API_KEY` in `.env` (2026-10-09) | ✅ **shipped + live-verified 2026-10-11** (generation; conversational edit = follow-up) — native nano-banana/3-pro without OR markup | 2 |
| `zai` (PAYG, new credential path) | API | `glm-image`, `cogview-4-250304` | `POST api.z.ai/api/paas/v4/images/generations` | ✅ `ZAI_API_KEY` in `.env` (2026-10-09) | ✅ **shipped + live-verified 2026-10-11** (generation; no edit surface upstream — N/A) | 2 |
| `gemini-web` | Web (browser) | nano-banana image gen in gemini.google.com UI | browser transport — 3-hop manifest byte walk in the resident page | ✅ `GEMINI_WEB_SESSION` (browser transport makes it optional) | ✅ **shipped + live-verified 2026-10-11** (generation; conversational edit = follow-up — needs conversation-continuation design) — the campaign's first web-tier image connector | **3** |
| `grok-web` | Web (WS) | grok.com Imagine via the dedicated `/ws/imagine/listen` socket (mgw flags exist but give 1 uncontrolled image — see spec #10) | WS imagine listener: aspect_ratio + num_generations native, in-band b64 finals + public imagine-public.x.ai URLs | ✅ `GROK_WEB_SESSION` (browser transport makes it optional) | ✅ **shipped + live-verified 2026-10-11** (generation: b64 + native n=2 + aspect snap proven end-to-end). **url-mode e2e CLOSED 2026-10-12** (the R13 rider landed inside the reset window: `response_format:url` 200/12.0 s → imagine-public.x.ai URL, public byte fetch 200/360 KB JPEG 960×960 — the 2026-10-12-morning refusal was the image window, which reset within the day); no edit surface this round | **3** |
| `qwen-web` + `qwencloud-web` | Web | chat.qwen.ai "Create Image" mode (`t2i` chat_type, `qwen-image-2.0-pro`) + qwencloud.com /try-ai "Image Generation" scene (zelda async task, `qwen-image-3.0-pro`) | qwen-web: t2i on the existing `/api/v2` SSE bridge, URL in `delta.content` (`phase:image_gen`), public cdn.qwenlm.ai byte lane; qwencloud-web: `createAsyncPredictTask` + `getAsyncPredictTask` poll on the cs-data form gateway (no cs-stream token), public dashscope-oss original byte lane | ✅ `QWEN_WEB_TOKEN` / `QWENCLOUD_WEB_SESSION` | ✅ **shipped + live-verified 2026-10-11** (both tiers: b64 + url + n honored end-to-end, honest-400s, chat regression clean — see spec #11; image edit NOT wired: chat.qwen.ai's `image_edit` chat_type and qwencloud's `qwen-image-edit` model are separate upstream surfaces, follow-up if wanted) | **3** |
| `chatgpt-web` | Web (browser) | chatgpt.com image tool | image-tool asset extraction | ✅ (session needs re-login) | low priority — ChatGPT images already served by `openai-subscription` | 3-opt |
| `qwencloud` | API | Qwen-Image family — DashScope-**native** protocol only (NOT compatible-mode); 11 image ids live on the PAYG /models (3.0-pro/3.0, 2.0-pro/2.0 + dated snapshots, wan2.7-image(-pro), z-image-turbo) | sync `multimodal-generation` endpoint | ✅ `QWENCLOUD_API_KEY` (PAYG `sk-ws-…` — the Token Plan lapsed 2026-10-22, old `sk-sp-` key dead) | ✅ **shipped + live-verified 2026-10-24 (generation + reference editing)** — premise flipped post-lapse: a PAYG key serves the FULL family; curated `qwen-image-3.0-pro` + `wan2.7-image` + `z-image-turbo` statics — see spec #13 | **5** |
| `mistral` | API | no standalone images endpoint; the only API lane is the **Agents `image_generation` tool** — live-probed 2026-10-26: output is FLUX (signed `mistralaiblackforestprod.blob.core.windows.net` URL, 1 h expiry) at a FIXED 1152×896 JPEG, no size/aspect steering, tool takes `prompt` only (no edit input) | `POST /v1/conversations` one-shot (`model` + `tools:[{type:"image_generation"}]` inline — NO agent pre-creation needed, `store:false` works) | ✅ `MISTRAL_API_KEY` (probed live: agents API 200, one-shot conv 200/6.7 s) | N/A — **permanent, triaged 2026-10-26**: the lane is stateless and works, but it's strictly dominated by our existing FLUX lanes (nim `flux.1-dev` size-flexible, OR `flux.2-klein-4b` $0.014) — no Mistral-branded image model exists, no edit capability, and the per-image price is UNPUBLISHED (billed as opaque `connector_tokens` 282–292 + ~500 chat tokens/turn) — see spec #14 | — |
| `minimax-web` | Web | MiniMax Agent web image creation — **"Image Generation" mode is cosmetic; images come from an agentic `connector__matrix__generate_image` tool loop on the ordinary chat SSE, URLs via the drive download-url API (spec #16)** | same signed chat bridge + `drive/file/{node_id}/download-url` → pre-signed public OSS | ✅ `MINIMAX_WEB_TOKEN` | ✅ **shipped + live-verified 2026-10-12** (`minimax-web/image-01` static: b64 200/45.7 s 1024×1024, native n=2 batch 200/56.6 s 2×1376×768 (1280x720 snap), url mode, 5 honest-400s, chat regression clean; watermark + agent-rewrite quirks pinned — see spec #16) · **edits shipped + live-verified 2026-10-26 (edit-campaign E7)**: reference URLs steer the tool's `input_urls` (public http(s) only), size steering beats the reference aspect, unwatermarked edit renders — see spec #16's edit lane | 4 |
| `minimax-token-plan` | Sub-key | **Subscription Key ACCEPTED on `/v1/image_generation` (re-verified live 2026-10-12: HTTP 200 + image; token-plan quota windows show NO draw from image turns — attribution to the PAYG balance is console-only)** | same endpoint as PAYG | ✅ | ✅ **shipped + live-verified 2026-10-12** (`minimax-token-plan/image-01` static + `image-generation` capability; gateway round-trip 200/17 s JPEG) | 4 |
| `anthropic` | API/OAuth | **none** — Claude produces no images (vision input only) | — | — | N/A — permanent | — |
| `codex` | CLI sub | none (coding CLI) | — | — | N/A — permanent | — |
| `zai-subscription` | Sub-key | GLM Coding Plan is chat-only — image gen is not part of the plan | — | — | N/A — permanent (re-check only if Z.AI bundles images into the plan) | — |
| `deepseek` + `deepseek-web` | API/Web | none — DeepSeek ships no image model | — | — | N/A — permanent | — |
| `mimo` + `mimo-web` | API/Web | none — MiMo is LLM (+asr/tts, deliberately filtered) | — | — | N/A — permanent | — |
| `kimi` + `kimi-web` | API/Web | none — Moonshot has no text-to-image model (platform.kimi.ai is LLM/multimodal-input only) | — | — | N/A — re-check if Moonshot ships one | — |
| `perplexity` | API | none — Agent API is search/chat only | — | — | N/A — permanent | — |

Reading of the matrix: **19 of 30 connectors can serve images** — 18
shipped + live-verified (openai, openai-subscription, openrouter from
Phase 0; grok/minimax/zai-web, Phase 1 complete 2026-10-10; hunyuan, nim,
openai-compatible, gemini, zai, Phase 2 complete 2026-10-11; gemini-web,
grok-web, qwen-web + qwencloud-web, Phase 3 complete 2026-10-11;
minimax-token-plan, Phase 4 cheap batch 2026-10-12; minimax-web, Phase 4
round 13 2026-10-12; qwencloud, Phase 4 PAYG round 2026-10-24 —
generation **and** reference editing on the DashScope-native multimodal
endpoint); the one remaining conditional (`mistral`) was triaged to
**permanent N/A 2026-10-26** (agent-tool FLUX output dominated by our
lanes — spec #14), `chatgpt-web` stays possible-but-optional (served by
`openai-subscription`), and the rest are honest 400s forever.
"ChatGPT" from the original ask is already served (`openai` gpt-image +
`openai-subscription` ChatGPT tool); "nano banana" is already served
through OpenRouter and gains a native path (direct API / gemini-web) in
this campaign.

## Delivery phases

Effort-ranked, tiers mixed — each phase is one or more implementation
sessions, shipped + live-verified per repo convention (hermetic suite green
first, then live round through the gateway with our own key).

| Phase | Content | Why this order |
| --- | --- | --- |
| **0 — baseline** | already shipped (openai / openai-subscription / openrouter) + OR `openai/*` image 401 re-check | exists; the re-check is a 5-minute probe |
| **1 — quick wins** | ✅ **COMPLETE 2026-10-10** — `grok` (2026-10-09), `minimax` (2026-10-10), `zai-web` (2026-10-10) all shipped + live-verified | existing keys, synchronous REST, no browser protocol work; three sessions or one batched session |
| **2 — medium API** | ✅ `hunyuan` **shipped + live-verified 2026-10-10** (round 1 of the phase, with decision #7 folded in); ✅ `nim` **shipped + live-verified 2026-10-10** (round 2 — FLUX envelope captured, schnell 504-quirk pinned); ✅ `openai-compatible` passthrough **shipped 2026-10-10** (round 3 — hermetic-verified, preset keys absent so live happy-path verification pending); ✅ `gemini` direct **shipped + live-verified 2026-10-11** (round 4 — Interactions envelope captured, 4K green on our key, flash-lite 404-quirk pre-empted); ✅ `zai` PAYG **shipped + live-verified 2026-10-11** (round 5 — the campaign's final Phase 2 round). **Phase 2 COMPLETE** — 5 of 5 rounds shipped + live-verified (hunyuan R1 / nim R2 / compat R3 / gemini R4 / zai R5); remaining open items: compat preset-key live verification + Phase 3 web tiers | custom endpoint/payload shapes but still plain REST |
| **3 — web protocols** | ✅ `gemini-web` **shipped + live-verified 2026-10-11** (round 1) · ✅ `grok-web` **shipped + live-verified 2026-10-11** (round 2 — imagine listener, native n + aspect, in-band b64 + public urls, flat rate-limit refusal fast-fail fixed live) · ✅ `qwen-web` + `qwencloud-web` **shipped + live-verified 2026-10-11** (round 3 — BOTH tiers' image modes wired: t2i-on-the-chat-bridge + zelda async task; b64/url + n + honest-400s + chat regression all green). **Phase 3 MANDATORY WORK COMPLETE** — all three mandatory web rounds (gemini-web, grok-web, qwen-web/qwencloud-web) shipped + live-verified; `chatgpt-web` remains optional-only (ChatGPT images already served by `openai-subscription`) | browser/WS protocol capture sessions — the M1 web-bridge discipline applies |
| **4 — conditional/stretch** | ✅ `minimax-token-plan` image static **shipped + live-verified 2026-10-12** (cheap-batch round: key re-verified, static + capability, gateway 200/17 s — see spec #15 triage + the run log). ✅ `openrouter` statics expansion **shipped 2026-10-12** (`seedream-5-0-flash` + `flux.2-klein-4b`, both real-generation-verified; the `openai/*` 401 re-check still red — vendor-side). ✅ `minimax-web` image mode **shipped + live-verified 2026-10-12** (round 13, spec #16: discovery resolved — the composer button is cosmetic, images ride the ordinary chat SSE as an agentic tool loop; `minimax-web/image-01` static end-to-end green through the gateway, grok-web url-mode rider also cleared — see spec #16 + the run log; **the no-prerequisites queue is EMPTY after this round**). ✅ `qwencloud` DashScope-native **shipped + live-verified 2026-10-24** (spec #13 reopened on a changed premise: the Token Plan lapsed 10-22 and a PAYG `sk-ws-…` key now serves the FULL image family — generation + reference editing, curated 3.0-pro/wan/z-turbo statics; the old wan-only + sk-sp- streaming premises moot). `mistral` agent-tool triaged **PERMANENT N/A 2026-10-26** (spec #14 — the lane itself works one-shot, but the output is fixed-size FLUX we already serve better; the LAST open image row — the roadmap's image queue is now fully drained). NIM schnell reprovision re-checked 2026-10-12: **still 504 upstream** (dev green) | each gated on an unknown (key acceptance, workspace host, UI availability) — cheap probes first, park on red |
| **5 — image-edit campaign** (Part C, queued 2026-10-12) | ✅ **RUNNABLE SET COMPLETE 2026-10-13, ALL ROUNDS CLOSED BY 2026-10-24** — E1 `grok` ✅ shipped + live-verified · E2 `minimax` (+ mmtp twin) ✅ shipped + live-verified · E3 `gemini` ✅ shipped + live-verified · E4 `hunyuan` ✅ shipped + live-verified 2026-10-24 (key-side park cleared — v3 refs + the v3.5 chat-protocol lane, see the matrix row) · E5 `openai-compatible` ✅ shipped hermetic (live rides the queued preset-key round) · E6 `openrouter` ✅ shipped + live-verified · E7 riders ✅ probed 2026-10-13 (nim NOT-WIREABLE) + ✅ **minimax-web i2i follow-up SHIPPED + LIVE-VERIFIED 2026-10-26**; openai + openai-subscription edits shipped pre-campaign. Edit surface now on 11 connectors (openai, openai-subscription, grok, minimax + twin, gemini, hunyuan, openai-compatible, openrouter, qwencloud, minimax-web) | generation campaign complete; edit surface + catalog flag already exist — effort-ranked API-documented first |

**Image editing** rides as a follow-up per provider wherever upstream
supports it (never blocks the generation round): xAI edits (multi-ref,
`<IMAGE_n>`), MiniMax `subject_reference`, Hunyuan v3.5 chat-protocol
editing, gemini-direct conversational editing, Qwen-Image-Edit, OpenRouter
`input_references`. v1 generation rounds ship generation only; edit rounds
are separate sessions listed in each spec.

## Cross-cutting architecture decisions

Numbered, same convention as `PROVIDER-ROADMAP.md` — implementation
sessions treat these as settled unless a live round contradicts them (then
update this file first).

1. **No new gateway surface.** Everything lands on the existing
   `POST /v1/images/generations` + `POST /v1/images/edits` with the
   existing OpenAI-shaped schema (`model`, `prompt`, `n`, `size`,
   `quality`, `response_format`, `output_format` [+ `image`/`mask` on
   edits]). No per-provider image routes.
2. **Capability stays structural.** Provider adapters express image
   support by implementing `imageGeneration`/`imageEdit`; the aggregator's
   `if (!provider.imageGeneration)` honest-400 gate dispatches. The
   client-visible signal is the `PROVIDER_CATALOG` capabilities array —
   each image round adds `'image-generation'` (and `'image-edit'` where
   shipped) to its provider's entry. No new booleans on the adapter
   interface.
3. **Gateway param shape is OpenAI; translation is provider-side.**
   Upstreams that want `aspect_ratio`/`resolution` (xAI, image.z.ai,
   gemini), `width`/`height` (NIM, together), or preset `size` strings
   (Z.AI, Qwen, Hunyuan) translate inside the provider from the gateway's
   `size`/`quality`. `size` is `WxH`; providers that only take a ratio
   compute it from WxH and snap to the nearest supported preset (table in
   each spec). Unknown/unsupportable values → honest 400 `invalid_request`
   naming the supported set, never a silent default.
4. **Response normalization: b64 is the gateway default and the
   interop currency.** Aggregator already defaults `responseFormat:
   'b64_json'`. Providers whose upstream returns URLs (Z.AI 30-day,
   Hunyuan 12-hour signed, Qwen 24-hour, together/siliconflow 1-hour,
   image.z.ai) **download server-side and inline b64** when the client
   asked for b64 (the default) — node fetch is proven against all these
   hosts except Hunyuan's signed URLs, where the docs warn browser access
   is rejected but curl works (⚠ verify live). `response_format:'url'` is
   honored only where the upstream URL is stable and publicly fetchable by
   the client (image.z.ai, Z.AI PAYG, Qwen); elsewhere it is an honest
   400, exactly like the OpenRouter precedent. Expiry is disclosed in the
   provider guide.
5. **`n` handling.** Native `n` where documented (openai, openrouter,
   xAI, Qwen sync 1–6). Providers with single-image responses (Z.AI,
   NIM/FLUX, image.z.ai, gemini) loop server-side up to a small cap
   (proposal: 4) when `n > 1`; partial failures return what succeeded —
   never padded, mirroring the OR short-`data[]` precedent. MiniMax/
   Hunyuan `n` is undocumented → single call, verify live, then decide.
6. **Curation: curated statics, not filter loosening.** The grok
   aggregator filter drops `imagine|image|…` ids from dynamic sync
   (aggregator.ts:333-346) and qwencloud's drops image families — those
   stay; image models enter the catalog as curated statics in `models.ts`
   (repo precedent: `google/gemini-nano-banana-2.1`). OpenRouter is the
   exception (its sync already keeps image ids).
7. **Playground classification goes capability-driven.** ✅ **SHIPPED
   2026-10-10** (folded into the hunyuan round, Phase 2 round 1): image
   statics now carry `kind: 'image'` from the registry through
   `ModelInfo` (declared in the Fastify response schemas so it survives
   serialization) to the playground, where `modelKind()` is metadata-first
   with the id-pattern kept only as the fallback for dynamic-sync ids
   (openrouter's live image families — their sync carries no modality
   data yet). Fixes the live misclassification of
   `openrouter/google/gemini-nano-banana-2.1` (no "image" substring → was
   shown as chat, and ConnectPanel's Test action would have chat-tested
   it). OpenRouter's catalog entry also gained its missing
   `image-generation` capability (a Phase 0 omission found during the
   fold-in).
8. **Standard image-round footprint** (per provider, checklist):
   [ ] provider `imageGeneration` (+ `imageEdit` if in scope) with
   normalization + honest param errors · [ ] curated statics/alias in
   `models.ts` · [ ] `PROVIDER_CATALOG` capabilities updated ·
   [ ] hermetic provider tests (payload shape, param mapping, envelope
   passthrough, error mapping — pattern: `openrouter-provider.test.ts`
   image suite) + aggregator routing test · [ ] live verification round
   through the gateway (happy path incl. real image decode, every mapped
   param, honest-error envelopes, `n` behavior) · [ ] guide section for
   published-guide providers (pattern: OPENROUTER-GUIDE "Image
   generation") · [ ] coverage-report Notes/§3c row + run-log entry in
   PROVIDER-ROADMAP.md + status flip in this file.
9. **Out of scope (non-goals) for the whole campaign:** video generation
   (grok `-video`, Hunyuan video, wan video), audio, xAI `deferred`
   async + poll mode, Gemini batch API (24h turnaround), Imagen (shut
   down upstream), upscale/variation endpoints, streaming generation
   (`partial_image` events) — revisited only after every phase ships.

# Part B — per-provider requirement specs

Each spec is the requirement source for its implementation session.
Facts marked ⚠ *verify live* are research-sourced and must be confirmed
with our own key/credential before implementation hard-codes them.

## Phase 1 — quick wins

### 1. xAI API (`grok`) — image generation + edit — ✅ SHIPPED + LIVE-VERIFIED 2026-10-09 (generation) · 2026-10-13 (editing, edit-campaign E1)

Shipped as image-campaign Phase 1 round 1: `imageGeneration` on `GrokProvider`
(+ curated static `grok/grok-imagine-image-2.0` + `imagine-fast` alias +
`image-generation` catalog capability). Live round corrected the research
constants — all ⚠ items resolved: **upstream default response mode is `url`**
when `response_format` omitted (gateway always sends explicit, default
b64_json); **`created` never arrives** — always synthesized locally;
**`n:2` returns the full data[]** and bills linearly; **`output_format`
accepted-and-ignored** at 1k; **mime varies by tier** (JPEG @1k/1.5k,
PNG @2k — per-item `mime_type` authoritative, dropped by gateway); tier
pricing 1k $0.04 / 1.5k $0.05 / 2k $0.06 per image via
`usage.cost_in_usd_ticks` (1 USD = 10^10 ticks); "1k"=1024 / "1.5k"=1728 /
"2k"=2048 long-edge pixels; size-omitted default rendered 832×1248 portrait
JPEG; bogus ids → upstream 404 `{"code":"not-found","error":"The model …
does not have access…"}`. **`imageEdit` shipped 2026-10-13 as edit-campaign
E1** (the round that established the edit-round footprint): same endpoint
family at `/v1/images/edits`, references as ImageUrl objects
`{url, type:"image_url"}` (**live-corrected premise — the documented string
form 422s `expected struct ImageUrl`**), single `image` / `images[]` ≤5
(upstream caps at 5 — live-pinned), `<IMAGE_n>` prompt addressing with NO
gateway rewriting, mask/quality honest 400s, generation's size translation
and response semantics reused verbatim; edit pricing = generation + $0.03
first reference + $0.01 per additional ref (1k $0.07 / 1.5k $0.08 / 2k $0.09),
~8-11s/edit, url mode publicly fetchable. Full write-up: GROK-GUIDE.md
"Image generation" + "Image editing". Deferred-async remains a non-goal.

**Upstream contract** (official docs, docs.x.ai REST reference):

- `POST https://api.x.ai/v1/images/generations`, Bearer `XAI_API_KEY` —
  same credential and base as the chat connector.
- `POST https://api.x.ai/v1/images/edits` — edit follow-up round.
- Model: `grok-imagine-image-2.0` (live upstream, seen in our 2026-10-07
  /models probe; docs examples use only this id).
- Body: `prompt`, `model`, `n`, `response_format` (`url` | `b64_json`),
  `aspect_ratio` (1:1, 3:4, 4:3, 9:16, 16:9, 2:3, 3:2, 9:19.5, 19.5:9,
  9:20, 20:9, 1:2, 2:1, 21:9, 5:2, `auto`), `resolution` (`1k`/`1.5k`/
  `2k`). No `size`/`quality` upstream — translation is mandatory.
  Edits add `image` (url | base64 data-URL | Files API `file_id`) or
  `images[]` multi-reference, referenced in-prompt as `<IMAGE_0>`, …
- Response: `{data: [{url | b64_json, mime_type}]}` — no `revised_prompt`
  documented. Deferred-async mode (`deferred` + `GET /v1/images/{id}`
  202→200) and `storage_options`/upload-URLs exist — non-goals.
- Billing: no flat per-image price; `usage.cost_in_usd_ticks` (1 USD =
  10¹⁰ ticks) — surface in logs/guide, no gateway field (same treatment
  as OR `usage.cost`).

**Gateway mapping:**

- Statics: `grok/grok-imagine-image-2.0` (+ alias, proposal:
  `imagine-fast`). Dynamic filter untouched (imagine ids stay out of
  sync).
- Param translation: `size` `WxH` → nearest `aspect_ratio` + `resolution`
  (2K→`2k`, 1.5K→`1.5k`, else `1k`); explicit ratio tables in provider
  constants; `quality` → honest 400 (no upstream equivalent).
- `response_format` passthrough (both modes native). `created` synthesized
  locally if absent (OR precedent).
- `imageEdit`: **shipped 2026-10-13 (edit-campaign E1)** — gateway `image`
  (base64) → upstream ImageUrl object `{url: data-URL, type: "image_url"}`
  (the string form live-422s); multi-image via gateway edit `image` array →
  `images[]` of the same objects, ≤5 references (upstream-capped).

**Risks / verify live:** pricing envelope on our key; whether `n > 1`
returns full `data[]`; b64 vs url default when `response_format` omitted.

**Tests:** hermetic — payload shape (aspect/resolution translation,
omitted-optionals omitted), envelope mapping, edit round-trip; live —
happy path decode, param matrix, honest 400s, ticks pricing note.

**Sources:** docs.x.ai REST reference "Images", "Image Generation"
capability page, Imagine overview; grok2api (OSS, web tier) for product
mapping only.

### 2. MiniMax PAYG (`minimax`) — image generation — ✅ SHIPPED + LIVE-VERIFIED 2026-10-10 (generation) · 2026-10-13 (editing, edit-campaign E2)

Shipped as image-campaign Phase 1 round 2: `imageGeneration` on
`MinimaxProvider` (+ curated static `minimax/image-01` + `image-fast-mm`
alias + `image-generation` catalog capability). Live round corrected the
research constants — all ⚠ items resolved: the official API reference
**documents `n` (integer, default 1, range 1–9)** — the "undocumented"
premise was stale docs; forwarded verbatim and **live-confirmed (`n:2` →
full 2-image set)**. **`response_format` upstream default is `url`**
(gateway always sends explicit; `url` mode live-confirmed with a
**publicly-fetchable OSS URL** — plain curl 200, documented 24h expiry);
enum is MiniMax's own (`base64`/`url`), gateway `b64_json`→`base64`
translated provider-side. Aspect set confirmed exactly as documented (8
values, fixed pixel sizes — 1920x1080→1280×720, 720x1280→720×1280,
1152x864 exact). **The error channel is in-band**: HTTP 200 +
`base_resp.status_code ≠ 0` carries auth failures (bad key = **1004 on
HTTP 200**, unlike chat's 401), bogus models (2013 "unsupported model"),
and the **live-confirmed 1500-char prompt ceiling** (2013 "prompt length
must be less than 1500"). `output_format` **accepted-and-ignored**
(requested png → JPEG). Moderation lenient on the probe classes tried
(mild-nude, celebrity-likeness — both generated; 1026 unobserved live).
Pricing: **$0.0035/image list** — attribution console-only
(`GET /v1/account/balance` exists but rejects ordinary keys with an
admin-key `permission_error`); latency ~19–23s. Bonus probes: **`image-01-live`
works** on our key (stays un-curated) and **`subject_reference` i2i
works** with a public URL reference (edit follow-up evidence). Triage
findings: the **Token Plan Subscription Key is ACCEPTED** on
`/v1/image_generation` (expected-no flipped — matrix row now wireable),
and agent.minimax.io's UI **exposes an "Image Generation" mode**
(minimax-web row now a discovery-round candidate). Full write-up:
MINIMAX-GUIDE.md "Image generation".

**Upstream contract** (official platform.minimax.io guide, corrected by
the live round):

- `POST https://api.minimax.io/v1/image_generation`, Bearer
  `MINIMAX_API_KEY` — same base/key family as chat (chat lives at
  `/v1/chat/completions` on the same host).
- Model: `image-01` (enum also carries `image-01-live`, live-confirmed
  working, un-curated). Body: `model`, `prompt` (**1500-char ceiling,
  live-confirmed**), `aspect_ratio` (8-value set, default 1:1), `response_format`
  (`url` default / `base64`; url expiry 24h, URLs publicly fetchable),
  `n` (1–9, **documented + live-confirmed**), `subject_reference`
  [{type:'character', image_file: url}] for i2i (single reference,
  live-probed working) — plus undocumented-in-guide knobs `width`/
  `height`/`seed`/`prompt_optimizer` (never gateway params).
- Response: own envelope — `data.image_base64` / `data.image_urls`
  (lists), `metadata.success_count`/`failed_count` (may be strings),
  `id` trace, `base_resp {status_code, status_msg}`; errors arrive
  **in-band (HTTP 200 + status_code ≠ 0)** as often as on HTTP statuses
  (live: bad key 1004-on-200; 2013 for bogus model + prompt length).

**Gateway mapping:**

- Statics: `minimax/image-01` (+ alias `image-fast-mm`).
- Param translation: `size` WxH → `aspect_ratio` (log-space snap over
  the 8-value set); `quality` → honest 400; `n` forwarded verbatim
  (docs 1–9, live-confirmed); `output_format` forwarded verbatim
  (live-confirmed accepted-and-ignored).
- b64 normalization from `data.image_base64` into `data[].b64_json`
  (`data.image_urls` → `data[].url` in url mode); `created` synthesized.

**Risks / verify live:** all resolved 2026-10-10 (see the shipped summary
above — per-image billing rides the PAYG balance at $0.0035 list,
attribution console-only; moderation envelope 1026 documented but
unobserved on lenient probes; in-band error channel live-proven).

**Tests:** hermetic — envelope mapping incl. `base_resp` error paths,
aspect snap; live — happy path decode, aspect probe, i2i probe, error
envelopes.

**Sources:** platform.minimax.io "Image Generation" guide + image API
references (i2i); minimax.io/news/image-01.

### 3. Z.AI Web (`zai-web`) — image.z.ai bridge — ✅ SHIPPED + LIVE-VERIFIED 2026-10-10 (generation) — PHASE 1 COMPLETE

Shipped as image-campaign Phase 1 round 3 (the closer): `imageGeneration`
as a dedicated TS bridge (`packages/core/src/zai-web-image.ts`) attached
onto the zai-web `OpenAIProvider` instance (overriding the inherited
sidecar-path method; `imageEdit` nulled → honest 400), + curated static
`zai-web/z-image` + `image-fast-free` alias + `image-generation` catalog
capability. The architect's live round found **two drifts vs the vendored
reference and the research** — both resolved: the token exchange now
requires its **trailing slash** (`POST /api/v1/z-image/auth/` — the
slashless path 307-redirects and the reference's raw HTTP client dies
there), and the upstream `image_url` is **NOT publicly fetchable** (OSS
V4-signed URLs return 403 `InvalidAccessKeyId` on every direct fetch —
generate-time AND gallery-list, with/without browser headers; upstream
signing key dead for external callers). The working download — found and
verified live — is image.z.ai's own optimizer as a pure passthrough proxy:
`https://image.z.ai/_next/image?url=<enc>&w=2048&q=75` (identical bytes at
every w/q, no session) — it serves BOTH the b64 server-side download and
the `response_format:'url'` payload (proxy URL, never the raw OSS URL;
effective TTL ≤ 7 days = the embedded signature's `x-oss-expires=604800`).
Credential decision: **reuse `ZAI_TOKEN`** (env > `.zai-web-token.env` at
repo root — the sidecar manager's own resolution; the sidecar's
`tokens.sqlite` pool is Aliyun captcha **device tokens**, wrong kind),
plumbed as a lazy `zaiWebChatTokenSource` option (server env wiring →
`AggregatorOptions` → provider factory); mint cached in-memory only, 401
(HTTP or in-band `code:401`) → re-mint once → retry, still 401 → honest
"re-extract ZAI_TOKEN" error. Live round through the gateway: statics in
`/v1/models`; happy path b64 = real 1280×1280 JPEG (size-omitted →
upstream default 1:1@1K); `1920x1080` → 1728×960 exact (16:9 snap); url
mode via the alias → proxy URL publicly fetchable (200, 229KB JPEG); `n:2`
→ 2 sequential items; quality / malformed size / `n:5` → instant honest
400s; zai-web chat regression pong; cold-process mint ✓. Latency pinned:
**1K ≈ 50–58s, 2K ≈ 168s per image, n=2 ≈ 115s**; no 429 across ~12
sequential generates; mint TTL unmeasured (≥ minutes of active use,
re-mint covers); bogus ratio → HTTP 500 in-band `{"code":500}`; no model
field upstream (`providerModel:'z-image'` decorative), no `created`, no
`revised_prompt`. Suite 1426/106 on the round's tree (baseline 1389/106,
+37 image cases). Full write-up: ZAI-WEB-GUIDE.md "Image generation".

**Upstream contract** — from the vendored reference
`sidecar/glm-free-api/image-gen/image-gen.js`, corrected by the live round:

- Auth bootstrap (headless, no browser): `GET
  https://image.z.ai/api/v1/z-image/auth/` → authorization URL (at
  `data.url`; top-level `url` tolerated) → extract
  `client_id`/`redirect_uri`/`state` → `POST
  https://chat.z.ai/api/oauth/authorize` (form, `Authorization: Bearer
  <ZAI_TOKEN>`, `action:'approve'`) → `redirect_url` → `code` → `POST
  https://image.z.ai/api/v1/z-image/auth/` **(trailing slash — the
  slashless path 307-redirects to it, live 2026-10-10)** `{code}` →
  `data.auth_token` (the image.z.ai session cookie). 401 later (HTTP 401
  or in-band `code:401` on HTTP 200) → re-mint once and retry, then fail
  honestly.
- Generation: `POST https://image.z.ai/api/proxy/images/generate`,
  `Cookie: session=<auth_token>`, body `{prompt, ratio, resolution,
  rm_label_watermark}` — **no model field**; ratio ∈ {9:16, 9:21, 21:9,
  16:9, 3:4, 1:1, 4:3}, resolution ∈ {1K, 2K}, `rm_label_watermark` (true
  = keep watermark, constant). Omitting ratio+resolution is valid →
  upstream default 1:1 @ 1K. Response `{code:200, data:{image:{image_url,
  size, ratio, resolution, width, height, …}}}` — `image_url` is an OSS
  V4-signed URL that 403s for external callers; downloads route through
  the `_next/image` passthrough proxy (above). Errors ride both HTTP
  status and in-band `code ≠ 200` on HTTP 200 (bogus ratio → 500).

**Gateway mapping (shipped as described):**

- Statics: `zai-web/z-image` + `image-fast-free` alias (verified
  collision-free).
- Param translation: `size` WxH → `ratio` log-space snap over the 7-value
  set; resolution 2K only when the long edge ≥ 2048, else 1K; `quality` →
  honest 400; `n` → sequential calls capped at 4, partial results returned
  as-is.
- Response: `image_url` → gateway default b64 via server-side download
  through the `_next/image` proxy; `response_format:'url'` returns the
  proxy URL (publicly fetchable; ≤7-day effective TTL).
- Credential plumbing (shipped): TS-side in the provider, plain HTTPS, no
  sidecar change; `ZAI_TOKEN` resolved env-first with the
  `.zai-web-token.env` fallback via the lazy `zaiWebChatTokenSource`
  option; minted session cached in-memory with 401-re-mint-retry; no disk
  state.

**Risks / verify live:** all resolved 2026-10-10 (see the shipped summary
above — OAuth flow re-verified with the trailing-slash correction; mint
TTL unmeasured but re-mint covers; no rate limits observed on sequential
use; OSS URLs dead → proxy download).

**Tests:** hermetic — 20-case suite (mint chain + caching, both 401
channels + still-401, snap table, partials, honest 400s, no-token) +
registry/routing trio + wiring tests; live — the gateway round above
(refresh-retry and bearer-rejection paths are hermetic-verified only —
they need a dead credential to exercise live).

**Sources:** `sidecar/glm-free-api/image-gen/image-gen.js` (the spec);
image.z.ai (product page).

## Phase 2 — medium API

### 4. Tencent Hunyuan (`hunyuan`) — hy-image via TokenHub — ✅ SHIPPED + LIVE-VERIFIED 2026-10-10 (generation)

Shipped as specced with these live corrections (all live-verified on our
key 2026-10-10, direct + through the gateway — full write-up in
HUNYUAN-GUIDE.md "Image generation"): the **service gate was OPEN** (open
question #2 resolved — no 402 401006; a bare probe answered 200 in ~10s);
`size` is **true passthrough** (off-preset 1448×724 → exactly 1448×724 px;
2048×512 → exactly 2048×512; upstream takes any legal pixel pair — the 37
presets are only the model's menu when size is omitted); the area cap is
**self-enforced upstream** (2048x1024 → 400 `图片面积不能超过1024x1024`,
~3s); `output_format` **accepted-and-ignored** (jpeg requested → PNG);
**moderation rides an in-band HTTP-200 `error` envelope** (code 1002
"Input Prompt violates policy", ~1s, unbilled — the documented 422 never
appeared; surfaced verbatim with the `RequestId` trace, which is
capitalized there vs `request_id` on real HTTP errors); the signed COS
URL downloads fine via bare node fetch (no auth) but carries **no ACAO**
→ `response_format:'url'` is an honest 400, b64-only; pricing **flat
20,000 tokens = $0.032/image at every size**; latency ~8–11s/image;
`n`/`quality` honest 400s. Statics `hunyuan/hy-image-v3` +
`image-fast-hy` alias; decision #7's model-kind folded into the same
round.

**Upstream contract** (official Tencent intl docs, product 1300):

- `POST
  https://tokenhub-intl.tencentcloudmaas.com/v1/wand/hunyuan-image/v3-generation`,
  Bearer `HUNYUAN_API_KEY` (same key as chat — TokenHub is one gateway).
- Models: `hy-image-v3` (this endpoint) and `hy-image-v3.5-preview`
  (separate `/v1/wand/hunyuan-image/v35-generation`, chat/messages
  protocol, up to 20 refs ≤20MB, 4K sizes — edit follow-up round). Image
  families (hy-image, seedream, kling, wand…) confirmed live in the intl
  /models listing (2026-10-07 sweep §4a).
- Body: `model`, `prompt` (≤8192), `images` (0–3 reference URLs/base64),
  `size` `WxH` (512–2048/side, area ≤ 1024×1024 … 37 presets when
  omitted), `seed`, `footnote` (≤16-char watermark), `revise` (prompt
  auto-rewrite, +11s).
- Response: synchronous `{id, created, data:[{url, revised_prompt?}],
  request_id, tokenhub_usage:{total_tokens}}` — signed URL valid 12
  hours, browser fetch rejected / curl OK. Errors: 400 format, 401, 422
  moderation, 429 concurrency, 500 (keep `request_id`).

**Gateway mapping:**

- Statics: `hunyuan/hy-image-v3` (v3.5 rides the edit round).
- Param translation: `size` passthrough with preset validation;
  `quality` → honest 400; `n` — undocumented → single call; `seed`/
  `footnote`/`revise` are provider constants, not gateway params (v1).
- Response: URL → b64 server-side download (curl semantics = node fetch
  with explicit headers; ⚠ verify); `revised_prompt` mapped when
  `revise` on; `tokenhub_usage` logged only.

**Risks / verify live:** ~~TokenHub per-service gate~~ — **resolved
2026-10-10: the image service was already callable on our account** (chat
history's 402 401006 gate did not extend to `/wand/hunyuan-image/`).
Postpaid billing active (hourly settlement observed). Latency with
`revise` on (+11s) documented but `revise` is never sent in v1.

**Tests:** hermetic — payload/preset validation, envelope + error-code
mapping (incl. 422 moderation), url→b64; live — gate check first, happy
path decode, size preset probe, moderation envelope.

**Sources:** intl.cloud.tencent.com/document/product/1300/83708 (v3
guide) + 83707 (image overview) + 83716 (video — non-goal reference).

### 5. NVIDIA NIM (`nim`) — hosted FLUX — ✅ SHIPPED + LIVE-VERIFIED 2026-10-10 (generation)

`NimProvider.imageGeneration` (+ curated statics `nim/flux.1-schnell` +
`nim/flux.1-dev`, both `kind: image`; catalog capability
`image-generation`) shipped via specs 149–152, delegate-tasks Flash
builders. Full write-up: **NIM-GUIDE.md "Image generation"**.

**Round-eve capture (2026-10-10, our key) pinned the undocumented
envelope and corrected the model-page contract:**

- Response: `{"artifacts":[{"base64":"<raw b64 JPEG, no data-uri
  prefix>","finishReason":"SUCCESS","seed":<uint32>}]}` — `artifacts`
  the only top-level key, one artifact per call, always JPEG, **no
  created/usage/billing fields** (credits console-only).
- The documented 7 fixed resolution combos are a SUBSET: the 422
  validator accepts any cross-product of the per-side ladder **768, 832,
  896, 960, 1024, 1088, 1152, 1216, 1280, 1344** (960×960 and 1344×1344
  both live-200). The gateway snaps per-side, ties round up. The forum's
  "dev 422" = this validator (FastAPI `detail[]`, ~0.5s), nothing about
  the response body.
- Determinism live-proven (identical seed-42 bodies → byte-identical
  images); `seed: 0` = server-random (provider always sends 0, so n-loop
  items differ). Steps constants: schnell 4, dev 20.
- **Size-less upstream lane is a trap**: same 1024×1024 output but 26s
  clean / 310s under concurrency vs ~4s with dimensions — the provider
  sends the pinned 1024×1024 default explicitly when `size` is omitted
  (live fix, verified 4.6s after).
- **`flux.1-schnell` hard-down that day**: 504 gateway timeout, empty
  body, ~302s, 4/4 probes incl. prompt-only — body-independent while dev
  answered green on the same key/host (NOT a key/trial-credit problem).
  Wiring ships; node's 300s undici headers timeout beats the ~302s 504,
  so clients see the provider's named `request failed` error after
  ~300s. Re-check when NVIDIA reprovisions.
- Honest 400s (live-verified through the gateway): `quality`,
  `response_format:'url'` (upstream never produces URLs), `n>4`, malformed
  size. `n` 1–4 sequential, partials never padded. `output_format`
  accepted-and-ignored (always JPEG).

**Original spec (requirement record):** POST per-model genai endpoints
(`…/black-forest-labs/flux.1-schnell` and `flux.1-dev`), Bearer
`NVIDIA_API_KEY`, `Accept: application/json`, body
`{prompt, width, height, seed, steps}`; statics `nim/flux.1-schnell`
(default) + `nim/flux.1-dev`; per-model endpoint map in provider
constants. Tests: hermetic (envelope fixture from the capture, snap
matrix incl. tie-rounds-up, 422/504/fetch-reject mapping, partials) +
live (happy decode, snap, n=2, honest 400s, both models — schnell via
its honest failure).

**Sources:** build.nvidia.com/black-forest-labs/flux_1-schnell (+ dev);
live captures 2026-10-10 (dev 9/9 green, schnell 0/4).

### 6. Generic OpenAI-compatible (`openai-compatible`) — images passthrough — ✅ SHIPPED 2026-10-10 (hermetic-verified; live verification pending — preset keyless)

Shipped as image-campaign Phase 2 round 3 via specs 153–156 (`/delegate-tasks`,
4 Flash builders, suite 1546/106 on the round's tree, baseline 1506/106,
+40). **The step-0 key check found no preset key in `.env`** (together/
siliconflow/novita all absent), so the round ran at the hermetic tier — the
roadmap row and the guide carry the honest "live verification pending
(preset key)" marker. The architect's doc sweep (hosts' CURRENT docs,
2026-10-10) caught **three research drifts** before any code: **together**
retired FLUX.1-dev and moved to the FLUX.2 family (free lane now the
explicit `FLUX.1-schnell-Free` id; request enum is their own
`response_format: "base64"|"url"`, not b64_json; returned CDN urls REQUIRE
a non-empty User-Agent to download — the provider's downloader sends one);
**siliconflow**'s param set is `image_size` (required 6-value enum) +
`batch_size` (max 4) with a URL-only `{images:[{url}]}` envelope (~1h
expiry); **novita**'s flux family is GONE — the only documented image lane
is OpenAI-shaped `ming-image-0.1-design` on a **split image base**
(`api.novita.ai/openai/v1`, chat preset stays `/v3/openai`). Live lanes
that WERE proven on 2026-10-10 without preset keys: config-file
`imageModels` statics register `kind:image`, the passthrough dialect
through a real keyless-image host (deepseek key → their verbatim 404
surfaced with the endpoint id), and the keyless preset credential gate
(names `TOGETHER_API_KEY` before any network). Controller-approved
deviation from the spec text: the unknown dialect passes `size` +
`response_format` verbatim alongside model/prompt/n (silently dropping a
requested size would violate the no-silent-default rule; `quality` stays
an honest 400 everywhere). Full write-up: OPENAI-COMPATIBLE-GUIDE.md
"Image generation".

**Upstream contract** (per-host, OpenAI-shaped, as corrected by the
2026-10-10 doc sweep):

- Generic: `POST {baseUrl}/v1/images/generations` with the endpoint's
  bearer key — works wherever the host implements it; hosts without it
  surface their own error verbatim (honest).
- Presets with image models (research 2026-10-09): **together** —
  `black-forest-labs/FLUX.1-schnell` (**free endpoint**) + `-dev`, params
  `width`/`height`/`steps`/`n`, docs.together.ai reference; 
  **siliconflow** — FLUX.1 (+ Kontext edit family) and Kwai-Kolors,
  `size` presets, URL responses expiring in 1 hour;
  **novita** — flux1-schnell/dev/pro family. groq/cerebras/fireworks/
  deepinfra/chutes: no image endpoints known — stay generation-less
  (honest 400), revisit on catalog changes.

**Gateway mapping:**

- `imageGeneration` on the compat provider: passthrough of `model`/
  `prompt`/`n` + host param dialect (together width/height vs
  siliconflow size) via a small per-preset table; URL→b64 download for
  1-hour URLs when b64 requested; `response_format:'url'` honored with
  expiry disclosed.
- Statics: `together` preset gains `black-forest-labs/FLUX.1-schnell`;
  `siliconflow` gains its FLUX id(s); `novita` gains `flux1-schnell`.
  Dynamic sync for compat already strips image families — statics only.
- Per-preset keys: none exist in `.env` today — the routes work the
  moment a user sets the preset's `keyEnv`; hermetic tests carry the
  round, live probes optional (note in guide).

**Risks / verify live:** siliconflow preset chat ids were broken in the
§4b sweep (replaced 2026-10-07) — confirm preset health before curating;
together free-tier limits.

**Sources:** docs.together.ai images overview + API reference;
docs.siliconflow.com images API; novita docs.

### 7. Gemini direct (NEW `gemini` connector) — ✅ SHIPPED + LIVE-VERIFIED 2026-10-11 (generation)

**Shipped** (image-campaign Phase 2 round 4; full write-up:
GEMINI-GUIDE.md "Image generation") with these corrections to the
research constants below: image bytes ride **`steps[].model_output`
content blocks** (`{type:'image', data, mime_type}`) across MULTIPLE
steps — the spec's `interaction.output_image.data` convenience was wrong
for our responses; **4K is available on our key** (live: nb21
5504×3072, pro 5632×3072 — the ⚠ below is resolved); **thinking bills by
default** (`total_thought_tokens`: 284–889 tok/image on nb21, 104–131
pro, 0 lite); **flash-lite 2K/4K upstream answers a misleading 404**
"Requested entity was not found" — the adapter pre-empts it with an
honest 400; pricing per the guide (doc-sourced token-count × rate,
live-matched).

**Decision (user, 2026-10-09): yes.** Build the connector image-first;
`GEMINI_API_KEY` (Google AI Studio) is already in `.env` (2026-10-09).
Chat on the direct API is a separate future scope — this connector ships
with image methods (+ `listModels` over the image families) only, which
the structural-capability design supports cleanly (openai-subscription's
image-alias is the precedent for a surface-scoped connector).

**Upstream contract** (official docs, ai.google.dev — the image stack has
moved to the **Interactions API**; `generateContent` +
`responseModalities` is the legacy path and Imagen is shut down):

- `POST https://generativelanguage.googleapis.com/v1beta/interactions`,
  header `x-goog-api-key: <GEMINI_API_KEY>`.
- Models: `gemini-nano-banana-2.1` (workhorse), `gemini-3-pro-image`
  (premium, interleaved text+image), `gemini-3.1-flash-image`,
  `gemini-3.1-flash-lite-image` (1K only), legacy `gemini-2.5-flash-image`.
- Body: `input` blocks (text + `image` blocks with base64 data — up to 14
  reference images), `response_format: {type:'image', mime_type,
  aspect_ratio, image_size: '1K'|'2K'|'4K'}`, optional `tools`
  (google_search grounding) and `generation_config.thinking_level`
  (billed). Multi-turn editing via `previous_interaction_id`.
- Response: `interaction.output_image.data` (base64) convenience or
  `steps[].model_output` blocks; SynthID watermark on all images.

**Gateway mapping:** statics `gemini/gemini-nano-banana-2.1` +
`gemini/gemini-3-pro-image` (+flash-lite as the cheap tier);
`size`→aspect_ratio+image_size snap; b64 native; `n` → sequential;
edit round = reference-image input blocks (conversational editing rides
`previous_interaction_id` — stateless v1: treat each edit as fresh with
the prior image as reference).

**Risks / verify live:** key creation + billing tier; thinking-level
default cost; 4K availability on our key.

**Sources:** ai.google.dev/gemini-api/docs/image-generation + the
gemini-3-pro-image model page.

### 8. Z.AI PAYG images (`ZAI_API_KEY` path) — ✅ SHIPPED + LIVE-VERIFIED 2026-10-11 (generation)

**Shipped** (image-campaign Phase 2 round 5 — the campaign's final Phase 2
round, via specs 161–164; full write-up: ZAI-API-GUIDE.md "Image
generation") — initially parked at Step-0 on the unfunded-account balance
error (HTTP 429, code 1113 — see the probe history below), un-parked the
same day after the Z.AI console top-up. Corrections to the research
constants below: the response envelope also carries `id`/`request_id`
(identical strings — dropped); no `content_filter` observed on benign
prompts; latency 7.5–90s (the docs' "hd ~20s / standard 5-10s" is stale —
a standard run measured 54s); the upstream size VALIDATOR range is
per-side 512–2880px, multiple of 32, ≤2²² px (the docs' 512–2048 is
stale) and custom validator-legal sizes ARE honored upstream (1472x1472
delivered exactly) — the gateway still snaps to the curated presets
(decision stands); `n` and `response_format` are silently ignored
upstream (`n: 0` still generates one BILLED image — the adapter guards n
itself); quality is silently accepted on cogview-4-250304 (the adapter
honest-400s it there); bytes are ALWAYS JPEG behind the `.png` URLs (the
`image/png` content-type lies too); every output carries Z.AI's
`_watermark`; pricing $0.015 (glm-image) / $0.01 (cogview-4-250304) per
image, flat.

User confirmed 2026-10-09 (key in `.env` since 2026-10-09). Paid Z.AI
images alongside the free bridge:
`POST https://api.z.ai/api/paas/v4/images/generations`, models `glm-image`
(default `quality:'hd'` ~20s; `standard` ~5-10s) + `cogview-4-250304`,
`size` preset tables per model, response `{created, data:[{url}]}`
(30-day URL) + `content_filter` levels. b64 via server-side download.
Spec mirrors #7's mapping pattern; new credential `ZAI_API_KEY` in
`credentials.ts` + configuration.md. Otherwise skip — Phase 1 #3 covers
Z.AI free.

**Step-0 probe history (2026-10-11):** `ZAI_API_KEY` (tail `***kek7`) authenticates cleanly
but the PAYG account has no balance — every generation attempt returns
verbatim `{"error":{"code":"1113","message":"Insufficient balance or no
resource package. Please recharge."}}` on **HTTP 429**, deterministic
across retries (0.3s — rejected before any generation work) and identical
for `glm-image` and `cogview-4-250304`. Auth vs balance distinguished
live: a bogus key gets HTTP 401 `{"error":{"code":"401","message":"token
expired or incorrect"}}`, so the real key passes authentication and the
block is purely balance/activation — Z.AI console top-up is the user's,
then re-run the Step-0 probe before un-parking. Bonus adapter pins from
the same probe session: parameter validation runs BEFORE the balance gate
(bogus `size` → HTTP 400), and the upstream size rule is a validator, not
an enum — verbatim `{"error":{"code":"1214","message":"The width and
height of size must be between 512px and 2880px, be a multiple of 32,
and the maximum number of pixels must not exceed 2^22px"}}`; the error
envelope is `{"error":{code,message}}` with STRING `code` (1113/401/1214),
not the top-level `{code,message}` shape assumed above.

**Sources:** docs.z.ai api-reference/image/generate-image +
guides/image/cogview-4.

## Phase 3 — web protocols

### 9. Gemini Web (`gemini-web`) — nano banana capture — ✅ SHIPPED + LIVE-VERIFIED 2026-10-11

**Shipped as `gemini-web/nano-banana`** (single static, `kind: 'image'`,
catalog capability `image-generation`): `imageGeneration` on the existing
provider, b64-only via the pinned 3-hop manifest walk, `output_format`
jpeg/png/webp mapped to the byte-verified rendition codecs, size/quality/
`response_format:'url'`/un-curated model ids honest-400, `n` sequential
cap 4, partials-never-padded. Offline suite 1701/106 on the round's tree.
Gateway live pass (2026-10-11): happy path 20.6 s → 186,814 B JPEG
1024×572; n=2 31.3 s → two distinct JPEGs; `output_format:'png'` 15.3 s →
626,313 B PNG 1024×572; all six honest-400 envelopes pre-network; chat
regression green (3.3 s); no rate limit hit across 5 generations + 1 edit
probe on the Plus account. **LIVE-FIXED ×2 during the gateway pass**: (1)
the resident-browser transport text-mangled binary bodies (every non-UTF-8
byte → U+FFFD, 360 KB of replacement chars instead of the JPEG) — the
agent's in-page fetch now emits **base64 chunks for non-text content
types** and the chunk handler decodes them byte-exact (`gemini-web-agent.ts`;
text streams unchanged, chat regression green); (2) the aggregator's
prefix fallback resolved un-curated `gemini-web/*` ids onto the image path,
which ignored `providerModel` and would have generated under a bogus id —
`imageGeneration` now rejects any providerModel ≠ `nano-banana` pre-network
(silent-aliasing guard). Session-expired honesty is hermetic-covered (the
image turn rides the same classify/retry paths as chat), not live-proven
(breaking the live session on purpose is not cheap).

The gemini.google.com UI generates images (nano banana models). Our
resident-Chrome provider (browser transport, `GEMINI_WEB_SESSION`)
currently renders text only. Round shape: **protocol capture first** —
drive the UI to generate an image, capture how the image part arrives in
the response stream (inline blob vs URL), how to download it (browser
context fetch), and which model selector maps to which nano-banana tier;
then implement `imageGeneration` on the provider (statics proposal:
`gemini-web/nano-banana`, model-kind flagged). Effort: medium — browser
automation + asset extraction, no new auth.

**PINNED PROTOCOL (captured live 2026-10-11, spec evidence in
`/tmp/miaw-gw-cap/` — screenshots 01–09, wire payloads, lane-proof.json;
the ⚠ research lines above are now superseded):**

- **No image mode / no nano-banana selector.** The composer's model
  dropdown lists only the text tiers (3.5 Flash-Lite / 3.6 Flash /
  3.1 Pro + a Thinking Low/Medium/High section); image generation is
  default-on — a plain "Generate an image of …" prompt on the account
  default produced images every time. Statics: ONE image model
  (`gemini-web/nano-banana`, kind image); no tier split.
- **Image part shape (StreamGenerate response).** Same
  `assistant.lamda.BardFrontendService/StreamGenerate` chunked frames as
  text; per candidate, images live at `candidate[12][7][0]` (list, one
  entry per image — 1 observed per generation): each entry's
  `[n][0][3][3]` = hosted `lh3.googleusercontent.com/gg-dl/<opaque>`
  URL, `[n][0][3][2]` = filename (always
  `watermarked_img_<digits>.jpg` — **JPEG, SynthID/visible watermark,
  mime image/jpeg**), `[n][1][0]` = internal id
  (`googleusercontent.com/image_generation_content/…`), and
  `[n][3][22][7][1]` = a `contribution.usercontent.google.com/download`
  URL that serves a `thought_signature_*.pb` protobuf (edit-round
  material, NOT the image). Entries appear on cumulative intermediate
  frames — parse the LAST frame carrying `[12][7][0]`.
- **Byte path = 3-hop text-manifest walk, in-page fetch (the resident
  browser's own transport — no new transport capability).**
  `fetch(ggUrl + '=s1024-rj?alr=yes')` → 200 `text/plain`, body is the
  next URL on `work.fife.usercontent.google.com/rd-gg-dl/…` → 200
  `text/plain`, body is the final `lh3.googleusercontent.com/rd-gg-dl/…`
  URL → 200 `image/jpeg` bytes (212,413 B / JFIF `ff d8 ff e0` /
  b64 283,220 chars in the proof run). Every hop answers
  `access-control-allow-origin: https://gemini.google.com`.
  **The bare `gg-dl` URL (no rendition suffix) 302s and the fetch dies
  ("Failed to fetch") — the `=s…-rj?alr=yes` suffix is mandatory.**
- **Bytes are browser-only.** Node fetch of the `gg-dl` URL 403s
  (Google edge fingerprints non-Chrome TLS) and the final URLs carry no
  public CORS for other origins → `response_format: url` would be
  useless to API clients → **b64_json only; honest 400 on
  `response_format: url`** (hunyuan precedent). The `contribution`
  download URL 302s to ServiceLogin without the session.
- **Rendition params = real format + rescale control at download time**
  (server-side re-encode/rescale of the stored rendition, NOT
  generation-side aspect): `=s1024-rj` → `image/jpeg` (212,413 B, JFIF
  magic — byte-verified), `=s1024-rp` → `image/png` (1,207,546 B, PNG
  magic — byte-verified), `=s1024-rw` → `image/webp` (146,164 B,
  RIFF/WEBP magic — byte-verified), `=w512-h512-rp` → 512×512 PNG
  (byte-verified). Native generation was 1024×572 (~16:9) for a
  landscape-ish prompt; the bare URL's default rendition is 512-wide.
  Aspect at generation time is prompt-driven (no composer control
  observed; the response toolbar has like/regenerate/share/edit — no
  aspect chips in v1 capture).
- **Param mapping decision.** `output_format` → `-rj`/`-rp`/`-rw`
  (clean semantics — same pixels re-encoded, byte-verified for all
  three); `size` → honest 400 (the rendition suffix rescales/crops but
  cannot change the generation canvas — aspect/dimensions belong in the
  prompt, live-pinned); `quality` → honest 400 (no quality control
  upstream); `n` → sequential generations, cap 4, partials-never-padded
  (each turn returns its own 1 image); `response_format: url` → honest
  400 (bytes are browser-only, see above).
- **Edit-adjacent (recorded for the future edit round, NOT wired):** a
  follow-up "modify this image" turn in the SAME UI conversation
  produced the edited image in 13.5 s; the request carried
  `inner[71] = ["c_<conv-id>", …, "<candidate-ref>"]` — pure
  server-side conversation state, no image re-upload. Our stateless
  bridge flattens conversations, so edits need a conversation-
  continuation design (separate round).
- **Latency / limits.** Submit→image: 12.5–17.9 s (+ ~1–3 s for the
  3-hop byte walk). 4 generations + 1 edit inside ~15 min hit no limit
  on the Plus account; quota failures already classify via the
  provider's `GeminiWebRateLimitError`/`SessionExpired`/`Blocked`
  errors (image path rides the same transport).
- **Session check.** Resident-browser session healthy at round start
  (`gemini-web/flash-lite` text round-trip 4.9 s through the gateway);
  account is Google AI **Plus** tier (badge in the avatar menu).

### 10. Grok Web (`grok-web`) — Imagine extraction — ✅ shipped + live-verified 2026-10-11 (image campaign Phase 3 round 2)

**Tier gate RESOLVED (open question #4): the free session generates
images.** Live captures on both lanes (evidence
`/tmp/grok-web-img-cap/`): grok2api's "Basic tier minimum" is the tier
ladder's *lowest* rung — exactly our free account. The imagine-2.0 /
`enable_pro` product is NOT reachable on our tier (the free model picker
shows only a SuperGrok upsell), so the curated static is
`grok-web/grok-imagine-image` (upstream `model_name: imagine-x-1`), kind
image; no `-2.0` (tier-gated), no `-lite` (grok2api's REST media lane,
out of scope).

**Two lanes captured; the build rides the dedicated imagine listener**:

- *mgw chat lane* (what the provider already flags,
  `grok-web-provider.ts:299-300`): images stream as
  `chunk.render_generated_image.image_chunk` — `seq 0 / progress 50`
  carries an in-band `data:image/jpeg;base64,…` preview (~52 KB,
  784×1168) and `seq 1 / progress 100` a relative path
  `users/<uid>/generated/<uuid>/image.jpg` on `assets.grok.com` that
  403s for node fetch, in-page fetch, AND the page's own `<img>` (the
  web UI renders from the in-band preview). One image per turn, no
  aspect/count controls — the real UI's mgw frames carry none (wire
  sniff pinned). Orientation is prompt-inferred (`render_start.
  generated_image.orientation`). Dead end for final bytes.
- *imagine listener* (chosen): `wss://grok.com/ws/imagine/listen` from
  the resident page — no `uid` query, no castle token. Dance: send
  `{type:"conversation.item.create", item:{type:"message", content:[{type:"reset"}]}}`,
  then a `conversation.item.create` whose `content[0]` is
  `{requestId, text: prompt, type: "input_text", properties:
  {section_count:0, is_kids_mode:false, enable_nsfw:false,
  skip_upsampler:false, enable_side_by_side:true, is_initial:false,
  aspect_ratio, enable_pro, num_generations}}`. Received frames (flat,
  `type`-tagged): `session` (`conversation_id`), `json`
  (`current_status: start_stage|completed`, `percentage_complete`),
  `image` — the payload frame: `blob` = **raw base64, no data: prefix**
  (pct-50 JFIF preview ~27 KB; pct-100 EXIF JPEG ~260-340 KB),
  `url = https://imagine-public.x.ai/imagine-public/images/<uuid>.jpg`
  (+ `.png` for previews), `order` (image slot), `model_name:
  imagine-x-1`, `moderated`, `r_rated`. Completion = one
  `current_status: completed` `json` frame per image.

**Param mapping (capture-pinned):** `n` → `num_generations` NATIVE
(2 verified → 2 distinct `order` slots; cap 4, grok2api caps 10);
`size` → `aspect_ratio` snap (`1024x1024`→`1:1`, `1536x1024`/`1792x1024`→`3:2`,
`1024x1536`/`1024x1792`→`2:3`, `1280x720`→`16:9`, `720x1280`→`9:16`;
default `auto`; unmappable size → honest 400). `1:1` verified → 960×960
finals (resolution is upstream-fixed, not requestable). `quality` →
honest 400 (no control). `response_format`: BOTH real — `b64_json` from
the in-band pct-100 blob; `url` from the frame URL (imagine-public.x.ai
is PUBLICLY fetchable: node fetch 200, byte-identical to the blob —
unlike gemini-web, no resident-browser byte walk needed; bytes ride as
base64 inside JSON text frames through the existing NDJSON relay).

**Errors/moderation:** skip `moderated:true` finals; all-moderated →
honest 400. Session-expired/blocked/rate-limit reuse the provider's
existing `GrokWeb*` error classes (handshake failures classify through
the same transport classifier). Latency ≈ 25 s/image (2 images < 60 s);
5 generations inside ~40 min hit no free-tier throttle.

**Sources:** chenyme/grok2api (model mapping + listener frame fields —
`/tmp/grok2api-ref`); our own live captures (wire dumps, decoded JPEGs,
UI screenshots in `/tmp/grok-web-img-cap/`).

**Live-verified 2026-10-11 through the gateway** (built via specs 169-172,
4 Flash builders; suite 1730/106 on the round's HEAD):

- `grok-web/grok-imagine-image` b64 happy path: 200 in 10.3 s, valid EXIF
  JPEG 189 KB; `size` omitted → `auto` aspect → 768×1152 portrait
  (upstream infers orientation from the prompt).
- **n=2 + `1024x1024` both honored end-to-end**: 200 in 6.1 s, TWO finals,
  both exactly 960×960 — native `num_generations` and the aspect snap
  work through the whole stack.
- Honest-400s: `quality`, unmappable size, `n:5` → 400; bogus
  `grok-web/grok-imagine-image-2.0` → 404 model_not_found. Chat
  regression clean (`grok-chat-fast` 200 with the imagine branch present).
- Latency is BETTER than the capture estimate: 6–10 s/image once the
  resident page is warm (the ~25 s figure included cold-path captures).
- **LIVE-FOUND + FIXED — flat rate-limit refusal frames**: after ~3 images
  in ~30 s the listener stops starting jobs and answers flat
  `{"type":"error","err_code":"rate_limit_exceeded","err_msg":"Image rate
  limit exceeded"}` frames instead. Neither the agent script nor the
  parser handled that shape, so the refusal streamed past silently and
  the turn hung on the socket's 60 s close before a generic 500. The
  parser now classifies flat `type:"error"` frames through the shared
  gateway classifier — the same turn fails in 3.0 s with the named
  `GrokWebRateLimitError` ("grok.com web query limit reached: Image rate
  limit exceeded"). Two hermetic regression cases pin it (verbatim
  captured frames). The image window is SEPARATE from and TIGHTER than
  the chat query window: it tripped after ~3 images in half a minute and
  outlasted a 25+ minute pause (exact cadence unmeasured — re-check on
  the next round); 429-shaped HTTP mapping for `GrokWebRateLimitError`
  is a pre-existing aggregator-wide choice shared with chat (currently
  500 internal_error) — noted for a future decision, unchanged here.
- url mode: the imagine-public.x.ai URL was byte-verified publicly
  fetchable at capture time (node fetch 200, identical bytes) and the
  mapping is hermetic-tested; **the end-to-end 200-with-url re-check
  CLOSED 2026-10-12** (the minimax-web R13 rider landed inside the reset
  window: `response_format:url` 200 in 12.0 s → public URL, plain fetch
  200 / 360 KB JPEG 960×960).

### 11. Qwen Web (`qwen-web` + `qwencloud-web`) — ✅ shipped + live-verified 2026-10-11 (image campaign Phase 3 round 3, final mandatory web round)

Both web tiers expose image generation and both protocols are captured
live (evidence `.capture-qwen-img/` — wire dumps, screenshots, byte-lane
probes; provider-lane replication with our own token + harvested Baxia
ran end-to-end before build). The two tiers use **different protocols**.

**qwen-web — t2i rides the existing `/api/v2` chat bridge (SSE):**

- Mode entry: mode picker "Create Image" → badge "Qwen-Image 2.0";
  the *model* stays a chat model (`qwen3.7-plus`); the image model rides
  `messages[0].extra.meta.model = "qwen-image-2.0-pro"` (NO 3.0 id on
  chat.qwen.ai — the picker proves none).
- `chats/new` diff: `chat_type:"t2i"` (t2t otherwise), `chat_mode`
  "guest"/"normal". Completions body adds `messages[0].chat_type:"t2i"`,
  `sub_chat_type:"t2i"`, `extra.meta:{subChatType:"t2i", size:"<ratio>",
  model:"qwen-image-2.0-pro"}`, top-level `size:"<ratio>"`, and a
  t2i-shaped `feature_config` (`thinking_enabled:false`,
  `thinking_mode:"Fast"`, `auto_search:true`).
- Response SSE frames: `response.created` → `response.info`
  keep-alives (~10 s apart) → **the image frame**: `choices[0].delta`
  with `content` = the image URL **directly**, `phase:"image_gen"`,
  `extra.output_image_hw:[[h,w]]`, and `usage.{width,height,image_count}`
  → `status:"finished"` frame. One URL per turn (`image_count:1`).
- URL host `https://cdn.qwenlm.ai/output/<uid>/t2i/<response_id>/<ts>.png?key=<JWT>`
  — **PUBLIC byte lane** (node fetch 200, valid PNG ~4-5 MB, ~1.5 s; no
  cookies). `response_format` BOTH real (b64 from download, url = CDN URL).
- Controls: aspect dropdown `1:1, 2:3, 3:2, 3:4, 4:3, 16:9, 9:16`
  (seven — a11y tree). Captured grids: 16:9 → 2688×1536, 1:1 → 2048×2048.
  No count/quality controls → `n` sequential (cap 4), `quality` honest 400,
  `size` snaps W×H → nearest ratio (grok-web precedent; PNG-only so
  `output_format` non-png → 400).
- **Free tier: guests generate** (no account gate; post-gen dialog nudges
  login for "more generation credits"). Logged-in lane
  (`chat_mode:"normal"` + Bearer + Baxia + acw_tc) verified end-to-end:
  200 SSE, 29.5 s, 2048×2048, 4.2 MB PNG downloaded, chat deleted clean.
  Latency ≈ 25-30 s/image. Statics: `qwen-web/qwen-image` (kind image).

**qwencloud-web — /try-ai "Image Generation" scene = zelda async task +
poll (login required; guests get text-only + "trials used up"):**

- All calls are form-encoded `POST
  cs-data.qwencloud.com/data/api.json?…action=IntlBroadScopeAspnGateway&api=<Api>`
  with `sec_token` — the SAME transport as the chat provider's
  `generateAccessToken` handshake (no cs-stream SSE token needed).
  Flow: `agentSessionRpcService.createApi` → `agentSessionTabRpcService.create`
  → `modelPredictRpcService.createAsyncPredictTask` →
  `modelPredictRpcService.getAsyncPredictTask` polled ~5 s until
  `status:"SUCCEEDED"` (~40 s; `textToImageMaxWaitTime` 120).
- `predictRequest`: `{modelId, sessionId, tabCode, contentList:[{type:
  "text", content}], predictConfig:{modelParam:{size, n, prompt_extend},
  chatType:"t2t"} (!), modelTypeIds:["IG"], source:"CHAT"}`.
- Default model **`qwen-image-3.0-pro`** (fleet: + `qwen-image-2.0`,
  `wan2.6-t2i`, `qwen-image-edit`). Size values are `W*H` STRINGS with
  asterisks: `2688*1536 / 2368*1728 / 2048*2048 / 1728*2368 / 1536*2688 /
  auto` (default). **`n` native 1-6.** Also exposed: `prompt_extend`
  (default true) and `negative_prompt` (not in our images contract —
  documented, not mapped v1).
- Result: the final poll embeds the upstream DashScope envelope in
  `debugInfo.response` — `output.choices[0].message.content[]` entries
  `{type:"image", image:<url>}` (one per n) + `usage.{output_image_count,
  output_width, output_height}`. Two hosts: the dashscope
  `oss-accelerate.aliyuncs.com` original is **PUBLIC** (200, 5.25 MB
  PNG, 24 h signed) — the console's `bailian-bmp-intl-prod` STS mirror
  403s (dead-signed). b64 + url both ride the dashscope original.
- Statics: `qwencloud-web/qwen-image-3.0-pro` (kind image). `quality`
  honest 400; `size` maps W×H → the exact grids / ratio equivalents /
  `auto`, unmappable → honest 400; `output_format` non-png → 400.

**Sources:** our own live captures (chat.qwen.ai guest UI + our-token
provider-lane replication; qwencloud.com logged-in Playwright XHR hook —
wire dumps + screenshots in `.capture-qwen-img/`); no external doc is
authoritative for either surface.

**Live-verified 2026-10-11 through the gateway** (built via specs 173-176,
4 Flash builders on the start plan; suite 1769/106 on the round's HEAD —
+39 image cases):

- `qwen-web/qwen-image` b64 happy path: 200 in 51 s, valid PNG 5.26 MB
  (default size → `1:1`); prompt-faithful output visually verified.
- `qwen-web` **n=2 + `1280x720`→16:9 snap honored end-to-end**: 200 in
  64 s, TWO distinct valid PNGs (~5.5 MB each) — sequential turns work
  through the whole stack.
- `qwencloud-web/qwen-image-3.0-pro` b64 happy path: 200 in 69 s, valid
  PNG 2.11 MB (size omitted → `auto`).
- `qwencloud-web` **native n=2 + `2048x2048` grid**: 200 in 43 s, TWO
  images from ONE async task (native n is faster than two sequential
  turns), both valid PNGs.
- `response_format:"url"` REAL on both: qwen-web returns the
  `cdn.qwenlm.ai` URL (32 s); qwencloud-web returns the **dashscope
  oss-accelerate original** (63 s) — the dead-signed bailian mirror is
  never surfaced.
- Honest-400 matrix 7/7: `quality` (both), unmappable size (both),
  `n` over cap (both), bogus image id → 400 on qwen-web
  (`qwen-web/qwen-image-3.0`) and 404 model_not_found on the unregistered
  `qwencloud-web/qwen-image-2.0` (registry rejection, correct layer).
- Chat regression clean on BOTH connectors (`qwen-web/qwen3.7-plus` 4.0 s,
  `qwencloud-web/qwen3.8-flash` 2.0 s, exact-text round-trips) — image
  mode does not disturb chat turns.
- Latency: qwen-web 32-64 s per request (1-2 images); qwencloud-web
  43-69 s. 8 generations across ~6 min on the two sessions hit NO
  throttle and NO Baxia punish (the post-gen "more credits" login nudge
  exists upstream for guests, but the logged-in lanes never refused).

### 12. ChatGPT Web (`chatgpt-web`) — optional last

chatgpt.com generates images via its image tool; our resident-Chrome
provider could extract the tool's asset output. Deliberately last:
ChatGPT image generation is already served by `openai-subscription`
(shipped), so this only adds the free-tier path. Same capture-then-wire
shape as #9. Session currently needs re-login (`npm run auth:chatgpt-web`)
— M1 prerequisite.

## Phase 4 — conditional / stretch

### 13. QwenCloud (`qwencloud`) — DashScope-native image API — ✅ shipped + live-verified 2026-10-24 (PAYG premise; generation + reference editing)

Qwen-Image is **not** served on the OpenAI-compatible endpoint — it is
DashScope-native only (official API reference): sync `POST
…/api/v1/services/aigc/multimodal-generation/generation` (models
`qwen-image-2.0-pro`, `qwen-image-2.0`, `qwen-image-max`, plus 3.0 family
via a separate API), async task flow (`text2image/image-synthesis` +
task poll) for `qwen-image-plus`/`qwen-image` (non-goal v1). URL-only
responses (24h), `parameters` carry `size` (preset tables per family),
`n` 1–6 (2.0 series), `negative_prompt`, `seed`, `prompt_extend`,
`watermark`. **Probe results 2026-10-12 (parked — the designed red-path
outcome, findings verbatim):**

- **Host form RESOLVED**: the native path rides the SAME host the
  connector already routes to per key type — for our `sk-sp-` Token Plan
  key that is `https://token-plan.maas.qwencloudapi.com/api/v1/services/
  aigc/multimodal-generation/generation`. No workspace-host discovery is
  needed (the `{WorkspaceId}.maas.aliyuncs.com` shape from the docs never
  came into play); the PAYG host `maas.qwencloudapi.com` rejects the
  `sk-sp-` key with 401 `InvalidApiKey` (key/host pairing confirmed).
- **`qwen-image-2.0-pro`: 403 entitlement, not key-type** —
  `{"code":"AccessDenied.Unpurchased","message":"Access to model denied.
  Please make sure you are eligible for using the model.","request_id":
  "2f7355b5-…"}` in 0.26 s. The model needs a separate purchase/enable
  for this workspace.
- **`wan2.7-image` (listed live on the token-plan /models): passes
  entitlement, blocked only by the exhausted token-plan quota** — 429
  `{"code":"Throttling.AllocationQuota","message":"Your token-plan
  1-month quota has been exhausted. The quota will reset at 10-22
  16:00:00 UTC.","request_id":"c0afe90f-…"}` in 0.13 s. Auth →
  entitlement → quota ordering observed cleanly (the 403 fired BEFORE
  any quota check for the unpurchased model).
- **Implication**: the endpoint + key-type + body format are all GREEN —
  a follow-up implementation round is gated only on the quota reset
  (**2026-10-22 16:00 UTC**), curating `wan2.7-image` (+ `wan2.7-image-pro`,
  also on /models) rather than the unpurchased qwen-image family. One
  green-path generation probe (envelope `output.choices[0].message.
  content[0].image` URL → b64 download) rides the post-reset health
  check; full implementation is a controller-scheduled round.

**Round 2026-10-24 (REOPENED on a changed premise — shipped + live-verified):**
the Token Plan lapsed at the 10-22 reset and was never renewed (the `sk-sp-`
key is dead, left as a comment in `.env`); the user provisioned a PAYG
`sk-ws-…` key as `QWENCLOUD_API_KEY`, which the connector's prefix routing
aims at `maas.qwencloudapi.com` — and the PAYG host serves the FULL image
family (11 ids on /models), invalidating the old wan-only + sk-sp-
streaming premises. Probe ladder (all live on the PAYG host):

- **Family triage green ×5** — envelope `output.choices[].message.content[]
  [{image: url}]` (3.0-pro also tags `{type:"image"}`, z-turbo mingles a
  `{text}` prompt echo, 2.0-pro sends neither — parser keys on `.image`
  only); latency z-turbo ~4 s · 2.0-pro 7–15 s · wan ~13 s · wan-pro ~30 s
  · 3.0-pro 39–54 s; usage shapes differ (wan: input 24–32 + 2 output
  tokens/image; 2.0-pro: image_count+HxW; z: 0 tokens; 3.0-pro: qima
  input/output_1k counts). **n>1 = one choice per image** (wan n=2
  live-capture: 2 choices, 48+4 tokens).
- **Sizes are NOT preset tables** — arbitrary W*H honored EXACTLY
  (1023×1025 verbatim on 2.0-pro, wan, 3.0-pro) within per-family area
  bounds enforced upstream with precise 400s (2.0-pro & z: 512²–2048² ·
  3.0-pro: 512²–2560² · wan: 589 824–16 777 216 total px); **z-turbo
  silently SNAPS to 1024×1024** (usage reports the snapped dims). n caps:
  1–6 (qwen-image 2.0/3.0) · 1–12 (wan) · **1 (z-turbo)** — clean
  InvalidParameter 400s with the range in the message.
- **URLs** — signed dashscope-oss links (24 h wan/3.0, ~7 d 2.0/z), bare
  node fetch 200 + re-fetch 200 (reusable), **no ACAO** → b64 default
  (server-side download) with url mode passing the link through
  (qwencloud-web precedent for the same OSS family).
- **watermark / prompt_extend / negative_prompt / seed silently accepted**
  (200 on every family; watermark:true/false showed no visible difference
  at 1024² on 2.0-pro — vision-checked) — not on the OpenAI request
  surface, so not forwarded.
- **Edit lane GREEN** — `{image}` content items ahead of the prompt on the
  SAME endpoint, data-URL refs live-verified on `qwen-image-2.0-pro`
  (14.8 s) and `qwen-image-3.0-pro` (42.9 s, `input_image_count:1`),
  vision-verified identity-preserving (party hat on the circle subject);
  no `qwen-image-edit` id on the API /models — reference editing IS the
  lane.
- **Pricing** (Model Studio international list): 3.0-pro $0.003/input +
  $0.04 (1K) / $0.075 (2K) output · 3.0 $0.03 · 2.0-pro $0.075 · 2.0
  $0.035 · wan2.7-image $0.03 · wan-pro $0.075 · z-turbo $0.015
  (prompt_extend=false) / $0.03 (default rewrite); failures unbilled.

Shipped: `imageGeneration()` + `imageEdit()` on the connector
(per-key-type host derivation off the existing base resolver), curated
statics `qwencloud/qwen-image-3.0-pro` + `qwencloud/wan2.7-image` +
`qwencloud/z-image-turbo` (kind image; 2.0-pro un-curated at $0.075 —
dearer than the 3.0-pro 1K tier it duplicates; other ids via
`<provider>/<id>`), catalog `image-generation` + `image-edit`, 17 hermetic
tests, 2 `MIAW_INTEGRATION` cases (z-turbo gen 4.6 s + 3.0-pro edit
46.9 s through the gateway), chat regression green on the PAYG key,
QWENCLOUD-GUIDE.md "Image generation" + Token-Plan-lapsed notes, and the
stale `qwencloud/auto` identity row retired (`auto` was a Token-Plan-host
model, 404 on PAYG). Rate limits are tight per minute — 429
`Throttling.RateQuota` fires on bursts (~2 rapid calls + a 12 s
generation); the guide notes pacing.

### 14. Mistral (`mistral`) — Agents-tool image generation — ❌ N/A — permanent (triaged 2026-10-26; the roadmap's LAST open image row)

**Verdict: PERMANENT N/A.** The lane works — better than the docs
suggest — but it adds nothing we don't already serve better. Evidence
from docs (2026-10-26) + two funded live probes on `MISTRAL_API_KEY`
(La Plateforme PAYG):

- **Docs (step 0).** No standalone images endpoint on La Plateforme
  (re-verified: the docs' "Generate images" page is the Vibe/Work chat
  product, not an API). The only API path is the Agents
  `image_generation` tool: `POST /v1/agents` (create) + conversations
  API; the docs' own example returns a `tool_file` chunk + a
  files-endpoint download, and **no per-image price is published
  anywhere** (docs pricing page, API pricing page, marketing pricing
  page all silent — only "40× free" chat-product hints).
- **Probe 1 — key reach + no agent churn needed.** `GET /v1/agents` →
  200 `[]`. Better: `POST /v1/conversations` accepts `model` +
  `tools:[{type:"image_generation"}]` **inline** with `store:false` —
  a fully stateless one-shot per request; no agent id to create/cache
  (the spec's original "agent-creation side-channel" hedge is moot).
- **Probe 2 — live output shape (200/6.7 s, simpler than docs).**
  `outputs[]` = a `tool.execution` entry (name `image_generation`,
  function `generate_image`, arguments `{"prompt":…}` — **prompt is the
  ONLY argument**) whose `info.result` embeds a signed
  `mistralaiblackforestprod.blob.core.windows.net/...image.jpg` URL
  (**Black Forest Labs = FLUX**; "pruna" path segment = Pruna-optimized
  build), plus a `message.output` entry with plain string content
  repeating the URL as markdown. No `tool_file` chunk, no files
  endpoint needed. URL is publicly fetchable (node fetch 200, 274 KB
  JPEG, `application/octet-stream`) and expires in **1 h** (`se=`+1h).
- **Probe 3 — fixed geometry, no steering.** Both probe images
  (default + explicit "wide 16:9 landscape" prompt) came back
  **identical 1152×896** — the steering prompt was passed through to
  the tool verbatim and the model ignored it. Fixed ~1.15 MP, no
  size/aspect control; JPEG only.
- **Billing shape.** Per image turn: ~180–190 prompt + ~310–330
  completion tokens (mistral-small ≈ $0.0001) + `connector_tokens`
  **282–292** with `connectors:{"image_generation":1}` — the connector
  token price is the unpublished part, so "cheaper than our FLUX
  lanes" cannot be claimed (OR `flux.2-klein-4b` is $0.014/image).

**Decision gate:** (a) stateless/stable ✅ (one-shot conversations, no
agent churn). (b) adds-something-new ❌ — decisive: the output is
FLUX, **not a Mistral-branded image model** (nothing honest to curate
under the connector), fixed 1152×896 with no steering, no edit input
(prompt-only tool), 1 h-expiring URLs, agentic indirection (the chat
model decides whether to call the tool — needs steering preamble +
guard matrix like the minimax-web lane), and price unpublished. We
already serve FLUX with strictly more control: nim `flux.1-dev`
(size-flexible), OR `flux.2-klein-4b` ($0.014, size verbatim), compat
flux presets. (c) ❌ an agentic-tool lane for zero capability gain.
Re-open ONLY if Mistral ships a standalone images endpoint, a
Mistral-branded image model, or reference-image editing on the tool.

### 15. Triage probes (cheap, run during earlier rounds)

- `minimax-web`: ~~does agent.minimax.io expose image creation?~~
  **RESOLVED 2026-10-10: YES** — the composer exposes an "Image
  Generation" mode button (alongside Video/Document/Website; model picker
  defaults to M3.1-Flash-Preview). Row is now a discovery-round candidate
  (capture the image-mode agent-API payload).
- `minimax-token-plan`: ~~does the Token Plan key work on
  `/v1/image_generation`?~~ **RESOLVED 2026-10-10: YES, unexpectedly** —
  the Subscription Key returned HTTP 200 + a real image on the identical
  request. Billing attribution (PAYG balance vs plan quota) console-only.
  Row flipped to wireable — cheap follow-up: a
  `minimax-token-plan/image-01` static + catalog capability
  (`MinimaxTokenPlanProvider` already inherits `imageGeneration`; today
  no model id routes image traffic to it, so the inherited method is
  dormant). **FOLLOW-UP SHIPPED 2026-10-12** (Phase 4 cheap batch):
  static + `image-generation` capability landed; re-verified live through
  the gateway (200/17 s JPEG) — and the billing question sharpened: the
  token-plan `remains` meter shows **0 usage / 99 % left on BOTH windows
  after two image turns**, so image generation draws on neither quota
  window (attribution to the PAYG balance stays console-only).
- `openrouter` statics expansion: ~~add 1–2 more curated image statics
  (candidates from the 59-id pool: a seedream/flux.2 id) + re-check the
  `openai/*` image 401 (Phase 0 item)~~ **RESOLVED 2026-10-12**:
  `bytedance-seed/seedream-5-0-flash` + `black-forest-labs/flux.2-klein-4b`
  curated — each verified with a real generation BEFORE curation
  ($0.018 / $0.014, both accept the gateway's verbatim `size` WxH);
  the `openai/*` 401 re-check came back **still red** (see the carried
  open item above — vendor-side, OpenAI rejecting OR's own `sk-proj-`).
- `kimi`/`kimi-web`: re-check whether Moonshot shipped an image model
  (none as of 2026-10-09; platform.kimi.ai is LLM-only).

### 16. MiniMax Web (`minimax-web`) — Image Generation as an agentic tool loop — ✅ shipped + live-verified 2026-10-12 (Phase 4 round 13, discovery + wire); image EDITING shipped + live-verified 2026-10-26 (edit-campaign E7)

**Discovery RESOLVED: the composer's "Image Generation" button is
cosmetic.** Live capture on our session (evidence
`/tmp/mmweb-r13-evidence/`: wire dumps of 4 image turns, aria snapshots,
decoded JPEGs): clicking the mode button only swaps the home screen's
showcase prompts — the message POST body is byte-identical to a normal
chat turn (`content` + chat `model` object + `turn_id` +
`worktreeMode:false`, no mode flag anywhere, standard signed query).
Without any mode click, a plain "generate an image of…" prompt produces
images identically (verified: no-click turn → 2 images, honored 16:9).
The capability is an **agentic tool loop inside the ordinary chat SSE**:
the chat model (MiniMax-M3.1-Flash-Preview) infers image intent from the
prompt, discovers tools via the runtime-level `mcode-tools` CLI in its
remote workspace, and calls `connector__matrix__generate_image`.

**The wire (all live-verified from node, no browser needed):**

1. Same signed transport as the chat bridge: session create
   `POST /minimax-cloud/api/v1/agent/{agent_id}/session` with the
   M3.1-Flash-Preview model object — works on the provider's existing
   FIRST-agent resolution (…986/mavis role, verified live) AND on the
   UI's new-chat agent (…985/chat role; all browser turns used it).
2. Message POST on `agent-stream.minimax.io` — identical to chat.
3. SSE frames: the `generate_image` tool-call result frames carry
   `success_items[].node_id` + `file_name` (the agent sometimes also
   runs `get_asset_url` itself, embedding `download_url`s — NOT
   reliable, the mug turn skipped it; `node_id` extraction is the
   stable seam). The final assistant message carries a
   `<deliver-assets><media src="commit-id-…">` block whose commit-id
   equals the `node_id`.
4. **Deterministic URL lane** (the UI's own resolution path): signed
   `GET /minimax-cloud/api/v1/drive/file/{node_id}/download-url` →
   `{"download_url": "https://matrix-internal.oss-us-east-1.aliyuncs.com/
   Mavis/{user_id}/files/{node_id}/visible/{file_name}?Expires=…
   &OSSAccessKeyId=…&Signature=…"}` — pre-signed Aliyun OSS, ~2 h
   expiry, **publicly fetchable from node** (200 image/jpeg verified).
5. b64 lane = byte fetch of that URL; url mode = the pre-signed URL
   verbatim (same short-lived caveat as the other OSS rounds).

**Steering surface (tool schema, capture-pinned):** `requests[]` =
`{prompt (required), aspect_ratio: 1:1|16:9|9:16|4:3|3:4|21:9,
resolution: 1K|2K|4K, output_file?, input_urls? (i2i!)}`. Verified
prompt-steering: "16:9" → 2752×1536, "1:1 1K" → 1024×1024 (the agent
passes them through as tool args); "Generate two different images" →
one batched call, 2/2 succeeded. **Gateway mapping:** `size` →
aspect_ratio snap + resolution ladder (ratio→nearest enum, W/H→1K/2K/4K;
default 1:1 1K; unmappable → honest 400); `n` → prompt steering with
sequential cap 4 (batch is agent-decided, not requestable); `quality` →
honest 400; `response_format` b64 default + url both real.

**Pinned quirks:** **watermark** — every render ships with
"Generated by MiniMax AI" baked bottom-center (white text, dark
outline; agent-confirmed "baked in by the generation service, no
toggle", image-verified) — a DIFFERENT behavior from the PAYG
`/v1/image_generation` lane. The agent REWRITES the prompt (adds
photographic detail) — output depends on its interpretation unless the
gateway's steering preamble is explicit. Underlying image model id is
NOT visible anywhere on the wire (connector-abstrated; resolution/
aspect enums consistent with the image-01 family — the static id is our
own naming). Latency 25 s (single 1K) to 48 s (2×2K batch) for the
generate call, 49–85 s full turn (agent-loop overhead); ~19–23k tokens
per image turn (the agent system prompt alone is ~16k input). Output
JPEG with Exif. Image turns DRAW on the Go tier's `general` window
meter (~10–30 s per turn — unlike the PAYG token-plan key, which drew
on neither window); 4 image turns in one session hit no rate limit.
Error surface: refusal/no-image turns simply contain no `node_id`
frames → honest no-image error; session-expired/rate-limit reuse the
provider's existing `MinimaxWeb*` error classes.

**Curation:** ONE static `minimax-web/image-01` (kind image) — id
aligned with the PAYG lane's `image-01` family for user recognizability,
caveat that the connector hides the true model id; chat statics
unchanged.

**Live-verified 2026-10-12 through the gateway** (built via specs 177-180,
4 Flash builders; suite 1797/106 on the round's HEAD):

- b64 happy path (defaults, n=1): 200 in 45.7 s, ONE 238 KB JPEG at
  exactly **1024×1024** (the 1:1 1K default), valid JFIF.
- **n=2 + `1280x720` both honored end-to-end**: 200 in 56.6 s, TWO JPEGs
  both exactly **1376×768** (the 16:9 1K snap — the size→ratio+ladder
  mapping works through the whole stack, native batch in one turn).
- url mode: 200 in 38.5 s, the pre-signed OSS URL verbatim
  (`…/visible/succulent-golden-hour.jpg?Expires=…`).
- Honest-400s (all ~1 ms, pre-network): `quality:"hd"`, `size:"1536x1024"`
  (3:2 unserved — message lists the 6 ratios + the ladder rule), `n:5`,
  `output_format:"png"`; bogus `minimax-web/image-02` → 404
  model_not_found.
- Chat regression clean: `minimax-m2.7-highspeed` 200 in 5.1 s ("OK",
  real usage).
- Watermark verified on gateway-produced renders (both n=2 images carry
  the baked "Generated by MiniMax AI" bottom-center).
- **LIVE-FOUND — subject drift**: the agent's prompt rewrite can SUBSTANT
  subjects, not just decorate: a "two distinct photos of a blue ceramic
  coffee mug" prompt produced two renders of tabby CATS (one with a mug in
  frame). Count/aspect/resolution stayed exact; subject fidelity is
  approximate — pinned in the guide's prompt row; if exact subjects
  matter, prefer the PAYG `minimax` / `minimax-token-plan` lanes.
- **Rider: grok-web url-mode e2e CLOSED** — see spec #10's flipped item
  (the image window reset within the day).

**Edit lane — shipped + live-verified 2026-10-26 (edit-campaign E7, the
E2-era rider's "future round"):** `/v1/images/edits` on the same
`minimax-web/image-01` static, same agentic loop. Live captures (4 turns:
1 t2i reference + 3 i2i, evidence `/tmp/mmweb-e7/` shapes hermetic-pinned):

- The edit rides the SAME `connector__matrix__generate_image` tool — the
  agent invokes it via its bash tool (`mcode-tools connector call
  … --args-file`), and the result frames keep the `success_items[].node_id`
  envelope, so the t2i extraction seam + drive download-url lane serve
  edits UNCHANGED (the `<deliver-assets>` block's `commit-id-<node_id>` is
  a redundant secondary confirmation, not a new lane).
- The tool's `input_urls` parameter (string array, NO upstream maxItems;
  schema capture-pinned) takes the reference URLs. **MiniMax-internal OSS
  URLs pass through verbatim; arbitrary external URLs fail per-request**
  ("input_urls could not be read or decoded" + `failed_items[]`) **and the
  agent bridges them** — curl-download → `mcode-tools upload-temp_url` →
  retry with the returned `temp_url` (observed recovering autonomously;
  the connector's preamble now carries the recipe explicitly for
  non-internal references). Multi-ref works (2 live-proven: cat from one
  URL + logo from the other, both vision-confirmed in the output).
- **size steering WINS over the reference's own aspect** (1:1 reference +
  16:9 steer → 1376×768 output) — the generation aspect+resolution mapping
  carries over verbatim. Edits CHAIN (edit-of-edit live). n steers like
  generation (cap 4). Gateway ref guard: 1–4 http(s) URLs; b64/data: is an
  honest 400 (no gateway-side upload lane; a prompt-carried data-URL would
  need ~150k tokens of model-emitted tool args vs the ~20k free window).
- **Edit renders came back UNWATERMARKED** (3/3 vision-checked) — unlike
  the t2i lane's baked stamp. The container is upstream-decided per render
  (JPEG and PNG both observed this round — softening the t2i-era "always
  JPEG" premise, which also produced a .png reference this round).
- Turn cost: ~65–80 s, ~26k tokens on the Go window. Gateway round-trip
  live: 200 in 65.9 s (url mode → pre-signed OSS verbatim), identity
  vision-pass (bowtie→golden-bell-collar edit kept the cat), data-URL +
  mask honest-400s through the route. Hermetic: the edit steering preamble
  (3 forms), the internal-URL predicate, the failed-call→re-upload-retry
  wire shape, and 11 guard rejects — MINIMAX-WEB-GUIDE.md "Image Editing".

# Part C — image-edit campaign (Phase 5, queued 2026-10-12)

Trigger: the generation campaign completed 2026-10-12 (17 of 19
image-capable connectors live-verified) — the roadmap always promised
edit rounds riding after generation. The gateway surface already exists
and is provider-agnostic: `POST /v1/images/edits` →
`Aggregator.createImageEdit` → optional `provider.imageEdit` (honest 400
`unsupported_operation` where absent), with `openai` and
`openai-subscription` shipped as the in-repo pattern and the
`image-edit` catalog capability flag already defined. This Part is the
requirement source for the edit rounds; the generation specs in Part B
carry the upstream edit facts discovered along the way.

## Edit-campaign capability matrix (17 image connectors)

| Provider | Upstream edit capability | Verdict | Round |
| --- | --- | --- | --- |
| `openai` | gpt-image edits (image+mask) | ✅ **shipped** (pre-campaign) | — |
| `openai-subscription` | Responses tool with `input_image` blocks | ✅ **shipped** (pre-campaign) | — |
| `grok` | `POST /v1/images/edits` — `image` (url \| base64 data-URL \| Files `file_id`) or `images[]` multi-reference, referenced in-prompt as `<IMAGE_0>`… (spec #1 upstream contract) | ✅ **shipped + live-verified 2026-10-13** — references ride as ImageUrl objects `{url, type}` (a plain string is a 422, live-found), 5-ref upstream cap pinned, edit pricing gen+$0.03 first ref +$0.01 each extra — GROK-GUIDE.md "Image editing" | **E1** |
| `minimax` (+ `minimax-token-plan` twin inherits) | `subject_reference` [{type:'character', image_file: url}] — single-reference identity-preserving i2i (spec #2) | ✅ **shipped + live-verified 2026-10-13** — same `/v1/image_generation` endpoint + one character reference; input dialect live-pinned: `image_file` takes a **data-URL directly** (vision-verified real i2i) or public http(s) URL, raw base64 is rejected as a URL (in-band 1000 SSRF message) so the adapter wraps gateway b64; upstream enforces exactly-1 (in-band 2013 "image_reference must be one", quoted by the gateway's own pre-flight 400); twin round-tripped on the Subscription Key — MINIMAX-GUIDE.md "Image editing" | **E2** |
| `gemini` (direct) | reference-image `input` blocks (up to per-model object/character limits, spec #7); multi-turn via `previous_interaction_id` | ✅ **shipped + live-verified 2026-10-13** — wired STATELESS on the same `/v1beta/interactions` endpoint (text block first, then inline `{type:'image', mime_type, data}` blocks; `previous_interaction_id` multi-turn stays future scope); input dialect live-pinned: bare base64 sniffed to a mime, `data:` URLs unwrap, **http(s) URLs are honest-400 (inline-only blocks — deliberate divergence from grok/minimax)**; **NO enforced reference-count cap** (live: 30 refs returned 200 on nb21 AND flash-lite, billed 1120 input tokens per 1K ref — the docs' per-model object/character numbers are semantic guidance, NOT request validation, so the adapter adds no cap); a content-recitation lane 400s degenerate references (a 1×1 PNG tripped it at ONE ref) with a misleading copyright message; edit pricing = generation + each reference's input tokens; vision-verified 1-ref (identity preserved, scene swapped) + 2-ref blend (both refs honored) + Pro-tier edit through the gateway; gateway bodyLimit raised 1MiB → 50MB (live-found: a 2-ref edit body is ~1.8MB of base64 and Fastify's default 500'd it pre-provider) — GEMINI-GUIDE.md "Image editing" | **E3** |
| `hunyuan` | `hy-image-v3` takes `images` 0–3 reference URLs/base64 on the SHIPPED endpoint (reference-conditioned generation); `hy-image-v3.5-preview` chat-protocol editing at `/v35-generation` (20 refs ≤20MB, 4K — spec #4) | ✅ **shipped + live-verified 2026-10-24** — BOTH lanes live-pinned: v3 edits ride the same `/v3-generation` body + `images[]` (**raw base64 accepted directly**, no data-URL wrap needed; ≤3 refs live-pinned — 4 refs → 400 `"image count should be less than 3"`, the upstream message loosely worded, 3 refs 200; envelope identical to generation with the `revised_prompt` echo; 20,000 tokens flat = $0.032 at 1 AND 3 refs); v3.5 triaged GREEN on 5/5 probes and **curated as `hunyuan/hy-image-v3.5-preview`** (kind image, serves generation AND editing) — chat-protocol `/v35-generation`, refs as `image_url` parts (raw b64 AND data: URLs both live-accepted, http(s) documented), ≤20 refs, size 256–8192/side ≤16.7M px (4K via explicit size); the lane is **agentic** (internal `generate` tool + recaption for BOTH edit and generation), response is a single SSE-chunk-shaped JSON — final image at `choices[0].delta.image.url`, the `assembled_history` transcript dropped; **15,000 tokens flat = $0.024** edit AND generation (cheaper AND faster than v3: ~8–10s vs ~13–15s); live-found: the v3.5 final COS URLs are **single-use-ish** (403 SignatureDoesNotMatch on re-fetch after first download — the adapter downloads inline in the same call) and the upstream model echo drifts across internal builds (`…-Tob-v1.1`/`v1.2`); both edits vision-verified (identity preserved, hat added); gateway round-trips 200 on both statics, all honest-400s verbatim, 2 new `MIAW_INTEGRATION` edit cases (hunyuan 4/4), playground static + card Test green — HUNYUAN-GUIDE.md "Image editing" | **E4** |
| `openai-compatible` | siliconflow FLUX.1 **Kontext** edit family (R6 doc-sweep); together/novita edit endpoints if their docs show any | ✅ **shipped 2026-10-13 (E5, HERMETIC tier — no preset key in `.env`, fixtures carry the round; live-pending markers for the preset-key round)** — there is NO `/v1/images/edits` route on any host: edits ride the SAME `/v1/images/generations` with a per-host image field. siliconflow (their published OpenAPI spec, pinned verbatim): `FLUX.1-Kontext-dev` REQUIRES `image` (upload_image = **base64 data-URL**; bare b64 sniffed+wrapped, http(s) honest-400 inline-only) and its schema has NO image_size/batch_size/steps → `size` 400s (edits match the reference dims), n = sequential loop cap 4; Kontext-max/pro take `input_image`; `Qwen/Qwen-Image-Edit` mapped but un-curated. ONE static curated: `openai-compatible:siliconflow/black-forest-labs/FLUX.1-Kontext-dev` (kind image, edit-only — generation on it 400s). together (doc surprise → wired, NO static — premium ids unverified at hermetic tier; config-file `imageModels` curation documented): Kontext pro/max via `image_url` (https documented; bare-b64 data-URL wrap = grok precedent, **live-pending**), size WxH → width/height, n native 1–4, their own `response_format` enum. novita N/A (no image-input param on their OpenAI-compat lane — img2img lives on the separate async v3 surface). Custom/self-hosted hosts: NO edit passthrough (honest 400 — the edit body is per-host dialect). Catalog: bare row + endpoint descriptors gain `image-edit` gated on the edit dialect table — OPENAI-COMPATIBLE-GUIDE.md "Image editing". Rider: FLUX.2 `reference_images` editing on together spotted in the doc sweep — future scope (E6-adjacent) | **E5** |
| `openrouter` | `input_references` on the SAME `POST /api/v1/images` generations route (no `/images/edits` upstream) — `{"type":"image_url","image_url":{"url": <data-URL \| https URL>}}` entries; per-model ref caps in `GET /api/v1/images/models` → `supported_parameters.input_references` | ✅ **shipped + live-verified 2026-10-13** — step-0 probe GREEN (the roadmap's "unverified" caveat resolved: 59 image ids listed, most carrying an `input_references` range): gateway `image` (base64 string\|array) → `input_references` in order; bare b64 sniffed+wrapped to a data-URL (upstream REJECTS bare b64: 400 "Unsupported image URL scheme. … requires base64 data URLs or HTTP/HTTPS URLs." — live-pinned), `data:`/`http(s)://` pass verbatim (both documented); per-model caps pre-400'd for the three curated statics (klein 4, nano-banana-2.1 14, seedream-flash 14 — from the listing) and un-curated ids pass through to OR's own honest routing-funnel 400 ("must have between 0 and N items", failed_routing_step "Filter by Image Capabilities" — live-pinned); mask/url-honest-400s per the campaign pattern; envelope = generation's + a `usage` block (refs bill as prompt_tokens at $0 prompt cost on klein, output via image_tokens 4096/image; `created` literal 0 → synthesized; `media_type`/`usage` ignored by the mapper); live through the gateway: klein gen 200/4.3s → 1-ref edit 200/6.2s vision-verified (circle→square) → 2-ref edit 200/7.0s vision-verified (both refs honored) → mask/5-ref/`response_format:url` 400s verbatim; seedream gen regression 200/8.9s; **nano-banana gen 429 vendor-side** (Google AI Studio daily quota through OR — recorded, not ours) — OPENROUTER-GUIDE.md "Image editing". Rider re-checked: `openai/*` image ids STILL 401 vendor-side (OR's own sk-proj key, unchanged) | **E6** |
| `nim` | flux.1-schnell/-dev have no edit surface; a hosted Kontext/genai edit model MAY exist in the catalog | ⛔ **NOT WIREABLE — re-verdicted 2026-10-13 at E5's step-0 LIVE probe (supersedes the E2-rider "PRESENT")**: the hosted `flux.1-kontext-dev` is a **Preview NIM restricted to 3 predefined example images** — only `image: "data:image/png;example_id,0\|1\|2"` works (200, artifacts envelope); bare b64 → 422 "invalid form", data-URL b64 → 422 "Expected: example_id, got: base64", https URL → 422, `example_id,3` → 422 "expected value 0, 1, 2"; NO siblings hosted (kontext-pro/max/1.1/2 all 404); `image` is schema-required (no t2i). The gateway edit surface is caller-image-based, so this lane can never serve a real edit — no imageEdit/static ships. Re-probe only if NVIDIA graduates the preview (docs.api.nvidia.com "Preview API NIM … predefined set of images"). E5 riders same probe: flux.1-dev generation regression GREEN; schnell STILL hard-down (300s undici headers timeout, unchanged since R5/R12) | E7 |
| `minimax-web` | agentic tool loop — can it take an uploaded reference image? | ✅ **shipped + live-verified 2026-10-26 (E7)** — the reference URLs steer the tool's `input_urls` (string[], no upstream cap; 2 refs live-proven): internal OSS URLs pass verbatim, external URLs agent-bridged via upload-temp_url (the E2-era rider's "re-upload" observation pinned as the recovery path); delivery rides the SAME node_id→drive lane (deliver-assets commit-id == node_id, no new lane); size steering beats the reference aspect (1:1 ref + 16:9 → 1376×768); b64/data: honest-400 (no upload lane, data-URLs token-dead); edit renders unwatermarked | E7 |
| `zai-web` | image.z.ai API is generate-only (vendored reference has no edit call) | N/A — permanent (re-check if image.z.ai ships editing) | — |
| `zai` (PAYG) | `/images/generations` only; no edit endpoint documented | N/A — permanent (re-check with console changes) | — |
| `gemini-web` | conversational editing needs the `inner[71]` conversation-state design (R9 constraint) | BLOCKED — recorded, revisit only with a designed state bridge | — |
| `grok-web` | imagine listener is t2i-only; no edit frames observed | N/A — permanent | — |
| `qwen-web`, `qwencloud-web` | web image modes are t2i-only; Qwen-Image-Edit exists on the API tier only | N/A for web tiers — the API-tier path SHIPPED as reference editing on the `qwencloud` connector (row below) | — |
| `qwencloud` (API) | no dedicated edit id — reference editing = `{image}` content items on the SAME `multimodal-generation` endpoint | ✅ **shipped + live-verified 2026-10-24 (spec #13 PAYG round, rode the generation round)** — data-URL refs green on `qwen-image-2.0-pro` + `qwen-image-3.0-pro` (vision-verified identity-preserving), raw gateway b64 wrapped to a PNG data-URL, `data:`/`http(s)://` passed verbatim, no enforced ref cap observed (vendor speaks), `mask` honest-400 (reference-conditioned, no region lane); catalog `image-edit` on — QWENCLOUD-GUIDE.md "Image generation" | **#13** |
| `minimax-token-plan` (capability) | inherits whatever `minimax` ships | rides E2 | E2 |

## Edit-campaign cross-cutting notes

1. **No new surface** — everything lands on the existing
   `POST /v1/images/edits` schema (`model`, `prompt`, `image` base64
   string|array, `mask`, `n`, `size`, `response_format`, …). Mask stays
   openai-only; providers without mask support → honest 400 when `mask`
   is sent (never silently dropped).
2. **Reference semantics are provider-specific and must be disclosed** —
   xAI multi-ref `<IMAGE_n>` (prompt-side addressing, gateway does NOT
   rewrite prompts), MiniMax character-identity i2i, Gemini
   reference-conditioned, Hunyuan reference-conditioned (+revise), Kontext
   in-context editing. Each guide section states what "edit" means there.
3. **Reference-count limits** validate provider-side with honest 400s
   naming the limit (xAI docs don't state one — pin live; gemini ✅ pinned
   2026-10-13 — **NO hard cap exists**: 30 refs returned 200 on both
   nano-banana-2.1 and flash-lite, so the adapter enforces none and the
   docs' per-model object/character numbers are disclosed as semantic
   guidance in the guide; hunyuan ✅ pinned 2026-10-24 — 3 on v3 / 20 on
   v3.5, the v3 ceiling live-probed at both boundary values; minimax
   exactly 1).
4. **Gateway `image` base64 → upstream dialect** per provider: xAI
   data-URLs (`data:image/png;base64,…`) or public URLs when the caller
   already has one; minimax ✅ pinned 2026-10-13 — `image_file` takes the
   data-URL directly (wrapping gateway b64 suffices, no upload API
   needed; raw base64 is URL-parsed and rejected, public URLs also
   accepted); gemini ✅ pinned 2026-10-13 — inline `input` blocks with
   magic-byte-mime base64 (data-URLs unwrap; http(s) URLs honest-400 —
   the Interactions input has NO URL form); hunyuan ✅ pinned 2026-10-24 —
   raw base64 OR URL, one rule for both lanes (v3 `images[]` and v3.5
   `image_url.url` each live-accepted unwrapped base64; the adapter unwraps
   `data:` URLs to the raw payload and passes http(s) verbatim).
5. Same standard-round footprint as generation rounds (hermetic suite,
   live round, guide section, run-log entry, spec/matrix flips,
   `image-edit` catalog capability where shipped).

## Edit-campaign delivery order

Effort-ranked, API-documented first; each round = one executor session,
controller-checked:

| Round | Provider | Why this order |
| --- | --- | --- |
| **E1** | `grok` edits | ✅ **shipped + live-verified 2026-10-13** — documented near-OpenAI endpoint; established the edit-round footprint (R1's mirror) |
| **E2** | `minimax` subject_reference (+ mmtp inherits) | ✅ **shipped + live-verified 2026-10-13** — small envelope delta on a shipped connector; input dialect + exactly-1 limit pinned live |
| **E3** | `gemini` reference-block editing | ✅ **shipped + live-verified 2026-10-13** — stateless design per spec #7; caps/no-cap + inline-only dialect pinned live (see the matrix row) |
| **E4** | `hunyuan` v3 refs (+ v3.5 stretch) | ✅ **shipped + live-verified 2026-10-24** — the 10-13 key-side park (401 401002) cleared by a controller-validated key; the v3.5 "stretch" went green on 5/5 probes and shipped as a curated static serving BOTH surfaces; see the matrix row above |
| **E5** | `openai-compatible` Kontext passthrough | ✅ **shipped 2026-10-13 (hermetic tier)** — siliconflow Kontext-dev static + per-preset edit dialects (siliconflow `image`/`input_image` data-URL, together `image_url`); novita N/A; the round's step-0 probe also re-verdicted the nim rider to NOT-WIREABLE (see the matrix rows above); the live round rides the queued compat preset-key round |
| **E6** | `openrouter` input_references | ✅ **shipped + live-verified 2026-10-13** — probe GREEN (input_references documented + live-proven on klein), adapter wraps gateway b64 into data-URL references, per-model caps pre-400'd for curated statics / funnel-pass-through for the rest; together FLUX.2 `reference_images` rider stays future scope (E5's sweep candidate, un-probed) |
| **E7** | rider probes | ✅ **both probed 2026-10-13 (rode E2)**: nim Kontext first PRESENT, then **re-verdicted NOT WIREABLE at E5's live probe** (preview NIM, example-images-only — see the matrix row) · **minimax-web i2i SHIPPED + LIVE-VERIFIED 2026-10-26** (the future round landed: `input_urls` steering + the SAME node_id/drive lane — see the matrix row + spec #16's edit lane) |

Queued behind the campaign (user-set 2026-10-12, one by one): E-rounds
above, then `chatgpt-web` capture round (needs `npm run auth:chatgpt-web`
re-login first — user-side), then the compat preset-key live round (needs
a preset key in `.env` — user-side). ~~The qwencloud post-reset round~~ —
**SHIPPED 2026-10-24 on a changed premise** (Token Plan lapsed; PAYG key
serves the full family — generation + editing, see spec #13).

## N/A verdicts (permanent, with reasons)

| Provider | Reason |
| --- | --- |
| `anthropic` | Claude generates no images — API output is text (incl. thinking) only; vision is input-only |
| `codex` | Coding CLI surface; no image capability |
| `zai-subscription` | GLM Coding Plan covers chat models only; Z.AI images live behind image.z.ai (covered by `zai-web`) or PAYG (#8) |
| `deepseek`, `deepseek-web` | No DeepSeek image model exists |
| `mimo`, `mimo-web` | MiMo is LLM-only (asr/tts exist and are deliberately filtered) |
| `kimi`, `kimi-web` | Moonshot ships no text-to-image model (re-check quarterly) |
| `perplexity` | Agent API is search/chat only |
| `mistral` | No standalone images endpoint and no Mistral-branded image model; the only API lane is the Agents `image_generation` tool — FLUX output at a FIXED 1152×896, prompt-only (no edit input), 1 h signed URLs, per-image price unpublished (triaged live 2026-10-26, spec #14 — our nim/OR/compat FLUX lanes dominate it; re-check only if a standalone endpoint, a Mistral image model, or tool reference-editing appears) |

## Open questions

1. ~~Gemini direct / Z.AI PAYG key decisions~~ — **RESOLVED 2026-10-09**:
   both confirmed by the user; `GEMINI_API_KEY` + `ZAI_API_KEY` are both
   in `.env` since 2026-10-09 — Phase 2 unblocked.
2. ~~Hunyuan image service gate~~ — **RESOLVED 2026-10-10**: gate OPEN,
   bare probe answered 200 in ~10s (no 402 401006); drift risk stays real
   given the hy3 chat history — covered by the M1 health-check cadence.
3. ~~QwenCloud workspace host mapping~~ (#13) — **RESOLVED 2026-10-12,
   SUPERSEDED + SHIPPED 2026-10-24**: the native path rides the same
   per-key-type host the connector already routes to (no workspace-host
   discovery ever needed). The 10-12 gates (token-plan quota reset,
   per-model entitlement) dissolved when the Token Plan LAPSED at the
   10-22 reset — the user provisioned a PAYG `sk-ws-…` key which serves
   the FULL image family; spec #13 shipped + live-verified on it.
4. ~~grok-web tier gating~~ — **RESOLVED 2026-10-11**: the free session
   generates on both the mgw chat lane and the dedicated
   `/ws/imagine/listen` listener (live captures; grok2api's "Basic" is
   the ladder's lowest = free tier). `enable_pro` / imagine-2.0 stays
   above our tier (picker shows upsell only) — see spec #10.
5. ~~Playground capability-driven image classification~~ — **RESOLVED
   2026-10-10**: decision #7's model-kind classification shipped inside
   the hunyuan round (91d7550, with model-kind test cases).

## Sources

- Official: docs.x.ai (images REST + Imagine), ai.google.dev
  (image-generation + gemini-3-pro-image), docs.z.ai (generate-image,
  cogview-4), intl.cloud.tencent.com product 1300 (hy-image v3/v3.5),
  alibabacloud.com / help.aliyun.com Model Studio (qwen-image APIs),
  platform.minimax.io (image generation), build.nvidia.com (flux_1-
  schnell/dev), docs.together.ai + docs.siliconflow.com + novita
  (images), docs.mistral.ai (agents image_generation tool),
  platform.kimi.ai (absence of image API).
- In-repo: `sidecar/glm-free-api/image-gen/image-gen.js` (image.z.ai
  recipe), `grok-web-provider.ts:299-300` (imagine flags already sent),
  OPENROUTER-GUIDE.md "Image generation" (surface + quirk precedent).
- OSS cross-references: chenyme/grok2api (grok.com imagine mapping,
  asset egress), NVIDIA developer forums (flux.1-dev 422 report).
