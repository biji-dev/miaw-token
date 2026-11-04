# MiniMax Provider Guide (`minimax` provider)

This guide explains how to serve MiniMax's models through miaw-token — the official, pay-as-you-go API surface of the **international MiniMax platform**, defaulting to the OpenAI-compatible gateway at `api.minimax.io/v1` (platform.minimax.io accounts).

MiniMax's upstream API is OpenAI-compatible (`/chat/completions` + `/models`). Miaw Token rides the chat surface: the same thin dedicated adapter used for the DeepSeek, MiMo, OpenRouter, Grok, Kimi, and Hunyuan connectors, pointed at `https://api.minimax.io/v1` by default.

This is a local, single-user path. Do not expose it as a hosted or multi-user SaaS gateway.

## Important Boundary

Miaw Token only reads the API key you put in `MINIMAX_API_KEY`. It does not read your MiniMax account, console session, or billing page for this provider.

Requests are forwarded to the official endpoint:

- OpenAI protocol: `POST https://api.minimax.io/v1/chat/completions` (default)
- Images: `POST https://api.minimax.io/v1/image_generation` (MiniMax's own path — see [Image generation](#image-generation))

They authenticate with your MiniMax key as a Bearer token. Nothing else is attached — the request body is plain OpenAI chat completions (`model`, `messages`, `temperature`, `max_tokens`, `stream`, plus `stream_options: { include_usage: true }` on streams). No `GroupId` parameter is attached; the international OpenAI-compatible surface takes the bare key (verify against your account if the console shows a group id).

## Keys and billing

MiniMax issues **two key types** on the international platform — pick the right one:

| Key type | Where | What it serves |
| --- | --- | --- |
| **API Key (this connector)** | [platform.minimax.io](https://platform.minimax.io) user center | The pay-as-you-go OpenAI-compatible API at `api.minimax.io/v1` |
| Subscription Key | platform.minimax.io → Account → Billing → Token Plan | The Token Plan seat surfaces (activates with a Plus/Max/Ultra seat) — **not** this connector; served by the `minimax-token-plan` provider (see the Token Plan section below) |

The **Subscription Key does not work** here: this connector speaks the PAYG API surface, and the Token Plan rides its own connector (`minimax-token-plan` — see the section below). If a pasted key keeps getting rejected, check you copied the **API Key**, not the Subscription Key.

**Billing is pay-as-you-go** — requests bill per token against your MiniMax account balance. M3 pricing is **tiered by cumulative input** (per 1M tokens, PAYG list prices):

| Model | ≤ 512k input tier | > 512k input tier |
| --- | --- | --- |
| **M3** (thinking flagship) | $0.30 in / $1.20 out / $0.06 cache-read | roughly **2×** both sides |
| **M2.7** | $0.30 in / $1.20 out | — |
| **M2.7-highspeed** | $0.60 in / $2.40 out | — |

M3's list price is $0.60/$2.40 with a "permanent 50% off" tag bringing it to $0.30/$1.20; `service_tier: priority` costs 1.5× when you need it. Miaw Token passes pricing through untouched — there is no client-side tiering; your invoice reflects the tier your cumulative input lands in. M2.5 and below are the previous generations (still listed on the live catalog, un-curated here). M3.1-Flash was Token-Plan/MiniMax-Code-only as `-Preview` until upstream renamed it — it lists on BOTH plans' /models since 2026-11-04.

CN accounts (`minimaxi.com` family) are a separate account system with separate surfaces and are out of scope for this connector.

## Token Plan (`minimax-token-plan` provider)

MiniMax's **Token Plan** is the flat-fee subscription — **Plus $22 / Max $55 / Ultra $132 per month** — whose usage is metered at PAYG-equivalent rates against quota windows instead of billing per token: a **5-hour rolling** window and a **weekly** window, both starting at first use, resetting independently, with **no carryover** between them. It serves the same `api.minimax.io` bases as the PAYG connector plus the flash id `MiniMax-M3.1-Flash` (curated 2026-10-06 as the **Token-Plan-only** `-Preview`; renamed upstream — both plans' /models list the stable id since 2026-11-04) — and, since 2026-10-12, the **image** static `minimax-token-plan/image-01`: the Subscription Key is accepted on `/v1/image_generation` (identical protocol to the PAYG twin — see [Image generation](#image-generation)), and image turns draw on **neither** quota window, so they bill the PAYG balance side (console-only attribution).

The Subscription Key is **not interchangeable** with the PAYG API Key (MiniMax's docs are explicit, and live probes agree): at wiring (2026-10-06) the catalog was key-gated — the then-`MiniMax-M3.1-Flash-Preview` answered 200 under the Subscription Key and 400 `unknown model` under a PAYG key on the identical request. That is why the plan ships as its own connector (`minimax-token-plan`, the zai-subscription twin-connector precedent) rather than as key-type routing inside `minimax`: both key types share one base and one protocol, so a single credential slot cannot serve both catalogs unambiguously. (2026-11-04: the renamed stable id lists on BOTH plans' /models — the twin stays for the quota-window `keyStatus` surface and billing separation.)

Miaw Token only reads the key you put in `MINIMAX_TOKEN_PLAN_API_KEY`; it does not read your MiniMax console, session, or billing page.

**Key acquisition:** sign in at [platform.minimax.io](https://platform.minimax.io) → **Account → Billing → Token Plan** (`/user-center/payment/token-plan`) and copy the **Subscription Key** (prefix `sk-cp-` — PAYG keys are `sk-api-`/`sk-`). This is NOT the user-center PAYG API Key this guide's main connector uses, and the key is only usable once a seat (or Credits access) is active. Quick path:

```bash
npm run setup minimax-token-plan
```

Manual setup:

```bash
MINIMAX_TOKEN_PLAN_API_KEY=your-subscription-key
ENABLE_MINIMAX_TOKEN_PLAN_PROVIDER=true
```

Optional overrides (defaults shown):

```bash
# default (leave unset): https://api.minimax.io/v1 — same host as the PAYG connector
MINIMAX_TOKEN_PLAN_BASE_URL=
# Native /v1/messages surface; default: <MINIMAX_TOKEN_PLAN_BASE_URL>/anthropic
MINIMAX_TOKEN_PLAN_ANTHROPIC_BASE_URL=
# Quota-window snapshot; default: https://www.minimax.io/v1/token_plan/remains
# NOTE the www.minimax.io host — the remains endpoint is NOT on the api.minimax.io chat host
MINIMAX_TOKEN_PLAN_REMAINS_URL=
```

**Models.** The curated set (gateway ids):

| Model | Curated id | Surface notes |
| --- | --- | --- |
| MiniMax M3 | `minimax-token-plan/MiniMax-M3` | Thinking flagship; inline ` thinking…` reasoning on `/v1` |
| MiniMax M2.7 | `minimax-token-plan/MiniMax-M2.7` | — |
| MiniMax M3.1 Flash | `minimax-token-plan/MiniMax-M3.1-Flash` | Originally curated 2026-10-06 as the **Token-Plan-only** `-Preview` id; upstream renamed it and since 2026-11-04 the stable id lists on **BOTH plans' /models** (the token-plan-only invariant is retired) |

Live-verified 2026-10-06 (as `-Preview`; rename re-probed 2026-11-04):

- `/models` returned the identical **8 PAYG capitalized ids under both key types** with the flash id **never listed** — so the connector's `listModels` appended it statically. 2026-11-04: upstream renamed `-Preview` → the stable `MiniMax-M3.1-Flash` and BOTH plans' /models list it natively now (probed under both keys) — the append is retired and the aggregator allowlist keeps exactly the curated trio.
- On `/v1`, **M3.1-Flash answers without any reasoning** — no ` thinking` block, no `completion_tokens_details.reasoning_tokens` (the adapter needs no change; the inline splitter just never fires). On `/anthropic` it emits **proper Anthropic `thinking` blocks** with `signature` and `usage.output_tokens_details.thinking_tokens`. M3 keeps its PAYG behavior on both surfaces. (2026-11-04 PAYG chat pin: exact reply, 22 completion tokens over 9 reasoning tokens.)
- Ids resolve case-insensitively **only with the full `MiniMax-` prefix** (`minimax-m3.1-flash` works and echoes canonical casing; bare `M3.1-Flash` → 400 `2013`).
- Chat + SSE shapes are **byte-identical to the PAYG surface** the `minimax` connector parses (inline think-tag reasoning on M3; role frame → coarse deltas → finish_reason on the last content delta → trailing choices-empty usage chunk → no `data: [DONE]`), so the streaming and reasoning notes above apply unchanged.

**Quota windows.** Three ways to read them:

| Where | How |
| --- | --- |
| Console | [platform.minimax.io/console/usage](https://platform.minimax.io/console/usage) |
| Connector key-status | `GET https://www.minimax.io/v1/token_plan/remains` (Bearer auth, **www** host) — wired as the provider's `keyStatus` and rendered as the playground Test line |
| MiniMax CLI | `mmx quota` |

The remains response carries one shared `general` pool (all non-video models share the limit) with both windows side by side: `end_time`/`weekly_end_time` (epoch ms) and `current_interval_remaining_percent`/`current_weekly_remaining_percent` (0-100). The playground Test line renders it as e.g. `5h window 99% left (resets 2026-10-06 15:02 UTC) · weekly 99% left (resets …)` — this is MiniMax's one key-status surface (the PAYG `minimax` connector has none), and no `api.minimax.io` usage route exists.

**Window exhaustion.** Burning a window surfaces MiniMax's documented error **code 2056**: `usage limit exceeded — Please wait for the resource release in the next 5-hour window`. The live body shape is **unobserved** (exhaustion cannot be forced honestly), and the connector surfaces upstream error bodies **verbatim** — whatever arrives with 2056 passes through to the client unchanged, and the Test line's reset times are the honest way to see when the window reopens. The documented remedies: purchased **Credits auto-cover** overage within plan coverage; **upgrade** the plan tier; **switch to the PAYG key** (`MINIMAX_API_KEY`, whose billing is independent of the plan windows); or **wait for the window reset**. Request-rate limits (`1002` rate limit, `1041` conn limit) are **separate** from usage windows — "rate limited before reaching your usage limit" is a documented, non-quota condition.

**Live integration + playground.** The integration suite carries a generate + stream case on `minimax-token-plan/MiniMax-M3.1-Flash` (4096 budget, 300s envelope) plus an identity crosscheck and a native `/anthropic` probe — all gated on `MIAW_INTEGRATION=1` and the Subscription Key in `.env`:

```bash
MIAW_INTEGRATION=1 npm run test:integration
```

In the playground, the card's **Test** action makes a real generation and then adds the quota-window detail line from the remains endpoint (both windows' remaining percent + reset times) — the same result-only Test the PAYG card shows, plus this connector's key-status readout.

## Setup

Quick path — the interactive helper explains the steps, opens the platform, and writes the pasted key:

```bash
npm run setup minimax
```

Manual setup: sign in at [platform.minimax.io](https://platform.minimax.io), create an **API Key** in the user center (not the Subscription Key), and paste it into `.env`:

```bash
MINIMAX_API_KEY=your-minimax-key
ENABLE_MINIMAX_PROVIDER=true
```

Optional base-URL override (CN-account surfaces are out of scope — the default international gateway is what platform.minimax.io keys serve):

```bash
# default (leave unset): https://api.minimax.io/v1
MINIMAX_BASE_URL=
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
| MiniMax M3 | `minimax/MiniMax-M3` |
| MiniMax M2.7 | `minimax/MiniMax-M2.7` |
| MiniMax Image 01 (image generation) | `minimax/image-01` (alias `image-fast-mm`) |

**Live-verified 2026-10-02:** the PAYG `/models` listing carries 8 ids and the canonical casing is **capitalized** — `MiniMax-M2`, `MiniMax-M2.1`, `MiniMax-M2.1-highspeed`, `MiniMax-M2.5`, `MiniMax-M2.5-highspeed`, `MiniMax-M2.7`, `MiniMax-M2.7-highspeed`, `MiniMax-M3`. The chat endpoint accepts ids case-insensitively (a lowercase `minimax-m3` works) but echoes canonical casing, so the dynamic sync is allowlisted to the exact-cased curated pair — the still-listed M2/M2.1/M2.5 generations and the highspeed variants never route (widen the allowlist in `packages/core/src/minimax-provider.ts` to serve them). The curated map is swappable in `packages/core/src/models.ts` when MiniMax ships new ids. The image model `image-01` is **not part of that chat `/models` listing** and never enters the dynamic sync — it is served as a **curated static** through `POST /v1/images/generations` (see [Image generation](#image-generation)); chat completions cannot serve it.

M3 is a **thinking model with a twist**: MiniMax sends **no `reasoning_content` field** — the reasoning arrives INLINE in the content, wrapped in a leading `<think>…</think>` block. The adapter splits it back out: streaming reasoning rides `reasoning_content` deltas (the kimi/hunyuan convention; tags split across chunk boundaries are handled) and non-stream content is stripped to the answer-only text. Reasoning tokens bill as output and are broken out in `usage.completion_tokens_details.reasoning_tokens` (with `prompt_tokens_details.cached_tokens` on the input side). **Reasoning shares the `max_tokens` budget** — live: a 64-token cap came back `finish_reason: "length"` with all 64 tokens spent on reasoning and an empty answer, so budget ≥4096 for anything real (the integration cases use 4096 and 16384).

## Image generation

MiniMax serves image generation over its dedicated endpoint, `POST https://api.minimax.io/v1/image_generation` — model `image-01` — with the same `MINIMAX_API_KEY` Bearer key and `api.minimax.io` base as chat completions. Note the endpoint difference vs chat: MiniMax did **not** adopt OpenAI's `/v1/images/generations` path — `/v1/image_generation` (singular) is MiniMax's own. On Miaw Token the surface is still `POST /v1/images/generations` (the OpenAI images shape), and its `model` field takes the curated static `minimax/image-01` or the `image-fast-mm` alias — or, since 2026-10-12, the Token Plan twin `minimax-token-plan/image-01` (identical protocol under the Subscription Key; see below).

The adapter translates the OpenAI-shaped body onto MiniMax's params (an unsupportable value is an honest 400 `invalid_request`, never a silent default — live-verified 2026-10-10 through the gateway + direct probes on our key):

| Gateway param | Upstream | Rule |
| --- | --- | --- |
| `model` | `model` | `image-01` (static + alias) |
| `prompt` | `prompt` | verbatim; ceiling 1500 characters (live: a 1700-char prompt → in-band `2013` "prompt length must be less than 1500") |
| `n` | `n` | verbatim when set (documented 1–9; live: `n:2` returned the full 2-image set); the data list may come back shorter — mapped verbatim, never padded |
| `size` `"WxH"` | `aspect_ratio` | nearest ratio of the 8-value set (1:1, 16:9, 4:3, 3:2, 2:3, 3:4, 9:16, 21:9 — documented pixel sizes 1024×1024, 1280×720, 1152×864, 1248×832, 832×1248, 864×1152, 720×1280, 1344×576); omitted → upstream default 1:1; malformed → honest 400 `invalid_request` naming the set |
| `response_format` | `response_format` | gateway `b64_json` → upstream `base64`; gateway `url` → upstream `url` (documented 24-hour expiry); upstream default when omitted is `url` — the gateway always sends an explicit value, so that default never leaks through |
| `quality` | — | honest 400 `invalid_request` (image-01 has no quality knob) |
| `output_format` | `output_format` | forwarded verbatim; live-verified **accepted-and-ignored** (requested `png`, got JPEG — same tolerance as xAI at 1k and OpenRouter's nano-banana) |

Worked snaps: `1024x1024`→`1:1` (1024×1024) · `1920x1080`→`16:9` (1280×720) · `1152x864`→`4:3` · `1248x832`→`3:2` · `720x1280`→`9:16` · `2560x1080`→`21:9` (1344×576).

The reply arrives in MiniMax's own envelope and the gateway maps it onto the OpenAI images shape: the `data.image_base64` (base64 mode) / `data.image_urls` (url mode) lists become `data[].b64_json` / `data[].url`, and `created` is always synthesized locally (MiniMax never sends one). The envelope's `id` trace, `metadata.success_count`/`failed_count` (counts may arrive as strings; `failed_count` counts content-safety-blocked images), and `base_resp` have no gateway fields — documented only here.

Errors follow the chat connector's verbatim rule: a non-OK HTTP body is surfaced verbatim, and MiniMax's in-band failures — HTTP 200 with `base_resp.status_code ≠ 0` — throw the same way, in the `Minimax image generation failed (<code>): …` shape. Live 2026-10-10: the image endpoint leans heavily on the in-band channel — a **bad key arrives as HTTP 200 + `base_resp 1004`** (not the chat endpoint's 401), and bogus model ids and over-ceiling prompts both report as `2013`. The documented codes:

| Code | Meaning |
| --- | --- |
| `0` | success |
| `1002` | rate limit |
| `1004` | auth failed |
| `1008` | insufficient balance |
| `1026` | sensitive content in prompt |
| `2013` | invalid parameters |
| `2049` | invalid key |

Billing: **$0.0035 per image** per MiniMax's pricing page — image generation bills per image, not per token, against the **PAYG balance**. **Token Plan twin (live 2026-10-12):** the Subscription Key is accepted by the same endpoint (re-verified: HTTP 200 + real image through the gateway, 200/17 s), and the token-plan `remains` meter shows **0 usage / 99 % left on BOTH the 5-hour and weekly windows after two image turns** — image generation draws on **neither** plan quota window. Attribution to the PAYG balance vs anything else stays console-only (the `GET /v1/account/balance` API exists and rejects ordinary API keys with an admin-key `permission_error`); the working assumption is images bill the PAYG balance even under the Subscription Key, so keep credits topped up for image traffic on the token-plan connector. Latency runs ~17–23s per request (1- and 2-image probes alike).

Try it through the gateway (the gateway default is `b64_json`; decode the returned base64 into a file):

```bash
curl http://127.0.0.1:3000/v1/images/generations \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "minimax/image-01",
    "prompt": "a watercolor cat napping in a sunlit window",
    "size": "1920x1080"
  }' | jq -r '.data[0].b64_json' | base64 --decode > image.jpg
```

Notes and quirks (live-verified 2026-10-10 unless stated):

- **`quality` is an honest 400** `invalid_request` — image-01 has no quality knob, so the gateway refuses rather than forward a dead parameter.
- **Malformed `size` is an honest 400** `invalid_request` naming the supported aspect-ratio set — never a silent default.
- **Short-data mapping is verbatim** — if upstream returns fewer images than `n`, `data[]` carries what arrived; never padded, never an error.
- **Prompt ceiling 1500 characters** — live: 1700 chars → in-band `2013` "prompt length must be less than 1500".
- **url-mode URLs are publicly fetchable** — live: the returned `hailuo-image-algeng-data-us.oss-us-east-1.aliyuncs.com` (Alibaba OSS) URL answered plain curl 200 with no auth; documented expiry 24 hours.
- **Upstream default response mode is `url`** when `response_format` is omitted — the gateway always sends an explicit format, so this only matters on direct API calls.
- **Auth failures arrive in-band** — a bad key on `/v1/image_generation` is HTTP 200 + `base_resp 1004` "login fail…", NOT the chat endpoint's 401; the in-band mapping handles it the same either way.
- **Bogus model ids arrive in-band too** — `2013` "invalid params, unsupported model: `<id>`" on HTTP 200.
- **Moderation is lenient on the probe classes tried** — mild-nude and celebrity-likeness prompts both generated without a `1026`; the code exists in the docs but was not observed live. Do not rely on upstream moderation.
- **`id`, `metadata`, and `base_resp` are dropped** — no gateway fields; documented only here.
- Image **editing** now ships — see [Image editing](#image-editing); the generation endpoint's `subject_reference` lane is the edit surface.
- **`image-01-live`** exists in MiniMax's upstream model enum, live-confirmed working on our key, and stays un-curated — `image-01` is the curated production id.

Chat completions cannot serve `image-01` — the id never enters the dynamic sync — so this images endpoint is its only surface on Miaw Token.

## Image editing

MiniMax serves identity-preserving image editing on the **same endpoint as generation** — `POST https://api.minimax.io/v1/image_generation`, model `image-01` — by adding `subject_reference: [{type: "character", image_file: <reference>}]` to the generation body (exactly ONE reference). On Miaw Token the surface is `POST /v1/images/edits` (the OpenAI images-edit shape), and its `model` field takes the same `minimax/image-01` static, the `image-fast-mm` alias, or the `minimax-token-plan/image-01` twin (the Subscription Key is accepted on the edit lane exactly as on generation — live round-trip 2026-10-13, 22.4s).

The adapter translates the OpenAI-shaped body onto MiniMax's edit params (live-verified 2026-10-13 through the gateway + direct probes on our key; an unsupportable value is an honest 400 `invalid_request` before any upstream call, never a silent default):

| Gateway param | Upstream | Rule |
| --- | --- | --- |
| `model` | `model` | `image-01` (static + alias + token-plan twin, same as generation) |
| `prompt` | `prompt` | verbatim — describes the NEW scene for the reference subject (same 1500-char ceiling as generation) |
| `image` (string or 1-element array) | `subject_reference[0].image_file` | the single reference, as a **data-URL or public `http(s)://` URL**: bare base64 is auto-wrapped as `data:<sniffed-mime>;base64,…` with the mime sniffed from the leading base64 magic bytes (png / jpeg / gif / webp; png fallback); an existing `data:` URL or `http(s)://` URL rides verbatim |
| `image` (array) | — | **exactly one reference**: an empty array or an array longer than 1 is an honest 400 `invalid_request` naming the exactly-1 limit |
| `mask` | — | honest 400 `invalid_request` — no mask surface upstream; edits are identity-preserving subject_reference i2i, not region inpainting |
| `quality` | — | honest 400 `invalid_request` (image-01 has no quality knob) |
| `size` `"WxH"` | `aspect_ratio` | the identical 8-value translation and snapping as generation (see [Image generation](#image-generation)); omitted → upstream default 1:1; malformed → honest 400 `invalid_request` (the message says `Minimax image editing`) |
| `n` / `response_format` / `output_format` | same fields | generation semantics: `n` forwarded when set (1–9); `b64_json` → upstream `base64`, `url` → `url` (the gateway defaults to explicit `b64_json`); `output_format` forwarded verbatim (accepted-and-ignored upstream, same as generation) |

The reply and the error channel are generation's exactly: the same envelope → OpenAI-images mapping (`data.image_base64`/`data.image_urls` → `data[].b64_json`/`url`, `created` synthesized locally), non-OK bodies surfaced verbatim, and in-band failures — HTTP 200 with `base_resp.status_code ≠ 0` — throwing `Minimax image editing failed (<code>): …`.

**What "edit" means here:** character-consistency i2i, not compositing and not inpainting. The single reference image supplies a SUBJECT (a character — `type: "character"` is the only documented reference type) whose identity the new render preserves while the prompt re-imagines everything else — scene, pose, clothing over the identity markers, background. Vision-verified live (2026-10-13): the same orange tabby (eye color, nose color, forehead "M", blue knitted scarf all carried) moved from a red armchair to an autumn park bench, and — under the token-plan key — into an astronaut helmet in space. One fidelity caveat observed on both probes (and independently disclosed by MiniMax's own web agent): **facial identity and coloring carry strongly, but coat texture can drift** (a long-haired reference rendered medium-haired) — describe the coat in the prompt when it matters. There is no pixel-exact guarantee for unedited regions and no mask; multiple subjects need multiple requests, one reference each.

**Reference-input dialect** (step-0 live probes, 2026-10-13):

- `image_file` accepts a **data-URL** (`data:image/jpeg;base64,…`) directly — real i2i output, vision-verified identity preservation. It also accepts public `http(s)://` URLs (the R2 generation-round probe; the OSS URLs MiniMax itself returns work as references for chained edits).
- **Raw base64 is NOT parsed as base64** — treated as a URL and rejected in-band: `1000 "disallowed image url: localhost or private address not allowed"`. The adapter's data-URL wrapping exists precisely because of this; gateway callers never see it.
- **Exactly one reference upstream** — two entries answer in-band `2013 "invalid params, image_reference must be one"` (note the upstream error names the field `image_reference`, not `subject_reference`). The gateway refuses >1 pre-flight with the same limit named, so the honest 400 arrives before any billing.
- **Reference bytes are decoded and validated** — junk behind a data-URL answers in-band `2013 "invalid params, the image format is not supported"`.
- A `file-`-prefixed string is an honest 400 — this gateway wires base64 data, `data:` URLs, and public `http(s)://` URLs only (MiniMax has no Files-API lane on this endpoint).

**Pricing:** edits bill on the same single line item as generation — **$0.0035 per image** on the pricing page, which does not break out i2i separately; attribution stays console-only (the balance API rejects ordinary keys). Latency ~20–22s per edit turn (both keys).

Try it through the gateway — feed the image generated above back as the reference (bare base64 is wrapped for you; the gateway default is `b64_json`, decode the returned base64 into a file):

```bash
curl http://127.0.0.1:3000/v1/images/edits \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d "$(jq -n --rawfile image image.jpg \
    '{
      "model": "minimax/image-01",
      "prompt": "the same cat, now sitting on a wooden park bench in an autumn park with golden falling leaves",
      "image": ($image | @base64)
    }')" \
  | jq -r '.data[0].b64_json' | base64 --decode > edited.jpg
```

Verified quirks (live 2026-10-13 unless stated):

- **`mask` is an honest 400** `invalid_request`: identity-preserving i2i has no region mask — state the change in the prompt instead (live-verified envelope).
- **`quality` is an honest 400** `invalid_request`: same as generation — image-01 has no quality knob.
- **Two references is an honest 400** naming the exactly-1 limit and quoting upstream's own `"image_reference must be one"`; an empty array is the same honest 400 on the other side.
- **Blank reference is an honest 400** (`Invalid image reference for Minimax image editing …`).
- **`created` is synthesized locally** — same as generation; upstream sends none.
- **url mode URLs are publicly fetchable** — the edit lane returns the same publicly-curlable 24h Alibaba OSS URLs as generation (live: plain curl 200, 325 KB JPEG).
- **`n` follows generation semantics** (1–9, forwarded verbatim) — hermetic coverage; not re-probed live this round.

## Audio (TTS)

MiniMax serves text-to-audio on `POST https://api.minimax.io/v1/t2a_v2` — its own dialect, no ASR anywhere (`/v1/audio/transcriptions` live-404s; `/models` carries no speech ids). Both the PAYG key and the Token Plan Subscription Key work (live-verified 2026-10-26 — the image-twin precedent), and TTS turns draw on **neither token-plan quota window** (`current_interval_usage_count: 0` / weekly 0 right after a twin synthesis — attribution is console-only, same as images).

Statics: `minimax/speech-2.8-hd` + `minimax/speech-2.8-turbo` (and the `minimax-token-plan/` twins). The t2a_v2 model enum accepts the documented 8-id set (speech-2.8-hd/turbo, 2.6-hd/turbo, 02-hd/turbo, 01-hd/turbo — 2.8/2.6/02 probed live); curated to the newest 2.8 generation.

Param translation (live-verified 2026-10-26):

| Gateway param | Upstream | Rule |
| --- | --- | --- |
| `input` | `text` | verbatim |
| `voice` | `voice_setting.voice_id` | **required upstream** (model+text alone → in-band 2013 `"invalid params, empty field"`); verbatim against the system-voice catalog; the gateway's campaign default `alloy` maps to `English_expressive_narrator` (verified English system voice; `male-qn-qingse` verified for zh) |
| `response_format` | `audio_setting.format` | `mp3` (default) / `wav` / `pcm` / `flac` / `opus` — the OpenAI-common subset of t2a_v2's enum (its `pcmu_raw`/`pcmu_wav` stay un-wired; `aac` honest-400). Live pins: mp3 = **ID3v2.4 + MPEG III 96 kbps 32 kHz mono** (43.2 KB for 34 chars, 2.9 s) |
| `speed` | `voice_setting.speed` | [0.5, 2.0] per the API reference; **upstream clamps out-of-range silently** (speed 5.0 synthesized fine — live-pinned, the `service_tier` clamp precedent), so the gateway honest-400s outside the range instead of forwarding a dead value |
| `instructions` | — | honest 400 — no knob; delivery is baked into the voice_id |

The response carries the audio as **hex** in `data.audio` (hex, not base64) — unwrapped to raw bytes provider-side. `extra_info` is the meter of record: `usage_characters` (billable chars; 34 for a 34-char sentence), `audio_length` ms, `audio_sample_rate` 32000, `bitrate` 128000, `audio_format`, `audio_channel`; plus `usage_voice_count` in the API docs (a voice is charged on first use — watch the console). The gateway drops `extra_info`/`trace_id` (no fields for them). Errors ride `base_resp` **in-band on HTTP 200** (the chat-envelope convention): non-zero `status_code` surfaces verbatim — live-pinned codes: 2013 param-missing (`"invalid params, empty field"`), **2054 bogus voice (`"voice id not exist"`)**; 1026 sensitive-content and 1004 auth ride the same channel from the chat lane. `output_format: "url"` exists upstream (public OSS URLs, the image lane's 24h aliyuncs bucket) — the gateway always uses the default hex mode, so nothing extra to expire. One layering note: the gateway's OpenAI-mirrored route schema rejects `speed` > 4 before the provider (so 5.0 answers the route 400); in-range-but-out-of-t2a_v2 values (e.g. 3.0) hit the provider's honest 0.5–2.0 400.

Non-goals: streaming (hex PCM chunks), `t2a_pro`, async long-TTS, voice cloning/design, timbre weights, emotion steering via `emotion`/`voice_speed`-style extra keys.

Try it through the gateway:

```bash
curl http://127.0.0.1:3000/v1/audio/speech \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "minimax/speech-2.8-hd",
    "input": "Hello from the MiniMax audio lane.",
    "voice": "English_expressive_narrator",
    "response_format": "mp3"
  }' -o minimax.mp3
```

## Local Integration Test

**All MiniMax surfaces below were crosschecked live with a funded key on 2026-10-02:** `GET /v1/models` (the 8-id capitalized catalog; the allowlist carves out exactly the curated pair), `/v1/chat/completions` non-stream on MiniMax-M3 (model echo, `<think>` block inside the message content, usage with `completion_tokens_details.reasoning_tokens` + `prompt_tokens_details.cached_tokens`, `service_tier`, and MiniMax's legacy `base_resp: {status_code: 0}` envelope), SSE on MiniMax-M3 (role frame → content deltas carrying the `<think>` block → trailing **choices-empty usage chunk** with `usage: null` on the content chunks → **stream ends without `data: [DONE]`**; chunking is coarse — the whole think block and answer arrive in a few large deltas), the bad-key 401 body, the `MIAW_INTEGRATION=1` cases (generate 2.3s + stream + the identity crosscheck: echo `MiniMax-M3`, self-report "created by MiniMax, MiniMax-M3 model family"), the playground Test action ("✓ works · 3.3 s"), and a real streamed chat round-trip through the web UI (2.3s, clean answer — the `<think>` splitter keeps reasoning out of the answer text) plus the gateway's non-stream and `/v1/messages` (Anthropic translation) paths. The image surface was live-verified 2026-10-10 (see [Image generation](#image-generation)): happy-path b64 decode at the 1:1 default and every probed aspect snap (1280×720, 720×1280, 1152×864), url mode + anonymous public fetch, `n:2` full set, alias routing, both honest-400 envelopes, the in-band `2013`/`1004` error paths, and the 1500-char prompt ceiling. The image-edit surface was live-verified 2026-10-13 (see [Image editing](#image-editing)): generation regression green, single-reference b64 edit with identity preservation vision-verified (same cat, same scarf, edited scene), url mode + anonymous public fetch, the token-plan twin round-trip (Subscription Key accepted on the edit lane), and the two-reference/mask/quality honest-400 envelopes. If a page here 404s after editing guides, rebuild the site (`npm run docs:site`) — the gateway serves the built dist.

The integration suite carries a generate + stream case on `minimax/MiniMax-M3` plus an identity crosscheck; both run only with `MIAW_INTEGRATION=1` and a funded key in `.env`:

```bash
MIAW_INTEGRATION=1 npx vitest run packages/server/src/library-integration.test.ts
```

List models through the gateway:

```bash
curl http://127.0.0.1:3000/v1/models \
  -H "Authorization: Bearer dev-local-key"
```

Expected: the response includes the curated `minimax/MiniMax-M3` and `minimax/MiniMax-M2.7` ids.

Call the OpenAI-compatible endpoint:

```bash
curl http://127.0.0.1:3000/v1/chat/completions \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "minimax/MiniMax-M3",
    "max_tokens": 4096,
    "messages": [{ "role": "user", "content": "Reply with exactly: miaw minimax ok" }]
  }'
```

Expected: HTTP 200, the reply contains the model answer, and `model` echoes the upstream `MiniMax-M3` id. Remember the call bills your MiniMax account.

Both `/v1/chat/completions` (OpenAI clients) and `/v1/messages` (Anthropic clients, served **natively** from MiniMax's `/anthropic` endpoint) work:

```bash
ANTHROPIC_BASE_URL=http://127.0.0.1:3000 \
ANTHROPIC_API_KEY=dev-local-key \
claude -p "hello" --model minimax/MiniMax-M3
```

## Tradeoffs

- **No key-status surface**: the MiniMax API has no credit/usage endpoint wired here, so the playground's Test action shows the chat result only.
- M3 **thinks by default and inline**: MiniMax exposes **no `reasoning_content` field** — reasoning arrives wrapped in `<think>…</think>` inside the content. The adapter splits it out (stream → `reasoning_content` deltas, non-stream → answer-only content); reasoning tokens bill as output and are broken out in `completion_tokens_details.reasoning_tokens`.
- **Reasoning shares `max_tokens`**: a budget smaller than the thinking need returns `finish_reason: "length"` with an empty answer (live-verified at a 64 cap). Keep budgets ≥4096; **thinking latency scales with the budget** (hunyuan precedent — a 16384 budget can run minutes; the integration cases use 4096 with a 300s envelope).
- Streaming usage is requested via `stream_options: { include_usage: true }` from the first call. **Live-verified 2026-10-02:** usage rides ONLY the trailing choices-empty chunk (content chunks carry `usage: null` — no inline copy, unlike Moonshot), and the stream ends **without `data: [DONE]`**, so the closing chunk is emitted after the stream ends.
- Streams arrive in **coarse chunks** (whole reasoning + answer in a few large deltas, ~2-3s for trivial prompts at a 4096 budget) — don't expect token-by-token latency.
- **Tiered M3 pricing is passed through untouched** — no client-side tiering, no cost estimation. Document your cumulative-input tier before large runs.
- Upstream responses carry MiniMax's legacy `base_resp: {status_code, status_msg}` envelope plus `service_tier`/sensitivity fields — ignored; errors are surfaced verbatim: `Minimax request failed (<status>): <body>`.
- Tool calls are forwarded since the 2026-10-08 tools round (live-verified on MiniMax-M3 over `/anthropic`; upstream quirk: the `/anthropic` responses omit `stop_sequence` — tolerated, the gateway's mapping never reads it). `service_tier` forwards on `/v1/chat/completions` since the 2026-10-09 params round (both `minimax` and `minimax-token-plan`; live-verified 2026-10-09 on both keys — `service_tier: "priority"` → 200 and the response echoes `"service_tier": "priority"`). Two upstream realities to know: the response's echoed `service_tier` is **not** returned through the gateway (no mapping — read it only in MiniMax's own console/billing), and **unknown values are silently served as `standard`** — a probed `"bogus-tier"` answered 200 with `"service_tier": "standard"` and `base_resp 0`, no error — so a typo costs nothing but quietly loses the priority lane. Other chat-endpoint extras remain un-forwarded; a per-call effort/quality parameter would be the natural follow-up.
- **The Anthropic-compatible endpoint is wired natively** (live 2026-10-05): `/v1/messages` POSTs to `https://api.minimax.io/anthropic/v1/messages` with Bearer auth — the zai-subscription pattern. Everything crosschecked live: capitalized native ids pass through (`MiniMax-M3`/`MiniMax-M2.7` echoed verbatim); the upstream maps claude-* names to **MiniMax-M3** (echoed as the native id); the surface has **its own model list** (`GET /anthropic/v1/models` — the 8 capitalized ids incl. highspeed variants) and **prompt caching on by default** (a 15-token prompt reported `cache_read_input_tokens: 155`; the gateway sums cache fields into input tokens); thinking arrives as proper Anthropic `thinking` blocks with `signature` — **no inline `<think>` on this surface**, unlike the chat endpoint; streaming passes the vendor lifecycle through verbatim (ping first, `signature_delta` events, `message_delta` with `output_tokens_details.thinking_tokens`) — flushed incrementally, with in-band `event: error` frames for mid-stream failures; a bad key answers `401 {"type":"error","error":{"type":"authentication_error","message":"login fail: Please carry the API secret key in the 'X-Api-Key' field of the request header"},…}` (note: the message recommends `X-Api-Key`, but Bearer works), surfaced verbatim. Tools fully work end to end (live tool-use round trip through the gateway, 2026-10-08). `MINIMAX_ANTHROPIC_BASE_URL` overrides the derived `<MINIMAX_BASE_URL>/anthropic` default.
- **Remaining follow-up surfaces**: a **Responses endpoint** on the OpenAI-compatible base (documented, not wired). The **Token Plan subscription** ($22/$55/$132 per month, 5-hour rolling + weekly windows) shipped as the separate `minimax-token-plan` connector (section above). The web bridge (`agent.minimax.io`) shipped separately as `minimax-web`.

## Common Failures

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `Provider unavailable: minimax` or model not found | `ENABLE_MINIMAX_PROVIDER` is `false`. | Set `ENABLE_MINIMAX_PROVIDER=true` (or remove the opt-out) and restart. |
| 401 `missing_provider_credentials` | `MINIMAX_API_KEY` is unset or empty. | Set it to a PAYG API Key from [platform.minimax.io](https://platform.minimax.io). |
| Key rejected with an auth error (live-verified body) | A **Subscription Key** (Token Plan seat key) was pasted instead of the API Key, or the key is invalid/revoked. | Copy the **API Key** from the user center (not Billing → Token Plan); create a fresh key if revoked. The upstream body is surfaced verbatim: `Minimax request failed (401): {"type":"error","error":{"type":"authorized_error","message":"login fail: Please carry the API secret key in the 'Authorization' field of the request header (1004)","http_code":"401"},"request_id":…}` — note `http_code` is a **string** inside the body and the envelope is MiniMax's own, not OpenAI's. |
| 402 / insufficient balance | Account balance spent. | Top up on the MiniMax billing page. |
| `Minimax request failed (4xx): <body>` | Upstream rejected the request — the body is surfaced verbatim. | Read the body; it names the failing field (usually model id or key). |
| 200 but empty/truncated content | `max_tokens` smaller than the thinking need — reasoning ate the whole budget (live: a 64 cap returns `finish_reason: "length"` with an empty answer). | Raise `max_tokens` (the integration cases use 4096–16384). |
| 400 `invalid_request` "Minimax image generation does not support the "quality" parameter" | image-01 has no quality knob. | Drop `quality`; express size as `WxH` (translated to aspect_ratio). |
| 400 `invalid_request` "Minimax image editing does not support the "mask" parameter" | Edits are identity-preserving subject_reference i2i — no region mask upstream. | State the change in the prompt; drop `mask`. |
| 400 `invalid_request` "Too many image references for Minimax image editing" | `/v1/images/edits` takes exactly ONE reference (upstream: "image_reference must be one"). | Send one reference per edit request. |
| `Minimax image editing failed (1000): disallowed image url…` | A direct API call passed something `image_file` read as a private/localhost URL (raw base64 is treated as a URL upstream). | Through the gateway bare base64 is wrapped for you; on direct calls pass a `data:` URL or a public `http(s)://` URL. |
| 400 `invalid_request` "Invalid size "…" — expected "WxH"" | Malformed `size` on `/v1/images/generations`. | Use `WxH` e.g. `1024x1024`, `1920x1080`. |
| `Minimax image generation failed (1026): Sensitive content…` | Prompt tripped content moderation (in-band `base_resp` code). | Rephrase the prompt. |
| `Minimax image generation failed (1008)` | PAYG balance insufficient — image generation bills per image, not tokens. | Top up the PAYG balance (Token Plan seats do not cover images). |
| `Minimax image generation failed (2013)` | Upstream rejected a parameter (e.g. prompt over the 1500-char ceiling). | Read the status_msg; shorten the prompt / fix the field. |
| `Minimax image generation failed (4xx): <body>` | Upstream rejected the request — body surfaced verbatim. | Read the body; it names the failing field. |
| Fewer images than `n` in `data[]` | Upstream may return fewer than requested (content-safety blocks count as `metadata.failed_count`). | Known quirk — `data[]` is what was returned; retry or lower `n`. |

## Automated Coverage

MiniMax provider behavior is covered by unit tests:

- [packages/core/src/minimax-provider.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/minimax-provider.test.ts)
- [packages/ai/src/catalog.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/catalog.test.ts)
- [packages/ai/src/completeness.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/completeness.test.ts)

Run:

```bash
npm test
npm run typecheck
```
