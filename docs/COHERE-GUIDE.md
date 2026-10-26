# Cohere Provider Guide (`cohere` provider)

This guide explains how to serve Cohere's models through miaw-token — the official, pay-as-you-go API surface of **Cohere**, defaulting to the OpenAI-compatible Chat lane at `api.cohere.com/compatibility/v1` (dashboard.cohere.com accounts).

Cohere's Compatibility API is OpenAI-compatible (`/chat/completions` + `/models`). Miaw Token rides the chat surface: the same thin dedicated adapter used for the DeepSeek, MiMo, OpenRouter, Grok, Kimi, Hunyuan, MiniMax, and Mistral connectors, pointed at `https://api.cohere.com/compatibility/v1` by default. Cohere's native v2 Chat API remains available upstream but is unnecessary here — the compatibility lane speaks the same dialect as every other connector in this family.

This is a local, single-user path. Do not expose it as a hosted or multi-user SaaS gateway.

## Important Boundary

Miaw Token only reads the API key you put in `COHERE_API_KEY`. It does not read your Cohere account, dashboard session, or billing page for this provider.

Requests are forwarded to the official endpoint:

- OpenAI protocol: `POST https://api.cohere.com/compatibility/v1/chat/completions` (default)

They authenticate with your Cohere key as a Bearer token. Nothing else is attached — the request body is plain OpenAI chat completions (`model`, `messages`, `temperature`, `max_tokens`, `stream`, plus `stream_options: { include_usage: true }` on streams).

## Keys and billing

