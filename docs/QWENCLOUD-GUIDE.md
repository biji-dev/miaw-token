# QwenCloud API Provider Guide (`qwencloud` provider)

This guide explains how to route OpenAI- and Anthropic-compatible requests through the official [QwenCloud](https://www.qwencloud.com) API — Alibaba's international model platform — using either a pay-as-you-go key or a Token Plan subscription key.

QwenCloud is **not** the same service as [chat.qwen.ai](https://chat.qwen.ai) (the consumer Qwen Chat, covered by the `qwen-web` provider). It is a Model-as-a-Service platform that also hosts DeepSeek, Kimi, and GLM models alongside Qwen, and it is the international counterpart of Alibaba's DashScope/Model Studio.

This is a local, single-user path. Do not expose it as a hosted or multi-user SaaS gateway.

## Important Boundary

Miaw Token only reads the API key you put in `QWENCLOUD_API_KEY`. It does not read your QwenCloud browser session or account credentials for this provider.

Requests are forwarded to the official QwenCloud endpoints:

- OpenAI protocol: `POST https://maas.qwencloudapi.com/compatible-mode/v1/chat/completions`
- Anthropic protocol: `POST https://maas.qwencloudapi.com/apps/anthropic/v1/messages`

Both authenticate with your QwenCloud API key.

## Two key types, routed automatically

QwenCloud issues two kinds of API keys, and each is bound to its own serving host (they are **not** interchangeable):

| Key format | Billing | Endpoint host |
| --- | --- | --- |
| `sk-…` | Pay-as-you-go, billed per token | `maas.qwencloudapi.com` |
| `sk-sp-…` | Token Plan subscription (from ~$6/month) | `token-plan.maas.qwencloudapi.com` |

You never pick a base URL by hand: the provider looks at the key prefix and routes to the right host. An explicit `QWENCLOUD_BASE_URL` override always wins (useful for DashScope-intl compatibility experiments).

## Setup

Quick path — the interactive helper explains the steps, opens the console, and writes the pasted key:

```bash
npm run setup qwencloud
```

Manual setup: sign up at [qwencloud.com](https://www.qwencloud.com) (email + verification code), then create an API key at [home.qwencloud.com/api-keys](https://home.qwencloud.com/api-keys). Pay-as-you-go needs a payment method; the free tier (70M+ tokens, ~90 days) also requires payment information to activate. Token Plans start around $6/month at [qwencloud.com/pricing/token-plan](https://www.qwencloud.com/pricing/token-plan).

Enable the provider in `.env`:

```bash
QWENCLOUD_API_KEY=your-qwencloud-api-key
ENABLE_QWENCLOUD_PROVIDER=true
```

Optional overrides:

```bash
# Pin the OpenAI-compatible base URL instead of routing by key prefix
QWENCLOUD_BASE_URL=https://maas.qwencloudapi.com/compatible-mode/v1
QWENCLOUD_ANTHROPIC_BASE_URL=https://maas.qwencloudapi.com/apps/anthropic
```

Start Miaw Token:

```bash
npm run dev
```

To connect third-party clients to this provider through Miaw Token, see [THIRD-PARTY-CLIENTS.md](THIRD-PARTY-CLIENTS.md).

## Models

When `ENABLE_QWENCLOUD_PROVIDER=true`, Miaw Token adds these model IDs:

| Model | Provider | Notes |
| --- | --- | --- |
| `qwen-fast` | `qwencloud` | Friendly alias for `qwencloud/qwen3.8-flash`. |
| `qwencloud/qwen3.8-max` | `qwencloud` | Qwen3.8 Max flagship (thinking enabled). |
| `qwencloud/qwen3.8-flash` | `qwencloud` | Fast tier. |
| `qwencloud/qwen3.7-max` | `qwencloud` | Previous generation flagship. |
| `qwencloud/deepseek-v4-pro` | `qwencloud` | DeepSeek V4 Pro. |
| `qwencloud/qwen-image-3.0-pro` | `qwencloud` | Image flagship — generation + reference editing (kind `image`). |
| `qwencloud/wan2.7-image` | `qwencloud` | Image mid tier — `n` up to 12, token-billed (kind `image`). |
| `qwencloud/z-image-turbo` | `qwencloud` | Image fast/cheap tier — snaps sizes to 1024×1024, `n` = 1 (kind `image`). |
| `qwencloud/qwen3-tts-flash` | `qwencloud` | TTS — 17 system voices, WAV (kind `audio`, 2026-10-27). |
| `qwencloud/qwen3-asr-flash` | `qwencloud` | ASR — chat-lane data-URL dialect (kind `audio`, 2026-10-27). 2026-11-04: compatible-mode /models stopped listing the id — NOT dropped (the lane rides the DashScope-native surface /models does not describe; the same-day re-pin was quota-blocked account-side, `AllocationQuota.FreeTierOnly` — not a model-side rejection; re-probe on a funded key). |

Only verified-live models are pinned (kimi-k3 answers 404 and stays un-pinned; qwen3.7-plus failed upstream with a serving error at curation time but is listed again on the Token Plan catalog as of 2026-10-07 — it still does not route on the PAYG host, so it stays un-pinned). The provider also refreshes the live catalog from `GET /compatible-mode/v1/models` (60s TTL, image/audio/realtime entries filtered out — the image family is served by the statics above), so new upstream models appear as `qwencloud/<upstream-id>` automatically — `glm-5.3` and `deepseek-v4.1-flash` show up this way today. (`qwencloud/auto` was one of these until the Token Plan lapsed 2026-10-22 — the `auto` router id is not on the PAYG catalog and answers 404.)

> **Token Plan status (2026-10-24)**: the subscription lapsed on 2026-10-22 and was not renewed — the old `sk-sp-…` key is dead (left as a comment in `.env`); `QWENCLOUD_API_KEY` now holds a pay-as-you-go `sk-ws-…` key. The connector still routes any future `sk-sp-…` key to `token-plan.maas.qwencloudapi.com` automatically, but every Token-Plan-specific note below (local `/v1/messages` translation, streaming via OpenAI chunks) is currently unexercised — no live key.

Qwen3-family requests send `enable_thinking: true` (matching the QwenCloud playground's default); reasoning arrives as `reasoning_content` deltas on the `/v1/chat/completions` streaming surface, and as Anthropic `thinking` blocks on `/v1/messages` streaming. Thinking output counts against `max_tokens`, so give reasoning models a few hundred tokens of headroom.

Both `/v1/chat/completions` (OpenAI clients, `Authorization: Bearer`) and `/v1/messages` (Anthropic clients, `x-api-key`) work. `/v1/messages` also streams (`stream: true`): pay-as-you-go keys stream natively through the `apps/anthropic` endpoint, while Token Plan `sk-sp-…` keys would stream incrementally through miaw-token's local OpenAI-chunk translation (unexercised since the plan lapsed 2026-10-22 — no live key). Either surface works for Claude Code through Miaw Token:

```bash
ANTHROPIC_BASE_URL=http://127.0.0.1:3000 \
ANTHROPIC_API_KEY=dev-local-key \
claude -p "hello" --model qwencloud/qwen3.8-max
```

## Image generation

Qwen-Image is **not** served on the OpenAI-compatible endpoint — miaw-token wires the DashScope-native `POST /api/v1/services/aigc/multimodal-generation/generation` on the same per-key-type host as chat (live-verified 2026-10-24 on the PAYG host; roadmap spec #13). Both `/v1/images/generations` and `/v1/images/edits` work:

```bash
curl http://127.0.0.1:3000/v1/images/generations \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "qwencloud/z-image-turbo",
    "prompt": "a tiny red paperclip on a white background",
    "size": "1024x1024"
  }'
```

Curated statics are `qwencloud/qwen-image-3.0-pro`, `qwencloud/wan2.7-image`, and `qwencloud/z-image-turbo`; every other listed image id (`qwen-image-3.0`, `qwen-image-2.0[-pro]` and its dated snapshots, `wan2.7-image-pro`) works through `<provider>/<id>` on-the-spot resolution. Live-pinned facts:

- **Envelope**: images ride `output.choices[].message.content[]` as `{image: url}` items — `n > 1` returns one choice per image (wan n=2 capture), and z-image-turbo mingles a `{text}` prompt echo that is skipped. URLs are signed dashscope-oss links (24 h on wan/3.0, ~7 days on 2.0/z), publicly fetchable and reusable but **without** `Access-Control-Allow-Origin` — so the default `b64_json` downloads server-side, while `response_format: "url"` passes the signed link through (same convention as the qwencloud-web connector).
- **Size**: arbitrary `W*H` (the `x` separator is accepted and converted) is honored *exactly* on qwen-image 2.0/3.0 and wan — 1023×1025 comes back verbatim — but **z-image-turbo silently snaps to 1024×1024**. Per-family area bounds reject out-of-range sizes upstream with precise `InvalidParameter` messages that surface verbatim: 512²–2048² (2.0-pro, z-turbo), 512²–2560² (3.0-pro), 589 824–16 777 216 total pixels (wan2.7-image).
- **n**: 1–6 (qwen-image 2.0/3.0), 1–12 (wan2.7-image), **1 only** (z-image-turbo) — enforced upstream with precise 400s.
- **Editing** (`/v1/images/edits`): reference-conditioned, not masked — each `image` entry (raw base64 → wrapped as a PNG data URL, or a `data:`/`http(s)://` URL) becomes an `{image}` content item ahead of the prompt. Live-verified with data-URL references on `qwen-image-2.0-pro` and `qwen-image-3.0-pro` (identity-preserving, vision-verified). `mask` is an honest 400 — there is no region-mask lane upstream.
- **Pricing** (international list, per image): qwen-image-3.0-pro $0.003/input image + $0.04 (1K) / $0.075 (2K) output; qwen-image-2.0-pro $0.075; qwen-image-2.0 $0.035; wan2.7-image $0.03; wan2.7-image-pro $0.075; z-image-turbo $0.015 with prompt rewriting disabled, $0.03 enabled (upstream default). Failed generations are not billed.
- **Not forwarded** (honest 400 before any draw): `quality` and `output_format` — no upstream knob; images always come back as PNG. Upstream-only knobs (`watermark`, `prompt_extend`, `negative_prompt`, `seed`) are accepted silently by every family (200 live) but are not on the OpenAI request surface; watermark:true/false showed no visible difference at 1024² on 2.0-pro.
- **Latency** (1024², n=1, live): z-image-turbo ~4 s · qwen-image-2.0-pro ~7–15 s · wan2.7-image ~13 s · wan2.7-image-pro ~30 s · qwen-image-3.0-pro ~39–54 s.

## Audio (TTS + ASR)

QwenCloud serves audio on two lanes (audio Phase 2, roadmap spec #8; both live-pinned on the PAYG key 2026-10-27; same `sk-ws-…` key, per-key-type host routing applies to both):

**TTS — `qwencloud/qwen3-tts-flash`** on `/v1/audio/speech`: rides the SAME DashScope-native multimodal-generation path as the image family (`POST /api/v1/services/aigc/multimodal-generation/generation`) with `{model, input:{text, voice}}`. Non-streaming answers a **signed OSS `output.audio.url` holding the complete WAV** (RIFF PCM16 mono 24kHz, ~24 h validity, no `Access-Control-Allow-Origin` — same asset family as the image urls) which the gateway downloads server-side and serves as raw bytes; `output.audio.data` fills only in the SSE streaming mode (non-goal v1). `usage.characters` is the meter (tokens always 0) — dropped by the gateway.

| Gateway param | Upstream | Rule |
| --- | --- | --- |
| `input` | `input.text` | verbatim, **≤600 chars** (upstream InvalidParameter; longer text honest-400s pre-wire — the async long-TTS guide is upstream-only) |
| `voice` | `input.voice` | the 17 system voices (Cherry, …); the gateway's default `alloy` maps to **Cherry** |
| `response_format` | — | **`wav` only** — the OSS asset is a WAV and the gateway does not transcode; every other value (including the route's format-less mp3 default) honest-400s naming wav |
| `speed`, `instructions` | — | honest 400 — no knobs (`language_type` steering is upstream-only) |

Pricing: **¥0.733924 / 10k chars** international list (~$0.10/10k); rate limit 180 RPM.

**ASR — `qwencloud/qwen3-asr-flash`** on `/v1/audio/transcriptions: rides the **chat-compatible lane** (`POST /compatible-mode/v1/chat/completions`) with a single user message whose content is one `{type:"input_audio", input_audio:{data}}` part — and `data` must be a **data URL** (`data:audio/mpeg;base64,…`; live-pinned: bare base64 400s upstream with `The provided URL does not appear to be valid`). The transcript rides `choices[0].message.content` → `{text}`; usage meters audio_tokens + audio `seconds` and passes through on json. `language`/`prompt`/`temperature` honest-400 (context biasing rides the upstream SDK dialect, not wired); `srt`/`vtt` honest-400 (no timestamps). The **async filetrans** surface (X-DashScope-Async header + task polling — path + header live-proven at intake) stays unwired: non-goal v1.

Live pins (2026-10-27): TTS "Hello from the Qwen audio lane. This is a test." / Cherry → 180.5KB RIFF PCM16 mono 24kHz WAV; ASR round-trip on the openai TTS fixture → exact transcript, `usage {audio_tokens: 85, seconds: 3}`. ASR re-pin attempt 2026-11-04 (M4): quota-blocked account-side (`AllocationQuota.FreeTierOnly` — the PAYG key's free tier is exhausted pending payment info), NOT a model-side rejection; the static stands.

```bash
curl http://127.0.0.1:3000/v1/audio/speech \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "qwencloud/qwen3-tts-flash",
    "input": "Hello from the Qwen audio lane.",
    "voice": "Cherry",
    "response_format": "wav"
  }' -o qwen-tts.wav

curl http://127.0.0.1:3000/v1/audio/transcriptions \
  -H "Authorization: Bearer dev-local-key" \
  -F model=qwencloud/qwen3-asr-flash \
  -F file=@fixture.mp3
```

Realtime/s2s/livetranslate variants (WebSocket), the qwen3-tts-flash-realtime lane, and the broader DashScope audio mall (cosyvoice, paraformer, fun-music…) are non-goals / CN-product-line.

## Audio as chat input (omni statics)

Audio as chat INPUT is wired on the omni family (audio roadmap Part C, C-2 —
live-verified through the gateway 2026-10-28): the statics
`qwencloud/qwen3.5-omni-flash`, `qwencloud/qwen3.5-omni-plus` and
`qwencloud/qwen3.8-omni-flash` take audio content parts on
`POST /v1/chat/completions` (all gateway boundary shapes normalize on intake;
see [AI-API.md](./AI-API.md)). `qwen3-omni-flash` (the oldest generation)
stays un-curated per the newest-generation rule and routes on-the-spot as
`qwencloud/qwen3-omni-flash`.

**The dialect is the ASR lane's quirk, on chat**: the hub's canonical
`{type:'audio', data:<b64>, format}` part translates to
`{type:"input_audio", input_audio:{data:"data:audio/wav;base64,…", format}}` —
a **data-URL inside `data`** (bare base64 400s upstream with `The provided
URL does not appear to be valid`, the same rejection the Phase-2 ASR lane
pinned). `enable_thinking` is NOT sent on omni ids (the thinking switch is
the qwen3 text lane's; the omni wire was pinned without it).

Live pins on the whisper-verified "marigold seventy-two" fixture
(2026-10-28, PC-10 discipline — transcript + meter, never self-report): all
three statics transcribe verbatim ("the secret phrase is marigold 72") with
**`audio_tokens: 23` on every generation** (~1.0–1.6 s on flash); the flash
lane also characterized the voice ("a single male voice speaking clearly and
calmly"). Streaming rides the existing chat SSE lanes (audio in, text out).

```bash
curl http://127.0.0.1:3000/v1/chat/completions \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "qwencloud/qwen3.5-omni-flash",
    "messages": [{"role":"user","content":[
      {"type":"text","text":"Describe everything you can hear in this audio clip."},
      {"type":"input_audio","input_audio":{"data":"'"$(base64 -i clip.wav)"'","format":"wav"}}
    ]}]
  }'
```

The `-realtime` omni twins are WebSocket non-goals.

## Local Integration Test

List models:

```bash
curl http://127.0.0.1:3000/v1/models \
  -H "Authorization: Bearer dev-local-key"
```

Expected: the response includes `qwen-fast` and `qwencloud/qwen3.8-max`.

Call the OpenAI-compatible endpoint:

```bash
curl http://127.0.0.1:3000/v1/chat/completions \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "qwencloud/qwen3.8-flash",
    "messages": [{ "role": "user", "content": "Reply with exactly: miaw qwencloud ok" }]
  }'
```

Call the Anthropic-compatible endpoint:

```bash
curl http://127.0.0.1:3000/v1/messages \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "qwencloud/qwen3.8-flash",
    "max_tokens": 256,
    "messages": [{ "role": "user", "content": "Reply with exactly: miaw qwencloud ok" }]
  }'
```

Expected for both: HTTP 200, the reply contains the model answer, and `model` echoes the upstream model id.

## Tradeoffs

- Rate limits are per account (RPM/TPM shared across keys and workspaces); 429 responses surface the upstream `Throttling.*` code verbatim.
- The Anthropic-compatible endpoint only accepts pay-as-you-go keys — Token Plan `sk-sp-…` keys get 401 `InvalidApiKey` there. miaw-token translates `/v1/messages` through the OpenAI-compatible endpoint for Token Plan keys automatically, so the surface works either way (verified live while the plan was active; the plan lapsed 2026-10-22 and the local-translation path is currently unexercised).
- Tool calls are forwarded since the 2026-10-08 tools round — PAYG keys natively via `apps/anthropic` (Anthropic tools passthrough), Token Plan `sk-sp-…` keys via the local translation to OpenAI tools (live-verified while the plan was active). Besides tools, only messages, system, temperature, and token limits are forwarded.

## Common Failures

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `Provider unavailable: qwencloud` or model not found | `ENABLE_QWENCLOUD_PROVIDER` is `false`. | Set `ENABLE_QWENCLOUD_PROVIDER=true` (or remove the opt-out) and restart. |
| 401 `missing_provider_credentials` | `QWENCLOUD_API_KEY` is unset or empty. | Set it to a key from [home.qwencloud.com/api-keys](https://home.qwencloud.com/api-keys). |
| 401/403 from upstream, `InvalidApiKey` or similar | Wrong key for that endpoint — e.g. an `sk-sp-…` Token Plan key used where a PAYG key is required (or vice versa). | Let the provider route by key prefix (remove `QWENCLOUD_BASE_URL`), or use the matching key type. |
| 403 `AllocationQuota.FreeTierOnly` | The model's free tier is exhausted. | Add payment info / billing, or switch to a Token Plan key. |
| 429 with a `Throttling.*` code | Rate quota (RPM/TPM) hit. | Back off; quotas scale with monthly consumption tiers. |
| 200 but empty content | `max_tokens` too small — thinking models spend the budget on reasoning first. | Raise `max_tokens` to a few hundred. |

## Automated Coverage

QwenCloud provider behavior is covered by unit tests:

- [packages/core/src/qwencloud-provider.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/qwencloud-provider.test.ts)
- [packages/ai/src/catalog.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/catalog.test.ts)
- [packages/ai/src/completeness.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/completeness.test.ts)

Run:

```bash
npm test
npm run typecheck
```
