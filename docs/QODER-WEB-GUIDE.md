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
  PAT exactly once before failing honestly. **The exchange leg is
  live-verified (2026-10-21): a real PAT → 200 with `jt-…`/`jrt-…`,
  `expires_in: 86400000` and `refresh_token_expires_in: 172800000`
  (milliseconds), confirming the 24h/48h pins.**
- **Live-pending (hermetic-first round):** the gateway hosts (`api1` vs
  `api3.qoder.sh`), the wire-key lineup, thinking-effort plumbing and
  `<think>`-tag splitting pin on the first `MIAW_INTEGRATION=1` run with a
  PAT. (Side finding from the 2026-10-21 Surface-A probe: this PAT class
  is plain-Bearer-rejected on api.qoder.com — this COSY surface is the
  working path for it.)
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

Friendly ids map onto the gateway's **wire keys**:

| Model id | Wire key | Notes |
| --- | --- | --- |
| `qoder-web/auto` | `auto` | Router. |
| `qoder-web/ultimate` | `ultimate` | Flagship tier. |
| `qoder-web/performance` | `performance` | Balanced tier. |
| `qoder-web/efficient` | `efficient` | Fast/cheap tier. |
| `qoder-web/qwen3.8-max` | `qmodel_38max` | Qwen3.8-Max. |
| `qoder-web/qwen3.7-max` | `qmodel_latest` | Qwen3.7-Max. |
| `qoder-web/deepseek-v4-pro` | `dmodel` | DeepSeek V4 Pro. |
| `qoder-web/glm-5.3` | `gmodel` | GLM 5.3. |
| `qoder-web/kimi-k3` | `kmodel_latest` | Kimi K3. |
| `qoder-web/minimax-m2.7` | `mmodel` | MiniMax M2.7. |

Tools ride the protocol (OpenAI-shaped definitions pass through verbatim;
`supportsTools` is on). The provider deliberately stays OUT of the dynamic
model sync (kimi-web precedent): the curated wire keys are the catalog
until a live-verified round widens the pin.

Streaming: the gateway's SSE is **double-enveloped** — each `data:` frame
is `{"statusCodeValue":200,"body":"<OpenAI-ish chunk JSON>"}`; reasoning
arrives as `reasoning_content` deltas and usage as a snapshot (carried on
the deferred closing chunk).

## Local Integration Test

```bash
MIAW_INTEGRATION=1 npx vitest run packages/server/src/library-integration.test.ts
```

`qoder-web` cases (generate + stream on `qoder-web/ultimate`, identity
echoes on `ultimate` + `qwen3.8-max`) skip until the PAT is set.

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
