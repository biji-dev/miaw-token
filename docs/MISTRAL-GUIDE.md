# Mistral Provider Guide (`mistral` provider)

This guide explains how to serve Mistral's models through miaw-token — the official, pay-as-you-go API surface of **Mistral AI La Plateforme**, defaulting to the OpenAI-compatible gateway at `api.mistral.ai/v1` (console.mistral.ai accounts).

Mistral's upstream API is OpenAI-compatible (`/chat/completions` + `/models`). Miaw Token rides the chat surface: the same thin dedicated adapter used for the DeepSeek, MiMo, OpenRouter, Grok, Kimi, Hunyuan, and MiniMax connectors, pointed at `https://api.mistral.ai/v1` by default.

This is a local, single-user path. Do not expose it as a hosted or multi-user SaaS gateway.

## Important Boundary

Miaw Token only reads the API key you put in `MISTRAL_API_KEY`. It does not read your Mistral account, console session, or billing page for this provider.

Requests are forwarded to the official endpoint:

- OpenAI protocol: `POST https://api.mistral.ai/v1/chat/completions` (default)

They authenticate with your Mistral key as a Bearer token. Nothing else is attached — the request body is plain OpenAI chat completions (`model`, `messages`, `temperature`, `max_tokens`, `stream`, plus `stream_options: { include_usage: true }` on streams).

## Keys and billing

