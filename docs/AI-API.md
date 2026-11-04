# Unified AI API (`@miaw-token/ai` + `/v1/ai/*`)

The unified AI API is a simplified, provider-agnostic layer over every provider
miaw-token supports. You pick a model — e.g. `zai/glm-5.3` — and routing,
protocol translation, and credential resolution follow from the model's
provider. Switching providers or models is a one-string change.

It is available in two equivalent forms:

- **As a library** — `import { MiawAI } from '@miaw-token/ai'` (in-process, no HTTP).
- **As an API** — the `/v1/ai/*` routes on the gateway server.

Reference documentation:

- **Runnable REST reference** — Scalar at `http://127.0.0.1:3000/docs/api` while the gateway runs (try-it-out client included); the OpenAPI document is served at `/openapi.json`.
- **Library reference** — TypeDoc for `@miaw-token/ai`: run `npm run docs:ai`, then open `docs/api/ai/index.html` or the served copy at `/docs/lib` on the gateway.
- **Machine-readable self-description** — `GET /v1/ai/schema` on the running gateway.

The design follows the patterns used by Vercel AI SDK (provider registry +
string model ids), LiteLLM (`provider/model` strings + credential management
API), and OpenRouter (one endpoint + model catalog).

## Library usage

```ts
import { MiawAI } from '@miaw-token/ai';

const ai = new MiawAI({
  // Optional: set credentials directly in library usage (highest precedence).
  credentials: {
    'zai-subscription': { type: 'api-key', value: process.env.ZAI_SUBSCRIPTION_API_KEY! }
  },
  // Same provider flags as the server:
  enableZaiSubscriptionProvider: true
});

// Generate — change provider/model by changing one string.
const result = await ai.generate({ model: 'zai/glm-5.3', prompt: 'Hello!' });
// {
//   id, object: 'ai.generation', created,
//   model: 'zai/glm-5.3', provider: 'zai-subscription',
//   content: '...', usage: { inputTokens, outputTokens }, finishReason: 'stop'
// }

// Multi-turn with a system prompt:
await ai.generate({
  model: 'anthropic/claude-sonnet-5-5',
  messages: [
    { role: 'user', content: 'Hi' },
    { role: 'assistant', content: 'Hello!' },
    { role: 'user', content: 'What can you do?' }
  ],
  system: 'Be terse.',
  maxTokens: 512
});

// Streaming — unified delta events:
for await (const event of ai.stream({ model: 'zai/glm-5.3', prompt: 'Hello!' })) {
  if (event.type === 'delta') process.stdout.write(event.text);
}

// Discovery:
await ai.listProviders();   // catalog with auth requirements + credential status
ai.listModels();            // models with aliases
ai.listModels({ provider: 'anthropic' });
await ai.getSchema();       // the same document served at GET /v1/ai/schema

// Credentials at runtime (persisted encrypted when configured):
await ai.setCredential('openai', { type: 'api-key', value: 'sk-...' });
await ai.deleteCredential('openai');
await ai.listCredentials(); // masked hints only — never raw values

// OAuth browser sign-in for providers that support it (ChatGPT subscription):
await ai.login('openai-subscription');
```

## HTTP API

Start the gateway (`npm run dev` or `npm start`). All `/v1/ai` routes except
the OAuth callback require gateway auth (`Authorization: Bearer <key>` or
`x-api-key: <key>`; with no `AGGREGATOR_API_KEYS` configured all requests are
allowed).

### `POST /v1/ai/generate` — the AI endpoint

```bash
curl http://127.0.0.1:3000/v1/ai/generate \
  -H 'authorization: Bearer dev-local-key' \
  -H 'content-type: application/json' \
  -d '{"model":"zai/glm-5.3","prompt":"Hello!"}'
```

Request body:

