# Qoder Client-Protocol Bridge Guide

The `qoder-web` connector speaks the **private client protocol the Qoder
IDE/CLI use** — the COSY-signed gateway at `api3.qoder.sh` — natively from
the gateway (no sidecar, no browser). The same PAT (`pt-…`) that feeds the
official Forward API connector unlocks it; the bridge exchanges it for a
short-lived job token automatically.

## Important Boundary

- **Credential = the same Qoder PAT.** `QODER_WEB_PAT` wins; when it is
  empty the connector falls back to `QODER_API_KEY` — one PAT can feed both
  Qoder connectors at once.
- **Protocol, not API.** Every gateway request carries the COSY header
  suite (random AES-128 key wrapping your identity, RSA-transported key,
  MD5 signature over payload+key+timestamp+body+sigpath, machine-id
  headers) and an `Encode=1` obfuscated body (base64 → rotated thirds →
  custom alphabet). Constants are pinned from the MIT TypeScript reference
  `minglu6/pi-provider-qoder` and the qoder2api family (roadmap Part B
  §13 Surface B).
- **Token lifecycle (automatic)**: PAT → `POST openapi.qoder.sh/api/v1/jobToken/exchange`
  → job token (`jt-…`, ~24h) + refresh token (`jrt-…`, ~48h, rotated on
  refresh). Identity comes from `/api/v1/userinfo` (the COSY suite needs a
  real user id — an invented one gets an opaque gateway 500). Expired
  sessions refresh through the JRT; a rejected JRT re-exchanges from the
  PAT exactly once before failing honestly. **Live-verified 2026-10-21**:
  the full ladder (exchange → userinfo → COSY chat/model-list) runs green
  against `api3.qoder.sh`, and the tampered-token drill below proved the
  expiry path end-to-end.
- **Live pins (2026-10-21, first PAT round):**
  - **Host `api3.qoder.sh` serves** (the provider default stands; the
    `api1` variant from EchoPing07 needed no flip).
  - **Reasoning arrives as `reasoning_content` deltas** — no `<think>` tags
    inside `content` on `qmodel_38max`/`qfmodel`/`ultimate`, so no splitter
    is needed.
  - **The inner chunks' `model` field always echoes `auto`** regardless of
    the requested wire key — the parser's use of the requested key is the
    only honest echo.
  - **Usage rides a trailing `choices: []` chunk** and carries more than
    the token triple upstream: `{billable, prompt_tokens,
    prompt_tokens_details.{cached_tokens,cacheable_tokens},
    completion_tokens, completion_tokens_details.reasoning_tokens,
    total_tokens, credits, original_credits}` — credits/original_credits
    DO ride along (the adapter forwards the token triple only).
  - **Expired-login arrives IN-BAND inside HTTP 200 SSE** as
    `{"statusCodeValue":403,"statusCode":"FORBIDDEN","body":"{\"code\":\"105\",\"message\":\"Login expired\"}"}`
    — the classifier + single re-auth retry were proven live by tampering
    the cached jobToken (recovered transparently). Quirk: the gateway held
    the tampered stream ~3 minutes before delivering the in-band rejection.
  - **Plan/quota rider**: `GET openapi.qoder.sh/api/v2/quota/usage` with the
    jobToken Bearer answers 200 — `{userType, usageType: "credits",
    isQuotaExceeded, expiresAt, userQuota: {total, used, remaining,
    percentage, unit: "credits"}, orgResourcePackage,
    isPlanQuotaProrated, upgradeUrl}` (observed on a teams plan). Display
    wiring is a follow-up; the connector does not call it.
- **Single-user framing**, like every web-tier connector: the PAT carries
  your account's privileges and the credits it spends.

## Setup

1. Mint a PAT at
   [qoder.com/account/integrations](https://qoder.com/account/integrations)
   (shown once — copy it).
2. Put it in `.env` (or run `npm run setup qoder-web`):

   ```dotenv
   ENABLE_QODER_WEB_PROVIDER=true
   QODER_WEB_PAT=pt-xxxxxxxxxxxxxxxx
   # Optional overrides:
   # QODER_WEB_BASE_URL=          # default https://api3.qoder.sh
   # QODER_WEB_OPENAPI_BASE_URL=  # default https://openapi.qoder.sh
   ```

   China twin: `https://gateway.qoder.com.cn` /
   `https://openapi.qoder.com.cn` via the two overrides.

3. Restart the gateway — `qoder-web/*` models appear under the **Qoder**
   group in the playground.

## Models

Friendly ids map onto the gateway's **wire keys** (lineup + display names +
reasoning flags live-verified 2026-10-21 against `/algo/api/v2/model/list`):

