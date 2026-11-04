# Mistral Provider Guide (`mistral` provider)

This guide explains how to serve Mistral's models through miaw-token — the official, pay-as-you-go API surface of **Mistral AI La Plateforme**, defaulting to the OpenAI-compatible gateway at `api.mistral.ai/v1` (console.mistral.ai accounts).

Mistral's upstream API is OpenAI-compatible (`/chat/completions` + `/models`). Miaw Token rides the chat surface: the same thin dedicated adapter used for the DeepSeek, MiMo, OpenRouter, Grok, Kimi, Hunyuan, and MiniMax connectors, pointed at `https://api.mistral.ai/v1` by default.

This is a local, single-user path. Do not expose it as a hosted or multi-user SaaS gateway.

## Important Boundary

Miaw Token only reads the API key you put in `MISTRAL_API_KEY`. It does not read your Mistral account, console session, or billing page for this provider.

Requests are forwarded to the official endpoint:

- OpenAI protocol: `POST https://api.mistral.ai/v1/chat/completions` (default)

They authenticate with your Mistral key as a Bearer token. Nothing else is attached — the request body is plain OpenAI chat completions (`model`, `messages`, `temperature`, `max_tokens`, `stream`, plus `stream_options: { include_usage: true }` on streams).

## Keys and billing

