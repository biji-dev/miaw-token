# Provider roadmap (internal)

Working notes for the next wave of provider connectors. Not part of the
published site. Researched 2026-09-28 against live sources (OpenRouter
rankings, official vendor docs, GitHub); sources listed at the bottom.
**Update this file when live verification during implementation changes any
constant** — same discipline as `GEMINI-WEB-RESEARCH.md`.

This document is the requirement source for each connector: when an
implementation session starts for a provider, its section below is the
spec. Connectors ship one by one — see the status paragraphs in each
section and the Current state table for what is already implemented
(the text queue Tiers 1-4 are ALL shipped + live-verified; the
image-generation + image-edit campaigns are documented in
`docs/IMAGE-GENERATION-ROADMAP.md` with run-log entries below).

## Current state (2026-10-26)

Thirty-three connectors exist; every cataloged id has a working adapter (no
stubs):

| Provider id | Transport | Guide |
| --- | --- | --- |
| `openai` | Official API key (`api.openai.com/v1`) | AI-API docs |
| `anthropic` | Dual-credential: Claude OAuth (Keychain/console refresh) **or** console API key (`ANTHROPIC_API_KEY` / a Connect-screen key, which wins until removed) — both tiers live-verified 2026-10-25 (Part B §14: direct-key battery 7/7; `claude-haiku-5-5` curated; adaptive-thinking dialect) | `claude-oauth` |
| `codex` | Native bridge — local `codex` CLI binary; catalog from `~/.codex/models_cache.json` | `codex-subscription` |
| `openai-subscription` | OAuth PKCE → `chatgpt.com/backend-api/codex` | `openai-chatgpt-subscription` |
| `zai-subscription` | API key — GLM Coding Plan (`api.z.ai/api/coding/paas/v4` + `/api/anthropic`) | `zai-subscription` |
| `zai-web` | Sidecar child process (vendored Go `sidecar/glm-free-api`) at `127.0.0.1:3001/v1` | `zai-web` |
| `qwen-web` | Web HTTP — `chat.qwen.ai` `/api/v2/chat/completions` + Baxia harvester | `qwen-web` |
| `qwencloud` | API key — QwenCloud MaaS (prefix routing Token Plan / PAYG) | `qwencloud` |
| `qwencloud-web` | Web HTTP — qwencloud.com `/try-ai` "zelda" RPC + Baxia harvester | `qwencloud-web` |
| `chatgpt-web` | Resident Chrome (Cloudflare TLS wall) / node escape hatch | `chatgpt-web` |
| `gemini-web` | Resident Chrome (default) / node (PSIDTS window) | `gemini-web` |
| `deepseek` | API key — DeepSeek platform (`api.deepseek.com`), pay-as-you-go | `deepseek` |
| `deepseek-web` | Web HTTP — chat.deepseek.com native bridge + local Baxia PoW (node fetch passes the WAF) | `deepseek-web` |
| `mimo` | API key — Xiaomi MiMo platform (`api.xiaomimimo.com/v1`), pay-as-you-go; **audio TTS+ASR ✅ 2026-10-27 (audio Phase 2, V2.5 chat dialects) + audio-INPUT chat GREEN on V2.6 (`mimo-v2.6-flash` live 2026-10-27, verbatim `input_audio` b64 — V2.6 landed on the native catalog, un-retiring the family for the chat half; Part C wire pending) — AUDIO-ROADMAP Part C** | `mimo` |
| `mimo-web` | Web HTTP — aistudio.xiaomimimo.com native bridge (JSON + named SSE events; serviceToken minted from the Xiaomi passport on 401) | `mimo-web` |
| `openrouter` | API key — OpenRouter aggregator (`openrouter.ai/api/v1`), usage-based credits | `openrouter` |
| `grok` | API key — xAI official API (`api.x.ai/v1`), pay-per-token | `grok` |
| `grok-web` | Resident Chrome — grok.com WebSocket gateway (`/ws/mgw/`) on the login profile | `grok-web` |
| `kimi` | API key — Moonshot official API (`api.moonshot.ai/v1`), pay-per-token | `kimi` |
| `kimi-web` | Web HTTP — www.kimi.ai Connect-protocol bridge (`ChatService/Chat`) + refresh-token exchange | `kimi-web` |
| `qoder` | PAT (`pt-…`) — official Forward API (`api.qoder.com/v1`), subscription credits; hermetic-first; live-probed 2026-10-21: valid PAT is **Bearer-rejected** (401 TOKEN_INVALID) — surface live-blocked, `qoder-web` is the working path | `qoder` |
| `qoder-web` | Web HTTP — COSY-signed client-protocol gateway (`api3.qoder.sh/algo/api/v2/…`, live-confirmed serving host) + PAT→jobToken exchange; **live-verified 2026-10-21** (13-key lineup, reasoning_content deltas, in-band 403/105 re-auth, quota/usage rider) | `qoder-web` |
| `hunyuan` | API key — Tencent TokenHub intl (`tokenhub-intl.tencentcloudmaas.com/v1`), pay-per-token; **audio PARKED RED 2026-10-27 (audio Phase 4): the mall's 15 audio ids are listed+priced but no serving lane exists (chat 400s the ids, `/v1/audio/*` 404s, the `/wand/` audio skeleton rejects every action) — AUDIO-ROADMAP spec #11** | `hunyuan` |
| `minimax` | API key — MiniMax PAYG (`api.minimax.io/v1`), pay-per-token | `minimax` |
| `minimax-token-plan` | Subscription Key — MiniMax Token Plan (flat fee, 5-hour + weekly quota windows; inherits the minimax adapter + quota `keyStatus`) | `minimax` |
| `minimax-web` | Web HTTP — MiniMax Agent (agent.minimax.io) signed-fingerprint bridge (two rotating JWTs + MD5 `x-signature`/`yy` over an ordered query; renewal on 401) | `minimax-web` |
| `mistral` | API key — Mistral La Plateforme (`api.mistral.ai/v1`), pay-per-token | `mistral` |
| `cohere` | API key — Cohere compatibility/v1 Chat lane (`api.cohere.com/compatibility/v1`), pay-as-you-go; hermetic-first (no key at wiring — live /models + chat pins pending a funded key; bad-key 401 envelope live-probed) | `cohere` |
| `nim` | API key — NVIDIA NIM (`integrate.api.nvidia.com/v1`), trial credits / PAYG migration; **audio: hosted ASR PARKED RED 2026-10-27 (audio Phase 4 — the whole `/v1/asr/` family 404s, catalog downloadable-only) + omni audio-input GREEN as the Part C lead-in (`audio_url` data-URL dialect; `input_audio` silently dropped) — AUDIO-ROADMAP spec #12** | `nim` |
| `perplexity` | API key — Perplexity Agent API (`api.perplexity.ai`, Responses protocol — the Router API is limited-preview) | `perplexity` |
| `gemini` | API key — Google AI direct (`generativelanguage.googleapis.com`, AI Studio key; `x-goog-api-key` header, not Bearer) — image-first connector (no chat surface); image ✅ `POST /v1/images/generations` via the Interactions API (`/v1beta/interactions`); **audio TTS ✅ 2026-10-27 (audio Phase 2): same interactions endpoint, `structured_speech_config.speakers:[{voice}]` string dialect, wav-only, statics gemini-3.8-flash-tts + -flash-lite-tts**; audio-INPUT dialect live-pinned 2026-10-27 (audio Part C: interactions `{type:'audio', data:b64, mime_type}` block on regular chat models) but rides any future chat lane — the connector stays image/audio-only (AUDIO-ROADMAP Part C decision PC-9) | `gemini` |
| `zai` | API key — Z.AI PAYG open platform (`api.z.ai/api/paas/v4`, console key, Bearer) — image-first connector (PAYG images); image ✅ `/v1/images/generations` via `api.z.ai/api/paas/v4`; **audio ASR ✅ 2026-10-27 (audio Phase 2): glm-asr-2512 multipart transcription — the connector's first non-image capability** | `zai-api` |
| `openai-compatible` (+ `openai-compatible:<name>` endpoints) | Bearer `/chat/completions` per endpoint; multi-endpoint via `.miaw/openai-compatible.json`; 12 built-in host presets (preset-pack round 2026-10-26) | [OpenAI-compatible guide](/openai-compatible) |

Covered vendors: OpenAI, Anthropic, Google, Z.ai (Zhipu), Qwen (Alibaba),
DeepSeek, Xiaomi, xAI, Moonshot, Tencent, MiniMax, Mistral, Cohere, NVIDIA — plus every
OpenRouter-routed vendor via the
`openrouter` aggregator.
Everything else is a gap —
the open-weight hosts and the rest of the queue have **zero
occurrences in code or docs** as connectors (`deepseek`/`mimo` also appear
as QwenCloud-hosted upstream models, but both now have direct connectors
of their own). The remaining un-roadmapped landscape is triaged in the
[Direct-API & intake queue](#direct-api--intake-queue-2026-10-25) below.

## Priority evidence (OpenRouter, week of 2026-09-21)

Vendor share of OpenRouter requests — the strongest quantitative
popularity signal available:

| Vendor | Share | Status for us |
| --- | --- | --- |
| DeepSeek | **24.4%** | **gap — #1 priority** |
| Google | 20.5% | covered (`gemini-web`, `openai`-adjacent surfaces) |
| OpenAI | 17.9% | covered (4 connectors) |
| Z.ai | 9.0% | covered (2 connectors) |
| Qwen | 6.4% | covered (4 connectors) |
| Stealth (unknown lab) | 3.1% | watchlist only (model identity unknown) |
| Anthropic | 2.7% | covered — consumed via subscriptions, hence low OR share |
| Xiaomi | 2.5% (+32% WoW, fastest-growing named vendor) | **gap — Tier 1** |
| Mistral | 2.4% | gap — Tier 3 |
| All others (Tencent, NVIDIA, Moonshot, MiniMax, Meta, xAI…) | 11.1% | gaps — Tiers 1–3 |

Top models by weekly tokens: DeepSeek V4.1 Flash #1 (19.6T), GLM 5.3
Flash #2, Space Bunny Alpha #3 (Stealth), Tencent Hy4-preview #4 (9.64T;
#2 monthly at 56.4T), GPT-5.6 Luna #5, Nemotron 3 Ultra #7 (free),
**MiMo-V2.6-Flash #8** (new). Cross-signals: Arena text — Claude Opus 5.5
#1 (Anthropic 8 of top 15; best open-source: Kimi K3 Max #16, MiMo V2.6
Pro #23); Artificial Analysis Index — Claude Opus 5.5 #1, Qwen3.8 Max #3.

Reading: token-volume leaders (cheap open-weight "flash" models driving
coding agents) differ from quality leaders (Anthropic/OpenAI/Google, who
are mostly consumed via first-party/subscription channels — our exact
use case). A local-first gateway should cover **both** lists.

## The queue

Popularity pairs: each provider ships its cheap official-API connector
and its web/subscription connector together, ordered by usage share.

| # | Provider | Connectors | Why |
| --- | --- | --- | --- |
| **Tier 1** | | | |
| 1 | DeepSeek | `deepseek` ✅ shipped 2026-09-28 + `deepseek-web` ✅ shipped + live-verified 2026-10-04 + native `/anthropic` ✅ 2026-10-05 | #1 vendor by requests (24.4%); web chat is free; API is OpenAI + Anthropic compatible |
| 2 | Xiaomi MiMo | `mimo` ✅ shipped 2026-09-30 + `mimo-web` ✅ shipped 2026-10-04 | Fastest-growing vendor (+32% WoW); OpenAI-compatible API + Token Plan; simple cookie-replay web |
| 3 | OpenRouter | `openrouter` ✅ shipped + live-verified 2026-09-30 | One key covers every remaining vendor (Tencent Hy4, Nemotron, Meta, Stealth, …); OpenAI-compatible |
| **Tier 2** | | | |
| 4 | xAI Grok | `grok` ✅ shipped + live-verified 2026-10-01 + `grok-web` ✅ shipped + live-verified 2026-10-04 | Flagship grok-4.7; web chat free (fast + auto modes verified) with expert/heavy SuperGrok-gated |
| 5 | Moonshot Kimi | `kimi` ✅ shipped + live-verified 2026-10-01 + `kimi-web` ✅ shipped + live-verified 2026-10-04 + native `/anthropic` ✅ 2026-10-05 | Kimi K3 — best open-source on Arena; API + Anthropic endpoint; web token replay |
| 6 | Tencent Hunyuan | `hunyuan` (API only) | #4 weekly / #2 monthly tokens; official OpenAI-compatible API exists now |
| **Tier 3** | | | |
| 7 | MiniMax | `minimax` ✅ shipped + live-verified 2026-10-02 + `minimax-web` ✅ shipped + live-verified 2026-10-05 + native `/anthropic` ✅ 2026-10-05 + `minimax-token-plan` ✅ shipped + live-verified 2026-10-06 | M3 open-weight; official Anthropic endpoint; Token Plan subscription matches zai-subscription pattern |
| 8 | Mistral | `mistral` (API only) | Web reverse scene is dead; API + Vibe Pro $14.99/mo subscription |
| **Tier 4 / backlog** | | | |
| 9 | Generic custom endpoint | `openai-compatible` + host presets — ✅ shipped 2026-10-06 · images passthrough + per-preset dialects ✅ shipped (hermetic-verified) 2026-10-10 · preset pack 8 → 12 hosts ✅ shipped (hermetic) 2026-10-26 | One connector covers Groq/Cerebras/Together/Fireworks/DeepInfra/Novita/SiliconFlow/Chutes/SambaNova/Nebius/Baseten/Hyperbolic |
| 10 | NVIDIA | `nim` ✅ shipped + live-verified 2026-10-04 | Free tier NIM API; Nemotron 3 Ultra top-10 on OpenRouter |
| 11 | Perplexity | `perplexity` ✅ shipped 2026-10-08 | **SHIPPED 2026-10-08 on the Agent API** (OpenAI Responses protocol at `api.perplexity.ai/v1`): the Router API (OpenAI chat-completions + Responses + Anthropic-Messages protocols, same vendor-slug models) was **403 limited-preview** on our key, so the connector targets the generally-available Agent API; Router surfaces are a future add-on behind preview access (api@perplexity.ai). Curated quartet `perplexity/kimi-k3`, `glm-5.3`, `glm-5.3-flash`, `nemotron-3-ultra-550b-a55b` |
| 12 | Chinese clouds | triage | Doubao (only with CN Volcengine account; flagship `doubao-seed-2-1-pro-260915` + `doubao-seed-evolving`, Coding Plan Anthropic-compatible since 2025-11), StepFun Step Plan (subscription pattern; `step-5-preview` spotted live on Tencent TokenHub 2026-10-07); skip Baidu/Spark/01.AI |
| 13 | Qoder (Alibaba) | `qoder` ✅ shipped (hermetic) 2026-10-21 + **live-probed 2026-10-21: PAT class Bearer-rejected on api.qoder.com — Surface A live-blocked, `qoder-web` is the working path** + `qoder-web` ✅ shipped (hermetic) + **live-verified 2026-10-21** (api3 serves; 13-key lineup pinned; reasoning_content not `<think>`; in-band 403/105 re-auth proven; quota/usage 200) | New-vendor intake (M3 shape): the agentic-coding platform's subscription credits carry the full multi-vendor lineup (Qwen3.8-Max, DeepSeek-V4, GLM-5.3, Kimi-K3, MiniMax-M2.7) through **two PAT-authenticated surfaces** — the official Forward API (`api.qoder.com/v1/chat/completions`, PAT as plain Bearer, OpenAI-shaped) and the IDE/CLI client-protocol gateway (COSY-signed `api1.qoder.sh`, jobToken exchange); an MIT **TypeScript** reference exists for the hard one. Part B §13 |
| — | Watchlist | — | "Space Bunny Alpha" **confirmed real: #1 OpenRouter weekly usage (33T tokens) but hidden from the public `/models` catalog — a connector must hardcode the id**; Meta muse-spark confirmed (`meta/muse-spark-1.3` live); "Hunter Alpha" **resolved** = historical MiMo-V2-Pro — closed |

## Direct-API & intake queue (2026-10-25)

Research round 2026-10-25 triaged everything not yet a connector. Three
actionable items — each gets its own dedicated implementation session —
plus recorded skip verdicts. One finding internal to an existing
connector leads the queue: the `anthropic` connector's direct console-API
tier is fully implemented in code but **dormant and never
live-verified** (the credential chain prefers OAuth at every step, and
the direct account is credit-blocked — coverage §0 Hold), so it never
appeared as a connectable API tier in the playground.

| # | Item | Shape | Spec |
| --- | --- | --- | --- |
| 1 | **anthropic direct-API tier** — surface the console API-key credential as a first-class path on the existing `anthropic` connector (Connect screen shows browser-login **and** API-key entry), re-curate the stale lineup (`claude-haiku-4-5` retirement window has passed; `claude-haiku-5-5` shipped Oct 7), live-verify every surface **on the key credential** (direct tier has only ever been proven via OAuth) | Dedicated session, effort **S-M** | Part B §14 |
| 2 | **Cohere** (`cohere`) — the one remaining first-party lab API with a real self-serve surface (Command A+ flagship, OpenAI-compatible Chat v2, trial keys) | Dedicated session, effort **S** (mistral-lineage thin provider) — **✅ shipped 2026-10-26 hermetic-first** (Part B §15; live /models + chat pins pending a funded key) | Part B §15 |
| 3 | **Inference-host preset pack** — Cerebras, SambaNova, Nebius, Chutes, Baseten, DeepInfra, Fireworks (+ Hyperbolic) are all OpenAI-compatible inference hosts; they belong to the `openai-compatible` preset lane, not dedicated connectors. One session adding catalog presets + docs table rows + free-tier notes — **✅ shipped 2026-10-26** (8 → 12 presets: sambanova/nebius/baseten/hyperbolic added docs-verified, all 12 catalogs re-verified, deepinfra Kimi-K3 → K2.6 refresh, free-tier notes; hermetic — presets + docs, never keys) | Single session, effort **S** | Row 9 lane (no new Part B spec — the compat guide governs) |

**Skip verdicts (recorded, not queued):**

- **AI21** — Bedrock-first retreat; the first-party platform is
  increasingly a side channel and Bedrock's Jamba 1.5 rides a retirement
  schedule. No connector.
- **Amazon Bedrock / Nova, Azure OpenAI, Vertex AI / Microsoft Foundry**
  — enterprise IAM + deployment-ARN auth shapes, not local-first API
  keys; out of scope for this gateway's credential model. (Claude models
  on those clouds are covered by `anthropic`/`openrouter` anyway.)
- **Meta** — no first-party API; weights are served by the generic hosts
  and `openrouter` (existing watchlist entry stands).
- Inference hosts are **not** skips, they are lane-3 presets; the
  together/siliconflow/novita key lanes remain CLOSED-BY-CHOICE
  (2026-10-24) — the pack only adds presets + docs, never keys.

## Post-campaign maintenance queue (2026-10-06)

The integration campaign is complete — every actionable item above shipped
and live-verified. What remains is recurring maintenance, queued with
triggers. Each entry says when to run it and which session shape to use
(prompts live in the guide session / memory, not here).

| # | Job | Trigger | Shape |
| --- | --- | --- | --- |
| M1 | **Web-bridge health check** — run the full live integration suite + per-bridge probes for the 5 web bridges (deepseek-web, grok-web, kimi-web, mimo-web, minimax-web) and the session-based surfaces (chatgpt-web, gemini-web, qwencloud-web); classify failures env-expiry vs churn; fix constants forward, spin churn into its own fix session using the per-provider research doc as the map. Known failure points: DeepSeek PoW scheme rotation, grok sso re-seed, kimi token refresh, mimo passport mint + ~24h serviceToken, minimax dual-JWT renewal, hy3 service gates drifting to Stopped on Tencent's side. | Every 4–6 weeks, or whenever the playground shows honest web-connector errors, or after a provider-side model/protocol change. First run: after the chatgpt-web + openai-subscription re-auths so the suite is clean of known env debt. | GLM-5.3 session (diagnosis is the work); `MIAW_INTEGRATION=1` full run + honest-error probes; fix-forward small commits directly on main (crosscheck precedent). |
| M2 | **Connector-guides staleness sweep** — verify every published guide against live reality: curated model ids still served, pricing numbers, console key URLs, protocol constants vs the code, dead links. | First run ~2026-11 (guides are current as of 2026-10-06; each connector session updated its own), then quarterly. Also run after any M1 round that found churn. | `/delegate-tasks` **check-mode**: GLM-5.3 architect writes check specs (file-disjoint, one per guide cluster), Flash reviewer actors produce typed findings, no edits during the run; confirmed findings become small fix commits after review. |
| M3 | **New-vendor intake** — when a new frontier provider cracks the OpenRouter top-10 or a notable model launches with an API: research wave (usage evidence + web/API/reference scan), write the roadmap section, then the standard one-session Part C prompt. Second-key-type vendors reuse the minimax-token-plan twin recipe. | Whenever a new vendor emerges worth covering. | Guide session researches + writes the roadmap section; execution session per the Part C playbook (Flash for Surface-A, flagship for Surface-B). |
| M4 | **Model-freshness sweep** — probe every provider's `/models` with the local `.env` keys + the public OpenRouter catalog; diff against the curated `models.ts` lists; queue catalog updates for the next verified session; watch announced retirements (e.g. claude-haiku-4-5 ~Oct 15–19 2026) and launch waves (Mistral Large 4 + GPT-6.1 landed within a day of the first run). No script exists yet — candidate: `npm run models:check` wrapping the probe recipe from the 2026-10-07 run log. | Monthly, or right after a major launch wave. | Small read-only session; findings land in `docs/PROVIDER-COVERAGE-REPORT.md` §4 + the queue below; code edits follow the per-provider live-verify convention. |

Standing prerequisite (user-side, blocks a clean M1 first run):
re-auth `npm run auth:openai-subscription`. The chatgpt-web half closed
2026-10-24: fresh extractor jar (`.chatgpt-web-token.env`, primary capture
route) plus the connector drift fix below.

**chatgpt-web drift fix (2026-10-24)** — the connector 403'd on
`/api/auth/session` after the 2026-10-09 headless-by-default flip: two
stacked causes, both Cloudflare-side. (1) chatgpt.com's Cloudflare
challenges the headless Chrome UA outright (`cf-mitigated: challenge` on
the parked page + `/api/auth/*` + `/sentinel/*`, while `/backend-api/*`
passes), and the seeded `cf_clearance` is UA-bound — fix: the resident
browser pins its user agent to the session jar's captured UA. (2) The
transport's Playwright `exposeFunction` chunk relay installs a CDP
`Runtime.addBinding` artifact in the page, and the challenge's Turnstile
fails any page carrying it (pinned by bisection: binding present ⇒
permanent challenge even headful-pinned; absent ⇒ clears in ~2s) — fix:
the relay rides plain page `console.log` lines. Live-verified headless:
session 200 + accessToken, generate+stream + identity green, playground card
Test ✓ 3.8s + streamed auto round-trip. (3) The `auto` slug now runs the
"instant" experience: whole answers arrive as bare `{"v":{"message":…}}`
snapshots with no `o` field or append stream, which the delta parser
previously dropped (empty replies) — the parser treats bare message
snapshots as adds. Riders: the
`cf-mitigated` response header is now the authoritative challenge signal
in error classification; the agent waits out the first-park interstitial
before serving fetches; the login capture recognizes chunked `.0/.1`
session cookies (the JWE token outgrew the cookie limit — plain name no
longer exists); extractor documented as the primary capture (Google SSO
loops in the automation login window). See docs/CHATGPT-WEB-GUIDE.md.

## Image-generation campaign (queued 2026-10-09)

Cross-cutting follow-on to the 2026-10-09 OpenRouter image round: bring
image generation to every connector whose upstream offers it. **The
requirement source is `docs/IMAGE-GENERATION-ROADMAP.md`** — capability
matrix for all 30 campaign-era connectors (framing note at its top covers
the later qoder intake), phased queue, cross-cutting decisions, and
a per-provider spec (this file keeps owning chat-side connector specs;
each shipped image phase adds its run-log entry here as usual).

Summary of the queue (details + specs in the image roadmap):

- **Phase 0** ✅ openai / openai-subscription / openrouter wired; OR
  `openai/*` image-endpoint 401 re-check open.
- **Phase 1 — quick wins** ✅ **COMPLETE 2026-10-10**: `grok`
  ✅ **shipped + live-verified 2026-10-09** (grok-imagine-image-2.0 on
  `/v1/images/*`), `minimax` ✅ **shipped + live-verified 2026-10-10**
  (image-01 on `/v1/image_generation`), `zai-web` ✅ **shipped +
  live-verified 2026-10-10** (image.z.ai bridge — reference
  implementation already vendored in the sidecar; two live drifts
  corrected, see the round-3 run log below).
- **Phase 2 — medium API**: ✅ `hunyuan` **shipped + live-verified
  2026-10-10** (hy-image-v3 on the TokenHub `/wand/` endpoint; decision
  #7's capability-driven playground classification folded into the same
  round — see the run log below). ✅ `nim` **shipped + live-verified
  2026-10-10** (hosted FLUX genai endpoints — see the run log below).
  ✅ `openai-compatible` images passthrough **shipped 2026-10-10**
  (hermetic-verified — preset keys absent from `.env`, live happy-path
  verification pending; host-error/statics/keyless lanes live-proven —
  see the run log below). ✅ `gemini` direct **shipped + live-verified
  2026-10-11** (Interactions API, nano-banana family — see the run log
  below). ✅ `zai` PAYG images **shipped + live-verified 2026-10-11**
  (`glm-image` + `cogview-4-250304` on `api.z.ai/api/paas/v4/images/
  generations` — see the run log below). **Phase 2 COMPLETE** — 5 of 5
  rounds shipped + live-verified; compat's preset-key live verification
  remains the sole open follow-up, Phase 3 (web tiers) next.
- **Phase 3 — web protocols**: ✅ `gemini-web` **shipped + live-verified
  2026-10-11** (round 1 — `gemini-web/nano-banana` through the resident
  browser's 3-hop manifest byte walk, protocol captured first; see the
  run log below). Next: `grok-web` (Imagine extraction — flags already
  sent upstream), `qwen-web`/`qwencloud-web` (image-mode discovery);
  `chatgpt-web` optional last (subscription path already ships).
- **Phase 4 — conditional**: ✅ cheap-batch round 2026-10-12: `minimax-token-plan`
  image static **shipped + live-verified**, `openrouter` statics expansion
  **shipped** (seedream-5-0-flash + flux.2-klein-4b, real-generation-verified;
  the `openai/*` image 401 re-check still vendor-side red), `qwencloud`
  DashScope-native probe **parked with findings** (endpoint + key GREEN,
  gated on the token-plan quota reset 10-22 — **park DISSOLVED 2026-10-24:
  the Token Plan LAPSED and a PAYG `sk-ws-…` key serves the full family,
  generation + reference editing SHIPPED + LIVE-VERIFIED** — run log below),
  NIM schnell re-checked
  **still 504** upstream (504 again 2026-10-22 — hard-down 12 days and
  counting; the OpenRouter `openai/*` image lane also re-checked
  2026-10-22: **still 401 vendor-side** — OR forwards to OpenAI with its
  own `sk-proj-…` key and OpenAI rejects it, `provider_name: "OpenAI"`).
  ✅ **round 13 2026-10-12: `minimax-web` image mode
  shipped + live-verified** (discovery resolved — the composer button is
  cosmetic, images ride the chat SSE as an agentic connector tool loop;
  `minimax-web/image-01` static; grok-web url-mode e2e rider also CLOSED
  the same day — see the run log). **The no-prerequisites queue is EMPTY.**
  Remaining: `mistral` Agents-tool path (stretch only).
- Permanent N/A (no upstream image model): anthropic, codex,
  zai-subscription, deepseek(+web), mimo(+web), kimi(+web), perplexity.

### M1 run log

**2026-10-07 (first run)** — full `MIAW_INTEGRATION` suite (89 passed /
6 failed / 6 skipped of 101) + per-bridge probes. **Zero protocol churn
found** — every failure classified env-expiry, transient, or provider-side;
no research-doc fix sessions needed. One tooling bug fixed forward:
the chatgpt-web login capture accepted next-auth's *anonymous* session
cookie as a login and reported "Signed in." for a dead blob (4fd7295; the
poll now requires an accessToken-bearing `/api/auth/session` payload and
keeps waiting otherwise). Offline baseline after the fix: 996 / 101.

| Surface | Verdict | Evidence / notes |
| --- | --- | --- |
| deepseek-web | healthy | PoW solver intact; generate+stream+both identity cases green |
| grok-web | healthy (transient) | suite stream + identity came back empty under back-to-back turns — free-tier query-window pressure; fresh probe generate 5.5s + stream 9 deltas clean. Crosscheck follow-up (91d8ba9): the empty-completed-turn shape now raises `GrokWebEmptyTurnError` instead of a silent empty 200; live re-verified 4/4 + gateway SSE + playground |
| kimi-web | healthy | refresh exchange ran; chat/chat-thinking/k3 identities + multi-turn + honest dead-token error green |
| mimo-web | healthy | cookie trio intact (no mint needed); flash/pro identities + multi-turn green |
| minimax-web | healthy | dual-JWT renewal + MD5 signature still accepted; 5-model identity sweep + multi-turn green |
| chatgpt-web | env-pending → **fixed 2026-10-24** | dead session + Cloudflare 403 on sentinel/auth endpoints; `/me` 200 was the *anonymous* shape — do not trust it as a session probe. Resolved by the extractor jar (primary capture) + the UA-pin drift fix in the maintenance queue above |
| gemini-web | healthy / provider-side capacity | live registry unchanged (`flash-lite, flash, pro`); all three + auto answer, but latency high (pro 30s for trivial turns; suite's 240s pro timeout was the extreme) and occasional Google-side oops turns ("Sorry, something went wrong") — free-tier load, not churn |
| qwencloud-web | healthy | all identity cases green |
| qwen-web (adjacent) | healthy (transient) | suite identity answer came back empty once (Alibaba WAF burst); identity prompt re-probe answers correctly |
| nim (adjacent) | provider-side | 503 shared-pool overload once, recovered within the same suite run (known flake) |
| openai-subscription | env-pending | `~/.miaw-token/openai-subscription.json` absent; needs `npm run auth:openai-subscription` |
| zai-subscription / zai-web | env (quota) / not assessed | 429 code 1310 weekly-limit until 2026-10-07 ~15:00; sidecar down during the run (browser-profile lock), gateway restart brings it back |

Playground spot-check: chatgpt-web card shows the honest session-expired
error; minimax-web streamed a round-trip ("Meow~ 🐾", 5.28s).

**Crosscheck round (same day)** — re-verified the session's fixes against
the codebase and live surfaces. Second fix landed: grok-web empty turns
(91d8ba9, details in the grok-web row + docs/GROK-WEB-RESEARCH.md
"Empty-turn shape"). The extractor path
(`scripts/extract-chatgpt-web-token.mjs`) was audited for the same
anonymous-session trap as the login capture — it already gates on an
accessToken-bearing payload, no change needed. Offline baseline now
998 / 101; live grok-web re-run 4/4.

**2026-11-08 (second run — the scheduled mid-November sweep)** — full
`MIAW_INTEGRATION` suite (99 passed / 35 failed / 10 skipped of 144, run
twice — one audio case flipped between runs, both states classified below)
+ per-bridge gateway probes (generate + stream through `:3000`) for all
eight session-based surfaces. **One protocol churn found and fixed
forward; every other failure classified env-expiry, quota, or transient.**
The churn: minimax-web error restatements no longer carry the `[Error]`
prefix (raw-frame capture pinned it — the Token Plan 2067 wall arrives as
`"42212:The Token Plan usage limit …"` on an error-finish restatement), so
the classifier never fired and the quota wall surfaced as the generic
stream error. Fix: the classifier keys on the restatement's error finish
(prefix optional), answers finish stop/normal and never classify —
`MinimaxWebTierError` with the upstream detail now surfaces through the
gateway (live-verified). Offline baseline 2302 / 144 after the fix.

| Surface | Verdict | Evidence / notes |
| --- | --- | --- |
| deepseek-web | healthy | suite all green; gateway generate 1s + stream 3 deltas ("miaw"); PoW solver + AWS WAF posture intact |
| grok-web | healthy (transient) | gateway generate green; one documented free-tier empty turn (`GrokWebEmptyTurnError`, 91d8ba9 shape) on a back-to-back stream, green on re-probe 3 deltas |
| kimi-web | healthy | token refresh exchange healthy; suite + gateway generate/stream green |
| mimo-web | env-expiry | honest `MimoWebSessionExpiredError` — serviceToken aged out AND the passport re-mint was rejected (passToken rotated/expired upstream); needs `npm run auth:mimo-web` |
| minimax-web | churn-fixed + env (quota) | the drift fix above; with it surfaced: **Token Plan 2067 usage-limit wall — the same wall as the minimax-token-plan API twin, the account's shared plan quota is drained** (JWTs themselves valid to 2026-11-14); resets on the plan window, no re-auth needed |
| chatgpt-web | env-expiry | honest `ChatgptWebSessionExpiredError` HTTP 401 — the 2026-10-24 extractor jar has aged out; re-capture via `npm run extract:chatgpt-web` |
| gemini-web | healthy | suite + gateway generate 6s / stream 4s green; PSIDTS auto-refresh holding |
| qwencloud-web | env-expiry | honest `QwencloudWebSessionExpiredError` (user info returned no sec token); needs `npm run auth:qwencloud-web` |
| qwen-web (adjacent) | env-expiry | chat creation returns no chat id — the `QWEN_WEB_TOKEN` JWT expired 2026-10-21 (3 weeks stale); re-harvest per docs/QWEN-WEB-GUIDE.md |
| qoder-web (adjacent) | env (account wall) | in-band 403 code 112 with `pricingUrl` — the plan/credit wall, session itself valid |
| qwencloud (adjacent) | env (quota) | `AllocationQuota.FreeTierOnly` 403 on chat statics + TTS + omni audio lanes (the known quota-blocked pin) |
| minimax-token-plan (adjacent) | env (quota) | 2067 usage-limit + 429 rate-limit retries — same Token Plan window as minimax-web above |
| mistral voxtral / mimo audio (adjacent) | transient | voxtral "unable to hear" failed run 1, green run 2 (audio_tokens 375); mimo-v2.6-pro audio 400'd once in-suite, direct re-probe 200 with audio_tokens metered on both pro + flash — no dialect churn |

Riders at start: **groq orpheus terms gate still UP** — one cheap TTS call
on `canopylabs/orpheus-v1-english` answered 400 `model_terms_required`
(dedi's console one-click still pending; TTS battery stays queued on it).
**No `COHERE_API_KEY` in `.env`** — the cohere rider unchanged (note only).

Env debt owed user-side (no code): chatgpt-web extractor re-capture,
mimo-web re-login, qwencloud-web re-auth, qwen-web token re-harvest; the
minimax Token Plan quota window; qoder plan credits. No follow-up fix
sessions queued — nothing bigger than the one fix-forward landed.

### M2 run log

**2026-10-07 (first run, early — guides were current as of 2026-10-06 but
the chatgpt-web login fix landed after)** — `/delegate-tasks` check-mode:
6 file-disjoint spec clusters (CN API-key / western+generic API-key /
5 web bridges / 5 session webs / 4 subscriptions / platform docs+site
map, 30 published files), one GLM-5.3-Flash reviewer per spec, typed
findings, no edits during the run; architect re-ran every
command-decidable check in Phase D — **40 findings, all 38 decidable ones
confirmed, 0 dropped** (1 high / 35 medium / 4 low; 2 unconfirmed =
client-rendered pricing pages). Fixed on `fix/m2-guide-sweep`, 14 fix commits:

- **1 high**: MISTRAL guide's list-models Expected named nonexistent
  `mistral-large-3` (suite + catalog use `large-2512`).
- **Code fixes found by the sweep's crosscheck**: openrouter curated ids
  `stealth/space-bunny-alpha` + `qwen/qwen3.8-27b:free` departed upstream
  (whole stealth/ vendor gone; other 18 curated ids live) — dropped from
  `models.ts` + CLI setup hint; offline tests were reading the host env +
  macOS Keychain through the default credential store (anthropic tier can
  live-refresh the developer's Claude Code token) — server.test.ts now
  injects a hermetic no-op fallback store.
- **Guide drift fixes**: hunyuan Expected (hy3-preview not on intl),
  kimi-web device id (generated, not replayed), chatgpt-web login section
  (anonymous-cookie rejection + 10-min honest timeout from 4fd7295; bogus
  Node≥22 row dropped — that error belongs to the qwen harvester),
  gemini-web quota errors (500/in-band, never 429), qwencloud-web usage
  bullet, qwencloud qwen3.7-plus note (back on the Token Plan catalog),
  3 subscription guides' enable-flag framing (opt-out `!== 'false'`, not
  opt-in), claude-oauth refresh body (`client_id` always sent),
  THIRD-PARTY-CLIENTS Zed note (x-api-key supported all along), AI-API
  anthropic row (browser login ships).
- **Real-call verification of the fixes** (not mocks): live /models
  crosscheck (openrouter 465 ids, hunyuan intl, mistral, qwencloud
  token-plan); gateway round-trips non-stream + SSE on the deny-safe free
  id — first pick `nemotron-3-ultra:free` 404s under
  `data_collection: 'deny'` (the guide's own failure-table trap), swapped
  to `dots-studio/dots-3-note-preview:free` (exact echo, usage 22/116 +
  27/171); `MIAW_INTEGRATION=1` openrouter subset 3/3; playground web UI
  3-model streamed compare green (grok-web 4.0s, kimi-web 4.9s,
  openrouter 3.6s fastest); offline suite 999/101 after the fixes.
- **Left deliberately**: the dead `github.com/mdedirudianto/miaw-token`
  blob links in 19 guides' coverage sections (~60 links — repo is
  local-first with no remote; they resolve the day a public remote
  exists); 2 unconfirmed pricing rows (kimi highspeed $1.90/$8.00,
  qwencloud "~$6/month" — client-rendered pages, no drift evidence).
  Known-backlog check: configuration.md's missing-connector rows were
  already resolved — all 27 covered.

**2026-11-04 (second run, the scheduled quarterly — M4 rode along)** —
same check-mode shape, scoped to the month of campaigns the guides
absorbed since 10-07 (audio sections across 11 guides, cohere guide,
Claude dual-credential retitle, image-edit sections, the 12-preset
table) plus the cross-cutting tallies: 5 file-disjoint check clusters
(audio-native guides / compat+OR+cohere / claude+platform /
cross-cutting counts / M4 live probes), 32 typed findings —
**1 high, 27 medium, 4 low; every command-decidable claim
architect-confirmed**. Fixed forward same round (docs commits on main,
the M-round precedent):

- **1 high**: CLAUDE-OAUTH integration loop still named retired
  `claude-haiku-4-5` (→ 5-5).
- **Stale-tally class (the predicted drift)**: coverage TL;DR said
  "32 connectors"/"15 API"/"~126 curated ids"/"tools 15"/"TTS-ASR
  10"/bottom-line "editing 10" vs code reality 33/16/~227/17/11/11;
  index.md "32 connectors + eight presets"; configuration.md's
  compat row still named the old 8 presets; the roadmap current-state
  table was missing the perplexity + minimax-token-plan rows (31 rows
  under a "thirty-three" headline) and its anthropic row still said
  §14 "queued" (shipped 10-25); IMAGE-ROADMAP header "holds at 32";
  the "top-20" prose over OR's 18-id table. Curated-id count re-based:
  185 models.ts statics (13 aliases) + 55 preset statics = ~227.
- **Stale-claim class**: AI-API + THIRD-PARTY-CLIENTS still listed
  anthropic/zai-subscription/qwencloud as buffered on `/v1/messages`
  (they went native-streaming 2026-10-08) and the tools rosters missed
  cohere + qoder-web ("all *-web bridges refuse tools" wrong for
  qoder-web); MISTRAL guide's audio section contradicted itself on
  audio-input ("not wired" vs wired C-1) and overstated
  voxtral-mini-latest "does not exist" (listed-but-unservable —
  re-listed 11-04); ZAI guide's "image-only" tradeoff predated its ASR
  round; PLAYGROUND "Chat vs Image" missed the audio chip;
  configuration.md missed the cohere row + the own-OAuth tier in the
  Anthropic chain; keys-and-tokens missed cohere + gemini rows;
  requirements.md example ids 2 generations stale; compat guide's
  blanket "no preset key" vs the funded groq key.
- **M4 (2nd run — the headline)**: the FIRST real upstream catalog
  drift — perplexity `nemotron-3-ultra` dead (→ `nemotron-3.5-super-
  120b-a12b`), 5 of 28 OR curated ids gone (BFL + seedream vendors
  left; OR dropped its whole TTS/ASR lane), sambanova preset 2 dead
  statics, minimax `M3.1-Flash-Preview` renamed upstream and now on
  BOTH plans, hunyuan `hy3-preview` absent intl, qwencloud
  `qwen3-asr-flash` absent compatible-mode (native-surface pin
  needed). New arrivals: **gemini-4-argon** (Gemini 4 live on Google +
  OR + perplexity), kimi-k3.1-pro, gpt-6.1-terra, hy4 GA. Watch list
  fully answered (no v4.1-pro, no Qwen4, no GLM-5.4/5.5, prime still
  not first-party, space-bunny still unlisted, no mistral drift).
  Per the convention, NO models.ts edits this round — the drift is
  queued as coverage §4c rows 5–11 for one verified catalog-update
  session. Riders re-probed: groq orpheus terms gate STILL UP
  (`model_terms_required`), no COHERE_API_KEY in `.env`. Nothing in
  packages/ changed — offline suites not re-run (docs-only round).

#### Catalog-update round (2026-11-04, same day) — §4c queue items 5–11 executed

The 2026-10-07 precedent applied to the first real drift: branch
`feat/catalog-update-2026-11`, every statics change pinned live, full
offline suite + typecheck + build gates. What shipped (all seven rows;

details in coverage §4c, each row's evidence inline):

- **minimax twin rename (#5)**: `MiniMax-M3.1-Flash-Preview` → the
  stable `MiniMax-M3.1-Flash` — /models probed under BOTH keys (each
  lists it), PAYG chat pin green, the Subscription-Key pin that day
  answered the plan's 402 2067 window (quota, not id; the identity case
  routes + reaches upstream through the gateway). Static renamed,
  `MINIMAX_TOKEN_PLAN_ONLY_MODEL` → `MINIMAX_TOKEN_PLAN_FLASH_MODEL`,
  the listModels append override RETIRED (both plans list the id
  natively now — the token-plan-only invariant is dead).
- **perplexity swap (#6)**: `nemotron-3-ultra-550b-a55b` (dead) →
  `perplexity/nemotron-3.5-super-120b-a12b`; pinned twice (direct
  /v1/responses exact-reply + MIAW_INTEGRATION identity ✓).
- **openrouter refresh #2 (#7)**: 5 dead ids dropped (seedream +
  klein — both vendors departed OR, zero flux ids remain, bytedance
  continues as `seed-*`; the whole TTS/ASR trio — OR's audio lane is
  empty) + 3 replacements curated, each generation-verified first
  (Phase-4-cheap-batch rule): `google/gemini-4-argon` $0.000206,
  `openai/gpt-6.1-terra-pro` $0.001741, `moonshotai/kimi-k3.1-pro`
  $0.00206 reasoning:true; the other 23 pre-drift ids re-verified live;
  audio statics + speech capability claims retired, methods stay as
  explicit-id passthrough. **gemini-4-argon intake decided: OR static**
  (the gemini connector is image/audio-only per PC-9; gemini-web serves
  its own model-named set).
- **sambanova preset (#8)**: `DeepSeek-V3.1` dead → `MiniMax-M3.1-Flash`
  + `gemma-4-31B-it` curated beside the 2 survivors (public /models
  evidence); `Whisper-Large-V3` gone → audioModels + the ASR dialect
  entry retired, the preset is audio-less (entry-less raw passthrough,
  together/novita posture), speech claims false.
- **hunyuan (#9)**: `hy3-preview` dropped from the dynamic-sync
  allowlist (intl 98-id catalog lacks it; never a static). `hy4` GA NOT
  added — the chat pin hit 401006 (model not in the account's
  Online-Inference-Service console list); revisit when the gate clears.
- **qwencloud asr (#10)**: `qwen3-asr-flash` STAYS — the re-pin was
  quota-blocked account-side (`AllocationQuota.FreeTierOnly`), not
  model evidence; /models absence is non-evidence for the
  DashScope-native lane. Funded-key re-probe on the watch list.
- **kimi (#11)**: `kimi-k3.1-pro` curated beside kimi-k3 (k2.7-code
  pair stays); pinned twice (direct + identity ✓). Dialect pinned:
  thinking model (39 reasoning tokens on a trivial prompt), upstream
  rejects temperature≠1, `effort:low` accepted on the `kimi-k3*` prefix
  match.
- Riders: groq orpheus gate MOVED IDS — `orpheus-1` 404s, the
  `model_terms_required` 400 now names `canopylabs/orpheus-v1-english`
  (the groq preset statics already carry the canopylabs pair); still
  no COHERE_API_KEY. Tallies re-based: ~226 curated ids (171 named +
  55 preset), TTS/ASR connectors 11 → 10 (OR's lane died). Offline
  baseline after the round: 2300 passed / 144 skipped.

### Model-freshness sweep run log (2026-10-07) — M4, first run (early)

Trigger: launch wave — Mistral Large 4 shipped 2026-10-06, GPT-6.1
Sol 2026-09-29, Claude Opus 5.5 / Sonnet 5.5 / Fable 5.1 through
September. Method: authenticated `/models` probes with the local `.env`
keys for 13 providers (keys in headers only, ids-only output) + the
public OpenRouter catalog (465 ids, each candidate checked LIVE/ABSENT)
+ official vendor docs via research agents. Full per-provider table:
`docs/PROVIDER-COVERAGE-REPORT.md` §4. Also fixed same day:
README.md + docs/index.md still advertised the original 6-provider set.

**Headline: every curated id on every provider is still served upstream
— zero model-id breakage in the shipped connectors.** The gaps:

- 🔴 **Stale flagships (queue #2)**: anthropic is 1–2 generations behind
  (opus-5-5 / sonnet-5-5 / fable-5-1 all live on our key; haiku-4-5
  retiring ~Oct 15–19, no successor named; mythos-5-1 is pricing-page
  only, not in `/models`); openai two generations behind (gpt-6-astra,
  gpt-6-sol, gpt-6.1-sol, gpt-6-luna live; gpt-image-2.5-flare/sunburst
  supersede the whole curated image line, so `image-fast` needs a
  retarget); mistral-large-4 + mistral-large-4-0 live on our key;
  zai glm-5.3-flashx live on our key.
- 🔴 **Broken host presets (queue #1, fails live today)**: groq
  `llama-3.3-70b-versatile` shut down 2026-08-16 (→ `qwen/qwen3.8-27b`);
  cerebras shared inference now only `gpt-oss-120b` + `qwen-3.8-27b`;
  siliconflow all three curated ids delisted (→ `Qwen/Qwen3.8-2.4T-A95B`,
  `zai-org/GLM-5.3`(-Flash), `deepseek-ai/DeepSeek-V4.1-Flash`).
  Preset hosts have no keys in `.env` — findings are docs-verified, not
  live-probed; live-verify during the fix session.
- 🟢 **Confirmed current**: deepseek (`/models` = exactly our 2 ids;
  v4.1-pro announced, not launched, v4-pro is a transitional alias),
  grok-4.7, kimi trio, hunyuan hy4-preview/hy3, minimax both keys
  (identical 8-id lists; M3.1-Flash-Preview hidden from `/models` under
  both, as modeled), mimo v2.6 trio, nim (nemotron-4-340b is a 2024
  relic, not a new gen), qwencloud token-plan — including qwen3.7-max,
  which survives on the Token-Plan host despite its Model Studio PAYG
  retirement.
- **Ecosystem notes**: Tencent TokenHub intl is now multi-vendor
  (glm-5.3 family incl flashx, deepseek-v4.1-flash, kimi-k3 +
  kimi-k2.8-preview, minimax-m3, mimo-v2.6, step-5-preview, plus an
  image/video/3D/audio mall); Mistral hosts zai-glm-5-3 themselves;
  OpenRouter's #1 weekly model `stealth/space-bunny-alpha` is absent
  from the public catalog (hardcode-required); our 18 openrouter curated
  ids all live but gpt-5.6-luna / mistral-large-2512 are superseded and
  llama-4-maverick is an OR-only relic.
- **Status changes**: Perplexity re-verdicted **buildable** (Router API:
  OpenAI-compat chat + Responses + Anthropic Messages, 4 hosted models);
  Doubao flagship ids current as of the sweep; Hunter Alpha watchlist
  item closed (was MiMo-V2-Pro); space-bunny watchlist item upgraded to
  a hardcode-required intake candidate. **2026-10-08 update: Perplexity
  shipped** on the Agent API (Responses protocol); the Router API is
  preview-gated (403 limited-preview on our key — api@perplexity.ai),
  so Router surfaces remain unbuilt behind that access grant.

Catalog-update queue (§4c of the coverage report): 1) preset fixes,
2) new flagships + alias retargets, 3) openrouter refresh, 4) watch
list. Code edits intentionally **not** bundled with this sweep — each
needs its own live-verified session per convention.

#### Catalog-update round (2026-10-07, same day) — §4c queue items 1–3 executed

Executed via the delegate-tasks pattern: 5 file-disjoint specs
(`.zcode/tasks/20–24`), Flash builders, full offline suite + typecheck
gate (green, zero fixer rounds). What shipped:

- **Presets repaired (#1)**: groq → `openai/gpt-oss-120b` +
  `openai/gpt-oss-20b` + `qwen/qwen3.8-27b`; cerebras → `gpt-oss-120b` +
  `qwen-3.8-27b`; siliconflow → `Qwen/Qwen3.8-2.4T-A95B` +
  `zai-org/GLM-5.3` + `deepseek-ai/DeepSeek-V4.1-Flash`; fireworks
  `glm-5p2` → `glm-5p3`. Preset hosts remain keyless in `.env` — the
  §4b docs crosscheck stands as their verification.
- **Flagships refreshed (#2)**: anthropic opus-5-5 / sonnet-5-5 /
  fable-5-1 (old 4.x replaced outright; they keep routing via the
  aggregator's prefix fallback and dynamic sync while upstream serves
  them; haiku-4-5 kept with a retire-comment ~Oct 15–19); openai
  gpt-6-astra + gpt-6.1-sol with `coding-fast` → `openai/gpt-6.1-sol`
  (astra is the $10/$50 flagship; `image-fast` and
  DEFAULT_OPENAI_IMAGE_MODEL deliberately stay on gpt-image-1-mini);
  images → gpt-image-2.5-flare / -sunburst (1.5 and 2 dropped);
  mistral-large-4 in constant + statics — the documented `-4-0`
  fallback was NOT needed; zai glm-5.3-flashx added to the
  subscription catalog.
- **OpenRouter swaps (#3)**: `openai/gpt-5.6-luna` → `z-ai/glm-5.3-prime`,
  `mistralai/mistral-large-2512` → `mistralai/mistral-large-4-0`,
  `meta-llama/llama-4-maverick` removed → `openai/gpt-6.1-sol` (list
  stays 18; gpt-6-luna already curated, not duplicated);
  space-bunny-alpha deliberately left for a separate intake
  investigation (hidden id, must be hardcoded).

Live verification through the gateway (`npm run build` + `npm run dev`,
AGGREGATOR key): gpt-6-astra ✓, gpt-6.1-sol ✓ non-stream + SSE,
gpt-image-2.5-flare ✓ (PNG returned), mistral-large-4 ✓ direct echo,
openrouter mistral-large-4-0 ✓ (Large 4 thinks by default — small
max_tokens budgets burn on reasoning before any text; 64 produced an
empty answer, 512 completed), z-ai/glm-5.3-prime ✓. Two environmental
exceptions, recorded: (1) the anthropic direct surface is credit-blocked
on our key — Anthropic gates billing before model validation (a
bogus-id control returns the same low-credit 400), so opus-5-5 /
sonnet-5-5 / fable-5-1 liveness was verified via the OpenRouter vendor
rows instead (all three ✓); top up API credits or refresh the Claude
Code login to re-verify direct. (2) `zai/glm-5.3-flashx` answers 429
code 1311 "plan does not yet include access" on our Coding Plan key —
listed upstream (§4a probe) and routed correctly, but chat needs a
higher plan tier.

Commits: `5ab4692` (fix(core) preset repair), `5662d55` (feat(core)
flagship refresh), plus this docs commit (guides + bookkeeping).

#### Anthropic OpenAI-surface bridge (2026-10-07) — coverage §3c row 1 closed

Trigger: the freshness sweep's §3c — Claude models were the one
asymmetry left on the gateway, unreachable from `/v1/chat/completions`
and `/v1/responses`. Executed via the delegate-tasks pattern: 4
file-disjoint specs (`.zcode/tasks/30–33`), Flash builders, offline
suite + typecheck gate. What shipped:

- **`AnthropicProvider` gained `chatCompletion`** (translation → native
  `messages()` composition) **and `streamChatCompletion`** (POST
  `/messages` `stream: true`, Anthropic SSE → `chat.completion.chunk`
  events, `thinking_delta` mapped to `reasoning_content` deltas).
- **New pure bridge** `packages/core/src/anthropic-chat-bridge.ts`; the
  aggregator is unchanged (routing duck-types on method presence); the
  native `/v1/messages` path is unchanged.
- **`reasoning_effort` ladder**: `medium`/`high`/`max` →
  `thinking {type:'enabled', budget_tokens: 2048|8192|16384}` with
  `max_tokens` raised to `max(requested-or-4096, budget+2048)`;
  `minimal`/`low`/absent → no thinking. `max_tokens` defaults to 4096;
  `temperature` clamped ≤ 1.

Verification: hermetic suites green (offline baseline 999/101 → **1022
passed / 101 skipped**, +23 bridge/routing/surface tests; typecheck
clean), and **live content verification through the gateway on the
Claude Code OAuth credential** (fresh keychain token; the direct
`sk-ant` API key remains credit-blocked — billing gates before model
validation, so the API-key tier is env-blocked, not code-blocked):
`anthropic/claude-sonnet-5-5` non-stream ✓ ("Hello! What are you
working on?", usage mapped), SSE stream ✓ (incremental
`chat.completion.chunk` frames carrying Anthropic's real `msg_…` id,
final chunk `finish_reason:"stop"` + usage, `[DONE]` sentinel),
`/v1/responses` ✓ (`output_text:"pong"` via the aggregator's chat
emulation). `reasoning_effort:'high'` ✓ accepted (200, correct answer)
but the OAuth surface emitted **no thinking blocks** —
completion_tokens stayed at content-only counts.

**Crosscheck round (2026-10-08, API key funded)**: the direct-key
credit block lifted, so both tiers were verified. The real Messages
API **honors the thinking field** — a direct API-key control
(`thinking budget 2048` on haiku-4-5) returned a `thinking` block
(49 thinking tokens), and a new real-call integration case streams
`reasoning_effort:'high'` through the full stack with two-sided
assertions (absent → zero reasoning deltas; high → 91 chars of
reasoning_content + answer, and `max_tokens:64` surviving proves the
budget headroom raise — a naive pass-through 400s there). Verdict on
the quirk: **OAuth-surface-specific** (the Claude Code subscription
surface ignores the thinking field); the bridge is correct. Also
fixed in the crosscheck: the bridge module + chunk type were missing
from the core package exports.

Commits: `d8a8edd` (feat(core) bridge + tests), plus this docs commit
(bookkeeping).

#### Incremental SSE on both compatibility routes (2026-10-08) — §3c streaming rows closed

Trigger: the §3c streaming pair — `/v1/chat/completions` whole-buffered its
SSE (the gap left at the 2026-10-05 crosscheck, above), and `/v1/messages`
streamed incrementally only through the native `/anthropic` passthroughs.
What shipped:

- **`POST /v1/chat/completions` `stream: true` flushes per chunk for every
  provider on the route**: first-frame pre-pull (pre-flight failures keep
  the JSON OpenAI error envelope), then incremental flush of
  `chat.completion.chunk` frames; mid-stream failures arrive in-band as
  `data: {"error":…}` followed by `data: [DONE]` — the same unified-route
  pattern `/v1/messages` has had since the 2026-10-05 crosscheck.
  Connectors without a streaming method still deliver their one emulated
  chunk — just no longer through a whole-response buffer.
- **`POST /v1/messages` `stream: true` for chat-only providers** goes
  through a new pure reverse translator,
  `packages/core/src/openai-to-anthropic-stream.ts`
  (`openaiChunksToAnthropicEvents` — the streaming inverse of the
  anthropic-chat-bridge): the provider's OpenAI chunk stream becomes the
  full Anthropic lifecycle — `message_start`, thinking/text blocks
  (`reasoning_content` deltas become `thinking` blocks), then
  `content_block_stop` / `message_delta` with the mapped stop reason +
  `output_tokens`, `message_stop` — yielded as produced, with the closing
  sequence deferred past trailing usage-only `choices: []` chunks
  (kimi/mimo/grok/minimax pattern). The aggregator branch gates on
  `streamChatCompletion && !messages`, which covers grok, hunyuan, mimo,
  mistral, nim, openrouter, `openai-compatible` (+ host presets), and nine
  of the ten web bridges (qwen-web, qwencloud-web, chatgpt-web, gemini-web,
  deepseek-web, grok-web, kimi-web, mimo-web, minimax-web).
- **Deliberately unchanged**: the native `/anthropic` SSE passthrough
  (deepseek, kimi, minimax, minimax-token-plan); the native-upstream trio
  without a streaming method (anthropic, qwencloud PAYG, zai-subscription —
  still the buffered synthetic lifecycle); `openai` and `zai-web`, which
  ride the plain `OpenAIProvider` and so have no streaming method —
  `/v1/messages` stays fully-buffered synthetic and
  `/v1/chat/completions` emulated-single-chunk for them, same as
  codex/openai-subscription; `/v1/responses` streaming is still unwired.

#### Native `streamMessages` on the upstream trio (2026-10-08) — /v1/messages buffered set down to the four no-stream connectors

Trigger: the "deliberately unchanged" tail of the incremental-SSE entry above —
the native-upstream trio had `messages()` but no `streamMessages`, so their
`/v1/messages` stayed a buffered synthetic lifecycle. What shipped — three
`streamMessages` implementations, closing that set:

- **`AnthropicProvider.streamMessages`** — native incremental `/v1/messages`
  on both tiers (API key and Claude OAuth): `stream: true` to the same
  Messages endpoint, the real Anthropic SSE lifecycle passed through.
- **`ZaiSubscriptionProvider.streamMessages`** — native incremental via
  `api.z.ai/api/anthropic` (the deepseek/kimi/minimax SSE-passthrough
  pattern applied to the vendor endpoint this whole pattern originated
  from).
- **`QwencloudProvider.streamMessages`** — branch on key type, mirroring
  its `messages()`: PAYG keys stream natively through `apps/anthropic`;
  `sk-sp-` Token-Plan keys stream incrementally through the local
  OpenAI-chunk translator (`openaiChunksToAnthropicEvents` composed over
  the provider's own `streamChatCompletion`) — first incremental
  `/v1/messages` streaming for Token-Plan keys.
- **`/v1/chat/completions` unchanged for all three** — zai-subscription
  chat streaming is still absent (no `streamChatCompletion` on the
  provider); only its `/v1/messages` streams now.

Live-probe facts (architect Phase 0 probes, 2026-10-08):

- anthropic `claude-sonnet-5-5` native SSE confirmed: message_start →
  content_block_start → ping → multiple text_delta (real spread over
  ~500ms) → message_delta (usage including `thinking_tokens` detail) →
  message_stop; JSON payloads carry trailing-space padding.
- Thinking quirk (forwarded verbatim, no code change): sonnet-5-5 rejects
  `thinking.type.enabled` (400 invalid_request_error) — upstream wants
  `thinking.type.adaptive` + `output_config.effort`;
  `{"type":"adaptive"}` streams fine and the model may still choose
  thinking_tokens:0 on easy prompts.
- zai `glm-5.3` native SSE confirmed: full lifecycle with ping; glm-5.3
  opens a thinking block (with `signature` field) at index 0 by default
  (no thinking param sent), text at index 1; usage on message_delta;
  message_stop.

Pending-live notes: the qwencloud PAYG native branch is hermetic-tested
only (no PAYG key in `.env` — pending a live PAYG key), and the `sk-sp-`
Token-Plan key is quota-blocked until 2026-10-22 16:00 UTC (429
insufficient_quota, "token-plan 1-month quota has been exhausted… reset
at 10-22 16:00:00 UTC") — sk-sp- live streaming verification stays
pending until that reset.

#### `OpenAIProvider` streaming for openai + zai-web (2026-10-08) — holdouts down to codex + openai-subscription

Trigger: the "deliberately unchanged" tail of the incremental-SSE entry
above — `openai` and `zai-web` ride the plain `OpenAIProvider`, which
until this round had no streaming capability, so `/v1/chat/completions`
stayed an emulated single chunk and `/v1/messages` a buffered synthetic
lifecycle for both. What shipped:

- **Shared parser `packages/core/src/openai-chat-sse.ts`**
  (`parseOpenAiChatSse`) pre-shipped as the union of the per-provider
  parsers this codebase grew (deepseek, qwencloud, openai-compatible):
  role chunk emitted once, `reasoning_content`/`content` deltas as they
  arrive, closing chunk deferred to `[DONE]`/end-of-stream carrying the
  LAST usage seen (inline on the finish chunk or a trailing
  `choices: []` chunk), `[DONE]` tolerated, polite close without a
  finish_reason. Consumed by `OpenAIProvider.streamChatCompletion` (new —
  `max_completion_tokens` body conventions, `stream_options.include_usage`
  behind a ctor flag defaulting on) and by `OpenAICompatibleProvider`
  (its private `parseCompatSse` copy deleted, behavior unchanged).
- **`zai-web` rides the same method with no wiring change** (default
  flag), so `/v1/chat/completions` streams for both ids and
  `/v1/messages` gets translated incremental streaming — no `messages()`
  on the provider, so the aggregator's `streamChatCompletion &&
  !messages` translator branch applies.

Live-probe facts (architect Phase 0 probes, 2026-10-08):

- api.openai.com `gpt-5.5` with `include_usage`: role chunk (extra
  `refusal` field), char deltas, finish chunk with `usage:null`, usage on
  a TRAILING `choices: []` chunk, `[DONE]`.
- deepseek exemplar: `reasoning_content` deltas with `content:null`
  alongside, usage INLINE on the finish chunk.
- zai-web sidecar `glm-5.3`: first chunk has NO role field, multi-token
  `reasoning_content` bursts, usage NEVER arrives, `stream_options` AND
  `max_completion_tokens` both tolerated (accepted-and-ignored).

Environment note: probing the sidecar needed `npm run sidecar:collect`
first (captcha token pool was empty — `tokenCount:0`, calls failed with
"captcha generation returned empty payload") plus a sidecar-child bounce
to reload the sqlite pool.

Still buffered, deliberately: `codex` and `openai-subscription`
(CLI/OAuth transports, own round); `/v1/responses` streaming remains
unwired.

#### Tools forwarding on both compatibility surfaces (2026-10-08) — §3c "tools — nowhere" row closed

Trigger: the §3c tools row — every capability gate and payload path for
`tools` was missing; even the native `/anthropic` surfaces (deepseek/
kimi/minimax, all live tool-use-verified upstream since 2026-10-05)
dropped `tool_use` because the gateway's request schemas carried no
tools fields. Source rounds landed as `.zcode/tasks/70–76` (shared
`openai-chat-sse.ts` parser with verbatim `delta.tool_calls`
passthrough, `anthropic-chat-bridge.ts` tool helpers, the
`openaiChunksToAnthropicEvents` accumulator, and per-provider
`supportsTools` wiring); this round is the docs sweep (task 77). What
the gateway now does:

- **`/v1/chat/completions`** accepts OpenAI `tools`, `tool_choice`
  (`'auto'|'none'|'required'|{type:'function',function:{name}}`),
  assistant `tool_calls` history, and `role:'tool'` +
  `tool_call_id` messages (`content: null` on tool-call-only
  assistant turns is normalized to `''` before any provider sees it).
  Native passthrough on OpenAI-protocol providers; translated to
  Anthropic tools on `anthropic/claude-*` (the chat bridge) and the
  native-Anthropic providers. Responses carry `message.tool_calls` +
  `finish_reason:'tool_calls'`; streams carry `delta.tool_calls`
  fragments verbatim.
- **`/v1/messages`** accepts Anthropic `tools`, `tool_choice`
  (`{type:'auto'|'any'|'tool'}` — `disable_parallel_tool_use` is
  accepted but DROPPED in translation; `type:'any'` maps to
  `'required'`, `type:'tool'` to the named function), and
  `tool_use`/`tool_result` content blocks. Native passthrough on
  `messages()` providers (anthropic, deepseek, kimi, minimax,
  minimax-token-plan, qwencloud-PAYG, zai-subscription); translated
  to OpenAI tools on chat-only providers (aggregator's
  `buildAnthropicViaChatRequest` + `openaiChunksToAnthropicEvents`).
  Responses carry `tool_use` blocks + `stop_reason:'tool_use'`;
  streams emit `content_block_start`/`input_json_delta`/
  `content_block_stop` per accumulated call.
- **Capability gate**: `tools` on a provider without `supportsTools`
  → HTTP 400 before any mapping — OpenAI envelope code
  `unsupported_operation`, Anthropic envelope
  `invalid_request_error`. The `supportsTools` set (14): openai,
  anthropic, deepseek, kimi, minimax, minimax-token-plan,
  qwencloud, zai-subscription, grok, mistral, nim, hunyuan,
  openrouter, openai-compatible (+ its config-file endpoints).
  Deliberately OUT: mimo (upstream tool support unverified), all ten
  `*-web` bridges, codex, openai-subscription, and zai-web (sidecar
  support unknown — `createDefaultProviders` flips the shared
  OpenAIProvider instance's flag to false).
- **Still tools-unwired**: `/v1/responses` and `/v1/ai/generate`
  (v1 out of scope — their schemas carry no tools field).

Live verification (Phase 0 probes, 2026-10-08): real tool_use/
tool_calls round-trips through the gateway on anthropic direct
(claude-sonnet-5-5), deepseek-flash `/anthropic`, kimi-k2.7-code
`/anthropic`, MiniMax-M3 `/anthropic`, glm-5.3 `/api/anthropic`,
mistral-large-4 chat, grok-4.7 chat, kimi-k2.7-code chat.
qwencloud is hermetic-only this round (Token-Plan quota blocked
until 2026-10-22 16:00 UTC — same window as the streaming note
above).

Vendor quirks observed live and tolerated (one line each; details in
coverage §3c): anthropic's extra `caller` field on `tool_use` blocks
(ignored); grok `tool_calls` without `index` (arrival-ordinal
keying); mistral's extra `index` + thinking-array `content`;
minimax `/anthropic` omitting `stop_sequence`; kimi `/anthropic`
thinking blocks without `signature`.

Commits: `<core hashes — tasks 70–76, filled at commit time>`, plus
this docs commit (task 77 bookkeeping).

#### Perplexity Agent API connector (2026-10-08) — queue row 11 shipped, 27 → 28 connectors

Phase-0 probe findings (2026-10-08, our key): the **Router API**
(`api.perplexity.ai/router/v1` — OpenAI chat-completions + Responses +
Anthropic-Messages protocols over the same vendor-slug models) answers
`403 {"error":{"message":"The Router API is currently in limited
preview. Contact api@perplexity.ai to request access.",…}}` —
**re-scope approved** to the generally-available **Agent API**
(`api.perplexity.ai/v1`, OpenAI **Responses** protocol: `POST
/responses` + `GET /models`; there is NO `/chat/completions` and NO
`/v1/messages` — both 404). Live facts folded into the specs: 52-id
`/models` catalog (curated open-weight quartet `perplexity/kimi-k3`,
`glm-5.3`, `glm-5.3-flash`, `nemotron-3-ultra-550b-a55b` + un-curated
`sonar`/`deepseek-v4-pro-0813` + 46 cross-vendor slugs); Responses-SSE
streaming (`response.created` → `output_text.delta` →
`response.completed` with usage, no `[DONE]`); tool calls arrive WHOLE
in `output_item.added` (`call_id` correlates `function_call` /
`function_call_output` history items — verified end-to-end with
get_weather); strict system-prompt input items;
`reasoning:{effort}` accepted (all three verified on kimi-k3); the
glm-5.3-family trap — hidden reasoning can burn the whole
`max_output_tokens` budget (`status:"incomplete"`, empty output →
mapped to `length`; raise the cap); verbatim 401 (bad key) and 400
(bogus slug) failure envelopes.

Shipped pieces: `packages/core/src/perplexity-provider.ts` (native
`responses()` passthrough + in-provider chat→Responses translation
with the effort ladder minimal/low→low · medium→medium · high/max→high
and `store:false`), core wiring (types, providers registration,
curated statics, aggregator dynamic-sync allowlist, env credential,
barrel), server env wiring (`ENABLE_PERPLEXITY_PROVIDER`,
`PERPLEXITY_BASE_URL`), AI catalog descriptor, playground card, CLI
setup target (`npm run setup perplexity`), `.env.example`, and docs
(guide + coverage/roadmap/configuration bookkeeping).

Verification summary: offline suite 1246 passed / 105 skipped (73
files, baseline was 1200/103 — the "+103" was skips, not files) +
typecheck clean, re-run by the orchestrator. Live through the gateway
(2026-10-08): `/v1/models` lists the four
`perplexity/perplexity/*` ids; chat non-stream (GATEWAY-OK) + stream
(role frame → deltas → closing chunk with finish + usage → `[DONE]`);
`kimi-k3` + `reasoning_effort:high` (19×21=399 — effort ladder
end-to-end); translated `/v1/messages` non-stream (MSG-OK) + SSE (full
message_start → text_delta → message_stop lifecycle); native
`/v1/responses` (RESP-OK); **tools loops on BOTH surfaces** (chat:
round-1 `tool_calls` → round-2 final answer; messages: `tool_use` →
`tool_result` → final answer); second curated id nemotron round-trip
(NEMO-OK); honest errors — bogus slug 400 envelope + bad-key 401
envelope verbatim on both surfaces (gateway 500 wrapper is the
platform-wide provider-Error convention, deepseek-identical); CLI
`setup perplexity` flow + status entry; playground card renders (teal
brand icon, API · METERED badge) and a live comparison round-trip
(Perplexity GLM 5.3 Flash PLAY-OK 7.72s/239 out, adjacent Claude
Haiku 4.5 control PLAY-OK 1.35s).

**LIVE-FOUND + FIXED during Phase D:** tool-loop round 2s drew upstream
`400 "input[1]: content cannot be empty"` — every assistant tool-call
turn (including the `/v1/messages` bridge's own `content:''` +
`tool_calls` shape) hit it. Fix: `chatMessagesToResponsesInput` drops
the empty assistant item and sends the bare `function_call` items
(verified accepted upstream); regression tests added (empty-content
drop + non-empty keep). Gotchas recorded: the glm-5.3 headroom trap
reproduced through the gateway at `max_tokens:100`; dev-server
restarts must kill the tsx runtime child by port-owner PID
(`pkill -f "tsx src/cli.ts"` misses its argv).

#### OpenRouter image generation round (2026-10-09) — §3c image row closed

Trigger: the §3c "OpenRouter image generation not wired" row — image ids
sat in the catalog doing text-only while OpenRouter serves generation
over a dedicated endpoint. What shipped:

- **`imageGeneration` on `OpenrouterProvider`** — upstream `POST
  /api/v1/images` (same Bearer key + attribution headers as chat; the
  `data_collection: 'deny'` routing default carries over, verified
  tolerated live), b64-only responses mapped onto the OpenAI images
  shape (`created` synthesized locally, `b64_json` + `revised_prompt`
  per item; `media_type` and `usage.cost` have no field in the gateway
  response — documented in the guide).
- **`openrouter/google/gemini-nano-banana-2.1` curated static**
  (shipped upstream 2026-10-06) — the one image id pre-seeded before
  any sync; every other image id routes after the dynamic /models sync,
  which already keeps image ids (59 image-capable ids on
  `GET /api/v1/images/models` as of 2026-10-09 — that endpoint carries
  no pricing; per-unit pricing rides the main `/models` catalog).

Live verification (our key, 2026-10-09): happy path on nano-banana-2.1
— jpeg/b64 at $0.0357/image (default 1K, image_tokens 1120); `n` /
`size` / `output_format` probes (`output_format` honored only by models
listing it in `supported_parameters` — ming, riverflow, flux.2 family —
nano-banana accepts-and-ignores it); failure envelopes pinned
(text-only id → 404 `No model found for "…"`; param violation → 400
routing-funnel "No provider … supports the requested parameter(s)";
`response_format:'url'` → gateway-honest 400 `invalid_request`
"OpenRouter image generation returns b64_json only").

Quirks pinned: `data[]` may come back SHORTER than `n` (seedream-5-0-lite
accepted `n:2`, returned 1 image, cost $0.035) — mapped verbatim, never
padded, never errored; per-image `media_type` authoritative (jpeg is the
nano-banana default, not png); upstream `created` unreliable (observed
`0` on nano-banana, real epoch on seedream) — the gateway synthesizes
it; response `usage.cost` treated as truth (per-image `image_output`
list price plus token components).

Gateway live round (same day, post-build): static visible in
`/v1/models` + 9 more image ids after the dynamic sync; nano-banana
happy path 15s (real 1376×768 JPEG, 825KB decoded); honest-400 url /
bogus-id / text-only-id / n-max envelopes all surfaced as designed;
positive `n:2` via prefix-fallback on seedream-5-0-lite reproduced the
short-data quirk (1 of 2 returned); regressions clean (gpt-image-1-mini
PNG, OR chat non-stream 1s, OR stream incremental + usage + [DONE]).
Vendor outage found: OpenRouter's `openai/*` image endpoints 401
upstream with OpenRouter's own `sk-proj-…` credential
(`provider_name:OpenAI`, hit gpt-5-image-mini AND gpt-5.4-image-2) —
vendor-side, relayed verbatim; guide's Common Failures documents it.

Follow-ups noted (v1 out of scope): streaming generation
(`partial_image` events), img2img + image EDIT via `input_references`,
per-model `resolution`/`aspect_ratio` beyond the `size` passthrough,
chat-surface `modalities`/`message.images` passthrough (unchanged).
Full endpoint/pricing/quirk write-up: OPENROUTER-GUIDE.md "Image
generation".

Commits: `dc86011` (feat core — provider `imageGeneration` + curated
static, tasks 90–91) + `c0b5be2` (hermetic tests, tasks 90–92), plus
this docs commit (task 93 bookkeeping).

#### `/v1/responses` streaming + tools (2026-10-09) — the two remaining surface gaps closed

Trigger: the stale state of `POST /v1/responses` — streaming was unwired
(whole-buffered non-stream only) and the request schema carried no
`tools` field, while `/v1/chat/completions` and `/v1/messages` had both
shipped streaming + tools on 2026-10-08. What shipped:

- **Streaming in three honest branches** (`Aggregator.streamResponse`;
  no provider left without a valid Responses stream): native
  `streamResponses` passthrough — only `openai` (api.openai.com) and
  `perplexity` (Agent API) have Responses-native upstreams, events
  forwarded verbatim through the shared `parseResponsesSseFrames` wire
  parser; the translated stream for chat-only providers
  (`chatChunksToResponsesEvents` — `response.created`, lazy item/part
  lifecycle, text/reasoning deltas, per-call function_call lifecycle,
  `response.completed` after the input ends so trailing usage-only
  chunks are consumed); and the buffered minimal lifecycle
  (created → one full-text delta → completed) for the stream-less
  connectors (`codex`, `openai-subscription`, `zai-subscription`). The
  route pre-pulls the first frame (pre-flight failures — bad key,
  unknown model, vendor 4xx, the tools gate — keep the JSON error
  envelope), flushes incrementally, and converts mid-stream failures to
  named `event: error` frames. Named events throughout, **no `[DONE]`**
  — streams end on `response.completed`.
- **Tools end-to-end**: flat Responses defs
  (`{type:'function', name, description?, parameters?, strict?}`) +
  `tool_choice` (`'auto'|'none'|'required'|{type:'function', name}`) +
  `reasoning.effort` accepted on the request; responses carry `output`
  items (assistant `message` first, then one flat `function_call` per
  call, `call_id` correlation) + `usage`; `function_call` /
  `function_call_output` history items fold into assistant `tool_calls`
  + `role:'tool'` messages on the emulated path and ride verbatim on the
  native providers. Shared helpers live in the pure
  `packages/core/src/responses-events.ts` bridge. `output_text` stays
  the flattened text for pre-tools clients.
- **Capability gate on every branch**: `tools` + provider without
  `supportsTools` → HTTP 400 `unsupported_operation`
  (`Unsupported operation: responses.tools`) — the same honest refusal
  as the other surfaces (the ten `*-web` bridges, `mimo`, `codex`,
  `openai-subscription`, `zai-web`).
- **Out of scope v1 (documented, not gaps)**: Grok/MiniMax native
  Responses upstreams (still emulated via chat — coverage §3c row moved
  to closed-with-scope), `parallel_tool_calls`, reasoning output items
  beyond `response.reasoning_text.delta`, and web providers on
  `/v1/responses` tools (the gate refuses them).

Verification: hermetic suites extended for the pure translator (new
`packages/core/src/responses-events.test.ts`) plus stream/gate cases in
the aggregator and provider suites — offline suite 1304 passed / 106
skipped over 74 files on 2026-10-09 (was 1261/105), `npm run typecheck`
clean, `npm run build` green. Gateway live round (2026-10-09): streamed
`/v1/responses` on all three tiers — openai/gpt-6.1-sol native (full
verbatim event family, usage on `response.completed`, no `[DONE]`),
perplexity/perplexity/kimi-k3 native (verbatim incl. their frame
shapes), deepseek/deepseek-flash emulated (translated lifecycle +
`response.reasoning_text.delta` bursts), codex/gpt-5.5 buffered
(created → one full-text delta → completed); native tools loop
end-to-end (get_weather call → `function_call` output item + usage →
`function_call_output` feedback → final answer) AND emulated tools loop
end-to-end on deepseek; streamed native tools (5
`function_call_arguments.delta` frames through the gateway); honest 400
`responses.tools` on codex; non-stream regressions unchanged on both
native providers; `/v1/chat/completions` + `/v1/messages` untouched.
Wire facts pinned live 2026-10-09: OpenAI SSE =
`response.created` → `response.in_progress` → item/part lifecycle →
`response.output_text.delta`×N → closing done frames →
`response.completed` (usage `{input_tokens, output_tokens}` inside the
final `response` object; tool calls add
`response.function_call_arguments.delta`/`.done`; no `[DONE]`);
Perplexity SSE = same family with tool calls arriving WHOLE in
`output_item.added` (no argument deltas) and usage + a USD `cost` block
on `response.completed`.

Commits: `5d4b472` (core types + translator + aggregator), `a4fbd88`
(openai + perplexity native streaming, codex item rendering), `74914c0`
(server route + schemas + tests), plus this docs commit (task 106
bookkeeping).

#### Per-request params closer: `service_tier` + `provider_options` (2026-10-09) — §3c param-forwarding row closed

Trigger: the §3c param row — `service_tier` and OpenRouter routing prefs
were accepted-but-dropped, leaving no per-request way to pick MiniMax's
priority lane or pin an OpenRouter upstream. What shipped on
`/v1/chat/completions` (chat surface only in v1 — `/v1/messages`,
`/v1/responses`, `/v1/ai/generate` don't carry the fields; no
library/playground exposure either):

- **`service_tier`** (string, verbatim passthrough): forwarded by
  `minimax` + `minimax-token-plan` (shared body builder) and `openai`
  (both chat paths). No client-side validation — upstream errors surface
  verbatim if a model rejects a tier.
- **`provider_options`** (object, per-provider merge semantics):
  `openrouter` shallow-merges it into the upstream `provider` routing
  object with the `data_collection: 'deny'` literal merged LAST (the
  privacy default is immutable — a request-level `"allow"` is silently
  overwritten, never honored); `openai-compatible` (+ its
  `openai-compatible:<name>` endpoints) shallow-merges sanitized keys
  into the top-level body with `model`/`messages`/`tools`/
  `tool_choice`/`stream`/`max_tokens`/`stream_options` blocklisted
  (gateway-managed fields always win). All other providers ignore it.
- Internal plumbing: `ProviderChatCompletionRequest.serviceTier` /
  `.providerOptions`, populated from the request body by the aggregator
  on both chat paths.

Live-probe facts (architect Phase 0, 2026-10-09 — cited verbatim in the
guides): MiniMax PAYG + Token-Plan keys — `service_tier:"priority"` →
200 with the response echoing `"service_tier":"priority"`; unknown
`"bogus-tier"` → 200 silently served as `"standard"` (`base_resp 0`, NO
error — typos cost nothing but lose priority; priority bills 1.5×).
OpenRouter — `provider:{order:["DeepInfra"],allow_fallbacks:false,
data_collection:"deny"}` on `deepseek/deepseek-v4.1-flash` → 200,
response `provider:"DeepInfra"`; `order:["DeepSeek"]` + deny → 404
(DeepSeek's own endpoints train on data, the Data Policy filter removes
them); training-only `:free` ids still 404 under deny. OpenAI —
`service_tier:"flex"` on `gpt-6.1-sol` → 200, echoed `"flex"`.

The row's DeepSeek `effort` / Kimi `reasoning_efforts` half needed no
work — both already forward via the unified `reasoning_effort` knob
since 2026-10-06 (AI-API "Reasoning effort" table).

Server-level acceptance: new hermetic `server.test.ts` describe block
(task 114) pins all four routes — schema acceptance through a stub,
real-`MinimaxProvider` service_tier forward, real-`OpenrouterProvider`
merge-with-deny-winning, real-`OpenAICompatibleProvider` merge with the
blocklist holding.

Commits: `81f441b` (core service_tier + provider_options), `feb6ee2`
(server schemas + acceptance tests), plus this docs commit (task 114
bookkeeping).

#### Grok image generation round (2026-10-09) — image campaign Phase 1 round 1

Trigger: the image-generation campaign's first quick win
(`docs/IMAGE-GENERATION-ROADMAP.md` spec #1) — xAI's images endpoint is
near-OpenAI-shaped on a key we already hold. Built via `/delegate-tasks`
(3 Flash builders on specs 120-122, typecheck + full-suite gate, first
run green). What shipped:

- **`imageGeneration` on `GrokProvider`** — upstream `POST
  /v1/images/generations` on api.x.ai (same Bearer key/base as chat),
  model `grok-imagine-image-2.0`. Gateway `size` `"WxH"` translates
  provider-side to `aspect_ratio` (log-space snap over xAI's 15-value
  set) + `resolution` (long edge ≥2048→`2k`, ≥1500→`1.5k`, else `1k`);
  `quality` → honest 400 `invalid_request` naming the supported knobs
  (xAI has none); both `response_format` modes native (gateway default
  b64_json always sent explicitly); response mapped onto the OpenAI
  images shape (`mime_type` + `usage.cost_in_usd_ticks` dropped —
  guide-documented only; `created` synthesized — xAI never sends one).
- **Curated static `grok/grok-imagine-image-2.0` + `imagine-fast` alias**
  in `models.ts` (collision-free, mirrors `image-fast`); dynamic /models
  sync keeps filtering imagine ids by design (statics-not-loosening,
  decision #6). `grok` catalog entry gains `image-generation`.

Live verification (our key, 2026-10-09, gateway + direct probes): happy
path 18s → real 832×1248 JPEG on the size-omitted default (xAI's own
default renders portrait ~2:3, not square); size translation honored
exactly at every tier — 1536x1024→1728×1152 (3:2, "1.5k"=1728 long
edge), 2048x2048→2048×2048 ("2k"), 1024x1024→1024×1024 ("1k");
`response_format:'url'` → publicly-fetchable `imgen.x.ai` URL (plain
curl 200, no auth); `n:2` returns the full 2-image data[] and bills
exactly 2×; honest-400 envelopes for `quality` + malformed `size`;
bogus id → upstream 404 `{"code":"not-found","error":"The model … does
not have access…"}` relayed verbatim; alias routes end-to-end; grok
chat regression healthy. Suite 1358/106 on the round's tree (baseline
1332/106).

Quirks pinned: **upstream default response mode is `url`** when
`response_format` is omitted (never leaks — gateway always sends
explicit); **mime varies by tier** — JPEG at 1k/1.5k, PNG at 2k (~5.3
MB at 2048²) — per-item `mime_type` authoritative; `output_format`
**accepted-and-ignored** at 1k (requested png, got JPEG — nano-banana
tolerance pattern); tier pricing via `usage.cost_in_usd_ticks`
(1 USD = 10^10 ticks): **1k $0.04 / 1.5k $0.05 / 2k $0.06 per image**,
linear in `n`. Follow-ups noted (out of scope v1): `imageEdit`
(multi-ref `<IMAGE_n>`), deferred-async mode. Full write-up:
GROK-GUIDE.md "Image generation".

#### MiniMax image generation round (2026-10-10) — image campaign Phase 1 round 2

Trigger: the image-generation campaign's second quick win
(`docs/IMAGE-GENERATION-ROADMAP.md` spec #2 "MiniMax PAYG (minimax)") —
MiniMax's own `/v1/image_generation` endpoint on the chat key we
already hold. Built via `/delegate-tasks` (3 Flash builders on specs
130-132, typecheck + full-suite gate, first run green — round-1's
exact footprint). What shipped:

- **`imageGeneration` on `MinimaxProvider`** — upstream `POST
  /v1/image_generation` (MiniMax's singular path, NOT OpenAI's
  `/v1/images/generations`; same Bearer key/base as chat), model
  `image-01`. Gateway `size` `"WxH"` translates provider-side to
  `aspect_ratio` (log-space snap over MiniMax's 8-value set — 1:1,
  16:9, 4:3, 3:2, 2:3, 3:4, 9:16, 21:9); `quality` → honest 400
  `invalid_request`; `response_format` enum translated (`b64_json` →
  MiniMax's `base64`, `url` → `url`); `n` forwarded (docs 1–9);
  response envelope MiniMax's own (`data.image_base64`/`image_urls`
  lists → `data[].b64_json`/`url`; `id`/`metadata`/`base_resp` dropped,
  guide-documented; `created` always synthesized).
- **Curated static `minimax/image-01` + `image-fast-mm` alias** in
  `models.ts` (collision-free; dynamic-sync allowlist untouched —
  statics-not-loosening, decision #6). `minimax` catalog entry gains
  `image-generation`. NOTE: `MinimaxTokenPlanProvider` inherits the
  method (dormant — no static routes image traffic to it; see triage
  below).

Live verification (our key, 2026-10-10, gateway + direct probes): the
architect phase found the official API reference had outgrown the
roadmap's research — **`n` is documented (1–9)**, so it ships native
and live-confirmed (`n:2` → full 2-image set, both exactly 1152×864);
happy path 19s → real JPEG 1024×1024 on the size-omitted default;
aspect snaps exact at every probe (1920x1080→1280×720, 720x1280→
720×1280); url mode → publicly-fetchable Alibaba-OSS URL (plain curl
200, 24h expiry documented); prompt ceiling live-confirmed (1700 chars
→ 2013 "prompt length must be less than 1500"); honest-400 envelopes
exact; alias routes end-to-end; minimax chat regression healthy.
Suite 1389/106 on the round's tree (baseline 1358/106, +31 image
cases).

Quirks pinned: **the error channel is in-band** — HTTP 200 +
`base_resp.status_code ≠ 0` carries auth failures (**bad key = 1004 on
HTTP 200**, unlike the chat endpoint's 401), bogus models (2013
"unsupported model"), and prompt-length violations; `output_format`
**accepted-and-ignored** (requested png → JPEG); **moderation lenient**
on the probe classes tried (mild-nude + celebrity-likeness both
generated; 1026 documented but unobserved); pricing **$0.0035/image
list** — attribution console-only (`GET /v1/account/balance` exists but
demands an admin key); latency ~19–23s; `image-01-live` works on our
key (un-curated); `subject_reference` i2i works with a public-URL
reference (edit follow-up evidence). Triage probes flipped two matrix
rows: the **Token Plan Subscription Key is ACCEPTED** on
`/v1/image_generation` (expected-no was wrong — cheap static follow-up
now possible), and agent.minimax.io's UI **exposes an "Image
Generation" mode** (minimax-web → discovery-round candidate). With 5
providers serving images, cross-cutting decision #7's
capability-driven playground-classification trigger is met. Follow-ups
noted (out of scope v1): `imageEdit` (`subject_reference`), the
token-plan image static. Full write-up: MINIMAX-GUIDE.md "Image
generation".

#### Z.AI Web image generation round (2026-10-10) — image campaign Phase 1 round 3 · PHASE 1 COMPLETE

Trigger: the image-generation campaign's Phase 1 closer
(`docs/IMAGE-GENERATION-ROADMAP.md` spec #3 "Z.AI Web (zai-web)") —
image.z.ai's free "Z-Image" behind the account the chat sidecar already
holds. Built via `/delegate-tasks` (4 Flash builders on specs 140-143,
typecheck + full-suite gate; two architect escalations resolved mid-run:
`AggregatorOptions` lives in `types.ts` not aggregator.ts — spec
corrected — and three contract fixes in the delivered module). What
shipped:

- **`createZaiWebImageGeneration` in `packages/core/src/zai-web-image.ts`**
  — a direct TS bridge (plain HTTPS, NO sidecar involvement, no Go
  changes) attached onto the zai-web `OpenAIProvider` instance in
  `providers.ts`, overriding the inherited `imageGeneration` (which would
  POST the chat sidecar) and nulling `imageEdit` (no edit surface
  upstream → aggregator honest-400). OAuth-mints an image.z.ai session
  from the chat.z.ai bearer (in-memory cache; 401 — HTTP **or** in-band
  `code:401` — re-mints once and retries, still-401 → honest
  "re-extract ZAI_TOKEN" error). Gateway `size` WxH → 7-value `ratio`
  log-space snap + `1K/2K` from the long edge (≥2048); size-omitted →
  upstream default 1:1@1K; `quality`/malformed size/`n>4` → honest 400;
  `n` sequential ≤4, partial results never padded; watermark kept
  (`rm_label_watermark:true` constant).
- **Credential decision (the round's architect question)**: reuse
  `ZAI_TOKEN` with the sidecar manager's exact resolution (env first,
  else `.zai-web-token.env` at repo root), plumbed as a lazy
  `zaiWebChatTokenSource` option (server `readServerOptionsFromEnv` →
  `AggregatorOptions` → provider factory). The sidecar's `tokens.sqlite`
  pool was investigated and rejected — it holds Aliyun captcha **device
  tokens**, not chat.z.ai bearers.
- **Curated static `zai-web/z-image` + `image-fast-free` alias** in
  `models.ts` (collision-free; upstream takes no model id — providerModel
  decorative, minimax precedent). `zai-web` catalog entry gains
  `image-generation`.

Live verification (our token, 2026-10-10, gateway + direct probes): the
architect's smoke round found **two drifts before any code was written** —
the OAuth token exchange now 307s to its **trailing-slash** path (the
vendored reference TUI dies there; also its CommonJS breaks under the
repo's `"type":"module"`), and the research's "publicly fetchable
image_url" premise is dead: OSS V4-signed URLs return 403
`InvalidAccessKeyId` on every direct fetch (generate-time and
gallery-list, with/without browser headers). Working download found and
pinned: image.z.ai's own `_next/image` optimizer is a **public
passthrough proxy** (`/_next/image?url=<enc>&w=2048&q=75`, identical
bytes at every w/q, no session) — it serves both the b64 server-side
download and the `response_format:'url'` payload (proxy URL, ≤7-day
effective TTL = embedded `x-oss-expires=604800`). Gateway round: statics
listed in `/v1/models`; happy b64 = real 1280×1280 JPEG in 58s including
the mint; `1920x1080` → 1728×960 exact; url mode via the alias → proxy
URL publicly fetchable (200, 229KB); `n:2` → 2 sequential items (115s);
quality/bad-size/`n:5` → instant honest 400s; cold-process mint ✓;
zai-web chat regression pong (after an environment-only hiccup: a stale
external sidecar on 3001 died mid-round — the embedded manager respawned
it on gateway restart; not this round's code). Suite **1426/106** on the
round's tree (baseline 1389/106, +37 image cases); refresh-retry and
bearer-rejection paths are hermetic-verified only (they need a dead
credential to exercise live).

Quirks pinned: latency **1K ≈ 50–58s, 2K ≈ 168s per image** (n-capped
requests run minutes — documented in the guide); no 429 across ~12
sequential generates; mint TTL unmeasured (≥ minutes of active use;
re-mint covers); errors ride both HTTP status and in-band `code ≠ 200`
(bogus ratio → HTTP 500 `{"code":500}`); no `created`/`revised_prompt`
upstream; images land in the image.z.ai web gallery (same account);
bonus endpoints recorded (GET `/api/proxy/images/list` gallery,
`/api/v1/z-image/images/config`). Follow-ups (out of scope): none
upstream — no edit surface exists (unlike grok/minimax, no imageEdit
round is possible); playground capability-driven classification
(decision #7, trigger met) still folds into a Phase 2 round. Full
write-up: ZAI-WEB-GUIDE.md "Image generation".

#### Hunyuan image generation round (2026-10-10) — image campaign Phase 2 round 1 · decision #7 folded in

Trigger: the image campaign's first Phase 2 round
(`docs/IMAGE-GENERATION-ROADMAP.md` spec #4 "Tencent Hunyuan (hunyuan)")
— TokenHub's `/wand/hunyuan-image/v3-generation` on the chat key we
already hold. Gate probe GREEN before any design work (open question #2
resolved: the image service was already callable; chat history's
402 401006 service-gate saga did not extend here). Built via
`/delegate-tasks` (5 Flash builders on specs 144-148 — impl, hermetic
tests, registry/catalog, guide, plus the decision-#7 playground fold-in;
typecheck + full-suite gate first run; one mid-run escalation: the
spec's registry test needed `enableOpenrouterProvider` alongside the
hunyuan flag to assert the nano-banana kind marker). What shipped:

- **`imageGeneration` on `HunyuanProvider`** — upstream `POST
  {baseUrl}/wand/hunyuan-image/v3-generation` (same Bearer key/base as
  chat; a `HUNYUAN_BASE_URL` override moves it with chat, hermetic-only).
  Gateway `size` "WxH" is **validated then passed through VERBATIM** —
  each side 512–2048 and total pixels ≤ 1,048,576 (the documented
  1024×1024 area cap); no snapping, because upstream takes any legal
  pixel pair (live-proven: off-preset `1448x724` → exactly 1448×724 px,
  `2048x512` → exactly 2048×512; the 37 presets are only the model's
  menu when size is omitted — a neutral prompt yields 1024×1024).
  `quality`, `n` (≠1), and `response_format:'url'` → honest 400s
  `invalid_request` (hy-image-v3 has one image per call and no quality
  knob; the signed URL is not client currency). `output_format`
  forwarded verbatim — live: **accepted-and-ignored** (jpeg → PNG).
  Response: 12-hour signed Tencent COS URLs downloaded server-side
  (bare node fetch, no auth — signature is self-contained) and inlined
  as b64; `revised_prompt` forwarded when present (echoes the prompt);
  `id`/`request_id`/`tokenhub_usage` dropped (guide-documented);
  `created` from upstream, clock-synthesized otherwise.
- **Decision #7 (playground capability-driven classification) folded
  in**: `ModelDefinition.kind`/`ModelInfo.kind` `'chat' | 'image'` from
  the registry through `ai.listModels` (declared in the Fastify
  `ModelInfo` response schema so serialization keeps it) to a shared
  playground `modelKind()` — metadata-first, id-pattern only as the
  dynamic-sync fallback. All 16 image statics/aliases marked (incl.
  `openrouter/google/gemini-nano-banana-2.1`, previously misclassified
  as chat — no "image" substring). Also fixed ConnectPanel's Test-action
  pick (same id-pattern bug: it would have chat-tested nano-banana), and
  added openrouter's missing `image-generation` catalog capability (a
  Phase 0 omission found during the fold-in; live-verified through
  `/v1/ai/providers` after the ai-dist rebuild + gateway restart).
- **Curated statics `hunyuan/hy-image-v3` + `image-fast-hy` alias**
  (`models.ts`, collision-free vs image-fast/imagine-fast/image-fast-mm/
  image-fast-free); dynamic-sync allowlist untouched (hy-image ids never
  enter dynamic sync — statics-not-loosening, decision #6). `hunyuan`
  catalog entry gains `image-generation`.

Live verification (our key, 2026-10-10, direct probes + through the
gateway on the integrated tree): happy path 11s → real 1024×1024 PNG
(3.15 MB) in a clean OpenAI envelope; size passthrough exact at
1448×724 and 2048×512; alias routes end-to-end; all five honest-400
envelopes exact through the gateway; moderation surfaced verbatim
end-to-end; `kind` + capabilities verified on `/v1/ai/providers`;
hy4-preview chat regression exact. Suite **1476/106** on the round's
tree (baseline 1426/106, +50: ~26-case hunyuan image suite + registry
trio + model-kind unit/render cases + catalog).

Quirks pinned: **moderation rides an in-band HTTP-200 channel** —
`{"RequestId":…,"error":{"message":"type:business, code:1002, msg:Input
Prompt violates policy","type":"server_error","code":"internal_server_error"}}`
with no `data[]`, ~1s, unbilled (the documented 422 never appeared);
surfaced verbatim, and note the trace field is `RequestId` (capitalized)
there vs `request_id` on real HTTP errors. **The area cap is
self-enforced upstream** (2048x1024 → 400 `图片面积不能超过1024x1024`,
Chinese message, ~3s) — our English pre-flight 400 makes the upstream
one unreachable. **Signed COS URLs**: server-fetchable everywhere
(no auth, `Content-Disposition: attachment`), but **no
`Access-Control-Allow-Origin`** for foreign origins → browser `fetch()`
CORS-blocked (the vendor "browser access may be rejected" warning is
this) → url mode honest-400. **Pricing flat**: 20,000 tokens/image at
$1.6/M = **$0.032/image at every size** (tokenhub_usage cross-checked
at 1024×1024 / 1448×724 / 2048×512; v3 has no size tiers unlike v3.5's
1K/2K/4K ladder); postpaid settles hourly. **Latency ~8–11s/image**
(neutral prompts); `revise` would add ~11s but is never sent in v1.
Follow-ups (out of scope v1): `imageEdit` (v3 `images` refs 0–3 AND the
hy-image-v3.5-preview chat-protocol editor on `/v35-generation`),
`seed`/`footnote`/`revise` as gateway params if ever asked for.
Full write-up: HUNYUAN-GUIDE.md "Image generation".

#### NVIDIA NIM image generation round (2026-10-10) — image campaign Phase 2 round 2 · campaign round 5 (spec #5)

Trigger: `docs/IMAGE-GENERATION-ROADMAP.md` spec #5 "NVIDIA NIM (nim) —
hosted FLUX" — the round whose whole design hung on an undocumented
response envelope, so it opened with a capture-probe gate on our key
before any architecture. Gate verdict: **flux.1-dev GREEN 7/7;
flux.1-schnell hard-down 4/4** (504 gateway timeout, empty body, ~302s
each, including a prompt-only body — body-independent while dev
answered green on the same key/host/headers, so the schnell backend was
unprovisioned upstream that day; NOT a key/trial-credit problem — the
round proceeded). Built via `/delegate-tasks` (4 Flash builders on specs
149-152 — impl, hermetic tests, registry/catalog, guide; typecheck +
full-suite gate first run, zero escalations). What shipped:

- **`imageGeneration` on `NimProvider`** — per-model **genai endpoints
  on a different host from chat** (`https://ai.api.nvidia.com/v1/genai/
  black-forest-labs/flux.1-schnell|flux.1-dev`, chat stays on
  `integrate.api.nvidia.com`; same `NVIDIA_API_KEY` Bearer; image base
  is a constant, not `NIM_BASE_URL`-overridable). Gateway `size` WxH
  **snaps per-side** to the 422 validator's own 10-value ladder (768,
  832, 896, 960, 1024, 1088, 1152, 1216, 1280, 1344 — ties round up,
  never undersizing); `quality` / `response_format:'url'` (upstream
  returns inline b64 only, never a URL) / `n>4` / malformed size →
  honest 400s `invalid_request`; `n` 1–4 sequential server-side
  (record-and-continue, partials never padded); `output_format`
  accepted-and-ignored (always JPEG); steps/seed provider constants
  (schnell 4, dev 20; `seed: 0` always = server-random, so n-loop items
  differ — determinism live-proven with fixed seeds).
- **Curated statics `nim/flux.1-schnell` + `nim/flux.1-dev`** (both
  `kind: 'image'`, no alias — the image-fast family is taken; genai ids
  never enter dynamic sync, statics-not-loosening). `nim` catalog entry
  gains `image-generation`.

Live verification (our key, 2026-10-10, direct captures + through the
gateway on the integrated tree): capture pinned the envelope —
`{"artifacts":[{"base64":<raw b64 JPEG>,"finishReason":"SUCCESS",
"seed":<uint32>}]}`, no created/usage/billing fields (credits
console-only). Gateway round: statics + `kind` on `/v1/ai/models`;
happy b64 = real **1024×1024 JPEG in 4.8s from a `1000x1000` request**
(snap end-to-end); `832x1216` n=2 → two images, distinct hashes, exact
ladder passthrough, 10.7s; all four honest-400 envelopes exact
(quality / url / malformed size / n=5); size-omitted → 1024×1024.
Suite **1506/106** on the round's tree (baseline 1476/106, +30: 19-case
image suite + registry pair + catalog).

Live-found and fixed mid-round (the round's two amendments): (1) **the
size-less upstream lane is a trap** — omitting width/height returns the
same 1024×1024 but took **26.2s clean and 309.6s under concurrency vs
4.75s** with dimensions present, so the provider now sends the pinned
default 1024×1024 explicitly (re-verified live: 4.6s); (2) on the
504ing schnell endpoint, node's 300s undici headers timeout aborts just
before the server's ~302s 504 — the gateway surfaced a bare
`500 "fetch failed"` at exactly 300.3s, so fetch rejections are now
named and unwrapped (`Nim image generation request failed: fetch failed
(Headers Timeout Error)`), record-and-continue like any per-item
failure.

Quirks pinned: **the docs' 7 fixed resolution combos are a subset** —
the validator accepts any per-side ladder cross-product (960×960 and
1344×1344 both live-200), and the third-party-forum "dev 422 quirk" is
exactly this validator (FastAPI `detail[]` in ~0.5s), nothing about the
response body; **determinism per fixed seed** (identical bodies →
byte-identical images, sha-verified); `seed: 0` = server-random with the
chosen value echoed in `artifacts[0].seed`; dev latency at steps 20
~3.4–6.8s direct / 4.8–10.7s through the gateway; envelope carries no
usage/billing fields. Follow-ups (out of scope v1): none structurally —
no edit surface exists upstream for hosted FLUX; **re-check the schnell
endpoint when NVIDIA reprovisions** (its wiring is live and its failure
is honest today). Full write-up: NIM-GUIDE.md "Image generation".

#### OpenAI-compatible images passthrough round (2026-10-10) — image campaign Phase 2 round 3 · campaign round 6 (spec #6)

Trigger: `docs/IMAGE-GENERATION-ROADMAP.md` spec #6 — with a tier-gating
step-0 key check first: **no preset key in `.env`** (TOGETHER/
SILICONFLOW/NOVITA + the other five all absent) → the round ran at the
**hermetic tier** (honest "live verification pending (preset keyless)"
markers everywhere; no account signups). The architect doc sweep against
the hosts' CURRENT pages (2026-10-10, JS-rendered docs read through a
real browser) caught **three drifts vs the 2026-10-09 research** before
any code: together retired FLUX.1-dev for the FLUX.2 family and ships an
explicit `FLUX.1-schnell-Free` free id, its request enum is their own
`response_format: "base64"|"url"` (not b64_json), and returned CDN urls
REQUIRE a non-empty User-Agent to download (node fetch sends none — the
provider's downloader sets one); siliconflow's params are `image_size`
(required 6-value enum) + `batch_size` (≤4) with a URL-only
`{images:[{url}]}` envelope (~1h expiry, no response_format param);
novita's flux family is gone — the only documented image lane is
OpenAI-shaped `ming-image-0.1-design` on a **split image base**
(`api.novita.ai/openai/v1` vs the chat preset's `/v3/openai` — NIM's
split-plane pattern). Built via `/delegate-tasks` (4 Flash builders on
specs 153–156 — impl, hermetic tests, registry/catalog, guide; full-suite
gate green first run, zero escalations). What shipped:

- **`imageGeneration` on `OpenAICompatibleProvider`** for every surface
  (bare env mode, named config-file endpoints, presets): generic
  `POST {imageBase}/images/generations` with the endpoint's bearer key +
  a per-preset dialect table (`OPENAI_COMPATIBLE_IMAGE_DIALECTS`) —
  together: width/height + per-model `steps` constants (4/20) + native
  `n` 1–4 + `output_format` + the base64-enum translation; siliconflow:
  `image_size` log-space snap over the 6 documented presets + `batch_size`
  + URL-only envelope mapping + `num_inference_steps` 20 on FLUX.1-dev;
  novita: OpenAI-standard enums + the split-base override + sequential
  `n` ≤4 (nim partials precedent); unknown/custom hosts: `size`/`n`/
  `response_format` verbatim passthrough (controller-approved widening —
  spec text said model/prompt/n only; silently dropping a requested size
  violates the no-silent-default rule). `quality` → honest 400 on every
  dialect; b64 default with server-side download (UA header required by
  together's CDN); `created` kept when the host sends it, synthesized
  otherwise; host errors verbatim with the endpoint id (chat precedent).
- **Per-preset image statics** (`kind: image`, statics-not-loosening —
  the sync filter stays): together `FLUX.1-schnell-Free` + `FLUX.2-dev`,
  siliconflow `FLUX.1-schnell` + `FLUX.1-dev`, novita
  `ming-image-0.1-design`; custom hosts curate via the config file's new
  `"imageModels"` array. `openai-compatible` catalog entry +
  named-endpoint descriptors gain `image-generation` (image presets and
  custom hosts only — groq/cerebras/fireworks/deepinfra/chutes verified
  image-less 2026-10-10 and don't claim it).

Verification: suite **1546/106** on the round's tree (baseline 1506/106,
+40: ~30-case image dialect suite + registry/routing pair + catalog/
descriptor trio). Live lanes proven without preset keys (2026-10-10,
direct through the aggregator with the deepseek key): config
`imageModels` statics register `kind:image`; the passthrough dialect
against a REAL keyless-image host surfaced **DeepSeek's own verbatim
404** with the endpoint id; the keyless together preset answers the
credential-missing error naming `TOGETHER_API_KEY` before any network.
**Open:** the dialect happy paths stay hermetic-only until a preset key
lands (one probe round then closes the guide's three ⚠ items: together's
aspect_ratio-vs-width/height docs contradiction, siliconflow's batch_size
on FLUX, the OpenAI-SDK-vs-API-manual siliconflow example). Full
write-up: OPENAI-COMPATIBLE-GUIDE.md "Image generation".

#### Gemini direct image generation round (2026-10-11) — image campaign Phase 2 round 4 · campaign round 7 (spec #7)

Trigger: `docs/IMAGE-GENERATION-ROADMAP.md` spec #7 — Google's Nano
Banana family on the direct Generative Language API (`GEMINI_API_KEY` in
`.env` since 2026-10-09), a NEW image-first connector. The round opened
with a live-probe gate on our key that pinned the whole undocumented
envelope before any code (structure, the strict-schema refusal message,
the 14-value aspect set read verbatim off an upstream 400, 4K green at
5504×3072/5632×3072, flash-lite's misleading 404, per-image
thought-token billing). Built via `/delegate-tasks` (4 Flash builders on
specs 157-160 — provider, hermetic tests, registration, docs). What
shipped:

- **`imageGeneration` on `GeminiProvider`** (new `gemini` connector,
  surface-scoped like the openai-subscription image alias:
  `imageGeneration` + `listModels` only, NO chat methods) — upstream
  `POST generativelanguage.googleapis.com/v1beta/interactions`, key in
  the `x-goog-api-key` header (NOT Bearer). Strict schema — the adapter
  sends exactly `{model, input, response_format}` (any unknown parameter
  → upstream 400 `"Unknown parameter 'n'."`). Gateway `size` WxH →
  `response_format.aspect_ratio` (log-space snap over the 14-value set
  `1:1…4:1/8:1`) + `response_format.image_size` (1K/2K/4K from the long
  edge — **4K live-green on our key**, the roadmap ⚠ resolved);
  flash-lite 1K-only honest 400 (its upstream 2K/4K lane answers a
  MISLEADING 404 "Requested entity was not found" — pre-empted);
  `quality` / `response_format:'url'` (inline base64 only, no URL ever
  produced) / `output_format`≠jpeg (upstream mime accepts exactly
  `'image/jpeg'`) / `n`>4 / malformed size → honest 400s; `n` sequential
  ≤4, partials never padded, an interaction interleaving multiple image
  blocks returns all of them (paid bytes never dropped).
- **Envelope normalization**: bytes ride `steps[].model_output` content
  blocks (`{type:'image', data, mime_type:'image/jpeg'}`) across MULTIPLE
  steps (thoughts arrive as signature-only steps) — the research spec's
  `output_image.data` convenience was wrong for our responses; `created`
  synthesized locally (upstream carries ISO strings); **thinking bills by
  default** (`usage.total_thought_tokens`: nb21 284–889, pro 104–131,
  lite 0 — per-image cost detail, no gateway field); output always JPEG
  and **every image carries a Google SynthID watermark** (doc-sourced).
- **Curated statics `gemini/gemini-nano-banana-2.1` +
  `gemini/gemini-3-pro-image` + `gemini/gemini-3.1-flash-lite-image`**
  (+ `image-fast-gm` alias → nb21), all `kind: 'image'`;
  `listModels` filters the dynamic sync to EXACTLY the curated trio
  (`nano-banana-pro-preview` — no "image" substring — would misclassify
  under the playground's id-pattern fallback; statics-not-loosening,
  decision #6/#7). `gemini` catalog entry: `image-generation` capability,
  no chat methods.
- **Registration footprint**: env credential `GEMINI_API_KEY`
  (`ENABLE_GEMINI_PROVIDER` default-on via the `!== 'false'` convention,
  `GEMINI_BASE_URL` override), AI catalog descriptor, playground card
  (google/blue), CLI setup target (`npm run setup gemini`), `.env.example`
  block.

Live-verified 2026-10-11 (our key, direct probes + through the gateway):
snap table end-to-end (1024x1024→1:1@1K, 2752x1536→16:9@2K, 5504x3072→
16:9@4K, 768x1376→9:16@1K); latency pinned ("a red cube on white
background") — lite ~9s @1K, nb21 ~16-20s @1K / ~25s @2K / ~39s @4K, pro
~19-21s @1K / ~37s @2K / ~40s @4K; pricing doc-sourced
(ai.google.dev/gemini-api/docs/pricing — no free tier on the image
models) with live token counts matching the page exactly (nb21
1120/1680/3780; pro 1120@2K and 2000@4K — pro bills 1120 for BOTH 1K and
2K). Suite **1603 tests / 77 files** on the round's tree (baseline
1546/106; +57 — the 54-case provider suite, aggregator routing/statics,
catalog/completeness fixtures, CLI wizard count). Follow-ups (out of scope v1):
`imageEdit` (reference-image input blocks / `previous_interaction_id`
conversational editing), `tools` grounding, chat on the direct API. Full
write-up: GEMINI-GUIDE.md "Image generation".

#### Z.AI PAYG image generation round (2026-10-11) — image campaign Phase 2 round 5 · campaign round 8 (spec #8) · PHASE 2 COMPLETE

Trigger: `docs/IMAGE-GENERATION-ROADMAP.md` spec #8 — Z.AI's paid image
models on the PAYG open platform (`ZAI_API_KEY` in `.env` since
2026-10-09), the campaign's final Phase 2 round. The round opened at
Step-0 with the account unfunded — every generation 429ed with code 1113
("Insufficient balance or no resource package. Please recharge.") before
any generation work — and was PARKED on it until the Z.AI console top-up
un-parked it the same day; the probe still pinned the whole error family,
the size validator, and the auth/balance distinction before any code.
Built via `/delegate-tasks` (4 Flash builders on specs 161-164 —
provider, hermetic tests, registration, docs). What shipped:

- **`imageGeneration` on `ZaiProvider`** (new image-only `zai` connector
  — no chat methods, no `listModels`: upstream `/api/paas/v4/models`
  lists only the chat fleet glm-4.5…glm-5.3, so the curated statics are
  the catalog and `zai` stays out of `dynamicModelProviders`) — upstream
  `POST api.z.ai/api/paas/v4/images/generations`, Bearer `ZAI_API_KEY`
  (a THIRD Z.AI credential, distinct from the Coding-Plan and sidecar
  keys). The body is exactly `{model, prompt, size?, quality?}` — `n`
  and `response_format` are NEVER sent (both silently ignored upstream:
  live `n:2` → one image, and the b64 request still answers a URL).
  Gateway `size` WxH snaps per-model to the two 7-value preset tables
  (glm-image 1280x1280/1568x1056/1056x1568/1472x1088/1088x1472/1728x960/
  960x1728, default 1280x1280; cogview-4-250304 1024x1024/768x1344/
  864x1152/1344x768/1152x864/1440x720/720x1440, default 1024x1024 —
  exact matches win, log-space nearest otherwise; live spot-verified
  exact) even though the upstream validator accepts any legal size
  (per-side 512–2880px, multiple of 32, ≤2²² px — the docs' 512–2048 is
  stale; 1472x1472 delivered exactly live; the gateway deliberately
  snaps — decision stands); `quality` is the FIRST real gateway quality:
  hd|standard forward verbatim on glm-image (upstream 400s code 1214
  "The current quality value is not supported" otherwise), cogview
  honest-400s always (upstream silently accepts it there — live 200);
  `output_format` jpeg-only honest 400 (no upstream param, bytes always
  JPEG); `n` sequential ≤4, partial failures return what succeeded,
  never padded (upstream IGNORES n — even n:0 bills one image — the
  adapter guards the count itself).
- **Envelope normalization**: `{created, data:[{url}], id, request_id}`
  — epoch `created` passthrough (synthesized locally if absent);
  `id`/`request_id` (identical strings) dropped; `content_filter` may
  ride (doc-sourced) — not surfaced; no usage/pricing fields (billing
  console-side). `response_format:'url'` returns the 30-day
  (doc-sourced) PUBLIC `mfile.z.ai` URL as-is (bare curl → 200, no
  auth); the b64 default downloads server-side — and the bytes are
  ALWAYS JPEG behind the `.png` URLs and `image/png` content-type (live:
  every model/size), with `_watermark` in every filename (Z.AI
  watermarks every output).
- **Curated statics `zai/glm-image` + `zai/cogview-4-250304` (+ the
  `image-fast-zai` alias → glm-image)**, all `kind: 'image'`; the
  `zai/` id prefix is shared with zai-subscription's chat statics
  (prefix ≠ provider — exact-id statics resolution unaffected). `zai`
  catalog entry: `image-generation` capability, no chat methods.
- **Registration footprint**: env credential `ZAI_API_KEY`
  (`ENABLE_ZAI_PROVIDER` default-on via the `!== 'false'` convention,
  `ZAI_API_BASE_URL` override), AI catalog descriptor, playground card,
  CLI setup target `npm run setup zai-api` (plain `zai` is taken by the
  zai-subscription flow), `.env.example` block.

Live-verified 2026-10-11 (our key, direct probes + through the gateway):
both models round-trip the gateway (glm-image b64 111s / url-mode 81s,
cogview b64 9.6s — real JPEG decodes at the 1280x1280 / 1024x1024
defaults); quality hd AND standard forwarded (no latency split — 81s vs
100s); size 1024x1024 AND the custom 1472x1472 both snapped to
1280x1280 (snap proven end-to-end); n=2 → two distinct images in 179s;
the `image-fast-zai` alias routes; all six honest-400 envelopes verbatim
(quality / cogview-quality / size / n / output_format + the gateway's
404 model_not_found for unknown ids). LIVE-FIXED mid-verification: the
mfile.z.ai store is EVENTUALLY CONSISTENT — a t+0 download 404s
`{"RetCode":-148654,"ErrMsg":"file not exist"}` and settles by ~4s
(t+0 404 / t+4 200, live-measured; curl-vs-node differences were
timing, not fingerprint) — the b64 lane now retries that 404 (4
attempts × 1.5s backoff, other statuses fail at once) and url-mode
clients are told to retry the window in the guide's Common Failures.
Suite 1670 passed / 106 skipped on the round's tree (gemini-round
baseline 1603/106). Errors pinned live
(all tiers share `{"error":{code: <string>, message}}` — the code is a
STRING, never surfaced separately): 429 code "1113" unfunded account
(the park), 401 code "401" "token expired or incorrect", 400 code "1211"
"Unknown Model, please check the model code.", 400 code "1214" for the
size validator (512–2880/multiple-of-32/2²² verbatim) and the quality
refusal. Latency 7.5–90s per image (glm-image 37–90s, cogview 7.5–26s —
the docs' "hd ~20s / standard 5-10s" is stale; a standard run measured
54s); pricing doc-sourced $0.015 (glm-image, flat) / $0.01
(cogview-4-250304) per image. Follow-ups (out of scope v1): none
structurally — no edit surface exists upstream. Full write-up:
ZAI-API-GUIDE.md "Image generation".

#### Gemini Web image generation round (2026-10-11) — image campaign Phase 3 round 1 · campaign round 9 (spec #9) — first web-tier image connector

Trigger: `docs/IMAGE-GENERATION-ROADMAP.md` spec #9 — nano-banana image
generation through the gemini.google.com resident-browser bridge; the
campaign's first BROWSER-PROTOCOL round (capture first, build second).
The protocol capture (headful drive of the real `.gemini-web-profile`)
pinned everything before any builder ran: image generation is
DEFAULT-ON across the UI's tiers (the model dropdown lists only
Flash-Lite/Flash/Pro + thinking levels — no image entry), so ONE static
`gemini-web/nano-banana` rides the account-default StreamGenerate turn;
images ride the same cumulative batchexecute frames at
`candidate[12][7][0]` (`[n][0][3][3]` = hosted
`lh3.googleusercontent.com/gg-dl/…` URL, `[n][0][3][2]` =
`watermarked_img_*.jpg` filename — outputs are watermarked, JPEG-native);
and the bytes come from a **3-hop text-manifest walk through the resident
page's own fetch** (`gg-dl+=s1024-rj?alr=yes` → work.fife manifest → lh3
`rd-gg-dl` bytes), with the rendition suffix byte-verified for all three
codecs (rj JPEG 212,413 B / rp PNG 1,207,546 B / rw WebP 146,164 B).
Built via `/delegate-tasks` (4 Flash builders on specs 165-168 —
provider, hermetic tests, registry, guide; the run's first submission
died on a `files.glob` character-class quirk — `[5-8]` matches nothing,
star pattern fixed it; one builder escalation surfaced a real defect in
the landed code, fixed by the integrator: in-band payload verdicts
(quota/blocked/dead-session) were being swallowed into the per-turn
partials lane and masked by the rephrase fallback — they now escape as
their typed errors). What shipped:

- **`imageGeneration` on the existing `GeminiWebProvider`** — single
  static, `kind: 'image'`, catalog capability `image-generation`; param
  contract: `output_format` jpeg/png/webp → rendition codecs (byte-
  verified), `size`/`quality`/`response_format:'url'`/un-curated model
  ids honest-400 (canvas is prompt-driven; bytes are browser-only — node
  fetch 403s the image hosts), `n` sequential cap 4
  partials-never-padded, b64_json only, synthesized `created`. Image
  turns send temporary-chat like chat turns (account history stays
  clean — confirmed live).
- **Binary-clean resident-browser transport** (`gemini-web-agent.ts`,
  LIVE-FIXED during the gateway pass): the agent's in-page fetch had
  only a TextDecoder path — binary bodies arrived as U+FFFD replacement
  chars (360 KB of them instead of the 186 KB JPEG). Non-text
  content-types now stream as base64 chunks and the chunk handler
  decodes them byte-exact; text streams unchanged, chat regression
  green. This is standing infrastructure for every future web-tier
  image round (grok-web, qwen-web).
- **Bogus-model guard** (LIVE-FIXED): the aggregator's prefix fallback
  resolves any `gemini-web/*` id onto the provider, and the image path
  ignored `providerModel` — a bogus id would have silently generated on
  the default tier; `imageGeneration` now rejects providerModel ≠
  `nano-banana` pre-network (silent-aliasing guard, the chat path's
  honest-unknown-model parity).

Live-verified 2026-10-11 (through the gateway on :3000): happy path
20.6 s → 186,814 B JPEG 1024×572 (native watermarked); n=2 sequential
31.3 s → two distinct JPEGs; `output_format:'png'` 15.3 s → 626,313 B
PNG 1024×572; all six honest-400 envelopes pre-network (quality / size /
url / output_format gif / n=5 / bogus model); chat regression 3.3 s
exact-answer; no rate limit across 5 generations + 1 edit probe on the
Plus account; latency 15–21 s per image + ~1–3 s byte walk. Hermetic
suite: 64 gemini-web tests (20 new image cases + the two live-fix
regressions); full suite **1701 passed / 106 skipped** on the round's
tree (zai-round baseline 1670/106). Edit round NOT wired by design: the
UI's conversational edit works on server-side conversation state
(`inner[71]` carries the conversation/candidate reference, no image
re-upload — captured), which the stateless bridge cannot resume;
recorded as the follow-up design constraint. Session-expired honesty
hermetic-covered, not live-proven (breaking the live session on purpose
is not cheap). Full write-up: GEMINI-WEB-GUIDE.md "Image generation".


#### Grok Web image generation round (2026-10-11) — image campaign Phase 3 round 2 · campaign round 10 (spec #10)

Trigger: `docs/IMAGE-GENERATION-ROADMAP.md` spec #10 — grok.com Imagine
extraction on the existing grok-web resident bridge; the round's OPEN
QUESTION #4 (does the free session generate at all? grok2api claims a
"Basic" tier minimum) resolved YES by capture: grok2api's "Basic" is the
tier ladder's LOWEST rung — exactly the free account. The capture (WS
wire dumps + a UI-driven sniff with screenshots, evidence
`/tmp/grok-web-img-cap/`) found TWO viable lanes and picked the better
one: the mgw chat lane the provider already flags
(`enable_image_generation:true` + `image_generation_count:2`) yields ONE
prompt-oriented image with no controls and a dead-end final URL
(`assets.grok.com/users/…` 403s for node fetch, in-page fetch, AND the
page's own `<img>` — the UI renders from the in-band preview), while the
DEDICATED `wss://grok.com/ws/imagine/listen` socket gives real controls:
`aspect_ratio`, `num_generations` (n NATIVE — 2 requested → 2 image
slots), `enable_pro` (imagine-2.0 — ABOVE the free tier; the picker
shows a SuperGrok upsell only, so no `-2.0` static). Finals arrive
IN-BAND as raw-base64 `blob` frames at `percentage_complete:100` (EXIF
JPEG ~960 long side) with a PUBLIC
`imagine-public.x.ai/imagine-public/images/<uuid>.jpg` URL (node fetch
200, byte-identical to the blob) — so BOTH response formats are real and,
unlike gemini-web, NO resident-browser byte walk is needed. Built via
`/delegate-tasks` (4 Flash builders on specs 169-172 — provider+agent
imagine dance, hermetic tests, registry, guide; one builder escalation
was a genuine spec conflict — server tsc needs the core dist rebuild the
no-dist rule defers to the integrator — answered with a deferral, then
verified post-rebuild). What shipped:

- **`imageGeneration` on the existing `GrokWebProvider`** riding a new
  imagine-listener branch in `grok-web-agent.ts` (raw-string page script:
  reset + request frames, completion counted per
  `current_status:"completed"` json frame, in-band error envelope on
  close/timeout). Param contract: `n` native 1–4, `size` snaps to 7
  aspect presets (`1024x1024`→`1:1` … `720x1280`→`9:16`, omitted →
  `auto`), `quality`/`output_format`/un-curated ids honest-400,
  `response_format` b64_json AND url both real.
- **LIVE-FOUND + FIXED — flat rate-limit refusal frames**: after ~3
  images in ~30 s the listener answers flat
  `{"type":"error","err_code":"rate_limit_exceeded",…}` frames that the
  parser originally ignored — the turn hung 60 s on the socket close and
  surfaced a generic 500. The parser now classifies flat `type:"error"`
  frames through the shared gateway classifier: the same throttled turn
  fails in 3.0 s with the named `GrokWebRateLimitError`. The image
  window is separate from and tighter than the chat query window
  (outlasted a 25+ minute pause; cadence unmeasured); 429-shaped HTTP
  mapping for that error class is a pre-existing aggregator-wide choice,
  noted for a future decision.
- Registry: `grok-web/grok-imagine-image` static (`kind:'image'`), ai
  catalog capability `image-generation`, 5 grok-web ids total; guide
  "Image generation" section + coverage report row.
- Live evidence: b64 200/10.3 s (189 KB EXIF JPEG, auto-aspect
  768×1152), n=2+1024×1024 → 200/6.1 s with two 960×960 finals,
  honest-400/404 envelopes, chat regression clean; url mode
  protocol-proven (byte-identical public fetch at capture) +
  hermetic-tested — **url-mode end-to-end CLOSED 2026-10-22 (maintenance
  sweep): `response_format:"url"` through the live gateway → 200 with a
  public `imagine-public.x.ai` JPEG URL; plain curl fetch → 200 / 153 KB
  / 768×1152 Exif JPEG.**
- Suite: 1730 passed / 106 skipped on the round's HEAD (+29 over
  1701/106). Follow-ups: ~~url-mode end-to-end when the window resets~~
  (closed 2026-10-22),
  image-window cadence measurement, imagine-2.0 only if the account ever
  upgrades, `enable_nsfw`/lite-REST lanes out of scope by design.

#### Qwen Web image generation round (2026-10-11) — image campaign Phase 3 round 3 · campaign round 11 (spec #11) · PHASE 3 MANDATORY WORK COMPLETE

Trigger: `docs/IMAGE-GENERATION-ROADMAP.md` spec #11 — the final
mandatory web round, and the only one that shipped TWO connectors in one
round because the capture proved both tiers expose image mode with
DIFFERENT protocols. Session health first: `QWEN_WEB_TOKEN` alive
(gateway chat round-trip 11.6 s, Baxia harvest passing). The capture
(evidence `.capture-qwen-img/` — guest-UI wire dumps + screenshots, a
provider-lane replication script run with our own token + harvested
Baxia, and a logged-in Playwright XHR hook on qwencloud.com):

- **chat.qwen.ai**: "Create Image" mode = `chat_type:"t2i"` on the SAME
  `/api/v2` chats/new + chat/completions SSE bridge the provider already
  speaks — the image model `qwen-image-2.0-pro` rides
  `messages[0].extra.meta.model` while the turn's `model` stays the chat
  model `qwen3.7-plus` (no 3.0 id exists on chat.qwen.ai — the badge is
  marketing), and the aspect ratio rides BOTH `extra.meta.size` and the
  top-level `size`. The image returns as a URL DIRECTLY in the SSE delta
  (`phase:"image_gen"`, dims in that frame's usage); host
  `cdn.qwenlm.ai` with a signed-JWT query is PUBLIC (node fetch 200,
  ~4-5 MB PNG). Controls: 7 aspect ratios (1:1/2:3/3:2/3:4/4:3/16:9/9:16;
  16:9 → 2688×1536, 1:1 → 2048×2048 captured), NO count/quality.
  **Guests generate** (no account gate — post-gen login nudges only
  promise "more credits"); the logged-in `chat_mode:"normal"` + Bearer
  lane was proven end-to-end by the replication script BEFORE any build
  (29.5 s, 2048×2048, chat deleted clean).
- **qwencloud.com /try-ai**: the playground's "Image Generation" scene
  EXISTS (guests get text-only + "trials used up" — login required). It
  is a zelda **async task + poll** on the SAME form-encoded cs-data
  console gateway the provider already uses for its
  generateAccessToken handshake (NO cs-stream SSE token):
  `agentSessionRpcService.createApi` → `agentSessionTabRpcService.create`
  → `modelPredictRpcService.createAsyncPredictTask` (`chatType` stays
  `"t2t"` — image-ness rides `modelTypeIds:["IG"]` + the image model id)
  → `getAsyncPredictTask` polled ~5 s to SUCCEEDED (~40 s live;
  `textToImageMaxWaitTime` 120). Default model `qwen-image-3.0-pro`
  (fleet also exposes qwen-image-2.0 / wan2.6-t2i / qwen-image-edit —
  not curated). Size values are `W*H` ASTERISK strings (2688*1536 …
  1536*2688 + `auto` default); **n is NATIVE 1-6**; `prompt_extend`
  (default on) and `negative_prompt` exist upstream (negative_prompt is
  outside our images contract — documented, not mapped v1). The finished
  task embeds the upstream DashScope envelope in
  `debugInfo.response` (a JSON STRING — double-parse) with per-image
  URLs on `dashscope-463f.oss-accelerate.aliyuncs.com` — PUBLIC (24 h
  signed); the console's own `bailian-bmp-intl-prod` STS mirror 403s
  (dead-signed, never surfaced).

Built via `/delegate-tasks` (4 Flash builders on the start plan, specs
173-176 — both providers' image modules + barrel, hermetic suites,
registry/catalog, guides + coverage; no escalations, full-suite gate
green first try). What shipped:

- **`imageGeneration` on the existing `QwenWebProvider`** (t2i turns on
  the existing bridge, one fresh chat per image, ONE punish retry with
  forced re-harvest + new chat mirroring the chat lane's retry shape,
  best-effort chat delete): `n` sequential 1-4 (~25-30 s each, any
  failed turn fails the request — no partial padding), `size` snaps to
  the 7 ratios (omitted → `1:1`), `quality`/`output_format`/un-curated
  ids honest-400, `response_format` b64_json AND url both real (public
  CDN). Static `qwen-web/qwen-image` (providerModel
  `qwen-image-2.0-pro`, kind image).
- **`imageGeneration` on the existing `QwencloudWebProvider`** via a new
  private `consoleRpc` form-gateway helper (reusing getSecToken +
  resolveBaxia + requestAccessToken's envelope classification):
  session/tab/task/poll flow per the capture, `n` NATIVE 1-6, `size` →
  the five exact grids or `auto`, honest-400s as above, b64 downloads
  the dashscope original with NO cookie; url mode passes it through.
  Static `qwencloud-web/qwen-image-3.0-pro` (kind image).
- Registry: both statics + ai catalog `image-generation` capabilities +
  descriptions; "Image generation" sections in both guides + coverage
  report rows (§3c).
- Live evidence (all through the gateway): qwen-web b64 200/51 s (5.26
  MB PNG, visually verified), qwen-web n=2 + 1280x720→16:9 → TWO PNGs
  in 64 s; qwencloud-web b64 200/69 s (2.11 MB), native n=2 +
  2048x2048 → two PNGs in 43 s (one task); url mode on both (cdn +
  dashscope hosts); honest-400 matrix 7/7; chat regression clean on
  BOTH connectors (4.0 s / 2.0 s exact-text). 8 generations in ~6 min
  hit no throttle and no Baxia punish.
- Suite: 1769 passed / 106 skipped on the round's HEAD (+39 over
  1730/106). Follow-ups: image EDIT is a separate surface on both tiers
  (chat.qwen.ai `image_edit` chat_type; qwencloud `qwen-image-edit`
  model) — unwired by design this round; qwencloud's qwen-image-2.0 /
  wan2.6-t2i could be curated as additional statics if ever wanted;
  negative_prompt has no images-contract field (documented in the
  guide).

#### Phase 4 cheap batch round (2026-10-12) — image campaign R12 · five key-in-hand items, one build + four probes

The Phase 4 conditional round as a single cheap-batch session: one
build item (minimax-token-plan static) + four probes (NIM schnell
reprovision, OR `openai/*` 401 re-check + statics expansion, qwencloud
DashScope-native, grok-web url-mode). Verdicts first:

- **`minimax-token-plan` — GREEN, SHIPPED + LIVE-VERIFIED**: the
  Subscription Key re-verified on `/v1/image_generation` (200 +
  image), so the inherited `imageGeneration` became reachable via the
  new curated static `minimax-token-plan/image-01` (kind image, NO
  alias — `image-fast-mm` stays PAYG-only) + `image-generation`
  catalog capability. Hermetic: token-plan image suite (3 cases) +
  aggregator static/routing tests (2). Live through the gateway:
  200/17 s, 81,767 B JPEG decoded. **Billing sharpened**: the
  token-plan `remains` meter reads 0 usage / 99 % left on BOTH the
  5-hour and weekly windows after two image turns — image generation
  draws on neither plan window (PAYG-balance-side attribution,
  console-only).
- **NIM `flux.1-schnell` reprovision — RED**: 303 s hang → 504, empty
  body — unchanged from 2026-10-10. Control probe `flux.1-dev` green
  200/4.3 s on the same key/host the same minute, so it stays
  schnell-specific upstream. Watch item re-dated 2026-10-12 in the
  roadmap + NIM-GUIDE; nothing else changed.
- **OR `openai/*` image 401 — STILL RED (vendor-side)**:
  `openai/gpt-5-image-mini` on `/api/v1/images/generations` answers
  401 in 0.8 s — `{"error":{"message":"Incorrect API key provided:
  sk-proj-…8V8A. You c…","code":401,"metadata":{"provider_name":
  "OpenAI"}}` — OpenAI rejecting OpenRouter's INTERNAL `sk-proj-`
  credential (our `sk-or-v1-` key was accepted for auth). Envelope
  recorded verbatim in the roadmap + OPENROUTER-GUIDE troubleshooting.
- **OR statics expansion — GREEN, SHIPPED**: pool re-listed (59 ids
  live); candidates picked by cost tier — `bytedance-seed/
  seedream-5-0-flash` and `black-forest-labs/flux.2-klein-4b` — each
  verified with a REAL generation through the adapter's verbatim body
  (OpenAI-style `size` accepted upstream as-is) BEFORE curation:
  seedream 200/6.4 s JPEG $0.018, klein 200/3.9 s JPEG $0.014 (both
  bill as 4096 completion tokens per image, `usage.cost`
  authoritative). Statics + aggregator registry tests + guide pricing
  rows shipped; gateway round-trips green (200/8.4 s and 200/4.3 s
  incl. a 1280x720 size).
- **`qwencloud` DashScope-native — PROBE PARKED (the designed red-path
  outcome, with a green twist)**: host form RESOLVED — the sync native
  path rides the same per-key-type host the connector already routes
  to (`token-plan.maas.qwencloudapi.com/api/v1/services/aigc/
  multimodal-generation/generation`; the PAYG host rejects the sk-sp-
  key 401 InvalidApiKey). Layer separation observed cleanly: auth →
  entitlement → quota. `qwen-image-2.0-pro` → 403
  `AccessDenied.Unpurchased` (0.26 s — separate purchase needed);
  `wan2.7-image` (live on the token-plan /models) → PASSES
  entitlement, blocked only by the exhausted token-plan quota: 429
  `Throttling.AllocationQuota` "resets at 10-22 16:00:00 UTC". So the
  endpoint + key-type + body are GREEN; an implementation round is
  gated on the quota reset and should curate wan2.7-image(-pro).
  Findings pinned in spec #13 + the matrix row.
- **grok-web url-mode e2e — BLOCKED (environment), with a new pinned
  finding**: the image window has NOT reset — the first attempt ≥18 h
  after the 2026-10-11 exhaustion answered the flat rate-limit
  refusal in 4.8 s (fast-fail working), while CHAT on the same
  session answered 200/2.4 s concurrently — so the image window
  resets on a ~day scale, far beyond the earlier 35+ min lower bound.
  url-mode stays protocol-proven + hermetic only; the e2e re-check
  and any cadence measurement ride the next session after the window
  resets. Roadmap nuance + GROK-WEB-GUIDE rate-limit note updated.

Suite: full offline run on the round's HEAD (counts in the commit
message; +6 hermetic cases over 1769/106 → 1775/106). Docs: image roadmap
matrix/spec #13/triage rows/phase table/counts/open-questions,
coverage report (token-plan row + OR row + campaign row),
MINIMAX/OPENROUTER/NIM/GROK-WEB guides, this run log.

#### MiniMax Web image round (2026-10-12) — image campaign Phase 4 round 13 (spec #16) · NO-PREREQUISITES QUEUE EMPTY

The final no-prerequisites image round: discovery + wire of the
agent.minimax.io image mode, end-to-end in one session (health probe →
browser capture → node-side wire proof → delegate-tasks build → gateway
live verification).

- **Session health GREEN on open** (7.4 s chat round-trip, the 7-day-old
  token blob still valid, no renewal needed — the capture rounds kept it
  alive). Four browser-driven image turns + one full node-side turn, no
  throttling; image turns DO draw the Go-tier `general` window meter
  (~10–30 s per turn — unlike the PAYG token-plan key).
- **Discovery — the headline**: the composer's "Image Generation" button
  is COSMETIC. The message POST is byte-identical to a chat turn (no mode
  flag in body or query); a no-click plain prompt generates identically.
  The capability is an **agentic tool loop on the ordinary chat SSE**: the
  chat model (M3.1-Flash-Preview) infers image intent, discovers tools via
  the runtime-level `mcode-tools` CLI in its remote workspace, and calls
  `connector__matrix__generate_image` (`requests[]{prompt, aspect_ratio
  1:1|16:9|9:16|4:3|3:4|21:9, resolution 1K|2K|4K, output_file,
  input_urls (i2i)}`). Verified prompt steering: "two different images +
  16:9" → one batched call, 2× 2752×1536 in 48 s; "1:1 + 1K" → 1024×1024
  in 25 s.
- **The stable seam**: tool-result frames carry `success_items[].node_id`
  (3-level nested-JSON parse; the agent's own `get_asset_url` calls are
  NOT reliable — one turn skipped them), and the UI's own signed
  `GET /minimax-cloud/api/v1/drive/file/{node_id}/download-url` resolves
  each node to a pre-signed PUBLIC Aliyun OSS JPEG (~2 h expiry — node
  fetch 200 verified before any code was written).
- **Quirks pinned**: baked "Generated by MiniMax AI" watermark
  bottom-center on every render (≠ the PAYG lane); the agent REWRITES
  prompts and live-verified can SUBSTITUTE subjects (a mug prompt
  produced cats — count/aspect/resolution stayed exact); the upstream
  image model id is connector-hidden (the static id is our own naming);
  ~19–23k tokens/turn (the agent system prompt alone is ~16k input);
  45–57 s per gateway turn.
- **Build**: specs 177-180 (provider module / hermetic suite / registry /
  guide), 4 Flash builders via the phased delegate-tasks workflow, full
  suite green twice (script gate + own run). One builder judgment call:
  3840x2160 → 2K per the long-side ladder rule (the spec's example table
  row said 4K — the rule is the contract, the row was wrong).
- **Live-verified through the gateway**: b64 happy path 200/45.7 s
  (exactly 1024×1024); n=2 + 1280x720 → 200/56.6 s, TWO JPEGs both
  exactly 1376×768 (the 16:9 1K snap); url mode 200/38.5 s (pre-signed
  OSS verbatim); honest-400s for quality/size-3:2/n:5/output_format
  (~1 ms, pre-network) + 404 for a bogus id; chat regression clean
  (`minimax-m2.7-highspeed` 200/5.1 s "OK").
- **Rider: grok-web url-mode e2e CLOSED** — the day-scale image window
  reset by the afternoon: `response_format:url` 200/12.0 s → public
  imagine-public.x.ai URL, plain fetch 200/360 KB JPEG 960×960. The
  standing roadmap nuance is resolved.
- Suite: **1797/106** on the round's HEAD (+22 over 1775/106). Docs:
  image roadmap (spec #16 shipped-flip + matrix row + phase table +
  queue-EMPTY note + spec #10/#grok-web-row url-mode close-out),
  coverage report (row + §3c + snapshot), MINIMAX-WEB-GUIDE.md "Image
  Generation" section, this run log.

#### Grok image editing round (2026-10-13) — image-edit campaign E1 (Phase 5, Part C) — first edit round

The edit campaign opens as the generation campaign's mirror round: the
gateway's provider-agnostic `POST /v1/images/edits` surface gains its first
campaign-built provider hook. Built via `/delegate-tasks` (3 Flash builders
on specs 181-183, typecheck + full-suite gate green, own gate re-run
1826/106).

- **`imageEdit` on `GrokProvider`** — upstream `POST /v1/images/edits`,
  same key/base/model as generation. Gateway `image` string → upstream
  single `image`; array → `images[]` (array form kept at any length ≥1);
  bare base64 auto-wrapped with magic-byte mime sniffing
  (png/jpeg/gif/webp, png fallback); `data:`/`http(s)://` pass through;
  `file-`-prefixed strings → honest 400 (Files API non-goal); mask and
  quality → honest 400s; size translation REUSED from generation via the
  surface-worded `translateGrokImageSize` param; response mapping shared
  (`mapGrokImagesResponse` extraction — generation behavior byte-identical,
  its suite green untouched). `grok` catalog gains `image-edit`.
- **Live-found and fixed mid-round — the headline**: the roadmap's
  researched contract (string `image` with data-URL) is WRONG upstream —
  references ride as **ImageUrl objects `{url, type: "image_url"}`**; a
  plain string 422s `expected struct ImageUrl` (both single and `images[]`
  forms). Provider + tests live-corrected in the round (the R1
  live-corrects-research precedent).
- **Live-verified through the gateway** (2026-10-13, our key): (a) two
  1024×1024 base generations; (b) single-ref edit 200/9.1s with the
  instructed change confirmed in the output pixels (red scarf → navy
  pom-pom beanie, scarf gone — vision-checked, not just byte-diffed);
  (c) two-ref `<IMAGE_0>`/`<IMAGE_1>` composite 200/10.9s (cat from ref 0
  placed into ref 1's desk/mug scene — both references honored by
  position); (d) mask 400 envelope verbatim; (e) url mode → public
  `imgen.x.ai` URL, plain fetch 200/226KB JPEG; generation regression
  green (1728×1152 translation, quality + malformed-size 400s).
- **Pinned facts**: reference cap **5** (upstream 400 "This model supports
  at most 5 input image(s), but 6 were provided." — gateway honest-400s
  >5 pre-flight); edit pricing = **generation + $0.03 first reference,
  +$0.01 per additional** (1k $0.07 / 1.5k $0.08 / 2k $0.09; 2 refs $0.08,
  3 refs $0.09 — exactly linear); ~8-11s per edit; `created` synthesized;
  multi-MB bodies hit the generic gateway body-size 500 before the
  ref-count guard (keep bodies modest — documented).

#### MiniMax subject_reference editing round (2026-10-13) — image-edit campaign E2 (Phase 5, Part C)

The campaign's second round, on the E1 footprint: step-0 pinned the
reference-input dialect with live probes BEFORE any design, then the build
via `/delegate-tasks` (2 Flash builders on specs 184-185 — provider+tests
in one spec, E1-181 shape; typecheck + full-suite gate green, own gate
re-run 1854/106).

- **Step-0 verdict (the round's gating question)**: `subject_reference[]
  .image_file` accepts a **data-URL directly** — the simplest path (a), no
  upload API needed. Probes: data-URL 200 + real i2i (vision-verified
  identity); **raw base64 is URL-parsed and rejected** (in-band `1000
  "disallowed image url: localhost or private address not allowed"`) →
  adapter wrapping of gateway b64 is mandatory; **exactly one reference**
  upstream (in-band `2013 "invalid params, image_reference must be one"` —
  the upstream error names the field `image_reference`, not
  `subject_reference`); reference bytes are decoded + validated (`2013
  "the image format is not supported"` on junk).
- **`imageEdit` on `MinimaxProvider`** — upstream is the SAME
  `/v1/image_generation` endpoint + one `{type: 'character', image_file}`
  reference. Bare base64 → sniffed data-URL; `data:`/`http(s)://`
  passthrough; `file-` strings, blank refs, empty arrays, >1 refs, mask,
  quality → honest 400s (>1 names upstream's own limit verbatim); n /
  response_format / aspect_ratio / output_format follow generation
  semantics; the fetch+envelope tail is shared with generation
  (`exchangeMinimaxImage` extraction — generation behavior byte-identical,
  its suite green untouched). `minimax` + `minimax-token-plan` catalogs
  gain `image-edit`; the twin inherits the method with zero code changes.
- **Live-verified through the gateway** (2026-10-13): generation
  regression 200/17.5s; b64 edit 200/22.2s with **identity preservation
  vision-verified** (same tabby — eyes/nose/forehead-M/blue scarf carried —
  scene moved armchair → autumn bench); url mode 200/20.0s + public OSS
  fetch 200; **token-plan twin round-trip 200/22.4s** (Subscription Key
  accepted on the edit lane; astronaut-helmet edit, identity carried);
  two-ref / mask / quality 400 envelopes verbatim. Fidelity note
  (vision-found): facial identity + coloring carry strongly, **coat
  texture can drift** (long-haired reference → medium-haired output) —
  documented in the guide.
- **Pinned facts**: edits bill on generation's single line item
  (**$0.0035/image**, pricing page has no i2i breakout; attribution
  console-only); ~20-22s per edit; `created` synthesized; edit url-mode
  URLs are the same publicly-fetchable 24h OSS URLs as generation.
- **E7 riders rode this round**: (a) **nim Kontext PRESENT** —
  `flux.1-kontext-dev` hosted on the same
  `ai.api.nvidia.com/v1/genai/black-forest-labs/` lane as our flux
  statics (path-probe 401-behind-auth vs misspelling 404; build.nvidia
  documents `prompt` + `image` + `aspect_ratio: "match_input_image"` +
  `steps`/`cfg_scale`/`seed`) — a future cheap round on the shipped
  connector; (b) **minimax-web agentic i2i WIRED upstream** — one live
  capture through the agent chat: its `connector__matrix__generate_image`
  tool takes **`input_urls`** for i2i, the agent itself downloaded +
  re-uploaded our public OSS reference (its server can't fetch arbitrary
  URLs) and delivered an edited 2752×1536 asset via a `<deliver-assets>`
  workspace path (a different delivery lane than the t2i drive flow) —
  future round = steer `input_urls` + capture the asset lane; nothing
  wired this round.

#### Gemini reference-block editing round (2026-10-13) — image-edit campaign E3 (Phase 5, Part C)

The campaign's third round, on the E1/E2 footprint: step-0 pinned the
edit wire with live probes BEFORE any design (shape → caps → roundtrip),
then the build via `/delegate-tasks` (2 Flash builders on specs 186-187 —
provider+suite in one spec, routing in the other; typecheck + full-suite
gate green, own gate re-run 1891/106).

- **Step-0 verdict (the round's gating questions)**: (a) the edit request
  is the SAME `POST /v1beta/interactions` body as generation with `input`
  = `[text block, …inline image blocks {type:'image', mime_type, data}]` —
  block order is tolerant but text-first is what we ship; (b) **there is
  NO enforced reference-count cap**: with real JPEG references, 30 refs
  returned 200 on BOTH nano-banana-2.1 and flash-lite (usage billed
  exactly n × 1120 image input tokens) — the doc-sourced per-model
  object/character numbers are semantic guidance, NOT request validation,
  so the adapter deliberately enforces no cap (divergence from
  grok-5/minimax-1, disclosed in the guide); (c) the caps-looking 400s
  from the first probe round were the **content-recitation lane** — a
  1×1 transparent PNG tripped `copyright/recitation` at ONE ref (misleading
  wording, not count-related; the interactions error envelope carries a
  long sentence in `code` alongside a short `message`).
- **`imageEdit` on `GeminiProvider`** — guard order credential → quality
  → mask → response_format url → output_format → n → size (surface
  `'editing'` wording) → flash-lite 2K pre-empt → reference normalization;
  bare base64 sniffed to a mime (magic-byte table), `data:` URLs unwrap
  (declared mime wins), **http(s):// and `file:` are honest 400s** — the
  Interactions input is inline-only (no URL form, unlike grok/minimax);
  the fetch+envelope tail is shared with generation
  (`exchangeGeminiImage` extraction with a `generation|editing`
  operation discriminator — generation behavior byte-identical, its suite
  green untouched). `gemini` catalog gains `image-edit`; routing proven on
  the trio static + `image-fast-gm` alias + pro multi-ref passthrough.
- **Live-verified through the gateway** (2026-10-13): generation
  regression 200/19.6s; **1-ref edit 200/22.9s vision-verified** (same
  tabby + blue scarf identity carried; scene chair → red surfboard on a
  wave); **2-ref blend 200/23.3s vision-verified** (cat identity from
  ref 1 + autumn-forest watercolor style from ref 2, both references
  honored); **`gemini-3-pro-image` edit 200/25.4s vision-verified**
  (pilot-cap cockpit scene — Pro behaves identically, latency ~+10% at
  1 ref, same JPEG output); mask / quality / response_format url /
  http(s)-URL-reference 400 envelopes verbatim.
- **Live-found + fixed (gateway)**: Fastify's **default 1MiB body limit
  500'd any multi-MB edit body** pre-provider ("Request body is too
  large" in 6ms — a 2-ref edit is ~1.8MB of base64; grok's 5-ref lane
  would trip it too). `buildServer` now sets `bodyLimit: 50MB`; hermetic
  pin added (7 × ~890KB references must reach the provider).
- **Pinned facts**: edit pricing = generation PLUS each reference's
  input tokens (1K ref = 1120 input tokens; blend usage observed 2240
  img-in + 1120 img-out + 334 thought); thinking bills by default on
  edits; ~20-23s per 1-2-ref edit at 1K, ~47s at 30 refs; `created`
  synthesized; degenerate references (tiny/blank images) can trip the
  recitation 400 — retry with real image content, never a count problem.
- **Rider (chatgpt-web)**: the session credential file is present but
  STALE (mtime Oct 6, older than the known-expired 403 of Oct 9) — one
  cheap round-trip through the gateway 403'd with the cf_clearance/abuse
  guidance. **Auth still pending user sign-in** (`npm run
  auth:chatgpt-web`); not attempted here per the round's rider contract.

#### openai-compatible Kontext editing round (2026-10-13) — image-edit campaign E5 (Phase 5, Part C) — hermetic tier + the nim half re-verdicted

The campaign's fifth round, planned as two halves (compat Kontext + nim
hosted Kontext); step 0 re-shaped it: the **nim half parked
NOT-WIREABLE at the live probe**, the **compat half shipped at the
hermetic tier** (no preset key in `.env` — the R6 pattern; fixtures
carry the round, live-pending markers for the queued preset-key round).
Build via `/delegate-tasks` (4 Flash builders on specs 188-191 — impl →
tests/catalog/routing; typecheck + full-suite gate green, own gate
re-run 1930/106).

- **Step-0 verdicts FIRST**: (a) nim's hosted `flux.1-kontext-dev` is a
  **Preview NIM restricted to 3 predefined example images** — only
  `image: "data:image/png;example_id,0|1|2"` answers 200 (the artifacts
  envelope); bare b64 → 422 "Image has been provided in the invalid
  form", data-URL b64 → 422 "Expected: example_id, got: base64",
  https URL → 422 invalid form, `example_id,3` → 422 "expected value
  0, 1, 2"; NO siblings hosted (kontext-pro/max/1.1/2 all 404);
  `image` schema-required (no t2i lane). A caller-image gateway edit
  can never ride it — nothing ships on nim (the E7 rider row
  re-verdicted). (b) compat tier hermetic. (c) doc sweep: **siliconflow**
  has NO `/images/edits` route (their published OpenAPI spec pinned
  verbatim) — edits ride `/v1/images/generations` with per-model image
  fields; **together** surprised (Kontext via `image_url` on the same
  route — wired, no static); **novita** N/A (no image-input on the
  OpenAI-compat lane).
- **Shipped**: `imageEdit` on `OpenAICompatibleProvider` with a new
  `OPENAI_COMPATIBLE_IMAGE_EDIT_DIALECTS` table — siliconflow (`image`
  on Kontext-dev REQUIRED → edit-only generation guard; `input_image`
  on Kontext-max/pro; `image` on un-curated Qwen-Image-Edit;
  upload_image = **base64 data-URL** with magic-byte sniffing, http(s)
  honest-400 inline-only; `size` honest-400 — the edit schema has no
  size knob, edits match the reference dims; n = sequential loop cap 4;
  URL-only upstream → b64 download with UA) and together (`image_url`;
  https documented, bare-b64 data-URL wrap = grok precedent
  **live-pending**; size WxH → width/height, omitted → omitted; n
  native 1-4; their own url|base64 enum). quality/mask 400 everywhere;
  exactly-1 reference (Kontext is single-image in-context editing on
  both hosts); custom/self-hosted endpoints get NO edit passthrough
  (honest 400). One static curated:
  `openai-compatible:siliconflow/black-forest-labs/FLUX.1-Kontext-dev`
  (kind image). Catalog: bare row + per-endpoint descriptors gain
  `image-edit` gated on the dialect table. The shared generations POST
  + b64-download helpers gained an operation discriminator — generation
  behavior byte-identical (untouched generation tests the regression
  gate).
- **Hermetic evidence**: 39 new tests (33-case edit matrix + sniffing
  it.eachs + edit-only guard + dialect-table pin + siliconflow statics
  pin + aggregator routing through a config-file endpoint registry);
  1930/106 on the working tree, typecheck green.
- **Riders**: flux.1-dev generation regression GREEN through the probe
  (768×768 base image, 200/SUCCESS); **schnell STILL hard-down** (300s
  undici headers timeout, the R5/R12 wall unchanged); together FLUX.2
  `reference_images` multi-image editing recorded as an E6-adjacent
  candidate.

#### OpenRouter input_references editing round (2026-10-13) — image-edit campaign E6 (Phase 5, Part C) — final campaign round

The campaign's last planned round, designed probe-first (the roadmap
carried OR edit support as "unverified"). Step 0 resolved it GREEN on
both halves and the build shipped same-session; build via
`/delegate-tasks` (3 Flash builders on specs 192-194 — provider / tests
/ catalog+routing; full-suite + typecheck gate green, own gate re-run
1951/106).

- **Step-0 verdict FIRST — GREEN**: (a) docs — `input_references` is
  documented on the SAME `POST /api/v1/images` generations route (no
  `/images/edits` upstream): an array of
  `{"type":"image_url","image_url":{"url": <base64 data-URL | http(s)
  URL>}}`; `GET /api/v1/images/models` lists **59 image ids**, most
  carrying a per-model `supported_parameters.input_references` range
  (klein 0-4, nano-banana-2.1 0-14, seedream-flash 0-14, gpt-image
  0-16, hy-image-v3.5-preview 0-20, grok-imagine-2.0 0-3…), with
  per-endpoint pricing at `/images/models/{id}/endpoints`
  (megapixel/token units, `allowed_passthrough_parameters`). (b) LIVE —
  klein 1-ref data-URL edit 200/8.1s $0.015 + 2-ref 200/4.1s $0.016,
  both VISION-VERIFIED (circle→square; triangle-stacked-on-circle).
- **Shipped**: `imageEdit` on `OpenrouterProvider` — the generation
  body literal extracted into a shared `createOpenrouterImagesBody`
  (generation byte-identical, untouched generation tests the regression
  gate), edits append `input_references`; gateway `image` (base64
  string|array) maps 1:1 in order with bare b64 **sniffed+wrapped into
  data-URLs** (live-pinned: upstream 400s bare b64 — "Unsupported image
  URL scheme. … requires base64 data URLs or HTTP/HTTPS URLs."), while
  `data:`/`http(s)://` strings pass verbatim; new exported
  `OPENROUTER_IMAGE_EDIT_MAX_REFERENCES` table pre-400s over-cap for
  the three curated statics naming the pinned limit, un-curated ids
  pass through to OR's own honest routing-funnel 400 (live-pinned
  verbatim: "input_references: must have between 0 and 4 items",
  failed_routing_step "Filter by Image Capabilities"); mask and
  `response_format:'url'` honest-400s (campaign pattern); response
  mapping = generation's (`created` synthesized — upstream sends
  literal 0; `media_type` + the NEW `usage` block ignored by the
  mapper). Catalog: openrouter row gains `image-edit` + a disclosure
  sentence. No new statics (edits ride the existing three image ids).
- **Hermetic evidence**: 21 new tests (16-case provider matrix —
  dialect construction, sniffing it.cases, verbatim data:/http(s)
  passthrough, body-parity params, all five honest-400s, un-curated
  no-pre-400 pass-through, envelope mapping incl. created-0 override,
  generation-body regression pin; catalog capabilities equality;
  aggregator edit-routing case) — 1951/106 on the working tree,
  typecheck green.
- **Live evidence (through the gateway, dev key)**: klein t2i gen
  200/4.3s (base image) → 1-ref edit 200/6.2s VISION-VERIFIED (red
  circle removed, green square drawn, background preserved) → 2-ref
  edit 200/7.0s VISION-VERIFIED (both references honored, stacked as
  prompted) → mask 400 + 5-ref 400 ("at most 4") + response_format:url
  400, all verbatim adapter messages; seedream-5-0-flash gen
  regression 200/8.9s. **nano-banana-2.1 gen 429 VENDOR-SIDE** —
  Google AI Studio daily quota through OR ("You exceeded your current
  quota… rate-limits"), surfaced via the existing generation error
  lane; NOT an E6 regression (the shared body builder is proven green
  by klein + seedream, the other two curated statics).
- **Pricing pinned** (edit lane `usage` block, klein): references bill
  as prompt_tokens at **$0 prompt cost** (observed 246 for 1 ref, 8192
  = 2×4096 for 2 — counts vary per model), the output image bills via
  `completion_tokens_details.image_tokens` (4096/image) → $0.015-0.016
  per edit (list $0.014/MP); `usage.cost` authoritative; gateway
  responses carry b64 only (cost documented in the guide, not
  surfaced).
- **Rider re-checked**: `openai/*` image ids STILL 401 vendor-side
  (OpenRouter's own sk-proj key — "Incorrect API key provided:
  sk-proj-…"); unchanged standing issue, not fixable here.
- **Campaign bookkeeping**: with E6 closed the edit campaign's
  RUNNABLE set is COMPLETE (E4 hunyuan parked key-side, E6 was the last
  queued runnable round; remaining live items are the E5 compat
  preset-key round and hunyuan's rerun — both user-side unblocks).

#### Hunyuan reference-conditioned editing round (2026-10-24) — image-edit campaign E4 (Phase 5, Part C) — the parked round closed, both lanes

The round parked 2026-10-13 at its gate probe (key-side 401 401002 on
all TokenHub surfaces); the controller re-validated the rotated key
2026-10-24 (/models 200 with 87 ids + hy4-preview chat 200) and the
round reran from step 0 unchanged, on the E1/E2/E3 footprint.

- **Step-0 probes (7 draws, ~$0.19, all 1024×1024)**: gate GREEN (87
  ids, `hy-image-v3.5-preview` now listed live alongside v3 — NEW this
  round); **v3 edit lane** — the shipped `/v3-generation` body + an
  `images` array, **raw base64 accepted directly** (no data-URL wrap),
  200/13.5s, envelope identical to generation (`revised_prompt` echo +
  `tokenhub_usage` 20,000), vision-verified identity-preserving i2i
  (blue-circle subject kept, red party hat added); ref ceiling
  live-pinned at both boundary values — 3 refs 200/14.8s (same 20,000
  tokens: **refs are free**), 4 refs 400
  `"image count should be less than 3"` (the upstream message is
  loosely worded — 3 works); **v3.5 triage GREEN on 5/5** —
  `/v35-generation` chat-protocol (messages with parts), refs as
  `image_url` entries where **raw b64 AND data: URLs both 200'd**,
  edit 200/8.7s + generation 200/8.4s + output_format:'jpeg' tolerated
  200 (PNG returned, accepted-and-ignored like v3); response is a
  single SSE-chunk-shaped JSON (`object:"image.chat.completion.chunk"`,
  `round:0`) with the final image at `choices[0].delta.image.url` and
  an `assembled_history` agentic transcript (reasoning + internal
  `generate` tool + recaption + intermediate tool image) — the lane is
  agentic for BOTH edit and generation; 15,000 tokens flat ($0.024,
  cheaper than v3's $0.032) and ~8-10s (faster than v3's ~13-15s).
- **Live-found quirks pinned**: the v3.5 final COS URLs are
  **single-use-ish** — a re-fetch minutes after the first download
  403s `SignatureDoesNotMatch` while a v3 URL from the same session
  stayed fetchable (the adapter downloads inline in the same call, so
  clients never see this); the v3.5 upstream model echo drifts across
  internal builds (`HY-Image-3.5-Preview-4090-Tob-v1.1`/`v1.2` within
  one session); the v3.5 moderation channel is expected to share v3's
  in-band HTTP-200 `error` envelope (same gateway family, handled
  identically + an image-less agentic answer surfaces as an honest
  no-image error).
- **Shipped**: `imageEdit` on `HunyuanProvider` dispatching on
  `providerModel` — v3 lane = same endpoint + `images[]` (≤3
  pre-400'd, empty/blank/malformed-data-URL honest 400s), v3.5 lane =
  chat-protocol body with text part first + `image_url` parts (≤20
  pre-400'd); ONE reference dialect for both lanes (raw b64 verbatim,
  `data:` unwrapped to the raw payload, http(s) verbatim);
  `exchangeV3Image`/`exchangeV35Image` shared by generation and
  editing (generation behavior byte-identical, its suite green
  untouched); per-lane honest-400 wording (v3.5 names its own size
  rules 256–8192 ≤16.7M px — 4K legal, validated + passed through);
  v3.5 gains GENERATION too (text-part body on the same dispatch);
  static `hunyuan/hy-image-v3.5-preview` (kind image) + `image-edit`
  catalog capability + aggregator routing (both statics).
- **Tests**: 26 new — 24-case hermetic suite across both lanes (body
  shapes, dialect matrix, ref-count/dialect honest-400s, v3.5 size
  ladder incl. 4096×4096 legal + 8192² over-cap + 256 under-min,
  in-band 200 envelopes with editing wording, image-less agentic
  answer, upstream + download failures, credential gate), aggregator
  edit-routing for both statics, catalog capability row; plus TWO
  `MIAW_INTEGRATION` edit cases (v3 base64 ref, v3.5 data-URL ref —
  self-contained 512×512 subject PNG). Suite 2008/111 (baseline
  1982/109).
- **Live evidence**: `MIAW_INTEGRATION=1` hunyuan 4/4 (chat regression
  10.2s + identity 9.1s + both edit cases 11.1s/10.9s, aggregator
  path); gateway round-trips 200 on both statics (v3.5 9.2s/248KB PNG,
  v3 with `revised_prompt` echo/3.15MB PNG), mask/4-ref/url honest-400s
  verbatim; `/v1/ai/providers` shows `image-edit` (needed the known
  ai-dist rebuild + dev restart); playground lists the new static
  (Tencent family, image classification) and the card Test action
  green ("✓ works · 2.5 s").
- **Playground note (pre-existing, not E4's)**: the comparison Run
  box routes every selected model through the chat surface
  (`/v1/ai/generate`) — image models (hunyuan's and every other
  connector's) 400 there by design with the vendor's model-not-exist
  body; image calls are served by the REST images surface. Same class
  as grok/minimax/gemini image statics — recorded, no action.
- **Campaign bookkeeping**: with E4 closed the edit campaign is FULLY
  drained except the E5 compat preset-key live round (user-side);
  E1-E7 all terminal.

#### QwenCloud image generation + reference editing round (2026-10-24) — image roadmap spec #13 reopened on a PAYG premise

The Phase 4 park dissolved from under itself: the Token Plan LAPSED at
the 2026-10-22 reset (no renewal), and a PAYG `sk-ws-…` key turned out
to serve the FULL image family on the DashScope-native multimodal
endpoint — generation AND reference editing, wired + live-verified
end-to-end in one session.

- **Endpoint**: `maas.qwencloudapi.com/api/v1/services/aigc/
  multimodal-generation/generation` (the PAYG host this key-type routes
  to — the layer separation the parked probe pinned held: auth →
  entitlement → quota, all green on PAYG for the image family).
- **Statics curated**: `qwen-image-3.0-pro`, `wan2.7-image`,
  `z-image-turbo` (kind image). **Reference editing** rides the same
  endpoint as `{image}` content items (multimodal input array) —
  mask honest-400 (no mask lane upstream). **Edit surface now on 10
  connectors.**
- **Live quirks pinned**: `n` maps to choices-per-image (one call can
  return multiple choices); z-family snaps sizes; output URLs carry no
  ACAO → b64 default, url honest; vision-verified round-trips through
  the gateway.
- **Companion maintenance**: the token-plan lapse rider — `sk-sp-`
  routing + local translation stay code-supported but unexercised (no
  live key since the lapse); catalog row + QWENCLOUD-GUIDE + keys doc
  updated to the PAYG premise.
- Commits 80ee368 (feat) / 80d610e (tests) / ae8daa2 (docs); suite
  2033/112 on the round's HEAD.

#### MiniMax-web input_urls editing round (2026-10-26) — image-edit campaign E7 follow-up (Phase 5, Part C) — the E2-era rider's future round

The queued E7 follow-up ("steer input_urls + capture the deliver-assets
asset lane"), drained in one session on the still-valid `.minimax-web-token.env`
pair — the E2 rider's upstream observation fully productized.

- **Step-0 captures** (4 agentic turns, evidence shapes hermetic-pinned):
  one t2i reference + three i2i turns (single internal ref, chained
  16:9-steered edit, 2-ref external composite). Pins: the edit rides the
  SAME `connector__matrix__generate_image` tool — invoked via the agent's
  bash tool (`mcode-tools connector call … --args-file`), result frames
  keep the `success_items[].node_id` envelope, so the t2i extraction seam
  + drive download-url lane serve edits UNCHANGED (`<deliver-assets>`
  `commit-id-<node_id>` is a redundant secondary confirmation, not a new
  lane). The tool schema itself surfaced on the wire: `input_urls`
  string[] NO maxItems, aspect/resolution enums identical to t2i.
- **input_urls semantics (the round's core unknown)**: the tool's SERVICE
  reads the URLs — MiniMax-internal (Mavis pre-signed OSS) verbatim;
  arbitrary external URLs fail per-request ("input_urls could not be read
  or decoded" + `failed_items[]`) and the agent bridges them
  autonomously (curl → `mcode-tools upload-temp_url` → retry with the
  `temp_url`, 1 h expiry) — captured live, now steered explicitly in the
  connector's preamble for non-internal references. Multi-ref 2/2
  live-proven (cat from one URL + GitHub octocat from the other, both
  vision-confirmed in one composite). b64/data: → honest 400 (no
  gateway-side upload lane; a prompt-carried data-URL would need ~150k
  tokens of model-emitted tool args vs the ~20k free window).
- **Shipped**: `imageEdit` on `MinimaxWebProvider` — the generation turn
  loop extracted into a shared `runImageTurn` (generation behavior
  byte-identical, its tests the regression gate), an edit steering
  preamble (`createMinimaxWebImageEditPrompt` — internal fast path /
  external bridge clause / multi-ref forms) + `isMinimaxWebInternalImageUrl`
  predicate; guards: mask, quality, output_format honest-400s, n 1-4,
  refs 1-4 public http(s) URLs. Catalog: `image-edit` capability on
  minimax-web. No new statics (edits ride image-01).
- **Live quirks pinned**: size steering WINS over the reference's own
  aspect (1:1 ref + 16:9 steer → 1376×768); edits CHAIN (edit-of-edit);
  edit renders UNWATERMARKED (3/3 vision checks — unlike t2i's baked
  stamp); container upstream-decided per render (JPEG and PNG both
  observed — the t2i "always JPEG" premise softened fleet-wide, guard
  messages corrected); ~65-80 s/turn, ~26k Go-window tokens.
- **Live evidence (through the gateway, dev key)**: edit 200/65.9 s
  url-mode → pre-signed OSS verbatim; identity VISION-VERIFIED (blue
  bowtie → golden bell collar, same cat); data-URL + mask honest-400s
  through the route with the adapter messages.
- **Hermetic evidence**: 11 new tests (3 preamble forms, internal-URL
  predicate, the failed-call→re-upload-retry wire shape — failed
  `input_urls` results skipped, only the retry's node id resolves —
  multi-ref passthrough, url-mode, 11-case guard matrix, credential
  gate) + catalog capability pin; suite 2101/121 on the round's tree.
- **Bookkeeping**: edit surface now on **11 connectors** (openai,
  openai-subscription, grok, minimax + twin, gemini, hunyuan,
  openai-compatible, openrouter, qwencloud, minimax-web); image roadmap
  spec #16 edit lane + E7 matrix/E7 rows flipped; coverage §0 Open row
  CLOSED; MINIMAX-WEB-GUIDE.md "Image Editing" section; MIAW_INTEGRATION
  generate→edit chain case added.

#### cohere round (2026-10-26)

Part B §15, branch `feat/cohere-connector` — the last first-party lab
connector, **hermetic-first** (no `COHERE_API_KEY` in `.env` at round
time; the queue note's contingency). Thin `CohereProvider` cloned from
the mistral lineage on the OpenAI-compat Chat lane
(`api.cohere.com/compatibility/v1`): `max_tokens` body, real SSE with
`stream_options.include_usage` from the first call, deferred closing
chunk, verbatim upstream errors, block-array content defense (mistral
thinking-shape), tools forwarded both surfaces (supportsTools
docs-derived, live round-trip pending). **Live-pinned without a key
(bogus/no-auth probes 2026-10-26):** bad key answers 401 with Cohere's
own `{"id":"<uuid>","message":"Incorrect API key provided: ***…robe.
You can find your API key at https://dashboard.cohere.com/api-keys."}`
envelope on BOTH `/models` and `/chat/completions` (key masked
mid-string upstream); no-auth variant `{"id":"…","message":"no api key
supplied"}`; advisory `x-api-warning` (API version) header on responses.
**Docs-derived (pin on first funded key):** curated trio
`command-a-plus-05-2026` / `command-a-03-2025` /
`command-a-reasoning-08-2025` (the dated A+ spelling is what
docs.cohere.com lists — not the bare `command-a-plus` this roadmap
sketched), the authed `/models` listing, usage-chunk position, identity
self-report, tool round-trips. Full standard footprint: credentials +
aggregator allowlist filter + barrel, ai catalog (`defaultEnabled:
false` + `ENABLE_COHERE_PROVIDER`, opt-out in server env — the queue
note's `defaultEnabled: true` would have made the flag
un-disableable), server env + `MIAW_INTEGRATION=1` case (gated on the
key), playground (pink `#ec8ee0` band, hand-drawn open-C mark — no
Cohere icon in Simple Icons, month-year humanize rule so `-05-2026`
drops whole), CLI setup flow, `.env.example` + CLAUDE.md, COHERE-GUIDE
+ vitepress. Rider: `npm run typecheck` was red on main since 3bcd05b
(both-billing ternary re-called `providerBilling`), fixed by hoisting
the const. Suite **2089 passed / 121 integration-skipped** on the
round's HEAD; hermetic cohere suite 22/22. **Open:** funded-key live
pass (see §15 rider).

#### inference-host preset pack round (2026-10-26)

Intake queue row 3 — closing the 2026-10-25 queue (all three rows now
shipped). Presets + docs only, **never keys** (the together/siliconflow/
novita key lanes stay CLOSED-BY-CHOICE, 2026-10-24; hermetic-verification
only, same shape as the 2026-10-10 images round). **Rider checked
first:** no `COHERE_API_KEY` in `.env` — the §15 funded-key rider stays
open.

- **Added 4 presets** (each: base URL + key env + signup URL + 2–3
  curated ids verified against the host's PUBLIC catalog/docs):
  `sambanova` (`api.sambanova.ai/v1`, `SAMBANOVA_API_KEY` — curated
  `DeepSeek-V3.1` / `Meta-Llama-3.3-70B-Instruct` / `gpt-oss-120b`, all
  production ids confirmed by the host's PUBLIC `/models`; free tier
  ended Aug 2026 — pay-as-you-go credits), `nebius`
  (`api.tokenfactory.nebius.com/v1`, `NEBIUS_API_KEY` — AI Studio
  rebranded **Token Factory**, so the old `api.studio.nebius.*` hosts
  are superseded; curated `deepseek-ai/DeepSeek-V4-Pro` /
  `moonshotai/Kimi-K3` / `MiniMaxAI/MiniMax-M3`; $1 trial credit 30
  days, card required), `baseten` (`inference.baseten.co/v1`,
  `BASETEN_API_KEY` — org-prefixed slugs `zai-org/GLM-5.3` /
  `deepseek-ai/DeepSeek-V4-Pro` / `moonshotai/Kimi-K3`, each pinned on
  a first-party docs page since the models table renders empty in
  markdown and `/models` 401s unauthenticated; signup credits), and
  `hyperbolic` (`api.hyperbolic.ai/inference/v1`, `HYPERBOLIC_API_KEY` —
  **api.hyperbolic.xyz was decommissioned 2026-06-02**, the
  `/inference/v1` path is the current surface; lowercase un-prefixed
  ids `glm-5.3` / `kimi-k3` / `deepseek-v4.1-flash` from the
  2026-10-21 models table; prepaid — inference needs a $5+ deposit).
- **Re-verified all 8 existing presets** (novita/deepinfra/chutes via
  their public `/models`, fetched live; groq/cerebras/together/
  fireworks/siliconflow via first-party docs): exactly ONE stale id —
  deepinfra `moonshotai/Kimi-K3` left the catalog → swapped to
  `moonshotai/Kimi-K2.6` (the only Kimi on-host). Everything else
  still serves; no newer flagships missing (novita's `kimi-k3.1-pro`
  and fireworks' `deepseek-v4p1-flash-1017` exist but the still-served
  curations stand — minimal churn). Notes corrected: together "$1
  signup credit" → **no free trial, prepaid min $15**; cerebras $5
  promo credit pinned to 30-day expiry after adding a payment method.
- **Docs**: guide preset table 8 → 12 rows + a "Free tiers &
  self-serve (2026-10-26)" subsection (groq free tier / cerebras-nebius-
  novita-baseten credits / prepaid-only hosts) + casing-paragraph
  extension (GLM-5.3 org-prefixed on five hosts, bare on hyperbolic);
  coverage Group E 8 → 12 with counts (~126 curated ids / 35 preset
  statics); roadmap rows 3 + 9 + current-state; `.env.example` host
  list.
- **Hermetic tests**: preset list 8 → 12, casing pins for the new
  hosts (baseten `zai-org/GLM-5.3` vs hyperbolic `glm-5.3`, sambanova
  un-namespaced, nebius `MiniMaxAI/` capital-org), a per-pack-host
  resolution test (base URL + key env + curated statics resolve from a
  preset-named config entry; no `imageModels` key — none documents an
  image lane), image-surface false-list extended to the four.

#### audio campaign Phase 0 — gateway surface + openai reference round (2026-10-26)

The campaign's first code round (`docs/AUDIO-ROADMAP.md` spec #1, the
requirement source). Branch `feat/audio-phase-0`, 4 per-package commits,
hermetic suite 2120/2120 green before the live round.

- **Gateway surface**: `POST /v1/audio/speech` answers **raw audio bytes**
  with the upstream content-type (roadmap decision #4 — the content-type
  header commits only AFTER the provider call, so pre-flight failures keep
  the JSON error envelope; the Fastify 5.9 error-path lesson applied); `POST
  /v1/audio/transcriptions` parses multipart via `@fastify/multipart`
  (the round's only infra add — 25MB file cap → honest 413
  `file_too_large`, one file part enforced, order-independent field
  parsing, gateway auth before the body is parsed); `POST
  /v1/audio/translations` = deliberate non-goal, honest 400 naming the
  transcriptions route.
- **Plumbing**: `ProviderAdapter.speechGeneration`/`speechTranscription`
  (structural, no new booleans — decision #2); aggregator dispatch +
  campaign DEFAULT_* constants (`openai/gpt-4o-mini-tts` / voice `alloy` /
  `mp3`; `whisper-1` / `json`); `AiCapability` + PROVIDER_CATALOG openai
  entry gain `speech-generation`/`speech-transcription`; `kind:'audio'`
  flows ModelDefinition → ModelInfo → playground third kind chip;
  zai-web sidecar hides the inherited OpenAI audio methods (the imageEdit
  precedent).
- **openai implementation**: near-passthrough both directions — TTS JSON
  body + `arrayBuffer()` bytes out; ASR multipart re-wrap (FormData +
  Blob), `text`/`srt`/`vtt` wrapped as `{text}`; `instructions`
  honest-400s off gpt-4o-mini-tts BEFORE the wire (upstream confirms the
  13-voice enum on bogus voices). Six statics: TTS trio + `whisper-1` /
  `gpt-4o-transcribe` / `gpt-4o-mini-transcribe`.
- **Live round through the gateway** (funded key): defaults `{input}` →
  valid mp3 (105.6KB, 128kbps 24kHz mono, ~5.8s); ALL 6 formats
  magic-byte-verified (wav RIFF/opus Ogg/flac/aac ADTS-LC/pcm headerless
  — `audio/pcm` content type); voice swap + speed 0.5 + instructions
  probes; ASR round-trip on TTS-generated files (mp3 AND wav transcribe
  cleanly, ~1.8s), `language` param, all 5 response formats. **Live-found:
  the gpt-4o-transcribe family serves upstream as
  `gpt-4o-transcribe-api-ev3` and 400s `verbose_json` ("Use 'json' or
  'text'") — segments/srt/vtt are whisper-1-only; `usage:
  {type:'duration', seconds}` rides the json envelope.** Honest-error
  battery: unsupported provider 400s, non-multipart 400, >25MB 413,
  instructions-on-tts-1 400; vendor errors surface with the upstream
  message verbatim (a chat model on the audio routes upstream-404s
  "Invalid URL" — the family router).
- **Docs**: AI-API guide audio section, AUDIO-ROADMAP spec #1 + phase
  table + matrix row + current-state flipped, coverage report §0/§1/§2 +
  changelog + bottom line, this run log.

#### audio campaign Phase 1 — quick wins (2026-10-26, in flight)

`docs/AUDIO-ROADMAP.md` specs #2–#5; branch `feat/audio-phase-1`, per-
connector commits so a stall never blocks the rest.

- **`grok` SHIPPED + LIVE-VERIFIED (spec #2)**: model-less `/v1/tts` +
  `/v1/stt` wired as `speechGeneration`/`speechTranscription`; statics
  `grok/grok-tts` (our named id — upstream has no model field) +
  `grok/grok-voice-transcribe-2.0` (real id). Live pins: 28-voice
  inventory via GET /v1/tts/voices (docs name only eve/ara/rex); the
  aggregator's injected default voice `alloy` maps to xAI default `eve`
  provider-side (every other voice verbatim — bogus = upstream **404**
  `{"error":"…not found"}`, a plain-string envelope); response_format
  honored set = mp3/wav/pcm (the OpenAI-mirrored route schema rejects
  xAI-native mulaw/alaw before the provider — spec corrected to the
  three-codec reading), sample_rate pinned 24000, mp3 profile identical
  to openai (ADTS III 128kbps 24kHz mono); speed 0.7–1.5 pre-wire
  honest-400 (no clamping; upstream enforces identically); instructions
  honest-400 (speech tags are the knob). ASR: file part LAST, envelope
  `{text, language, duration, words[]}` kept on json, per-word segments
  synthesized for verbose_json, srt/vtt rendered gateway-side (one cue
  per word), prompt/temperature honest-400 (keyterms not wired).
  Battery: mp3 46.8KB/0.66s, wav 122.4KB/0.85s, ASR round-trip 0.46s
  (an order of magnitude faster than openai TTS). Pricing unpublished —
  guide documents the gap.
- **`openrouter` SHIPPED + LIVE-VERIFIED (spec #3, announced set DRIFTED)**:
  the announced Audio APIs endpoints are real
  (`/api/v1/audio/speech` raw-byte + `/api/v1/audio/transcriptions`
  multipart|JSON-input_audio), but live probes showed only
  `google/gemini-3.1-flash-tts-preview` of the announced TTS trio serves
  (openai gpt-4o-mini-tts-2025-12-15 = registry miss, voxtral-mini-tts-2603
  = provider 404) — curated as the sole TTS static, **pcm-only** (mp3 400s
  upstream; pre-wired honest 400, so the OpenAI-compat format-less mp3
  default 400s naming pcm — documented), Gemini prebuilt voices
  (Kore/Puck/Aoede/Charon verified; alloy→Kore default mapping),
  `audio/pcm;rate=24000;channels=1` headerless output, Gemini-side
  PROHIBITED_CONTENT moderation 400s on innocuous text (the gemini image
  flakiness). ASR statics: whisper-large-v3 (via Groq; envelope `{text}` +
  OR `usage:{seconds,cost}` — **metering varies per call** ($0.027/h vs
  $0.111/h list on identical input); verbose_json = real Whisper segments;
  response_format json|verbose_json only, srt pre-wired 400;
  prompt/language/temperature forwarded) + chirp-3 (~$0.96/h); announced
  gpt-4o-transcribe hits the standing openai/* provider-401 — un-curated.
  No audio models-listing endpoints (404 — unlike the images lane):
  curation is statics-only against live probes. Gateway battery: 188KB
  pcm/4.4s at Kore, whisper 0.56s, chirp 2.5s.
- **`mistral` SHIPPED + LIVE-VERIFIED (spec #4)**: Voxtral TTS on
  /v1/audio/speech — reply is JSON `{"audio_data":"<b64>"}` (the ⚠ pinned:
  NOT raw bytes), unwrapped provider-side to bytes with the content-type
  derived from the requested format. **Voices: only the six `en_paul_*`
  ivc presets serve on speech v1** (GET /v1/audio/voices → 10 presets; the
  four voice_* pvc presets 400 code 3051 "voice is not supported for
  speech v1") — the roadmap's "~30 voices" was the studio's cross-product
  count. alloy→en_paul_neutral default mapping; bogus voice = 404
  invalid_voice 1902. **Strict body schema** (422 extra_forbidden on
  speed, live-pinned) → speed AND instructions honest-400 pre-wire.
  mp3 = ID3v2.4 + MPEG III 96kbps 22.05kHz mono (17KB/1.4s), wav = RIFF
  PCM16 24kHz (88.4KB/1.75s). ASR on /v1/audio/transcriptions (multipart,
  works first try): mistral's own envelope `{model, text, language:null,
  segments:[], usage:{prompt_audio_seconds, prompt_tokens_details:
  {audio_tokens}, …}}` passed through; **upstream IGNORES response_format
  and provides NO timestamps** (segments always []) → text extracts
  {text}, srt/vtt honest-400; language/prompt/temperature forwarded (the
  prompt lands in prompt_tokens). Statics: voxtral-mini-tts-latest/-3 +
  voxtral-mini/small-transcribe-3 (all live; 17 voxtral ids upstream,
  realtime variants = WS non-goals). Fun pin: first probe heard Voxtral's
  own TTS as "Vox Troll Lane".
- **`minimax` + token-plan twin SHIPPED + LIVE-VERIFIED (spec #5 — PHASE 1
  COMPLETE)**: t2a_v2 wired as `speechGeneration` on the shared
  MinimaxProvider (twin inherits, the image-twin precedent). ⚠ pinned: the
  model enum ACCEPTS the 2.x ids — the documented enum is 8 (2.8/2.6/02/01
  × hd/turbo; four probed live 200), curated to speech-2.8-hd/-turbo.
  voice_setting.voice_id REQUIRED (in-band 2013 "invalid params, empty
  field" without it); gateway default alloy → English_expressive_narrator
  (male-qn-qingse verified for zh); bogus voice = **in-band 2054 "voice id
  not exist"** (live-found code); speed [0.5, 2.0] with silent upstream
  clamping (the service_tier precedent) → provider honest-400s (route
  schema ≤4 catches larger values first). Response `data.audio` = **hex**
  (not base64) decoded to bytes; mp3 = ID3v2.4 + MPEG III 128kbps 32kHz
  mono, wav = RIFF PCM16 32kHz; `extra_info.usage_characters` = the meter
  (dropped, documented); output_format url mode verified but un-wired (hex
  only). ASR = permanent non-goal (speechTranscription deliberately
  undefined). Twin: Subscription Key live-verified through the gateway,
  quota meter 0-draw on both windows (attribution console-only). Battery:
  49.5KB mp3/1.84s default voice, 99.2KB wav/1.84s voice swap, twin 42KB/
  1.27s.

## Cross-cutting architecture decisions

Apply these to every connector below; they are the reuse map.

1. **Official OpenAI-compatible APIs reuse `OpenAIProvider`.** The
   `zai-web` pattern (`packages/core/src/providers.ts` ~L322: an
   `OpenAIProvider` pointed at a base URL, optional capability deletes)
   makes every Surface-A connector near-zero cost. Only custom routing
   rules (OpenRouter provider prefs, DeepSeek/MiMo off-peak pricing
   headers) need provider-file logic.
2. **Anthropic-compatible vendor endpoints map to the zai-subscription
   pattern** (`api.z.ai/api/anthropic` precedent): the gateway's
   `/v1/messages` surface can route to a vendor's Anthropic endpoint
   with model-name mapping. DeepSeek, Kimi, MiniMax publish official
   Anthropic endpoints; MiMo's is marketing-claimed but unpublished
   (unverified). **SHIPPED + live-verified 2026-10-05 for all three**
   (`feat/anthropic-native-surfaces`): shared
   `packages/core/src/anthropic-sse.ts` helpers (bearer + anthropic-version
   headers, `<openai-base>/anthropic` derivation, text-block mapping,
   verbatim SSE passthrough) + native `messages()`/`streamMessages()` on
   the three providers, `<ID>_ANTHROPIC_BASE_URL` env overrides. Live
   constants — **deepseek** `api.deepseek.com/anthropic`: native ids pass
   through (no outbound mapping needed), upstream claude-* map
   opus*→deepseek-v4-pro / sonnet*+haiku*→deepseek-flash, thinking blocks
   WITH signature, `ping` keep-alives, no `[DONE]`, bad key 401
   `Authentication Fails…`/`authentication_error`; **kimi**
   `api.moonshot.ai/anthropic` (CN twin derives from `KIMI_BASE_URL`):
   native ids pass through, claude-* acceptance PARTIAL (dated 3-5 names +
   claude-opus-4 echo the requested name; claude-sonnet-4 → 404), org
   limit max RPM 3/60s (429 `rate_limit_reached_error` — live cases retry
   with backoff), cache-hit prompts report `input_tokens: 0` + count in
   `cache_read_input_tokens` (gateway sums), bad key 401 `Invalid
   Authentication`/`invalid_authentication_error`; **minimax**
   `api.minimax.io/anthropic`: native capitalized ids pass through,
   claude-* map to MiniMax-M3 (echoed as the native id), own
   `/anthropic/v1/models` list (8 capitalized ids), prompt caching ON by
   default, thinking blocks + `signature_delta` events (no inline
   `<think>` on this surface), bad key 401 Anthropic-style envelope
   (`login fail: Please carry the API secret key in the 'X-Api-Key'
   field…` — message recommends x-api-key but Bearer works). All three
   support tools upstream (live tool-use round trips); the gateway's
   `/v1/messages` surface is text-only (string content, no
   `tools` field) — forwarding tools is its own follow-up.
   **Crosscheck round 2026-10-05 (3b73cd1)**: found + fixed the route
   doing `reply.send(await encodeSse(...))` — the whole SSE body was
   buffered before reaching the client, defeating the native incremental
   lifecycle (the exact dead-air problem `streamMessages` exists to
   solve). Now first-frame-pre-pull (pre-flight failures keep the JSON
   Anthropic error envelope) + incremental flush via `Readable.from` +
   in-band `event: error` frames mid-stream; live-proven incremental with
   per-second frame timestamps through the gateway. Added
   env/construction wiring tests (`*_ANTHROPIC_BASE_URL` reads,
   createDefaultProviders pass-through, kimi CN twin derivation).
   Known adjacent gap left as follow-up: `/v1/chat/completions` (encodeSse)
   still whole-buffers its SSE — pre-existing, shared by all 25 connectors,
   deserves its own round. Closed 2026-10-08: `/v1/chat/completions` now
   does first-frame pre-pull + incremental flush + in-band error frames —
   the same unified-route pattern as `/v1/messages`.
3. **Baxia harvester is reusable for DeepSeek.**
   `packages/server/src/qwen-baxia-harvester.ts` (throwaway headless
   Chromium evaluating `window.__baxia__`) already handles the WAF
   family DeepSeek uses — but DeepSeek adds a **per-request PoW
   challenge** (`create_pow_challenge` → WASM hash solver →
   `X-Ds-Pow-Response` header). Port the solver from
   `boykopovar/aiodeepseek`'s PoW docs; expect the scheme to change
   occasionally (it broke once historically).
4. **Transport decision matrix (web connectors):** node-fetch first
   (qwen-web style) unless the site TLS-walls non-Chrome (then resident
   Chrome, chatgpt-web style) or binds sessions to the device (Gemini
   DBSC → resident browser owns the login). Decide per provider at
   implementation; the dual-transport escape hatch
   (`<ID>_WEB_TRANSPORT=node|browser`) is the established convention.
5. **Token-file convention:** gitignored repo-root `.<id>-web-token.env`
   (mode 0600, `npm run auth:<id>` writes it, env var wins over file,
   loaded in `packages/server/src/cli.ts`). Persistent profile dirs
   `.<id>-web-profile/` for resident-browser connectors.
6. **Enable flags are opt-out:** `ENABLE_<ID>_PROVIDER` parsed as
   `!== 'false'` (default on). Credentials env `<ID>_API_KEY`;
   web-session env `<ID>_WEB_SESSION` / `<ID>_WEB_TOKEN`.
7. **Churn-risk design:** web model IDs rotate fast (MiniMax relabels
   M3 as "chat"; MiMo bans old-version requests; DeepSeek re-keys its
   PoW). Keep endpoint paths and model maps in one constants block per
   provider file, and pin curated static models in
   `packages/core/src/models.ts` with the live catalog sync
   (`dynamicModelProviders` in `aggregator.ts`) as the fallback.
8. **License hygiene:** AGPL references (minimax2api, new-api) are
   **protocol references only — never copy code**. MIT references may
   be ported or vendored (sidecar pattern: `sidecar/glm-free-api`
   vendors MIT Go code with a pinned-commit `VENDOR.md`).

### Standard connector footprint (checklist for every new connector)

Derived from commits `7dec949` (gemini-web) and `753ed8f`
(qwencloud-web) — the proven anatomy. Every spec below assumes this
base and lists only the provider-specific deltas.

- [ ] `packages/core/src/<id>-provider.ts` — `ProviderAdapter` impl
      (`types.ts`: `chatCompletion`, `streamChatCompletion`,
      `messages`, `streamMessages`, `listModels` …) + colocated
      `<id>-provider.test.ts`; export `<ID>_PROVIDER_ID`
- [ ] `packages/core/src/types.ts` — options in `AggregatorOptions`
- [ ] `packages/core/src/providers.ts` — `createDefaultProviders` entry
      + enable flag
- [ ] `packages/core/src/models.ts` — flag-gated curated static models
- [ ] `packages/core/src/credentials.ts` — env credential resolution
- [ ] `packages/core/src/aggregator.ts` — `dynamicModelProviders` (if
      live catalog exists)
- [ ] `packages/core/src/index.ts` — public barrel exports (server/cli
      can't import otherwise)
- [ ] `packages/ai/src/catalog.ts` — `PROVIDER_CATALOG` descriptor
      (auth methods, envVars, capabilities) + `catalog.test.ts`
      fixtures + `completeness.test.ts` `ALL_FLAGS_ON` case +
      `miaw-ai.ts` enable flag
- [ ] `packages/server/src/` — for web connectors:
      `<id>-web-login.ts` (headful Playwright capture),
      `<id>-web-token-file.ts` (+ test), optional
      `<id>-web-agent.ts` / `<id>-web-auth.ts`; env wiring in
      `index.ts` (`readServerOptionsFromEnv`), token load in `cli.ts`;
      a case in `library-integration.test.ts`
- [ ] `packages/cli/src/` — target in `args.ts`, setup flow in
      `flows.ts`, status entry in `status.ts`, registration in
      `wizard.ts` (+ test)
- [ ] `packages/playground/src/ui/providers.ts` — `COMPANIES` group,
      `META`, `LINKS` (docs URL `/docs/<page>` + setup + refresh),
      `providerEnableVar`; brand icon in `ui/brand-icons.tsx`;
      humanize entries in `ui/humanize.ts`
- [ ] Root: `.env.example` block, `.gitignore` (token file + profile
      dir), `package.json` (`auth:<id>` script), `CLAUDE.md` env list
- [ ] `docs/<NAME>-GUIDE.md` (published tier: H1 with provider id,
      Architecture ASCII diagram, numbered setup, Models,
      Troubleshooting, Trade-offs) + `rewrites` entry + sidebar entry
      in `docs/.vitepress/config.ts`
- [ ] Verification: offline suites green; `MIAW_INTEGRATION=1` live
      case; playground E2E pass (Connect drawer → chat round-trip)

## Ecosystem status (2026-09-28) — who to learn from

- **LLM-Red-Team is dead as an ecosystem.** The org purged all
  `*-free-api` repos (deepseek/kimi/glm/qwen/mistral/grok/perplexity/
  hunyuan all 404; no public DMCA record found). Only 4 unrelated repos
  remain (`kimi-cc` 1.7k★, `zhipuai-agent-to-openai`, …). Alive forks
  exist per provider (listed in each spec). Mirrors persist on
  GitCode/Gitee — prefer the active independent forks below.
- **Unified 2026 projects** aggregate *official* APIs/OAuth, not web
  chats: **CLIProxyAPI** (router-for-me, 53k★, Go, MIT — wraps Gemini
  CLI/Claude Code/Codex/Qwen/iFlow OAuth into OpenAI-compatible
  endpoints; closest analog to our subscription connectors, borrow
  its credential-pool patterns), **new-api** (49k★, AGPL — reference
  only), **one-api** (37k★, MIT+attribution; its provider list is a
  Chinese-clouds checklist), **gpt-load** (7k★, MIT; multi-credential
  scheduling, cooldowns, session affinity — borrow for future account
  pools), **uni-api** (Rust, Apache-2.0; `engine: codex` refresh-token
  mode).
- **Vendoring precedent:** `sidecar/glm-free-api` (MIT Go, upstream
  `izaart95-jpg/GLM-Free-API`) — the same author ships an active
  **KimiFreeAPI** (Go, Sep 2026) if a Kimi sidecar ever beats a native
  port.

---

# Part B — per-provider requirement specs

## 1. DeepSeek (`deepseek` + `deepseek-web`) — Tier 1, first

**Why #1:** 24.4% of OpenRouter requests; V4.1 Flash is the single most
used model on the platform (19.6T tokens/week). Web chat is officially
free; API is dirt cheap. Already reachable incidentally as
`qwencloud/deepseek-v4-pro` — this connector is direct.

### Surface A — official API (`deepseek`)

- Base: `https://api.deepseek.com` (OpenAI-compatible
  `/chat/completions`, `/models`, **plus Responses API**) and
  `https://api.deepseek.com/anthropic` (Anthropic-compatible; model
  mapping `claude-opus*` → `deepseek-v4-pro`, `claude-haiku*`/
  `claude-sonnet*` → `deepseek-flash`; `budget_tokens`/`top_k`
  ignored).
- Auth: Bearer key from `platform.deepseek.com`. Env `DEEPSEEK_API_KEY`.
- Models (curate exactly these; `deepseek-chat`/`deepseek-reasoner` are
  retired legacy names): `deepseek-flash` (V4.1-Flash, vision + FIM, 1M
  ctx / 384K out) and `deepseek-v4-pro` (V4-Pro-0813, 1M ctx). Both
  thinking + non-thinking modes, JSON output, tool calls.
  Verified against api-docs.deepseek.com 2026-09-28 (same ids) and against
  the LIVE `/models` with a funded key the same day: it lists exactly the
  two current ids (no retired names in the catalog — the dynamic-sync
  retired-id filter is churn protection only), reports 1M ctx / 384K out
  for both, vision (text+image input) on flash only, and an `effort`
  parameter (`low|high|max`, default `high`) we do not forward yet.
  V4-Pro's live display name is plain "DeepSeek-V4-Pro" (no -0813
  suffix). `deepseek-flash` ships thinking ON by default: budget
  `max_tokens` accordingly (the integration case uses 4096). Direct-API
  self-reports are reliable (both models correctly say "DeepSeek" — the
  maker-hallucinating variants are the qwencloud-hosted ones), but the
  identity cases keep echo-only asserts until more runs confirm it.
- Pricing (per 1M, off-peak/peak; off-peak = 50% off, weekends +
  off-hours UTC): flash — miss $0.15/$0.30, out $0.60/$1.20, hit
  $0.003/$0.006 (concurrency 2500); v4-pro — miss $0.66/$1.32, out
  $1.98/$3.96, hit $0.022/$0.044 (concurrency 500).
- No subscription; pay-per-token only.

Implementation (2026-09-28, shipped on `feat/deepseek-connector`,
merged to main as 04aa1a6): a dedicated thin `deepseek-provider.ts`
(qwencloud pattern) instead of the plain `OpenAIProvider` reuse first
planned — OpenAIProvider sends `max_completion_tokens` (DeepSeek
documents `max_tokens`) and has no real streaming, while the dedicated
adapter streams SSE with `reasoning_content` deltas and syncs `/models`
via `dynamicModelProviders`. Effort **S** as estimated. The `/anthropic`
surface **shipped 2026-10-05** on `feat/anthropic-native-surfaces`
(deepseek commit b6be7ba) — native `/v1/messages` via the shared
anthropic-sse helpers; see the cross-cutting note above for live
constants.

Status 2026-09-28: commits 9776415 (core) → 93bf844 (ai) → a2487b6
(server) → 0731d27 (cli) → f6d11df (playground) → fe68a68 (docs), then
live verification with a funded key. All three layers pass: offline
suites; `MIAW_INTEGRATION=1` generate (739ms, in=37/out=18) + stream
(14 deltas) + both identity echoes; playground Test ✓ works (1.2s) and
gateway round-trips non-stream + stream with usage-on-stop.

### Surface B — web chat (`deepseek-web`) — SHIPPED + LIVE-VERIFIED 2026-10-04

- URL `chat.deepseek.com` (phone/email/Google account; officially
  **free** — web + app have no paid consumer tier). Thinking + search +
  vision supported in the product.
- Protocol (all live-verified 2026-10-04 via the capture-manifest
  recorder in `deepseek-web-login.ts`; full record + the solver
  reverse-engineering story in `docs/DEEPSEEK-WEB-RESEARCH.md`): SSE on
  `POST /api/v0/chat/completion`; sessions via
  `POST /api/v0/chat_session/create` with body `{}` →
  `data.biz_data.chat_session.id` (+ best-effort delete); auth =
  `Authorization: Bearer <userToken>`; **auth failures are HTTP 200**
  with envelope `{"code":40003,…}` — classify on the JSON, never the
  status. The web surface serves ONE model: `model_type: "default"`
  with `thinking_enabled` as the toggle → curated
  `deepseek-web/deepseek-chat` + `deepseek-web/deepseek-reasoner`
  (`:thinking` providerModel suffix, stripped before send). Multi-turn =
  `ROLE: content` lines joined `\n\n` in the single `prompt` field.
- **Baxia PoW per request** — solver shipped as the swappable
  `DeepseekPowSolver` module (`deepseek-web-pow.ts`):
  `POST /api/v0/chat/create_pow_challenge` with body
  `{"target_path":"/api/v0/chat/completion"}` (the old "GET + Base64
  JSON" lore was the pre-rotation shape) → challenge
  `{algorithm:"DeepSeekHashV1", challenge, salt, signature,
  difficulty: 144000, expire_at (ms), expire_after: 300000}`. Solved
  locally by a pure-TS port: **DeepSeekHashV1 = Keccak-256 sponge,
  SHA3-256 domain (0x06), 23 permutation rounds driven by RC[1..23]** —
  reverse-engineered from the site's own `sha3_wasm_bg` WASM (its data
  section embeds exactly RC[1..23]) and verified against two
  browser-solved live pairs; ~630ms worst-case solve, no WASM at
  runtime. Answer header `X-Ds-Pow-Response: base64(JSON
  {algorithm, challenge, salt, answer, signature, target_path})`;
  `INVALID_POW_RESPONSE` retried once with a fresh challenge.
- **AWS WAF + CloudFront** in front (not Cloudflare; the
  `aws-waf-token` cookie exists but is not required) — plain node fetch
  with Bearer + browser-ish headers passes; no resident browser, no
  bx-ua/umidtoken, no cf_clearance. `DEEPSEEK_WEB_TRANSPORT=browser`
  stays a reserved knob that warns honestly.
- Session capture: headful `npm run auth:deepseek-web` on persistent
  `.deepseek-web-profile`; the **userToken is lifted from the Bearer
  header of live API traffic** (localStorage's `userToken` key holds an
  appKit wrapper that can be `{"value":null}` while signed in — the
  localStorage assumption above was outdated) and validated against
  `users/current`'s `code:0` envelope. `.deepseek-web-token.env` (0600);
  `DEEPSEEK_WEB_TOKEN` env wins. Slider captcha → honest
  "re-login required" error, qwen-web precedent.
- SSE shape: JSON-patch-like frames — initial `{"v":{"response":{
  fragments:[{type:"THINK"|"RESPONSE", content}]}}}` snapshot, bare
  `{"v":"text"}` appends to the last fragment,
  `{"p":"response/fragments/-1/content","v":…}` (**`o` omitted means
  APPEND**), `{"p":"response/fragments","o":"APPEND","v":[…]}` for the
  THINK→RESPONSE handover, BATCH `accumulated_token_usage` (turn total,
  no split) + `response/status` SET, `event: close`. Statuses FINISHED /
  CONTENT_FILTER / CONTEXT_LENGTH_EXCEEDED / INCOMPLETE / TIMEOUT.

Status 2026-10-04: shipped on `feat/deepseek-web-connector`, 6 commits —
4ee0192 (core) → 0f6d6b6 (ai) → 937bb4d (server) → 7d98cbe (cli) →
dd5178a (playground) → 302c1c7 (docs). All three layers pass: offline
681/54 (baseline 639/51, +42); `MIAW_INTEGRATION=1` deepseek-web
generate 2.6s (in=0 out=42) + stream 14 deltas + both identity echoes
(self-report "created by DeepSeek"); live thinking split (reasoning
streams before content), multi-turn flatten remembers earlier turns,
bogus token → honest `DeepseekWebSessionExpiredError`; playground E2E
round-trip DeepSeek Reasoner "391" in 2.06s / 36.8 tok/s.

### Reference implementations

| Repo | Activity | License | Technique | Adoption |
| --- | --- | --- | --- | --- |
| `TQZHR/deepseek2api` | 121★, Aug 2026, active | MIT | Node ≥20.12, **zero runtime deps, no build step**; pure HTTP; PoW + captcha-status + token refresh; OpenAI-compatible SSE incl. structured thinking, image input, prompt-emulated tool calls | **Vendor or port — best candidate** |
| `xtekky/deepseek4free` | 382★ | MIT | Python; WASM PoW solver + `cf_clearance` bypass via undetected browser | Port the PoW solver approach |
| `boykopovar/aiodeepseek` | Python client | — | `docs/en/pow.md` is the best written PoW challenge format spec | Protocol documentation |
| `kardeiro/deepseek-proxy` | docs | — | Documents PoW WASM `wasm_solve` and its breakage | Churn tracking |
| `iidamie/deepseek2api` | 627★, **archived** Apr 2026 | — | Historical | Reference only |

### Requirements beyond the standard footprint (as specced; shipped form above)

- Env: `DEEPSEEK_API_KEY`, `DEEPSEEK_WEB_TOKEN` (the optional
  `DEEPSEEK_WEB_SESSION` alias from the spec was not needed — the token
  alone carries no binding), `DEEPSEEK_WEB_TRANSPORT` (reserved),
  `ENABLE_DEEPSEEK_PROVIDER`, `ENABLE_DEEPSEEK_WEB_PROVIDER`.
- `deepseek-web-provider.ts` needs: PoW solver module (shipped:
  isolated + swappable), challenge fetch + header injection, SSE
  delta parser with thinking/content split (mirror qwen-web's),
  session-create call, conversation cleanup if trivially available.
- Curated models: `deepseek/deepseek-flash`,
  `deepseek/deepseek-v4-pro` (web variants pinned at capture to
  `deepseek-web/deepseek-chat` + `deepseek-web/deepseek-reasoner`).
- Guides: `docs/DEEPSEEK-GUIDE.md`, `docs/DEEPSEEK-WEB-GUIDE.md` +
  this roadmap's research folded into a
  `docs/DEEPSEEK-WEB-RESEARCH.md` (internal tier, srcExclude).
- Integration tests: live API case (chat + stream), live web case
  (short prompt, thinking on and off).

**Effort:** `deepseek` S (as estimated); `deepseek-web` **L** as
estimated — the PoW RE was the bulk of it, and the scheme rotation risk
stays (the swappable solver module is the hedge).
**Risks:** PoW scheme rotation (mitigated: swappable module + honest
unsolved error); WAF escalation (node fetch verified live 2026-10-04;
browser transport is the documented fallback).

**Verification checklist:** API — non-stream + stream + tool-call round
trip, off-peak pricing header sanity (no client-side enforcement
needed). Web — capture → single completion → stream completion →
thinking split → 24h-later token still valid → re-harvest path after
WAF punish. Update this doc's constants from live traffic.

---

## 2. Xiaomi MiMo (`mimo` + `mimo-web`) — Tier 1

**Why:** fastest-growing vendor on OpenRouter (+32% WoW; MiMo-V2.6-Flash
#8 weekly, V2.6-Pro trending; V2-Pro is rumored to be OpenRouter's
"Hunter Alpha"). Open weights (V2.6, MIT license) + a real API platform
+ Token Plan subscription.

### Surface A — official API (`mimo`)

- Platform `platform.xiaomimimo.com` (Xiaomi account; "Get API key";
  ~¥10 new-user credit reported).
- Base `https://api.xiaomimimo.com/v1/chat/completions` —
  OpenAI-compatible. **Live-verified 2026-09-30**: `/models` answers 200
  and lists exactly 9 ids — the three V2.6 chat models plus the V2.5
  family (`mimo-v2.5`, `-pro`, `-asr`, `-tts`, `-tts-voiceclone`,
  `-tts-voicedesign`). A CN Token-Plan base
  `https://token-plan-cn.xiaomimimo.com/v1` circulates in the
  community (unverified — check at signup). "OpenAI & Anthropic
  compatible gateway" is marketed but **no official Anthropic endpoint
  URL is published** — treat as unverified; do not ship an Anthropic
  surface until confirmed.
- Pricing (per 1M, USD): MiMo-V2.6-Pro $0.435 in / $0.87 out (cache-hit
  $0.0036); MiMo-V2.6-Flash $0.14/$0.28; V2.6-Pro-UltraSpeed
  $4.35/$8.70 (~20× speed). V2.5 series marked "Offline Soon" — pin
  V2.6 ids only.
- **Token Plan subscription** exists at
  `platform.xiaomimimo.com/token-plan` (incl. a free tier; tier prices
  not published in English) + Team Plan. MiMo Claw promo ¥14.9/month
  rides `mimo-v2.6-pro` with 3h/day free usage; a **MiMo Code CLI**
  also exists — if it has a local credential cache like `~/.codex`,
  the codex-bridge pattern may apply (investigate during
  implementation).

Implementation (2026-09-30, branch `feat/mimo-connector`): a dedicated
thin `mimo-provider.ts` following the deepseek precedent — NOT the
plain `OpenAIProvider` reuse first planned (that class sends
`max_completion_tokens` and has no native streaming). The adapter
sends `max_tokens`, streams real SSE with `reasoning_content` deltas
(V2.6 models think by default), and syncs `/models` via
`dynamicModelProviders` with the listing filtered to the curated V2.6
ids (the upstream catalog still lists V2.5 + asr/tts entries). One
wire quirk vs DeepSeek: streaming usage arrives on a trailing
`choices: []` chunk *after* the `finish_reason` chunk, so the parser
defers its closing chunk to stream end. Effort **S** as estimated;
the Token-Plan subscription is a qwencloud-style prefix-routing
question if its base URL differs.

Status 2026-09-30: commits 3de3115 (core) → 885c983 (ai) → a1ceb37
(server) → 52d4a63 (cli) → c23246d (playground) → 23cf75d (docs),
then live verification with a funded key. All three layers pass:
offline suites (472 passed / 35 skipped, up from 455/31 with the new
mimo tests); `MIAW_INTEGRATION=1` generate (1508ms, in=14/out=5,
"ok") + stream (3 deltas) + all three identity echoes
(`mimo-v2.6-flash`, `-pro`, `-pro-ultraspeed` — echo-only asserts,
self-reports not asserted until more runs confirm them); playground
Connect drawer shows the MiMo card under the Xiaomi group (Test ✓
1.5s "ok") and the gateway round-trips non-stream + stream with the
model echo and usage mapping; a fake key surfaces the upstream 401
verbatim (`MiMo request failed (401): Invalid API Key … invalid_key`)
with no silent fallback. Live-verified constants: `/models` lists
exactly the three curated V2.6 ids plus the V2.5 family and
asr/tts voices (dynamic sync filtered to the curated ids);
`max_tokens` accepted; `reasoning_content` present in both the sync
message and stream deltas; streaming usage rides the trailing
`choices: []` chunk before `data: [DONE]`.

### Surface B — web chat (`mimo-web`)

- URL: `aistudio.xiaomimimo.com` ("MiMo AI Studio"; product entry
  `mimo.xiaomi.com/zh"). Login via Xiaomi Account. Free to use; paid
  MiMo subscription plans launched ~Sept 2026 (prices not published in
  English).
- Protocol: SSE on `POST aistudio.xiaomimimo.com/open-apis/bot/chat`;
  model discovery via `GET /open-apis/bot/config`.
- Auth: Xiaomi SSO cookies — `serviceToken` (~**24h expiry**),
  `userId`, `xiaomichatbot_ph` — harvested from a logged-in browser.
  **No PoW/captcha reported.**
- Ban risk: requesting **old model versions risks account bans**
  (per MiMo2API README) — pin current ids, never fall back to stale
  ones.
- Session capture: headful Playwright login capture writing the cookie
  set to `.mimo-web-token.env` (`MIMO_WEB_TOKEN`/`MIMO_WEB_SESSION`);
  **24h token expiry means the guide must document daily re-auth, or
  we add a re-login prompt in the playground** (honest-error pattern).
- Transport: node-fetch (no TLS wall reported).

Implementation (2026-10-04, branch `feat/mimo-web-connector`): the
capture-first rule earned its keep — the public reference was wrong on
four counts (current model list is `modelConfigList` not
`modelConfigListNg`, the web serves V2.6 not v2.5, the serviceToken
cookie is namespaced `xiaomichatbot_serviceToken`, and the ph CSRF
binding repeats the cookie value as a BARE query param on every POST —
Chrome stores it DQUOTE-wrapped, and percent-encoding the quotes 401s
POSTs while GETs pass, which masquerades as both a dead token and a
POST wall). Plain node fetch IS the transport (verified: no TLS wall,
no sec-fetch, no H2 needed). The ~24h serviceToken worry dissolved
into the kimi-web refresh pattern: a 401 body carries a loginUrl, and
walking serviceLogin → `/sts` with the captured Xiaomi passport cookies
(`passToken` jar) mints a fresh trio node-side — every mint rotates the
passToken, so the provider writes minted sessions back to the token
file (`onSessionMinted` → server write-back). Reasoning rides content
inline as `<think>\u0000…</think>\u0000` regardless of the request's
`enableThinking` flag (verified identical traces), so there are no
`:thinking` variants and the parser always splits; usage rides a named
`usage` event (with `nativeUsage.reasoning_tokens`) onto the closing
chunk; in-stream failures arrive as `event:error` on HTTP 200
(e.g. 模型名称错误 for the listed-but-rejected
`mimo-v2.6-pro-ultraspeed-studio`). Curated exactly
`mimo-web/mimo-v2.6-flash` + `mimo-web/mimo-v2.6-pro` (both complete
on the free tier, live-verified; old versions risk bans and are never
requested). Multi-turn flattens (fresh conversation per turn,
`conversation/save` → `bot/chat` → `conversation/delete` with a bare
JSON array — best-effort cleanup, fd30d1c precedent). Live record:
docs/MIMO-WEB-RESEARCH.md.

Verified live 2026-10-04, all three layers: offline 782/69 (baseline
749/64); `MIAW_INTEGRATION` 5/5 mimo-web cases (generate+stream with
reasoning deltas, both identity echoes, flattened multi-turn, honest
re-login error); playground E2E streamed round-trip through the card
under the Xiaomi group ("ok", 9.46s, 25 out). Live-verified constants:
`modelConfigList` (15 entries; Ng is the legacy alias table), wire ids
`mimo-v2.6-flash`/`mimo-v2.6-pro` (ultraspeed-studio rejected
in-stream), auth = the three-cookie trio + bare-ph query param on
every POST, usage on the named `usage` event, delete = bare JSON
array. Crosscheck round on main (2026-10-04): the
delete-after-turn guard widened to cover pre-stream exits (no orphaned
"New conversation" on 401-retry/429 paths); the Anthropic /v1/messages
bridge live-verified both ways; the forced-mint + token-file
write-back path live-verified through the gateway (corrupted
serviceToken → transparent mint → file rewritten, 0600); CLI status
row + card Test button live-verified (`✓ works · 1.9 s`).

### Reference implementations

| Repo | Activity | License | Technique | Adoption |
| --- | --- | --- | --- | --- |
| `Fly143/MiMo2API` | 141★, Sep 2026, active | MIT | Python/FastAPI; pure HTTP + cookies (no headless); SSE; OpenAI **+ Anthropic** compatible output; multimodal, tool calls, multi-account round-robin, Claude-name→MiMo model mapping | **Port** (primary protocol reference) |
| `wtz44/mimo-free-api` | 86★, Jun 2026 | — | LLM-Red-Team free-api convention (likely TS) | Secondary |
| `Water008/MiMo2API` | 57★, Jun 2026 | — | Python variant | Secondary |
| `zouyuxuan122/dsh-our-free-model` | 322★, updated daily | — | Free **no-login** MiMo V2.6 via the `dsh` agent harness | Investigate as a free upstream (separate from web connector) |
| `titenq/mimo-tui` | — | — | Node TUI over the **official** API | Clean official-API usage example |

### Requirements beyond the standard footprint

- Env: `MIMO_API_KEY`, `MIMO_WEB_TOKEN`/`MIMO_WEB_SESSION`,
  `ENABLE_MIMO_PROVIDER`, `ENABLE_MIMO_WEB_PROVIDER`.
- New company group `xiaomi` in playground `COMPANIES` + brand icon
  (Xiaomi logo, Simple Icons has it — CC0, consistent with
  openai/anthropic/google/qwen icons).
- Curated models: `mimo/mimo-v2.6-flash`, `mimo/mimo-v2.6-pro` (+
  `-ultraspeed`); web ids pinned from `/open-apis/bot/config` at
  capture.
- Docs: `MIMO-GUIDE.md`, `MIMO-WEB-GUIDE.md` + internal
  `MIMO-WEB-RESEARCH.md`.
- Integration: live API case; live web case (short prompt; assert
  model-id pinning; expect 24h expiry path → verify the honest
  re-auth error).

**Effort:** `mimo` S; `mimo-web` **M** (simple protocol; token-expiry
UX is the main work). **Risks:** 24h `serviceToken` churn; old-model
ban policy; Token-Plan base URL unverified.

---

## 3. OpenRouter (`openrouter`) — Tier 1 ✅ shipped + live-verified 2026-09-30

**Why:** one Bearer key = 500+ models / 90+ providers, including every
vendor we don't plan to build natively (Tencent Hy4, NVIDIA Nemotron,
Meta muse-spark, Stealth). It is the coverage safety net for the long
tail; also the reference ranking source this roadmap is built on.

### Surface A — API (only surface)

- Base `https://openrouter.ai/api/v1` — OpenAI-compatible (OpenAI SDK
  base-URL swap). Regional gateways `us.openrouter.ai` /
  `eu.openrouter.ai` (same paths; **Business/Enterprise plans only**,
  fail closed, web search only via Exa on US domain — document, don't
  default).
- Auth: Bearer `sk-or-v1-…` from openrouter.ai/keys. Per-key credit
  limits (one-time/daily/weekly/monthly caps) are first-class — expose
  `GET /api/v1/key` (credits/usage) in the playground Test action or
  status panel. Attribution headers `HTTP-Referer` + `X-Title`
  (optional, send something stable).
- Pricing/limits: no flat subscription — usage-based; **free plan: 25+
  free models, 50 req/day**; Standard 5.5% platform fee; Business 8%
  (in-region routing); Enterprise custom. `:free` model variants → 20
  RPM, 50 req/day (1,000/day if lifetime purchases ≥ $10). Credit
  top-ups carry a fee ($0.80 floor). Mid-stream upstream failures
  arrive as SSE `finish_reason: "error"` — the provider's SSE parser
  must handle that instead of hanging.
- Routing preferences we should plumb (model-entry metadata → request
  body `provider` object): `order`/`only`/`ignore` provider slugs
  (e.g. target `deepinfra/turbo`), `sort: price|throughput|latency`,
  `max_price`, `data_collection: deny`, `zdr: true`; `:nitro` /
  `:floor` model suffixes. Start minimal: `data_collection: 'deny'`
  default + optional ignore-list env; expand per-request routing via
  the playground params panel later.
- Free-tier guidance for the guide: `:free` variants are the natural
  "test this connector" path; DeepInfra is the largest provider;
  `:floor` routing frequently undercuts direct vendor pricing.

Implementation: `OpenAIProvider` + a thin override adding attribution
headers, the `provider` routing object, and the SSE
`finish_reason: 'error'` pass-through; live `/models` in
`dynamicModelProviders` (large list — dedupe/group by vendor prefix in
the playground humanizer). Effort **S–M** (mostly catalog UX).
**Shipped as a self-contained `OpenrouterProvider` instead of an
`OpenAIProvider` override — OpenAIProvider sends `max_completion_tokens`
and lacks `streamChatCompletion` (same call as deepseek/mimo).**

### Verified live (2026-09-30)

- Catalog: **464 models, 16 `:free` variants**; the dynamic catalog keeps
  everything except audio/realtime/embedding families — image-output
  models (Gemini "nano banana" image family, gpt-5-image; 11 in the live
  catalog per `architecture.output_modalities`) are kept and surface
  under the playground's image filter. Curated
  top-20 ids (the "rankings table" this section used to reference never
  existed as a table — these are the shipped ones, mirroring the
  weekly-token prose + big-vendor flagships): `deepseek/deepseek-v4.1-flash`,
  `deepseek/deepseek-v4-pro`, `z-ai/glm-5.3-flash`,
  `stealth/space-bunny-alpha`, `tencent/hy4-preview`,
  `openai/gpt-5.6-luna`, `openai/gpt-6-luna`, `anthropic/claude-opus-5.5`,
  `anthropic/claude-sonnet-5.5`, `google/gemini-3.8-flash`,
  `nvidia/nemotron-3-ultra-550b-a55b:free`, `xiaomi/mimo-v2.6-flash`,
  `xiaomi/mimo-v2.6-pro`, `moonshotai/kimi-k3`, `qwen/qwen3.8-max-prime`,
  `x-ai/grok-4.7`, `minimax/minimax-m3`, `mistralai/mistral-large-2512`,
  `meta-llama/llama-4-maverick`, `qwen/qwen3.8-27b:free`.
- SSE: mid-stream upstream failures arrive as one chunk with a
  top-level `error: {code, message}` **and** `choices[0].finish_reason:
  "error"` — it can be the first and only event; the adapter throws with
  the upstream message. Keep-alive comment lines (`: OPENROUTER
  PROCESSING`) precede data lines. Usage rides a trailing content-free
  chunk just before `[DONE]` (finish_reason repeated) — the adapter
  defers its closing chunk, MiMo-style. Model echo is exact, including
  the `:free` suffix and full `vendor/model` id.
- Free tier re-checked post-Stripe-acquisition: unchanged — 20 RPM,
  50 req/day, 1,000/day at ≥10 lifetime credits. New live findings:
  (1) popular `:free` ids share an upstream daily pool → `429
  "temporarily rate-limited upstream"` (`upstream_provider_shared_pool`)
  is pool exhaustion, not key quota; (2) with the shipped
  `data_collection: 'deny'` default, `:free` variants that only exist on
  training-required endpoints (nemotron/liquid/poolside families) answer
  `404 "No endpoints found matching your data policy (Free model
  training)"` — verified-serving free ids: `dots-studio/dots-3-note-preview:free`,
  `inclusionai/ling-3.0-flash-sante:free`, `cohere/north-mini-code:free`.
- `GET /api/v1/key` → `{ data: { label, usage, limit, is_free_tier,
  rate_limit } }` (limit `null` = uncapped); surfaced via
  `GET /v1/ai/providers/openrouter/key-status` and the playground Test
  action's credits line. Live read: usage $0.0019, no limit, non-free tier.
- Live verification: library integration 4/4 (generate + stream through
  `dots-3-note-preview:free`, identity echoes exact on two free ids +
  paid `deepseek-v4.1-flash` with correct self-reports), mimo regression
  4/4; gateway API non-stream + both SSE framings; playground Test ✓ +
  credits line + streaming compare round-trip (41.7 tok/s rendered).

### Reference implementations

CLIProxyAPI/new-api/gpt-load (see Ecosystem status) all treat OpenRouter
as a base-URL+key channel — nothing to reverse-engineer; official docs
are the spec. Watch item resolved: **Stripe announced an OpenRouter
acquisition (~$8B) on 2026-09-19** — pricing and the free tier were
re-checked at implementation time (2026-09-30) and are unchanged.

### Requirements beyond the standard footprint

- Env: `OPENROUTER_API_KEY`, `ENABLE_OPENROUTER_PROVIDER`; optional
  `OPENROUTER_BASE_URL` (regional override), ignored-providers env.
  (Shipped: the first three; the ignore-list env folded into the future
  routing-params work.)
- Playground: company group `openrouter`; humanizer must group
  `vendor/model` ids by vendor for the family picker; a "routing
  preferences" params surface is a later playground iteration.
  (Shipped: own aggregator group + `'openrouter'` hue + hand-drawn icon;
  humanizer groups by the vendor segment — 41 vendor families across
  the live catalog.)
- Curated static models: the current top-20 OpenRouter models (see the
  verified-live id list above) so the sidebar works before the live
  catalog sync lands; `dynamicModelProviders` handles the rest.
- Guide: `OPENROUTER-GUIDE.md` (published) — key acquisition, credit
  limits, free-tier notes, routing prefs, regional gateways, privacy
  flags.
- Integration: live case hitting one `:free` model + one paid model
  (skip when no key). (Shipped + verified 2026-09-30; free picks are
  data-policy-serving ids, see the verified-live block.)

**Effort:** **S–M**. **Risks:** catalog size in the UI; Stripe
acquisition fallout; `finish_reason: "error"` mid-stream semantics.

---

## 4. xAI Grok (`grok` + `grok-web`) — Tier 2

**Why:** frontier vendor; grok-4.7 (released ~2026-09-24; Grok 5 still
in training) at $2/$6 per 1M — competitive with deepseek-v4-pro.
Subscription stack is exactly our use case: web flagship is gated
behind SuperGrok ($30/mo) and SuperGrok Heavy ($300/mo).

### Surface A — official API (`grok`)

- Base `https://api.x.ai/v1` — OpenAI-compatible, **Responses-first**
  (also `/chat/completions`). Auth: Bearer key from console.x.ai. Env
  `XAI_API_KEY` / `GROK_API_KEY` (pick `XAI_API_KEY`; document).
- Model: `grok-4.7` (curate; keep the id map swappable for Grok 5).
  No subscription on the API side; PAYG.

Effort **S** (OpenAIProvider; check Responses-API parity against our
`responses` capability shape — codex already models a Responses surface).

Implementation (2026-10-01, shipped on `feat/grok-connector`): a dedicated
thin `grok-provider.ts` following the deepseek/mimo/openrouter precedent —
NOT the plain `OpenAIProvider` reuse first planned (that class sends
`max_completion_tokens` and lacks `streamChatCompletion`). The adapter
sends `max_tokens`, streams real SSE with `reasoning_content` deltas
forwarded, requests streaming usage via `stream_options:
{include_usage: true}` and syncs `/models` via `dynamicModelProviders`
(imagine/voice families filtered out). The native `responses` capability
was **skipped for v1** — the gateway's chat emulation covers `/v1/responses`
(the openrouter image-generation precedent); documented in the guide's
Trade-offs. Effort **S** as estimated.

Status 2026-10-01: commits e8c630b (core) → 7f3da45 (ai) → 1d09b43
(server) → 031d2e0 (cli) → df9b17c (playground) → fd8ce30 (docs) →
6542e66 (fix: stream_options), then live verification with a funded key.
All three layers pass: offline suites (523 passed / 41 skipped, up from
501/39); `MIAW_INTEGRATION=1` grok cases 2/2 (generate + stream 2.8s,
identity echo 2.6s — echo-only asserts; the full-suite first run also had
transient environment failures on pre-existing web bridges — chatgpt-web
403 cf_clearance, gemini-web/pro slow — both green on retry, unrelated to
this connector); playground Connect drawer shows the Grok card under the
xAI group (Test ✓ 16.9s then 5.2s "ok"), the compare round-trip streams
(`streamGenerate`, deltas + tok/s rendered), and a fake key surfaces the
upstream error verbatim with no silent fallback.

Post-merge crosscheck (2026-10-01, same session): every documented gateway
surface re-verified with real calls — `/v1/models` (602 ids incl. all 8
grok ids), `/v1/chat/completions` non-stream + SSE (usage lands), 
`/v1/messages` non-stream + SSE (Anthropic framing), key-status 501, 
`/v1/ai/schema` descriptor, CLI `setup:status` render, playground Test
re-run, and `/docs/grok` after a `docs:site` rebuild (the gateway serves
the built dist — a stale dist 404s new guide pages). Ops rule recorded in
CLAUDE.md: `npm run dev` rebuilds only core; packages/ai and the docs
site need manual rebuilds.

Live-verified constants (2026-10-01, funded key): `/models` lists exactly
13 ids — 8 chat-servable text ids (`grok-4.7`, `grok-4.6`, `grok-4.5`,
`grok-4.3`, the dated `grok-4.20-0309-{reasoning,non-reasoning}`,
`grok-4.20-multi-agent-0309`, `grok-build-0.1`) plus 5 `grok-imagine-*`
image/video ids the dynamic filter drops; **no separate fast/coding model
id exists** (the pricing page's "Grok 4.7 Fast" is a billing multiplier,
not an id — nothing extra to curate). grok-4.7 **thinks by default**
(`reasoning_content` deltas stream; reasoning tokens bill even for 1-token
answers) and xAI serves a ~1.2k server-side default system prompt (a
trivial prompt reports ~1249 prompt tokens, mostly cached). Streaming
usage is omitted unless `stream_options: {include_usage: true}` is sent;
when requested it rides a trailing **choices-empty** chunk just before
`[DONE]` (OpenAI convention; the adapter defers its closing chunk,
MiMo-style). A bad key answers **400 `invalid-argument` "Incorrect API key
provided…"** (not 401), surfaced verbatim. Identity self-report: "I'm
Grok, built by xAI." (model echo exact; family asserted only until more
runs confirm). Pricing re-confirmed on docs.x.ai: grok-4.7 $2/$6 per 1M
under 200k prompt tokens, cached input $0.50.

### Surface B — web chat (`grok-web`) — SHIPPED + LIVE-VERIFIED 2026-10-04

- URL `grok.com`. X/Google/email SSO all work (captured live). The
  pre-ship tier assumption above was **outdated**: a free account
  completes BOTH `fast` and `auto` turns with content (verified through
  the shipped transport; `response.created` echoes the requested mode),
  while `expert`/`heavy` answer `response.done status:"incomplete"` —
  subscription-gated, left un-curated. Curated list: grok-chat-fast,
  grok-chat-fast-thinking, grok-chat-auto, grok-chat-auto-thinking
  (`:thinking` surfaces the notetaker channel as reasoning_content).
- Protocol (live-captured 2026-10-04): NOT SSE and NOT the REST
  `conversations/new` flow the references describe — the chat runs over
  the **WebSocket gateway** `wss://grok.com/ws/mgw/?uid=<userId>`
  (session.create → response.create with the minted session_id patched
  in; `response.chunk` frames carry text by channel —
  CHANNEL_ASSISTANT_RESPONSE vs CHANNEL_ASSISTANT_NOTETAKER_HEADER;
  `response.done` is the only completion signal; **no usage** on the
  surface). Auth = `sso` (+ `sso-rw`) cookies; the `x-statsig-id` header
  the REST endpoints demand is never asked for on the WS handshake
  (browser WS sets no headers), and `castle_request_token` is omittable
  (grok2api-proven, re-verified live).
- Transport: **resident Chrome on the login profile** (chatgpt-web
  pattern) with an in-page WebSocket bridge per turn — real TLS, real
  cookies, frames relayed as NDJSON through the `__miawGrokChunk`
  binding. `GROK_WEB_TRANSPORT=node` warns honestly and stays on the
  browser (node cannot speak a Cloudflare-fronted WS gateway).
- Session capture: headful `npm run auth:grok-web` on persistent
  `.grok-web-profile` (sso/sso-rw + uid harvest, WS-frame recording into
  a redacted manifest); session blob → `.grok-web-token.env` (0600) —
  **the blob is the durable credential** (the sso cookies are
  session-scoped and never persist to the profile disk — the agent
  re-seeds from the blob on every launch; the profile keeps the
  Cloudflare clearance).

Status 2026-10-04: shipped on `feat/grok-web-connector`, 7 commits —
bd088bf (core) → 667054d (ai) → 440a54d (curation fix: auto verified
free-reachable) → 34f0723 (server) → 4f0fcfc (cli) → 1541a03
(playground) → docs. All three layers pass: offline 706/57 (baseline
681/54, +25); `MIAW_INTEGRATION=1` grok-web 4/4 — generate + stream
(14.3s cold with the resident-browser launch and the 8s anti-burst gap)
and three identity echoes (fast, fast:thinking, auto; echo carries the
requested mode); live probes verified the honest paths (bogus sso →
loud `GrokWebBlockedError` naming Cloudflare-or-session rejection with
re-capture guidance; expert/heavy → `incomplete`, un-curated; multi-turn
flatten recalls across turns); playground E2E — grok-web card in the
xAI group, Grok Chat Fast Thinking answered "miaw grok web ok" in 9.16s
through the UI. Post-merge crosscheck round: full HTTP surface
re-verified live including the /v1/messages Anthropic bridge both ways,
Connect drawer card + a 5.27s warm round-trip, error-classification
hardening (status codes only from structured fields) + docs catch-up
(keys-and-tokens six-bridge table, configuration env rows). Full wire
record: `docs/GROK-WEB-RESEARCH.md` (internal, srcExclude — which also
gained the missing `DEEPSEEK-WEB-RESEARCH.md` entry as fix-forward).

### Reference implementations

| Repo | Activity | License | Technique | Adoption |
| --- | --- | --- | --- | --- |
| `chenyme/grok2api` | **7.7k★, pushed 2026-09-21, active** | MIT | Go; pools Grok Build OAuth / Web SSO / Console SSO tokens; OpenAI **+ Anthropic** compatible output; registration tooling cluster around it | **Primary reference — port the SSO flow; consider the token-pool design** |

### Requirements beyond the standard footprint

- Env: `XAI_API_KEY`, `GROK_WEB_SESSION`, `GROK_WEB_TRANSPORT`,
  enable flags. New company `xai` + brand icon (X/xAI logo).
- Resident agent `grok-web-agent.ts` (clone of chatgpt-web-agent
  with grok.com parked page), login capture → `.grok-web-token.env`.
- Model honesty: web free tier ≠ flagship — the models list must
  reflect what the *account tier* can actually reach, and errors must
  surface tier-gating honestly (402-style messaging).
- Guides: `GROK-GUIDE.md` (served at `/docs/grok`; the Part C prompt block
  used to say `XAI-GROK-GUIDE.md` — renamed to match the provider id like
  deepseek/mimo/openrouter) + `GROK-WEB-GUIDE.md` + internal
  research doc. Integration: live API case; web case via resident
  browser.

**Effort:** `grok` S; `grok-web` **M–L** (Cloudflare + resident
browser, but the grok2api reference is excellent and active).

---

## 5. Moonshot Kimi (`kimi` + `kimi-web`) — Tier 2

**Why:** Kimi K3 (2.8T params) is the best open-source model on Arena
(#16 overall, top open-weight); strong coding-agent following. Both API
and web surfaces are well documented by reverse engineers.

### Surface A — official API (`kimi`)

- Platform `platform.kimi.ai` (platform.moonshot.ai 301s there); keys
  from the console. **kimi-k3 requires a minimum $1 top-up.**
- Bases: `https://api.moonshot.ai/v1` (international, OpenAI-
  compatible) and `https://api.moonshot.cn/v1` (China).
  **Anthropic-compatible:** `https://api.moonshot.ai/anthropic` and
  `https://api.moonshot.cn/anthropic` (widely documented for Claude
  Code via `ANTHROPIC_BASE_URL`; **live-verified 2026-10-05** and
  wired natively — see the cross-cutting note above).
- Models/pricing (per 1M): `kimi-k3` — $3.00 in / $15.00 out
  (cache-hit $0.30; cache-write $3.00 5-min / $6.00 1-h; 1M ctx, no
  long-context surcharge); `kimi-k2.7-code` $0.95/$4.00 (hit $0.19,
  262k ctx); `kimi-k2.7-code-highspeed` $1.90/$8.00. `moonshot-v1`
  deprecated. Web-search tool $0.002–$0.003/call.
- PAYG only (subscriptions live on the consumer/Kimi Code side).

Effort **S** (OpenAIProvider; optionally the Anthropic-compat routing).

Implementation (2026-10-01, shipped on `feat/kimi-connector`): a dedicated
thin `kimi-provider.ts` following the deepseek/mimo/openrouter/grok
precedent — NOT the plain `OpenAIProvider` reuse the spec first assumed
(that class sends `max_completion_tokens` and lacks
`streamChatCompletion`). The adapter sends `max_tokens`, streams real SSE
with `reasoning_content` deltas forwarded, requests streaming usage via
`stream_options: {include_usage: true}` from the first call (grok
precedent), defers its closing chunk to the end of the stream, and
allowlists the dynamic `/models` sync to the curated trio
(`KIMI_CURATED_MODELS`). The Anthropic-compatible `/anthropic` upstream
endpoint **shipped 2026-10-05** on `feat/anthropic-native-surfaces`
(kimi commit c86c4f0) — native `/v1/messages`, CN twin derivation,
RPM-3 retry ladder in the live cases; see the cross-cutting note above
for live constants. The `KIMI_BASE_URL` override covers the China endpoint
(`api.moonshot.cn/v1`). Effort **S** as estimated.

Status 2026-10-01: commits 2cdb7c9 (core) → e5b58bc (ai) → 8affda6
(server) → 289e752 (cli) → 8ac49bc (playground) → af7cf1a (docs) →
9186d36 (fix: catalog comments to match the live listing), then live
verification with a funded key. All three layers pass: offline suites
(545 passed / 43 skipped, up from 523/41); `MIAW_INTEGRATION=1` kimi
cases 2/2 (generate 1.5s + stream 13 deltas on kimi-k2.7-code, identity
echo exact); playground Connect drawer shows the Kimi API card under the
new Moonshot AI group (Test ✓ 7.9s "ok" with the real key; a fake key
surfaces the upstream error verbatim), and the compare round-trip streams
(1.95s, 57.9 tok/s rendered). E2E gotcha: the playground dist also needs
`npm run playground:build` before UI runs — `npm run dev` rebuilds core
only.

Live-verified constants (2026-10-01, funded key): `/models` lists exactly
4 chat ids — the curated `kimi-k3` / `kimi-k2.7-code` /
`kimi-k2.7-code-highspeed` plus the previous-gen `kimi-k2.6` (262k ctx,
reasoning) that the allowlist drops; **no `moonshot-v1-*` ids are listed
upstream anymore**. kimi-k3 metadata confirms 1M context, thinking-only
(`supports_thinking_type: "only"`), reasoning efforts low/high/max with
default **max**; **the $1 top-up gate did not fire** on the funded
account (k3 answered "miaw k3 ok" on the first call). Non-stream
responses carry `message.reasoning_content` alongside `content`, and
usage includes `completion_tokens_details.reasoning_tokens` +
`prompt_tokens_details.cache_write_tokens` (streams also report
`cached_tokens`). Streaming: role chunk first, `reasoning_content`
deltas before content, the finish_reason chunk carries usage **inline**,
and a trailing **choices-empty** usage chunk rides just before `[DONE]`
(OpenAI convention — the deferred closing chunk lands on it,
MiMo/grok-style). A bad key answers **401 `invalid_authentication_error`
"Invalid Authentication"** (not grok's 400), surfaced verbatim. Identity
self-report: "I was created by Moonshot AI and belong to the Kimi model
family." (echo exact; family asserted only until more runs confirm).

Post-merge crosscheck (2026-10-01, follow-up session): every documented
gateway surface re-verified with real calls — `/v1/models` (exactly the
curated kimi ids), `/v1/chat/completions` non-stream + SSE (the
deferred-close usage chunk lands through the gateway's own SSE
re-framing), `/v1/messages` non-stream + SSE (full Anthropic event
framing), key-status 501 `key_status_unsupported`, `/v1/ai/providers` +
`/v1/ai/schema` descriptor, CLI `setup:status` render, playground Test +
streamed compare round-trip, and `/docs/kimi` after a `docs:site`
rebuild. A full `MIAW_INTEGRATION=1` run passed kimi 2/2 (3.2s generate +
stream, 1.8s identity); the pre-existing web-bridge transients from the
grok session recurred on unrelated providers (chatgpt-web 403
cf_clearance — its generate case passed on retry, gemini-web/pro hang
while gemini-web/auto passed, mimo-v2.6-pro-ultraspeed upstream 500) —
none touch this connector. Guide gaps closed: the `/v1/messages` client
example and the key-status 501 row added; the moonshot-v1 trade-off note
reworded to the kimi-k2.6 reality.

### Surface B — web chat (`kimi-web`) — SHIPPED + LIVE-VERIFIED 2026-10-04

- URL `kimi.com` — which **routes international accounts to
  `www.kimi.ai`** client-side (both hosts serve the same app; the CN
  door stays on kimi.com). Free tier ("Adagio", `membershipLevel:
  LEVEL_FREE`) + memberships. The connector's base is
  `https://www.kimi.ai`.
- Protocol (live-captured 2026-10-04): NOT plain REST/SSE — the chat
  is the **Connect protocol** (gRPC-JSON over HTTP): `POST
  /apiv2/kimi.gateway.chat.v1.ChatService/Chat` with
  `application/connect+json` + `Connect-Protocol-Version: 1`; the
  request is one connect frame (`0x00` + BE32 length + compact JSON),
  the response a framed event stream where `block.think.content` /
  `block.text.content` masks split reasoning from content, and
  `message.status MESSAGE_STATUS_COMPLETED` + `done` close the turn.
  **No usage on the surface.** The model selector is
  `options.model` + `scenario` — kimi2api's `SCENARIO_K2D5` shape is
  outdated (and every roadmap-observed `kimi-k2.6*` id is dead).
- **Token refresh (core, verified live)**: both tokens are JWTs
  (claims `app_id:"kimi"`, `typ:"access"|"refresh"`). Exchange =
  `GET /api/auth/token/refresh` with Bearer refresh →
  `{access_token}`; browser-minted access tokens live 900s but
  **refresh-minted ones live ~30 days** (written back to the token
  file); refresh token ~90 days. 401s classify on status +
  `code:"unauthenticated"`; one forced refresh-and-retry; a failed
  exchange = honest `KimiWebSessionExpiredError` (auth:kimi-web).
- **Plain node fetch passes** (Cloudflare fronts the host but never
  challenged the probes): minimal headers — Bearer, connect+json,
  connect-protocol-version, `x-msh-platform: web`, `x-msh-device-id`
  (the browser's real one is harvested + replayed), origin/referer.
  No cookies, no `x-msh-shield-data`, no `x-traffic-id` needed.
  `KIMI_WEB_TRANSPORT=browser` is a reserved knob that warns honestly.
- **Models (live GetAvailableModels on the free account)**: exactly
  `k2d6-chat` ("Instant", SCENARIO_CHAT, efforts NONE|LOW),
  `k3-agent` (K3, SCENARIO_OK_COMPUTER + `kimiplusId:"ok-computer"`,
  thinking-only efforts LOW|HIGH|MAX), `k28-agent-preview`. Curated:
  `kimi-web/kimi-chat` + `/kimi-chat-thinking` (`:thinking` suffix)
  + `/kimi-k3` — **K3 completes on the free tier** (think+text
  verified live); K2.8 Preview answers `resource_exhausted`
  ("Too many people are chatting with Kimi; a subscription will
  grant you priority…", base64-protobuf detail decoded and quoted) →
  un-curated, honest `KimiWebTierError`.
- Anti-abuse: 429 + `Retry-After` (delay seconds or HTTP-date) →
  `KimiWebRateLimitError` naming the retry time; per-account
  device-id/concurrency throttling (device id replayed from the
  capture); no PoW/captcha observed. Single-user framing in the
  guide (K3 account-sharing crackdowns).
- Session capture: headful `npm run auth:kimi-web` on persistent
  `.kimi-web-profile`; tokens lifted from BOTH live `/apiv2` traffic
  and the `access_token`/`refresh_token` localStorage keys; the
  session blob lands in `.kimi-web-token.env` (0600).

Status 2026-10-04: shipped on `feat/kimi-web-connector`, 6 commits —
05d3203 (core) → d6961ee (ai) → bc79b3f (server) → 857af16 (cli) →
8dc6f46 (playground) → 163714f (docs). All three layers pass: offline
745 passed / 64 skipped (baseline 709/58, +36); `MIAW_INTEGRATION=1`
kimi-web 8/8 — generate 2.6s + stream 13 deltas on kimi-chat, identity
echoes exact on all three curated ids (K3 self-reports "I'm Kimi K3,
developed by Moonshot AI"), multi-turn flatten recalls the codename,
bogus token → real refresh attempt → honest KimiWebSessionExpiredError
(329ms); playground E2E — Kimi Web card in the Moonshot group (23rd
platform), card Test "✓ works · 2.9 s", streamed round-trip "miaw kimi
web ok" in 3.15s, and the refresh write-back verified live (the token
file's access token went from the expired 900s browser token to a
fresh 30-day mint). Full wire record in `docs/KIMI-WEB-RESEARCH.md`
(internal, srcExclude). Post-merge crosscheck round (same day):
best-effort `ChatService/DeleteChat` cleanup after every turn
(live-probed `{chatId}` → 200; the guide's history trade-off
rewritten), structured-first HTTP error classification (bare HTML 403
no longer masquerades as a tier error), keys-and-tokens.md
seven-bridge table caught up; kimi-web deliberately stays OUT of
`dynamicModelProviders` (the live catalog would surface the
free-tier-gated k28 id).

### Reference implementations

| Repo | Activity | License | Technique | Adoption |
| --- | --- | --- | --- | --- |
| `chopper1026/kimi2api` | 240★, May 2026 | MIT | Python/FastAPI + React admin; refresh-token auth, account pool w/ per-account device ids/concurrency/intervals, unhealthy-account marking, OpenAI output | **Port** (primary) |
| `ForgetMeAI/FreeKimiAPI` | 30★, Jun 2026 | — | OpenAI **+ Anthropic** compatible local proxy | Secondary (Anthropic-compat reference) |
| `izaart95-jpg/KimiFreeAPI` | 27★, Sep 2026, Go | — | Go (same lineage as our glm-free-api sidecar) | Sidecar fallback option |
| `xiaoY233/Kimi-Free-API` | 60★, Feb 2026 | — | TS fork of the purged original (streaming, search, image parsing) | Historical reference |
| `LLM-Red-Team/kimi-cc` | 1.7k★, Jul 2025 | — | Claude Code via official API (stale models) | Claude-Code wiring reference |

### Requirements beyond the standard footprint (as specced; shipped form above)

- Env: `KIMI_API_KEY` (the `MOONSHOT_API_KEY` alias from the spec was
  not needed), `KIMI_WEB_TOKEN`, `KIMI_WEB_BASE_URL`,
  `KIMI_WEB_TRANSPORT` (reserved), enable flags. Company group
  `moonshot` reused by the kimi-web card (KW monogram); no humanize
  rule needed (generic segment humanizer renders the curated ids).
- `kimi-web-provider.ts` (shipped): connect-frame codec, token
  refresh exchange with write-back + 401-retry, framed-stream delta
  parser with thinking/content split, 429/Retry-After honoring with
  honest "rate-limited, retry at T" errors, tier-gate decoding.
- Guides + integration tests mirroring the deepseek-web checklist.

**Effort:** `kimi` S; `kimi-web` **M** as estimated — the token
exchange and throttle UX were indeed the work; no anti-bot walls
materialized (node fetch passes). **Risks:** account-sharing crackdowns
(strict single-user framing shipped in the guide); model-id churn
(the spec's observed ids were ALL dead at capture — the
`KIMI_WEB_MODEL_SPECS` pin is the churn hedge).

---

## 6. Tencent Hunyuan (`hunyuan`) — Tier 2, API only

**Why:** #4 weekly (Hy4-preview 9.64T) and **#2 monthly (56.4T)** on
OpenRouter; Tencent is a top-5 vendor we have zero coverage of.

### Surface A — official API

- Base `https://api.hunyuan.cloud.tencent.com/v1` — **OpenAI-
  compatible** (Bearer auth; OpenAI SDK `base_url` swap). This is the
  new-style endpoint; the legacy TC3-signed `hunyuan.tencentcloudapi.com`
  OpenAPI **decommissions 2026-12-21** — do not build on it, and note
  the deadline in the guide for users on old keys.
- Curated models: `hy4-preview` (+ whatever the live `/models`
  returns — add to `dynamicModelProviders` if the endpoint supports
  it). Newer models are reportedly migrating to a login-walled
  "TokenHub" (unverified) — verify at implementation; OpenRouter's
  official Tencent endpoint is the fallback comparison.
- Pricing: standard PAYG (verify on the console at implementation —
  not re-confirmed this session).

Effort **S** — plain `OpenAIProvider`.

### Surface B — web chat (deferred / optional)

Yuanbao (`yuanbao.tencent.com`) reverse engineering exists —
`chenwr727/yuanbao-free-api` (273★, MIT, **Playwright + x-uskey
interception**) and `zhangjianqiang123/hy3-proxy` (pure HTTP via
copilot.tencent.com WorkBuddy's OpenAI-shaped `/v2/chat/completions`,
free hy3 trial — interesting: that inner endpoint is itself
OpenAI-shaped). Defer: official API + OpenRouter cover the demand;
revisit only if users ask for free-tier riding. Record the references
here so a future session starts warm.

### Requirements beyond the standard footprint

- Env: `HUNYUAN_API_KEY`, `ENABLE_HUNYUAN_PROVIDER`. Company group
  `tencent` + icon; humanize `hy*`.
- Guide notes: legacy-API decommission deadline (2026-12-21), CN-
  account signup caveats.
- Integration: live chat + stream case.

**Implementation** — merged to main with `--no-ff` (7 commits
`b4ed069..21dbaea`, merge `db4a735`, 2026-10-02; merged on the user's
explicit call with the error-path layer verified and the real-key
happy path still pending — finish it fix-forward when the key
arrives): a dedicated
`HunyuanProvider` cloned from the kimi template (NOT the plain
`OpenAIProvider` first planned — the same divergence deepseek, mimo,
openrouter, grok, and kimi all took: `max_tokens` body,
`stream_options.include_usage` from the first call, `reasoning_content`
forwarded, deferred closing chunk, upstream bodies surfaced verbatim).
Curated trio `hy4-preview` / `hy3` / `hy3-preview` (docs-backed via the
TokenHub 混元调用指南, cloud.tencent.com/document/product/1823/132252)
with a `HUNYUAN_CURATED_MODELS` allowlist on the dynamic sync.
Playground: `tencent` company group with hue `#12b7f5` — Tencent's
corporate `#0052D9` sits perceptually too close to moonshot's `#0059ff`
— and the Simple Icons **QQ** mark (Simple Icons has no corporate
Tencent icon; `tencent`/`tencentqq`/`tencentcloud` slugs all 404).
Humanize: `hy` version-marker rule (`hunyuan/hy4-preview` → "Hunyuan
Hy4 Preview", family "Hunyuan Preview"; bare `hy<digit>` ids get the
Hunyuan brand prefix restored).

**Verification status (2026-10-02)** — offline suites green (567
passed / 45 skipped vs the 545/43 branch baseline), typecheck clean,
review gate APPROVE (one P2 guide typo, fixed). **Live-verified without
a key:** the bad-key shape is 401 (kimi-style, not grok's 400) whose
body is surfaced verbatim at every layer — direct curl, the gateway's
`/v1/chat/completions` non-stream AND stream (the stream error is
raised pre-SSE and returned as the JSON error envelope), and the
playground Test action (screenshot `hu2b_hunyuan_card_error_state.png`).
`/v1/models` serves the curated set through the gateway. **International
correction (2026-10-02, the repo owner's account is on
tencentcloud.com): the spec's `api.hunyuan.cloud.tencent.com/v1` base is
the CN Hunyuan-console surface — Tencent actually runs three, tied to
separate account systems.** The connector now defaults to the
international TokenHub gateway `tokenhub-intl.tencentcloudmaas.com/v1`
(intl docs product/1300: keys at console.tencentcloud.com/tokenhub/apikey,
region-scoped; intl bad key live-verified as gateway-style 401
`401002` `authentication_error`, `source: "gateway"`). CN surfaces
(hunyuan-console `api.hunyuan.cloud.tencent.com/v1`, OpenAI-style 401
`invalid_api_key` — live-verified — and CN TokenHub
`tokenhub.tencentmaas.com/v1`, gateway-style errors) stay reachable via
`HUNYUAN_BASE_URL`. The intl docs list hy4-preview (1M ctx, 64k max out)
+ hy3 only — no hy3-preview — and put the thinking default at **high**
(the CN doc says low for hy3/hy3-preview): the static registry trimmed
to the intl duo, hy3-preview stays in the dynamic allowlist for CN
surfaces. Legacy TC3 SecretId/SecretKey pairs confirmed NOT to work as
Bearer keys on any surface (live 401). MIAW_INTEGRATION=1
ran with the hunyuan cases skipping gracefully (no creds) while the 14
configured providers passed real generate+stream calls; the one live
failure (chatgpt-web identity, Cloudflare 403 on a stale
`cf_clearance`) is environmental and untouched by this connector.
Playground E2E passed: tencent group + humanized rows in the sidebar,
QQ icon in the Connect drawer, honest-error Test action, a real kimi
chat round-trip through the web UI, and `/docs/hunyuan` serving the
guide. **LIVE-VERIFIED 2026-10-02 (intl TokenHub, funded `sk-…` key,
Singapore):** the live `GET /models` listing is **86 ids spanning every
vendor TokenHub intl brokers** (deepseek/glm/kimi/mimo/minimax + 3D/
video/image/audio/speech families) — among hy\* chat ids exactly `hy3`
and `hy4-preview` (no `hy3-preview` intl, as the docs said); the
`HUNYUAN_CURATED_MODELS` allowlist filters that multi-vendor catalog
down to the Hunyuan pair correctly, and the gateway's dynamic sync
serves exactly those two. Live chat constants: **non-stream** — model
echo `hy4-preview`, `reasoning_content` present in the message
(thinking default **high**), usage with `completion_tokens_details.
reasoning_tokens` + `prompt_tokens_details.cached_tokens`; **stream** —
role frame (`delta:{role}` only) → `reasoning_content` deltas → content
deltas → finish_reason frame → **trailing choices-EMPTY usage chunk**
(usage rides ONLY there — no inline copy on the finish frame, unlike
Moonshot's double-report — then `[DONE]`), so the deferred closing
chunk carries it unchanged. **Thinking latency scales with
`max_tokens`**: a 16384 budget ran 175-300s+ on trivial prompts; 4096
answers in ~3-7s (integration cases budgeted 4096 / 300s envelope,
commit `e8d42fd`). `MIAW_INTEGRATION=1` hunyuan 2/2 (generate+stream
`in=28 out=79`; identity echo ✓ 5.6-8s; the one-off zai-web sidecar
race and the recurring chatgpt-web Cloudflare 403 are environmental).
Playground E2E passed with the real key: Test action "✓ works", real
streamed chat round-trip through the web UI (screenshots
`hu5_hunyuan_card_test_ok.png` / `hu6_hunyuan_chat_roundtrip.png`),
gateway non-stream round-trip with usage mapping. **Operational
findings worth keeping:** TokenHub gates every model behind a
separately-enabled **Online Inference Service** — the debug trail was
402 `401006` `CodeInvalidEndpoint` on all models → the console showed
the services **Stopped/Insufficient Balance** → after topping up they
must be **manually re-enabled** ("recharge, then re-enable" per the
error-codes doc); hy3 stayed gated until separately enabled while
hy4-preview worked. Bad-key shapes stay as recorded above per surface.
No follow-ups left open for this connector.

**Re-verified end-to-end 2026-10-06** (crosscheck round on main at
`1ecb03b`, same funded key still in `.env`, no code changes needed):
live `GET /models` unchanged (86 ids, hy\* chat still exactly `hy3` +
`hy4-preview`, allowlist + gateway dynamic sync serve the duo);
`MIAW_INTEGRATION=1` hunyuan 2/2 (generate 2.6s `in=28 out=41`, stream
4 deltas, identity echo); gateway non-stream round-trip (model echo,
usage) and SSE round-trip (role frame → 70 reasoning deltas → content →
trailing-only usage → `[DONE]`); playground card Test "✓ works · 1.5 s"
and a real streamed round-trip through the web UI (3.95 s, 83 out
tokens). Offline baseline 970/95 unchanged. The optional
`HUNYUAN_BASE_URL` CN-surface switch stays unexercised (no CN key).

**Crosscheck round (same day)** — standard-footprint checklist re-ticked
against the code, every layer wired (core provider/types/providers/
models/credentials/aggregator/barrel, ai catalog, cli flows, playground
company/meta/links/QQ icon/humanize, docs rewrites + sidebar,
`.env.example`, and the configuration.md row — already present, so the
old "missing rows" backlog note is stale); the five kimi-template
behaviors confirmed in the provider source (`max_tokens` body,
`stream_options.include_usage` first call, `reasoning_content`
forwarded, deferred closing chunk, verbatim error bodies). One drift
fixed: the `baseUrl` option's JSDoc still named the pre-`c7d1047` CN
default instead of the intl gateway. Live additions this round:
`/v1/messages` round-trip verified (translated through chat, Anthropic
usage shape), docs site rebuilt so `/docs/hunyuan` serves the deduped
guide, card Test ✓ 1.5 s again, and a two-column UI run — hy4-preview
answered exactly (4.21 s) while **hy3's Online Inference Service gate
came back OFF (402 `401006` on both paths, surfaced verbatim in its own
column)**: services drift to Stopped on their own, hy4-preview is
unaffected, and re-enabling hy3 in the console
(console.tencentcloud.com/tokenhub/inference) is an account-side action
for the repo owner — not a connector bug; the guide's Common Failures
row already covers it.

**Effort:** **S**. **Risks:** TokenHub migration gating new models;
CN-console signup friction.

---

## 7. MiniMax (`minimax` + `minimax-web`) — Tier 3

**Why:** M3 open-weight flagship with an official **Anthropic
endpoint and a Token Plan subscription** ($22/$55/$132 per month) —
the exact zai-subscription shape; topped OpenRouter mid-2026.

### Surface A — official API + Token Plan (`minimax`)

- Platform `platform.minimax.io` (intl; CN uses the `minimaxi.com`
  family). Key types: PAYG **API Key** or **Subscription Key**
  (Billing → Token Plan; activates with a seat).
- Bases: `https://api.minimax.io/v1` (OpenAI-compatible
  `/chat/completions` + **Responses endpoint**) and
  `https://api.minimax.io/anthropic` (official, full surface incl.
  prompt caching + model list) — the `/anthropic` surface **shipped
  natively 2026-10-05** on `feat/anthropic-native-surfaces` (minimax
  commit d2fce7b); see the cross-cutting note above for live constants.
- Models/pricing (per 1M, PAYG): **M3** — ≤512k tier $0.30 in / $1.20
  out / $0.06 cache-read (listed as "permanent 50% off" from
  $0.60/$2.40); >512k tier doubles; `service_tier: priority` 1.5×.
  M2.7 $0.30/$1.20; M2.7-highspeed $0.60/$2.40; M2.5 legacy.
  **M3.1-Flash-Preview is Token-Plan/MiniMax-Code-only for now.**
- Token Plan: Plus $22 / Max $55 / Ultra $132 per month — flat fee,
  usage metered at PAYG-equivalent rates, 5-hour rolling + weekly
  windows (the GLM Coding Plan model); vendor guides exist for Claude
  Code, Cursor, TRAE, OpenClaw, Hermes Agent.

Implementation: PAYG via a thin `MinimaxProvider` (**S**) — the
kimi-clone lineage (hunyuan pattern), NOT `OpenAIProvider` reuse; the
roadmap's original OpenAIProvider note was wrong for the same reason as
deepseek's (per-adapter SSE/usage/reasoning handling is the point).
**LIVE-VERIFIED 2026-10-02, all three layers** (funded key ***3NhU
in `.env`; commits aee2153..e72fecb + docs):

- `/models` (PAYG intl): 8 ids, canonical casing **CAPITALIZED** —
  `MiniMax-M2`, `M2.1`, `M2.1-highspeed`, `M2.5`, `M2.5-highspeed`,
  `M2.7`, `M2.7-highspeed`, `M3`. Chat accepts ids
  case-insensitively (lowercase works) but echoes canonical casing —
  the allowlist must be exact-cased. Curated pair: `MiniMax-M3` +
  `MiniMax-M2.7` (gateway ids `minimax/MiniMax-M3`,
  `minimax/MiniMax-M2.7`); M2/M2.1/M2.5 + highspeed variants stay
  un-curated. **No `GroupId` needed** on this surface (the roadmap's
  "verify" is resolved: bare Bearer key suffices). M3.1-Flash-Preview
  does not appear on the PAYG catalog (Token-Plan-only, as suspected).
- **Reasoning format differs from kimi/hunyuan**: NO upstream
  `reasoning_content` field — reasoning rides INLINE in `content`
  wrapped in a leading `<think>…</think>` block. The adapter splits it
  (stream → `reasoning_content` deltas with a tag-splitting holdback
  buffer; non-stream → answer-only content). **Reasoning SHARES
  `max_tokens`**: a 64 cap returned `finish_reason: "length"` with all
  tokens spent on reasoning (empty answer) — cases budgeted 4096/300s
  envelope + 16384 identity, hunyuan precedent.
- **SSE shape**: role frame → coarse content deltas (whole think +
  answer in a few large chunks, ~2-3s trivial prompts at 4096) →
  finish_reason rides the last content delta → usage rides ONLY the
  trailing choices-empty chunk (content chunks carry `usage: null`) →
  **stream ends WITHOUT `data: [DONE]`** (post-loop deferred close
  carries usage). Usage: `prompt_tokens`/`completion_tokens` +
  `completion_tokens_details.reasoning_tokens` +
  `prompt_tokens_details.cached_tokens`; responses also carry
  `service_tier` and MiniMax's legacy `base_resp: {status_code: 0}`
  envelope (ignored).
- **Bad key**: HTTP 401, MiniMax's OWN envelope (not OpenAI's):
  `{"type":"error","error":{"type":"authorized_error","message":"login
  fail: Please carry the API secret key in the 'Authorization' field of
  the request header (1004)","http_code":"401"},"request_id":…}` —
  `http_code` is a STRING in the body; surfaced verbatim.
- Verification: offline 592 passed / 47 skipped (22 minimax tests);
  `MIAW_INTEGRATION=1` minimax generate (2.3s) + stream + identity
  (echo `MiniMax-M3`, self-report "created by MiniMax, MiniMax-M3 model
  family") all pass; playground Test "✓ works · 3.3 s", real streamed
  web-UI round-trip (2.3s, 12.6 tok/s, clean answer), gateway non-stream
  + `/v1/messages` translation clean.

**Token Plan (live-verified 2026-10-06).** Shipped as its own
`minimax-token-plan` provider (commit 81abe21) — a `MinimaxTokenPlanProvider`
**subclass of `MinimaxProvider`** (same protocol; only id, credential hint,
curated catalog, and the keyStatus surface differ — the
zai-subscription/zai-web twin-connector precedent), NOT qwencloud-style
in-provider key routing (both key types share one base and one protocol, so
a single credential slot cannot serve both catalogs unambiguously). Own env
`MINIMAX_TOKEN_PLAN_API_KEY` (never overloaded onto `MINIMAX_API_KEY`) +
`ENABLE_MINIMAX_TOKEN_PLAN_PROVIDER`; curated trio `MiniMax-M3`,
`MiniMax-M2.7`, `MiniMax-M3.1-Flash-Preview` (gateway ids prefixed
`minimax-token-plan/`); `keyStatus` maps the quota-window endpoint onto
`ProviderKeyStatus.detail` ("5h window N% left (resets …) · weekly N%
left"). Constants, all probed with the real Subscription Key:

- Subscription Key authenticates on the SAME `api.minimax.io/v1` +
  `/anthropic` bases with the same Bearer header (prefix `sk-cp-`); docs
  and probes agree it is NOT interchangeable with the PAYG API key — the
  catalog is key-gated (M3.1-Flash-Preview 200 vs PAYG 400 `2013`).
- `/models` returns the identical 8 PAYG ids under both key types — the
  Token-Plan-only id is NEVER listed; the provider's `listModels` appends
  it and the aggregator allowlist keeps the curated trio.
- Chat + SSE shapes byte-identical to the PAYG surface (inline think-tag
  reasoning on M3, trailing choices-empty usage chunk, no `[DONE]`);
  M3.1-Flash-Preview answers WITHOUT inline reasoning on `/v1` but emits
  proper Anthropic thinking blocks (signature + `thinking_tokens`) on
  `/anthropic`.
- Quota endpoint `GET www.minimax.io/v1/token_plan/remains` → one
  `general` pool: 5h rolling window (`end_time` epoch ms, remaining
  percent) + weekly window side by side; wired as `keyStatus`
  (`ProviderKeyStatus.detail`, playground Test line "5h window N% left
  (resets …) · weekly N% left").
- Window exhaustion = documented error code **2056** "usage limit exceeded
  — Please wait for the resource release in the next 5-hour window"; live
  body unobserved (not forceable), errors surface verbatim.
- Bad key = 401: PAYG-style own envelope on `/v1` (`authorized_error`
  1004), Anthropic-style envelope on `/anthropic` (`authentication_error`
  + "login fail: … 'X-Api-Key' …") — both live-recorded.

### Surface B — web (`minimax-web`) — clean-room required

- Consumer surface: **MiniMax Agent** `agent.minimax.io` (intl) /
  `agent.minimaxi.com` (CN) + MaxClaw persistent agents. Free tier
  with limits; paid consumer plans exist.
- Protocol (per references): auth = JWT `_token` from localStorage;
  requests additionally require **two MD5-based signatures
  (`x-signature`, `yy`) extracted from the web JS bundle**, a
  synthetic fingerprint (uuid, numeric `device_id`, screen size), and
  a `realUserID` that differs from the JWT user id. SSE chat streams
  to `agent-stream.minimax.io`. International endpoint reportedly
  requires an **overseas proxy exit IP**. No PoW/captcha. Models
  behind it (registry re-checked 2026-10-22): `minimax-m3`,
  `minimax-m3-thinking`, `minimax-m3.1-flash` (the -Preview id
  graduated 2026-10-22; the M2.7 pair left the free registry).
- This is the most fingerprint-heavy web target in the queue —
  signature extraction from a rotating JS bundle means real churn
  risk. Only build if the API + Token Plan surfaces leave demand
  (e.g. M3.1-Flash-Preview exclusivity is a reason).

**Status 2026-10-05: shipped on `feat/minimax-web-connector` — all three
verification layers pass (offline 821/77; MIAW_INTEGRATION live; playground
E2E).** Live-verified constants: chat = POST
`agent-stream.minimax.io/minimax-cloud/api/v1/session/{id}/message` (SSE)
behind POST `agent.minimax.io/minimax-cloud/api/v1/agent/{agent_id}/session`;
auth = TWO rotating JWTs (`token` header from `localStorage._token`, `token=`
query from `user_detail_agent.token` — different tokens, renewed by POST
`/v1/api/user/renewal`, ~40d life) + 18-digit `user_id` (realUserID, string
everywhere) + MD5 `x-signature`/`yy` over an ORDERED 22-param fingerprint
query (`op_ticket` signed-as-undefined but sent-dropped; yy signs the
absolute URL only for the agent-stream POST, relative for everything else;
clock second-floored — ms always `…000`); DELETE session works (cleanup
after every turn); SSE frames dispatch by payload keys (role:user echo
dropped; `thinking_content` on M3:thinking/M2.7; usage = input+cache on the
final restatement); reference was WRONG about no-refresh and
model-not-forwarded — the UI sends a per-model object and M3.1-Flash-Preview
takes `thinking:{effort}` (M3 rejects it). Free (Go) tier completes all
four config models. Recipe derivation + gotchas: docs/MINIMAX-WEB-RESEARCH.md.
Crosscheck 7a2813b (2026-10-05): stream host now derives from the base URL
(CN switch moves both hosts), /v1/messages bridge + renewal write-back chain
+ bare-JWT bootstrap live-proven; corrupted-header degrades to the honest
expired error (renewal rejects it with statusInfo code 1000021).
**Registry drift 2026-10-22 (maintenance sweep): the config listing now
serves exactly `MiniMax-M3.1-Flash` (graduated from -Preview; same
effort-ladder object accepted, live completion green on the new id) +
`MiniMax-M3` — the M2.7 pair answers 1406010011 "explicit model is not
registered" at session create and is dropped from the catalog/tests
(`bareModel` lane removed with it).**

### Reference implementations

| Repo | Activity | License | Technique | Adoption |
| --- | --- | --- | --- | --- |
| `juangchuank-ops/minimax2api` | 10★, updated daily, Go stdlib + React | **AGPL-3.0** (no commercial resale) | Deepest MiniMax Agent RE: signature algorithm from JS bundle, fingerprint forging, dual-region token pool, scheduling strategies, automated sign-in + credit tracking | **Clean-room protocol reference ONLY — never copy code (AGPL)** |
| `xiaoY233/MiniMax-Free-API` | 42★, Feb 2026 | — | TS, LLM-Red-Team lineage (Hailuo/M2 era) | Historical |
| `bigdata2211it-web/opencode-free-proxy` | 111★, May 2026 | — | Free DeepSeek/MiniMax/Qwen via the **Zen (OpenCode) free tier**, OpenAI+Anthropic compatible | Separate idea: a future "zen" free upstream connector |

### Requirements beyond the standard footprint

- Env: `MINIMAX_API_KEY` (no GroupId needed — live-verified
  2026-10-02), `MINIMAX_TOKEN_PLAN_API_KEY` (shipped 2026-10-06), enable
  flags. Company `minimax` + icon; humanize `MiniMax-M*` (live ids
  capitalized).
- If `minimax-web` ever ships: JS-bundle signature extractor module
  (swappable, churn-ready), region-aware routing (CN/intl), overseas
  exit-IP documentation.
- Guides: `MINIMAX-GUIDE.md` (+ Token Plan section), internal research
  doc if web is attempted.

**Effort:** `minimax` PAYG **S**, Token Plan **M** ✅ shipped
2026-10-06, `minimax-web` **L** (clean-room signatures). **Risks:** AGPL
hygiene; JS-bundle rotation; region/IP gating.

---

## 8. Mistral (`mistral`) — Tier 3, API only

**Why:** 2.4% OpenRouter share; open-weight Large 3 at aggressive
pricing; the web RE scene is dead (lechat2api 404, zero successors) —
API-only is the honest scope.

### Surface A — official API

- Base `https://api.mistral.ai/v1` — OpenAI-compatible. Auth: Bearer
  from console.mistral.ai. Env `MISTRAL_API_KEY`.
- Models/pricing (per 1M): **Large 3** (open weight) $0.5 in / $1.5
  out; **Medium 3.5** $1.5/$7.5. Magistral/Devstral/Pixtral
  **deprecated** — don't curate.
- **Vibe subscription** (Le Chat renamed "Vibe" 2026-05-28):
  Pro $14.99/mo **includes $30 API credits**; free plan includes
  $10/mo credits. This is a *credits-bundle* subscription — the API
  connector with a documented "your Vibe credits apply" note is
  enough; no separate subscription connector needed (no distinct
  protocol surface).
- SDK: official `mistralai` SDK exists, but OpenAI-compat makes it
  unnecessary — `OpenAIProvider` (effort **S**).

**Implementation** (2026-10-03, branch `feat/mistral-connector`,
shipped with live-verified constants; commits 96edf31 core → cbbae9e
ai → 9c5bd5f server → 82948fd cli → 0a5622f playground → bab8652
docs → 6e3da34 live-constant fix → docs final): a dedicated thin
`MistralProvider` cloned from the kimi-clone lineage (minimax
template), NOT the plain `OpenAIProvider` first planned — same
divergence as every API predecessor (`max_tokens` body, real SSE with
`stream_options.include_usage` from the first call, deferred closing
chunk, verbatim upstream errors). Playground: own `mistral` hue
anchored on the M-mark gradient's deep red stop `#e10500` (Claude's
Tailwind orange + xiaomi `#ff6900` own the orange band, minimax
`#ff3763` the rose band) + Simple Icons `mistralai` pixel-M (CC0);
humanize needs no rule (generic capitalization yields Mistral
casing; the dated `2512` suffix drops like a snapshot suffix, so the
flagship renders "Mistral Large").

**LIVE-VERIFIED 2026-10-03, all three layers** (funded key in
`.env`): the roadmap's `mistral-large-3` id does **not exist** — the
live `/models` listing is alias-heavy and the Large 3 flagship is the
**dated `mistral-large-2512`** (`mistral-large-latest` alias);
Medium 3.5 is listed **verbatim with the dot** (`mistral-medium-3.5`,
with `-latest`/`-3-5`/`-2604`/`-3` aliases resolving to the same
model). Curated pair: `mistral-large-2512` + `mistral-medium-3.5`
(gateway ids `mistral/mistral-large-2512`, `mistral/mistral-medium-3.5`);
the allowlist drops the deprecated Magistral/Devstral/Pixtral
families, Ministral smalls, Codestral, Voxtral, embed/OCR/moderation
entries, and the third-party Z.AI GLM listings; un-curated aliases
still route via the aggregator's prefix resolution. Chat echoes the
requested id exactly. **No reasoning by default** on either model —
Large 3 advertises `reasoning: false`, Medium 3.5's `reasoning: true`
capability does not fire on plain chat; both stream plain content
(the `reasoning_content` passthrough stays dormant). Usage carries
`prompt_tokens`/`completion_tokens`/`total_tokens` +
`prompt_tokens_details.cached_tokens` + `service_tier`. **Stream
shape**: role frame → fine-grained content deltas → usage rides
**INLINE on the finish_reason chunk** → `data: [DONE]` is sent — the
inverse of minimax (no trailing choices-empty chunk, no missing
terminator; the parser handles those defensively anyway) — and
chunks carry an undocumented rolling `"p"` field (ignored). Bad key:
HTTP 401 FastAPI-style `{"detail":"Invalid API Key"}` (kimi/hunyuan
401 family, not grok's 400), surfaced verbatim. Verification:
offline 616 passed / 49 skipped; `MIAW_INTEGRATION=1` mistral 2/2
(generate 0.8s + stream 7 deltas; identity echo
`mistral-large-2512` exact + self-report "created by Mistral AI,
Mistral model family"); playground Test "✓ works · 1.1 s · ok", real
streamed compare round-trips on both curated ids (1.05s / 16.2 tok/s
and 1.17s / 14.5 tok/s), gateway non-stream + SSE + `/v1/messages`
(Anthropic translation) all clean with real calls. No follow-ups
left open for this connector.

### Requirements beyond the standard footprint

- Company `mistral` + icon; humanize. Guide: `MISTRAL-GUIDE.md` (key
  acquisition, Vibe credits note, deprecated-model warning).
- Integration: live chat + stream case.

**Effort:** **S**. **Risks:** live id casing (resolved 2026-10-03 —
the dated `mistral-large-2512` spelling is pinned in the allowlist;
re-probe `/models` when Mistral ships the next generation).

---

## 9. Generic `openai-compatible` custom endpoint — Tier 4

**Why:** Groq / Cerebras / Together / Fireworks / DeepInfra / Novita /
SiliconFlow (and any self-hosted vLLM/ollama-compat endpoint) are all
Bearer + `/chat/completions`. One connector with presets beats seven
bespoke ones. Precedent: LiteLLM's `openai/<model>` + custom
`base_url`; new-api/gpt-load "custom OpenAI-compatible channel".

Design:

- Provider id `openai-compatible`. Core is `OpenAIProvider` with a
  **user-configured** base URL + key: env pair
  `OPENAI_COMPATIBLE_BASE_URL` + `OPENAI_COMPATIBLE_API_KEY`, or a
  multi-endpoint config file (`.miaw/openai-compatible.json`) mapping
  preset/host names → base/key-env. Playground Connect drawer treats
  each configured host as a card (the grouped-drawer UX already
  supports this shape).
- **Host presets** (default base URLs + display metadata, user
  supplies the key):
  - Groq `https://api.groq.com/openai/v1` (free tier, per-model
    TPM/RPD caps — raw speed)
  - Cerebras `https://api.cerebras.ai/v1` ($5 trial; ~3k tok/s claims)
  - Together `https://api.together.ai/v1` ($1 signup credit)
  - Fireworks `https://api.fireworks.ai/inference/v1`
  - DeepInfra `https://api.deepinfra.com/v1/openai` (**note the
    `/v1/openai` suffix**) — cheapest open-weight host; most models
    on OpenRouter
  - Novita `https://api.novita.ai/openai/v1` (path has moved over
    time — verify at build; handle both this and `/v3/openai`)
  - SiliconFlow `https://api.siliconflow.com/v1` (+ `.cn` twin) —
    cheapest Qwen/GLM/DeepSeek serving
  - Chutes `https://llm.chutes.ai/v1` (free tier reportedly
    discontinued 2026 — single-source claim, re-verify)
- Per-preset quirks to parameterize: whether `/models` works, path
  variants, error schemas, streaming quirks. `dynamicModelProviders`
  entry for live catalogs.
- Guide: `OPENAI-COMPATIBLE-GUIDE.md` — the preset table + "bring any
  OpenAI-compatible endpoint" instructions.

**Effort:** **M** (the multi-endpoint config UX is the work; each host
is trivial). **Risks:** path drift (Novita), catalog size.

**SHIPPED + verified 2026-10-06** (branch `feat/openai-compatible-connector`):
one generic connector, N provider ids — bare `openai-compatible` (env
single mode, `OPENAI_COMPATIBLE_BASE_URL` + `OPENAI_COMPATIBLE_API_KEY`)
plus `openai-compatible:<name>` per config-file entry
(`.miaw/openai-compatible.json`, discovered by walking up from cwd like
.env — `npm run dev` runs with cwd=packages/server). Nothing configured
means nothing registered. Each endpoint renders as its own Connect-drawer
card under one OpenAI-compatible company group (synthesized descriptors
merged into `MiawAI.listProviders`/`listCredentials`; runtime
PUT-credentials accepted for endpoint ids). Dedicated thin
`OpenAICompatibleProvider` (nim lineage — max_tokens, real SSE,
stream_options.include_usage with per-endpoint `streamUsage` opt-out),
NOT the plain OpenAIProvider. Live-verified constants: Novita `/models`
is PUBLIC (121 ids, no key) and both `/v3/openai` + `/openai/v1` answer
(pinned `/v3/openai`); Chutes free tier discontinued Feb 2026 (PAYG
~$0.01/1M or ~$20/mo) with `-TEE` id suffix on default deployments;
Fireworks ids `accounts/fireworks/models/kimi-k3`, `…/glm-5p2`; per-host
casing pinned exactly (novita `moonshotai/kimi-k3` vs together/deepinfra
`moonshotai/Kimi-K3`). All 8 preset /models endpoints fake-key probed
(401 envelopes in the guide). Verification: offline 937/92 (baseline
857/89); live — groq honest-error + novita 119-model sync + gateway HTTP
probes with fake keys, then REAL round-trips 2026-10-06 through the
funded deepseek key via the generic path (env single mode +
OPENAI_COMPATIBLE_MODEL for custom hosts, plus a
`deepseek-compat` config-file entry): MiawAI generate+stream+identity
(4/4), gateway non-stream ('purr') + SSE stream with trailing usage, web
UI card Test ✓ 997ms + streamed chat answer 147 tok/s
(gui-test-screenshots/oc1-oc6). Follow-up round (same day) fixed:
status hint leaked the raw key (now masked), ming-image slipped the
non-chat filter (bare `image` now dropped), integration case gained
OPENAI_COMPATIBLE_MODEL for self-hosted hosts.

---

## 10. NVIDIA (`nim`) — Tier 4

- Base `https://integrate.api.nvidia.com/v1` — OpenAI-compatible
  (NIM). Keys (`nvapi-…`) from build.nvidia.com. **Free tier exists**
  (~1,000 credits historically; NVIDIA is reportedly migrating the
  catalog to PAYG — **re-verify at signup**).
- Model: Nemotron 3 Ultra 550B-A55B (1M ctx, reasoning toggle, open
  weights OpenMDW v1.1) — #7 on OpenRouter weekly (free variant).
- No web RE scene (the free API obviates it). Effort **S**
  (`OpenAIProvider`). Company `nvidia` + icon; guide
  `NIM-GUIDE.md`. Integration: live case on a free model.

**Implementation** (2026-10-04, branch `feat/nim-connector`,
shipped with live-verified constants; commits c050a5c core → 0030460
ai → 5644882 server → 6ea158c cli → 1a0e3b9 playground → 7ccbacf
docs → docs final): a dedicated thin `NimProvider` cloned from the
kimi-clone lineage (mistral template), NOT the plain
`OpenAIProvider` first planned — same divergence as every API
predecessor (`max_tokens` body, real SSE with
`stream_options.include_usage` from the first call, deferred closing
chunk, verbatim upstream errors). Env keys use the NVIDIA_ prefix
despite the `nim` provider id (grok → `XAI_API_KEY` precedent).
Playground: own `nvidia` hue anchored on the eye-mark brand green
`#76B900` (the only green hue in the map) + Simple Icons `nvidia`
eye (CC0); humanize drops the MoE size suffixes (`550b-a55b`,
`30b-a3b`) so ids render "NVIDIA Nemotron 3 Ultra" / "NVIDIA Nemotron
3.5 Lightning".

**LIVE-VERIFIED 2026-10-04, all three layers** (working key in
`.env`): the roadmap's `nvidia/nemotron-3-ultra` id does **not exist
verbatim** — the live flagship carries the size suffix
**`nvidia/nemotron-3-ultra-550b-a55b`** (same spelling as OpenRouter's
gateway id minus `:free`). Curated pair: the flagship + the
newer-generation fast companion **`nvidia/nemotron-3.5-lightning-30b-a3b`**
(chat-verified same day; gateway ids `nim/nvidia/…`). `/models` is
**PUBLIC** — it answers 200 keyless and even with invalid keys (don't
treat a model list as a key check); the ~80-id catalog mixes in guard
models, embedders, rerankers, video/OCR adapters, and legacy
llama-nemotron generations, so the dynamic sync is allowlisted to
`NVIDIA_CURATED_MODELS`. Chat echoes the requested id exactly.
**Reasoning is ON by default** (the roadmap's "reasoning toggle"):
non-stream messages carry `message.reasoning_content` alongside
`content`; streams emit `reasoning_content` deltas with the role
frame riding the FIRST reasoning delta
(`{"role":"assistant","reasoning_content":"…"}`); disable upstream via
`chat_template_kwargs {"thinking": false}` (live-verified: plain
content, ~2.5× faster; not plumbed — reasoning forwards as
`reasoning_content` chunks like Kimi K3). **Stream shape**: role+
reasoning deltas → content deltas → finish chunk (empty delta) →
usage rides ONLY the trailing choices-empty chunk → `data: [DONE]`
is sent; without `stream_options.include_usage` NO usage chunk
arrives at all, so it is always requested. Reasoning shares the
`max_tokens` budget (hunyuan/minimax precedent — budget 4096+).
Bad key: HTTP **403** problem+json
`{"status":403,"title":"Forbidden","detail":"Authorization failed"}`
(a new shape — grok 400, kimi/hunyuan/minimax/mistral 401); unknown
model id: HTTP **404 plain text** `404 page not found` (Go router
body, no JSON envelope); both surfaced verbatim. Under load the
shared pool answers intermittent **503**
`{"error":{"message":"Service temporarily overloaded",…}}` — retry;
no quota/rate-limit headers exist (only an internal `nvcf-reqid`).
Verification: offline 639 passed / 51 skipped; `MIAW_INTEGRATION=1`
nim 2/2 (generate+stream 3.1s, identity echo exact + self-report
"My name is Nemotron 3 Ultra"); playground Test "✓ works · 1.2 s ·
ok", streamed round-trip 3.1 s / 34.8 tok/s, fake-key 403 surfaced
verbatim in the card (screenshots `gui-test-screenshots/n1…n3`).

### Requirements beyond the standard footprint

- Company `nvidia` + icon; humanize (nemotron MoE size-suffix rule).
  Guide: `NIM-GUIDE.md` (public `/models` note, default-on reasoning,
  403/404 error shapes, 503 overload mode).
- Integration: live chat + stream case.

**Effort:** **S**. **Risks:** live id spelling (resolved 2026-10-04 —
the size-suffixed `nvidia/nemotron-3-ultra-550b-a55b` spelling is
pinned in the allowlist; re-probe `/models` when NVIDIA ships the
next generation); free-tier credits state is console-only (no API
surface).

## 11. Perplexity (`perplexity`) — Tier 4 ✅ shipped 2026-10-08

- **Sonar Chat Completions hit end-of-support 2026-09-27** — replaced
  by the **Agent API** (+ Router/Search/Embeddings APIs) at
  `api.perplexity.ai`; keys from console.perplexity.ai; usage-tier
  rate limits (1–33 QPS Agent API). The Agent API is *not* plain chat
  completions — scope it properly before building (it's agentic,
  tool-loop shaped).
- Web RE scene dead; Comet browser is now free (not an API surface).

**Shipped form (2026-10-08, queue row 11):** dedicated
`packages/core/src/perplexity-provider.ts` against the
generally-available **Agent API** base `https://api.perplexity.ai/v1`
— an OpenAI **Responses**-protocol endpoint (`POST /responses`,
`GET /models`; there is NO `/chat/completions` and NO `/v1/messages`
upstream — both 404). The provider implements `responses()` natively
and translates chat→Responses **in-provider** (the
`OpenAIChatGPTSubscriptionProvider` delegation pattern, structured):
messages map to Responses `input` items verbatim by role (system
rides `role:"system"`, verified strict), `store:false` is always sent
(stateless gateway), tool defs flatten to the Responses shape, and
`/v1/messages` works through the generic messages→chat emulation (no
native Anthropic surface — by design). Effort ladder
(`PERPLEXITY_EFFORT_BY_REASONING_EFFORT`): minimal/low→low,
medium→medium, high/max→high; absent effort sends no `reasoning`
field. Curated quartet (gateway ids double-prefixed
`perplexity/perplexity/<slug>` — provider namespace + upstream slug,
the nim/openrouter convention): `perplexity/kimi-k3` ($3/$15 per 1M
in/out), `perplexity/glm-5.3` ($1.40/$4.40), `perplexity/glm-5.3-flash`
($0.15/$0.50), `perplexity/nemotron-3-ultra-550b-a55b` ($0.25/$2.50);
the dynamic sync is allowlisted to `PERPLEXITY_CURATED_MODELS` (the
live 52-id catalog also carries `perplexity/sonar`,
`perplexity/deepseek-v4-pro-0813`, and 46 cross-vendor slugs — all
un-curated deliberately). **Router preview note:** the Router API
(`api.perplexity.ai/router/v1`, native chat-completions + Responses +
Anthropic-Messages protocols over the same vendor-slug models) is
limited preview — 403 on our key — so Router surfaces are a future
add-on behind an api@perplexity.ai grant; this connector targets the
generally-available Agent API. **glm headroom trap:** the glm-5.3
family can burn the entire `max_output_tokens` budget on hidden
reasoning (`status:"incomplete"`, empty output, `reasoning_tokens` =
cap; mapped to `finish_reason:"length"`) — give `max_tokens`
headroom (the integration case uses 1024).

Live-verified 2026-10-08 (all facts from the Phase-0 probes on our
key): `/models` shape + pricing, the Responses request/response
shapes, the Responses-SSE lifecycle (`response.created` →
`output_text.delta` → `response.completed` carrying usage; no
`[DONE]`), whole tool calls in `output_item.added` plus the
`function_call`/`function_call_output` history round-trip (verified
end-to-end with get_weather), strict system prompts, all three
effort levels on kimi-k3, `store:false`, the 401 bad-key / 400
bogus-slug envelopes, and the Router 403. Verification summary:
live-verified: pending (filled by the orchestrator after Phase D).

## 12. Chinese clouds — triage (mostly skip)

- **ByteDance Doubao (Volcengine Ark):** OpenAI-compatible
  `https://ark.cn-beijing.volces.com/api/v3` + Anthropic-compatible
  Coding-Plan base at `/api/coding` (zai-subscription pattern!).
  Doubao Seed-1.6 Thinking tops Chinese leaderboards; ByteDance claims
  50T daily tokens. But: no documented non-Beijing inference base;
  signup needs Chinese identity. **Build only with a CN Volcengine
  account in hand.**
- **StepFun:** genuinely international (`api.stepfun.ai/v1`),
  open-sourced step-3.5/3.7-flash free on OpenRouter; the interesting
  part is the **Step Plan subscription with a Claude-Code-compatible
  base URL** (`api.stepfun.com/step_plan`) — a future subscription-
  connector candidate, marginal otherwise.
- **Baidu ERNIE (qianfan.baidubce.com/v2):** mediocre rankings;
  mainland-phone console friction; open weights already servable
  elsewhere. **Skip.**
- **iFlytek Spark (spark-api-open.xf-yun.com/v1):** niche/vertical.
  **Skip.**
- **01.AI:** pretraining halted 2025; pivoted to DeepSeek
  applications. **No connector, ever.**

## 13. Qoder (`qoder` + `qoder-web`) — intake 2026-10-21

**Why:** Qoder is Alibaba's agentic coding platform (IDE + CLI +
QoderWork; desktop-first — **no browser web chat exists to automate**).
Its subscription credits unlock a full multi-vendor lineup — Qwen3.8-Max,
DeepSeek-V4, GLM-5.3, Kimi-K3, MiniMax-M2.7 — through two
PAT-authenticated surfaces: an official Forward API that is OpenAI-shaped
chat completions, and the private client-protocol gateway the IDE/CLI
speak. One PAT (`pt-…`, minted at `qoder.com/account/integrations` a.k.a.
console Settings → Personal Access Tokens, shown once) covers both.

### Surface A — official Forward API (`qoder`) — SHIPPED (hermetic) 2026-10-21

- Platform `qoder.com` (global; China twin `qoder.com.cn`). Plans (all
  draw Credits, expire monthly, no rollover): Free (basic models,
  daily/monthly caps) with a 14-day Pro trial (300 credits); Lite $10 /
  1,000 credits (curated models); Pro $20 / 2,000; Pro+ $60 / 6,000;
  Ultra $200 / 20,000 — full lineup from Pro up. Credit packs
  $20/1,500 (1-month validity); premium models get off-peak discounts.
- Auth: PAT as **plain Bearer**. Official SDK scope string
  `models.read chat.completions` confirms an inference + model-listing
  API ("Forward APIs").
- Base: `https://api.qoder.com/v1` — `POST /v1/chat/completions`
  (OpenAI chat-completions SSE). OmniRoute ≥v3.8.2 ships exactly this
  (`open-sse/executors/qoder.ts`) and the community verified it live.
  Model listing: `GET /v1/models` (scope exists; path unconfirmed —
  **live-blocked**, see the verdict below).
- Known caveat: OmniRoute ≥v3.8.3 added a COSY-auth fallback to
  `api1.qoder.sh` because **some PATs are rejected as plain Bearer** on
  api.qoder.com — **DECIDED live 2026-10-21: our PAT is in the rejected
  class** (see the verdict below); Surface B is the working path.

Status 2026-10-21: shipped hermetic-first on main (no PAT in `.env` — the
compat-round live-pending precedent). Commits 75f6a88 (feat: core+ai+
server+cli+playground) → 868c27b (tests) → 2d91360 (docs: this section +
QODER-GUIDE.md). `QoderProvider` on the kimi precedent — thin adapter,
shared `parseOpenAiChatSse`, `stream_options.include_usage` from the first
call, curated tier-key statics (`auto`/`ultimate`/`performance`/
`efficient`), allowlisted dynamic `/models` sync (`QODER_CURATED_MODELS`),
`supportsTools=false` until a live probe proves the surface. Offline gate
1964/108 (from 1951/106). **Live verdict 2026-10-21 (PAT in `.env`,
Surface-A probe round): live-blocked for this PAT class — no constant
flips.** The PAT itself is **valid**: `POST openapi.qoder.sh/api/v1/
jobToken/exchange` with `{personal_token}` → 200 `{token: jt-… (24h),
refresh_token: jrt-… (48h), expires_in: 86400000,
refresh_token_expires_in: 172800000}` — also live-confirming Surface B's
exchange endpoint and the milliseconds-`expires_in` pin. But api.qoder.com
rejects it on every route: PAT as plain Bearer on `GET /v1/models` and
`POST /v1/chat/completions` → 401 `{"code":"TOKEN_INVALID","message":
"invalid apikey","timestamp":"<epoch-ms string>"}` (tab-indented JSON) —
byte-identical to a bogus `pt-invalid…` PAT, so a rejected-class PAT and a
revoked one are indistinguishable from the client; the fresh jobToken
(`jt-…`) as Bearer → the same 401; the PAT via `x-api-key` → 401
`{"code":"UNAUTHORIZED","message":"missing authorization header"}` (the
surface reads Authorization only). With no authenticated call possible,
the tier-key vocabulary, `/v1/models` listing and tools verdict stay
hermetic-pinned and unobservable here — **qoder-web (Surface B) is the
working path** and its live round owns the model-lineup pin.
- Verdicts on the OTHER official surfaces:
  - OpenAPI `api.qoder.com/v1/organizations/*` (members, groups, billing
    groups, usage, AI code metrics; org-admin API keys) = management
    only — **NOT-WIREABLE for inference**.
  - Cloud Agents API (`openapi.qoder.sh` PAT/SAT exchange +
    `api.qoder.com/api/v1/cloud/*` — environments, agents, sessions,
    `user.message`/`agent.message` SSE events, `Last-Event-ID` replay) =
    wireable but agentic-session-shaped, with sandbox runtime billing
    since 2026-08 (per-second while a session runs) — **parked** unless a
    use case wants managed agents.

### Surface B — web/client protocol (`qoder-web`) — SHIPPED + LIVE-VERIFIED 2026-10-21

The surface the IDE/CLI actually speak; full lineup plus per-model usage
frames. No browser needed — plain HTTP with a signing layer.

- Auth: PAT → jobToken **cold exchange** at
  `POST https://openapi.qoder.sh/api/v1/jobToken/exchange`, periodic
  `/api/v1/jobToken/refresh` (JRT; a rejected JRT re-exchanges from the
  PAT). Quota `GET .../api/v2/quota/usage`; userinfo `/api/v1/userinfo`.
  China twin: `openapi.qoder.com.cn` (same paths).
- Gateway (global): chat/status on `https://api1.qoder.sh`
  (pi-provider uses `api3.qoder.sh` — pin live which one serves);
  paths `GET /algo/api/v2/model/list?Encode=1` (catalog, JSON despite
  the Encode flag), `POST /algo/api/v3/user/status`; the chat path is
  pinned from the references during implementation. China gateway:
  `https://gateway.qoder.com.cn`.
- **COSY signing** on every gateway call: RSA + AES-CBC + MD5 signature
  headers, machine-id headers (`machineToken`/`machineType`/
  `machineCode` — synthetic values must be proven live), `Encode=1`
  body obfuscation (custom base64). Expired-login arrives **in-band**:
  HTTP 200 SSE carrying 403/code 105 → exactly one re-auth retry.
- SSE: OpenAI-ish chunks; usage frame only with
  `stream_options.include_usage: true` (trailing, choices-empty);
  usage carries OpenAI token fields **plus `credits` +
  `original_credits`**; `<think>`-tagged reasoning split across chunk
  boundaries; unsolicited `<analysis>`/`<summary>` checkpoint scaffolds
  quarantined.
- Models (internal keys, from the live `/algo/api/v2/model/list`
  2026-10-21 — all `enable: true`, all `is_vl: true`): tier keys `auto`,
  `ultimate`, `efficient` (**`performance` is chat-list-absent — it survives
  only under the `inline` autocomplete list**); frontier keys `qmodel_38max`
  (Qwen3.8-Max, reasoning), `qfmodel` (Qwen3.8-Flash, reasoning, free),
  `qmodel` (Qwen3.7-Plus — the hermetic `qmodel_latest`/Qwen3.7-Max guess is
  NOT live), `dmodel` (DeepSeek-V4-Pro, reasoning), `dfmodel`
  (DeepSeek-Flash, reasoning), `gmodel` (GLM-5.3, reasoning), `gfmodel`
  (GLM-5.3-Flash, reasoning), `kmodel_latest` (Kimi-K3), `kmodel`
  (Kimi-K2.8-Preview), `mmodel` (**MiniMax-M3.1-Flash**, not M2.7).
  `kmodel_latest`/`kmodel` carry `is_reasoning: false` yet expose a
  `thinking_config` (high/low/max, default max) — the flags are independent
  upstream. `ultimate` exposes the widest effort ladder
  (low/medium/high-default/xhigh/max, 1M context).

Status 2026-10-21: shipped hermetic-first on main (commits 91a46cd feat →
616175b tests), then **live-verified the same day** with the Surface-A PAT
(same key, working surface). `QoderWebProvider` ports the MIT TS reference
(`minglu6/pi-provider-qoder` v0.3.7) into the repo's adapter shape:
chat path pinned as `/algo/api/v2/service/pro/sse/agent_chat_generation?
FetchKeys=llm_model_result&AgentId=agent_common&Encode=1` on
`api3.qoder.sh` (**live-confirmed as the serving host** — the api1 variant
needed no flip), full COSY header suite
(AES-128-CBC self-IV key, RSA-1024 pinned public key, MD5 sig, machine-id
headers defaulting to `~/.qoder/.auth/machine_id` then a per-process
UUID), Encode=1 rotation cipher, PAT→jobToken exchange (`expires_in` is
milliseconds, ~24h) + JRT rotation + single re-auth retry on 401 /
400/403 code-105 "Login expired" (also arriving in-band inside HTTP 200
SSE as `statusCodeValue` frames), double-envelope SSE parsing with
`reasoning_content` forwarding + deferred usage closing chunk,
OpenAI-shaped tool passthrough (`supportsTools=true`). Credential
`QODER_WEB_PAT` falls back to `QODER_API_KEY`; deliberately OUT of
`dynamicModelProviders` (kimi-web precedent — the live-verified statics
are the catalog). **Live pins (2026-10-21):** gateway host `api3` serves;
13-key chat lineup above (curated map + statics + dynamic pattern flipped
to it); reasoning arrives as `reasoning_content` deltas — **no `<think>`
tags, no splitter needed**; the inner chunks' `model` field always echoes
`auto` (requested-key echo is the only honest one); usage rides a trailing
`choices: []` chunk carrying credits/original_credits +
reasoning_tokens/cached_tokens details upstream (adapter forwards the
token triple); tampered-jobToken drill → in-band 403/code-105 inside
HTTP 200 → single re-auth retry recovered transparently (the gateway held
the tampered stream ~3 min before rejecting — a latency quirk, not a
defect); `GET openapi.qoder.sh/api/v2/quota/usage` with the jobToken
Bearer → 200 `{userQuota: {total, used, remaining, unit: "credits"},
isQuotaExceeded, …}` (teams plan; display wiring is a follow-up).
Identity spot-checks: `ultimate` self-reports Claude/Anthropic,
`qmodel_38max` self-reports Alibaba Tongyi/Qwen. Offline gate 1982/111.

### Reference implementations

| Repo | Activity | License | Technique | Adoption |
| --- | --- | --- | --- | --- |
| `minglu6/pi-provider-qoder` (npm `pi-qoder-provider`) | v0.3.7, 2026-10 | MIT | **TypeScript, zero-dep**: jobToken exchange/refresh, COSY signatures + machine-id, Encode=1, `<think>` streaming split, credits usage, global/China/VPC hosts | **Port** (primary) |
| `fengyinxia/qoder2api` | 2026-10 | research-only | Python/FastAPI; `qoder_auth.py` clean-room of the wasm COSY stack (RSA/AES/custom base64), OpenAI surface, `chat_context` transform | Crypto reference |
| `EchoPing07/Qoder-2API-Go` | 2026-10 | MIT | Go; model-key table (Qwen3.8/3.7, DeepSeek-V4, GLM-5.3/5.2, Kimi-K3/K2.8, MiniMax), usage `credits`/`original_credits`, `jt-` quota token | Constants reference |
| `bzym2/QoderGateway` (after `cubk1/qoder2api`) | 2026-10 | — | Multi-account PAT pool → one OpenAI endpoint | Pooling reference |
| `foxy1402/qoder-proxy` | 2026-10 | — | Wraps the official `qoder` CLI (PAT env) with an OpenAI surface + dashboard | CLI-mode reference |
| OmniRoute ≥v3.8.2 | 2026-10 | — | PAT → `api.qoder.com/v1/chat/completions`; COSY fallback to `api1.qoder.sh` from v3.8.3 | Surface-A confirmation |

### Requirements beyond the standard footprint

- Env (Surface A): `QODER_API_KEY` (the PAT), `QODER_BASE_URL`,
  enable flag. Env (Surface B): `QODER_WEB_PAT`, `QODER_WEB_BASE_URL`
  (default `https://api1.qoder.sh`), `QODER_WEB_OPENAPI_BASE_URL`
  (token exchange host, default `https://openapi.qoder.sh`), enable
  flag, gitignored `.qoder-web-token.env` (0600) holding the
  jobToken/JRT blob with write-back on refresh.
- `qoder-provider.ts`: thin adapter on the kimi precedent (`max_tokens`,
  `stream_options: {include_usage: true}`, deferred closing chunk,
  allowlisted dynamic `/models` sync if the live probe confirms the
  endpoint). Curated statics keyed to friendly ids
  (`qoder/qwen3.8-max` → `qmodel_38max`, …) pending the live probe of
  what the Forward API itself accepts.
- `qoder-web-provider.ts`: jobToken lifecycle with a single re-auth
  retry, the COSY header suite, Encode=1 bodies, in-band 403/105
  classification, `<think>` split + scaffold quarantine, usage+credits
  passthrough, curated statics + dynamic catalog.
- Guides (`QODER-GUIDE.md`, `QODER-WEB-GUIDE.md`) + integration tests
  mirroring the kimi/kimi-web checklist; keys-and-tokens.md rows.

**Effort:** `qoder` **S** — the Forward API is OpenAI-shaped and the only
unknown is the model-id surface (one live probe). `qoder-web` **M-L** —
the COSY crypto stack is the work, but the MIT TS reference de-risks it
to a port. **Risks:** PAT-as-Bearer rejection on api.qoder.com (Surface-B
fallback exists); machine-fingerprint validation tightening (synthetic
machine ids must be proven live); model-key churn (dynamic catalog +
curated pin is the hedge); reverse-protocol ToS posture shared by every
web-tier connector — single-user framing in the guide.

**Verification checklist (per round):** offline suite green; hermetic
provider tests for auth/refresh/in-band-error paths;
`MIAW_INTEGRATION=1` qoder cases with the PAT (generate + stream +
identity echo + bogus-PAT honest error); playground card Test + streamed
round-trip; guide published at `/docs/qoder` (+ `/docs/qoder-web`).

---

## 14. Anthropic direct-API tier (`anthropic` — dual-credential surfacing) — ✅ SHIPPED + LIVE-VERIFIED 2026-10-25

**Outcome:** the funding gate passed (console account can spend again), so
the round shipped complete — no rider. Dual auth surfaced on the one
connector (Connect key form writes the runtime store and wins over OAuth
until removed — precedence hermetic-tested both orders AND live-verified
through the gateway: save → key tier, remove → OAuth tier);
`claude-haiku-4-5` → `claude-haiku-5-5` swapped everywhere; the playground
billing label reads `OAuth/API · subs/PAYG` (dual filter axis included)
with a console **Get key ↗** link; CLAUDE-OAUTH-GUIDE retitled "Claude
Credentials Guide" with a Console API Key section; configuration.md +
keys-and-tokens.md resolution order updated.

**Live-pinned direct-tier facts (console key, 2026-10-25):**

- Battery 7/7 on the key credential: native `/v1/messages` non-stream
  (usage parity) + native SSE lifecycle, chat bridge generate + stream,
  two-step tool loop, listModels, bogus-key honest error, cache-token fold.
- Bogus key: 401 `authentication_error` / `invalid x-api-key`.
- Rate-limit headers: `anthropic-ratelimit-requests|input-tokens|
  output-tokens|tokens`, each `-limit/-remaining/-reset`.
- Cache accounting: flat counters authoritative; nested `cache_creation`
  is the 5m/1h TTL breakdown; 19K system block → write 19203, read 19203.
- **Thinking dialect drift (LIVE-FOUND, fixed):** `thinking.type.enabled`
  is retired **fleet-wide** (400 "Use thinking.type.adaptive and
  output_config.effort" — sonnet-5-5/opus-4-8 included). Bridge now maps
  reasoning_effort medium/high/max → `thinking:{type:"adaptive"}` +
  `output_config:{effort}` (enum low|medium|high|max); `/v1/messages`
  gained verbatim `thinking` + `output_config` passthrough (schema + type +
  aggregator). On the 5.5 family the thinking **text is server-redacted**
  (block present, tokens billed in `output_tokens_details.thinking_tokens`
  — 161-173 live — but deltas are empty strings), so chat-surface
  reasoning_content stays empty by design; the integration test pins
  redaction + billed tokens.
- `/models` = 14 ids: haiku-5-5 present (shipped Oct 7), rolling
  haiku-4-5 gone (dated `-20251001` snapshot only), **no mythos ids**.
  Haiku 5.5 pricing tiered: $0.10/$0.50 up to 100K prompt tokens,
  $0.50/$2.50 above.

**Why (original queue note):** the connector is dual-credential in code but single-credential
in product. `AnthropicProvider` already speaks the direct console API
(`x-api-key` + `anthropic-version: 2023-06-01` on
`api.anthropic.com/v1` — messages, native SSE, chat bridge, `/models`),
yet the API key is the **last** credential fallback
(`ANTHROPIC_AUTH_TOKEN` → Claude-Code Keychain → own claude-oauth store
→ `ANTHROPIC_API_KEY`, `credentials.ts`), so a signed-in developer never
exercises it, the playground bills the connector as subscription-only
(`billing: 'subs'`, claude-oauth guide link), and the direct tier has
**never been live-verified** — the console account is credit-blocked and
every live proof to date rode OAuth (coverage §0 Hold). The curated
lineup is also stale: `claude-haiku-4-5` passed its retirement window
(~Oct 15–19 per Anthropic docs) and `claude-haiku-5-5` shipped Oct 7.

### Lineup facts (researched 2026-10-25, platform.claude.com)

| Model | API id | $/Mtok in/out | Context / max-out | Notes |
| --- | --- | --- | --- | --- |
| Opus 5.5 | `claude-opus-5-5` | $4 / $20 | 1M / 128K | retires no sooner than 2027-09-22 |
| Sonnet 5.5 | `claude-sonnet-5-5` | $2 / $10 | 1M / 128K | cache hit $0.10 |
| Fable 5.1 | `claude-fable-5-1` | $10 / $50 | 1M / 128K | long-horizon agentic tier |
| Haiku 5.5 | `claude-haiku-5-5` | from $0.10 / $0.50 | 1M / 128K | tiered $0.50/$2.50 >100K-prompt band |
| Haiku 4.5 | `claude-haiku-4-5` | $1 / $5 | — | **retirement window passed — swap out** |

All share a Jun-2026 knowledge cutoff; 300K output via Batches beta.
**Mythos 5.1** appears only in a pricing footnote (2.5% cache-read tier
alongside Fable) — probe `/models` for ids during the round, do not
pre-curate.

### Scope

- **One connector, dual auth surfaced.** The Connect screen and
  ConnectorDetail show both credential paths on the existing
  `anthropic` connector: browser login (unchanged) **and** an API-key
  input writing `ANTHROPIC_API_KEY`. Precedence when both exist is
  decided in-session (candidate: keep OAuth-priority chain, but let an
  explicitly-saved runtime key win until removed — must match
  `credentials.ts` semantics and be hermetic-tested for both orders).
  A separate `anthropic-api` provider id was considered and **rejected**:
  it would duplicate the Claude model namespace and the provider adapter
  for zero protocol gain.
- **Model re-curation:** swap `claude-haiku-4-5` → `claude-haiku-5-5`,
  re-probe the live `/models` listing (13 ids at last check; dated
  snapshots and the mythos family re-classified), keep the Opus/Sonnet
  pair and add/keep Fable per the curation rules in Part C.
- **Live verification on the key credential only** (the OAuth tier is
  already proven): non-stream + native-SSE `/v1/messages`, chat bridge
  `/v1/chat/completions` (generate + stream), tools round-trip,
  thinking/`reasoning_content` mapping, `listModels`, honest errors on a
  bogus key (expect 401 `authentication_error` from the direct API — pin
  the exact shape; OAuth expiry shapes stay as already pinned).
- **Pinning:** direct-tier rate-limit headers (retry-after /
  anthropic-ratelimit-*), usage block parity, cache-token accounting on
  the 5.5 family, haiku 5.5 tiered-pricing boundary behavior.
- **Playground + docs:** billing label on the connector gains an
  api-key tier (alongside `subs`), `CLAUDE-OAUTH-GUIDE.md` gains a
  "Console API key" section (or the guide is retitled to cover both
  credentials — decide in-session), `configuration.md` /
  `keys-and-tokens.md` resolution-order text updated to match the
  shipped precedence.
- **Out of scope:** images (permanent N/A — Claude generates no images);
  any OAuth-flow change; Batches API.

**Effort:** **S-M** — no new upstream protocol; the work is credential
surfacing, curation, and the verification battery. **Gate:** console
credits (coverage §0 Hold row). If the account is still unfunded at
session start, run hermetic-first and verify the lineage facts via
OpenRouter `anthropic/*` (freshness-sweep precedent), leaving only the
direct-key live battery as a rider.

**Verification checklist:** offline suite green; hermetic tests for both
credential-precedence orders and the key path headers;
`MIAW_INTEGRATION=1` anthropic cases pinned to the API-key credential
(generate + stream + tools + identity echo + bogus-key honest error);
playground Connect flow shows both paths; guide + config docs updated.

---

## 15. Cohere (`cohere`) — Tier 5, API only — ✅ SHIPPED (hermetic) 2026-10-26 — live pins pending a funded key

**Why:** the last first-party lab with a self-serve API that matters.
Command A+ (May 2026, MoE 218B-total/25B-active) is the current
flagship; the classic Generate API and Command base models were retired
in the 2025-09 deprecation wave and the Chat API (v2) is
OpenAI-compatible, so this is a thin-provider round in the mistral
lineage. Trial keys are self-serve. AI21/Bedrock/Azure/Vertex were
triaged to skips the same day (intake queue above) — Cohere is the only
new connector.

### Surface A — official API

- Base `https://api.cohere.com/compatibility/v1` (OpenAI-compatible
  Chat; the v2 Chat API remains available as the native dialect but is
  unnecessary). Auth: Bearer from dashboard.cohere.com. Env
  `COHERE_API_KEY`.
- Models at intake (re-probe live `/models` in the session; the 2025-09
  deprecations mean anything pre-Command-A is dead): **command-a-plus**
  flagship; curation adds/drops per the live listing — do not pre-commit
  ids older than the 2025-09 wave.
- RAG/tool/embed/rerank families are out of scope (chat connector only),
  same honest-400 posture as every other connector.

### Implementation shape

- `CohereProvider`: thin clone from the mistral lineage (dedicated
  class, not plain `OpenAIProvider` — expect the usual divergence:
  `max_tokens` body, real SSE with `stream_options.include_usage` from
  the first call, deferred closing chunk, verbatim upstream errors).
  Final call on thin-clone vs plain reuse happens in-session against the
  live endpoint, mistral precedent says thin clone.
- Standard connector footprint (checklist in Cross-cutting decisions):
  core provider + tests, models curation, credentials, aggregator +
  barrel, ai catalog entry (kind `api`, `COHERE_API_KEY`), server
  provider-state, playground providers.ts + hue/monogram (Cohere's brand
  pink `#ec8ee0`-band — check clashes in-session), `.env.example`,
  `package.json` `auth:cohere` script, CLAUDE.md env list,
  `COHERE-GUIDE.md` + vitepress sidebar.

**Effort:** **S**. **Risks:** model-id surface churn since the research
snapshot (mitigated: live `/models` probe first, dynamic sync + curated
statics); usage-block shape on the compat endpoint (pin live).

**Implementation (2026-10-26, branch `feat/cohere-connector`,
hermetic-first):** a thin dedicated `CohereProvider` cloned from the
mistral lineage, as planned. `COHERE_API_KEY` was **not present in
`.env`** at round time, so the round ran hermetic-first per the queue
note and the live-verification half is explicitly deferred: what IS
live-pinned (bogus-key probes 2026-10-26, no valid key needed) — the
bad-key envelope is Cohere's own `{"id":"<uuid>","message":"Incorrect
API key provided: ***********robe. You can find your API key at
https://dashboard.cohere.com/api-keys."}` on **both** `/models` and
`/chat/completions` (HTTP 401; the key arrives masked mid-string
upstream), the no-auth variant reads `{"id":"…","message":"no api key
supplied"}`, and responses carry an advisory `x-api-warning: Please set
an API version…` header (requests succeed without one). Curated trio is
**docs.cohere.com-derived** (checked 2026-10-26): `command-a-plus-05-2026`
(flagship; note the dated spelling — the roadmap's bare
`command-a-plus` is not what the docs list), `command-a-03-2025`,
`command-a-reasoning-08-2025` — nothing pre-2025-09-wave. What's
deferred to the first funded-key pass: the authed `/models` listing
(exact ids/aliases), chat echo + usage-block position on the compat
lane, the identity self-report, tool-call round-trips (supportsTools is
docs-derived), the `MIAW_INTEGRATION=1` case (wired, gated on
`COHERE_API_KEY` presence) and the playground Test round-trip. Playback
hue: brand pink `#ec8ee0` band (clear of qoder fuchsia `#d946ef` and
minimax rose `#ff3763`); no Cohere mark in Simple Icons — hand-drawn
bold open-C (qoder ring-and-tail precedent); humanize gained a
month-year snapshot rule so `-05-2026` suffixes drop whole. Catalog
`defaultEnabled: false` + `ENABLE_COHERE_PROVIDER` (server env opt-out
`!== 'false'`), mistral-lineage convention — not the `defaultEnabled:
true` the queue note sketched (that would make the flag un-disableable).

### Requirements beyond the standard footprint

- Company `cohere` + icon; humanize. Guide: `COHERE-GUIDE.md` (key
  acquisition, trial-key rate limits, deprecation-wave curation,
  pending-live-pins disclosure).
- Integration: live chat + stream case (wired, awaiting the key).
- **Open rider:** when a `COHERE_API_KEY` lands in `.env`, re-pin the
  curated ids against the live `/models` listing, run the
  `MIAW_INTEGRATION=1` cohere case + playground Test, and flip this
  section to LIVE-VERIFIED.

**Verification checklist:** offline suite green; hermetic provider tests
(auth, SSE, error envelope); `MIAW_INTEGRATION=1` cohere cases
(generate + stream + identity echo + bogus-key honest error — pin the
401 shape); playground card Test + streamed round-trip; guide published
at `/docs/cohere`.

---

## Watchlist (no action)

- **Stealth / Space Bunny Alpha** — #3 weekly tokens (13.9T), vendor
  identity unknown. If it turns out to be a real lab with an API,
  re-rank.
- **Meta muse-spark 1.x** — 4 of Arena top-15. No first-party API
  (weights via generic hosts / OpenRouter) → covered by connectors 3
  and 9.
- **"Hunter Alpha"** on OpenRouter — rumored to be Xiaomi MiMo
  V2-Pro. Verify when Xiaomi ships the id publicly.
- **Claude Mythos 5.1** — appears only in a pricing footnote alongside
  Fable 5.1 (2.5% cache-read tier), no published model page; absent
  from `/models` at the 2026-10-07 sweep. Re-probe during the Part B
  §14 round; do not pre-curate.

---

# Part C — Execution playbook (model strategy + session prompts)

How to run the queue: **one provider (or provider-pair) per fresh
session**, driven by a paste-ready prompt from this part. Fresh
sessions must re-read this doc — the prompts assume no conversational
memory. Keep the roadmap as the single shared spec; executing sessions
update it when live constants differ.

## Model strategy

Rule of thumb: **Surface A (official-API connectors) on Flash, Surface
B (web reverse-engineering) on the flagship tier.** The split follows
the nature of the work: Surface A is pattern-following against 11
in-repo precedents (flash's sweet spot — GLM-5.3-Flash is the
most-consumed model on OpenRouter, overwhelmingly inside coding
agents); Surface B is novel protocol RE (PoW math, TLS walls,
signature clean-rooms) where flagship reasoning earns its cost.

Session models available on this machine (2026-09-28):

| Model | Pool | Use for |
| --- | --- | --- |
| `account:zai-individual-coding-plan/GLM-5.3` | Z.AI Coding Plan | Surface-B sessions; review gates |
| `account:zai-individual-coding-plan/GLM-5.3-Flash` | Z.AI Coding Plan | Surface-A sessions |
| `new-provider/deepseek-v4.1-flash` | QwenCloud | Alternate Surface-A executor — burns QwenCloud quota, spares the Z.AI plan (its weekly 429 resets) |
| `new-provider/qwen3.8-max` | QwenCloud | Alternate Surface-B executor / second-opinion review |
| `account:zai-offpeak-idle-plan/GLM-5.3` (+ Flash) | off-peak idle plan | Unattended heavy work via an idle-time task — full 5.3 quality at idle cost |

Mechanics (ZCode):

- The session model is the user's per-session pick; there is **no
  mid-session model switch**. "Planning on 5.3, execution on Flash"
  concretely means either separate sessions or a workflow.
- Agent-tool subagents **inherit the session model** — there is no
  per-call model choice on the Agent tool.
- **Dynamic workflows are the one true mixed-model mechanism:** a
  GLM-5.3 session writes the workflow; `subagent_model` dispatches
  implementation subagents on Flash; the deterministic script fans out
  per-package wiring; the 5.3 session reviews and integrates. Worth it
  for the big web connectors — overkill for S-effort API connectors.
- Idle-time tasks can run the off-peak-plan models unattended — good
  for long mechanical wiring at low cost, with the spec already
  complete in this doc.

Per-connector assignment:

| Connector | Executor | Notes |
| --- | --- | --- |
| `deepseek` (API) | Flash | alternate: deepseek-v4.1-flash |
| `deepseek-web` | GLM-5.3 | PoW solver port; optional workflow with Flash wiring |
| `mimo` (API) | Flash | |
| `mimo-web` | GLM-5.3 | simplest web protocol; the work is the 24h-token UX |
| `openrouter` | Flash | routing-prefs design needs a 5.3 review pass |
| `grok` (API) | Flash | |
| `grok-web` | GLM-5.3 | resident browser + Cloudflare |
| `kimi` (API) | Flash | |
| `kimi-web` | GLM-5.3 | token refresh + throttle UX |
| `hunyuan` | Flash | |
| `minimax` PAYG | Flash | |
| `minimax` Token Plan | GLM-5.3 | zai-subscription routing pattern |
| `minimax-web` | GLM-5.3 | AGPL clean-room — strictly flagship |
| `mistral` | Flash | |
| `openai-compatible` | GLM-5.3 | multi-endpoint config UX is design work |

**Review gate (after every Flash session):** a GLM-5.3 or qwen3.8-max
session — or a manual pass — reads the full diff, runs the offline
suites, and does the playground E2E. Flash is reliable at wiring but
can skip checklist items; the gate catches that cheaply. A connector
is done only when all three verification layers pass.

## Session workflow: dedicated branch, incremental commits

Every connector session (any model) works on a dedicated branch with
incremental commits — never one big commit, never directly on main:

- Branch from a clean main: `git switch -c feat/<id>-connector`
  (repo convention: `feat/chatgpt-web-connector`,
  `feat/gemini-web-connector`).
- Commit sequence — dependency order; run the touched package's tests
  before each commit and never commit a red suite (fix-forward with
  follow-up commits):
  1. `feat(core): <id> provider — adapter, models, credentials, aggregator wiring`
  2. `feat(ai): <id> catalog descriptor + completeness fixtures`
  3. `feat(server): <id> env wiring + library-integration live case`
  4. `feat(cli): <id> setup flow + status entry`
  5. `feat(playground): <id> card — company group, META, LINKS, brand icon`
  6. `docs: <id> guide + site nav + .env.example + CLAUDE.md env list`

  Web connectors insert their login/token-file work into step 3 and
  add the internal research doc to step 6.
- End state (deepseek precedent, merge 04aa1a6): when ALL three
  verification layers pass — update the provider's roadmap section with
  live-verified constants (final `docs:` commit), merge to main with
  `--no-ff`, delete the local branch, and report per-commit stats +
  verification results. If the live layer could not run (missing key)
  or any layer failed, STOP: leave the branch unmerged and report
  exactly what is pending.

## Session prompt template

Paste into a fresh session, filling `<…>` from the per-provider
blocks below:

```text
Read docs/PROVIDER-ROADMAP.md (internal roadmap, not published). Implement ONLY the
<CONNECTOR_IDS> connector(s) — Part B, Section <N>, "<TITLE>". Do not start any
other provider from the queue.

Spec: that section plus the "Standard connector footprint" checklist — every box,
in order. Pattern reference: <PATTERN_REFERENCE>.
Key facts (verify live; UPDATE the roadmap section when any constant differs —
uncertainty flags are at the doc bottom):
<FACTS_BLOCK>
Env vars: <ENV_VARS>. Curated models: <MODELS>. Guides: <GUIDES>.

If this is a web connector: write the login-capture script first, run
`npm run auth:<id>` headful to capture your session, then build the provider
against the captured token; keep the anti-bot/error paths honest (no silent
fallbacks).

Verification (mandatory, in this order — not done until all three pass):
1. Offline suites green: npm test in packages/core, packages/ai, packages/server.
2. Live case: MIAW_INTEGRATION=1 with the provider's creds in .env, for the new
   library-integration case (skip gracefully when creds are absent).
3. Playground E2E: gateway + playground up, Connect drawer → chat round-trip,
   both stream and non-stream.

Work on a dedicated branch (feat/<id>-connector) with incremental
commits — the exact sequence in "Session workflow" above. When all
three verification layers pass: update the roadmap section with
live-verified constants (final docs commit), merge to main with
--no-ff, delete the branch, and report. If the live layer can't run
or anything fails, stop unmerged and report what's pending.
```

## Per-provider prompt blocks

### 1. `deepseek` (API) — run session on GLM-5.3-Flash

- `<CONNECTOR_IDS>`: `deepseek` (NOT deepseek-web)
- `<PATTERN_REFERENCE>`: the zai-web `OpenAIProvider` base-URL entry in
  `packages/core/src/providers.ts` (~L322) for the transport;
  `qwencloud-provider.ts` for API-key + catalog wiring; commit
  `753ed8f` for the full footprint
- `<FACTS_BLOCK>`: base `https://api.deepseek.com` (OpenAI-compatible
  `/chat/completions` + `/models` + Responses; `/anthropic` optional
  follow-up); models `deepseek-flash`, `deepseek-v4-pro` (1M ctx);
  keys from `platform.deepseek.com`; PAYG, off-peak 50%
- `<ENV_VARS>`: `DEEPSEEK_API_KEY`, `ENABLE_DEEPSEEK_PROVIDER`
- `<MODELS>`: `deepseek/deepseek-flash`, `deepseek/deepseek-v4-pro`
- `<GUIDES>`: `docs/DEEPSEEK-GUIDE.md` + vitepress rewrites/sidebar +
  playground LINKS

### 1b. `deepseek-web` — run session on GLM-5.3

- `<CONNECTOR_IDS>`: `deepseek-web`
- `<PATTERN_REFERENCE>`: `qwen-web-provider.ts` (web SSE provider +
  Baxia punishment handling), `server/src/qwen-baxia-harvester.ts`
  (extend for DeepSeek), `chatgpt-web-provider.ts` `parseChatgptSse`
  for the delta-parser + thinking-split shape; commit `7dec949`
- `<FACTS_BLOCK>`: SSE `POST chat.deepseek.com/api/v0/chat/completion`;
  sessions via `/api/v0/chat_session/create`; auth `userToken`
  (localStorage); **Baxia PoW** `GET /api/v0/chat/create_pow_challenge`
  → `{challenge, salt, difficulty, expire_at, signature}` (Base64
  JSON) → WASM hash solver → `X-Ds-Pow-Response` header (scheme
  rotates — swappable solver module); Cloudflare sometimes →
  `DEEPSEEK_WEB_TRANSPORT=node|browser` escape hatch; port the solver
  per `boykopovar/aiodeepseek` `docs/en/pow.md`; vendoring candidate
  `TQZHR/deepseek2api` (Node, MIT, zero-dep)
- `<ENV_VARS>`: `DEEPSEEK_WEB_TOKEN`, `DEEPSEEK_WEB_TRANSPORT`,
  `ENABLE_DEEPSEEK_WEB_PROVIDER`; token file
  `.deepseek-web-token.env`
- `<MODELS>`: pin web ids observed at capture
- `<GUIDES>`: `DEEPSEEK-WEB-GUIDE.md` + internal
  `DEEPSEEK-WEB-RESEARCH.md` (srcExclude)

### 2. `mimo` (API) — Flash

- `<CONNECTOR_IDS>`: `mimo`
- `<PATTERN_REFERENCE>`: `qwencloud-provider.ts` (API key + models);
  zai-web `OpenAIProvider` entry
- `<FACTS_BLOCK>`: base `https://api.xiaomimimo.com/v1` (OpenAI-compat;
  Anthropic endpoint claimed but unpublished — do NOT ship an
  Anthropic surface until verified); keys from
  `platform.xiaomimimo.com` (~¥10 credit); pin V2.6 ids only (V25
  "Offline Soon"); Token-Plan base `token-plan-cn.xiaomimimo.com/v1`
  is community-reported — verify before wiring
- `<ENV_VARS>`: `MIMO_API_KEY`, `ENABLE_MIMO_PROVIDER`
- `<MODELS>`: `mimo/mimo-v2.6-flash`, `mimo/mimo-v2.6-pro` (+
  `-ultraspeed`)
- `<GUIDES>`: `MIMO-GUIDE.md`

### 2b. `mimo-web` — GLM-5.3

- `<CONNECTOR_IDS>`: `mimo-web`
- `<PATTERN_REFERENCE>`: `qwen-web-provider.ts` (simple HTTP+SSE web
  bridge) + `server/src/qwen-web-login`-style capture; port protocol
  from `Fly143/MiMo2API` (Python, MIT)
- `<FACTS_BLOCK>`: SSE `POST aistudio.xiaomimimo.com/open-apis/bot/chat`;
  models via `GET /open-apis/bot/config`; auth Xiaomi SSO cookies
  (`serviceToken` ~24h expiry, `userId`, `xiaomichatbot_ph`); no
  PoW/captcha; old model versions risk bans — pin current ids only.
  The 24h expiry is the core UX problem: honest re-auth error +
  `npm run auth:mimo-web` refresh path
- `<ENV_VARS>`: `MIMO_WEB_TOKEN`/`MIMO_WEB_SESSION`,
  `ENABLE_MIMO_WEB_PROVIDER`; `.mimo-web-token.env`
- `<GUIDES>`: `MIMO-WEB-GUIDE.md` + internal research doc

### 3. `openrouter` — Flash (with a 5.3 review pass for routing prefs)

- `<CONNECTOR_IDS>`: `openrouter`
- `<PATTERN_REFERENCE>`: `OpenAIProvider` + a thin override layer
  (attribution headers, `provider` routing object, SSE
  `finish_reason: "error"` pass-through); live `/models` via
  `dynamicModelProviders` (see zai-web/qwencloud entries)
- `<FACTS_BLOCK>`: base `https://openrouter.ai/api/v1`; Bearer
  `sk-or-v1-…`; free plan = 25+ `:free` models, 50 req/day (20 RPM);
  5.5% Standard fee; per-key credit caps; `GET /api/v1/key` for the
  Test/status action; attribution headers `HTTP-Referer` + `X-Title`;
  default `data_collection: 'deny'`; regional `us./eu.` gateways are
  Business-plan only (document, don't default); Stripe acquisition
  2026-09-19 — re-check pricing at build
- `<ENV_VARS>`: `OPENROUTER_API_KEY`, `ENABLE_OPENROUTER_PROVIDER`,
  optional `OPENROUTER_BASE_URL`
- `<MODELS>`: curated top-20 from this roadmap's rankings table;
  humanizer must group `vendor/model` ids by vendor prefix
- `<GUIDES>`: `OPENROUTER-GUIDE.md`

### 4. `grok` (API) — Flash / 4b. `grok-web` — GLM-5.3

- `<CONNECTOR_IDS>`: `grok` then `grok-web` (separate sessions)
- `<PATTERN_REFERENCE>`: API — `OpenAIProvider` (check Responses-API
  parity against the codex provider's `responses` capability); web —
  clone `chatgpt-web-agent.ts` resident-browser pattern + port the SSO
  flow from `chenyme/grok2api` (Go, MIT, 7.7k★, active)
- `<FACTS_BLOCK>`: API base `https://api.x.ai/v1`, model `grok-4.7`
  ($2/$6 per 1M), keys from console.x.ai. Web: `grok.com`, `sso`
  cookie, Cloudflare (cf_clearance IP-bound → resident Chrome is the
  default transport); free tier is a capped fast model — flagship
  needs SuperGrok $30 / Heavy $300; model list must reflect the
  account tier honestly
- `<ENV_VARS>`: `XAI_API_KEY`, `ENABLE_GROK_PROVIDER`;
  `GROK_WEB_SESSION`, `GROK_WEB_TRANSPORT`,
  `ENABLE_GROK_WEB_PROVIDER`; `.grok-web-profile/` +
  `.grok-web-token.env`
- `<GUIDES>`: `GROK-GUIDE.md` (at `/docs/grok`), `GROK-WEB-GUIDE.md`

### 5. `kimi` (API) — Flash / 5b. `kimi-web` — GLM-5.3

- `<CONNECTOR_IDS>`: `kimi` then `kimi-web` (separate sessions)
- `<PATTERN_REFERENCE>`: API — `OpenAIProvider`; web — port
  `chopper1026/kimi2api` (Python, MIT) token-refresh design:
  refresh→access exchange on 401, per-account device id, 429
  `Retry-After` honored with honest errors
- `<FACTS_BLOCK>`: API `https://api.moonshot.ai/v1` (intl) /
  `api.moonshot.cn/v1` (CN) + Anthropic-compat `/anthropic` on both
  (community-verified — re-verify); `kimi-k3` $3/$15 per 1M (needs $1
  top-up), `kimi-k2.7-code` $0.95/$4. Web: `kimi.com`, JWT/refresh
  token from localStorage, dynamic model list from the frontend (pin
  at capture), no PoW — 429 cooldowns only; single-user framing in
  the guide (K3 sharing crackdowns)
- `<ENV_VARS>`: `KIMI_API_KEY`, `ENABLE_KIMI_PROVIDER`;
  `KIMI_WEB_TOKEN`, `ENABLE_KIMI_WEB_PROVIDER`; `.kimi-web-token.env`
- `<MODELS>`: `kimi/kimi-k3`, `kimi/kimi-k2.7-code` (+ highspeed)
- `<GUIDES>`: `KIMI-GUIDE.md`, `KIMI-WEB-GUIDE.md`

### 6. `hunyuan` — Flash

- `<CONNECTOR_IDS>`: `hunyuan` (API only)
- `<PATTERN_REFERENCE>`: `OpenAIProvider` base-URL entry
- `<FACTS_BLOCK>`: base `https://api.hunyuan.cloud.tencent.com/v1`
  (OpenAI-compat, Bearer); model `hy4-preview` (+ live `/models` if
  supported); legacy TC3 API decommissions 2026-12-21 — guide note;
  TokenHub migration unverified — check whether new models need it
- `<ENV_VARS>`: `HUNYUAN_API_KEY`, `ENABLE_HUNYUAN_PROVIDER`
- `<GUIDES>`: `HUNYUAN-GUIDE.md`

### 7. `minimax` PAYG — Flash / Token Plan — GLM-5.3 / `minimax-web` — GLM-5.3

- `<CONNECTOR_IDS>`: `minimax` (PAYG first; Token Plan routing second;
  web only on demand)
- `<PATTERN_REFERENCE>`: PAYG — `OpenAIProvider`; Token Plan — the
  `zai-subscription-provider.ts` pattern (Anthropic-compat base +
  subscription billing); web — **clean-room only** from
  `juangchuank-ops/minimax2api` (AGPL: reference the protocol, never
  the code)
- `<FACTS_BLOCK>`: base `https://api.minimax.io/v1` + official
  `https://api.minimax.io/anthropic`; M3 $0.30/$1.20 ≤512k (tiering
  doubles above), M2.7, M2.5 legacy; `service_tier: priority` 1.5×;
  M3.1-Flash-Preview is Token-Plan-only; Token Plan Plus $22 / Max
  $55 / Ultra $132 per month, 5h rolling + weekly windows; web
  protocol needs JS-bundle MD5 signatures (`x-signature`, `yy`) +
  synthetic fingerprint + `realUserID`, and an overseas exit IP for
  the intl endpoint
- `<ENV_VARS>`: `MINIMAX_API_KEY` (+ Token Plan key split if routed),
  `ENABLE_MINIMAX_PROVIDER`
- `<MODELS>`: `minimax/minimax-m3`, `minimax/minimax-m2.7`
- `<GUIDES>`: `MINIMAX-GUIDE.md` (Token Plan section) + research doc
  if web attempted

### 8. `mistral` — Flash

- `<CONNECTOR_IDS>`: `mistral` (API only)
- `<FACTS_BLOCK>`: base `https://api.mistral.ai/v1`; models Large 3
  ($0.5/$1.5), Medium 3.5 ($1.5/$7.5) — Magistral/Devstral/Pixtral
  deprecated, don't curate; Vibe Pro $14.99/mo includes $30 API
  credits (guide note, no separate connector)
- `<ENV_VARS>`: `MISTRAL_API_KEY`, `ENABLE_MISTRAL_PROVIDER`
- `<GUIDES>`: `MISTRAL-GUIDE.md`

### 9. `openai-compatible` — GLM-5.3

- `<CONNECTOR_IDS>`: `openai-compatible` (+ host presets)
- `<PATTERN_REFERENCE>`: `OpenAIProvider` with user-configured base +
  multi-endpoint config; the playground grouped Connect drawer (see
  the redesign commits) for per-host cards
- `<FACTS_BLOCK>`: presets Groq `api.groq.com/openai/v1`, Cerebras
  `api.cerebras.ai/v1`, Together `api.together.ai/v1`, Fireworks
  `api.fireworks.ai/inference/v1`, DeepInfra
  `api.deepinfra.com/v1/openai` (note suffix), Novita
  `api.novita.ai/openai/v1` (path drift — verify), SiliconFlow
  `api.siliconflow.com/v1` (+ `.cn`), Chutes `llm.chutes.ai/v1` (free
  tier reportedly gone); per-preset quirks: `/models` support, path
  variants, error schemas
- `<ENV_VARS>`: `OPENAI_COMPATIBLE_BASE_URL` +
  `OPENAI_COMPATIBLE_API_KEY`, or `.miaw/openai-compatible.json`
- `<GUIDES>`: `OPENAI-COMPATIBLE-GUIDE.md`

### 10. `nim` — Flash

- `<FACTS_BLOCK>`: base `https://integrate.api.nvidia.com/v1`
  (OpenAI-compat); `nvapi-` keys from build.nvidia.com; free tier
  (~1,000 credits, migrating to PAYG — re-verify); model
  `nvidia/nemotron-3-ultra`
- `<ENV_VARS>`: `NVIDIA_API_KEY`, `ENABLE_NVIDIA_PROVIDER`
- `<GUIDES>`: `NIM-GUIDE.md` (renamed to match the provider id like the
  other guides — grok precedent)

### 13. `qoder` (Forward API) — Flash / 13b. `qoder-web` (client protocol) — GLM-5.3

- `<FACTS_BLOCK>`: Surface A base `https://api.qoder.com/v1`
  (OpenAI-shaped `/chat/completions`); PAT (`pt-…`) from
  qoder.com/account/integrations as plain Bearer; models per Part B §13
  key table. Surface B gateway `https://api1.qoder.sh/algo/api/v2/…` +
  jobToken exchange at `https://openapi.qoder.sh/api/v1/jobToken/exchange`,
  COSY signing (see §13) — port `minglu6/pi-provider-qoder` (MIT, TS)
- `<ENV_VARS>`: `QODER_API_KEY`, `ENABLE_QODER_PROVIDER` /
  `QODER_WEB_PAT`, `QODER_WEB_BASE_URL`, `ENABLE_QODER_WEB_PROVIDER`
- `<GUIDES>`: `QODER-GUIDE.md` / `QODER-WEB-GUIDE.md`
- Hermetic-first when no PAT is in `.env` (compat-round live-pending
  precedent); live-verify the PAT-as-Bearer acceptance + model ids the
  moment a PAT lands.

---

## Sources

Rankings: openrouter.ai/rankings · openrouter.ai/api/v1/models ·
openrouter.ai/providers · arena.ai/leaderboard (+/text) ·
artificialanalysis.ai · pceuropa.net · demandsignals.co ·
getmaxim.ai (enterprise poll).

DeepSeek: api-docs.deepseek.com/quick_start/pricing ·
api-docs.deepseek.com/guides/anthropic_api · github.com/TQZHR/
deepseek2api · github.com/xtekky/deepseek4free · github.com/
boykopovar/aiodeepseek (PoW docs) · github.com/kardeiro/deepseek-proxy ·
github.com/iidamie/deepseek2api (archived) · news.southcn.com
(free-web statement).

MiMo: mimo.xiaomi.com/zh · mimo.mi.com · platform.xiaomimimo.com ·
github.com/Fly143/MiMo2API · github.com/wtz44/mimo-free-api ·
github.com/Water008/MiMo2API · github.com/zouyuxuan122/
dsh-our-free-model · github.com/titenq/mimo-tui ·
github.com/Fly143/xiaomi-mimo-desktop-api.

OpenRouter: openrouter.ai/docs/api-reference/authentication ·
/docs/api-reference/limits · /guides/features/provider-routing ·
/guides/features/in-region-routing · openrouter.ai/pricing ·
openrouter.ai/blog/announcements/1-million-free-byok-requests-per-month ·
saasrise.com (Stripe acquisition 2026-09-19) · signaltitans.com (US
region GA) · ofox.ai (markup analysis).

Grok: api.x.ai docs · github.com/chenyme/grok2api.

Kimi: platform.kimi.ai/docs/guide/kimi-k3-quickstart ·
platform.kimi.ai/docs/pricing/chat · kimi.com/en/help/membership/
membership-pricing · github.com/chopper1026/kimi2api ·
github.com/ForgetMeAI/FreeKimiAPI · github.com/izaart95-jpg/KimiFreeAPI ·
github.com/xiaoY233/Kimi-Free-API · github.com/LLM-Red-Team/kimi-cc ·
CavinHuang/claude-code-switch (Anthropic base-URL config).

Hunyuan: api.hunyuan.cloud.tencent.com/v1 docs · legacy TC3
decommission notice · github.com/chenwr727/yuanbao-free-api ·
github.com/zhangjianqiang123/hy3-proxy.

MiniMax: platform.minimax.io/docs/guides/pricing-paygo.md ·
/docs/guides/quickstart-preparation.md · /docs/token-plan/intro.md ·
/docs/llms.txt · agent.minimax.io · github.com/juangchuank-ops/
minimax2api (AGPL — reference only) · github.com/xiaoY233/
MiniMax-Free-API · github.com/bigdata2211it-web/opencode-free-proxy.

Mistral: api.mistral.ai/v1 docs · Vibe rebrand coverage (May 2026).

Qoder: docs.qoder.com/account/pricing (+/Credits, /account/enterprise/models,
/events/offpeakrate) · docs.qoder.com/account/teams/openapi (+/conventions,
/get-api-key, /usage) · docs.qoder.com/cloud-agents/quickstart (+/billing,
/api/conventions/authentication) · docs.qoder.com/cli/sdk/authentication ·
github.com/minglu6/pi-provider-qoder (MIT TS port source) ·
github.com/fengyinxia/qoder2api · github.com/EchoPing07/Qoder-2API-Go ·
github.com/bzym2/QoderGateway · github.com/foxy1402/qoder-proxy ·
github.com/diegosouzapw/OmniRoute/discussions/2244 (Forward-API confirmation) ·
pi.dev/packages/pi-qoder-provider.

Hosts: console.groq.com/docs/overview (+rate-limits) ·
inference-docs.cerebras.ai · docs.together.ai ·
docs.fireworks.ai/tools-sdks/openai-compatibility ·
docs.deepinfra.com · docs.novita.ai/guides/quickstart ·
docs.siliconflow.com · docs.litellm.ai (openai_compatible pattern).

Ecosystem: github.com/orgs/LLM-Red-Team/repositories (purged) ·
github.com/router-for-me/CLIProxyAPI · github.com/QuantumNous/new-api ·
github.com/songquanpeng/one-api · github.com/tbphp/gpt-load ·
github.com/yym68686/uni-api.

Chinese clouds: qianfan.cloud.baidu.com · volcengine.com/docs/ark ·
platform.stepfun.com (+ Step Plan docs) · github.com/stepfun-ai/
Step-3.5-Flash · chinaidb.com / 51cto.com (01.AI halt).

Uncertainty flags carried into implementation: MiMo Anthropic endpoint
(claimed, unpublished); MiMo CN token-plan base (community-reported);
DeepSeek Expert Mode V4-Pro gating (secondary source); ~~Kimi
Anthropic endpoints (community-verified)~~ (RESOLVED 2026-10-05:
live-verified + shipped natively); Kimi K3 web model ids;
Hunyuan TokenHub migration; Novita base path; Chutes free-tier
discontinuation; NVIDIA NIM free tier (RESOLVED 2026-10-04: trial
credits historically ~1k, catalog migrating to PAYG — state is
console-only, no API surface); Perplexity Agent API protocol.