Cohere issues API keys from [dashboard.cohere.com/api-keys](https://dashboard.cohere.com/api-keys). **Billing is pay-as-you-go** per token for production keys; **trial keys are self-serve** and answer with lower rate limits (good for a first smoke test, not for sustained use). Per-model token pricing lives on [cohere.com/pricing](https://cohere.com/pricing) — this round did not pin per-token figures (no funded key at wiring time), so check the pricing page before budgeting.

**Deprecation wave:** the classic Generate API and every pre-Command-A model (Command, Command Light, the R/R-plus 03-2024 generation and their aliases) were deprecated **2025-09-15** and retired. Nothing older than the Command A family is curated here, and the dynamic catalog is allowlisted to the curated trio so dead ids never route.

## Setup

Quick path — the interactive helper explains the steps, opens the dashboard, and writes the pasted key:

```bash
npm run setup cohere
```

Manual setup: sign in at [dashboard.cohere.com](https://dashboard.cohere.com), create an **API key** on the API keys page, and paste it into `.env`:

```bash
COHERE_API_KEY=your-cohere-key
ENABLE_COHERE_PROVIDER=true
```

Optional base-URL override:

```bash
# default (leave unset): https://api.cohere.com/compatibility/v1
COHERE_BASE_URL=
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
| Command A+ (May 2026 MoE flagship) | `cohere/command-a-plus-05-2026` |
| Command A | `cohere/command-a-03-2025` |
| Command A Reasoning | `cohere/command-a-reasoning-08-2025` |

**Curation status (honest):** these ids are **docs.cohere.com-derived** (checked 2026-10-26) — the authed `/models` listing could not be probed this round because no `COHERE_API_KEY` was available, so the exact live spellings/aliases and the usage-block shape on the compatibility lane are **unpinned until the first funded-key pass**. Re-probe `GET https://api.cohere.com/compatibility/v1/models` when a key lands and adjust `COHERE_CURATED_MODELS` in `packages/core/src/cohere-provider.ts` + the statics in `packages/core/src/models.ts` if the listing differs.

Command A+ is the current flagship: a 218B-total/25B-active MoE built for agentic tasks, 128k context / 64k max output, multimodal (text+images) with reasoning. Command A (256k context, 8k out) is the generalist predecessor; Command A Reasoning (256k ctx, 32k out) thinks before answering. The specialist siblings (`command-a-vision-07-2025`, `command-a-translate-08-2025`), the small `command-r7b-12-2024`, the legacy `command-r`/`command-r-plus` 08-2024 pair, the Aya line, and every embed/rerank/parse/transcribe entry stay **un-curated** — this is a chat connector, and the allowlist keeps those ids out of the dynamic catalog.

## Local Integration Test

**Live-verified this round (2026-10-26) without a key:** the bad-key error envelope, identical on `/models` and `/chat/completions` — HTTP 401 with Cohere's own `{"id":"<uuid>","message":"Incorrect API key provided: ***********robe. You can find your API key at https://dashboard.cohere.com/api-keys."}` body (the key is masked mid-string upstream), plus the no-auth variant `{"id":"…","message":"no api key supplied"}`. Responses also carry an `x-api-warning: Please set an API version…` header — advisory only; requests succeed without a version header.

**Pending a funded key:** the `/models` listing, exact chat/SSE shapes (usage chunk position, `[DONE]` terminator, reasoning deltas on the Command A Reasoning id), the identity echo, and the playground Test round-trip. The integration case below runs only with `MIAW_INTEGRATION=1` and a key in `.env` (it skips gracefully otherwise):

```bash
MIAW_INTEGRATION=1 npx vitest run packages/server/src/library-integration.test.ts -t cohere
```

List models through the gateway:

```bash
curl http://127.0.0.1:3000/v1/models \
  -H "Authorization: Bearer dev-local-key"
```

Expected: the response includes the curated `cohere/command-a-plus-05-2026`, `cohere/command-a-03-2025`, and `cohere/command-a-reasoning-08-2025` ids.

Call the OpenAI-compatible endpoint:

```bash
curl http://127.0.0.1:3000/v1/chat/completions \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "cohere/command-a-plus-05-2026",
    "max_tokens": 256,
    "messages": [{ "role": "user", "content": "Reply with exactly: miaw cohere ok" }]
  }'
```

Expected: HTTP 200, the reply contains the model answer, and `model` echoes the upstream id. Remember the call bills your Cohere account.

Both `/v1/chat/completions` (OpenAI clients) and `/v1/messages` (Anthropic clients, translated through the chat endpoint) work.

## Tradeoffs

- **Live constants pending**: curated ids, usage-chunk position, and the identity self-report are docs-derived/probe-derived, not funded-key-verified — the hermetic suite pins the error envelope and both OpenAI-family SSE usage shapes defensively. Re-pin on the first live pass.
- Streaming usage is requested via `stream_options: { include_usage: true }` from the first call; the deferred closing chunk lands on `[DONE]` or end-of-stream, so a missing terminator (the kimi/minimax shape) still closes cleanly.
- Tool calls are forwarded (the Command A family is agentic and the Compatibility API documents OpenAI-style tools) — docs-derived, not yet live-verified on this connector.
- The native v2 Chat API, RAG/tool-connector endpoints, embeddings, rerank, parse, and transcribe are **out of scope** (chat-only connector, same honest-400 posture as every other connector).
- Trial keys rate-limit: expect 429s under sustained load — upgrade to a production key for real use.
- Upstream errors are surfaced verbatim: `Cohere request failed (<status>): <body>`. A wrong key reads `Cohere request failed (401): {"id":"fe840fb4-…","message":"Incorrect API key provided: ***…robe. …"}` — note the `{id,message}` envelope is Cohere's own, not OpenAI's error object.

## Common Failures

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `Provider unavailable: cohere` or model not found | `ENABLE_COHERE_PROVIDER` is `false`. | Set `ENABLE_COHERE_PROVIDER=true` (or remove the opt-out) and restart. |
| 401 `missing_provider_credentials` | `COHERE_API_KEY` is unset or empty. | Set it to an API key from [dashboard.cohere.com](https://dashboard.cohere.com/api-keys). |
| Key rejected (live-verified body) | The key is invalid/revoked. | Create a fresh key on the API keys page. The upstream body is surfaced verbatim: `Cohere request failed (401): {"id":"…","message":"Incorrect API key provided: …"}`. |
| 429 under light load | Trial-key rate limits. | Move to a production (pay-as-you-go) key. |
| `Cohere request failed (4xx): <body>` | Upstream rejected the request — the body is surfaced verbatim. | Read the body; it names the failing field (usually model id or key). |
| Model not found despite being listed | Live catalog spells the id differently than the curated allowlist (spells unpinned this round). | Check `GET https://api.cohere.com/compatibility/v1/models` with your key and update `COHERE_CURATED_MODELS` / `models.ts` (one-line fix). |

## Automated Coverage

Cohere provider behavior is covered by unit tests:

- [packages/core/src/cohere-provider.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/cohere-provider.test.ts)
- [packages/ai/src/catalog.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/catalog.test.ts)
- [packages/ai/src/completeness.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/completeness.test.ts)

Run:

```bash
npm test
npm run typecheck
```