Mistral issues API keys from [console.mistral.ai](https://console.mistral.ai) (La Plateforme — the same account powers the Vibe consumer app). **Billing is pay-as-you-go** per token; current generalist list prices (per 1M tokens):

| Model | Input | Output |
| --- | --- | --- |
| **Large 3** (open-weight flagship) | $0.50 (cached $0.05) | $1.50 |
| **Medium 3.5** | $1.50 | $7.50 |

**Vibe credits:** a Vibe Pro subscription ($14.99/mo) includes **$30/month of API credits**, and the free Vibe plan includes $10/month — both spend from the same API key, so subscribers effectively get the first tokens of the month free. No separate subscription connector is needed: there is exactly one API protocol surface.

**Deprecated families:** Magistral, Devstral, and Pixtral are deprecated upstream (the docs point them at Mistral Medium 3.5 / Small 4 / Ministral replacements) and are **not curated** here — the dynamic catalog is allowlisted to the current generalist pair so they never route.

## Setup

Quick path — the interactive helper explains the steps, opens the console, and writes the pasted key:

```bash
npm run setup mistral
```

Manual setup: sign in at [console.mistral.ai](https://console.mistral.ai), create an **API key** (the `api` kind served at `api.mistral.ai/v1`), and paste it into `.env`:

```bash
MISTRAL_API_KEY=your-mistral-key
ENABLE_MISTRAL_PROVIDER=true
```

Optional base-URL override:

```bash
# default (leave unset): https://api.mistral.ai/v1
MISTRAL_BASE_URL=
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
| Mistral Large 4 | `mistral/mistral-large-4` |
| Mistral Medium 3.5 | `mistral/mistral-medium-3.5` |

**Live-verified 2026-10-03** (on the then-flagship `mistral-large-2512`; Large 4 was released 2026-10-06 and is the flagship now): the `/models` listing carries the generalist pair plus aliases and specialized families — the Large 4 flagship is the **`mistral-large-4`** id (live `/models` also serves the dated `mistral-large-4-0`; `mistral-large-latest` remains an alias), and Medium 3.5 is listed **verbatim with the dot** (`mistral-medium-3.5`, alongside `-latest`/`-3-5`/`-2604`/`-3` aliases resolving to the same model). Chat echoes the requested id exactly, so the curated spellings are stable. The dynamic sync is allowlisted to `MISTRAL_CURATED_MODELS` in `packages/core/src/mistral-provider.ts` — the generalist pair plus the voxtral-small-latest chat id (Part C); the deprecated Magistral/Devstral/Pixtral families, the Ministral smalls, Codestral, the other Voxtral ids, embed/OCR/moderation entries, and the third-party Z.AI GLM listings never route (widen the allowlist to serve them). The curated map is swappable in `packages/core/src/models.ts` when Mistral ships new ids.

Neither curated model **thinks by default**: Large 3 advertises `reasoning: false`, and Medium 3.5's `reasoning: true` capability does not fire on plain chat completions — both stream plain content with no `reasoning_content` field (live-verified on trivial and identity prompts). Usage reports `prompt_tokens`/`completion_tokens`/`total_tokens` with `prompt_tokens_details.cached_tokens` and a `service_tier` field.

## Audio (Voxtral TTS + ASR)

Audio as chat INPUT is wired on the voxtral CHAT lane (audio roadmap Part C,
C-1 — live-verified 2026-10-28): `mistral/voxtral-small-latest` takes
`input_audio` content parts verbatim on `POST /v1/chat/completions` (all
gateway boundary shapes normalize onto it; see [AI-API.md](./AI-API.md)).
On the whisper-verified marigold fixture: **`audio_tokens: 375` metered**,
transcript verbatim — sometimes preceded by a canned "I'm unable to hear
audio clips directly" preamble (the pinned self-report trap: the transcript
and the meter are the evidence, never the preamble). The docs-derived
`voxtral-mini-latest` twin is NOT curated: the chat lane answers 400
`"Invalid model: voxtral-mini-latest"` (code 1500, live-pinned
2026-10-28) even though `/models` lists the id (re-listed 2026-11-04 —
listed-but-chat-unservable). The tts/transcribe voxtral statics below are
the TTS/ASR surface, a different lane from this chat id.

Mistral serves the Voxtral audio family on the same `api.mistral.ai/v1` base with the `MISTRAL_API_KEY` key (live-verified 2026-10-26 on our funded key; 17 voxtral ids in `/models` — the realtime `*-realtime-*` variants are WebSocket non-goals):

| Static | Lane | Notes |
| --- | --- | --- |
| `mistral/voxtral-mini-tts-latest` | TTS | rolling id (+ `voxtral-mini-tts-3` pinned sibling also curated) |
| `mistral/voxtral-mini-transcribe-3` | ASR | the small tier `voxtral-small-transcribe-3` also curated — both live-verified, identical observed usage |

TTS — `POST /v1/audio/speech`, **OpenAI-shaped-ish with a JSON+b64 twist**: the reply is `{"audio_data": "<base64>"}` (no audio headers), which the gateway unwraps to **raw bytes** and serves with the content-type derived from the requested format. Param translation:

| Gateway param | Upstream | Rule |
| --- | --- | --- |
| `input` | `input` | verbatim |
| `voice` | `voice_id` | verbatim against the voice list; the gateway's campaign default `alloy` maps to `en_paul_neutral`; unknown ids → upstream **404** `{"object":"error","message":"Voice '…' not found.","type":"invalid_voice","code":"1902"}` verbatim |
| `response_format` | `response_format` | `pcm`/`wav`/`mp3` (default)/`flac`/`opus` — the documented Voxtral enum; anything else honest-400 naming the set. Live pins: mp3 = **ID3v2.4 + MPEG layer III 96 kbps 22.05 kHz mono** (17 KB / 1.4 s on a 51-char sentence, voice-less default), wav = **RIFF PCM16 mono 24 kHz** (88.4 KB / 1.75 s, `en_paul_excited`) |
| `speed` | — | honest 400 — the upstream schema is **strict** (live-pinned: `speed` → 422 `{"detail":[{"type":"extra_forbidden","loc":["body","speed"]}]}`) |
| `instructions` | — | honest 400 — same strict schema |

**Voices (live-pinned 2026-10-26 via `GET /v1/audio/voices` → `{items:[…]}`):** 10 presets, but only the **six `en_paul_*` ivc voices serve on speech v1** — Paul in six emotions (neutral/happy/sad/frustrated/excited/confident, all `en_us` male). The four `voice_*` **pvc** presets (James, Sheila, Margaret, Rob) 400 with code 3051 `"voice is not supported for speech v1"`. SSE streaming (`stream:true`), zero-shot cloning (`ref_audio`) and phoneme hints are non-goals v1. Pricing: the announcement's **$0.016/1k characters**.

ASR — `POST /v1/audio/transcriptions`, multipart; the envelope is Mistral's own (passed through):

```json
{
  "model": "voxtral-mini-transcribe-3",
  "text": "Hello from the Vox Troll Lane.",
  "language": null,
  "segments": [],
  "usage": {
    "prompt_audio_seconds": 2, "prompt_tokens": 3, "total_tokens": 388,
    "completion_tokens": 10,
    "prompt_tokens_details": { "cached_tokens": 0, "audio_tokens": 375 },
    "service_tier": "standard"
  },
  "finish_reason": null
}
```

Quirks (live-pinned 2026-10-26): upstream **ignores `response_format` entirely** (json/text/verbose_json/srt all answered the same JSON envelope) and provides **no timestamps** (`segments` always `[]`) — so the gateway serves `json`/`verbose_json` as the passthrough envelope, `text` as `{text}`, and honest-400s `srt`/`vtt` naming the gap. `language`/`prompt`/`temperature` are accepted and forwarded (the prompt measurably lands in `prompt_tokens`). Latency ~0.5–0.6 s on short clips. (Yes, the ASR round-trip transcribed Voxtral's own TTS as "Vox **Troll** Lane" — 96 kbps mono does that.)

Try it through the gateway:

```bash
curl http://127.0.0.1:3000/v1/audio/speech \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "mistral/voxtral-mini-tts-latest",
    "input": "Hello from the Voxtral lane.",
    "voice": "en_paul_happy",
    "response_format": "mp3"
  }' -o voxtral.mp3

curl http://127.0.0.1:3000/v1/audio/transcriptions \
  -H "Authorization: Bearer dev-local-key" \
  -F model=mistral/voxtral-mini-transcribe-3 \
  -F file=@voxtral.mp3
```

Audio-input chat on `mistral/voxtral-small-latest` (input_audio parts, live-verified 2026-10-28 in audio Part C C-1) is documented at the top of this section.

## Local Integration Test

**All Mistral surfaces below were crosschecked live with a funded key on 2026-10-03, when the flagship was the dated `mistral-large-2512` (it is now `mistral-large-4`):** `GET /v1/models` (the alias-heavy catalog; the allowlist carves out exactly the curated pair), `/v1/chat/completions` non-stream on both curated ids (exact model echo, plain content, usage with `prompt_tokens_details.cached_tokens` + `service_tier`), SSE on `mistral-large-2512` (role frame → fine-grained content deltas → **usage rides INLINE on the finish_reason chunk** → `data: [DONE]`; chunks carry an undocumented rolling `"p"` field, ignored — the trailing choices-empty and missing-`[DONE]` shapes from the kimi/minimax lineage are handled defensively), the bad-key 401 body, the `MIAW_INTEGRATION=1` cases (generate 0.8s + stream 7 deltas + the identity crosscheck: echo `mistral-large-2512` exact, self-report "created by Mistral AI, Mistral model family"), the playground Test action ("✓ works · 1.1 s · ok"), and real streamed compare round-trips through the web UI on both curated ids (1.05s / 16.2 tok/s and 1.17s / 14.5 tok/s) plus the gateway's non-stream, SSE, and `/v1/messages` (Anthropic translation) paths. If a page here 404s after editing guides, rebuild the site (`npm run docs:site`) — the gateway serves the built dist.

The integration suite carries a generate + stream case on `mistral/mistral-large-4` plus an identity crosscheck; both run only with `MIAW_INTEGRATION=1` and a funded key in `.env` (they skip gracefully otherwise):

```bash
MIAW_INTEGRATION=1 npx vitest run packages/server/src/library-integration.test.ts -t mistral
```

List models through the gateway:

```bash
curl http://127.0.0.1:3000/v1/models \
  -H "Authorization: Bearer dev-local-key"
```

Expected: the response includes the curated `mistral/mistral-large-4` and `mistral/mistral-medium-3.5` ids.

Call the OpenAI-compatible endpoint:

```bash
curl http://127.0.0.1:3000/v1/chat/completions \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "mistral/mistral-large-4",
    "max_tokens": 256,
    "messages": [{ "role": "user", "content": "Reply with exactly: miaw mistral ok" }]
  }'
