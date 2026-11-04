# Audio roadmap (internal)

Working notes for the audio campaign across all 33 connectors as framed
2026-10-26. Audio is the last unwired modality (coverage report §0 Open +
§3b). Not part of the published site. Researched 2026-10-26 against live
sources: authenticated `/models` probes with our own `.env` keys (ground
truth for id existence), zero-cost route-existence probes (empty-body POSTs
that stop at param validation), and official vendor docs. Companion to
`PROVIDER-ROADMAP.md` (chat) and `IMAGE-GENERATION-ROADMAP.md` (images) —
this file owns everything speech: `POST /v1/audio/speech` (TTS),
`POST /v1/audio/transcriptions` (ASR), and the chat-with-audio lanes.

**Update this file when live verification during implementation changes any
constant** — same discipline as the other roadmaps. Each provider section
below is the spec for its implementation session; facts marked ⚠ *verify
live* come from third-party sources or undocumented surfaces and must be
confirmed with our own key before being treated as truth.

## Current state (2026-10-26)

**Phase C-3 RESOLVED 2026-10-28 (the conditionals — AUDIO CAMPAIGN
COMPLETE)**: gemini **DEFERRED** per PC-9 (the connector is image/audio-only
by design — no chat method exists; wiring chat-with-audio would mean adding
a gemini chat lane, its own campaign-grade round — NOT bolted on here; the
interactions audio-block dialect stays live-pinned, re-open = a gemini
chat-surface round) · the compat lane **WIRED HERMETIC on both presets**:
**deepinfra** (public-/models id-verify 2026-10-28: the Voxtral pair present
with in-catalog per-second `input_seconds` pricing — $0.001 Mini / $0.003
Small per audio minute, matching the spec-time model-page pin; 174-id sweep
found NO omni or other new audio-chat ids; `input_audio` verbatim dialect,
vLLM-style presumption ⚠) + **siliconflow** (docs RESTORED — the EN
chat-completions reference now documents `audio_url` content parts for the
Qwen3-Omni series, "recommend ≤30 seconds"; the public models page lists
the 30B-A3B trio — Instruct + Thinking curated statics, Captioner left out;
`audio_url` re-type dialect sharing nim's live-pinned shape; api /models
STILL auth-walled keylessly) + custom self-hosted hosts (the `input_audio`
passthrough — the speech/TTS posture). Code: per-preset chat-audio dialect
table + `audioChatModels` statics (`kind:'chat'` + `audioInput`, PC-5) +
preset-gated `supportsAudioInput` (the other ten presets keep the PC-4
honest-400) + capability claims + the voxtral/omni/asr families dropped
from live /models sync. **No live spend — the keyless presets' standing
posture; ⚠ both dialects pin live if a key ever lands.** connectors-with-
audio-input **6 → 7**. Campaign tally: **TTS/ASR on 10 connectors +
audio-input chat on 7 + every conditional resolved with evidence** (hunyuan
mall RED, nim hosted ASR RED, gemini deferred, cohere + groq-terms as the
two standing external riders). Offline suite 2301/142 green.

**Phase C-2 SHIPPED + LIVE-VERIFIED 2026-10-28 (the three native
dialects)**: qwencloud, mimo, nim join the audio-input set —
**connectors-with-audio-input 3 → 6**; every C-1 lane re-verified green in
the same battery. The wires, exactly per the translation table:
**qwencloud** (omni statics `qwen3.5-omni-flash`/`-plus` +
`qwen3.8-omni-flash`, `kind:'chat'` + `audioInput`; the hub's b64 wraps as
a `data:audio/<mime>;base64,…` URL inside `input_audio.data` with `format`
alongside — live pins: all three generations transcribe verbatim with
**`audio_tokens: 23` on every one** (~1.0–1.6s on flash, voice
characterized); `enable_thinking` is NOT sent on omni ids — the thinking
switch stays the qwen3 text lane's; the dynamic /models sync now drops
`omni` so the statics are the only catalog path, PC-5) · **mimo** (the
V2.6 chat trio gains `audioInput` — V2.6 landed natively audio-capable;
verbatim `input_audio` b64+format, the V2.5-ASR no-text rule is that
lane's, not chat's; live pins: flash + pro transcribe verbatim,
`audio_tokens` 23–24 across runs, spec-round number 22 — the count drifts
±2 with the re-minted fixture, the transcript is the stable evidence) ·
**nim** (static `nim/nvidia/nemotron-3-nano-omni-30b-a3b-reasoning`; the
whole audio part RE-TYPES to `audio_url` data-URL — the silently-dropped
`input_audio` trap the PC-4 gate exists for; live pins: transcript
verbatim + voice/tone characterization in ~9s, **NO
`prompt_tokens_details.audio_tokens` block** — usage reports plain
prompt/completion only; a transcript-only verification lane, the meter
passthrough stays defensive if NVIDIA meters later). Audio-token metering
now surfaces on all three sync + SSE closing chunks. The
`'audio-input'` capability joins the three ai-catalog descriptors.
Remaining: C-3 conditionals (gemini PC-9 scope call, compat-deepinfra
keyless posture, siliconflow re-check).

