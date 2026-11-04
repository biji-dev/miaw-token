# Z.AI API Provider Guide (`zai` provider)

This guide explains how to serve Z.AI's paid image models through miaw-token — the **Z.AI PAYG open platform** at `api.z.ai`, keyed with a console API key (`ZAI_API_KEY`, `Authorization: Bearer`), billed per image against the account balance.

This is an **image-only connector**: it serves `POST /v1/images/generations` only — upstream `POST api.z.ai/api/paas/v4/images/generations`. GLM chat does NOT route here — that lives on the [Z.AI GLM Coding Plan](/zai-subscription) (`zai-subscription`) and the [Z.AI web bridge](/zai-web) (`zai-web`). There is no `listModels` either — upstream `/api/paas/v4/models` lists only the chat fleet (`glm-4.5`…`glm-5.3`), so the curated statics below are the whole catalog.

This is a local, single-user path. Do not expose it as a hosted or multi-user SaaS gateway.

## Three Z.AI credentials

Z.AI issues three different credentials, and miaw-token gives each one its own connector — keep them straight:

| Connector | Credential | Env var | What it powers |
| --- | --- | --- | --- |
| `zai` (this guide) | PAYG open-platform API key from the [Z.AI console](https://z.ai/manage-apikey/apikey-list) | `ZAI_API_KEY` | Image generation on `api.z.ai` — billed per image against the account balance |
| `zai-subscription` | GLM Coding Plan key | `ZAI_SUBSCRIPTION_API_KEY` | GLM chat over the Coding-Plan endpoints (OpenAI + Anthropic protocols) |
| `zai-web` | Logged-in chat.z.ai session bearer | `ZAI_TOKEN` (env or `.zai-web-token.env`; the sidecar's own `ZAI_WEB_API_KEY` is its `AUTH_TOKEN` password, not a Z.AI key) | The free image.z.ai "Z-Image" bridge + sidecar GLM chat |

## Important Boundary

Miaw Token only reads the API key you put in `ZAI_API_KEY`. It does not read your Z.AI account, console session, or billing page for this provider.

Requests are forwarded to the official endpoint:

- Image generations: `POST https://api.z.ai/api/paas/v4/images/generations` (default)

They authenticate with `Authorization: Bearer <ZAI_API_KEY>` — the PAYG open-platform key, **not** the Coding-Plan key. Nothing else is attached — the request body is exactly `{model, prompt, size?, quality?}`. `n` and `response_format` are never sent upstream (both are silently ignored there — `n` is served by sequential calls, and the URL-vs-base64 choice is the gateway's own download step).

## Keys and billing

Z.AI issues open-platform API keys from [z.ai/manage-apikey/apikey-list](https://z.ai/manage-apikey/apikey-list) (the same console that holds Coding Plan keys — create a separate key entry for PAYG use).

**Billing / balance:** image generation is pay-as-you-go against the account balance — **the balance must be positive**. An unfunded account answers every call with HTTP 429, code `1113` "Insufficient balance or no resource package. Please recharge." — rejected before any generation work (this connector's round was briefly parked on exactly that until the console top-up). Per-image pricing is doc-sourced from [docs.z.ai](https://docs.z.ai) (see the pricing note in [Image generation](#image-generation) below); there is no free tier on this platform — the free Z.AI image path is the [zai-web bridge](/zai-web).

## Setup

Quick path — the interactive helper explains the steps, opens the Z.AI console, and writes the pasted key:

```bash
npm run setup zai-api
```

Manual setup: create an API key in the Z.AI console, top up the account balance, and paste the key into `.env`:

```bash
ZAI_API_KEY=your-zai-payg-key
ENABLE_ZAI_PROVIDER=true
```

`ENABLE_ZAI_PROVIDER` is default-on — set it to `false` to disable the provider. Optional base-URL override:

```bash
# default (leave unset): https://api.z.ai
ZAI_API_BASE_URL=
```

Start Miaw Token:

```bash
npm run dev
```

To connect third-party clients to this provider through Miaw Token, see [THIRD-PARTY-CLIENTS.md](THIRD-PARTY-CLIENTS.md).

## Models

The curated static set is the catalog (no dynamic sync: the upstream `/models` endpoint lists the chat fleet, so there is nothing image/audio-side to sync — `glm-asr-2512` is likewise absent from `/models`):

| Catalog id | Upstream model | Kind | Role | Price |
| --- | --- | --- | --- | --- |
| `zai/glm-image` (+ alias `image-fast-zai`) | `glm-image` | image | workhorse — real quality knob | $0.015/image (doc-sourced, flat) |
| `zai/cogview-4-250304` | `cogview-4-250304` | image | budget tier — no quality knob | $0.01/image (doc-sourced) |
| `zai/glm-asr-2512` | `glm-asr-2512` | audio | ASR (2026-10-27, audio Phase 2) | upstream meter (CER 0.0717) |

The `zai/` id prefix is shared with the `zai-subscription` chat statics (`zai/glm-5.3`, …) — ids are unique, the prefix is not the provider.

## Image generation

Z.AI serves image generation on `POST https://api.z.ai/api/paas/v4/images/generations` — same `ZAI_API_KEY`, Bearer header. On Miaw Token the surface is `POST /v1/images/generations` (the OpenAI images shape), and its `model` field takes one of the curated statics above or the `image-fast-zai` alias.

The adapter validates and forwards the OpenAI-shaped body (an unsupportable value is an honest 400 `invalid_request`, never a silent default):

| Gateway param | Upstream | Rule |
| --- | --- | --- |
| `model` | `model` | the two curated statics / the `image-fast-zai` alias |
| `prompt` | `prompt` | forwarded verbatim |
| `size` `"WxH"` | `size` | snaps to the model's 7-value preset table — an exact match wins, everything else log-space-snaps to the nearest preset. glm-image: `1280x1280, 1568x1056, 1056x1568, 1472x1088, 1088x1472, 1728x960, 960x1728` (default when `size` is omitted: 1280x1280); cogview-4-250304: `1024x1024, 768x1344, 864x1152, 1344x768, 1152x864, 1440x720, 720x1440` (default 1024x1024) — both tables live spot-verified exact. NOTE: upstream actually accepts any validator-legal size (per-side 512–2880px, a multiple of 32, ≤2²² px total — the live 400 message; the docs guide page's 512–2048 is STALE) and delivers custom sizes exactly (1472x1472 live-proven) — the gateway deliberately snaps to the curated presets anyway (deterministic catalog; decision stands). Malformed size → honest 400 naming the `"WxH"` form and the tables |
| `quality` | `quality` | **the first connector where this parameter is REAL**: on `glm-image`, `hd` and `standard` forward verbatim (upstream validates — anything else answers 400 code 1214 "The current quality value is not supported"); any other value → honest 400 naming the two. On `cogview-4-250304` → honest 400 always (upstream silently ACCEPTS quality there — live 200 — the adapter is the honest layer). Omitted → the field is omitted upstream (the docs default is `hd`). No documented price difference ($0.015 flat) |
| `response_format` | — (never sent) | both modes honored gateway-side: `url` returns the upstream URL as-is — PUBLIC (bare curl → 200, no auth) and 30-day (doc-sourced) on `mfile.z.ai`; `b64_json` (the default) downloads server-side and inlines base64. ⚠ the mfile store is **eventually consistent** — the URL is issued before the bytes land, so a fetch in the first ~4s can 404 `{"RetCode":-148654,"ErrMsg":"file not exist"}` (live-measured: t+0 404, t+4 200); the gateway's b64 download retries through this window automatically, but a client in `url` mode should retry that 404 itself. Further URL quirks: the `.png` extension AND the `content-type: image/png` header LIE — the bytes are ALWAYS JPEG (live: every model/size); filenames carry `_watermark` — Z.AI watermarks every output |
| `output_format` | — | `jpeg` (or omitted) only, honest 400 otherwise — the upstream has no output_format parameter and the bytes are always JPEG |
| `n` | — (never sent) | sequential server-side calls, cap 4; partial failures return what succeeded, never padded. ⚠ upstream IGNORES `n` entirely — even `n: 0` generates one BILLED image (live) — the adapter guards the count itself and loops |

**Response normalization:** the upstream envelope is `{created, data: [{url}], id, request_id}` — `created` is an epoch number and passes through (synthesized locally if absent); `id`/`request_id` (identical strings) are dropped; a `content_filter` block may ride the envelope (doc-sourced) — informational only, not surfaced. There are no usage/pricing fields — billing is console-side.

**Observed latency** (live 2026-10-11): 7.5–90s per image (glm-image 37–90s, cogview-4-250304 7.5–26s; the docs' "hd ~20s / standard 5-10s" is STALE — a standard run measured 54s). Budget client timeouts ≥120s.

**Pricing** (doc-sourced: [docs.z.ai guides/image/glm-image](https://docs.z.ai/guides/image/glm-image) + [guides/image/cogview-4](https://docs.z.ai/guides/image/cogview-4)): glm-image **$0.015/image flat**, cogview-4-250304 **$0.01/image** — no quality-tier difference documented.

Try it through the gateway (the gateway default is `b64_json`; decode the returned base64 into a file — note the `.jpg` extension: the bytes are always JPEG even though upstream filenames say `.png`):

```bash
curl http://127.0.0.1:3000/v1/images/generations \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "zai/glm-image",
    "prompt": "a red cube on white background",
    "size": "1280x1280",
    "quality": "standard"
  }' | jq -r '.data[0].b64_json' | base64 --decode > image.jpg
```

`"response_format": "url"` returns the 30-day public `mfile.z.ai` URL instead — fetchable by any client with no auth.

Chat completions cannot serve the image ids — the connector has no chat methods at all (the images endpoint is the only wired surface), so this images endpoint is their only surface on Miaw Token.

## Speech (ASR)

Audio on Z.AI is **ASR only** — no hosted TTS endpoint exists on api.z.ai (GLM-TTS is open-weights on HF; audio.z.ai is the community site — do not wait for it). `glm-asr-2512` serves on `POST https://api.z.ai/api/paas/v4/audio/transcriptions` — same base + PAYG `ZAI_API_KEY` as the image lane (audio Phase 2, roadmap spec #9; live-pinned on the funded key 2026-10-27). On Miaw Token the surface is `POST /v1/audio/transcriptions` with `model: "zai/glm-asr-2512"` — the connector's FIRST non-image capability.

Upstream dialect: multipart `{model, stream, file}` — audio **≤30s and ≤25MB** (the route's 25MB cap covers the byte ceiling; a longer clip answers the upstream's own error verbatim). Languages: Chinese (Mandarin + dialects), English (with accents), and 8 more; CER 0.0717. The gateway always sends `stream: false` (the `true` shape is SSE — non-goal). The reply is **already OpenAI-shaped**:

```json
{
  "text": "The quick brown fox jumps over the lazy dog.",
  "usage": {
    "completion_tokens": 13, "prompt_tokens": 104,
    "prompt_tokens_details": { "cached_tokens": 0 }, "total_tokens": 117
  },
  "created": 1793053602, "id": "…", "request_id": "…"
}
```

`json`/`verbose_json` pass the envelope through, `text` extracts `{text}`; `srt`/`vtt` honest-400 (no words/segments in the envelope — no timestamps); `language`/`prompt`/`temperature` honest-400 (the dialect takes exactly `{model, stream, file}`; custom dictionaries are a console-side feature). Errors share the image lane's `{"error":{code,message}}` envelope, surfaced verbatim as `Zai transcription failed (<status>): <message>`.

```bash
curl http://127.0.0.1:3000/v1/audio/transcriptions \
  -H "Authorization: Bearer dev-local-key" \
  -F model=zai/glm-asr-2512 \
  -F file=@clip.mp3
```

## Tradeoffs

- **No chat methods**: image generation (`POST /v1/images/generations`) and ASR (`POST /v1/audio/transcriptions`, the 2026-10-27 audio round) are the connector's only surfaces — no chat, no `listModels`, no dynamic sync (the curated statics are the catalog).
- **Watermarked, JPEG-only output**: every image carries Z.AI's `_watermark` and the bytes are always JPEG regardless of the `.png` URL and `image/png` content-type — no format or watermark knob to expose.
- **No edit surface**: the platform exposes no image-edit endpoint — generation only.
- **Snap-to-preset sizes**: custom validator-legal sizes (per-side 512–2880px, multiple of 32, ≤2²² px) are an upstream capability the gateway deliberately doesn't expose — `size` snaps to the curated 7-value tables for a deterministic catalog.
- **`zai/` prefix ≠ provider**: the `zai/` id prefix is shared with `zai-subscription`'s chat statics — ids are unique and exact-id resolution is unaffected.
- **Balance-gated**: an empty account balance 429s every call (code 1113) — top up at the console before using the connector.

## Common Failures

Each row: the trigger → the exact upstream envelope → what the gateway says. Every tier shares the same `{"error":{"code": <string>, "message": …}}` envelope — the code is a STRING and is never surfaced separately; errors surface verbatim in the `Zai image generation failed (<status>): <message>` shape:

| Trigger | Upstream envelope | What the gateway says |
| --- | --- | --- |
| Unfunded account | 429 `{"error":{"code":"1113","message":"Insufficient balance or no resource package. Please recharge."}}` — deterministic, rejected before any generation work | `Zai image generation failed (429): Insufficient balance or no resource package. Please recharge.` — top up at the [Z.AI console](https://z.ai/manage-apikey/apikey-list) |
| Bad key | 401 `{"error":{"code":"401","message":"token expired or incorrect"}}` | `Zai image generation failed (401): token expired or incorrect` — create a fresh key in the console, and check you used `ZAI_API_KEY` (not the Coding-Plan key) |
| Bogus model id | 400 `{"error":{"code":"1211","message":"Unknown Model, please check the model code."}}` | Surfaced verbatim through the gateway's generic upstream-error wrap — pick one of the curated statics (the catalog has exactly two) |
| Invalid size (defense-in-depth; the adapter snaps first) | 400 code `1214` — "The width and height of size must be between 512px and 2880px, be a multiple of 32, and the maximum number of pixels must not exceed 2^22px" | Surfaced verbatim — note the validator's real range is 512–2880 (the docs guide page's 512–2048 is stale) |
| Unsupported quality on `glm-image` | 400 code `1214` "The current quality value is not supported" | The adapter's own honest 400 pre-empts it (naming `hd`/`standard`) — only hand-built bodies reach the upstream one |
| `url`-mode fetch inside the propagation window | 404 `{"RetCode":-148654, "ErrMsg":"file not exist"}` from `mfile.z.ai` for ~4s after generation (live-measured t+0 404 / t+4 200) | Not a gateway error — the URL is real and public; retry the fetch after a few seconds. The b64 lane never surfaces this (the gateway's download retries through the window automatically) |
| `Provider unavailable: zai` / model not found | — | `ENABLE_ZAI_PROVIDER` is `false` — set it to `true` (or remove the opt-out) and restart |
| 401 `missing_provider_credentials` | — | `ZAI_API_KEY` is unset or empty — set it to a PAYG API key from the [Z.AI console](https://z.ai/manage-apikey/apikey-list); this is NOT the `ZAI_SUBSCRIPTION_API_KEY` coding-plan key |

## Automated Coverage

Z.AI provider behavior is covered by unit tests:

- [packages/core/src/zai-provider.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/zai-provider.test.ts)
- [packages/ai/src/catalog.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/catalog.test.ts)
- [packages/ai/src/completeness.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/completeness.test.ts)

Run:

```bash
npm test
npm run typecheck
```