```

Expected: HTTP 200, the reply contains the model answer, and `model` echoes the upstream `mistral-large-4` id. Remember the call bills your La Plateforme account (or your Vibe credits).

Both `/v1/chat/completions` (OpenAI clients) and `/v1/messages` (Anthropic clients, translated through the chat endpoint) work.

## Tradeoffs

- **No key-status surface**: the Mistral API has no credit/usage endpoint wired here, so the playground's Test action shows the chat result only. Vibe credit balances live on the console.
- Streaming usage is requested via `stream_options: { include_usage: true }` from the first call. **Live-verified 2026-10-03:** usage rides **inline on the finish_reason chunk** and the stream ends with `data: [DONE]` — the deferred closing chunk lands on [DONE]. Surfaces that instead send a trailing choices-empty chunk or omit [DONE] entirely (the kimi/minimax shapes) are handled by the same parser.
- Tool calls are forwarded since the 2026-10-08 tools round (live-verified on mistral-large-4; quirks tolerated: tool_calls items carry an extra `index` field, and thinking models answer with `content` as an array of thinking blocks). `safe_prompt`, `random_seed`, and other advanced Mistral fields are still not forwarded.
- The official `mistralai` SDK is unnecessary — the surface is OpenAI-compatible, same as every other API-key connector here.
- Upstream errors are surfaced verbatim: `Mistral request failed (<status>): <body>`. A wrong key reads `Mistral request failed (401): {"detail":"Invalid API Key"}` — note the `detail` envelope is Mistral's own, not OpenAI's error object.
- **Follow-up surfaces, deliberately out of scope v1**: Mistral's embeddings/OCR/voxtral/audio families (chat-only connector), and the Vibe consumer app (not an API surface — the $30/mo credit note is the whole subscription story).

## Common Failures

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `Provider unavailable: mistral` or model not found | `ENABLE_MISTRAL_PROVIDER` is `false`. | Set `ENABLE_MISTRAL_PROVIDER=true` (or remove the opt-out) and restart. |
| 401 `missing_provider_credentials` | `MISTRAL_API_KEY` is unset or empty. | Set it to an API key from [console.mistral.ai](https://console.mistral.ai). |
| Key rejected with an auth error (live-verified body) | The key is invalid/revoked, or the wrong key kind was pasted. | Create a fresh key on the API Keys page. The upstream body is surfaced verbatim: `Mistral request failed (401): {"detail":"Invalid API Key"}`. |
| 402 / credits exhausted | PAYG balance spent (or Vibe monthly credits used up). | Top up on the La Plateforme billing page; Vibe credits refresh monthly. |
| `Mistral request failed (4xx): <body>` | Upstream rejected the request — the body is surfaced verbatim. | Read the body; it names the failing field (usually model id or key). |
| Model not found despite being listed | Live catalog spells the id differently than the curated allowlist. | Check `GET https://api.mistral.ai/v1/models` with your key and update `MISTRAL_CURATED_MODELS` / `models.ts` (one-line fix). Live note: the flagship is `mistral-large-4` (the dated `mistral-large-4-0` also serves); aliases (`mistral-large-latest`, `mistral-medium-2604`, …) still route through the gateway's prefix resolution even though only the curated pair is listed. |

## Automated Coverage

Mistral provider behavior is covered by unit tests:

- [packages/core/src/mistral-provider.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/mistral-provider.test.ts)
- [packages/ai/src/catalog.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/catalog.test.ts)
- [packages/ai/src/completeness.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/completeness.test.ts)

Run:

```bash
npm test
npm run typecheck
```
