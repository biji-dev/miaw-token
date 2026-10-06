# MiniMax Token Plan (Subscription Key) — internal research record

**Status: LIVE-PROBED 2026-10-06.** Every fact below was derived from live probes
against `api.minimax.io` / `www.minimax.io` with a real Token Plan Subscription Key
(`sk-cp-…`, held by the user, stored as `MINIMAX_TOKEN_PLAN_API_KEY` in `.env`),
cross-checked against MiniMax's own published docs (`platform.minimax.io/docs`,
fetched as raw markdown via `llms.txt`). Where docs and probes disagreed or docs
were silent, the probe won. This document is internal (`srcExclude`d from the docs
site).

## The one-paragraph answer

The Subscription Key is **not** a plain PAYG key with server-side accounting: it
authenticates against the **same base URLs with the same Bearer header** as the PAYG
API Key, but the **model catalog is key-gated** — `MiniMax-M3.1-Flash-Preview`
answers 200 under the Subscription Key and 400 `unknown model` under the PAYG key
on the identical request. That observable routing difference is what justifies a
separate gateway surface (`minimax-token-plan`), following the zai-subscription /
zai-web twin-connector precedent rather than qwencloud-style in-provider routing
(qwencloud routes by key prefix to a *different base*; here both key types share
one base and one protocol, so a single provider with one credential slot cannot
serve both catalogs unambiguously).

## Auth model

- Key acquisition: platform.minimax.io → **Account / Billing / Token Plan**
  (`/user-center/payment/token-plan`), described in docs as the **Subscription
  Key** — one per user per Team, may exist before any seat is purchased
  (unusable until a Token Plan seat or Credits access exists).
- Key prefix observed: **`sk-cp-`** (PAYG keys observed as `sk-api-`/`sk-`).
- Transport: identical to PAYG — `Authorization: Bearer <key>` on
  `https://api.minimax.io/v1` (OpenAI-compatible) and
  `https://api.minimax.io/anthropic` (Anthropic-compatible). No special headers.
- Docs are explicit: **"The Subscription Key is not interchangeable with
  pay-as-you-go API Keys."** Live-confirmed in both directions (PAYG key can't see
  M3.1-Flash-Preview; Subscription Key works everywhere PAYG does).

## Model catalog — the key-gated difference

| id | PAYG key | Subscription Key |
| --- | --- | --- |
| `MiniMax-M3`, `MiniMax-M2.7` (+ M2/M2.1/M2.5 + highspeed) | 200 | 200 |
| `MiniMax-M3.1-Flash-Preview` | **400 2013 unknown model** | **200** |

- `/v1/models` and `/anthropic/v1/models` return the **same 8 capitalized PAYG ids
  under both key types** — the Token-Plan-only model is *not listed* even under the
  Subscription Key. The catalog difference is only observable by calling chat. So a
  connector's curated list must carry `MiniMax-M3.1-Flash-Preview` statically; the
  dynamic sync filter can't discover it.
- Id resolution: case-insensitive **only with the full `MiniMax-` prefix**
  (`minimax-m3.1-flash-preview` → 200, echoed as canonical
  `MiniMax-M3.1-Flash-Preview`; bare `M3.1-Flash-Preview` / `m3.1-flash-preview`
  → 400 2013). The PAYG family behaves the same way per the 2026-10-02 session.
- Error for unknown/gated models (PAYG key, own envelope):
  `{"type":"error","error":{"type":"bad_request_error","message":"invalid params,
  unknown model '…' (2013)","http_code":"400"},"request_id":…}` — note the error
  message lowercases whatever id was sent.

## Response shapes (identical protocol, two per-model differences)

Non-stream `/v1/chat/completions` and its SSE stream are **byte-shape-identical**
to the PAYG surface the `minimax` connector already parses (inline
`<think>…</think>` reasoning in content on M3; role frame → coarse deltas →
finish_reason on the last content delta → usage only on a trailing
choices-empty chunk → no `data: [DONE]`; `stream_options.include_usage` from the
first call). Two M3.1-Flash-Preview specifics (live 2026-10-06):

- On `/v1` it answers **without any reasoning** — no `<think>` block, no
  `completion_tokens_details.reasoning_tokens`, and a leaner message (`name` /
  `audio_content` fields absent). The existing adapter needs no change; the inline
  splitter just never fires.
