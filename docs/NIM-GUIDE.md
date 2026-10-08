# NVIDIA NIM Provider Guide (`nim` provider)

This guide explains how to serve NVIDIA's models through miaw-token — the official **NVIDIA NIM API** at `integrate.api.nvidia.com/v1` (build.nvidia.com accounts, `nvapi-` keys).

NIM's upstream API is OpenAI-compatible (`/chat/completions` + `/models`). Miaw Token rides the chat surface: the same thin dedicated adapter used for the DeepSeek, MiMo, OpenRouter, Grok, Kimi, Hunyuan, MiniMax, and Mistral connectors, pointed at `https://integrate.api.nvidia.com/v1` by default.

This is a local, single-user path. Do not expose it as a hosted or multi-user SaaS gateway.

## Important Boundary

Miaw Token only reads the API key you put in `NVIDIA_API_KEY`. It does not read your NVIDIA account, build.nvidia.com session, or billing page for this provider.

Requests are forwarded to the official endpoint:

- OpenAI protocol: `POST https://integrate.api.nvidia.com/v1/chat/completions` (default)

They authenticate with your NVIDIA key as a Bearer token. Nothing else is attached — the request body is plain OpenAI chat completions (`model`, `messages`, `temperature`, `max_tokens`, `stream`, plus `stream_options: { include_usage: true }` on streams).

## Keys and billing

