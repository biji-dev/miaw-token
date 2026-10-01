# Hunyuan Provider Guide (`hunyuan` provider)

This guide explains how to serve Tencent's Hunyuan models through miaw-token — the official, pay-per-token API surface at `api.hunyuan.cloud.tencent.com/v1`.

Tencent's upstream API is OpenAI-compatible (`/chat/completions` + `/models`). Miaw Token rides the chat surface: the same thin dedicated adapter used for the DeepSeek, MiMo, OpenRouter, Grok, and Kimi connectors, pointed at `https://api.hunyuan.cloud.tencent.com/v1`.

This is a local, single-user path. Do not expose it as a hosted or multi-user SaaS gateway.

## Important Boundary

Miaw Token only reads the API key you put in `HUNYUAN_API_KEY`. It does not read your Tencent Cloud account, console session, or billing page for this provider.

Requests are forwarded to the official endpoint:

- OpenAI protocol: `POST https://api.hunyuan.cloud.tencent.com/v1/chat/completions`

They authenticate with your Hunyuan key as a Bearer token. Nothing else is attached — the request body is plain OpenAI chat completions (`model`, `messages`, `temperature`, `max_tokens`, `stream`, plus `stream_options: { include_usage: true }` on streams).

## Keys and billing

Keys live in the **Hunyuan console → API Key Management** at [console.cloud.tencent.com/hunyuan/api-key](https://console.cloud.tencent.com/hunyuan/api-key) (the console service is part of Tencent's 大模型服务平台 TokenHub — [cloud.tencent.com/product/tokenhub](https://cloud.tencent.com/product/tokenhub); the bad-key error text points at [console.cloud.tencent.com/hunyuan/start](https://console.cloud.tencent.com/hunyuan/start)). Hunyuan is **pay-per-token** — requests bill against your Tencent Cloud account.

**CN-account caveat:** creating the key requires a Tencent Cloud account with real-name (CN ID) verification; international accounts cannot mint a Hunyuan API key directly (OpenRouter's `tencent/hy4-preview` routing is the usual fallback).

**Legacy TC3 API decommission — 2026-12-21.** The old TC3-signed OpenAPI at `hunyuan.tencentcloudapi.com` (authenticated with a SecretId/SecretKey pair from the CAM console) **decommissions 2026-12-21**. This connector does not use it, and TC3 credential pairs **do not work** as Bearer keys on the new endpoint — live-verified 2026-10-01 (a SecretId/SecretKey pair pasted as a Bearer key gets `401 invalid_api_key`). If you are still on TC3 keys, migrate: create a Hunyuan API key in the console above.

Two console/gateway surfaces exist and use different key consoles:

| Surface | Base URL | Key console | Error style |
| --- | --- | --- | --- |
| Hunyuan console (default here) | `https://api.hunyuan.cloud.tencent.com/v1` | [console.cloud.tencent.com/hunyuan/api-key](https://console.cloud.tencent.com/hunyuan/api-key) | OpenAI-style (`invalid_api_key`) |
| TokenHub platform docs | `https://tokenhub.tencentmaas.com/v1` | [console.cloud.tencent.com/tokenhub/apikey](https://console.cloud.tencent.com/tokenhub/apikey) | Tencent gateway style (`401001`/`401002`, `source: "gateway"`) |

The connector defaults to the Hunyuan-console surface. If your key was minted in the TokenHub console, point the provider at that domain with `HUNYUAN_BASE_URL`.

## Setup

Quick path — the interactive helper explains the steps, opens the console, and writes the pasted key:

```bash
npm run setup hunyuan
```

Manual setup: sign in at the [Hunyuan console](https://console.cloud.tencent.com/hunyuan/api-key), create an API key under API Key Management, and paste it into `.env`:

```bash
HUNYUAN_API_KEY=your-hunyuan-key
ENABLE_HUNYUAN_PROVIDER=true
```

Optional override:

```bash
# Point the provider at a different OpenAI-compatible base URL
# (e.g. https://tokenhub.tencentmaas.com/v1 for the TokenHub-platform domain)
HUNYUAN_BASE_URL=https://api.hunyuan.cloud.tencent.com/v1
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
| Tencent Hy4 Preview | `hunyuan/hy4-preview` |
| Tencent Hy3 | `hunyuan/hy3` |
| Tencent Hy3 Preview | `hunyuan/hy3-preview` |

The dynamic sync from `GET /api.hunyuan.cloud.tencent.com/v1/models` is allowlisted to the same trio. TokenHub's catalog also carries translation-only (`hy-mt2-*`) and roleplay (`hy-role` / `hunyuan-role-*`) families, which stay out — the allowlist keeps specialized/un-curated ids from ever routing. The curated map is swappable in `packages/core/src/models.ts` when Tencent ships new ids.

hy4-preview is the flagship (770B total / 49B active parameters, 1M context, agent/coding-oriented per Tencent's release notes). The chat models think by default (reasoning effort `low`/`high`, default **low** on the TokenHub docs): reasoning deltas stream as `reasoning_content` and are forwarded when present. **Reasoning and the answer share the `max_tokens` budget** — Tencent recommends ≥16000 tokens on thinking-enabled ids (the integration tests use 16384); a small budget truncates or empties the answer.

## Local Integration Test

The error path is crosschecked live at every layer as of 2026-10-02: a wrong credential gets **401 `invalid_api_key`** (OpenAI-style, the key masked, Tencent's console URL in the message), surfaced **verbatim** through direct calls, the gateway's `/v1/chat/completions` in both non-stream and stream modes (a stream error is raised before SSE framing starts and returned as the JSON error envelope), and the playground's Test action. `/v1/models` serves the curated trio through the gateway, and this page serves at `/docs/hunyuan` (rebuild with `npm run docs:site` after editing guides — the gateway serves the built dist). The happy-path surfaces — the live `GET /v1/models` listing on a funded key, `/v1/chat/completions` non-stream + SSE usage behavior, and the `MIAW_INTEGRATION=1` hunyuan cases — are pending the key recorded in `docs/PROVIDER-ROADMAP.md` §6.

The integration suite carries a generate + stream case on `hunyuan/hy4-preview` plus an identity crosscheck; both run only with `MIAW_INTEGRATION=1` and a funded key in `.env`:

```bash
MIAW_INTEGRATION=1 npx vitest run packages/server/src/library-integration.test.ts
```

List models through the gateway:

```bash
curl http://127.0.0.1:3000/v1/models \
  -H "Authorization: Bearer dev-local-key"
```

Expected: the response includes the curated `hunyuan/hy4-preview`, `hunyuan/hy3`, and `hunyuan/hy3-preview` ids.

Call the OpenAI-compatible endpoint:

```bash
curl http://127.0.0.1:3000/v1/chat/completions \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "hunyuan/hy4-preview",
    "max_tokens": 16384,
    "messages": [{ "role": "user", "content": "Reply with exactly: miaw hunyuan ok" }]
  }'
```

Expected: HTTP 200, the reply contains the model answer, and `model` echoes the upstream `hy4-preview` id. Remember the call bills your Tencent Cloud account.

Both `/v1/chat/completions` (OpenAI clients) and `/v1/messages` (Anthropic clients, translated through the chat endpoint) work:

```bash
ANTHROPIC_BASE_URL=http://127.0.0.1:3000 \
ANTHROPIC_API_KEY=dev-local-key \
claude -p "hello" --model hunyuan/hy4-preview
```

## Tradeoffs

- **No key-status surface**: the Hunyuan API has no credit/usage endpoint wired here, so the playground's Test action shows the chat result only.
- Hunyuan chat models **think by default**: reasoning deltas (`reasoning_content`) stream before the answer and reasoning tokens bill as output. Streaming usage is requested via `stream_options: { include_usage: true }` from the first call; per the TokenHub docs usage rides a trailing choices-empty chunk just before `data: [DONE]` (OpenAI convention), so the closing chunk is deferred to the end of the stream to carry it.
- **`max_tokens` is shared** between reasoning and the answer on thinking-enabled ids — budget ≥16000 or answers come back empty/truncated.
- Tool calls, `reasoning_effort`, and other advanced fields are not forwarded; only messages, system, temperature, and token limits. A per-call effort parameter like deepseek's would be the natural follow-up.
- Model ids rotate: the curated trio is docs-backed (TokenHub 混元调用指南) and the live `/models` listing is the final word — the roadmap records the live-verified catalog once confirmed.
- The yuanbao web-chat bridge (`yuanbao.tencent.com` free-tier riding) is deliberately deferred; see the provider roadmap, Surface B.

## Common Failures

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `Provider unavailable: hunyuan` or model not found | `ENABLE_HUNYUAN_PROVIDER` is `false`. | Set `ENABLE_HUNYUAN_PROVIDER=true` (or remove the opt-out) and restart. |
| 401 `missing_provider_credentials` | `HUNYUAN_API_KEY` is unset or empty. | Set it to a key from the [Hunyuan console](https://console.cloud.tencent.com/hunyuan/api-key). |
| 401 `invalid_api_key` "Incorrect API key provided" (live-verified 2026-10-01) | Key invalid — including legacy TC3 SecretId/SecretKey pairs, which never work here. | Create a Hunyuan API key (console → API Key Management); check the playground card shows the right masked value. |
| 401 `401001`/`401002` `source: "gateway"` | Key minted on the other surface (TokenHub console vs Hunyuan console). | Point `HUNYUAN_BASE_URL` at `https://tokenhub.tencentmaas.com/v1` (or vice versa). |
| Console won't let you create a key | Account lacks CN real-name verification. | Verify CN ID on the account, or use OpenRouter's `tencent/hy4-preview` routing. |
| 402 / insufficient balance | Account balance spent. | Top up on the Tencent Cloud billing page. |
| `Hunyuan request failed (4xx): <body>` | Upstream rejected the request — the body is surfaced verbatim. | Read the body; it names the failing field (usually model id or key). |
| 200 but empty content | `max_tokens` too small for the shared reasoning budget. | Raise `max_tokens` to ≥16000 (the integration tests use 16384). |

## Automated Coverage

Hunyuan provider behavior is covered by unit tests:

- [packages/core/src/hunyuan-provider.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/hunyuan-provider.test.ts)
- [packages/ai/src/catalog.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/catalog.test.ts)
- [packages/ai/src/completeness.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/completeness.test.ts)

Run:

```bash
npm test
npm run typecheck
```