- On `/anthropic` it emits **proper Anthropic `thinking` blocks** (with
  `signature` and `usage.output_tokens_details.thinking_tokens`) — handled by the
  shared `anthropic-sse.ts` path. The docs FAQ confirms thinking depth is a real
  consumption axis for this model ("the higher the thinking depth for M3.1 Flash
  Preview, the more it consumes").

Bad key (last char flipped): **HTTP 401, MiniMax's own envelope** —
`{"type":"error","error":{"type":"authorized_error","message":"login fail: Please
carry the API secret key in the 'Authorization' field of the request header
(1004)","http_code":"401"},"request_id":…}` — same as PAYG (`http_code` is a
string in the body; surfaced verbatim).

## Quota windows and the usage endpoint

- Plan shape (docs + roadmap, consistent): Plus $22 / Max $55 / Ultra $132 per
  month, flat fee, usage metered at PAYG-equivalent rates against a shared usage
  bar; **5-hour rolling + 7-day weekly windows**, both starting at first use,
  resetting independently, no carryover; non-video models require remaining usage
  in BOTH windows. Tier agent-concurrency hints: 3-4 / 4-5 / 6-7 agents.
- **Live quota endpoint** (documented in the M Plan FAQ, "Method 3"):
  `GET https://www.minimax.io/v1/token_plan/remains` with
  `Authorization: Bearer <Subscription Key>` — **note the different host
  (`www.minimax.io`, not `api.minimax.io`)**. Live 200 response:

  ```json
  {"model_remains":[{
     "start_time":1791261720404,"end_time":1791279720404,
     "remains_time":2310282,
     "current_interval_total_count":0,"current_interval_usage_count":0,
     "model_name":"general",
     "current_weekly_total_count":0,"current_weekly_usage_count":0,
     "weekly_start_time":1791207543682,"weekly_end_time":1791812343682,
     "weekly_remains_time":534933560,
     "current_interval_status":1,"current_interval_remaining_percent":99,
     "current_weekly_status":1,"current_weekly_remaining_percent":99
   }],"base_resp":{"status_code":0,"status_msg":"success"}}
  ```

  One `general` pool covers all non-video models (per FAQ, all modalities share
  the limit). `start_time`/`end_time` are **epoch ms** (5h apart exactly);
  `*_remaining_percent` (0-100) is the usage-bar number; `*_status: 1` observed
  with quota available. This powers the connector's key-status line (both windows'
  remaining percent + reset time derived from `end_time`).
- Alternative checks: console page `platform.minimax.io/console/usage`, or
  `mmx quota` (MiniMax CLI). No `api.minimax.io` usage route exists (404s for
  `/v1/usage`, `/v1/token-plan/usage`, etc.).

## Window exhaustion — documented shape, live shape pending

Cannot be forced honestly (burning a whole 5h/weekly window is not a probe), so
the live error shape is **unobserved**. Documented facts:

- Error code table (`/docs/api-reference/errorcode.md`): **2056 = "usage limit
  exceeded — Please wait for the resource release in the next 5-hour window."**
  Companion codes: 1002 rate limit, 1041 conn limit (request-rate limits are
  SEPARATE from usage windows per the usage-rules page — "rate limited before
  reaching your usage limit" is a documented, non-quota condition).
- Docs' guidance on hitting the limit: purchased **Credits** auto-cover overage
  within plan coverage; otherwise upgrade, switch to the PAYG key, or wait for the
  window reset.
- The connector surfaces upstream error bodies **verbatim** (no envelope
  rewriting), so whatever body arrives with 2056 passes through to the client —
  same discipline as the zai weekly-limit error, which names its reset time in the
  upstream message. If a real exhaustion body turns out to omit the reset time,
  the key-status line (remains endpoint) is the honest way to show it.

## Product naming (docs drift, recorded so future sessions aren't confused)

MiniMax renamed the subscription line **"M Plan"** in current docs
(`/docs/m-plan/*`); "Token Plan" pages (`/docs/token-plan/*`) remain for existing
subscribers, and the roadmap's "Billing → Token Plan" acquisition path still
matches the console URL. The user's key is a Token Plan-era Subscription Key
(`sk-cp-`). M Plan MCP extras (`web_search`, `understand_image` tools) and
multimodal coverage (image/speech) exist on the subscription but are out of scope
for this chat connector. Monthly-only offer pages and team/Credits mechanics are
irrelevant here.

- Identity self-report (live 2026-10-06, integration run): the model echo is
  exact (`MiniMax-M3.1-Flash-Preview`), but M3.1-Flash-Preview answers "OpenAI
  created me, and I belong to the GPT model family" — a distillation artifact
  (deepseek-v4-pro precedent); identity asserts are echo-only for this model.

## Design decision (implementation record)

Separate provider id **`minimax-token-plan`**, own card/env/flag
(`MINIMAX_TOKEN_PLAN_API_KEY`, `ENABLE_MINIMAX_TOKEN_PLAN_PROVIDER`),
`MinimaxTokenPlanProvider` subclassing `MinimaxProvider` (protocol is shared;
only id, credential hint, curated models, and the token-plan-only listModels
append + keyStatus differ). Curated catalog: `MiniMax-M3`, `MiniMax-M2.7`,
`MiniMax-M3.1-Flash-Preview` — the PAYG pair plus the Token-Plan-only model;
`listModels` appends `MiniMax-M3.1-Flash-Preview` to the upstream 8 (it is never
listed) so the dynamic sync sees it, and the aggregator allowlist keeps exactly
the curated trio. The PAYG `minimax` connector is untouched behaviorally (its
credential-missing message and tests are byte-identical).
