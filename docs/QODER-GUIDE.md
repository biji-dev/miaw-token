# Qoder Forward API Provider Guide

The `qoder` connector rides **Qoder's official Forward API** — the
OpenAI-shaped `POST /v1/chat/completions` at `api.qoder.com` that accepts a
**Personal Access Token (PAT)** as a plain Bearer and draws your Qoder
subscription-plan credits. One PAT unlocks a multi-vendor lineup behind
Qoder's tier keys: Qwen3.8-Max, DeepSeek-V4, GLM-5.3, Kimi-K3 and
MiniMax-M2.7 (from the Pro plan up).

## Important Boundary

- **Credential = a Qoder PAT (`pt-…`)**, minted at
  [qoder.com/account/integrations](https://qoder.com/account/integrations)
  (the same page the console shows as Settings → Personal Access Tokens).
  It is **not** an Alibaba Cloud / DashScope key and **not** an OpenAPI key
  from Settings → Advanced (those manage org members/usage and cannot run
  inference).
- **Billing = subscription Credits**, not pay-per-token: Free trial 300 /
  Lite 1,000 / Pro 2,000 / Pro+ 6,000 / Ultra 20,000 per month, expiring
  monthly without rollover. Credit packs ($20 / 1,500, valid one month) top
  up. The full model lineup needs Pro or above; Lite serves a curated subset.
- **Surfaces:** chat + streaming on `/v1/chat/completions` through the
  gateway's `/v1/chat/completions` (and the translated `/v1/messages`).
  Tools are NOT forwarded yet — requests carrying `tools` get an honest 400
  until a live-verified round proves the Forward API accepts them.
- **Live-pending (this round is hermetic-first):** the tier-key model
  vocabulary, the `/v1/models` listing, tool support and the exact error
  envelopes were pinned from Qoder's docs + community references
  (OmniRoute ≥v3.8.2 ships the same base URL with a PAT), not from our own
  live calls — no PAT was in `.env` when this connector shipped. The first
  `MIAW_INTEGRATION=1` run with a PAT widens or corrects the constants
  (roadmap Part B §13 owns the pin list).

## Setup

1. Sign up at [qoder.com](https://qoder.com) (global; the China twin is
   qoder.com.cn) and pick a plan — the 14-day Pro trial (300 credits) is
   enough to verify the connector end-to-end.
2. Open
   [qoder.com/account/integrations](https://qoder.com/account/integrations)
   and create a Personal Access Token. **The `pt-…` value is shown once** —
   copy it immediately.
3. Put it in `.env` (or run `npm run setup qoder`, which walks the same
   steps):

   ```dotenv
   ENABLE_QODER_PROVIDER=true
   QODER_API_KEY=pt-xxxxxxxxxxxxxxxx
   # Optional: override the base URL (default https://api.qoder.com/v1;
   # a future China twin would land here)
   QODER_BASE_URL=
   ```

4. Restart the gateway (`npm run dev`) — `qoder/*` models appear in
   `/v1/models` and the playground sidebar under the **Qoder** group.

## Models

The catalog ships on Qoder's **tier keys** — the vocabulary Qoder's own docs
use (`model: "ultimate"` in the Cloud Agents quickstart) and the
pi-provider reference confirms for the global tenant:

| Model id | Upstream key | Notes |
| --- | --- | --- |
| `qoder/auto` | `auto` | Router — Qoder picks the model per task. |
| `qoder/ultimate` | `ultimate` | Flagship tier. |
| `qoder/performance` | `performance` | Balanced tier. |
| `qoder/efficient` | `efficient` | Fast/cheap tier. |

The `lite` model tier was removed upstream (Qoder release notes) and is
deliberately absent. The dynamic `/v1/models` sync is allowlisted to these
four keys; once a live probe pins what the Forward API actually lists
(frontier names like `qwen3.8-max` may also be accepted), a verified round
widens the set and the statics.

Streaming usage is requested via `stream_options: {include_usage: true}`
from the first call; reasoning deltas (`reasoning_content`) forward when
Qoder sends them.

## Local Integration Test

```bash
MIAW_INTEGRATION=1 npx vitest run packages/server/src/library-integration.test.ts
```

The `qoder` cases (generate + stream on `qoder/ultimate`, identity echo)
skip with `SKIPPED (no credentials)` until `QODER_API_KEY` holds a PAT —
they never fail for a missing credential.

## Tradeoffs

- **PAT expiry**: PATs are long-lived but revocable; a rejected PAT
  surfaces the upstream error verbatim (expected 401). Re-mint and update
  `.env`.
- **Some PATs may be rejected as plain Bearer on api.qoder.com** — the
  reason OmniRoute added a COSY-auth fallback. If the live probe hits this,
  the follow-up `qoder-web` connector (the COSY-signed client protocol,
  roadmap Part B §13 Surface B) is the unaffected path.
- **Credits, not tokens**: cost control lives in Qoder's console (Settings →
  Usage), not in token accounting; usage frames carry what the Forward API
  reports.
- **Single-user framing**: the PAT carries your account's privileges —
  treat it like a password.

## Common Failures

| Symptom | Cause | Fix |
| --- | --- | --- |
| `Qoder credentials are missing. Set QODER_API_KEY…` | No PAT in `.env` or runtime store. | Mint one at qoder.com/account/integrations. |
| `Qoder request failed (401)` | Revoked/expired PAT, or a PAT this surface rejects as plain Bearer. | Re-mint the PAT; if it persists, the COSY path (qoder-web) is the fallback. |
| Empty 200 stream / `Qoder stream failed (200)` | The API answered a JSON error body instead of SSE. | The body is surfaced verbatim — read it; report new shapes so the classifier grows. |
| 402 / quota wording mid-stream | Plan credits exhausted (credits expire monthly). | Check Settings → Usage; buy a credit pack or wait for the reset. |

## Automated Coverage

- `packages/core/src/qoder-provider.test.ts` — request shape (PAT Bearer,
  `max_tokens`, `stream_options.include_usage`), base-URL override, missing
  credential naming `QODER_API_KEY`, error surfacing, SSE parsing (deferred
  closing chunk), in-band SSE error frames, non-SSE 200 rejection, model
  listing.
- `packages/core/src/providers.test.ts` — `createDefaultProviders qoder`
  registration + custom base URL.
- `packages/ai/src/completeness.test.ts` / `catalog.test.ts` — catalog
  parity, enable flag, flagship routing (`qoder/ultimate`).
- `packages/server/src/library-integration.test.ts` — real-call cases
  (behind `MIAW_INTEGRATION=1`).