Mistral issues API keys from [console.mistral.ai](https://console.mistral.ai) (La Plateforme — the same account powers the Vibe consumer app). **Billing is pay-as-you-go** per token; current generalist list prices (per 1M tokens):

| Model | Input | Output |
| --- | --- | --- |
| **Large 3** (open-weight flagship) | $0.50 (cached $0.05) | $1.50 |
| **Medium 3.5** | $1.50 | $7.50 |

**Vibe credits:** a Vibe Pro subscription ($14.99/mo) includes **$30/month of API credits**, and the free Vibe plan includes $10/month — both spend from the same API key, so subscribers effectively get the first tokens of the month free. No separate subscription connector is needed: there is exactly one API protocol surface.

**Deprecated families:** Magistral, Devstral, and Pixtral are deprecated upstream (the docs point them at Mistral Medium 3.5 / Small 4 / Ministral replacements) and are **not curated** here — the dynamic catalog is allowlisted to the current generalist pair so they never route.

## Setup

Quick path — the interactive helper explains the steps, opens the console, and writes the pasted key:

```bash
npm run setup mistral
```

Manual setup: sign in at [console.mistral.ai](https://console.mistral.ai), create an **API key** (the `api` kind served at `api.mistral.ai/v1`), and paste it into `.env`:

```bash
MISTRAL_API_KEY=your-mistral-key
ENABLE_MISTRAL_PROVIDER=true
```

Optional base-URL override:

```bash
# default (leave unset): https://api.mistral.ai/v1
MISTRAL_BASE_URL=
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
| Mistral Large 4 | `mistral/mistral-large-4` |
| Mistral Medium 3.5 | `mistral/mistral-medium-3.5` |

**Live-verified 2026-10-03** (on the then-flagship `mistral-large-2512`; Large 4 was released 2026-10-06 and is the flagship now): the `/models` listing carries the generalist pair plus aliases and specialized families — the Large 4 flagship is the **`mistral-large-4`** id (live `/models` also serves the dated `mistral-large-4-0`; `mistral-large-latest` remains an alias), and Medium 3.5 is listed **verbatim with the dot** (`mistral-medium-3.5`, alongside `-latest`/`-3-5`/`-2604`/`-3` aliases resolving to the same model). Chat echoes the requested id exactly, so the curated spellings are stable. The dynamic sync is allowlisted to `MISTRAL_CURATED_MODELS` in `packages/core/src/mistral-provider.ts` — the deprecated Magistral/Devstral/Pixtral families, the Ministral smalls, Codestral, Voxtral, embed/OCR/moderation entries, and the third-party Z.AI GLM listings never route (widen the allowlist to serve them). The curated map is swappable in `packages/core/src/models.ts` when Mistral ships new ids.

Neither curated model **thinks by default**: Large 3 advertises `reasoning: false`, and Medium 3.5's `reasoning: true` capability does not fire on plain chat completions — both stream plain content with no `reasoning_content` field (live-verified on trivial and identity prompts). Usage reports `prompt_tokens`/`completion_tokens`/`total_tokens` with `prompt_tokens_details.cached_tokens` and a `service_tier` field.

## Local Integration Test

**All Mistral surfaces below were crosschecked live with a funded key on 2026-10-03, when the flagship was the dated `mistral-large-2512` (it is now `mistral-large-4`):** `GET /v1/models` (the alias-heavy catalog; the allowlist carves out exactly the curated pair), `/v1/chat/completions` non-stream on both curated ids (exact model echo, plain content, usage with `prompt_tokens_details.cached_tokens` + `service_tier`), SSE on `mistral-large-2512` (role frame → fine-grained content deltas → **usage rides INLINE on the finish_reason chunk** → `data: [DONE]`; chunks carry an undocumented rolling `"p"` field, ignored — the trailing choices-empty and missing-`[DONE]` shapes from the kimi/minimax lineage are handled defensively), the bad-key 401 body, the `MIAW_INTEGRATION=1` cases (generate 0.8s + stream 7 deltas + the identity crosscheck: echo `mistral-large-2512` exact, self-report "created by Mistral AI, Mistral model family"), the playground Test action ("✓ works · 1.1 s · ok"), and real streamed compare round-trips through the web UI on both curated ids (1.05s / 16.2 tok/s and 1.17s / 14.5 tok/s) plus the gateway's non-stream, SSE, and `/v1/messages` (Anthropic translation) paths. If a page here 404s after editing guides, rebuild the site (`npm run docs:site`) — the gateway serves the built dist.

The integration suite carries a generate + stream case on `mistral/mistral-large-4` plus an identity crosscheck; both run only with `MIAW_INTEGRATION=1` and a funded key in `.env` (they skip gracefully otherwise):

```bash
MIAW_INTEGRATION=1 npx vitest run packages/server/src/library-integration.test.ts -t mistral
```

List models through the gateway:

```bash
curl http://127.0.0.1:3000/v1/models \
  -H "Authorization: Bearer dev-local-key"
```

Expected: the response includes the curated `mistral/mistral-large-4` and `mistral/mistral-medium-3.5` ids.

Call the OpenAI-compatible endpoint:

```bash
curl http://127.0.0.1:3000/v1/chat/completions \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "mistral/mistral-large-4",
    "max_tokens": 256,
    "messages": [{ "role": "user", "content": "Reply with exactly: miaw mistral ok" }]
  }'
```

Expected: HTTP 200, the reply contains the model answer, and `model` echoes the upstream `mistral-large-4` id. Remember the call bills your La Plateforme account (or your Vibe credits).

Both `/v1/chat/completions` (OpenAI clients) and `/v1/messages` (Anthropic clients, translated through the chat endpoint) work.

## Tradeoffs

- **No key-status surface**: the Mistral API has no credit/usage endpoint wired here, so the playground's Test action shows the chat result only. Vibe credit balances live on the console.
- Streaming usage is requested via `stream_options: { include_usage: true }` from the first call. **Live-verified 2026-10-03:** usage rides **inline on the finish_reason chunk** and the stream ends with `data: [DONE]` — the deferred closing chunk lands on [DONE]. Surfaces that instead send a trailing choices-empty chunk or omit [DONE] entirely (the kimi/minimax shapes) are handled by the same parser.
- Tool calls are forwarded since the 2026-10-08 tools round (live-verified on mistral-large-4; quirks tolerated: tool_calls items carry an extra `index` field, and thinking models answer with `content` as an array of thinking blocks). `safe_prompt`, `random_seed`, and other advanced Mistral fields are still not forwarded.
- The official `mistralai` SDK is unnecessary — the surface is OpenAI-compatible, same as every other API-key connector here.
- Upstream errors are surfaced verbatim: `Mistral request failed (<status>): <body>`. A wrong key reads `Mistral request failed (401): {"detail":"Invalid API Key"}` — note the `detail` envelope is Mistral's own, not OpenAI's error object.
- **Follow-up surfaces, deliberately out of scope v1**: Mistral's embeddings/OCR/voxtral/audio families (chat-only connector), and the Vibe consumer app (not an API surface — the $30/mo credit note is the whole subscription story).

## Common Failures

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `Provider unavailable: mistral` or model not found | `ENABLE_MISTRAL_PROVIDER` is `false`. | Set `ENABLE_MISTRAL_PROVIDER=true` (or remove the opt-out) and restart. |
| 401 `missing_provider_credentials` | `MISTRAL_API_KEY` is unset or empty. | Set it to an API key from [console.mistral.ai](https://console.mistral.ai). |
| Key rejected with an auth error (live-verified body) | The key is invalid/revoked, or the wrong key kind was pasted. | Create a fresh key on the API Keys page. The upstream body is surfaced verbatim: `Mistral request failed (401): {"detail":"Invalid API Key"}`. |
| 402 / credits exhausted | PAYG balance spent (or Vibe monthly credits used up). | Top up on the La Plateforme billing page; Vibe credits refresh monthly. |
| `Mistral request failed (4xx): <body>` | Upstream rejected the request — the body is surfaced verbatim. | Read the body; it names the failing field (usually model id or key). |
| Model not found despite being listed | Live catalog spells the id differently than the curated allowlist. | Check `GET https://api.mistral.ai/v1/models` with your key and update `MISTRAL_CURATED_MODELS` / `models.ts` (one-line fix). Live note: the flagship is `mistral-large-4` (the dated `mistral-large-4-0` also serves); aliases (`mistral-large-latest`, `mistral-medium-2604`, …) still route through the gateway's prefix resolution even though only the curated pair is listed. |

## Automated Coverage

Mistral provider behavior is covered by unit tests:

- [packages/core/src/mistral-provider.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/mistral-provider.test.ts)
- [packages/ai/src/catalog.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/catalog.test.ts)
- [packages/ai/src/completeness.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/completeness.test.ts)

Run:

```bash
npm test
npm run typecheck
```
