# Perplexity Provider Guide (`perplexity` provider)

This guide explains how to serve Perplexity's models through miaw-token — the official, pay-as-you-go **Agent API** at `api.perplexity.ai/v1` (`pplx-…` keys from console.perplexity.ai), which hosts open-weight models under vendor-slug ids.

The Agent API is an OpenAI **Responses**-protocol endpoint (`POST /responses` + `GET /models`). Upstream has **no** `/chat/completions` and **no** `/v1/messages` (both 404, live-verified) — the connector implements the provider's `responses()` natively and serves the gateway's `/v1/chat/completions` + `/v1/messages` through chat→Responses translation inside the provider (the `OpenAIChatGPTSubscriptionProvider` delegation pattern, structured). Every chat-shaped request becomes a Responses call.

This is a local, single-user path. Do not expose it as a hosted or multi-user SaaS gateway.

> **Router API note:** Perplexity also runs a **Router API** at `api.perplexity.ai/router/v1` — OpenAI chat-completions + Responses + Anthropic-Messages protocols over the same vendor-slug models. It is **limited preview**: our key answers `403 {"error":{"message":"The Router API is currently in limited preview. Contact api@perplexity.ai to request access.",…,"type":"invalid_request_error"}}`. Access is requested via api@perplexity.ai. This connector deliberately targets the generally-available Agent API; if Router access lands, native chat/messages surfaces can be added later.

## Important Boundary

Miaw Token only reads the API key you put in `PERPLEXITY_API_KEY`. It does not read your Perplexity account, console session, or billing page.

Requests are forwarded to the official endpoints:

- Responses protocol: `POST https://api.perplexity.ai/v1/responses` (default; chat requests are translated to this in-provider)
- Model catalog: `GET https://api.perplexity.ai/v1/models`

They authenticate with your Perplexity key as a Bearer token. The in-provider translation maps chat `messages` to Responses `input` items, sends `store: false` (the gateway is stateless), and maps `finish_reason`/usage back to the chat shapes; upstream errors are surfaced verbatim.

## Keys and billing