**Phase C-1 SHIPPED + LIVE-VERIFIED 2026-10-28 (hub lane + the passthrough
trio)**: the hub content-parts lane is real — `ChatMessage.content` is
`string | parts[]` (canonical internal audio part
`{type:'audio', data:b64, format:'wav'|'mp3'}`), the boundary
(`packages/core/src/chat-content-parts.ts`) normalizes all three client
shapes (input_audio b64 · input_audio data-URL-in-data · audio_url
data-URL), and three wires serve it: **openai** (gpt-audio-1.5 +
gpt-audio-mini statics), **openrouter** (curated shortlist), **mistral**
(voxtral-small-latest) — all verbatim `input_audio` passthrough.
**connectors-with-audio-input: 0 → 3.** Live through the gateway on a
freshly minted + whisper-verified marigold fixture, PC-10 discipline
(transcript content + `usage.prompt_tokens_details.audio_tokens`, never
self-report — gpt-audio-1.5 claimed "no audio provided" while metering
audio_tokens 38, twice): openai pair meters 35 (mini transcribes
"Marigold, 72"), OR qwen3.8-omni-flash transcribes verbatim but meters 0
(transcript is that lane's evidence), OR gpt-audio-mini via audio_url
meters 35 while canned-deflecting, mistral voxtral-small-latest meters
**375** (the exact battery number) with verbatim transcript. Streaming
lanes ride unchanged (audio in, text out, meter on the closing chunk).
Honest-error battery: flac/bogus-b64/http-URL/image-part/mime-mismatch/
unknown-type/PC-7 modalities+audio keys/responses+messages surface pins —
all named 400s; the PC-4 gate names the audio-capable connectors
(deepseek/anthropic probes verified). Three live-round DROPS pinned:
**inkling** (Together rejects BOTH our wav "Ill-formed WAVE file" AND mp3
"only WAV"), **nemotron-omni:free** (404 "No endpoints found matching
your data policy (Free model training)" — structurally incompatible with
the immutable `data_collection:'deny'`), **voxtral-mini-latest** (upstream
400 "Invalid model" — the id does not exist). Bonus fix: the
`/v1/responses` input schema's string-before-array anyOf silently 400'd
every SINGLE-ELEMENT input array (ajv coerceTypes — pre-existing, now
array-first). C-2 (qwencloud/mimo/nim dialects) is next.

**Part C SPECCED 2026-10-27 (design pass, docs-only — the campaign's
last open design item)**: chat-with-audio is now a full executable spec
(the Part C section below) built on a live dialect battery — one
whisper-verified 3.5s speech fixture ("The secret phrase is marigold
seventy-two", made through the Phase-0 TTS lane) probed every funded
candidate, **seven lanes GREEN with dialects live-pinned**: openai
(`input_audio` b64 verbatim; `/v1/responses` live-400s "Audio input is
not available" — chat/completions-only even upstream), mistral voxtral
(verbatim b64, audio_tokens 375, transcript quoted right after a canned
"unable to hear" line), openrouter (verbatim passthrough; openai/gpt-
audio-mini SERVES via OR — the images-lane openai/* 401 trap does not
extend to audio chat), qwencloud omni (`data` = data-URL inside
`input_audio`, the ASR-lane quirk), **mimo-v2.6 (V2.6 LANDED on the
native catalog — audio-input chat green, un-retiring the family for the
chat half; the V2.5 tts/asr retirement flag stands separately)**, nim
(`audio_url` data-URL re-verified on speech), and gemini (interactions
`{type:'audio', data:b64, mime_type}` block on regular chat models —
pinned but the connector has NO chat method → conditional). Standing
verdict changes: OR's audio-input catalog drifted 5 → ~20+ ids;
deepinfra hosts both Voxtral chat models ($0.003/min, keyless preset).
Verdicts: **6 wireable** (openai, openrouter, mistral, qwencloud, mimo,
nim) + conditionals (gemini behind a chat-lane scope decision,
compat-deepinfra behind the keyless posture, siliconflow doc-check);
audio-OUTPUT chat ruled OUT of scope v1 (the TTS surface covers it —
decision PC-7). Phases C-1 (hub content-parts lane + the passthrough
trio) → C-2 (three native dialects) → C-3 (conditionals). The hub is
text-only today (`ChatMessage.content: string`) — the content-parts
lane is the campaign's one architectural add. No code this round;
no catalog changes.

**Phase 4 RESOLVED 2026-10-27 (specs #11–#13 — the conditionals round;
CAMPAIGN COMPLETE at 10 connectors, no new wires)**: every conditional
probed on our funded keys, all three parked with live evidence —
**hunyuan mall = RED** (the audio ids are listed+priced on our key but no
public serving lane exists: chat 400s "model or service ID … does not
exist", `/v1/audio/*` 404s, the `/api/` async family is video-only, and
the `/wand/` router's audio service skeleton — `tts`/`dubbing`/
`minimax-tts`, submit-POST/query-GET grammar — rejects every action form
with `action "…" not allowed`; no docs anywhere in CN/intl/CLI/community —
spec #11 below), **nim hosted ASR = RED** (the whole `/v1/asr/` family
404s on ai.api.nvidia.com — canary-1b/-asr/-v2/-flash AND parakeet +
whisper controls; the build.nvidia.com ASR catalog is downloadable-only
today — spec #12), **cohere = still parked** (no `COHERE_API_KEY` in
`.env` at round start — spec #13 unchanged). Two riders re-checked free:
**groq orpheus TTS still account-blocked** on the console terms gate
(`model_terms_required` re-probed 2026-10-27 — dedi's one-click acceptance
still pending, both models), and the **nim omni audio-input probe came
back GREEN** — `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning` accepts
audio on the integrate chat lane ONLY as `{"type":"audio_url","audio_url":
{"url":"data:audio/wav;base64,…"}}` (the OpenAI `input_audio` part shape
is syntactically accepted but SILENTLY DROPPED — the model answers "I
cannot hear any audio"; the audio_url data-URL form answered a correct
description of the probe beep, 200/4.8s) — pinned as the Part C lead-in
below, NOT wired this round. Remaining work in the campaign: Part C
chat-with-audio (now with the nim dialect pinned) + the two external
riders (groq console terms acceptance, cohere funded key).

**Phase 3 SHIPPED + LIVE-VERIFIED 2026-10-27 (spec #10 — the generic
lane)**: `openai-compatible` audio passthrough — `speechGeneration` +
`speechTranscription` on the provider with a per-preset dialect table
(groq wav-only/200-char/alloy→troy, deepinfra on the `/v1` audio-base
override + drop-alloy voice, siliconflow CosyVoice2 model:voice TTS-only,
sambanova Whisper-Large-v3 ASR-only json/text) + `audioModels` config
curation (the imageModels analog) + `kind:'audio'` statics + capability
claims gated on the dialect table (custom hosts claim both halves —
passthrough; audio-less presets claim neither). Live on the funded
GROQ key through the gateway: both whisper ASR statics × json /
verbose_json / text (srt/vtt pre-wire 400 matches groq's native enum
EXACTLY — `[json text verbose_json]`); the orpheus TTS pair reached
but **account-blocked on Groq's console terms gate
(`model_terms_required`)** — happy-path TTS rides dedi's one-click
console acceptance (both models). Keyless lanes hermetic-only by choice
(the standing preset posture): deepinfra statics id-verified against
its public /models, siliconflow/sambanova docs-derived. **Connectors
serving audio: 10 (openai, grok, openrouter, mistral, minimax +
token-plan twin, gemini, mimo, qwencloud, zai, openai-compatible).**
Remainder: Phase 4 conditionals (hunyuan mall probe-first, nim canary
probe-first, cohere funded-key rider) + Part C chat-audio.

**Phase 2 SHIPPED 2026-10-27 (specs #6–#9, all four native-dialect
connectors)**: `gemini` (TTS on the same Interactions connector — the
dialect live-corrected to `structured_speech_config.speakers:[{voice:"<Name>"}]`,
wav-only, statics `gemini/gemini-3.8-flash-tts` + `-flash-lite-tts`);
`mimo` (TTS+ASR chat dialect on the retirement-flagged V2.5 ids — alive
at wiring, statics `mimo/mimo-v2.5-tts` + `mimo/mimo-v2.5-asr`);
`qwencloud` (TTS on multimodal-generation + ASR live-found on the
chat-compatible lane, statics `qwencloud/qwen3-tts-flash` +
`qwencloud/qwen3-asr-flash`); `zai` (glm-asr-2512 multipart, the
image-only connector's first non-image capability — clean, no special
handling). **Connectors serving audio at Phase 2 close: 9.**

**Phase 1 SHIPPED 2026-10-26** (specs #2–#5): the four quick-win
connectors serve audio through the gateway, live-verified on our funded
keys — `grok` (model-less `/v1/tts`+`/v1/stt`, statics `grok/grok-tts` +
`grok/grok-voice-transcribe-2.0`), `openrouter` (Audio APIs, announced set
drifted live-pinned: gemini-3.1-flash-tts-preview pcm-only TTS +
whisper-large-v3/chirp-3 ASR), `mistral` (Voxtral TTS JSON+b64 + ASR
envelope), `minimax` + token-plan twin (t2a_v2 hex-audio TTS on the
speech-2.8 generation, twin inherited with 0 draw on both quota windows).
**Connectors serving audio at Phase 1 close: 5.**

**Phase 0 SHIPPED 2026-10-26**: `/v1/audio/speech` (raw-bytes TTS) +
`/v1/audio/transcriptions` (multipart ASR, `@fastify/multipart`, 25MB cap)
are live on the gateway; the aggregator carries
`speechGeneration`/`speechTranscription` + the campaign DEFAULT_* constants
(`openai/gpt-4o-mini-tts` / `alloy` / `mp3` / `whisper-1` / `json`); the
`openai` connector serves both (near-passthrough, TTS trio + ASR trio
statics `kind:'audio'`); `/v1/audio/translations` answers the honest
non-goal 400; every connector without the methods gets the structural
400 `unsupported_operation` gate. Both directions live-verified through
the gateway on our funded key (spec #1 pins below). Before this round
nothing audio existed anywhere (the rest of this paragraph documents that
baseline): no audio content-part handling on chat, and the aggregator's
dynamic-sync filters deliberately drop audio/tts/realtime/voice families
from the chat catalogs (`packages/core/src/aggregator.ts:383-421`:
qwencloud, deepseek, openrouter, grok filter `audio|tts|realtime|voice`;
mimo allowlists its 3 curated chat ids; mistral's curated list keeps chat
only — `models.ts:984`). Those filters stay exactly as they are: **audio
models enter the catalog as curated statics, never via filter loosening**
(image-campaign decision #6, unchanged here).

Scope taxonomy used throughout: **TTS** (text→speech synthesis) / **ASR**
(speech→text transcription) / **audio-input chat** (voice as a chat content
part) / **audio-output chat** (model emits speech in a chat turn) /
**music** (song generation) / **realtime** (bidirectional streaming voice
sessions — WebSocket/WebRTC; a *deliberate non-goal* for this gateway's
HTTP surface, see decision #9).

## Capability matrix — all 33 connectors

Verdicts researched 2026-10-26. "Key in hand" = a credential in `.env` /
sidecar today already works for the audio path, no user action needed.
Live-probe evidence is from this round unless noted.

| Provider | Tier | Upstream audio capability | Path | Key in hand | Verdict | Phase |
| --- | --- | --- | --- | --- | --- | --- |
| `openai` | API | full suite — TTS (`tts-1`, `tts-1-hd`, `gpt-4o-mini-tts`; 13 voices + custom), ASR (`whisper-1`, `gpt-4o-transcribe(-diarize)`, `gpt-4o-mini-transcribe`, `gpt-transcribe`, `gpt-live-transcribe`), chat-audio (`gpt-audio-1.5`/`gpt-audio-mini`), realtime family | `POST /v1/audio/speech` + `/v1/audio/transcriptions` on api.openai.com — the protocol reference | ✅ | ✅ **WIRED + LIVE-VERIFIED 2026-10-26 (Phase 0, spec #1)** — the reference round: TTS trio + ASR trio statics, both directions through the gateway, all 6 formats + all 5 response formats probed | **0 ✅** |
| `grok` (xAI) | API | **TTS + ASR both** (invisible to /models — endpoint APIs, no catalog ids): TTS `POST /v1/tts` (text ≤60k chars, voice_id eve/ara/rex + voices-list endpoint, required BCP-47 `language` 20 langs, codec mp3/wav/pcm/mulaw/alaw, speed 0.7–1.5, replace-map respellings, raw-byte response; `with_timestamps` JSON variant); ASR `POST /v1/stt` multipart (model `grok-voice-transcribe-2.0`, file ≤500MB or url, diarize per-word speaker, keyterms ≤100, filler_words, multichannel, words[] timestamps) | api.x.ai/v1/tts + /v1/stt, same `XAI_API_KEY` | ✅ | ✅ **WIRED + LIVE-VERIFIED 2026-10-26 (Phase 1, spec #2)** — statics `grok/grok-tts` + `grok/grok-voice-transcribe-2.0`; voice-less requests map alloy→eve; mp3/wav/pcm honored; per-word words[]/segments/srt/vtt | **1 ✅** |
| `openrouter` | API | **Audio APIs announced**: `/api/v1/audio/speech` (TTS: `openai/gpt-4o-mini-tts-2025-12-15`, `google/gemini-3.1-flash-tts-preview`, `mistralai/voxtral-mini-tts-2603`; raw byte stream; response_format mp3\|PCM only) + `/api/v1/audio/transcriptions` (STT: `openai/whisper-large-v3` served via Groq, `openai/gpt-4o-transcribe`, `openai/gpt-4o-mini-transcribe`, `google/chirp-3`; `input_audio` JSON or multipart); plus audio-INPUT chat models in catalog (gpt-audio, voxtral-small, qwen3.8-omni-flash, nemotron-omni — 5 of 467 ids, already correctly filtered from chat sync) | openrouter.ai/api/v1/audio/* — same connector/`OPENROUTER_API_KEY`, path analog of the /api/v1/images lane | ✅ | ✅ **WIRED + LIVE-VERIFIED 2026-10-26 (Phase 1, spec #3 — announced set DRIFTED: only gemini tts + whisper/chirp ASR serve)** | **1 ✅** |
| `mistral` | API | **Voxtral = TTS + ASR + audio-input chat** (17 voxtral ids live on our key): TTS `POST /v1/audio/speech` (input, voice_id, response_format pcm\|wav\|mp3\|flac\|opus, stream SSE, `ref_audio` zero-shot cloning, phoneme_hints; response JSON `audio_data` b64) — `voxtral-mini-tts-3/-latest`, ~30 voices, **$0.016/1k chars**; ASR voxtral transcription endpoint + voxtral-small audio-input chat | api.mistral.ai/v1/audio/*, same `MISTRAL_API_KEY` | ✅ | ✅ **WIRED + LIVE-VERIFIED 2026-10-26 (Phase 1, spec #4 — voices = 6 ivc paul presets only, pvc 400s 3051; strict schema 422s speed; ASR ignores response_format, no timestamps)** | **1 ✅** |
| `minimax` | API | **TTS only**: `t2a_v2` (+ `t2a_pro`, + async long-TTS guide) — **route live-proven on our key 2026-10-26** (model-only body → in-band 2013 "missing required parameter: text" = past auth on both the PAYG and Subscription keys); `speech-02-hd`/`-turbo` (2.6/2.8 exist as products — TokenHub even hosts speech-2.8; ⚠ whether the t2a_v2 model enum accepts 2.x ids, pin live); voice_setting{voice_id,speed,vol,pitch} + audio_setting{sample_rate,bitrate,format,channel}; `output_format: url\|hex` with **hex the default**; streaming = hex PCM chunks. **No ASR** (live 404 on /v1/audio/transcriptions; /models carries no speech ids) | api.minimax.io/v1/t2a_v2, same `MINIMAX_API_KEY` | ✅ | ✅ **WIRED + LIVE-VERIFIED 2026-10-26 (Phase 1, spec #5 — hex-audio t2a_v2, 8-id enum incl. 2.x, twin inherited, draws on neither quota window)** | **1 ✅** |
| `minimax-token-plan` | Sub-key | same t2a_v2 — **Subscription Key ACCEPTED live 2026-10-26** (same past-auth param error as PAYG); inherits the minimax audio method like it inherited images | same endpoint | ✅ | ✅ **WIRED + LIVE-VERIFIED 2026-10-26 (rides the minimax round — twin statics inherited, 0 draw on both quota windows)** | **1 ✅** |
| `gemini` | API | **TTS on the Interactions API — the SAME surface our image-first connector already speaks** (`POST /v1beta/interactions`): `response_format:{type:'audio'}` + `generation_config.speech_config` (single `[{voice}]` / multi `{speakers:[...]}`), unary → WAV (RIFF 24kHz mono 16-bit), streaming → raw PCM; models `gemini-3.8-flash-tts` + `gemini-3.8-flash-lite-tts` (+3.1-flash-tts-preview, 2.5 pair) — all live on our key; 30 prebuilt voices + Extended Voice Library + voice design/replication (non-goals). Audio-INPUT: interactions `{type:'audio', data\|uri, mime_type}` blocks, 32 tokens/sec, 20MB inline — the ASR-via-chat stretch. `gemini-omni-1.1-flash` is VIDEO-with-audio generation (out of scope, not an audio-chat model) | generativelanguage.googleapis.com/v1beta/interactions, same `GEMINI_API_KEY` | ✅ | ✅ **WIRED + LIVE-VERIFIED 2026-10-27 (Phase 2, spec #6)** — statics `gemini/gemini-3.8-flash-tts` + `-flash-lite-tts`; dialect live-corrected: `generation_config.structured_speech_config.speakers:[{voice:"<Name>"}]` with the voice a plain STRING (the classic nested prebuilt_voice_config form 400s); wav-only honest-400 (incl. the route's mp3 default — the OR pcm-only posture); alloy→Kore; ~200KB wav in 6.3–7.0s | **2 ✅** |
| `mimo` | API | **TTS + ASR on a chat-completions dialect** (4 ids live on our key today — the whole audio family rides the V2.5 series): TTS `mimo-v2.5-tts` on `/v1/chat/completions` — text goes in an **assistant**-role message, style in a user message, request `audio:{voice, format: wav\|pcm16}` → `choices[0].message.audio.data` b64 (stream: `delta.audio` PCM16LE 24kHz chunks); 8 built-in voices (冰糖/茉莉/苏打/白桦 zh, Mia/Chloe/Milo/Dean en, mimo_default); `-tts-voiceclone` (data-URI sample ≤10MB) + `-tts-voicedesign` variants; **free for a limited time**. ASR `mimo-v2.5-asr` — single `input_audio` content part (mp3/wav only), **$0.074/hour**. ⚠ RETIREMENT RISK: v2.5 *text* models retired 2026-10-21; audio ids still served today but the family is one notice from death | api.xiaomimimo.com/v1/chat/completions, same `MIMO_API_KEY` | ✅ | ✅ **WIRED + LIVE-VERIFIED 2026-10-27 (Phase 2, spec #7 — ids ALIVE at wiring, re-verify every round)** — statics `mimo/mimo-v2.5-tts` + `mimo/mimo-v2.5-asr`; ASR dialect live-pinned: BARE input_audio part, NO text part (upstream 400 "text prompt is injected by the gateway"); wav-only; alloy→mimo_default; instructions = the style user message | **2 ✅** |
| `qwencloud` | API | **TTS live-proven on OUR host + key 2026-10-26**: `POST maas.qwencloudapi.com/api/v1/services/aigc/multimodal-generation/generation` with `{model:"qwen3-tts-flash"}` → `{"code":"InvalidParameter","message":"The voice property is required."}` (past auth AND model validation — the same multimodal-generation path family as our image lane); dialect `{model, input:{text ≤600 chars, voice ("Cherry", …17 system voices), language_type}}` → `output.audio.{url (WAV, 24h) | data (b64, streaming)}`; ¥0.733924/10k chars intl. ASR: `qwen-audio-3.0-asr-flash` (+3.1 with HTTP-SSE streaming results) on the non-realtime ASR surface + async filetrans variant (⚠ exact path on the maas host — docs describe dashscope-intl, our host mirrors the services tree, pin with one probe). Omni family (qwen3.5/3.8-omni) = audio-input chat (Part C). Realtime/s2s/livetranslate variants = WebSocket non-goals | maas.qwencloudapi.com/api/v1/services/…, same PAYG `QWENCLOUD_API_KEY` (`sk-ws-…`) | ✅ | ✅ **WIRED + LIVE-VERIFIED 2026-10-27 (Phase 2, spec #8 — both lanes)** — statics `qwencloud/qwen3-tts-flash` + `qwencloud/qwen3-asr-flash`; ASR lane live-found: **qwen3-asr-flash on the chat-compatible endpoint with data-URL input_audio** (bare b64 400s; filetrans path+async-header proven but unwired non-goal); TTS OSS-url downloaded server-side; wav-only; alloy→Cherry | **2 ✅** |
| `zai` | API | **ASR only**: `glm-asr-2512` on `POST api.z.ai/api/paas/v4/audio/transcriptions` — multipart `{model, stream, file}`, ≤30s / ≤25MB, same base + PAYG key family as our image connector (docs.z.ai/guides/audio/glm-asr-2512; the llms.txt index confirms **no TTS endpoint exists** — GLM-TTS is open-weights only). ⚠ not in /models (like the image statics — the statics are the catalog) | api.z.ai/api/paas/v4/audio/transcriptions, same `ZAI_API_KEY` (funded — the image round topped it up) | ✅ | ✅ **WIRED + LIVE-VERIFIED 2026-10-27 (Phase 2, spec #9 — the image-only connector gains its FIRST non-image capability)** — static `zai/glm-asr-2512`; multipart `{model, stream:false, file}` → already-OpenAI-shaped envelope `{text, usage}` passthrough; srt/vtt + language/prompt/temperature honest-400; the image-only connector needed NO special handling (statics + capability data flow) | **2 ✅** |
| `openai-compatible` | Generic | per-preset audio, OpenAI-shaped where it exists: **groq** (funded key!) — ASR `whisper-large-v3` $0.111/h + `-turbo` $0.04/h on `/openai/v1/audio/transcriptions`, TTS = `canopylabs/orpheus-v1-english` + `orpheus-arabic-saudi` (the playai-tts replacement, deprecated 2025-12-23) — all 4 ids live on our key today; **deepinfra** — `/v1/audio/speech` TTS + whisper ASR (audio plane on `/v1`, NOT the chat preset's `/v1/openai`); **siliconflow** — `/v1/audio/speech` TTS only (CosyVoice2 `model:voice` ids; ASR lane not OpenAI-shaped, not curated); **sambanova** — ASR only, CamelCase `Whisper-Large-v3`, json/text only (their docs: verbose_json/srt/vtt answer plain text — pre-wired 400 instead), temperature undocumented → 400, ~30s/448-token community ceiling noted in the guide; **novita** — TTS product exists, API shape ⚠ (NOT curated, verify before curating); together/cerebras/fireworks/chutes/nebius/baseten/hyperbolic — no OpenAI-shaped audio | generic `POST {base}/audio/speech` + `/audio/transcriptions` passthrough | 🟡 groq ✅; the rest keyless presets | ✅ **WIRED + LIVE-VERIFIED 2026-10-27 (Phase 3, spec #10)** — dialect table (4 presets) + `audioModels` config + capability claims gated on the table (custom hosts = passthrough both halves); statics: groq orpheus pair + whisper pair, deepinfra Kokoro/Qwen3-TTS + whisper pair (public-/models-verified), siliconflow CosyVoice2, sambanova Whisper-Large-v3; groq ASR live through the gateway (json/verbose_json/text; srt/vtt pre-wire 400 EXACTLY matches groq's native enum `[json text verbose_json]`); groq TTS = **console terms gate (`model_terms_required`) — happy path rides dedi's one-click acceptance**; keyless lanes hermetic by choice (the standing preset posture); the non-chat sync filter gained orpheus/kokoro/cosyvoice/playai families | **3 ✅** |
| `hunyuan` | API | **the multi-vendor audio mall** — live /models on our key today: `indextts-2` (Bilibili zero-shot voice-clone TTS, ~$1.6/1M tokens, documented), `mureka-music-v9` (Kunlun music generation, documented), `wand-dubbing-sts-v1` (timbre-conversion dubbing, documented), plus `hy-asr-3.0-preview`, `wand-asr-v1`, `wand-dubbing-clone-v1/v2`, `minimax-speech-02/2.6/2.8-hd/turbo`, `minimax-voice-clone/design` (in /models, thinner docs) | tokenhub-intl.tencentcloudmaas.com/v1/…, same `HUNYUAN_API_KEY` | ✅ | 🔴 **PARKED 2026-10-27 (Phase 4 probe round — listed but not publicly callable)**: chat lane 400s the ids ("The model or service ID indextts-2 does not exist"); `/v1/audio/speech`+`/transcriptions` = 404 no-route; the `/api/` async family exists for video ONLY (audio models rejected as nonexistent service); the `/wand/` router HAS an audio service skeleton — families `tts`/`dubbing`/`minimax-tts` registered with a `POST /wand/<svc>/<action>` submit + GET query grammar ("submit requires POST") — but every action form probed (`sync`/`async` × v0–v9, ~70 other request_type words) answers `service "…": action "…" not allowed`; CN+intl docs, the TokenHub CLI (TTS explicitly unsupported), and the community publish nothing. Re-probe when the docs grow an audio invocation guide (spec #11) | **4 🔴** |
| `nim` | API | ASR hosted NIMs: `canary-1b(-asr/-v2)` on ai.api.nvidia.com (build.nvidia.com model card; custom non-OpenAI payload ⚠; newer canary-v2/parakeet-v3 NOT yet hosted per NVIDIA forum). Audio-INPUT chat: `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning` — the ONE audio-ish id in the 85-id live /models (⚠ input_audio acceptance on the integrate host, one probe). No hosted TTS | ai.api.nvidia.com/v1/… genai-style endpoints (the image-lane precedent), same `NVIDIA_API_KEY` | ✅ | 🔴 **hosted ASR PARKED 2026-10-27 (Phase 4 probe round)**: the entire `/v1/asr/` family 404s on both hosts (canary-1b/-asr/-v2/-flash + parakeet-tdt-0.6b + whisper-large-v3 controls all "404 page not found") — the build.nvidia.com ASR catalog (10 models) is downloadable-only today, the canary-1b-asr page is Riva-tagged; **omni audio-input GREEN (Part C lead-in, pinned)**: `input_audio` parts are silently dropped (200 but "I cannot hear any audio"), the serving dialect is `audio_url` with a data: URL — the model correctly described the probe beep (spec #12). No hosted TTS, as specced | **4 🔴 (+ Part C lead)** |
| `cohere` | API | **ASR only**: Cohere Transcribe (open-weights Conformer ASR, 14 languages, released 2026-03) served via the **OpenAI-SDK-compatible Audio Transcriptions API** on the compat lane; no TTS | api.cohere.com compatibility lane | ❌ no `COHERE_API_KEY` (the standing rider) | 🟡 **conditional — parked, re-checked 2026-10-27 (Phase 4 round start): still no key in `.env`; wireable the moment the funded-key rider clears; hermetic-first acceptable** | **4 🟡** |
| `anthropic` | API/OAuth | **none** — docs state it outright: "Audio input is not supported; it is ignored and stripped from input" (OpenAI-SDK compat doc); no TTS/ASR products | — | — | N/A — permanent | — |
| `deepseek` + `deepseek-web` | API/Web | none — live /models = exactly 2 text ids; no audio anywhere in docs | — | — | N/A — permanent | — |
| `kimi` + `kimi-web` | API/Web | none — Kimi help center: the API "does not currently support TTS or ASR" (Kimi-Audio is open-weights only); live /models = 5 text ids | — | — | N/A — re-check if Moonshot ships a hosted Kimi-Audio | — |
| `perplexity` | API | none — Agent API is text/search only, no audio surface in docs | — | — | N/A — permanent | — |
| `zai-subscription` | Sub-key | GLM Coding Plan is chat-only; glm-asr-2512 rides the PAYG platform, not the plan | — | — | N/A — permanent (re-check only if the plan bundles audio) | — |
| `qoder` + `qoder-web` | Sub-key/Web | chat-only Forward API / client protocol | — | — | N/A — permanent | — |
| `codex` | CLI sub | coding CLI, text-only transport | — | — | N/A — permanent | — |
| `openai-subscription` | OAuth sub | ChatGPT voice = the GPT-Live/WebRTC app feature; no REST audio surface on the chatgpt backend bridge | — | — | N/A — realtime is a non-goal by decision #9; `openai` serves all OpenAI audio through the real API | — |
| `zai-web`, `qwen-web`, `qwencloud-web`, `deepseek-web`, `kimi-web`, `mimo-web`, `qoder-web` | Web | no capturable audio lane — the bridges are text-SSE chat; the underlying UIs' voice/read-aloud features are app-side players or realtime transports, not chat-SSE payloads | — | — | N/A v1 — re-check only if a UI ships an audio-asset lane inside ordinary chat responses | — |
| `chatgpt-web`, `gemini-web`, `grok-web` | Web (browser/WS) | voice modes are WebRTC/WebSocket realtime products (GPT-Live, Gemini Live, grok voice) — the exact class decision #9 excludes | — | — | N/A v1 — deliberate (realtime non-goal); audio-asset-in-chat-SSE would reopen | — |
| `minimax-web` | Web | agent chat bridge; no audio tool observed in any prior round (the image tool was found 2026-10-12; nothing audio equivalent since) | — | — | N/A v1 — re-check if the agent gains an audio/music tool (the image-tool discovery is the precedent) | — |

Reading of the matrix (final, post-Phase 4): **11 connectors serve
plain TTS/ASR today** (the campaign tallied "10" counting the minimax
twin once; re-based to the twin-separate convention 2026-11-04) —
openai (reference), grok (TTS+ASR), openrouter
(TTS+ASR), mistral (TTS+ASR), minimax + token-plan twin (TTS), gemini
(TTS), mimo (TTS+ASR, retirement-flagged), qwencloud (TTS+ASR), zai
(ASR), and the compat lane (groq preset TTS+ASR live on the funded key —
orpheus TTS behind Groq's console terms gate; keyless presets hermetic by
choice). All three Phase 4 conditionals resolved 2026-10-27 with probe
evidence: hunyuan mall and nim hosted ASR parked red (listed-but-not-
callable / endpoint family gone), cohere still waiting on its funded key.
Everything else is an honest 400 forever, or a realtime/music scope
exclusion. The campaign's remaining living work is the **Part C-3
conditionals** (gemini PC-9 scope call, compat-deepinfra keyless posture,
siliconflow re-check — C-1 and C-2 are shipped, 6 connectors live) and the
two external riders.

## Gateway surface (Part A) — what we expose

Mirror the OpenAI audio API exactly, the same way the image campaign
mirrored `/v1/images/*`:

- **`POST /v1/audio/speech`** (TTS) — body `{model, input, voice,
  response_format, speed, instructions}`; response = **raw audio bytes**
  with the upstream content-type (NOT JSON, NOT b64 — this is the one
  surface whose currency is bytes; see decision #4). `model` is
  `provider/id` everywhere, same convention as images.
- **`POST /v1/audio/transcriptions`** (ASR) — multipart form
  `{file, model, language, prompt, response_format (json default | text |
  srt | verbose_json | vtt), temperature}` → OpenAI-shaped JSON
  (`{text}` minimum; `duration`/`words[]`/`segments` where upstream
  provides them). Multipart parsing is NEW for the gateway —
  `@fastify/multipart`, file cap 25MB (upstream ceilings: zai 25MB,
  OpenAI 25MB; xai's 500MB is not a reason to raise ours).
- **`POST /v1/audio/translations`** — deliberate **non-goal v1**
  (whisper-1-only legacy nicety on OpenAI; no other upstream serves it);
  honest 400 naming the omission. Revisit on user ask.
- **Chat with audio** (content parts `{type:"input_audio", input_audio:
  {data, format}}` on `/v1/chat/completions`, and audio-OUTPUT chat via
  `modalities:["text","audio"]` + `audio:{voice, format}`) — a separate
  follow-up campaign, **Part C** below, exactly like the image campaign's
  edit half. The TTS/ASR rounds never block on it.
- **Realtime** (WebSocket/WebRTC voice sessions — OpenAI gpt-realtime /
  GPT-Live, qwen realtime/s2s/livetranslate, xai WS stt/tts, mistral
  voxtral-realtime, Gemini Live, grok voice) — **permanent non-goal for
  this HTTP gateway** (decision #9). A future bidirectional-media gateway
  would be a different product.

## Delivery phases

Effort-ranked, tiers mixed — each phase is one or more implementation
sessions, shipped + live-verified per repo convention (hermetic suite
green first, then live round through the gateway with our own key).

| Phase | Content | Why this order |
| --- | --- | --- |
| **0 — surface + reference** | gateway routes + aggregator methods + the `openai` provider implementation (TTS trio, ASR quartet; both directions live-verified on our key) + catalog capabilities + `kind:'audio'` plumbing + the honest-400 gate everywhere else | nothing exists today; openai is the protocol reference and the cheapest round (pure passthrough, no dialect) — the campaign's `DEFAULT_*` constants land here — **✅ SHIPPED 2026-10-26 (spec #1 below)** |
| **1 — quick wins** | `grok` (tts+stt, documented contracts, funded key) · `openrouter` (both endpoints, announced + documented) · `mistral` (both endpoints, OpenAI-shaped-ish) · `minimax` + token-plan twin (t2a_v2, route already live-proven on both keys) — optionally the compat groq preset if the passthrough lands early — **✅ ALL FOUR SHIPPED + LIVE-VERIFIED 2026-10-26 (specs #2–#5; openrouter announced set drifted live-pinned — see spec #3); groq preset stays Phase 3** | all four are plain REST on existing connectors with funded keys and documented contracts; zero browser/protocol work |
| **2 — native dialects** | `gemini` (TTS on the SAME interactions connector) · `mimo` (chat-completions audio dialect, V2.5-retirement caveat) · `qwencloud` (DashScope-native TTS proven + ASR one-probe) · `zai` (ASR multipart) | per-provider translation tables, still REST; gemini is nearly free architecturally — **IN FLIGHT 2026-10-27: `gemini` ✅ (spec #6 — dialect live-corrected to structured_speech_config speakers-string) · `mimo` ✅ (spec #7 — ids alive at wiring, bare-input_audio ASR dialect) · `qwencloud` ✅ (spec #8 — TTS OSS-url + ASR live-found on the chat lane) · `zai` ✅ (spec #9 — glm-asr-2512 multipart, image-only connector gains audio cleanly) — PHASE 2 COMPLETE** |
| **3 — generic lane** | `openai-compatible` audio passthrough (per-preset dialect table; groq preset live round, keyless presets hermetic) + Part C chat-audio opener if scheduled (openai `gpt-audio-1.5` + OR audio-input models) | the compat image round's structure replays; chat-audio needs its own design pass (content-part normalization across chat translators) — **✅ SHIPPED + LIVE-VERIFIED 2026-10-27 (spec #10): dialect table groq/deepinfra/siliconflow/sambanova + audioModels config + capability gating; groq ASR fully live (whisper pair × json/verbose_json/text, srt/vtt pre-wire 400 = groq's native enum); groq TTS account-blocked on the console terms gate — one-click rider on dedi; keyless lanes hermetic by choice; connectors-with-audio 9 → 10** |
| **4 — conditional/stretch** | `hunyuan` mall (probe-first: indextts-2 TTS; music = scope decision) · `nim` canary ASR + nemotron-omni (probe-first, preview-NIM caution) · `cohere` ASR (funded-key rider) · scope decisions below | each gated on an unknown — cheap probes first, park on red — **✅ RESOLVED 2026-10-27 (all verdicts, no wires): hunyuan RED (mall skeleton registered, every lane closed — spec #11) · nim ASR RED (whole `/v1/asr/` family 404, catalog downloadable-only — spec #12) + omni audio-input GREEN as the Part C lead-in (`audio_url` data-URL dialect; `input_audio` silently dropped) · cohere still parked (no key — spec #13) · groq orpheus rider re-probed: terms gate STILL up (`model_terms_required`)** |
| **Part C — chat with audio** | input_audio content parts end-to-end: hub content-parts lane + per-provider translation table + honest-400 gate; 6 wires across 3 phases (openai/OR/mistral passthrough → qwencloud/mimo/nim dialects → gemini/compat conditionals); audio-OUTPUT chat OUT of scope v1 | **COMPLETE 2026-10-28** — C-1 + C-2 SHIPPED + LIVE-VERIFIED (hub lane + all 6 wires; connectors-with-audio-input 0 → 6) + C-3 RESOLVED (gemini DEFERRED per PC-9; deepinfra + siliconflow WIRED HERMETIC on the compat lane — audio-input connectors 6 → 7; custom hosts get the input_audio passthrough). Campaign closed: TTS/ASR on 10 connectors + audio-input on 7 + all conditionals evidenced |

**Scope decisions flagged for the user** (defaults chosen, cheap to
reverse): music generation (mureka-music-v9 via hunyuan; qwen mall also
lists fun-music) — *default out, one stretch row in Phase 4*; voice
cloning/design/replication products (mimo voicedesign/voiceclone, minimax
voice-clone/design, gemini voice design/replication, xai custom-voices,
indextts zero-shot) — *default out of v1, plain named voices only*;
dubbing (wand-dubbing-sts-v1) — *out*; realtime — *permanent non-goal*;
server-side audio transcoding (e.g. gemini WAV→mp3 to satisfy a requested
format) — *default honest-400 naming the supported set*, revisit if the
playground wants it.

## Cross-cutting architecture decisions

Numbered, same convention as the other roadmaps — implementation sessions
treat these as settled unless a live round contradicts them (then update
this file first).

1. **Two routes, OpenAI-shaped.** `POST /v1/audio/speech` +
   `POST /v1/audio/transcriptions`, no per-provider audio routes;
   `/v1/audio/translations` is an honest non-goal. Everything translates
   provider-side from the OpenAI param names.
2. **Capability stays structural.** Provider adapters express audio
   support by implementing `speechGeneration` / `speechTranscription`
   (naming follows the `imageGeneration`/`imageEdit` precedent); the
   aggregator's `if (!provider.speechGeneration)` honest-400 gate
   dispatches. Client-visible signal = `PROVIDER_CATALOG` capabilities
   arrays gain `'speech-generation'` / `'speech-transcription'`; audio
   statics carry `kind:'audio'` through `ModelInfo` (the decision-#7
   image plumbing reused as-is). No new booleans on the adapter
   interface.
3. **Param translation table, honest 400s for the untranslatable.**
   `voice` dialects per provider (OpenAI 13 voices; grok voice_id +
   REQUIRED language → provider sends `auto` when the client didn't say;
   minimax voice_setting{voice_id,speed,vol,pitch} — gateway `speed`
   maps in, `vol`/`pitch` have no gateway knob; mistral voice_id; gemini
   speech_config voiceName; qwen input.voice; mimo 8-voice set; OR
   per-model voices). `response_format` honored-or-400 naming the
   supported set (grok mp3/wav/pcm/mulaw/alaw; mistral
   pcm/wav/mp3/flac/opus; minimax mp3/wav/flac via audio_setting.format;
   gemini wav-only unary; qwen wav; mimo wav/pcm16) — **no silent format
   substitution, no server-side transcoding v1**. `instructions`
   honored only where upstream has it (openai gpt-4o-mini-tts; OR passes
   through to openai); honest 400 elsewhere. `speed` where supported
   (openai 0.25–4.0, grok 0.7–1.5, minimax speed, mistral none → 400).
4. **Bytes are the TTS currency; JSON is the ASR currency.** TTS returns
   raw audio bytes with the upstream content-type (OpenAI semantics —
   clients `response.blob()` it). Upstreams that answer JSON+b64
   (mistral `audio_data`, minimax hex, qwen url/b64, mimo
   `message.audio.data`, gemini inline data) get unwrapped provider-side
   and emitted as bytes (qwen/minimax url-mode: server-side download
   when the client's requested format matches the native one). ASR
   normalizes to the OpenAI JSON envelope; `words[]`/diarization kept
   where upstream provides (xai words+speaker, openai verbose_json
   segments), dropped cleanly where not.
5. **Model catalog: statics only, model-less upstreams get named
   statics.** grok TTS/STT have no /models ids — the provider mints
   `grok/grok-tts` (upstream model-less, provider constant) +
   `grok/grok-voice-transcribe-2.0` (real id) — the zai-web/z-image
   naming precedent. zai `glm-asr-2512` likewise a static (not in
   upstream /models). Dynamic-sync filters untouched.
6. **Multipart in, multipart out.** `/v1/audio/transcriptions` parses
   multipart (`@fastify/multipart` — new server dependency, the round's
   only infra add); providers that want JSON audio (OR `input_audio`,
   mimo chat dialect, gemini interactions) get the file re-encoded
   provider-side. 25MB file cap enforced at the route.
7. **Streaming is a non-goal v1.** SSE TTS dialects (openai
   `stream_format`, mistral `stream`, minimax streaming hex, mimo
   delta.audio, qwen X-DashScope-SSE) all buffered; chunked byte
   passthrough may fall out naturally on pure proxies (openai, OR,
   compat) but is not a requirement. WS/realtime anything = decision #9.
8. **Standard audio-round footprint** (per provider, checklist):
   [ ] provider `speechGeneration`/`speechTranscription` with translation
   + honest param errors · [ ] curated statics in `models.ts`
   (`kind:'audio'`) · [ ] `PROVIDER_CATALOG` capabilities · [ ] hermetic
   provider tests (payload shape, voice/format mapping, envelope
   unwrap, error mapping — pattern: the openrouter image suite) +
   aggregator routing test · [ ] live round through the gateway (happy
   path incl. real audio decode/verify — play or inspect the waveform,
   every mapped param, honest-error envelopes) · [ ] guide section for
   published-guide providers · [ ] coverage-report row + run-log entry
   in PROVIDER-ROADMAP.md + status flip in this file.
9. **Non-goals for the whole campaign:** realtime/voice-session
   transports (WS/WebRTC) in every vendor guise; music generation
   (default; one flagged stretch row); voice cloning / voice design /
   replication (v1 ships named voices only); dubbing/STS; audio
   transcoding; `/v1/audio/translations`; OpenAI custom-voices
   (`/v1/audio/voices`) management; background/async long-form TTS
   (minimax async guide). Revisit each only after the core phases ship.
10. **Pricing surfaces in guides, not gateway fields** — same treatment
   as image ticks/`usage.cost`: per-1M-chars TTS and per-minute ASR
   prices land in each provider guide's audio section; the gateway adds
   no audio billing fields (upstream usage objects passthrough where
   they exist, e.g. openai transcription `usage`).

# Part B — per-provider requirement specs

Each spec is the requirement source for its implementation session.
Facts marked ⚠ *verify live* are research-sourced and must be confirmed
with our own key/credential before implementation hard-codes them.

## Phase 0

### 1. OpenAI (`openai`) — TTS + ASR reference round — ✅ SHIPPED + LIVE-VERIFIED 2026-10-26

**Shipped as specced, with these live-verified pins (gateway round on our
funded key, 2026-10-26):**

- Statics: the six ids exactly as the mapping list named them (TTS trio +
  `whisper-1`/`gpt-4o-transcribe`/`gpt-4o-mini-transcribe`); the newer
  `gpt-transcribe`/`gpt-live-transcribe`/`gpt-realtime-*` ids stay
  uncurated per the spec's own caution.
- TTS: defaults `{input}` alone works (gpt-4o-mini-tts/alloy/mp3). All six
  response formats live-verified with magic bytes — mp3 `audio/mpeg`
  (ADTS layer III 128kbps 24kHz mono), wav `audio/wav` (RIFF PCM16 mono
  24kHz), opus `audio/opus` (Ogg Opus), flac `audio/flac`, aac
  `audio/aac` (ADTS AAC-LC), pcm `audio/pcm` (headerless). Latency
  ~1.6–5.9s per short input; byte sizes: 105.6KB mp3 (default sentence),
  156KB wav, 91.2KB pcm. Voice swap (nova) + `speed` (0.5) + `instructions`
  (gpt-4o-mini-tts only — our honest-400 on tts-1 fires before the wire,
  upstream confirms the 13-voice enum on bogus voices) all probed.
- ASR: multipart happy path on TTS-generated files (the self-contained
  round-trip — mp3 AND wav transcribe cleanly), `language` param, and all
  five response formats. **Live-found dialect fact:** the gpt-4o-transcribe
  family is served upstream as `gpt-4o-transcribe-api-ev3` and accepts only
  `json`/`text` — `verbose_json` 400s upstream with
  "response_format 'verbose_json' is not compatible"; segments/srt/vtt are
  whisper-1-only (whisper verbose_json passes through with the full
  segment objects). `usage: {type:'duration', seconds:N}` rides the json
  envelope on whisper and mini-transcribe.
- Error posture: gateway-level gates (unsupported provider, instructions
  off mini-tts, non-multipart ASR body, >25MB file 413) all answer honest
  400/413 envelopes; vendor errors (bogus voice, nonexistent upstream
  model, chat model on the audio routes — "Invalid URL (POST
  /v1/audio/speech)") surface with the upstream message verbatim in the
  gateway's generic error envelope, same as every other vendor-error path.
- Streaming: no `stream` knob exposed on either route (decision #7) —
  buffered bytes/JSON only.

**Upstream contract** (official API reference + live /models probe
2026-10-26; 33 audio ids on our key):

- `POST https://api.openai.com/v1/audio/speech` — body `{model, input
  (≤4096 chars), voice, instructions, response_format (mp3 default |
  opus | aac | flac | wav | pcm), speed (0.25–4.0)}`. Models: `tts-1`,
  `tts-1-hd`, `gpt-4o-mini-tts` (+dated snapshots; `instructions` only
  on gpt-4o-mini-tts). Voices (13): alloy, ash, ballad, coral, echo,
  fable, onyx, nova, sage, shimmer, verse, marin, cedar. Response = raw
  audio bytes. SSE mode (`stream_format:'sse'`, `speech.audio.delta`
  events) exists — non-goal (decision #7).
- `POST /v1/audio/transcriptions` — multipart `{file (flac/mp3/mp4/
  mpeg/mpga/m4a/ogg/wav/webm), model, language, prompt, response_format
  (json default | text | srt | verbose_json | vtt), temperature,
  stream}`. Models: `whisper-1`, `gpt-4o-transcribe`,
  `gpt-4o-transcribe-diarize` (+`known_speaker_names/references`,
  `chunking_strategy`), `gpt-4o-mini-transcribe`; the live /models also
  carries `gpt-transcribe`, `gpt-live-transcribe`,
  `gpt-realtime-whisper`, `gpt-realtime-translate` (newer ids; ⚠ their
  file-transcription acceptance — curate the documented four, leave the
  newer ids to dynamic probing). Response `{text}` (+`usage`, verbose
  adds segments).
- Pricing (developers.openai.com/api/docs/pricing, 2026-10-26): TTS —
  gpt-4o-mini-tts $0.60/1M text-in + $12.00/1M audio-out tokens;
  tts-1 $15/1M chars; tts-1-hd $30/1M chars. ASR — gpt-4o-transcribe
  $2.50/1M in ≈ $0.006/min; gpt-4o-mini-transcribe $1.25/1M ≈
  $0.003/min; whisper-1 $0.006/min; gpt-transcribe $0.0045/min;
  gpt-live-transcribe / gpt-realtime-whisper $0.017/min.

**Gateway mapping:** the round builds the surface (routes, multipart,
aggregator `speechGeneration`/`speechTranscription`, catalog flags,
`kind:'audio'` statics `openai/tts-1`, `openai/tts-1-hd`,
`openai/gpt-4o-mini-tts`, `openai/whisper-1`,
`openai/gpt-4o-transcribe`, `openai/gpt-4o-mini-transcribe`) and the
openai provider is a near-passthrough (multipart re-wrap for ASR).
Everything else answers 400 `unsupported_operation` — the gate this
round installs.

**Tests:** hermetic — route schemas, passthrough bodies, honest-400
gate; live — happy TTS (decode an mp3 + a wav), happy ASR (transcribe a
generated TTS file — self-contained round-trip), every response_format,
error envelopes.

**Sources:** platform.openai.com/docs/api-reference/audio (speech,
transcriptions, translations); developers.openai.com/api/docs/guides/
audio + audio-chat-completions + pricing; live /models 2026-10-26.

## Phase 1 — quick wins

### 2. xAI (`grok`) — TTS + ASR — ✅ SHIPPED + LIVE-VERIFIED 2026-10-26

**Shipped as specced, with these live-verified pins (gateway battery on our
funded key, 2026-10-26):**

- Statics exactly as specced: `grok/grok-tts` (named static, model-less
  upstream) + `grok/grok-voice-transcribe-2.0` (real id).
- TTS: `{input, voice?}` works voice-less through the full gateway default
  chain — the aggregator injects the campaign default `alloy`, and the
  provider maps exactly that constant to xAI's own default `eve` (every
  other voice passes through verbatim). mp3 = `audio/mpeg` ADTS layer III
  128kbps 24kHz mono (same profile as OpenAI), wav = RIFF PCM16 mono 24kHz.
  Latency pins: 46.8KB mp3 in **0.66s**, 122.4KB wav in **0.85s** — an order
  of magnitude faster than openai's ~1.6–5.9s. Voice inventory live-pinned
  via GET /v1/tts/voices: **28 multilingual voices** (docs name only
  eve/ara/rex). response_format honored set = mp3/wav/pcm only — the
  gateway's OpenAI-mirrored route schema rejects xAI-native mulaw/alaw
  before the provider (spec correction: the codec table's "honor the
  OpenAI-common three" reading is the shipped behavior). speed outside
  0.7–1.5 honest-400s pre-wire (upstream enforces the same range with
  `{"error":"speed must be between 0.7 and 1.5"}`). instructions honest-400
  (speech tags are the xAI steering knob).
- ASR: multipart happy path (file part LAST per docs), `{text, language,
  duration, words[]}` envelope kept on json, per-word `segments[]`
  synthesized for verbose_json, srt/vtt rendered gateway-side (one cue per
  word — no phrase segmentation invented), `text` = bare transcript.
  Round-trip on a TTS-generated wav in **0.46s** with exact per-word
  timestamps. prompt/temperature honest-400 (keyterms are the xAI biasing
  knob, not wired).
- Error posture: bogus voice = upstream **404** (live-found — not 400 as the
  docs pages imply) `{"error":"TTS synthesis failed: Voice '…' not found"}`,
  surfaced verbatim in the gateway's generic envelope. xAI's error envelope
  is a plain `{"error":"…"}` string, not OpenAI's error object.
- Pricing: NOT published on the REST caps pages (WS lane bills per input
  character) — unpinned, documented as such in the guide.
- Non-goals kept: WS streaming variants, Custom Voices API, with_timestamps
  JSON variant, diarize/keyterm/multichannel/ITN knobs.

**Upstream contract** (docs.x.ai audio capability pages, 2026-10-26;
live /models carries NO audio ids — these are model-less/endpoint APIs):

- TTS `POST https://api.x.ai/v1/tts`, Bearer `XAI_API_KEY`: body
  `{text (≤60,000 chars, speech tags supported), voice_id (default
  "eve"; eve/ara/rex + full list at GET /v1/tts/voices), language
  (REQUIRED, BCP-47 or "auto"; 20 langs), output_format:{codec
  (mp3|wav|pcm|mulaw|alaw), sample_rate (8000–48000), bit_rate (mp3
  only)}, speed (0.7–1.5), with_timestamps, replace (phrase→respelling
  map, ≤200), text_normalization, optimize_streaming_latency}`.
  Response: raw bytes; `with_timestamps:true` → JSON `{audio (b64),
  content_type, duration, audio_timestamps}`.
- ASR `POST /v1/stt` multipart: `{file (≤500MB, last field) | url,
  model (default `grok-voice-transcribe-2.0`), language (38+ langs,
  auto-detected), diarize, keyterm (≤100 repeatable), filler_words,
  multichannel, channels, format (ITN), audio_format+sample_rate (raw
  audio)}` → `{text, language, duration, words:[{text,start,end,
  speaker?}]}`. No `response_format` field upstream.
- WS streaming variants (wss://api.x.ai/v1/tts + /v1/stt) and the
  Custom Voices API — non-goals. ⚠ pricing: docs silent on the cap
  pages (WS lane bills per input character); pin live.

**Gateway mapping:** statics `grok/grok-tts` (model-less upstream —
named static) + `grok/grok-voice-transcribe-2.0`. `voice`→`voice_id`;
`language` synthesized `"auto"` when absent; `response_format` codec
map (mp3/wav/pcm honored; opus/aac/flac honest 400);
`speed` 0.25–4.0 → clamp? NO — out-of-range (outside 0.7–1.5) honest
400 naming the range; `input`→`text`. ASR: multipart passthrough,
response normalized (words[] kept; verbose_json segments synthesized
from words where asked; srt/vtt rendered gateway-side from words).

**Tests:** hermetic — voice/format/speed mapping, honest 400s, words→
segments renderer; live — happy TTS mp3 + wav decode, ASR round-trip on
a TTS-generated file, diarize probe, voices-list passthrough (if
surfaced at all — v1 may skip a voices route).

**Sources:** docs.x.ai/developers/model-capabilities/audio/
text-to-speech + speech-to-text + voice; x.ai/news/grok-stt-and-tts-apis.

### 3. OpenRouter (`openrouter`) — TTS + ASR — ✅ SHIPPED + LIVE-VERIFIED 2026-10-26 (model set DRIFTED)

**Shipped with the announced set corrected by live probes (2026-10-26):**

- **The announced TTS trio does not serve today**: `openai/gpt-4o-mini-tts-2025-12-15` = registry miss ("Model … does not exist"), `mistralai/voxtral-mini-tts-2603` = routes but provider-404s. Only `google/gemini-3.1-flash-tts-preview` serves — the sole curated TTS static. It is **pcm-only** (mp3 400s upstream `"Gemini TTS only supports response_format=\"pcm\"."` — pre-wired as an honest 400; note the OpenAI-compat format-less default mp3 therefore answers the honest 400 naming pcm), answers `audio/pcm;rate=24000;channels=1` headerless PCM, takes the Gemini prebuilt voices (Kore/Puck/Aoede/Charon verified; gateway default voice alloy→**Kore**), accepts-and-forwards `instructions`/`speed`, and carries Gemini-side content moderation (PROHIBITED_CONTENT 400 on innocuous text — the gemini-image-lane flakiness). 188KB/4.4s on a 65-char sentence.
- ASR statics: `openai/whisper-large-v3` (served via Groq) + `google/chirp-3`; the announced `openai/gpt-4o-transcribe` hits the standing openai/* provider-401 (same as OR images) — un-curated. Multipart (wired) and JSON input_audio (probed) both accepted; envelope = OpenAI `{text}` + OR's own `usage:{seconds, cost}` — **metering varies per call on identical input** ($0.027/h once, $0.111/h Groq-list the next; treat usage.cost as per-call authoritative); verbose_json passes through with real Whisper segments; response_format json|verbose_json only (srt 400s upstream, pre-wired); prompt/language/temperature forwarded. chirp-3 ≈ $0.96/h (~35× whisper).
- Both endpoints carry the attribution headers; multipart bodies drop the JSON content-type.
- No audio models-listing endpoints exist (GET /api/v1/audio/*/models → 404 — unlike the images lane); curation is statics-only against live probes.

**Upstream contract** (announced Audio APIs + catalog, 2026-10-26):

- `POST https://openrouter.ai/api/v1/audio/speech` — body
  `{model, input, voice, response_format (mp3 | pcm), instructions
  (passes through to openai)}`; response = raw byte stream. TTS models
  (announced set): `openai/gpt-4o-mini-tts-2025-12-15`,
  `google/gemini-3.1-flash-tts-preview`,
  `mistralai/voxtral-mini-tts-2603` — voices per model page.
- `POST /api/v1/audio/transcriptions` — either multipart (OpenAI-style
  file) or JSON `{model, input_audio:{data, format}}`; `language` hint;
  models: `openai/whisper-large-v3` (served via Groq),
  `openai/gpt-4o-transcribe`, `openai/gpt-4o-mini-transcribe`,
  `google/chirp-3`. ⚠ response envelope (OpenAI `{text}`-shaped
  presumed), per-model pricing, and whether more models shipped since
  the announcement — pin live.

**Gateway mapping:** the /api/v1/images-lane structure replays —
`openrouter/` -prefixed audio ids route to the dedicated endpoints
(statics for the announced set; dynamic sync untouched). Both gateway
routes map near-1:1; `response_format` limited to mp3/pcm upstream —
honest 400 naming that.

**Tests:** hermetic — endpoint split, format guard, b64-JSON dialect
for transcriptions; live — TTS on each of the three models (small
inputs), ASR on whisper-large-v3 + one gpt-4o-transcribe, error
envelopes, pricing notes for the guide.

**Sources:** openrouter.ai/blog/announcements/announcing-audio-apis;
public /models catalog 2026-10-26 (467 ids, 5 audio-chat ids stay
filtered).

### 4. Mistral (`mistral`) — Voxtral TTS + ASR — ✅ SHIPPED + LIVE-VERIFIED 2026-10-26

**Shipped as specced, with these live-verified pins (gateway battery on our
funded key, 2026-10-26):**

- Statics: TTS pair `voxtral-mini-tts-latest` + `-3`, ASR pair
  `voxtral-mini-transcribe-3` + `voxtral-small-transcribe-3` (all four
  live-verified; 17 voxtral ids in /models, realtime variants = WS non-goals).
- TTS: the reply is **JSON `{"audio_data":"<b64>"}`** — unwrapped to bytes
  provider-side, content-type derived from the requested format (upstream
  sends no audio headers). mp3 = ID3v2.4 + MPEG layer III 96kbps 22.05kHz
  mono (17KB/1.4s on 51 chars); wav = RIFF PCM16 mono 24kHz (88.4KB/1.75s).
  **Voices: only the six `en_paul_*` ivc presets serve on speech v1** (10
  presets at GET /v1/audio/voices `{items:[…]}`; the four `voice_*` pvc
  presets — James/Sheila/Margaret/Rob — 400 with code 3051 "voice is not
  supported for speech v1"). Gateway default voice alloy →
  `en_paul_neutral`. Bogus voice = upstream 404 `invalid_voice` code 1902.
  **Strict body schema** (live-pinned): `speed` → 422 extra_forbidden, so
  speed AND instructions honest-400 pre-wire. response_format enum
  pcm/wav/mp3/flac/opus.
- ASR: multipart happy path first try; envelope = mistral's own
  `{model, text, language:null, segments:[], usage:{prompt_audio_seconds,
  prompt_tokens, prompt_tokens_details:{audio_tokens}, service_tier},
  finish_reason}` passed through on json/verbose_json. **Upstream IGNORES
  response_format** (json/text/verbose_json/srt all answered the identical
  JSON envelope; live-pinned) and provides NO timestamps (segments always
  []) → text extracts `{text}` locally, srt/vtt honest-400 naming the gap.
  language/prompt/temperature accepted + forwarded (the prompt measurably
  lands in prompt_tokens). 0.5s latency.
- Fun pin: the first ASR probe transcribed Voxtral's own TTS output as
  "Vox **Troll** Lane"; the gateway round-trip heard it right.

**Upstream contract** (docs.mistral.ai + live /models 2026-10-26 — 17
voxtral ids):

- TTS `POST https://api.mistral.ai/v1/audio/speech`: body `{input,
  model, voice_id, response_format (pcm|wav|mp3|flac|opus), stream
  (bool), ref_audio (cloning reference — non-goal v1), phoneme_hints,
  prompt_cache_key, metadata}`. Response JSON `{audio_data:BASE64}`;
  `stream:true` → SSE speech events (non-goal). Models:
  `voxtral-mini-tts-3` / `-3-0` / `voxtral-mini-tts-2603` /
  `voxtral-mini-tts-latest`; ~30 built-in voices (voice list endpoint
  exists — ⚠ exact list + the voices route shape, pin live). Pricing
  **$0.016/1k characters** (announcement).
- ASR: voxtral transcription endpoint (⚠ exact path/shape — the studio
  docs describe speech transcription with voxtral-mini-transcribe-3 /
  voxtral-small-transcribe-3; OpenAI-multipart vs url/b64 JSON ⚠) and
  audio-INPUT chat on voxtral-small via chat completions (input_audio
  parts — Part C, not this round).
- Realtime variants (voxtral-*-realtime-*) — WebSocket non-goals.

**Gateway mapping:** statics `mistral/voxtral-mini-tts-latest` (+ maybe
`-3`) `kind:'audio'`; TTS response unwrapped from `audio_data` b64 to
bytes; ASR per the ⚠ pin. `voice`→`voice_id`; `speed` honest 400.

**Tests:** hermetic — unwrap, format enum, honest 400s; live — TTS mp3
+ wav decode, voice probe, ASR happy path + envelope, pricing note.

**Sources:** docs.mistral.ai/api/endpoint/audio/speech; docs.mistral.ai
studio/audio pages (text_to_speech, speech_to_text); mistral.ai/news/
voxtral-tts; live /models 2026-10-26.

### 5. MiniMax (`minimax` + `minimax-token-plan`) — TTS — ✅ SHIPPED + LIVE-VERIFIED 2026-10-26

**Shipped as specced, with these live-verified pins (gateway battery on both
funded keys, 2026-10-26):**

- Statics: `minimax/speech-2.8-hd` + `-turbo` (+ the `minimax-token-plan/`
  twins, inherited like images). **The ⚠ pinned: the t2a_v2 model enum
  ACCEPTS the 2.x ids** — the documented enum is 8 ids (2.8/2.6/02/01 ×
  hd/turbo; 2.8-hd, 2.6-hd, 02-hd, 02-turbo all probed live 200), curated
  to the newest 2.8 generation.
- Voice dialect: `voice_setting.voice_id` REQUIRED (model+text alone →
  in-band 2013 "invalid params, empty field"); gateway default alloy →
  `English_expressive_narrator` (verified; `male-qn-qingse` verified for
  zh); bogus voice → **in-band 2054 "voice id not exist"** (live-found
  code). speed [0.5, 2.0] per docs — **upstream clamps silently** (5.0
  synthesized fine; the service_tier precedent), so the provider honest-400s
  outside the range (the route schema's own ≤4 catches larger values first).
- Response: `data.audio` = **hex** (confirmed — NOT base64), decoded
  provider-side to bytes; mp3 = ID3v2.4 + MPEG III 128kbps **32kHz** mono
  (49.5KB/1.84s on 57 chars), wav = RIFF PCM16 mono 32kHz (99.2KB/1.84s).
  `extra_info` = the meter (`usage_characters`, audio_sample_rate 32000,
  bitrate 128000) — dropped by the gateway, documented in the guide.
  `output_format:"url"` also works (public OSS) — gateway uses hex only.
- ASR = permanent non-goal (upstream 404; no speech ids in /models) —
  `speechTranscription` deliberately undefined, structural gate 400s.
- Twin: full synthesis ACCEPTED under the Subscription Key
  (gateway-verified) and the quota meter shows **0 draw on both windows**
  right after (the image precedent — attribution console-only).
- Non-goals kept: streaming hex, t2a_pro, async long-TTS, voice
  clone/design, timbre weights.

**Upstream contract** (platform.minimax.io t2a reference + live probes
2026-10-26: t2a_v2 + t2a_pro both exist and pass auth on BOTH keys;
`/v1/audio/transcriptions` live-404s — no ASR):

- `POST https://api.minimax.io/v1/t2a_v2` — body `{model (speech-02-hd
  | speech-02-turbo; ⚠ 2.6/2.8 ids exist as products — TokenHub hosts
  speech-2.8 — pin whether the enum accepts them), text, voice_setting:
  {voice_id, speed, vol, pitch}, audio_setting: {sample_rate, bitrate,
  format (mp3|wav|flac), channel}, output_format: "url"|"hex" (hex is
  the DEFAULT), stream (bool — hex PCM chunks, non-goal v1)}`.
  Response: non-streaming hex → in-band hex-encoded audio in the JSON
  envelope (`data.audio` hex — hex, NOT base64); url mode returns a
  fetchable audio URL. Errors ride `base_resp` in-band on HTTP 200
  (the chat precedent; live-proven 2013 param-missing).
- `t2a_pro` variant + async long-TTS (`/guides/speech-t2a-async`) +
  voice-clone/voice-design flows — non-goals v1.
- ⚠ pricing per 1M chars (speech-02 tier) — pin live for the guide.

**Gateway mapping:** static `minimax/speech-02-hd` (+ alias?) `kind:
'audio'`; gateway `voice`→`voice_setting.voice_id` (MiniMax voice ids
are system voices like `male-qn-qingse` / `English_Transfer_...` — the
guide lists; ⚠ pin a curated shortlist), `speed`→`voice_setting.speed`,
`response_format`→`audio_setting.format`; hex unwrapped to bytes; url
mode downloaded server-side when formats match. The token-plan twin
inherits (static `minimax-token-plan/speech-02-hd`, capability flag) —
and the round checks WHICH balance side draws (the image precedent:
neither token-plan window; attribution console-only).

**Tests:** hermetic — voice_setting assembly, hex unwrap, base_resp
error paths, twin routing; live — happy mp3 + wav (decode), both keys,
alias/statics in /v1/models, honest 400s (instructions/speed-out-of-
range… MiniMax speed range ⚠).

**Sources:** platform.minimax.io/docs/api-reference/speech-t2a-http +
guides/speech-t2a-async; live t2a_v2/t2a_pro/404 probes 2026-10-26.

## Phase 2 — native dialects

### 6. Gemini (`gemini`) — TTS on the Interactions connector — ✅ SHIPPED + LIVE-VERIFIED 2026-10-27

**Shipped as specced, with the dialect live-corrected by probe (gateway
battery on our funded key, 2026-10-27):**

- Statics: `gemini/gemini-3.8-flash-tts` + `gemini/gemini-3.8-flash-lite-tts`
  (the 3.8 pair; 3.1-preview + 2.5 stay un-curated — the image lane's
  newest-generation rule).
- **Dialect live-correction:** the speech config key is
  `generation_config.structured_speech_config` (NOT `speech_config`) and the
  voice is a **plain string** at `speakers[0].voice` —
  `{speakers:[{voice:"Kore"}]}`. The classic generateContent nesting
  (`speech_config.voice.prebuilt_voice_config.voice_name`) 400s with
  `"Unknown parameter 'voice' at 'generation_config.structured_speech_config'"`,
  and an object at `speakers[0].voice` 400s with "Expected string" — the
  probe trail that pinned the shape.
- Output: steps[].model_output[].content[] blocks
  `{type:'audio', data:b64, mime_type:'audio/wav'}` → unwrapped to bytes,
  `audio/wav` content-type. RIFF PCM16 mono 24kHz. **wav-only**: every other
  response_format honest-400s naming wav, INCLUDING the route's format-less
  injected mp3 default (the OpenRouter pcm-only-lane posture — no silent
  substitution, no transcoding). speed/instructions honest-400 (style
  steering rides the prompt text: "Say cheerfully: …").
- Voice: verbatim against the 30 prebuilt; gateway default `alloy` → **Kore**
  (the OR gemini-TTS mapping). Bogus voice = upstream 400
  `"No matching speaker voice found for name: … and language: "` verbatim.
- Live pins: 200.0KB wav in 7.0s (flash-tts, 52-char input, default voice);
  175.1KB in 6.3s (flash-lite-tts, Puck, 43 chars); usage meters text-in +
  audio-out tokens separately (9 + 78 on a 36-char probe ≈ $0.0007).
- Pricing pinned (pricing page, standard tier): flash-tts $0.50/1M text-in +
  **$9.00/1M audio-out** (audio bills 25 tokens/sec — $0.00225/10s in 2026;
  both rates double 2027-01-01); flash-lite-tts $0.50 + **$6.00**.

**Upstream contract** (ai.google.dev speech-generation guide + live
/models 2026-10-26 — the TTS fleet is on our key):

- Same endpoint the image methods already use:
  `POST generativelanguage.googleapis.com/v1beta/interactions`,
  `x-goog-api-key`. TTS = `response_format: {type:'audio'}` +
  `generation_config.speech_config`: single voice
  `[{voice: {prebuilt_voice_config: {voice_name: "VOICE"}}}]` or multi-speaker
  `{speakers: [...]}`; `speech_metadata` annotations steer style
  (non-goal v1 — plain voices only). Delivery steering rides the text
  prompt itself.
- Models: `gemini-3.8-flash-tts`, `gemini-3.8-flash-lite-tts` (both
  support voice design/replication — non-goal), plus
  `gemini-3.1-flash-tts-preview` + the 2.5 pair (no design). 30
  prebuilt voices (Kore, Puck, Charon, …) + Extended Voice Library
  (GET /v1beta/voices) + design (POST /v1beta/voices) + replication —
  library/design all non-goals v1.
- Output: unary → WAV (RIFF header, 24kHz mono 16-bit); streaming →
  raw PCM chunks (non-goal). So the gateway serves `wav` only — every
  other response_format is an honest 400 naming wav (decision #3).
- ⚠ pricing per 1M input chars / audio-out tokens — pin live for the
  guide. Audio-INPUT (`{type:'audio', data|uri, mime_type}` blocks,
  32 tok/s, 20MB inline, 9.5h max) + the dedicated transcribe lane =
  Part C / stretch. `gemini-omni-1.1-flash` = video generation (NOT
  audio chat — do not wire as audio). Lyria = music non-goal. Live API
  = realtime non-goal.

**Gateway mapping:** statics `gemini/gemini-3.8-flash-tts` +
`gemini/gemini-3.8-flash-lite-tts` `kind:'audio'`; `speechGeneration`
on `GeminiProvider` reusing the interactions plumbing; `voice` →
voice_name; wav bytes straight through.

**Tests:** hermetic — speech_config assembly, strict-schema body
(exactly the fields the API accepts — the image round's lesson),
honest 400s (non-wav formats, multi-speaker v1? single-voice only);
live — wav decode + spectrogram sanity, voice probe, both statics.

**Sources:** ai.google.dev/gemini-api/docs/speech-generation; live
/models 2026-10-26.

### 7. Xiaomi MiMo (`mimo`) — TTS + ASR (chat dialect, retirement-flagged) — ✅ SHIPPED + LIVE-VERIFIED 2026-10-27

**Shipped as specced, with these live-verified pins (gateway battery on our
funded key, 2026-10-27 — the four audio ids ALIVE at wiring, retirement flag
standing):**

- Statics: `mimo/mimo-v2.5-tts` + `mimo/mimo-v2.5-asr` (voiceclone/
  voicedesign non-goals). The retirement re-verification is now a ONE-LINE
  probe: GET /v1/models — if the ids vanish, park the lane.
- TTS: assistant-role text + FIRST user-role style message (the gateway
  `instructions` maps there — probe-verified styling) + request-level
  `audio:{voice, format:"wav"}` → `choices[0].message.audio.data` b64
  (RIFF PCM16 mono 24kHz) unwrapped to bytes, `content` empty. Voice set
  the 8 built-ins + `mimo_default` (alloy maps there). wav-only honest-400
  (pcm16 = the headerless streaming container; mp3 default 400s the same).
  speed honest-400. Live pins: 215.1KB wav in 4.6s (Mia + cheerful style,
  64 chars); 69.2KB in 2.4s (default voice, 19 chars). Free for a limited
  time (console) — no pricing pinned.
- ASR: **BARE input_audio part — NO text part** (live-pinned: a text part
  400s `ASR request must not include text parts; text prompt is injected by
  the gateway`); mp3/wav uploads only (content-type/filename derived,
  others honest-400 — no transcoding); transcript = `message.content` →
  `{text}`; usage passes through on json (audio_tokens 22 + **seconds 4**
  on the fixture). language/prompt/temperature honest-400 (no dialect
  knob), srt/vtt honest-400 (no timestamps). 0.78s round-trip on the
  fixture. $0.074/hour list.

**Upstream contract** (mimo.mi.com docs + live /models 2026-10-26):

- TTS on `POST https://api.xiaomimimo.com/v1/chat/completions`,
  `model: mimo-v2.5-tts`: the synthesis text goes in an **assistant**
  role message; optional **user** message = style instruction;
  request-level `audio: {voice, format: "wav" | "pcm16"}` → response
  `choices[0].message.audio.data` (b64). Stream: `delta.audio["data"]`
  PCM16LE 24kHz mono (non-goal v1). Voices: 冰糖/茉莉/苏打/白桦 (zh),
  Mia/Chloe/Milo/Dean (en), `mimo_default`. Variants:
  `mimo-v2.5-tts-voiceclone` (`audio.voice` = data-URI sample ≤10MB),
  `mimo-v2.5-tts-voicedesign` (user message = voice description) —
  both non-goals v1. Singing tags in text. **Free for a limited
  time** (console billing).
- ASR `model: mimo-v2.5-asr`, same chat endpoint: single
  `{type:"input_audio", input_audio:{data (b64), format: "mp3"|"wav"}}`
  content part (+ a text instruction); transcript in the reply
  content. **$0.074/hour**. Not `/v1/audio/transcriptions`-shaped —
  the provider wraps the gateway multipart into the chat dialect.
- ⚠ RETIREMENT RISK, pinned live: the V2.5 *text* models were retired
  2026-10-21 ("Offline Soon" banner); the four audio ids still served
  today (live /models), but treat every mimo audio probe round as
  re-verification; park the lane the day the ids die (re-open when
  Xiaomi ships V2.6-era audio, if ever).

**Gateway mapping:** statics `mimo/mimo-v2.5-tts` +
`mimo/mimo-v2.5-asr` `kind:'audio'`; both methods build chat-shaped
requests and unwrap chat-shaped replies (TTS: message.audio.data →
bytes; ASR: reply text → `{text}`); voice set = the 8 + default;
response_format wav (pcm16 honest-400'd as unsupported *container* or
mapped to pcm — v1: wav only).

**Tests:** hermetic — chat-dialect assembly (assistant-message text is
the trap), unwrap, retirement-guard; live — TTS wav decode, ASR
round-trip on a TTS file, free-tier billing note.

**Sources:** mimo.mi.com/docs/en-US/quick-start/usage-guide/audio/
speech-synthesis-v2.5; mimo.mi.com/docs/en-US/api/audio/
Speech-Recognition; mimo.mi.com/docs/price/pay-as-you-go; live /models
2026-10-26.

### 8. QwenCloud (`qwencloud`) — TTS (+ ASR probe) — ✅ SHIPPED + LIVE-VERIFIED 2026-10-27 (both lanes)

**Shipped with the ASR lane live-found (gateway battery on the funded PAYG
key, 2026-10-27):**

- Statics: `qwencloud/qwen3-tts-flash` + `qwencloud/qwen3-asr-flash`.
- TTS: `{model, input:{text, voice}}` on the multimodal-generation path →
  `output.audio.url` (signed OSS, complete WAV, ~24h) downloaded
  server-side → bytes. **172.8KB RIFF PCM16 mono 24kHz wav in 1.17s**
  (Cherry, 63 chars); 73.0KB in 0.55s voice-less (alloy→Cherry). Bogus
  voice = upstream 400 InvalidParameter "Invalid voice specified…"
  verbatim. `usage.characters` meter dropped (documented). 600-char guard,
  wav-only, speed/instructions honest-400 — all pre-wire.
- **ASR live-found (the spec's ⚓ resolved): the serving lane is
  `qwen3-asr-flash` on the CHAT-COMPATIBLE endpoint** (not the services
  tree): `POST /compatible-mode/v1/chat/completions` with a single
  input_audio part whose `data` must be a **data URL**
  (`data:audio/mpeg;base64,…` — bare base64 400s upstream "The provided
  URL does not appear to be valid"). Transcript = message.content →
  `{text}` + usage passthrough (audio_tokens 85, seconds 3 on the
  fixture, 0.50s). language/prompt/temperature + srt/vtt honest-400.
- The async filetrans lane (POST /api/v1/services/audio/asr/transcription
  + `X-DashScope-Async: enable` → task polling) is path+header
  live-proven but stays UNWIRED — non-goal v1 (short-audio chat lane
  covers the gateway's 25MB multipart surface).

**Upstream contract** (Alibaba Model Studio intl docs + LIVE probe on
our host 2026-10-26):

- TTS non-realtime: `POST https://maas.qwencloudapi.com/api/v1/
  services/aigc/multimodal-generation/generation` (the SAME services
  tree as our image lane; docs describe dashscope-intl but our
  maas-host + PAYG key reached model validation live: model-only body
  → `{"code":"InvalidParameter","message":"The voice property is
  required."}`). Body `{model: qwen3-tts-flash, input: {text (≤600
  chars), voice ("Cherry", … 17 system voices), language_type (Auto |
  Chinese | English | German | …)}}` → `output.audio: {url (complete
  WAV, 24h) | data (b64, streaming chunks)}`, `usage.characters`
  (tokens always 0). 24kHz 16-bit mono. Rate limit 180 RPM. Pricing
  ¥0.733924 / 10k chars (intl list; ~$0.10/10k). Streaming
  (X-DashScope-SSE) non-goal v1.
- ASR non-realtime: `qwen-audio-3.0-asr-flash` / qwen3-asr — sync
  short-audio HTTP + async filetrans (Qwen-Audio-3.x-ASR-Flash-
  Filetrans); 3.1 supports streaming results over HTTP SSE. ⚠ exact
  paths on the maas host (docs walk the dashscope-intl tree; expect
  `/api/v1/services/audio/…`) — one probe pins it; the round ships if
  green, parks honestly if red.
- Realtime/s2s/livetranslate/qwen3-tts-flash-realtime (WS) + omni
  audio-input chat + the broader DashScope audio mall (cosyvoice,
  paraformer, fun-music…) = non-goals / Part C / CN-product-line
  respectively.

**Gateway mapping:** static `qwencloud/qwen3-tts-flash` `kind:'audio'`;
`speechGeneration` = multimodal-generation POST, `input.text` from
gateway `input` (600-char honest-400), `voice` passthrough from the 17-
voice set (curate the enum list in provider constants — ⚠ full list is
on a linked voices page, pin live), response: url downloaded → bytes
(wav only; other formats honest 400). ASR if the probe greens:
multipart → whichever body the pinned endpoint wants, `{text}` out.

**Tests:** hermetic — dialect assembly, 600-char guard, voice enum,
url/b64 unwrap; live — TTS wav decode (the probe already proved
auth+model), ASR path probe first, pricing note.

**Sources:** alibabacloud.com/help/en/model-studio/qwen-tts-api +
realtime-tts-user-guide + non-realtime-speech-recognition-user-guide;
help.aliyun.com/en/model-studio/qwen3-tts-flash; live probe 2026-10-26.

### 9. Z.AI (`zai`) — ASR — ✅ SHIPPED + LIVE-VERIFIED 2026-10-27

**Shipped as specced, with these live-verified pins (gateway battery on the
funded key, 2026-10-27):**

- Static `zai/glm-asr-2512` (kind:'audio') — the image-only connector's
  FIRST non-image capability; NO special handling needed (the statics
  registry + catalog capabilities are data flow — the zai playground
  surfaces are display-metadata only, verified no image-only assumption
  anywhere).
- Multipart `{model, stream:false, file}` — the reply is ALREADY
  OpenAI-shaped: `{text, usage:{completion_tokens, prompt_tokens,
  prompt_tokens_details}, created, id, request_id}` — passthrough on
  json/verbose_json, `{text}` on text, srt/vtt honest-400 (no
  words/segments — no timestamps), language/prompt/temperature honest-400
  (the dialect takes exactly the three fields; custom dictionaries are
  console-side).
- Live pins: exact transcript + usage (prompt_tokens 104) on the openai
  TTS fixture in **0.58s** (and 0.38s on the integration rerun). 30s/25MB
  upstream ceilings (the route cap covers bytes; longer clips answer the
  upstream error verbatim).
- TTS = N/A permanent (no hosted endpoint; GLM-TTS open-weights only).

**Upstream contract** (docs.z.ai guide + API reference + llms.txt
index — audio = ASR only, no TTS endpoint exists):

- `POST https://api.z.ai/api/paas/v4/audio/transcriptions` — multipart
  `{model: glm-asr-2512, stream (bool), file}`; audio ≤30s, ≤25MB;
  Chinese (Mandarin + dialects) + English (accents) + 8 more languages;
  CER 0.0717; custom dictionaries. Same base + PAYG key as the image
  connector (funded account). ⚠ response schema lives on the linked
  API-reference page (OpenAI `{text}`-shaped presumed) — pin live;
  `stream:true` shape ⚠ (probably SSE — non-goal, send false).
- GLM-TTS = open-weights only (HF zai-org/GLM-TTS; audio.z.ai is the
  community site) — no hosted TTS on api.z.ai. Do not wait for it.

**Gateway mapping:** static `zai/glm-asr-2512` `kind:'audio'`
(upstream /models ignores audio models — statics are the catalog, the
image-lane precedent); `speechTranscription` = multipart passthrough;
response normalized to `{text}` (+ duration/words if present).

**Tests:** hermetic — multipart assembly, normalization; live — happy
transcription (use an openai-TTS-generated file), 30s/25MB guard
envelopes, guide section.

**Sources:** docs.z.ai/guides/audio/glm-asr-2512; docs.z.ai/
api-reference/audio/audio-transcriptions; docs.z.ai/llms.txt.

## Phase 3 — generic lane

### 10. OpenAI-compatible (`openai-compatible`) — audio passthrough

**Upstream contract** (per-host, 2026-10-26 docs sweep + live groq
/models):

- Generic: `POST {base}/v1/audio/speech` + `POST {base}/audio/
  transcriptions` (mind per-preset base paths) wherever the host
  implements them; hosts without them surface their own error verbatim
  (the image-lane rule).
- **groq** (funded `GROQ_API_KEY`): ASR `whisper-large-v3` ($0.111/h)
  + `whisper-large-v3-turbo` ($0.04/h) on `api.groq.com/openai/v1/
  audio/transcriptions` (distil-whisper-en also documented); TTS =
  `canopylabs/orpheus-v1-english` + `canopylabs/orpheus-arabic-saudi`
  (playai-tts deprecated 2025-12-23, shut down with PlayHT) — all four
  ids live on our key today. The cheapest live-verifiable preset.
- **deepinfra**: `api.deepinfra.com/v1/audio/speech` TTS + whisper
  ASR (voice-assistant tutorial) — OpenAI-shaped.
- **siliconflow**: `/v1/audio/speech` TTS (FunAudioLLM/CosyVoice2-0.5B
  etc.) + ASR — OpenAI-shaped-ish (their own param quirks ⚠).
- **sambanova**: whisper-large-v3 ASR on `api.sambanova.ai/v1/audio/
  transcriptions`; community-pinned ~30s/448-token sequence ceiling —
  chunk long files or honest-400 on length.
- **novita**: TTS product exists (novita.ai/models/voices); OpenAI-
  shaped audio API ⚠ — verify before curating.
- together / cerebras / fireworks / chutes / nebius / baseten /
  hyperbolic: no OpenAI-shaped audio (baseten hosts TTS via model-
  specific REST — out of the generic lane's shape). Stay audio-less
  honest 400s; revisit on catalog changes.

**Gateway mapping:** the image passthrough replays — per-preset
dialect table, custom hosts curate via config `"audioModels"`
(the `"imageModels"` analog); voice lists per preset in the guide;
keyless presets hermetic-only (the standing by-choice posture).

**Tests:** hermetic — dialect table, envelope quirks; live — groq
preset TTS (orpheus) + ASR (whisper-turbo) end-to-end (funded), the
rest documented-pending-key.

**SHIPPED 2026-10-27 — live pins + deltas from the sweep:**

- Doc sweep deltas: deepinfra's OpenAI-shaped audio plane is pinned by
  its own api-reference pages at `api.deepinfra.com/v1/audio/*` — NOT
  under the chat preset's `/v1/openai` base (dialect `audioBaseUrl`
  override); their TTS schema documents voice as OPTIONAL (→ drop the
  injected `alloy`, host default applies), formats
  mp3|opus|flac|wav|pcm + speed 0.25–4; their ASR serves the FULL
  OpenAI response-format enum incl. srt/vtt. SiliconFlow: TTS-only
  curated (their ASR lane never materialized as OpenAI-shaped in
  docs); voice ids are `model:voice` (alloy →
  `FunAudioLLM/CosyVoice2-0.5B:anna`). SambaNova: the ASR model id is
  the host's CamelCase `Whisper-Large-v3` (their preset-wide id style);
  response_format json|text ONLY (docs: the others "return plain
  text" — pre-wire 400 instead, same for undocumented temperature);
  whisper NOT in their public /models (7 chat ids only) — docs-derived
  static. Novita: nothing curated (shape ⚠ held). Groq orpheus: 12
  voices (6 English + 6 Arabic), wav-only, 200-char input, no
  speed/instructions; alloy→troy (docs' lead example voice).
- Live (funded key, through the gateway): whisper-large-v3 +
  -turbo json 200 (`{text}` + groq's `x_groq.id` kept verbatim —
  envelope passthrough), verbose_json 200 (task/language English/
  duration 3.408/segments[]), text 200 (`{text}` wrap); srt/vtt
  direct-probed natively = 400 `` `response_format` must be one of
  [json text verbose_json] `` — the pre-wire dialect 400 matches the
  enum EXACTLY.
- Live-blocked (account-side): BOTH orpheus TTS models answer
  `model_terms_required` — Groq console terms acceptance (org admin,
  one click per model at the playground link in the error). The error
  surfaces verbatim through the gateway envelope; the TTS happy path
  re-rides after dedi accepts. **Re-probed 2026-10-27 (Phase 4 rider
  check): STILL GATED** — `model_terms_required` verbatim on
  canopylabs/orpheus-v1-english; the rider remains dedi's one-click.
- The non-chat sync filter gained `orpheus|playai|kokoro|cosyvoice|
  higgs|sense` — groq/deepinfra /models list these families beside
  chat and they must never enter the chat catalog (statics are the
  audio catalog path, the image-campaign rule).

**Sources:** console.groq.com/docs (whisper model pages, deprecations,
text-to-speech) + live /models 2026-10-26; docs.deepinfra.com/apis/
text-to-speech; docs.siliconflow.com/en/userguide/capabilities/
text-to-speech; docs.sambanova.ai/docs/en/features/audio; novita.ai.

## Phase 4 — conditional / stretch

### 11. Hunyuan (`hunyuan`) — the TokenHub audio mall (probe-first) — 🔴 PARKED 2026-10-27 (probe-pinned)

**Verdict: listed but not publicly callable.** The round probed every
plausible serving lane on the funded key (all cheap — empty/minimal
bodies stopping at validation; ~120 zero-cost route probes):

- **Live /models re-verified at probe time** (90 ids total, 15 audio):
  `indextts-2`, `mureka-music-v9`, `wand-dubbing-sts-v1`,
  `wand-dubbing-clone-v1/v2`, `hy-asr-3.0-preview`, `wand-asr-v1`,
  `minimax-speech-02/2.6/2.8-hd/turbo`, `minimax-voice-clone/design` —
  all `"status":"online"`, no endpoint metadata in the model objects.
- **Chat lane**: `{model:"indextts-2", messages:[…]}` on
  `/v1/chat/completions` → 400 `"The model or service ID indextts-2 does
  not exist"` (the same 401006-family service-gate error the video lane
  answers) — the mall's audio ids are NOT chat-routable.
- **OpenAI-shaped audio**: `POST /v1/audio/speech` + `/v1/audio/
  transcriptions` → `404 page not found` (no route).
- **The `/api/` async task family** (documented for video:
  `/api/video/submit` + `/api/video/query`): `/api/video/submit` EXISTS
  (empty body → 401006 service-gate; with `model:"indextts-2"` → "model
  or service ID does not exist") but `/api/audio|tts|speech|asr|voice|
  music|dubbing|stt|transcription/submit` all 404 — the family is
  video-only.
- **The `/wand/` router** (the image lane's `/wand/hunyuan-image/
  v3-generation` family): a two-layer router. Old-style families
  (`hunyuan-image`, `si-image`, `vidu-image`, `minimax-video-v2`,
  `kling`, `vega-*`, …) pass unknown ops to the backend (in-band
  `ResourceUnavailable.InterfaceNotExist`); NEW-style families are
  router-validated — and three audio services ARE registered: **`tts`,
  `dubbing`, `minimax-tts`** (detected via `{"code":"400001","message":
  "invalid segment …"}` on their paths while ~25 other family guesses
  INE). Their grammar: `POST /v1/wand/<service>/<request_type>_<version>`
  = submit (GET on the same path → `"submit requires POST"`, so a query
  shape exists too). Segment form `<word>_v<N>` passes routing and the
  handler then validates the request_type: known types found =
  **`sync`, `async`** (e.g. `t2a_v2` → `"unknown request_type \"t2a\""`);
  but **every action form probed — sync/async × v0–v9 on all three
  services, `sync_v1` with `{"model":"indextts-2"}` in the body, ~70
  other request_type words (t2a, tts, speech, sts, clone, asr, pinyin
  terms, SDK action names, task-lifecycle words) — answers
  `service "tts": action "…" not allowed`**. The skeleton exists; the
  vocabulary is unpublished and nothing is enabled.
- **No documentation anywhere**: CN TokenHub docs (product 1823)
  invocation guides cover text/image/video/3D only; intl docs (product
  1300) same; the TokenHub CLI (THCLI, `tencent-tokenhub-cli`) states
  text-to-speech models are "not supported by the CLI in the current
  version"; GitHub code search (Cherry Studio's tokenhub transport =
  image-only, MaxKB's STT = the classic `asr.tencentcloudapi.com` SDK,
  not the mall) and the community have nothing.
- **Scope guardrails held**: mureka-music never probed beyond family
  detection (music = non-goal), minimax-speech-hosted never chased
  (dominated by native minimax, the spec-#14 logic), console
  Experience Center not driven (login-walled — the path-source option if
  a future round gets console access).

**Re-open triggers**: a TokenHub docs page (CN or intl) grows an audio
invocation guide; the wand router's action vocabulary lights up (re-run
`/wand/tts/sync_v1`-class probes — "not allowed" flipping to a param
error is the signal); or the console Experience Center gains audio
try-its. The mistral-image precedent applies: a documented red is a
complete outcome.

### 12. NVIDIA NIM (`nim`) — hosted ASR (probe-first) — 🔴 ASR PARKED 2026-10-27 · ✅ omni audio-input GREEN (Part C lead-in)

**Hosted ASR verdict: the endpoint family is gone.** Probed on our
funded key:

- `POST https://ai.api.nvidia.com/v1/asr/nvidia/canary-1b` (+ `-asr`,
  `-v2`, `-flash`) → **404 page not found** — and the CONTROLS 404
  identically: `/v1/asr/nvidia/parakeet-tdt-0.6b`, `/v1/asr/nvidia/
  whisper-large-v3`, and the same paths on `integrate.api.nvidia.com`.
  The whole `/v1/asr/` hosted family no longer exists.
- The live build.nvidia.com ASR listing (label=ASR, 10 models) is
  **downloadable-only** today — every card (parakeet-tdt/ctc family,
  whisper-large-v3, conformer-ctc) is "Downloadable", none hosted; the
  `canary-1b-asr` model page still exists but carries the "nvidia riva"
  tag and no hosted try-it (the Speech NIM docs describe self-hosted
  Docker containers with gRPC/HTTP, not ai.api.nvidia.com inference).
  The roadmap's forum-sourced caution ("canary-v2/parakeet-v3 not yet
  hosted") is now probe-pinned harder: NOTHING is hosted on /v1/asr/.
  The Kontext-preview precedent (E5 step-0) repeated: the docs-era
  endpoint set lags reality.
- **No hosted TTS** (as specced — nothing to probe).

**Omni audio-input (the Part C lead-in probe — GREEN, dialect pinned)**:
`nvidia/nemotron-3-nano-omni-30b-a3b-reasoning` is the one audio-ish id
in the live 85-id `/models` (re-verified at probe time). On
`integrate.api.nvidia.com/v1/chat/completions`:

- OpenAI's `input_audio` part shape
  (`{"type":"input_audio","input_audio":{"data":"BASE64","format":"wav"}}`)
  → **HTTP 200 but the
  audio is SILENTLY DROPPED** — the model's reasoning + answer both say
  no audio was provided ("I cannot hear any audio as none was
  provided"). No error, no hint: the lane accepts the part and discards
  it — the exact trap a naive Part C wiring would ship.
- **The serving dialect is `audio_url` with a data: URL**:
  `{"type":"audio_url","audio_url":{"url":"data:audio/wav;base64,…"}}`
  → 200 in 4.8s and the model HEARD the probe (a 0.6s 440Hz beep):
  "A sharp, high-pitched electronic beep sounds briefly", with reasoning
  analyzing the actual tone/pitch/duration. (One transient 60s timeout
  observed on the first audio_url attempt — retried clean in 4.8s.)

Pinned for the Part C design pass; deliberately NOT wired this round
(chat-audio is its own campaign).

### 13. Cohere (`cohere`) — ASR behind the funded-key rider — 🟡 still parked (re-checked 2026-10-27)

Re-checked at Phase 4 round start: **no `COHERE_API_KEY` in `.env`** —
the standing §15 rider is unchanged. Cohere Transcribe (Conformer ASR,
14 languages, 2026-03 wave) remains served through the OpenAI-SDK-
compatible **Audio Transcriptions API** on the compatibility lane; no
TTS. Wire when the key lands; a hermetic-first round mirroring the chat
connector's is acceptable if the rider stays open. The connector's
honest-400 structural gate keeps answering meanwhile.

## Part C — chat with audio (C-1 + C-2 SHIPPED 2026-10-28; C-3 RESOLVED 2026-10-28 — campaign COMPLETE)

Audio as chat INPUT: voice clips riding `/v1/chat/completions` turns as
message content parts. This section is the design-pass spec (docs-only
round, no code): capability matrix over all 33 connectors, gateway
surface, per-provider translation table, and phases C-1…C-3 — each
phase executable by a fresh session from this text alone, the same
contract Parts A/B carry.

**The load-bearing structural fact: the gateway's chat hub is text-only
today.** `ChatMessage.content: string` (`packages/core/src/types.ts`,
the hub format every provider translator consumes) and the published
route schema types content `string|null` (`packages/server/src/
openapi.ts` `ChatMessage#`). No content-parts lane exists anywhere —
Part C is therefore a **hub-format campaign first** (content parts
enter, get normalized once at the boundary) and a **translation-table
campaign second** (exactly the TTS voice/format-table pattern, Part A
decision #3): every provider speaks a different audio-part shape —
three of the seven live-pinned dialects are not even the OpenAI
`input_audio` form.

### Live dialect battery (2026-10-27 — the evidence base)

One fixture, eight probes, all on our funded keys. Fixture: a 3.5s
168KB WAV (24kHz mono PCM16) generated through the Phase-0 TTS lane
(openai gpt-4o-mini-tts, voice alloy) saying *"The secret phrase is
marigold seventy-two"* — whisper-1 transcribes it verbatim ("The secret
phrase is marigold 72."), so any chat model that echoes the phrase
provably heard the audio. Prompt used everywhere: "Describe everything
you can hear in this audio clip." (and variants).

| Connector | Upstream audio-in dialect (live-pinned) | Probe result |
| --- | --- | --- |
| `openai` | **verbatim `input_audio` b64+format** — `{type:"input_audio", input_audio:{data:<b64>, format:"wav"}}` | gpt-audio-1.5 200/2.1s: refused "secret phrase" **extraction** — a phrase that appears ONLY in the audio = demonstrably heard; gpt-audio-mini 200s with `usage.prompt_tokens_details.audio_tokens:35` metered but canned-deflects on every describe/transcribe phrasing (see the self-report trap below). **`/v1/responses` REJECTS input_audio**: live 400 `"Audio input is not available."` — audio-input chat is chat/completions-only on OpenAI's own surface |
| `openrouter` | **verbatim `input_audio` b64+format passthrough** | qwen/qwen3.8-omni-flash 200/3.6s, transcript quoted verbatim; **openai/gpt-audio-mini via OR also 200 (audio_tokens 35)** — the images-lane openai/* 401 trap does NOT extend to audio chat |
| `mistral` | **verbatim `input_audio` b64+format** | voxtral-small-latest 200/1.6s, `audio_tokens:375`, transcript quoted verbatim — immediately after a canned "I'm unable to hear audio clips directly" preamble (the self-report trap) |
| `qwencloud` | **`input_audio` shape with `data` = data-URL** (`data:audio/wav;base64,…`) — the SAME quirk the Phase-2 ASR lane pinned (bare b64 400s there, presumed same here) | qwen3.5-omni-flash 200/1.2s, `audio_tokens:23`, transcript verbatim + even characterized the voice as "somewhat robotic or synthesized" |
| `mimo` | **verbatim `input_audio` b64+format on the V2.6 ids** | mimo-v2.6-flash 200/7.9s, `audio_tokens:22`, transcript verbatim — **V2.6 LANDED on the native catalog** (`mimo-v2.6-flash`/`-pro`/`-pro-ultraspeed` in live /models; V2.5's retirement flag was text-models-only) |
| `nim` | **`audio_url` with data-URL** — `input_audio` SILENTLY DROPPED upstream (spec #12; NEVER forward verbatim) | re-verified on the speech fixture: 200/7.3s, detailed description incl. verbatim transcript, accent, room-reverb characterization |
| `gemini` | **interactions input block `{type:"audio", data:<bare b64>, mime_type:"audio/wav"}`** (no data: prefix) | gemini-3.8-flash 200/8.1s, `usage.input_tokens_by_modality` carries `{modality:"audio", tokens:88}`, transcript verbatim ("adult female … marigold 72" — alloy IS female) — dialect pinned for whenever the connector grows a chat lane (**it has NO chat method today**, PC-9) |

**The canned self-report trap (pin PC-10):** omni models routinely CLAIM
they cannot hear audio while demonstrably processing it — mistral
quoted the full transcript one sentence after "I'm unable to hear
audio clips directly"; gpt-audio-1.5 refused to extract a phrase that
existed only in the audio; gpt-audio-mini deflects consistently yet
meters audio_tokens. **Live verification must check transcript CONTENT
and audio-token metering, never the model's self-report.** (This is
also why the gateway's honest-400 gate matters: a silently-dropped part
produces exactly this class of confident nonsense.)

**Catalog drift found during the sweep** (all free /models pulls,
2026-10-27): OpenRouter's audio-input chat set grew from the intake's
5 ids to **~20+** (public catalog `architecture.input_modalities`
includes audio): the google gemini fleet (gemini-4-argon down through
2.5-flash-lite, incl. `:batch` variants), xiaomi mimo-v2.6-pro/
-pro-ultraspeed/-flash + mimo-v2.5, qwen/qwen3.8-omni-flash,
thinkingmachines/inkling + inkling-small (+`:free`), meta/muse-spark-
open + muse-wonder, perceptron/perceptron-mk1.5, typesafe/jev-router,
mistralai/voxtral-small-24b-2507, nvidia/nemotron-3-nano-omni-…:free,
openrouter/auto — plus **openai/gpt-audio + gpt-audio-mini (the only
ids advertising out:text+audio)**. qwencloud carries FOUR omni chat
generations on our key (qwen3.5-omni-plus, qwen3.5-omni-flash,
qwen3.8-omni-flash, qwen3-omni-flash — non-realtime only; the
`-realtime` twins are WS non-goals). mimo's native catalog = the 4
V2.5 audio ids + the 3 V2.6 chat ids. deepinfra's public catalog hosts
**mistralai/Voxtral-Mini-3B-2507 + Voxtral-Small-24B-2507** (audio-in
chat at $0.003/min audio input, model-page priced). xai, zai, minimax,
groq: **zero audio-capable chat ids** (live pulls today).

### Part C capability matrix — all 33 connectors

Verdicts for the chat-audio-input half only (TTS/ASR verdicts live in
the Part A matrix above; a connector can be ✅ there and N/A here).

| Provider | Chat-audio verdict | Evidence |
| --- | --- | --- |
| `openai` | ✅ **WIRED (C-1, 2026-10-28)** — the reference: gpt-audio-1.5 + gpt-audio-mini | live through the gateway: audio_tokens 35 on both; mini transcribes the fixture ("Marigold, 72"); /v1/responses audio stays honest-400 (parity pin) |
| `openrouter` | ✅ **WIRED (C-1, 2026-10-28)** — verbatim passthrough on a 4-static shortlist | statics qwen3.8-omni-flash + openai/gpt-audio + -mini + mistralai/voxtral-small-24b-2507, all live-verified through the gateway; inkling + nemotron-omni:free dropped with pinned upstream failures |
| `mistral` | ✅ **WIRED (C-1, 2026-10-28)** — voxtral-small-latest only | live through the gateway: audio_tokens 375 (the battery number), transcript verbatim; voxtral-mini-latest DROPPED — upstream 400 "Invalid model" (docs-derived id that does not exist) |
| `qwencloud` | ✅ **WIRED (C-2, 2026-10-28)** — omni statics (3.5-flash/-plus + 3.8-flash), data-URL translation | live through the gateway: all three statics transcribe verbatim, `audio_tokens: 23` on every generation; `enable_thinking` never rides omni; dynamic sync drops omni (PC-5) |
| `mimo` | ✅ **WIRED (C-2, 2026-10-28)** — V2.6 chat trio (`audioInput` on the statics), verbatim b64 | live through the gateway: flash + pro transcribe verbatim, `audio_tokens` 23–24; V2.6 un-retires the family for chat (V2.5 tts/asr flag stands separately) |
| `nim` | ✅ **WIRED (C-2, 2026-10-28)** — omni static, `audio_url` re-type translation | live through the gateway: transcript verbatim + voice characterization ~9s; NO audio_tokens detail block upstream (transcript-only lane, meter passthrough defensive) |
| `gemini` | ⏸ **DEFERRED — future scope (PC-9 resolved 2026-10-28, C-3)** — the audio-block dialect is live-pinned and waiting, but the connector is image/audio-only BY DESIGN (`GeminiProvider` implements imageGeneration/imageEdit/speechGeneration/listModels — no chat method; "chat on the direct API is future scope" per the catalog) | dialect probe 2026-10-27: interactions block `{type:'audio', data:b64, mime_type}`, gemini-3.8-flash 200/8.1s, `input_tokens_by_modality` `{modality:'audio', tokens:88}`, transcript verbatim. Wiring chat-with-audio = adding a gemini chat lane FIRST — its own campaign-grade scope decision (a gemini-chat round), never bolted onto the image connector. **Re-open trigger: a gemini chat-surface round (or explicit user ask)** |
| `openai-compatible` | ✅ **WIRED HERMETIC (C-3, 2026-10-28)** — per-preset chat-audio dialect table: deepinfra (Voxtral pair, `input_audio` verbatim — vLLM-style serving) + siliconflow (Qwen3-Omni pair, `audio_url` re-type) + custom self-hosted hosts (`input_audio` passthrough); the other ten presets honest-400 (the PC-4 gate stays closed there) | deepinfra: ids + per-second audio pricing verified on its PUBLIC /models 2026-10-28 (`input_seconds` $1.66667e-5 Mini / $5e-5 Small = **$0.001/$0.003 per audio minute** — Small matches the spec-time model-page pin); no omni/new audio-chat ids (174-id sweep). siliconflow: docs-derived (below). Keyless presets = the standing hermetic-by-choice posture — **no live battery, no keys; ⚠ pin live if a key ever lands**. groq preset N/A stands (no audio-chat ids live) |
| siliconflow preset | ✅ **WIRED HERMETIC (C-3, 2026-10-28)** — `Qwen/Qwen3-Omni-30B-A3B-Instruct` + `-Thinking` statics (`audioInput`, kind chat; the `-Captioner` sibling is a captioning specialist, left un-curated) | **docs RESTORED 2026-10-28** (the intake-era 404/path-move cleared): the EN chat-completions reference now documents "`audio_url`" content parts — "The Qwen3-Omni series supports `video_url` and `audio_url` … Recommend videos and audio within 30 seconds"; the public www.siliconflow.com/models page lists the 30B-A3B trio. api `/v1/models` STILL auth-walled keylessly (`30014 Token is invalid`) — ids docs-derived, the Phase-3 CosyVoice2 posture; the exact URL form (data-URL) is docs-unpinned ⚠ — the re-type dialect follows the nim-pinned shape |
| `anthropic` | N/A — permanent | doc-cited: "Audio input is not supported; it is ignored and stripped from input" |
| `grok` (xAI) | N/A — no audio chat ids in live /models (2026-10-27); grok voice = WS realtime (decision #9) | live catalog + standing docs pins |
| `minimax` + `minimax-token-plan` | N/A — no audio ids in live /models (2026-10-27); t2a family is TTS-only, no omni chat product | live catalog |
| `zai` | N/A — llms.txt: audio = glm-asr-2512 only (no hosted voice chat; GLM voice models are CN/open-weights) | llms.txt + live /models (2026-10-27) |
| `hunyuan` | N/A — Phase 4 pinned: no chat-routable audio services exist | spec #11 |
| `cohere` | N/A (for this half) — Command chat is text-only; Transcribe is the ASR half's funded-key rider | docs-derived, standing |
| `deepseek` + `deepseek-web`, `kimi` + `kimi-web`, `perplexity`, `zai-subscription`, `qoder` + `qoder-web`, `codex`, `openai-subscription` | N/A — permanent (text-only surfaces; standing matrix rows above) | standing pins |
| web tiers (`zai-web`, `qwen-web`, `qwencloud-web`, `mimo-web`, `minimax-web`, `chatgpt-web`, `gemini-web`, `grok-web`) | N/A v1 — voice features are app-side players or realtime transports, not chat-SSE payloads; audio-asset-in-chat-SSE would reopen | standing matrix rows |

Reading: **audio-input served by 7 connectors** — the six live-verified
wires (openai, openrouter, mistral — C-1; qwencloud, mimo, nim — C-2) plus
the compat lane hermetic on its deepinfra + siliconflow presets + custom
hosts (C-3; live-pin rides a future key by choice). gemini deferred with
the dialect pinned (PC-9). Everything else is an honest 400 forever.

### Gateway surface (Part C) — what we expose

- **`POST /v1/chat/completions` grows content-parts messages.** A
  message `content` becomes `string | parts[]` (parts = `{type:'text',
  text}` and the audio shapes below). Plain-string content keeps
  working everywhere (back-compat is absolute — the array form is
  additive).
- **Three client audio shapes accepted at the boundary**, normalized
  once to an internal audio part (canonical:
  `{type:'audio', data:BASE64, format:'wav'|'mp3'}` on the hub):
  1. `{type:'input_audio', input_audio:{data:'<b64>', format:'wav'|'mp3'}}`
     — the OpenAI reference shape (primary, documented in the route
     schema);
  2. `{type:'input_audio', input_audio:{data:'data:audio/wav;base64,…',
     format:'wav'}}` — the qwencloud-ecosystem data-URL-in-data form
     (normalized on intake, never forwarded as-is);
  3. `{type:'audio_url', audio_url:{url:'data:audio/wav;base64,…'}}` —
     the de-facto industry shape (ChatGLM/qwen ecosystems; the form nim
     actually serves).
  **http(s) audio URLs honest-400 v1** — no server-side audio fetching
  (SSRF surface unchanged); the multipart ASR route stays the file
  surface for big clips. Mismatched data-URL mime/format honest-400.
- **`/v1/responses` honest-400 on audio parts** — parity pin: OpenAI's
  own Responses API rejects input_audio (live 400 "Audio input is not
  available", 2026-10-27). No gateway invention ahead of upstream.
- **`/v1/messages` honest-400 on audio parts** — Anthropic defines no
  audio content-block type; v1 invents no cross-surface shapes. The
  error names `/v1/chat/completions` as the audio-capable surface.
- **Audio-OUTPUT chat (`modalities`, request-level `audio`) is OUT of
  scope v1** (PC-7) — those request keys honest-400 naming the omission.

### Cross-cutting decisions (Part C)

Numbered PC-1…PC-10; implementation sessions treat these as settled
unless a live round contradicts them (then update this file first —
the standing roadmap rule, top of file).

1. **Chat/completions is the only audio-input surface v1** (with the
   two honest-400 parity/scope pins above). Responses-surface audio
   waits for OpenAI to ship it upstream first; messages-surface audio
   waits for an Anthropic block type or explicit user ask.
2. **Normalize once at the boundary, translate once at the provider.**
   The hub carries the internal audio part; every provider's chat
   translator maps it to its dialect from the table (next section).
   Text-parts arrays flatten to plain strings for providers with no
   dialect entry, so legacy text traffic is untouched.
3. **`image_url` parts are NOT in Part C** — honest 400 naming the
   audio scope (a vision content-parts lane would be its own campaign
   on the same hub plumbing; the door is open, not walked through).
4. **Structural honest-400 gate, pre-wire, on the aggregator**: audio
   part present + provider has no chat-audio dialect entry (capability
   absent) → 400 `unsupported_operation`-family naming the capability
   and the audio-capable connectors. **Audio is never forwarded
   verbatim to a lane not in the table** — the nim silent-drop class of
   failure is pre-empted at the gateway, not discovered by the user.
5. **Catalog signal**: `AiCapability` gains `'audio-input'` (provider
   capabilities arrays); `ModelInfo` gains `audioInput?: boolean` on
   curated statics; **`kind` stays `'chat'`** (these are chat models —
   the `kind:'audio'` statics are the TTS/ASR surface). Curation rule
   restated for the chat half: audio-chat ids enter the catalog as
   curated statics ONLY; the dynamic-sync filters stay untouched
   (gpt-audio/voxtral/omni/realtime families never flow in via filter
   loosening — Part A Phase-0 rule, unchanged).
6. **Formats: `wav` | `mp3`** (the OpenAI input_audio enum) — anything
   else honest-400; no transcoding (Part A decision #3 posture); mimes
   derived (`audio/wav`, `audio/mpeg`). Size rides the 50MB route
   bodyLimit (the gemini-edit raise) — no separate audio cap; the 25MB
   cap remains the ASR multipart lane's.
7. **Audio-OUTPUT chat is OUT of scope v1.** The TTS surface covers the
   need end-to-end; only openai serves audio-out chat on
   chat/completions (`modalities:['text','audio']` + `audio:{voice,
   format}`) and OR's openai/gpt-audio pair advertises it — thin,
   single-vendor, and it would drag audio-out envelopes through every
   translator. mimo/qwen chat-shaped TTS = the already-shipped TTS
   lanes; gemini native-audio + everyone's live/realtime = decision #9
   non-goals. Revisit only on explicit user ask.
8. **Streaming: audio input rides the existing chat SSE lanes
   unchanged** — audio in the REQUEST, text out (token streaming is
   untouched). No audio-out streaming (PC-7).
9. **gemini is a Phase C-3 decision, not a wire**: the connector is
   deliberately image/audio-only (no chat methods — `GeminiProvider`
   implements imageGeneration/imageEdit/speechGeneration/listModels).
   Chat-with-audio on gemini = add a chat lane to the connector
   (interactions-chat translation) FIRST — its own scope decision with
   its own round; the audio-block dialect is pinned and waiting.
   *(RESOLVED at C-3, 2026-10-28: **deferred/future-scope** — exactly this
   reading. No chat lane was bolted on; the dialect stays pinned with
   re-open = a gemini chat-surface round or explicit user ask.)*
10. **Verification methodology for every wire round**: assert the
    transcript CONTENT (a distinctive spoken phrase — reuse the
    "marigold seventy-two" fixture recipe, regenerate via the Phase-0
    TTS lane) AND the audio-token meter (`prompt_tokens_details.
    audio_tokens` / `input_tokens_by_modality` where upstream meters
    it). Never accept the model's self-report — 3 of 7 pinned lanes
    answered a canned "I can't hear audio" line while provably hearing
    (battery table above).

### Per-provider audio-part translation table (the C-2 deliverable shape)

| Connector | Hub audio part → upstream | Notes |
| --- | --- | --- |
| `openai` | `input_audio {data:<b64>, format}` verbatim | reference; audio_tokens metered upstream |
| `openrouter` | `input_audio {data:<b64>, format}` verbatim | any audio-in catalog id; openai/* ids serve (no 401 trap) |
| `mistral` | `input_audio {data:<b64>, format}` verbatim | voxtral chat ids only (transcribe/tts/realtime ids are other surfaces) |
| `qwencloud` | `input_audio {data:'data:audio/<fmt>;base64,…', format}` — **data-URL string in `data`** | the Phase-2 ASR-lane quirk, same on omni chat (live-pinned) — **WIRED C-2**: audio_tokens 23 on every omni generation, `enable_thinking` excluded on omni |
| `mimo` | `input_audio {data:<b64>, format}` verbatim | V2.6 chat ids; the V2.5-ASR bare-part/no-text rule is that lane's, not chat's — **WIRED C-2**: flash + pro verbatim, audio_tokens 23–24 |
| `nim` | `audio_url {url:'data:audio/<fmt>;base64,…'}` — **whole part re-typed** | `input_audio` is SILENTLY DROPPED upstream — the trap PC-4 exists for — **WIRED C-2**: transcript-only lane, no audio_tokens block upstream |
| `gemini` (future chat lane) | interactions input block `{type:'audio', data:<bare b64>, mime_type}` | pinned 2026-10-27; **DEFERRED (PC-9, resolved C-3 2026-10-28)** — the connector has no chat method; re-open = a gemini chat-surface round |
| `openai-compatible` deepinfra preset | `input_audio {data:<b64>, format}` passthrough (vLLM-style serving) | Voxtral-Mini-3B + Small-24B; **WIRED C-3 hermetic** — ids + per-second audio pricing verified on the public /models; ⚠ shape presumed, pin live if a key ever lands |
| `openai-compatible` siliconflow preset | `audio_url {url:'data:audio/<fmt>;base64,…'}` — the audio_url re-type (the nim-shared shape) | Qwen3-Omni-30B-A3B-Instruct + -Thinking; **WIRED C-3 hermetic** — docs-cited part type (docs restored 2026-10-28); ⚠ URL form docs-unpinned, follows the nim-pinned dialect |
| `openai-compatible` custom hosts | `input_audio {data:<b64>, format}` passthrough | **WIRED C-3** — the OpenAI shape IS the self-hosted passthrough dialect (any host implementing OpenAI chat + audio) |

### Delivery phases (Part C)

| Phase | Content | Why this order |
| --- | --- | --- |
| **C-1 — hub lane + passthrough trio** | content-parts on the hub format (`ChatMessage.content` union + normalized audio part) + route/openapi schema growth + the aggregator honest-400 gate (PC-4) + `'audio-input'` capability/`audioInput` statics plumbing + three wires: `openai` (gpt-audio-1.5 + gpt-audio-mini statics), `openrouter` (curated audio-in shortlist — suggest the qwen omni, voxtral-small, nemotron omni, inkling, openai pair; effort-cheap verbatim), `mistral` (voxtral-small-latest + voxtral-mini-latest) | **✅ SHIPPED + LIVE-VERIFIED 2026-10-28** — hub lane + gate + PC-7 pins + audio-token meter passthrough (`prompt_tokens_details.audio_tokens` on sync + SSE closing chunks); shortlist pruned live (inkling/nemotron:free dropped, pinned); voxtral-mini dropped (invalid upstream id); bonus: the responses-input single-element-array ajv fix |
| **C-2 — native dialects** | `qwencloud` (omni statics: qwen3.5-omni-flash minimum, the 4-generation set per the newest-generation rule; data-URL translation) · `mimo` (mimo-v2.6-flash/-pro statics) · `nim` (omni static; audio_url re-type translation) | **✅ SHIPPED + LIVE-VERIFIED 2026-10-28** — all three dialects wired exactly per the table and live-verified through the gateway on the marigold fixture (qwencloud trio audio_tokens 23 each · mimo trio verbatim 23–24 · nim omni verbatim, no meter block); qwen3-omni-flash left un-curated per the newest-generation rule (on-the-spot routing); connectors-with-audio-input 3 → 6 |
| **C-3 — conditionals** | `gemini` (PC-9 scope decision: a gemini chat lane or permanent deferral) · compat `deepinfra` voxtral statics (hermetic posture; live ride only if a key ever lands) · siliconflow re-check · standing riders unaffected | **✅ RESOLVED 2026-10-28 — verdicts + one hermetic wire; CAMPAIGN COMPLETE.** gemini **DEFERRED** (PC-9 resolved per the spec's default: the connector is image/audio-only by design — no chat method exists, and adding one is its own campaign-grade round; the interactions audio-block dialect stays live-pinned with re-open = a gemini chat-surface round) · deepinfra **WIRED HERMETIC** (public-/models id-verify 2026-10-28: the Voxtral pair present with in-catalog per-second audio pricing $0.001/$0.003 per audio min, no omni/new ids in the 174-id sweep; `input_audio` verbatim dialect; statics + capability claims + PC-4 gate open on the preset) · siliconflow **WIRED HERMETIC** (docs RESTORED — the chat-completions reference now names `audio_url` parts for the Qwen3-Omni series ≤30s; public models page lists the trio; Instruct + Thinking curated, Captioner left out; `audio_url` re-type dialect; api /models still auth-walled) · custom self-hosted hosts get the `input_audio` passthrough (the speech/TTS posture). **No live spend on the keyless presets (the standing posture); the two external riders (groq console terms, cohere key) are outside the campaign.** |

Per-phase requirement details a fresh session needs: upstream
contracts = the live battery table + each connector's shipped provider
file (openai near-passthrough; openrouter chat provider already
normalizes messages; mistral chat provider likewise; qwencloud/mimo/nim
chat providers gain a content-part step in their existing message
translation). Tests per the standard audio-round footprint (Part A
decision #8) + content-part specifics: boundary normalization (three
shapes in), flatten-back-compat (string traffic unchanged), honest-400s
(http URL, bad mime, format enum, image_url scope, no-capability
provider), translation-table payload shapes per dialect, and the PC-10
live verification battery (transcript content + audio-token meter) per
connector. Guides: audio-input section per wired connector's guide;
coverage rows + this file's status flips on ship.

**End state at C-2 (REALIZED 2026-10-28)**: 6 connectors with chat-audio
input (connectors-with-audio stays 10 on the TTS/ASR half — this matrix
counts the chat half separately); C-3 potentially 8.

**End state at C-3 (REALIZED 2026-10-28 — CAMPAIGN COMPLETE)**: audio-input
served by **7 connectors** (the six live-verified + `openai-compatible`
hermetic on deepinfra + siliconflow + custom hosts); gemini deferred with
the dialect pinned. Full campaign tally: **TTS/ASR on 10 connectors +
audio-input chat on 7 + every conditional resolved with evidence** (hunyuan
mall RED, nim hosted ASR RED, cohere key-rider, gemini deferred, groq TTS
terms-rider).

## Sources (index)

Live probes (our keys, 2026-10-26): authenticated `/models` on
api.openai.com, api.x.ai, api.xiaomimimo.com,
tokenhub-intl.tencentcloudmaas.com, maas.qwencloudapi.com,
api.minimax.io, api.mistral.ai, generativelanguage.googleapis.com,
api.z.ai, api.moonshot.ai, api.deepseek.com,
integrate.api.nvidia.com, openrouter.ai (public), api.groq.com;
zero-cost route probes: minimax t2a_v2/t2a_pro (both keys) +
/v1/audio/transcriptions 404, qwencloud multimodal-generation
voice-required. Docs: platform.openai.com API reference (audio);
developers.openai.com guides + pricing; docs.x.ai audio pages;
openrouter.ai audio-apis announcement; docs.mistral.ai endpoint ref +
studio audio; ai.google.dev speech-generation + audio + omni;
platform.minimax.io t2a reference; mimo.mi.com TTS/ASR/pricing docs;
alibabacloud.com + help.aliyun.com Model Studio TTS/ASR refs;
docs.z.ai glm-asr-2512 + llms.txt; tencentcloud.com 1300 model list
(78934) + pricing (78937); build.nvidia.com canary model card;
cohere.com/blog/transcribe + docs.cohere.com compatibility-api;
platform.claude.com OpenAI-SDK compat (audio stripped);
docs.perplexity.ai; kimi.com help center; console.groq.com docs;
docs.deepinfra.com; docs.siliconflow.com; docs.sambanova.ai.

Part C C-3 round (2026-10-28): gemini deferred per PC-9 (no chat method on
the connector — the spec's own default reading; dialect stays pinned);
deepinfra public-/models sweep (174 ids — the Voxtral pair with in-catalog
per-second audio pricing, zero omni/new audio-chat ids) + siliconflow docs
re-check (docs.siliconflow.com EN chat-completions reference restored: the
`audio_url` sentence for the Qwen3-Omni series; www.siliconflow.com/models
public listing of the 30B-A3B trio; api /v1/models still 30014 auth-walled)
— both free, zero-cost probes per the keyless posture; hermetic wire +
statics per the Phase-3 pattern; no live battery.

Part C C-2 wire round (2026-10-28): the gateway battery above on fresh
marigold fixtures (OPENAI mints + whisper-verifies; QWENCLOUD / MIMO /
NVIDIA keys serve the three dialect lanes — audio_tokens 23/23–24/absent
pins recorded in the phase table and translation table).

Part C design pass (2026-10-27): the dialect battery above (8 chat
calls + 1 TTS fixture + 1 whisper sanity on the funded OPENAI /
MISTRAL / OPENROUTER / QWENCLOUD / MIMO / NVIDIA / GEMINI keys);
catalog pulls openai/mistral/mimo/zai/xai/groq/minimax (authenticated)
+ openrouter/deepinfra (public, modality metadata) + qwencloud
compatible-mode; deepinfra.com Voxtral-Small-24B-2507 model page
($0.003/min audio input); siliconflow docs 404 (path moved) — the
conditional row's ⚠.