NVIDIA issues API keys from [build.nvidia.com](https://build.nvidia.com) (a free NVIDIA account; pick a model and press **Get API Key** — keys are prefixed `nvapi-`).

**Billing / free tier:** the NIM trial historically granted new accounts **~1,000 free credits**, and NVIDIA has been migrating the catalog toward pay-as-you-go. **Re-verify the current terms on the model page at build.nvidia.com** — credit state is only visible in the console: live-verified 2026-10-04, upstream responses expose **no quota or rate-limit headers** (only an internal `nvcf-reqid`), so there is no key-status surface to query.

**Catalog curation:** the public `/models` listing carries ~80 multi-vendor ids (Nemotron chat models next to guard models, embedders, rerankers, video/OCR adapters, and legacy llama-nemotron generations). The dynamic catalog is **allowlisted to the curated Nemotron chat pair** so non-chat ids never route (widen `NVIDIA_CURATED_MODELS` in `packages/core/src/nim-provider.ts` to serve more).

## Setup

Quick path — the interactive helper explains the steps, opens build.nvidia.com, and writes the pasted key:

```bash
npm run setup nim
```

Manual setup: sign in at [build.nvidia.com](https://build.nvidia.com), grab an API key, and paste it into `.env`:

```bash
NVIDIA_API_KEY=your-nvidia-key
ENABLE_NVIDIA_PROVIDER=true
```

Optional base-URL override:

```bash
# default (leave unset): https://integrate.api.nvidia.com/v1
NVIDIA_BASE_URL=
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
| Nemotron 3 Ultra (550B-A55B flagship) | `nim/nvidia/nemotron-3-ultra-550b-a55b` |
| Nemotron 3.5 Lightning (fast companion) | `nim/nvidia/nemotron-3.5-lightning-30b-a3b` |

**Live-verified 2026-10-04:** the `/models` listing carries the flagship **with its size suffix — `nvidia/nemotron-3-ultra-550b-a55b`** (a literal `nvidia/nemotron-3-ultra` id does **not** exist; the spelling matches OpenRouter's gateway id minus the `:free` variant). The second curated id is the newer-generation fast companion `nvidia/nemotron-3.5-lightning-30b-a3b`, chat-verified the same day. Chat **echoes the requested id exactly**, so the curated spellings are stable. The dynamic sync is allowlisted to `NVIDIA_CURATED_MODELS` in `packages/core/src/nim-provider.ts`; the map is swappable in `packages/core/src/models.ts` when NVIDIA ships new ids.

**Reasoning is ON by default.** The flagship streams `reasoning_content` deltas before the answer (non-stream responses carry a `message.reasoning_content` field alongside `content`, live-verified). The parser forwards reasoning deltas as `reasoning_content` chunks — the same surface Kimi's K3 uses. To disable thinking upstream, NIM accepts a chat-template toggle (`chat_template_kwargs: {"thinking": false}` — live-verified: output drops to plain content and latency falls ~2.5×). **Plumbed since 2026-10-06:** a request with `reasoning_effort: "minimal"` (or `reasoningEffort` on `/v1/ai/generate`, the library, or the playground's Effort select) sends exactly that toggle — verified live: the raw stream carries **no `reasoning_content` deltas at all** and still answers; every other level and an absent hint omit the key, keeping default thinking-on.

## Local Integration Test

**The NIM surfaces below were crosschecked live with a working key on 2026-10-04:** `GET /v1/models` (public — it answers 200 even without a key; ~80 ids, the allowlist carves out exactly the curated pair), `/v1/chat/completions` non-stream on both curated ids (exact model echo, `reasoning_content` + `content`, usage inline), SSE on the flagship (role frame riding the **first reasoning delta** → reasoning_content deltas → content deltas → finish chunk → **usage rides only the trailing choices-empty chunk** → `data: [DONE]`; without `stream_options.include_usage` no usage chunk arrives at all), the bad-key **403** body, and the unknown-model **404** plain-text body.

The integration suite carries a generate + stream case on `nim/nvidia/nemotron-3-ultra-550b-a55b`, an identity crosscheck, and a reasoning-effort case asserting `reasoning_effort: "minimal"` produces **no `reasoning_content` deltas** in the raw stream (live-verified 2026-10-06); all run only with `MIAW_INTEGRATION=1` and a working key in `.env` (they skip gracefully otherwise). **Live-verified 2026-10-04, nim 2/2:** generate+stream 3.1s; identity echo exact + self-report "My name is Nemotron 3 Ultra". The flagship's shared pool answers intermittent `503 {"error":{"message":"Service temporarily overloaded",…}}` under load — retry the suite if a case trips it; the error surfaces verbatim either way:

```bash
MIAW_INTEGRATION=1 npx vitest run packages/server/src/library-integration.test.ts
```

(Use the exact file path — a `-t nim` name filter substring-matches the MiniMax cases too.)

List models through the gateway:

```bash
curl http://127.0.0.1:3000/v1/models \
  -H "Authorization: Bearer dev-local-key"
```

Expected: the response includes the curated `nim/nvidia/nemotron-3-ultra-550b-a55b` and `nim/nvidia/nemotron-3.5-lightning-30b-a3b` ids.

Call the OpenAI-compatible endpoint:

```bash
curl http://127.0.0.1:3000/v1/chat/completions \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "nim/nvidia/nemotron-3-ultra-550b-a55b",
    "max_tokens": 256,
    "messages": [{ "role": "user", "content": "Reply with exactly: miaw nim ok" }]
  }'
```

Expected: HTTP 200, the reply contains the model answer (after reasoning, which streams separately as `reasoning_content`), and `model` echoes the upstream `nvidia/nemotron-3-ultra-550b-a55b` id. Remember the call bills your NVIDIA account credits.

Both `/v1/chat/completions` (OpenAI clients) and `/v1/messages` (Anthropic clients, translated through the chat endpoint) work — the `/v1/messages` bridge was crosschecked live 2026-10-04 (Anthropic-shaped response, exact model echo, usage).

**Playground E2E (2026-10-04):** the Connect drawer's NVIDIA card Tests "✓ works · 1.2 s · ok" against the env key; a saved fake key flips the badge to `api` and the Test surfaces the 403 problem+json body verbatim; the streamed compare round-trip on the flagship ran 3.1 s / 34.8 tok/s with usage riding the trailing chunk (screenshots `gui-test-screenshots/n1_card_test_ok_real_key.png`, `n2_fake_key_honest_error.png`, `n3_chat_stream_roundtrip.png`).

## Tradeoffs

- **No key-status surface**: the NIM API exposes no credit/usage endpoint (and no rate-limit headers), so the playground's Test action shows the chat result only. Credit balances live on build.nvidia.com.
- Streaming usage is requested via `stream_options: { include_usage: true }` from the first call. **Live-verified 2026-10-04:** usage rides **only the trailing choices-empty chunk** and the stream ends with `data: [DONE]` — the deferred closing chunk lands on [DONE]. Surfaces that instead report usage inline on the finish chunk (Mistral's shape) or omit [DONE] entirely (kimi/minimax) are handled by the same parser.
- **Reasoning shares the completion budget**: reasoning tokens count against `max_tokens` (the hunyuan/minimax thinking precedent), so small caps can starve the visible answer. The integration cases budget 4096.
- Tool calls are forwarded since the 2026-10-08 tools round (OpenAI passthrough, hermetic-tested — no live tool round trip yet). `chat_template_kwargs`, `top_p`, and other advanced NIM fields are still not forwarded.
- The official NVIDIA SDK is unnecessary — the surface is OpenAI-compatible, same as every other API-key connector here.
- Upstream errors are surfaced verbatim: `Nim request failed (<status>): <body>`. A wrong key reads `Nim request failed (403): {"status":403,"title":"Forbidden","detail":"Authorization failed"}` — a **403** problem+json envelope, not OpenAI's error object and not a 401. An unknown model id reads `Nim request failed (404): 404 page not found` (plain text, no JSON envelope).
- **Follow-up surfaces, deliberately out of scope v1**: NIM's embed/rerank/guard/video/OCR families (chat-only connector) and the `chat_template_kwargs` reasoning toggle (not plumbed — reasoning arrives by default and is forwarded).

## Common Failures

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `Provider unavailable: nim` or model not found | `ENABLE_NVIDIA_PROVIDER` is `false`. | Set `ENABLE_NVIDIA_PROVIDER=true` (or remove the opt-out) and restart. |
| 401 `missing_provider_credentials` | `NVIDIA_API_KEY` is unset or empty. | Set it to an API key from [build.nvidia.com](https://build.nvidia.com). |
| Key rejected with an auth error (live-verified body) | The key is invalid/revoked. | Create a fresh key on build.nvidia.com. The upstream body is surfaced verbatim: `Nim request failed (403): {"status":403,"title":"Forbidden","detail":"Authorization failed"}`. |
| Credits exhausted | Trial credits spent (catalog migrating to PAYG). | Check the balance/terms on the build.nvidia.com model page and top up or generate under current terms. |
| `Nim request failed (404): 404 page not found` | The model id doesn't exist upstream (live-verified shape). | Check `GET https://integrate.api.nvidia.com/v1/models` and update `NVIDIA_CURATED_MODELS` / `models.ts` (one-line fix). Live note: the flagship is `nvidia/nemotron-3-ultra-550b-a55b` — size suffix included. |
| `Nim request failed (503): …Service temporarily overloaded…` | The shared pool is capacity-limited under load (intermittent, live-verified). | Retry — the same request typically passes within seconds; the error is surfaced verbatim, never retried silently. |
| Empty answer with a small `max_tokens` | Reasoning shares the completion budget and starves the answer. | Raise `max_tokens` (the integration cases use 4096) or disable thinking upstream. |
| `/models` works but chat fails with 403 | `/models` is public (answers 200 keyless, even with bad keys — live-verified). | Don't treat a model list as a key check; use the playground Test action or a chat round-trip. |

## Automated Coverage

NIM provider behavior is covered by unit tests:

- [packages/core/src/nim-provider.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/core/src/nim-provider.test.ts)
- [packages/ai/src/catalog.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/catalog.test.ts)
- [packages/ai/src/completeness.test.ts](https://github.com/mdedirudianto/miaw-token/blob/main/packages/ai/src/completeness.test.ts)

Run:

```bash
npm test
npm run typecheck
```