| Model id | Wire key | Display name (live) | Reasoning | Thinking efforts | Free |
| --- | --- | --- | --- | --- | --- |
| `qoder-web/auto` | `auto` | Auto | — | — | |
| `qoder-web/ultimate` | `ultimate` | Ultimate | ✔ | low/medium/high(default)/xhigh/max | |
| `qoder-web/efficient` | `efficient` | Efficient | — | — | ✔ |
| `qoder-web/qwen3.8-max` | `qmodel_38max` | Qwen3.8-Max | ✔ | low/medium/xhigh(default) | |
| `qoder-web/qwen3.8-flash` | `qfmodel` | Qwen3.8-Flash | ✔ | low/medium(default)/xhigh | ✔ |
| `qoder-web/qwen3.7-plus` | `qmodel` | Qwen3.7-Plus | — | — | |
| `qoder-web/deepseek-v4-pro` | `dmodel` | DeepSeek-V4-Pro | ✔ | high/max(default) | |
| `qoder-web/deepseek-flash` | `dfmodel` | DeepSeek-Flash | ✔ | low/high/max(default) | |
| `qoder-web/glm-5.3` | `gmodel` | GLM-5.3 | ✔ | low/high/max(default) | |
| `qoder-web/glm-5.3-flash` | `gfmodel` | GLM-5.3-Flash | ✔ | high/max(default) | |
| `qoder-web/kimi-k3` | `kmodel_latest` | Kimi-K3 | —* | low/high/max(default) | |
| `qoder-web/kimi-k2.8-preview` | `kmodel` | Kimi-K2.8-Preview | —* | low/high/max(default) | |
| `qoder-web/minimax-m3.1-flash` | `mmodel` | MiniMax-M3.1-Flash | — | — | |

\* `kmodel_latest`/`kmodel` advertise `is_reasoning: false` yet still carry a
`thinking_config` — the two flags are independent upstream; the connector
sends the live `is_reasoning` value per key. Live corrections vs the
hermetic first cut: `performance` and `qmodel_latest` are NOT in the chat
list (`performance` survives only under the `inline` autocomplete list;
`qmodel` is Qwen3.7-**Plus**), and `mmodel` is MiniMax-**M3.1-Flash**, not
M2.7. Identity spot-checks: `ultimate` self-reported "I'm Claude, made by
Anthropic" (the tier currently routes to a Claude-family model);
`qmodel_38max` named Alibaba's Tongyi Lab / Qwen family.

Tools ride the protocol (OpenAI-shaped definitions pass through verbatim;
`supportsTools` is on). The provider deliberately stays OUT of the dynamic
model sync (kimi-web precedent): the live-verified statics are the catalog
(the dynamic-key pattern matches exactly the live chat list).

Streaming: the gateway's SSE is **double-enveloped** — each `data:` frame is
`{"statusCodeValue":200,"statusCode":"OK","headers":{…},"body":"<OpenAI-ish
chunk JSON>"}`; reasoning arrives as `reasoning_content` deltas and usage as
a trailing `choices: []` snapshot (carried on the deferred closing chunk). A
final stats frame (`firstTokenDuration`/`totalDuration`/`serverDuration`)
rides outside the envelope and is ignored.

## Local Integration Test

```bash
MIAW_INTEGRATION=1 npx vitest run packages/server/src/library-integration.test.ts
```

`qoder-web` cases (generate + stream on `qoder-web/ultimate`, identity
echoes on `ultimate` + `qwen3.8-max`) run once the PAT is set — green in
the 2026-10-21 live round. The `qoder` (Surface A) cases skip cleanly on
the pinned 401 TOKEN_INVALID verdict.

## Common Failures

| Symptom | Cause | Fix |
| --- | --- | --- |
| `Qoder web credentials are missing. Set QODER_WEB_PAT…` | Neither `QODER_WEB_PAT` nor `QODER_API_KEY` set. | Mint a PAT and set one of them. |
| `QoderWebSessionExpiredError` after one automatic retry | PAT revoked/expired on both the JRT and exchange paths. | Re-mint the PAT at qoder.com/account/integrations. |
| `Qoder gateway in-band error (403)` mid-stream | Expired-login arrives inside HTTP 200 SSE (code 105). | Already retried once automatically; if it persists, re-mint the PAT. |
| `Qoder userinfo returned no user id` | The exchange worked but identity resolution failed. | Check the PAT's scopes; report the body verbatim. |
| `Qoder web stream failed (200)` | The gateway answered a JSON body instead of SSE (WAF/captcha shape). | The body is surfaced verbatim — read it; new shapes grow the classifier. |

## Automated Coverage

- `packages/core/src/qoder-web-provider.test.ts` — Encode=1 vector,
  COSY header suite (signature/body-hash/sigpath forms), auth-expired
  classification, exchange→userinfo→chat ladder, session caching, JRT
  refresh, in-band 403/105 single retry, persistent-failure honesty,
  double-envelope SSE parsing (reasoning + deferred usage), tool-fragment
  accumulation, non-SSE 200 rejection, model-list parsing.
- `packages/core/src/providers.test.ts` — registration behind
  `enableQoderWebProvider`.
- `packages/ai/src/completeness.test.ts` / `catalog.test.ts` — catalog
  parity + flagship routing (`qoder-web/qwen3.8-max`).
- `packages/server/src/library-integration.test.ts` — real-call cases
  (behind `MIAW_INTEGRATION=1`).