Perplexity issues `pplx-…` API keys from [console.perplexity.ai](https://console.perplexity.ai). **Billing is pay-as-you-go** in USD per 1M tokens — every response arrives with a USD cost breakdown (`usage.cost.{input_cost,output_cost,total_cost}`) alongside the token counts. The Models table below lists the live per-1M prices for the curated quartet.

Env vars:

| Variable | Purpose |
| --- | --- |
| `PERPLEXITY_API_KEY` | Required — your `pplx-…` key. |
| `PERPLEXITY_BASE_URL` | Optional base-URL override (default `https://api.perplexity.ai/v1`). |
| `ENABLE_PERPLEXITY_PROVIDER` | Opt-out flag — providers are enabled by default; set to `false` to disable. |

## Setup

Quick path — the interactive helper explains the steps, opens the console, and writes the pasted key:

```bash
npm run setup perplexity
```

Manual setup:

1. Sign in at [console.perplexity.ai](https://console.perplexity.ai) and create an **API key** (`pplx-…`).
2. Put it in `.env`:

```bash
PERPLEXITY_API_KEY=your-pplx-key
ENABLE_PERPLEXITY_PROVIDER=true
```

3. Optional base-URL override:

```bash
# default (leave unset): https://api.perplexity.ai/v1
PERPLEXITY_BASE_URL=
```

4. Start Miaw Token:

```bash
npm run dev
```

To connect third-party clients to this provider through Miaw Token, see [THIRD-PARTY-CLIENTS.md](THIRD-PARTY-CLIENTS.md).

Call it through the gateway — note the **double `perplexity/` prefix** in the model id: provider namespace + upstream slug, the same convention as `nim/nvidia/…` and the OpenRouter ids:

```bash
curl http://127.0.0.1:3000/v1/chat/completions \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "perplexity/perplexity/glm-5.3-flash",
    "max_tokens": 1024,
    "messages": [{ "role": "user", "content": "Reply with exactly: miaw perplexity ok" }]
  }'
```

Expected: HTTP 200, the reply contains the model answer, and `model` echoes the upstream `perplexity/glm-5.3-flash` slug. Remember the call bills your Perplexity account pay-as-you-go. Give `max_tokens` headroom — the glm-5.3 family can spend output tokens on hidden reasoning (see Common Failures).

## Models

The curated static set keeps the sidebar usable before the first live sync (pricing live-verified 2026-10-08, per 1M in/out):

| Gateway id | Upstream slug | Pricing (in/out per 1M) | Notes |
| --- | --- | --- | --- |
| `perplexity/perplexity/kimi-k3` | `perplexity/kimi-k3` | $3.00 / $15.00 | thinking via `reasoning_effort` (hidden; `reasoning_tokens` in usage) |
| `perplexity/perplexity/glm-5.3` | `perplexity/glm-5.3` | $1.40 / $4.40 | can hidden-think on system prompts — give max_tokens headroom |
| `perplexity/perplexity/glm-5.3-flash` | `perplexity/glm-5.3-flash` | $0.15 / $0.50 | cheap default |
| `perplexity/perplexity/nemotron-3.5-super-120b-a12b` | `perplexity/nemotron-3.5-super-120b-a12b` | see the console pricing page | swapped in 2026-11-04 — `nemotron-3-ultra-550b-a55b` ($0.25/$2.50 at its death, same id as NIM's hosted Nemotron) died upstream; the replacement live-pinned on /v1/responses (exact reply) + through the gateway identity case |

**Live-verified 2026-10-08, re-probed 2026-11-04 (54 ids):** the `/models` catalog carries the four curated `perplexity/*` open-weight slugs, two more `perplexity/*` entries that stay un-curated (`perplexity/sonar` at $0.25/$2.50, search-grounded — answers arrived with plain `output_text`, no citation annotations on our probes; and `perplexity/deepseek-v4-pro-0813` at $1.32/$3.96), plus the cross-vendor slugs (`anthropic/claude-*`, `openai/*` — incl. gpt-6.1-terra, `google/*` — incl. gemini-4-argon, `xai/*` — one anthropic call live-verified working). The un-curated entries route only via the generic catalog if ever allowlisted; the cross-vendor slugs stay un-curated deliberately, since first-party connectors already serve those vendors. The dynamic sync is allowlisted to `PERPLEXITY_CURATED_MODELS` in `packages/core/src/perplexity-provider.ts` (widen the allowlist to serve more), and the curated map is swappable in `packages/core/src/models.ts`.

### Protocol facts

- Streaming is Responses-SSE: `response.created` → … → `response.output_text.delta` → `response.completed` carrying usage. There is **no `[DONE]` sentinel** — the stream ends after `response.completed`.
- Tool calls arrive **whole** in `output_item.added` (no argument-delta events on this backend); the `call_id` correlates the round-trip history items (`function_call` / `function_call_output`) that clients echo back on the next turn.
- System prompts ride `role:"system"` input items (verified strict — honored, not flattened).
- `reasoning:{effort:"low"|"medium"|"high"}` is accepted; the gateway's reasoning-effort ladder maps `minimal`/`low` → `low`, `medium` → `medium`, `high`/`max` → `high`.
- `store:false` is sent on every call (stateless gateway).

### Streaming (`stream: true` on `/v1/responses`)

`POST /v1/responses` with `stream: true` is **native passthrough** — no
translation anywhere. The connector's `streamResponses()` forwards the Agent
API's own Responses SSE verbatim (the chat→Responses translation is *not*
involved on this path), pinned live 2026-10-09:

- Event sequence: `response.created` → `response.in_progress` →
  `response.output_item.added` → `response.output_text.delta`×N → closing
  `done` frames → `response.completed`. **There is no `[DONE]` sentinel** —
  the stream ends after `response.completed`.
- Tool calls arrive **whole** in `output_item.added` (the same
  no-argument-delta quirk as the buffered surface) — no
  `response.function_call_arguments.*` events on this backend.
- Usage rides `response.completed` (inside its `.response.usage`), including
  the USD `cost` block — forwarded untouched.
- Pre-flight failures (bad key, unknown slug, the tools gate) still arrive as
  the regular JSON error envelope; vendor failures **after** the stream has
  started arrive in-band as named `event: error` frames.

## Local Integration Test

**The Agent API surface was crosschecked live with a funded key on 2026-10-08:** `GET /v1/models` (the 52-id catalog above), `/v1/responses` non-stream + stream (SSE lifecycle, usage on `response.completed`), a tool round-trip end-to-end (`get_weather`), strict system-prompt adherence, all three reasoning efforts on kimi-k3, the bad-key 401 and bogus-slug 400 bodies, and the Router API 403 (limited preview). Re-confirmed 2026-10-09: the streaming lifecycle (incl. the whole-function_call quirk, no `[DONE]`) and the flat tools shapes were pinned again. If a page here 404s after editing guides, rebuild the site (`npm run docs:site`) — the gateway serves the built dist.

The integration suite carries a generate + stream case on `perplexity/perplexity/glm-5.3-flash` with generous headroom (1024 tokens — the glm family can burn output budget on hidden reasoning); it runs only with `MIAW_INTEGRATION=1` and a funded key in `.env` (it skips gracefully otherwise):

```bash
MIAW_INTEGRATION=1 npx vitest run packages/server/src/library-integration.test.ts -t perplexity
```

List models through the gateway:

```bash
curl http://127.0.0.1:3000/v1/models \
  -H "Authorization: Bearer dev-local-key"
```

Expected: the response includes the curated `perplexity/perplexity/glm-5.3-flash` id (and the rest of the quartet).

All three gateway surfaces work: `/v1/chat/completions` (OpenAI clients — translated chat→Responses in-provider), `/v1/messages` (Anthropic clients — via the generic chat emulation), and `/v1/responses` (native passthrough for BOTH buffered and streaming — since 2026-10-09 it also carries `tools`/`tool_choice`/`reasoning.effort` natively, in flat Responses shapes).

## Tradeoffs

- **Responses-native-only**: there is no chat surface upstream, so chat is translated client-side — `finish_reason`/usage are mapped, but the USD cost detail is dropped at the chat boundary.
- **No key-status/quota endpoint wired** (none documented upstream), so the playground's Test action shows the chat result only; balances live on the console.
- **Router surfaces unavailable** until a preview grant lands (api@perplexity.ai) — native chat/messages upstreams remain a future add-on.
- **Sonar's search grounding** carries no citation annotations through this surface (answers arrive as plain `output_text`).
- Upstream errors are surfaced verbatim: `Perplexity request failed (<status>): <body>` — e.g. a wrong key reads `Perplexity request failed (401): {"error":{"message":"Invalid API key provided. …","type":"invalid_api_key","code":401}}`.

## Common Failures

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| 401 from upstream | The key is invalid/revoked. | The body is surfaced verbatim: `Perplexity request failed (401): {"error":{"message":"Invalid API key provided. You can find your API key at https://console.perplexity.ai.","type":"invalid_api_key","code":401}}`. Create a fresh key on [console.perplexity.ai](https://console.perplexity.ai). |
| 400 with `validation failed: model "X" is not supported` | Unknown model slug. | The body is surfaced verbatim: `Perplexity request failed (400): {"error":{"message":"validation failed: model \"X\" is not supported","type":"invalid_request","code":400}}`. Check the slug against `GET /v1/models` and the curated table above. |
| 403 "The Router API is currently in limited preview…" | Router endpoints (`/router/v1`) on a non-preview key. | Expected — Router access is limited preview (api@perplexity.ai). This connector targets the generally-available Agent API at `api.perplexity.ai/v1`. |
| Empty answer with `status:"incomplete"` (HTTP 200) | `max_output_tokens` exhausted by hidden reasoning (the glm-5.3 family can spend the whole budget before any text). | Raise `max_tokens` (the integration case uses 1024); the gateway maps the incomplete status to `finish_reason: "length"`. |
| 403 `agent_api_migration_required` — "Sonar is now the Agent API. Use /v1/responses" | Hitting the old Sonar chat endpoint. | The legacy chat surface is gone upstream; use the Agent API `/v1/responses` (which this connector does). |

## Automated Coverage

Perplexity provider behavior is covered by hermetic (offline) suites:

- [packages/core/src/perplexity-provider.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/perplexity-provider.test.ts) — provider unit tests: chat→Responses body/input translation, the effort ladder, tools flattening, Responses→chat result mapping (tool calls, incomplete→length), SSE→chunk parsing (whole-call tool deltas, no-`[DONE]` close), the 200-JSON stream guard, and the verbatim failure envelopes.
- [packages/core/src/providers.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/providers.test.ts), [packages/core/src/aggregator.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/aggregator.test.ts), and [packages/core/src/credentials.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/credentials.test.ts) — registration behind `ENABLE_PERPLEXITY_PROVIDER`, the dynamic-sync curated allowlist (no cross-vendor leakage), and the `PERPLEXITY_API_KEY` env credential.
- [packages/server/src/server.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/server/src/server.test.ts) — env wiring (`ENABLE_PERPLEXITY_PROVIDER`, `PERPLEXITY_BASE_URL`) plus a mocked chat→Responses round-trip through the gateway.
- [packages/ai/src/catalog.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/catalog.test.ts) and [packages/ai/src/completeness.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/completeness.test.ts) — the catalog descriptor and curated-model parity.
- The CLI suites ([packages/cli/src/args.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/cli/src/args.test.ts), [packages/cli/src/status.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/cli/src/status.test.ts), [packages/cli/src/wizard.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/cli/src/wizard.test.ts)) — the `npm run setup perplexity` target, its flow, and the status entry.
- Gated live case (needs `MIAW_INTEGRATION=1` and a funded key): `MIAW_INTEGRATION=1 npx vitest run packages/server/src/library-integration.test.ts -t perplexity`.

Run:

```bash
npm test
npm run typecheck
```