| Field | Type | Notes |
| --- | --- | --- |
| `model` | string | Required. Model id or alias (`zai/glm-5.3`, `coding-fast`). |
| `provider` | string | Optional. Must match the model's provider when given (else 400). |
| `prompt` | string | Single-turn input. Exactly one of `prompt`/`messages`. |
| `messages` | array | `{role, content}` turns (`system` allowed; extracted into the system prompt where needed). |
| `system` | string | Optional system prompt. |
| `temperature` | number | Optional. |
| `maxTokens` | integer | Optional (defaults to 4096 on the Anthropic protocol). |
| `reasoningEffort` | string | Optional. One of `minimal`/`low`/`medium`/`high`/`max` — see [Reasoning effort](#reasoning-effort). |
| `stream` | boolean | SSE when true. |

There is no `tools` field on `/v1/ai/generate` — function calling is v1
out of scope on the unified surface. Use the OpenAI- or
Anthropic-compatible routes below, which both carry full tools
payloads (see [Function calling (tools)](#function-calling-tools)).

Response: the unified `ai.generation` object (see library example above).

Streaming (`stream: true`) emits Server-Sent Events, flushed to the client
incrementally as the provider produces them:

```
data: {"type":"delta","text":"Hel"}
data: {"type":"delta","text":"lo!"}
data: {"type":"done"}
data: [DONE]
```

Pre-flight failures (bad key, unknown model, provider 4xx) surface as the
regular JSON error envelope with the right status; failures after the stream
has started arrive as an in-band `data: {"type":"error","message":...}` event
followed by `data: [DONE]`, and the same rule guards the compatibility
endpoints — a failure that reaches the error handler on an already-committed
SSE response is framed in-band (`data: {"error":...}` on
`/v1/chat/completions`, named `event: error` frames on `/v1/messages` and
`/v1/responses`) instead of a broken connection.

Both compatibility routes flush incrementally as the provider produces:
`chat.completion.chunk` frames stream out per chunk on
`/v1/chat/completions`, and on `/v1/messages` chat-only providers with a
streaming method get the full `message_start`…`message_stop` lifecycle
translated from their OpenAI chunks (`reasoning_content` deltas become
`thinking` blocks) — anthropic, zai-subscription, and qwencloud stream
the native lifecycle directly (the 2026-10-08 native-streamMessages
round). Providers whose connector has no streaming method on that surface
(`codex`, `openai-subscription`, `openai`, `zai-web`) still answer with a
single buffered delta wrapped in the same framing.

### Images model scope — `POST /v1/images/generations` + `POST /v1/images/edits`

Both images routes accept **any image-capable model id the catalog
resolves**, not just `openai/*` (the gpt-image family — the default is
`openai/gpt-image-1-mini`): `openrouter/*` image ids work too (e.g.
`openrouter/google/gemini-nano-banana-2.1` — see the
[OpenRouter guide](./OPENROUTER-GUIDE.md#image-generation)), as do the
`gemini/*` Nano Banana statics (see the
[Gemini guide](./GEMINI-GUIDE.md#image-generation)), as do the
`zai/*` image statics (see the
[Z.AI API guide](./ZAI-API-GUIDE.md#image-generation)), as does the
`chatgpt-image-subscription` alias (gated behind
`ENABLE_OPENAI_SUBSCRIPTION_IMAGE_PROVIDER=true`).

Every other connector currently answers these routes with an honest
400 `unsupported_operation` — the per-provider image-generation
campaign that changes this (grok / minimax / zai-web, then
hunyuan / nim / openai-compatible / gemini / zai — **Phase 2 complete**,
then the web tiers) is speced in
[IMAGE-GENERATION-ROADMAP.md](./IMAGE-GENERATION-ROADMAP.md), which
also carries the definitive "who can serve images" matrix.

### Audio — `POST /v1/audio/speech` + `POST /v1/audio/transcriptions`

The audio campaign's two OpenAI-shaped routes (specced in
[AUDIO-ROADMAP.md](./AUDIO-ROADMAP.md), which owns the per-connector
campaign matrix):

- **`POST /v1/audio/speech`** (TTS) — body
  `{model, input, voice, response_format (mp3 default | opus | aac | flac
  | wav | pcm), speed, instructions}`. Defaults when omitted: model
  `openai/gpt-4o-mini-tts`, voice `alloy`, format `mp3`. The response is
  **raw audio bytes** with the upstream content-type (`audio/mpeg`,
  `audio/wav`, `audio/opus`, `audio/flac`, `audio/aac`, `audio/pcm`) —
  NOT JSON, not base64; call it with something that treats the body as a
  blob. `instructions` is a gpt-4o-mini-tts-only steering knob (honest
  400 on `tts-1`/`tts-1-hd`).
- **`POST /v1/audio/transcriptions`** (ASR) — `multipart/form-data` with
  a `file` part (25MB cap, honest 413 above it) plus `model` (default
  `openai/whisper-1`) and optional `language`, `prompt`,
  `response_format` (`json` default | `text` | `srt` | `verbose_json` |
  `vtt`), `temperature`. Answers the OpenAI JSON envelope (`{text}`
  minimum; `usage` where upstream reports it). Note the upstream split:
  whisper-1 serves every response format including `verbose_json`
  segments, while the gpt-4o-transcribe family (upstream id
  `gpt-4o-transcribe-api-ev3`) accepts only `json`/`text`.
- `POST /v1/audio/translations` — deliberate non-goal (whisper-1-only
  legacy nicety no other upstream serves); answers an honest 400 naming
  `/v1/audio/transcriptions`. Streaming TTS is likewise out of scope v1
  (buffered bytes only); realtime voice sessions are a permanent
  non-goal.

The catalog's audio statics (Phase 3 set, 2026-10-27; **openrouter's trio and sambanova's ASR id left this set 2026-11-04 when both lanes died upstream** — OR dropped its whole TTS/ASR lane, and Whisper-Large-V3 left sambanova's catalog): the six
`openai/*` ids (TTS trio `tts-1`, `tts-1-hd`, `gpt-4o-mini-tts` + ASR
`whisper-1`, `gpt-4o-transcribe`, `gpt-4o-mini-transcribe`) · `grok/grok-tts`
+ `grok/grok-voice-transcribe-2.0` (model-less `/v1/tts`+`/v1/stt`; 28-voice
inventory, mp3/wav/pcm, per-word timestamps) ·
the
Voxtral quartet `mistral/voxtral-mini-tts-latest`/`-tts-3`/
`-mini-transcribe-3`/`-small-transcribe-3` · `minimax/speech-2.8-hd` +
`-turbo` and the `minimax-token-plan/` twins (TTS only — no ASR) ·
`gemini/gemini-3.8-flash-tts` + `-flash-lite-tts` (Interactions TTS, wav
only) · `mimo/mimo-v2.5-tts` + `mimo/mimo-v2.5-asr` (chat dialect,
retirement-flagged V2.5 ids) · `qwencloud/qwen3-tts-flash` +
`qwencloud/qwen3-asr-flash` (multimodal TTS + chat-lane ASR) ·
`zai/glm-asr-2512` (ASR only) · the openai-compatible lane's
per-endpoint statics — `openai-compatible:groq/` orpheus pair + whisper
pair (whisper live-verified on the funded key; orpheus behind Groq's
console terms gate — re-probed 2026-11-04, now on the renamed
`canopylabs/orpheus-v1-english`), `openai-compatible:deepinfra/` Kokoro + Qwen3-TTS +
whisper pair, `openai-compatible:siliconflow/FunAudioLLM/CosyVoice2-0.5B`
(TTS only) —
keyless presets hermetic by choice; voice lists and the per-preset
dialects live in OPENAI-COMPATIBLE-GUIDE.md "Audio (TTS + ASR)". Every
other connector answers both routes with an honest 400
`unsupported_operation` until its campaign phase ships (Phase 4
conditionals: hunyuan mall probe-first, nim canary probe-first, cohere
behind the funded-key rider; see the roadmap).
### Audio input on chat — content parts on `POST /v1/chat/completions`

Audio as chat INPUT (audio roadmap Part C — C-1 + C-2 live-verified
2026-10-28, C-3 hermetic the same day): a message `content` may be an
array of parts on `/v1/chat/completions`. Plain strings keep working
everywhere; text-only parts flatten back to strings on connectors
without an audio dialect.

Three client audio shapes are accepted at the boundary (all normalized to
one internal audio part; `wav` | `mp3` base64 only, no transcoding):

```json
{"role":"user","content":[
  {"type":"text","text":"Describe everything you can hear in this audio clip."},
  {"type":"input_audio","input_audio":{"data":"<base64>","format":"wav"}},
  {"type":"audio_url","audio_url":{"url":"data:audio/wav;base64,<base64>"}}
]}
```

- `input_audio` with bare base64 + `format` is the OpenAI reference shape
  (primary); a `data:audio/wav;base64,…` data-URL may also ride IN `data`
  (the qwencloud-ecosystem form, normalized on intake, never forwarded
  as-is); `audio_url` with a data-URL is the de-facto industry shape.
- Honest 400s at the boundary: formats outside `wav`/`mp3`, non-audio
  data-URL mimes, mime/format disagreements, invalid base64, `image_url`
  parts (vision parts are their own future campaign), unknown part types.
- **http(s) audio URLs are rejected** — the gateway does no server-side
  audio fetching (SSRF posture unchanged); big clips belong on the multipart
  `/v1/audio/transcriptions` route. Size rides the 50MB route bodyLimit.
- **The capability gate (honest 400)**: audio parts on a connector without
  a chat-audio dialect are never forwarded — silently-dropped audio is
  pre-empted at the gateway (the upstream failure class where a model
  answers "I cannot hear any audio" while ignoring the part — nemotron-omni
  on integrate.api.nvidia.com does exactly this to OpenAI `input_audio`
  parts, which is why the nim wire re-types them to `audio_url` data-URLs).
  Audio-input connectors today: **openai, openrouter, mistral, qwencloud,
  mimo, nim, openai-compatible** (the compat lane on its deepinfra +
  siliconflow presets + custom self-hosted hosts — hermetic on the
  keyless presets; every other preset honest-400s).
- `/v1/responses` and `/v1/messages` honest-400 audio parts naming
  `/v1/chat/completions` (parity pins: OpenAI's own Responses API rejects
  `input_audio`; the gateway serves no Anthropic audio block v1). Audio
  OUTPUT chat (`modalities`, request-level `audio`) honest-400s naming
  `/v1/audio/speech` (decision PC-7).
- Streaming: audio in the request, text out — audio parts ride the existing
  SSE lanes unchanged, and `usage.prompt_tokens_details.audio_tokens`
  meters where upstream reports it.

Curated audio-input statics (`kind:'chat'` + the `audioInput` signal — the
`kind:'audio'` statics above remain the TTS/ASR surface): `openai/gpt-audio-1.5`
+ `openai/gpt-audio-mini` · `openrouter/qwen/qwen3.8-omni-flash`,
`openrouter/openai/gpt-audio` + `-mini`, `openrouter/mistralai/voxtral-small-24b-2507`
· `mistral/voxtral-small-latest` · the C-2 native dialects —
`qwencloud/qwen3.5-omni-flash` + `-plus`, `qwencloud/qwen3.8-omni-flash`
(data-URL translation), the `mimo/mimo-v2.6-*` chat trio (verbatim),
`nim/nvidia/nemotron-3-nano-omni-30b-a3b-reasoning` (`audio_url` re-type) ·
the C-3 compat statics — `openai-compatible:deepinfra/mistralai/Voxtral-Mini-3B-2507`
+ `Voxtral-Small-24B-2507` (`input_audio` verbatim), `openai-compatible:siliconflow/Qwen/Qwen3-Omni-30B-A3B-Instruct`
+ `-Thinking` (`audio_url` re-type) — hermetic, no preset keys by choice.

One verification warning for anyone building on this (campaign pin PC-10):
omni models routinely CLAIM they cannot hear audio while demonstrably
processing it — gpt-audio-1.5 answered "I can't determine the content of the
audio clip without being provided with the actual audio" while metering
`audio_tokens: 38`. Check the transcript content and the audio-token meter,
never the model's self-report.

## Reasoning effort

`reasoningEffort` (`reasoning_effort` on the OpenAI-compatible
`/v1/chat/completions` body) is a hint providers map onto their native
reasoning knob; providers without such a knob ignore it. Omitting the field
always means "provider default" — nothing is sent upstream.

| Provider | Native knob | Mapping |
| --- | --- | --- |
| `deepseek/*` | `effort` (low/high/max, upstream default high) | `minimal`/`low` → `low`, `medium`/`high` → `high`, `max` → `max` |
| `kimi/kimi-k3*` | `effort` (low/high/max, upstream default max; k3 thinking-only line) | same ladder — but only `kimi-k3*` ids receive the field (`kimi-k2.7*` does not think and never gets it) |
| `nim/*` | `chat_template_kwargs: {"thinking": false}` (reasoning is ON by default) | `minimal` → thinking off (live-verified ~2.5x faster); every other level and absent → key omitted, default thinking-on |
| `anthropic/*` | `thinking: { type: 'adaptive' }` + `output_config: { effort }` (the `enabled`+`budget_tokens` dialect retired fleet-wide 2026-10-25 — 400 "Use thinking.type.adaptive and output_config.effort") | `medium`/`high`/`max` → same effort level (with `max_tokens` floored at 2048); `minimal`/`low`/absent → thinking omitted. Note: on the 5.5 family the thinking text is server-redacted (tokens bill in usage, deltas arrive empty), so `reasoning_content` stays empty |

## Other per-request params

Two more optional fields ride the `/v1/chat/completions` body beside
`reasoning_effort` (both added in the 2026-10-09 params round; the chat
surface only — `/v1/messages`, `/v1/responses`, and `/v1/ai/generate`
don't carry them, and neither is exposed in the library or playground
yet). Providers not listed below ignore the field entirely.

| Field | Shape | Forwarding |
| --- | --- | --- |
| `service_tier` | string | Forwarded verbatim by `minimax`/`minimax-token-plan` (e.g. `priority` bills 1.5×; the upstream echoes the tier in its response but the gateway does not return it, and **unknown values are silently served as `standard`** — `"bogus-tier"` → 200, no error) and `openai` (e.g. `flex`). Others ignore it. |
| `provider_options` | object | Per-provider merge of extension keys: `openrouter` shallow-merges into the upstream `provider` routing object — the gateway's `data_collection: 'deny'` is immutable (merged last, always wins; see the [OpenRouter guide](./OPENROUTER-GUIDE.md#routing-preferences)); `openai-compatible` (+ named endpoints) shallow-merges into the top-level body with `model`, `messages`, `tools`, `tool_choice`, `stream`, `max_tokens`, `stream_options` blocklisted (never overridable). Others ignore it. |

## Function calling (tools)

Both compatibility routes accept function-calling payloads end to end.
A capability gate runs before any mapping: `tools` aimed at a provider
without tool support answers **HTTP 400** — `unsupported_operation` in
the OpenAI error envelope on `/v1/chat/completions`,
`invalid_request_error` in the Anthropic envelope on `/v1/messages` —
never a silently dropped `tools` field.

**Supported (`supportsTools`) — 17 connectors:** `openai`,
`anthropic`, `deepseek`, `kimi`, `minimax`, `minimax-token-plan`,
`qwencloud`, `zai-subscription`, `grok`, `mistral`, `nim`,
`hunyuan`, `openrouter`, `perplexity`, `cohere`, `qoder-web`, and
`openai-compatible` (+ every
`openai-compatible:<name>` config-file endpoint). **Not supported:**
`mimo` (upstream unverified), the `*-web` web-session bridges other
than `qoder-web`, `codex`, `openai-subscription`, and `zai-web`
(sidecar support
unknown). Live-verified 2026-10-08 with real tool_use/tool_calls
round-trips: `anthropic/claude-sonnet-5-5` direct,
`deepseek/deepseek-flash`, `kimi/kimi-k2.7-code`, and
`minimax/MiniMax-M3` over their native `/anthropic` surfaces,
`zai/glm-5.3` over `/api/anthropic`, and `mistral-large-4`,
`grok-4.7`, `kimi-k2.7-code` over chat. `qwencloud` is verified
hermetically only (quota-blocked at write time).

### OpenAI surface — `POST /v1/chat/completions`

Request fields (OpenAI protocol, verbatim):

| Field | Shape | Notes |
| --- | --- | --- |
| `tools` | `[{type:'function', function:{name, description?, parameters?}}]` | Missing `parameters` becomes an empty `input_schema` when translated to Anthropic. |
| `tool_choice` | `'auto' \| 'none' \| 'required' \| {type:'function', function:{name}}` | Passed through as-is on OpenAI-protocol providers; when translated to Anthropic, `'none'` suppresses both `tools` and `tool_choice` (Anthropic has no "tools present but unusable" representation), `'required'` becomes `{type:'any'}`, and the named-function form becomes `{type:'tool', name}`. |
| assistant `tool_calls` | `[{id, type:'function', function:{name, arguments}}]` in history | `content: null` on tool-call-only assistant turns is accepted and normalized. Translated to `tool_use` blocks (`arguments` parsed back to the JSON-object `input`). |
| `role:'tool'` + `tool_call_id` | tool results in history | Translated to `tool_result` blocks — consecutive results coalesce into one user message (Anthropic's turn rule). |

Native passthrough on OpenAI-protocol providers; translated to
Anthropic `tools`/`tool_use` on `anthropic/claude-*` and the
native-Anthropic providers. Responses carry `message.tool_calls` +
`finish_reason: 'tool_calls'`; streams carry incremental
`delta.tool_calls` fragments (`index`/`id`/`function.name` seed first,
`function.arguments` slices after).

### Anthropic surface — `POST /v1/messages`

Request fields (Anthropic protocol):

| Field | Shape | Notes |
| --- | --- | --- |
| `tools` | `[{name, description?, input_schema}]` | |
| `tool_choice` | `{type:'auto' \| 'any' \| 'tool', name?, disable_parallel_tool_use?}` | `disable_parallel_tool_use` is accepted but **dropped** in translation (the OpenAI chat protocol has no equivalent); `'any'` maps to `'required'`, `'tool'` to the named function. |
| `tool_use` blocks | `{type:'tool_use', id, name, input}` in assistant history | `input` is parsed back to JSON-object `arguments` when translated (parse failure degrades to `{}`). |
| `tool_result` blocks | `{type:'tool_result', tool_use_id, content}` in user messages | Consecutive results coalesce into one user message per Anthropic's turn rule. |

Native passthrough on providers with a native `messages()` method;
translated to OpenAI tools on chat-only providers. Responses carry
`tool_use` blocks + `stop_reason: 'tool_use'`; streams emit
`content_block_start` / `input_json_delta` / `content_block_stop` per
accumulated call.

### Responses surface — `POST /v1/responses`

The OpenAI Responses-protocol route, served by every connector: natively by
providers that speak Responses upstream, emulated through chat completions
otherwise. It streams (`stream: true`) and carries the full function-calling
loop — the two subsections below.

#### Streaming

`stream: true` serves an SSE response in one of three honest tiers, so every
model streams on this route:

- **Native passthrough** — the two connectors whose upstream speaks Responses
  SSE: `openai` (api.openai.com) and `perplexity` (the Agent API). Upstream
  events are forwarded verbatim — event names, payloads, and vendor quirks
  included.
- **Translated from chat** — every connector with a streaming chat method
  (`deepseek`, `grok`, `kimi`, `minimax`, `mistral`, `nim`, `openrouter`,
  `qwencloud`, `anthropic/claude-*` via its chat bridge, the `*-web`
  web-session bridges, `openai-compatible` + its endpoints): chat chunks are
  translated to the same Responses event family locally, flushed incrementally
  as the provider produces them.
- **Buffered minimal lifecycle** — connectors with no streaming method on
  either surface (`codex`, `openai-subscription`, `zai-subscription`): the
  complete answer arrives as `response.created` → one full-text
  `response.output_text.delta` → `response.completed`.

Pre-flight failures (bad gateway key, unknown model, vendor 4xx, the tools
gate below) still reach the regular JSON error envelope; failures after the
stream has started arrive in-band as a named `event: error` frame and the
stream ends.

#### Wire format

Named SSE events — `event: <type>` + `data: <json>` — with **no `[DONE]`
sentinel**: the stream simply ends after `response.completed`. On native
OpenAI the sequence is (pinned live 2026-10-09):

```
event: response.created
event: response.in_progress
event: response.output_item.added       (the message item opens)
event: response.content_part.added
event: response.output_text.delta       ×N — the tokens
event: response.output_text.done
event: response.content_part.done
event: response.output_item.done
event: response.completed               (usage inside the final response object)
```

Tool calls add `response.function_call_arguments.delta` / `.done` frames
between the item frames. `usage` is `{input_tokens, output_tokens}` inside
the `response` object of `response.completed`. Translated streams emit the
same event family (reasoning deltas ride `response.reasoning_text.delta`
where the provider produces them); the buffered tier emits the minimal
three-event subset above. Perplexity's quirks pass through untouched: tool
calls arrive whole in `output_item.added` (no argument-delta events), and its
`response.completed` usage carries a USD `cost` breakdown.

#### Tools

`POST /v1/responses` carries the function-calling loop in flat Responses
shapes (the Responses protocol, not the nested chat shapes):

| Field | Shape | Notes |
| --- | --- | --- |
| `tools` | `[{type:'function', name, description?, parameters?, strict?}]` | Flat defs — forwarded verbatim on Responses-native providers; translated to nested chat tools on emulated providers (`strict` is dropped there — chat has no such knob). |
| `tool_choice` | `'auto' \| 'none' \| 'required' \| {type:'function', name}` | |
| `reasoning` | `{effort}` | Same effort ladder as the other surfaces. |
| `function_call` item | `{type:'function_call', call_id, name, arguments}` in `input` | The model's tool call, echoed back. |
| `function_call_output` item | `{type:'function_call_output', call_id, output}` in `input` | The tool result, correlated by `call_id`. |

Responses carry `output` items — the assistant `message` first, then one flat
`function_call` item per call (`call_id` is what clients echo back) — plus
`usage` when the provider reports one. `output_text` stays the flattened
text, so pre-tools clients keep working; `output`/`usage` carry the
structured result.

End-to-end (buffered for brevity; a streamed turn emits the same result as
its item/completed events):

```bash
# 1. Ask with a tool:
curl http://127.0.0.1:3000/v1/responses \
  -H 'authorization: Bearer dev-local-key' \
  -H 'content-type: application/json' \
  -d '{
    "model": "openai/gpt-6.1-sol",
    "input": "What is the weather in Osaka?",
    "tools": [{"type":"function","name":"get_weather","description":"Current weather",
               "parameters":{"type":"object","properties":{"city":{"type":"string"}},"required":["city"]}}]
  }'
# → {"id":"resp_…","object":"response","status":"completed","model":"openai/gpt-6.1-sol",
#    "output_text":"",
#    "output":[{"type":"function_call","call_id":"call_…","name":"get_weather",
#               "arguments":"{\"city\":\"Osaka\"}"}],
#    "usage":{…}}

# 2. Run the tool, send the result back keyed by call_id:
curl http://127.0.0.1:3000/v1/responses \
  -H 'authorization: Bearer dev-local-key' \
  -H 'content-type: application/json' \
  -d '{
    "model": "openai/gpt-6.1-sol",
    "input": [
      {"role":"user","content":"What is the weather in Osaka?"},
      {"type":"function_call","call_id":"call_…","name":"get_weather","arguments":"{\"city\":\"Osaka\"}"},
      {"type":"function_call_output","call_id":"call_…","output":"21°C, clear"}
    ],
    "tools": [{"type":"function","name":"get_weather","parameters":{…}}]
  }'
# → the final answer in output_text / output
```

The same capability gate as the other surfaces runs before any mapping:
`tools` aimed at a provider without `supportsTools` answers **HTTP 400**
`unsupported_operation` (`Unsupported operation: responses.tools`) — never a
silently dropped `tools` field. Buffered, streamed, and emulated requests all
pass the gate; the `*-web` bridges other than `qoder-web`, `mimo`,
`codex`, `openai-subscription`, and `zai-web` are refused here honestly.

Deliberately out of scope for v1: native Responses **upstreams** for
`grok`/`minimax` (their `/v1/responses` requests still ride the chat
emulation), `parallel_tool_calls`, and reasoning output items beyond
`response.reasoning_text.delta`.

### `/v1/ai/generate` — no tools on the unified surface

`POST /v1/ai/generate` takes **no `tools` field** — tools on the unified
surface are v1 out of scope and its schema doesn't accept one. Use the
chat-completions, messages, or responses routes when a model needs tools
(see [Function calling (tools)](#function-calling-tools)).

### `GET /v1/ai/schema`

Self-describing document: gateway auth guide, live provider and model
catalogs, and every endpoint (unified + OpenAI/Anthropic-compatible) with
JSON Schemas for request/response bodies.

### `GET /v1/ai/providers`

Provider catalog: `enabled` state, `auth` (methods, preferred, env vars,
OAuth flow), `capabilities`, `credentialConfigured`, and the provider's
models. Use it to decide between `ai.login(...)`, setting an API key, or
nothing at all.

### `GET /v1/ai/models[?provider=zai-subscription]`

Model listing with `provider`, upstream `providerModel`, and `aliases`.

Dynamic catalogs: when the zai-web provider is enabled, its model list is
auto-synced from the sidecar's live `/v1/models` (60 s TTL, refreshed lazily
on read) and merged into `/v1/models`, `/v1/ai/models`, `/v1/ai/providers`,
and the schema document. Any `zai-web/<id>` also resolves immediately without
waiting for a sync, so brand-new upstream models work right away.

### Credentials API

```bash
# Set a credential by API (persisted encrypted when a passphrase is configured):
curl -X PUT http://127.0.0.1:3000/v1/ai/credentials/zai-subscription \
  -H 'authorization: Bearer dev-local-key' \
  -H 'content-type: application/json' \
  -d '{"type":"api-key","value":"<your-key>"}'

# Masked listing (type + hint like "***last4" + source, never the value):
curl http://127.0.0.1:3000/v1/ai/credentials -H 'authorization: Bearer dev-local-key'

# Remove an API-set credential:
curl -X DELETE http://127.0.0.1:3000/v1/ai/credentials/zai-subscription \
  -H 'authorization: Bearer dev-local-key'
```

OAuth credentials may include `metadata` (`accountId`, `email`), which is
persisted alongside the encrypted value.

### OAuth login API

```bash
curl -X POST http://127.0.0.1:3000/v1/ai/providers/openai-subscription/login \
  -H 'authorization: Bearer dev-local-key'
# → {"loginUrl":"https://auth.openai.com/...","redirectUri":"http://localhost:3000/v1/ai/auth/callback"}
```

Open `loginUrl` in a browser; after consent the provider redirects to the
gateway's `/v1/ai/auth/callback`, which exchanges the code and stores the
credentials. The gateway acts as its own OAuth (PKCE) client. The equivalent
library call is `ai.login('openai-subscription')`, and the interactive CLI
remains: `npm run auth:openai-subscription`.

## Provider auth model

Each provider uses its best available auth:

| Provider | Preferred auth | How to configure |
| --- | --- | --- |
| `anthropic` | OAuth (Claude) | Sign in with Claude Code (miaw-token reuses its Keychain/file credentials, auto-refreshed), run the browser sign-in (`ai.login('anthropic')`, the browser-login endpoint, `npm run setup claude` — a PKCE flow through Claude Code's public OAuth client), or set `ANTHROPIC_AUTH_TOKEN`; `ANTHROPIC_API_KEY` as fallback. |
| `openai-subscription` | OAuth (PKCE browser flow) | `ai.login(...)`, the login endpoint, or `npm run auth:openai-subscription`. Tokens auto-refresh. |
| `zai-subscription` | API key | `ZAI_SUBSCRIPTION_API_KEY`, library `credentials`, or the credentials API. |
| `zai-web` | API key | Run the GLM-Free-API sidecar with your chat.z.ai session token, then set `ZAI_WEB_API_KEY` to the sidecar's `AUTH_TOKEN` (`ENABLE_ZAI_WEB_PROVIDER=true`; see [ZAI-WEB-GUIDE.md](./ZAI-WEB-GUIDE.md)). Serves both OpenAI- and Anthropic-compatible endpoints; models auto-sync from the sidecar. |
| `openai` | API key | `OPENAI_API_KEY`, library `credentials`, or the credentials API. |
| `codex` | external | `codex login` (credentials stay in the Codex CLI). |

## Credential precedence

Credentials resolve in this order; the first layer with a value wins:

1. **Library** — `new MiawAI({ credentials: {...} })`.
2. **API** — `PUT /v1/ai/credentials/:provider` (RuntimeCredentialManager).
3. **Env / OS** — `EnvCredentialStore`: env vars, Claude Code credentials
   (macOS Keychain or `~/.claude/.credentials.json`), and the ChatGPT
   subscription token file (`~/.miaw-token/openai-subscription.json`), each
   with automatic OAuth refresh where applicable.

`GET /v1/ai/credentials` reports which layer is winning (`source`) plus a
masked `hint` — raw values are never returned by any endpoint.

### Encrypted persistence for API-set credentials

When `MIAW_CREDENTIALS_DB_PASSPHRASE` is set, credentials set via the API (or
`ai.setCredential`) persist to an AES-256-GCM encrypted SQLite database at
`MIAW_CREDENTIALS_DB_PATH` (default `~/.miaw-token/credentials.db`) and
survive restarts. Without a passphrase they are kept in memory for the
lifetime of the process only.

## Error mapping

| Condition | HTTP | `error.code` |
| --- | --- | --- |
| Missing/invalid gateway key | 401 | `invalid_api_key` |
| Both/neither of `prompt`/`messages`, provider mismatch, bad credential payload | 400 | `invalid_request` |
| Unknown model | 404 | `model_not_found` |
| Provider not enabled | 503 | `provider_unavailable` |
| Unsupported operation (e.g. login on a non-OAuth provider) | 400 | `unsupported_operation` |
