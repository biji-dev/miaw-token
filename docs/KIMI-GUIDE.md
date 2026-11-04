# Kimi Provider Guide (`kimi` provider)

This guide explains how to serve Moonshot AI's Kimi models through miaw-token — the official, pay-per-token API surface at `api.moonshot.ai/v1`.

Moonshot's upstream API is OpenAI-compatible (`/chat/completions` + `/models`). Miaw Token rides the chat surface: the same thin dedicated adapter used for the DeepSeek, MiMo, OpenRouter, and Grok connectors, pointed at `https://api.moonshot.ai/v1`.

This is a local, single-user path. Do not expose it as a hosted or multi-user SaaS gateway.

## Important Boundary

Miaw Token only reads the API key you put in `KIMI_API_KEY`. It does not read your Moonshot account, platform session, or billing page for this provider.

Requests are forwarded to the official endpoint:

- OpenAI protocol: `POST https://api.moonshot.ai/v1/chat/completions`

They authenticate with your Kimi key as a Bearer token. Nothing else is attached — the request body is plain OpenAI chat completions (`model`, `messages`, `temperature`, `max_tokens`, `stream`, plus `stream_options: { include_usage: true }` on streams).

## Keys and billing

Keys live at [platform.kimi.ai](https://platform.kimi.ai) (API Keys; platform.moonshot.ai redirects there). Moonshot is **pay-per-token** — requests bill against your account balance.

Reference rates (per platform.kimi.ai pricing, checked 2026-10-01, per 1M tokens in / out):

| Model | Input | Output | Context |
| --- | --- | --- | --- |
| kimi-k3.1-pro (added 2026-11-04) | see [platform.kimi.ai](https://platform.kimi.ai) | — | — |
| kimi-k3 | $3.00 | $15.00 | 1M |
| kimi-k2.7-code | $0.95 | $4.00 | 262k |
| kimi-k2.7-code-highspeed | $1.90 | $8.00 | 262k |

**kimi-k3.1-pro dialect notes (live-pinned 2026-11-04):** a thinking model — a trivial prompt burned 39 reasoning tokens before the answer, so budget `max_tokens` like the other reasoning flagships; upstream rejects `temperature` ≠ 1 outright ("invalid temperature: only 1 is allowed for this model" — the honest passthrough 400 reaches the client); and the gateway's `kimi-k3*` effort-prefix match covers it (`effort: "low"` accepted, 200 exact reply).

**kimi-k3 requires a minimum $1 top-up** on the account before it can be called — fresh pay-as-you-go accounts without a balance get refused on k3 specifically, while kimi-k2.7-code calls work (live check 2026-10-01: on a funded account the gate does not fire and k3 answers immediately). Cache-hit input bills at a fraction of the input rate (k3: $0.30, k2.7-code: $0.19 per 1M); usage reports break out `reasoning_tokens` and `cached_tokens`. Check [platform.kimi.ai](https://platform.kimi.ai) pricing for the exact current figures.

## Setup

Quick path — the interactive helper explains the steps, opens the platform, and writes the pasted key:

```bash
npm run setup kimi
```

Manual setup: sign in at [platform.kimi.ai](https://platform.kimi.ai), create an API key under API Keys, and paste it into `.env`:

```bash
KIMI_API_KEY=your-kimi-key
ENABLE_KIMI_PROVIDER=true
```

Optional override:

```bash
# Point the provider at a different OpenAI-compatible base URL
# (e.g. https://api.moonshot.cn/v1 for the China endpoint)
KIMI_BASE_URL=https://api.moonshot.ai/v1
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
| Kimi K3 | `kimi/kimi-k3` |
| Kimi K3.1 Pro (added 2026-11-04) | `kimi/kimi-k3.1-pro` |
| Kimi K2.7 Code | `kimi/kimi-k2.7-code` |
| Kimi K2.7 Code HighSpeed | `kimi/kimi-k2.7-code-highspeed` |

The dynamic sync from `GET /api.moonshot.ai/v1/models` is allowlisted to the same four. The live listing (re-probed 2026-11-04: exactly 5 ids) carries the curated set plus the previous-gen `kimi-k2.6` (262k ctx, reasoning), which stays un-curated; no deprecated `moonshot-v1-*` ids are listed upstream anymore, and the allowlist keeps any legacy/un-curated churn from ever routing. The curated map is swappable in `packages/core/src/models.ts` when Moonshot ships new ids.

Kimi's thinking models emit reasoning deltas (`reasoning_content`), which are forwarded when the model streams them; kimi-k3 is thinking-only (`supports_thinking_type: "only"`, reasoning efforts low/high/max with default **max**, 1M context). Like the other thinking-by-default flagships, give `max_tokens` generous headroom (the integration tests use 4096).

**Reasoning effort**: a request carrying `reasoning_effort` / `reasoningEffort` is forwarded as Moonshot's native `effort` field with the shared ladder (`minimal`/`low` → `low`, `medium`/`high` → `high`, `max` → `max`) — but **only on `kimi-k3*` ids**, the thinking-only line; `kimi-k2.7*` does not think and never receives the field. An absent hint omits `effort` entirely (upstream default `max`). Live round-trip on k3 with effort low verified 2026-10-06.

This connector rides the OpenAI-compatible surface for chat, and routes `/v1/messages` **natively** onto Moonshot's Anthropic-compatible endpoint at `https://api.moonshot.ai/anthropic` (CN twin: `https://api.moonshot.cn/anthropic`) — the zai-subscription pattern, live-verified 2026-10-05; see [Tradeoffs](#tradeoffs) for the surface's quirks.

## Local Integration Test

All of the kimi surfaces below were crosschecked live with a funded key on 2026-10-01: `GET /v1/models` (exactly the 4 chat ids), `/v1/chat/completions` non-stream on kimi-k3 (usage with `reasoning_tokens`/`cache_write_tokens`), SSE on kimi-k2.7-code (reasoning deltas, inline + trailing usage chunks), the bad-key 401 body, the `MIAW_INTEGRATION=1` cases (2/2), and this page at `/docs/kimi`. The native `/anthropic` surface was crosschecked live 2026-10-05 (non-stream + SSE framing + bad-key + a direct tool-use round trip). If a page here 404s after editing guides, rebuild the site (`npm run docs:site`) — the gateway serves the built dist.

The integration suite carries a generate + stream case on `kimi/kimi-k2.7-code` (top-up-safe), an identity crosscheck, and a reasoning-effort case on `kimi/kimi-k3` with `reasoningEffort: 'low'` (live-verified 2026-10-06; paced through the RPM-3 retry helper); all run only with `MIAW_INTEGRATION=1` and a funded key in `.env`:

```bash
MIAW_INTEGRATION=1 npx vitest run packages/server/src/library-integration.test.ts
```

List models through the gateway:

```bash
curl http://127.0.0.1:3000/v1/models \
  -H "Authorization: Bearer dev-local-key"
```

Expected: the response includes the curated `kimi/kimi-k3`, `kimi/kimi-k2.7-code`, and `kimi/kimi-k2.7-code-highspeed` ids.

Call the OpenAI-compatible endpoint:

```bash
curl http://127.0.0.1:3000/v1/chat/completions \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "kimi/kimi-k2.7-code",
    "max_tokens": 4096,
    "messages": [{ "role": "user", "content": "Reply with exactly: miaw kimi ok" }]
  }'
```

Expected: HTTP 200, the reply contains the model answer, and `model` echoes the upstream `kimi-k2.7-code` id. Remember the call bills your Moonshot balance.

Both `/v1/chat/completions` (OpenAI clients) and `/v1/messages` (Anthropic clients, served **natively** from Moonshot's `/anthropic` endpoint — live-verified 2026-10-05 with full Anthropic event framing on SSE) work:

```bash
ANTHROPIC_BASE_URL=http://127.0.0.1:3000 \
ANTHROPIC_API_KEY=dev-local-key \
claude -p "hello" --model kimi/kimi-k2.7-code
```

## Tradeoffs

- **The Anthropic-compatible upstream endpoint is wired natively** (live 2026-10-05): `/v1/messages` POSTs to `https://api.moonshot.ai/anthropic/v1/messages` with Bearer auth. Native ids pass through (`kimi-k2.7-code` / `kimi-k3` echoed verbatim). The upstream also accepts **some** claude-* names — the dated `claude-3-5-sonnet-20241022`/`claude-3-5-haiku-20241022` and `claude-opus-4` resolve and echo the requested name, while `claude-sonnet-4` answers `404 "Not found the model"` — a partial, name-by-name acceptance; the gateway always sends native ids. Streaming passes Moonshot's own SSE lifecycle through verbatim (thinking blocks → text deltas → `message_stop`), flushed incrementally — pre-flight failures keep the JSON Anthropic error envelope, mid-stream failures arrive as in-band `event: error` frames. Two quirks: the org rate limit is **max RPM 3** on a ~60s rolling window (429 `rate_limit_reached_error` — the integration suite retries with backoff), and cache-hit prompts report `input_tokens: 0` with the real count in `cache_read_input_tokens` (the gateway sums them). Bad keys answer `401 {"error":{"message":"Invalid Authentication","type":"invalid_authentication_error"}}`, surfaced verbatim. The CN twin derives from `KIMI_BASE_URL` (`api.moonshot.cn/v1` → `api.moonshot.cn/anthropic`); `KIMI_ANTHROPIC_BASE_URL` overrides it.
- **No key-status surface**: Moonshot has no credit/usage endpoint wired here, so the playground's Test action shows the chat result only.
- kimi models **think by default**: reasoning deltas (`reasoning_content`) stream before the answer and reasoning tokens bill as output even for trivial prompts. Streaming usage is requested via `stream_options: { include_usage: true }` from the first call; Moonshot then reports usage **twice** — inline on the finish_reason chunk and again on a trailing choices-empty chunk just before `data: [DONE]` (OpenAI convention). The closing chunk is deferred to the end of the stream so the usage lands on it.
- **kimi-k3 is balance-gated**: calling it without the $1 minimum top-up fails even though the key and model id are valid. Use kimi-k2.7-code on fresh accounts.
- Tool calls are forwarded since the 2026-10-08 tools round (live-verified on kimi-k2.7-code on both surfaces — chat and `/anthropic`). kimi-k3's effort ladder (low/high/max, default max) forwards through the unified `reasoning_effort` / `reasoningEffort` hint since 2026-10-06 (see "Reasoning effort" above) — `effort` is sent only on `kimi-k3*` ids.
- Model ids rotate: the live `/models` listing (2026-10-01) still carries the previous-gen `kimi-k2.6` next to the curated trio, and the `moonshot-v1-*` series retired out of it — the roadmap spec pins the curation to what the live listing confirms.

## Common Failures

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `Provider unavailable: kimi` or model not found | `ENABLE_KIMI_PROVIDER` is `false`. | Set `ENABLE_KIMI_PROVIDER=true` (or remove the opt-out) and restart. |
| 401 `missing_provider_credentials` | `KIMI_API_KEY` is unset or empty. | Set it to a key from [platform.kimi.ai](https://platform.kimi.ai). |
| Bad-key upstream error (status + body surfaced verbatim) | Key invalid or revoked. | Create a fresh key at platform.kimi.ai → API Keys; check the playground card shows the right masked value. |
| 401 `invalid_authentication_error` "Invalid Authentication" (live-verified 2026-10-01) | Moonshot reports a bad key as a plain 401 — the body is surfaced verbatim. | Replace the key (platform.kimi.ai → API Keys); check the playground card shows the right masked value. |
| 501 `key_status_unsupported` on the key-status route | Expected — Moonshot has no key-status surface wired. | Use the platform's billing/usage page for balance. |
| 402 / insufficient balance | Account balance spent. | Top up on the platform billing page. |
| kimi-k3 refused on a funded-looking account | k3 requires the $1 minimum top-up. | Top up at least $1, or use `kimi/kimi-k2.7-code`. |
| 429 | Rate limit on your account tier. | Back off; check usage/limits on the platform. |
| `Kimi request failed (4xx): <body>` | Upstream rejected the request — the body is surfaced verbatim. | Read the body; it names the failing field (usually model id or key). |
| 200 but empty content | `max_tokens` too small for a thinking model. | Raise `max_tokens` (the integration tests use 4096). |

## Automated Coverage

Kimi provider behavior is covered by unit tests:

- [packages/core/src/kimi-provider.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/kimi-provider.test.ts)
- [packages/ai/src/catalog.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/catalog.test.ts)
- [packages/ai/src/completeness.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/completeness.test.ts)

Run:

```bash
npm test
npm run typecheck
```
