# MiMo API Provider Guide (`mimo` provider)

This guide explains how to route OpenAI-compatible requests through the official [Xiaomi MiMo](https://platform.xiaomimimo.com) API using a pay-as-you-go key.

MiMo's API platform is **not** the same service as [mimo.xiaomi.com](https://mimo.xiaomi.com/zh) / MiMo AI Studio (the consumer web chat). The web surface is a separate connector (`mimo-web`, planned); this provider talks to the metered API platform directly.

This is a local, single-user path. Do not expose it as a hosted or multi-user SaaS gateway.

## Important Boundary

Miaw Token only reads the API key you put in `MIMO_API_KEY`. It does not read your Xiaomi account session or browser credentials for this provider.

Requests are forwarded to the official endpoint:

- OpenAI protocol: `POST https://api.xiaomimimo.com/v1/chat/completions`

It authenticates with your MiMo API key as a Bearer token.

The platform markets "OpenAI & Anthropic compatible" gateways, but **no official Anthropic endpoint URL is published** — this connector ships an OpenAI surface only (`/v1/messages` requests are answered through the chat endpoint, like every other OpenAI-only provider). A community-reported Token-Plan base (`token-plan-cn.xiaomimimo.com`) is unverified and not wired; point `MIMO_BASE_URL` at it only if you have confirmed it yourself.

## Setup

Quick path — the interactive helper explains the steps, opens the platform, and writes the pasted key:

```bash
npm run setup mimo
```

Manual setup: sign in at [platform.xiaomimimo.com](https://platform.xiaomimimo.com) with a Xiaomi account, open the console and create an API key under **API Keys**. New accounts get a small pay-as-you-go credit (~¥10 reported); once it runs out, requests answer `402 Insufficient Balance` until you top up. There is no required subscription — a [Token Plan](https://platform.xiaomimimo.com/token-plan) exists as a separate purchase.

Enable the provider in `.env`:

```bash
MIMO_API_KEY=your-mimo-api-key
ENABLE_MIMO_PROVIDER=true
```

Optional override:

```bash
# Point the provider at a different OpenAI-compatible base URL
MIMO_BASE_URL=https://api.xiaomimimo.com/v1
```

Start Miaw Token:

```bash
npm run dev
```

To connect third-party clients to this provider through Miaw Token, see [THIRD-PARTY-CLIENTS.md](THIRD-PARTY-CLIENTS.md).

## Models

When `ENABLE_MIMO_PROVIDER=true`, Miaw Token adds these model IDs:

| Model | Provider | Notes |
| --- | --- | --- |
| `mimo/mimo-v2.6-flash` | `mimo` | Fast V2.6 tier, **thinking on by default**. |
| `mimo/mimo-v2.6-pro` | `mimo` | Flagship V2.6 tier, thinking by default. |
| `mimo/mimo-v2.6-pro-ultraspeed` | `mimo` | Same flagship at ~20× output speed (premium rate). |
| `mimo/mimo-v2.5-tts` | `mimo` | TTS on the chat dialect (audio static, `kind:'audio'`). |
| `mimo/mimo-v2.5-asr` | `mimo` | ASR on the chat dialect (audio static, `kind:'audio'`). |

Only the current V2.6 ids are curated for chat. The V2.5 series is marked **"Offline Soon"** upstream and is deliberately **not** curated or aliased **for chat** — requesting stale model versions is exactly the kind of drift this provider refuses to paper over. **The one deliberate V2.5 exception is audio** (2026-10-27, audio Phase 2): the whole audio family rides the V2.5 series and the four ids (`mimo-v2.5-tts`/`-asr`/`-tts-voiceclone`/`-tts-voicedesign`) were still served at wiring — `mimo-v2.5-tts` + `mimo-v2.5-asr` are curated as audio statics behind the standing **retirement flag** (re-verify on every probe round; the lane parks the day the ids die — the V2.5 *text* models already died 2026-10-21). The voiceclone/voicedesign variants are non-goals (named voices only). The provider also refreshes the live catalog from `GET /models` (60s TTL), but the dynamic listing is filtered to the curated V2.6 chat ids: the upstream endpoint mixes in the V2.5 family plus `asr`/`tts` voice models the chat surface cannot serve (the audio statics are the audio catalog — the same statics-not-filter-loosening rule as every campaign).

All three models stream their reasoning as separate `reasoning_content` deltas before the answer content. Thinking output counts against `max_tokens`, so give reasoning-heavy calls generous headroom (the integration tests use 4096).

Both `/v1/chat/completions` (OpenAI clients) and `/v1/messages` (Anthropic clients, translated through the chat endpoint) work, so Claude Code can use MiMo through Miaw Token:

```bash
ANTHROPIC_BASE_URL=http://127.0.0.1:3000 \
ANTHROPIC_API_KEY=dev-local-key \
claude -p "hello" --model mimo/mimo-v2.6-pro
```

## Audio (TTS + ASR on the chat dialect, retirement-flagged)

MiMo serves audio through the SAME `POST /v1/chat/completions` endpoint with two V2.5-series models (audio Phase 2, roadmap spec #7; dialect live-pinned on our key 2026-10-27). ⚠ **Retirement flag**: the V2.5 text models were retired 2026-10-21; the four audio ids still serve today — treat every probe round as re-verification.

**TTS — `mimo/mimo-v2.5-tts`**: the synthesis text rides an **assistant**-role message (the trap — the dialect is chat-shaped), an optional **user** message carries the style instruction, and the request-level `audio:{voice, format}` selects voice + container. The reply's `choices[0].message.audio.data` (b64 RIFF PCM16 mono 24kHz WAV) unwraps to raw bytes on `/v1/audio/speech`.

| Gateway param | Upstream | Rule |
| --- | --- | --- |
| `input` | assistant-role message content | verbatim |
| `instructions` | user-role style message (FIRST) | the one chat-dialect style lane — honored (probe-verified: "Speak with a cheerful tone" styles the render) |
| `voice` | `audio.voice` | the 8 built-ins — 冰糖/茉莉/苏打/白桦 (zh), Mia/Chloe/Milo/Dean (en) — plus `mimo_default`, to which the gateway's default `alloy` maps |
| `response_format` | `audio.format` | **`wav` only** — pcm16 is the headerless streaming lane and everything else (including the route's format-less mp3 default) honest-400s naming wav |
| `speed` | — | honest 400 — no knob |

**ASR — `mimo/mimo-v2.5-asr`** (`/v1/audio/transcriptions`): the upload re-encodes to a single **bare `input_audio` part** — `{type:"input_audio", input_audio:{data:<b64>, format:"mp3"\|"wav"}}` with **NO text part** (upstream 400s `ASR request must not include text parts; text prompt is injected by the gateway`). The transcript rides `choices[0].message.content` → `{text}`; the usage block meters `audio_tokens` + audio `seconds` and passes through on json. `language`/`prompt`/`temperature` honest-400 (the dialect takes the audio alone); `srt`/`vtt` honest-400 (no timestamps); uploads outside mp3/wav honest-400 (no transcoding). **$0.074/hour** (TTS free for a limited time per the console).

Live pins (2026-10-27): TTS "Hello from the MiMo audio lane." + cheerful style + Mia → **92.2KB RIFF WAV**; ASR round-trip on the openai TTS fixture → exact transcript, `usage {audio_tokens: 22, seconds: 4}`.

```bash
curl http://127.0.0.1:3000/v1/audio/speech \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "mimo/mimo-v2.5-tts",
    "input": "Hello from the MiMo audio lane.",
    "voice": "Mia",
    "instructions": "Speak with a cheerful tone.",
    "response_format": "wav"
  }' -o mimo-tts.wav

curl http://127.0.0.1:3000/v1/audio/transcriptions \
  -H "Authorization: Bearer dev-local-key" \
  -F model=mimo/mimo-v2.5-asr \
  -F file=@fixture.mp3
```

Streaming variants (`delta.audio` PCM16LE chunks), voiceclone/voicedesign, and singing tags are non-goals v1.

## Audio as chat input (V2.6, native)

The **V2.6 chat trio is natively audio-capable** (audio roadmap Part C, C-2 —
live-verified through the gateway 2026-10-28): `mimo/mimo-v2.6-flash`,
`mimo/mimo-v2.6-pro` and `mimo/mimo-v2.6-pro-ultraspeed` take audio content
parts on `POST /v1/chat/completions`, forwarded **verbatim** in OpenAI's
`input_audio` shape (all gateway boundary shapes normalize on intake; see
[AI-API.md](./AI-API.md)). V2.6 landing on the native catalog un-retires the
family for the chat half — the ⚠ V2.5 retirement flag above covers the TTS/ASR
lanes only (keep the watch on both sides).

The V2.5-ASR "no text part" rule does NOT apply here: chat audio mixes text
and audio parts freely (a text part beside the clip is the normal shape).

Live pins on the whisper-verified "marigold seventy-two" fixture (2026-10-28,
PC-10 discipline): flash + pro both transcribe verbatim ("the secret phrase
is marigold 72") with `audio_tokens` 23–24 metered (flash ~4.4–5.4 s; the
models think by default, so first tokens carry `reasoning_content`). The
battery's spec-round number was 22 — the count varies by ±2 with the
re-minted fixture, the transcript is the stable evidence.

```bash
curl http://127.0.0.1:3000/v1/chat/completions \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "mimo/mimo-v2.6-flash",
    "messages": [{"role":"user","content":[
      {"type":"text","text":"Describe everything you can hear in this audio clip."},
      {"type":"input_audio","input_audio":{"data":"'"$(base64 -i clip.wav)"'","format":"wav"}}
    ]}]
  }'
```

## Local Integration Test

List models:

```bash
curl http://127.0.0.1:3000/v1/models \
  -H "Authorization: Bearer dev-local-key"
```

Expected: the response includes `mimo/mimo-v2.6-flash`, `mimo/mimo-v2.6-pro`, and `mimo/mimo-v2.6-pro-ultraspeed` — and none of the V2.5 ids.

Call the OpenAI-compatible endpoint:

```bash
curl http://127.0.0.1:3000/v1/chat/completions \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "mimo/mimo-v2.6-flash",
    "max_tokens": 4096,
    "messages": [{ "role": "user", "content": "Reply with exactly: miaw mimo ok" }]
  }'
```

Expected: HTTP 200, the reply contains the model answer, and `model` echoes the upstream model id.

## Tradeoffs

- Pay-as-you-go with a small new-user credit — `402` is the expected failure once the credit empties.
- `mimo-v2.6-pro-ultraspeed` bills at a large multiple of the standard pro rate; use it for latency-sensitive paths only.
- Streaming usage arrives on a trailing `choices: []` chunk *after* the `finish_reason` chunk (unlike DeepSeek, which puts usage on the finish chunk). The adapter defers its closing chunk to stream end so downstream consumers still see usage-on-stop.
- Tools are NOT supported on this connector (upstream tool support unverified): since the 2026-10-08 tools round, a request carrying `tools` is rejected up front with HTTP 400 `unsupported_operation` by the gateway's capability gate instead of silently dropping them. Other advanced fields are not forwarded; only messages, system, temperature, and token limits.

## Common Failures

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `Provider unavailable: mimo` or model not found | `ENABLE_MIMO_PROVIDER` is `false`. | Set `ENABLE_MIMO_PROVIDER=true` (or remove the opt-out) and restart. |
| 401 `missing_provider_credentials` | `MIMO_API_KEY` is unset or empty. | Set it to a key from the platform console. |
| 401 from upstream | Key invalid or revoked. | Create a fresh key at [platform.xiaomimimo.com](https://platform.xiaomimimo.com). |
| 402 `Insufficient Balance` | New-user credit is spent. | Top up the account on the platform. |
| 429 | Rate quota hit. | Back off; check the platform's rate-limit tier. |
| 200 but empty content | `max_tokens` too small — V2.6 models think by default and reasoning consumes the budget first. | Raise `max_tokens` (the integration tests use 4096). |

## Automated Coverage

MiMo provider behavior is covered by unit tests:

- [packages/core/src/mimo-provider.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/mimo-provider.test.ts)
- [packages/ai/src/catalog.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/catalog.test.ts)
- [packages/ai/src/completeness.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/completeness.test.ts)

Run:

```bash
npm test
npm run typecheck
```
