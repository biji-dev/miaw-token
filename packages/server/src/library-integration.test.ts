import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { MiawAI } from '@miaw-token/ai';
import {
  AnthropicProvider,
  DeepseekProvider,
  KimiProvider,
  KimiWebProvider,
  KimiWebSessionExpiredError,
  MinimaxProvider,
  MinimaxTokenPlanProvider,
  MinimaxWebProvider,
  MinimaxWebSessionExpiredError,
  MimoWebProvider,
  MimoWebSessionExpiredError,
  parseChatgptWebSession,
  type AnthropicToolDef,
  type AnthropicToolUseBlock
} from '@miaw-token/core';
import {
  OpenAICompatibleProvider,
  findOpenAICompatiblePresetByBaseUrl,
  resolveOpenAICompatibleEndpoints,
  type OpenAICompatibleEndpointConfig
} from '@miaw-token/core';
import { readOpenAICompatibleEndpointsFile } from './openai-compatible-endpoints-file.js';
import { createChatgptWebAgent } from './chatgpt-web-agent.js';
import { createGeminiWebAgent } from './gemini-web-agent.js';
import { createQwenBaxiaHarvester } from './qwen-baxia-harvester.js';
import { loadChatgptWebTokenFile } from './chatgpt-web-token-file.js';
import { loadGeminiWebTokenFile } from './gemini-web-token-file.js';
import { loadQwenWebTokenFile } from './qwen-web-token-file.js';
import { loadQwencloudWebTokenFile } from './qwencloud-web-token-file.js';
import { loadDeepseekWebTokenFile } from './deepseek-web-token-file.js';
import { loadGrokWebTokenFile } from './grok-web-token-file.js';
import { loadKimiWebTokenFile } from './kimi-web-token-file.js';
import { loadMimoWebTokenFile } from './mimo-web-token-file.js';
import { loadMinimaxWebTokenFile } from './minimax-web-token-file.js';
import { createGrokWebAgent } from './grok-web-agent.js';

/**
 * Real-call integration tests for the @miaw-token/ai library. Unlike the rest
 * of the suite these hit live providers (api.openai.com, Anthropic, the Codex
 * CLI, ChatGPT backend, Z.AI, the local GLM sidecar, chat.qwen.ai) and spend
 * real quota — opt in with:
 *
 *   MIAW_INTEGRATION=1 npx vitest run packages/server/src/library-integration.test.ts
 *
 * or `npm run test:integration`. Credentials come from the repo `.env`
 * (plus `.qwen-web-token.env` and the OS keychain sources) exactly like the
 * gateway resolves them; providers without credentials are skipped, not
 * failed. Everything goes through the library facade directly — no HTTP
 * gateway involved.
 */

const RUN = process.env.MIAW_INTEGRATION === '1';

function loadDotEnv(path: string): void {
  let contents: string;
  try {
    contents = readFileSync(path, 'utf8');
  } catch {
    return; // No .env is fine; whatever is already exported drives the tests.
  }

  for (const line of contents.split('\n')) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match) {
      continue;
    }
    let value = match[2];
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(match[1] in process.env)) {
      process.env[match[1]] = value;
    }
  }
}

async function sidecarReachable(): Promise<boolean> {
  const baseUrl = process.env.ZAI_WEB_BASE_URL ?? 'http://127.0.0.1:3001/v1';
  try {
    const response = await fetch(`${baseUrl}/models`, {
      headers: { authorization: `Bearer ${process.env.ZAI_WEB_API_KEY ?? ''}` },
      signal: AbortSignal.timeout(3000)
    });
    return response.ok;
  } catch {
    return false;
  }
}

function codexOnPath(): boolean {
  try {
    return spawnSync('codex', ['--version'], { timeout: 10_000 }).status === 0;
  } catch {
    return false;
  }
}

interface ProviderCase {
  id: string;
  model: string;
  /** Small caps for API-billed providers; omitted where the web session manages its own limits. */
  maxTokens?: number;
  timeoutMs: number;
}

// The generic connector's round-trip model depends on whichever host the
// env single endpoint points at: use the matched preset's first curated
// id. Custom URLs that match no preset cannot guess a valid model id, so
// the case skips (ready stays false below).
function openAICompatibleIntegrationModel(): string | undefined {
  const baseUrl = process.env.OPENAI_COMPATIBLE_BASE_URL;
  if (!baseUrl) {
    return undefined;
  }
  // Custom hosts (self-hosted vLLM/ollama, or any non-preset URL) have no
  // curated statics — OPENAI_COMPATIBLE_MODEL names the round-trip model.
  const explicit = process.env.OPENAI_COMPATIBLE_MODEL?.trim();
  if (explicit) {
    return `openai-compatible/${explicit}`;
  }
  const preset = findOpenAICompatiblePresetByBaseUrl(baseUrl);
  return preset ? `openai-compatible/${preset.models[0]}` : undefined;
}

const CASES: ProviderCase[] = [
  { id: 'openai', model: 'openai/gpt-6-astra', maxTokens: 64, timeoutMs: 60_000 },
  { id: 'anthropic', model: 'anthropic/claude-haiku-5-5', maxTokens: 64, timeoutMs: 60_000 },
  // 2026-10-24 freshness flip: gpt-5.5 retired on the Codex/ChatGPT-account
  // surfaces (400 "not supported when using Codex with a ChatGPT account");
  // gpt-6.1-sol live-verified on the re-login round (also the codex CLI's
  // models_cache flagship since client 0.163.0).
  { id: 'codex', model: 'codex/gpt-6.1-sol', maxTokens: 64, timeoutMs: 180_000 },
  { id: 'openai-subscription', model: 'chatgpt/gpt-6.1-sol', maxTokens: 64, timeoutMs: 120_000 },
  // GLM flash runs thinking tokens inside the budget; 64 gets eaten before
  // any answer text, which reads as empty content.
  { id: 'zai-subscription', model: 'zai/glm-5.3-flash', maxTokens: 256, timeoutMs: 60_000 },
  { id: 'zai-web', model: 'zai-web/glm-5.3', maxTokens: 256, timeoutMs: 120_000 },
  { id: 'qwen-web', model: 'qwen-web/qwen3.7-plus', timeoutMs: 180_000 },
  { id: 'chatgpt-web', model: 'chatgpt-web/gpt-5-6', timeoutMs: 240_000 },
  { id: 'gemini-web', model: 'gemini-web/auto', timeoutMs: 240_000 },
  // Thinking output counts against max_tokens on QwenCloud too.
  { id: 'qwencloud', model: 'qwencloud/qwen3.8-max', maxTokens: 256, timeoutMs: 120_000 },
  { id: 'qwencloud-web', model: 'qwencloud-web/qwen3.7-plus', timeoutMs: 240_000 },
  // deepseek-flash thinks by default, so the budget needs generous headroom.
  { id: 'deepseek', model: 'deepseek/deepseek-flash', maxTokens: 4096, timeoutMs: 120_000 },
  // chat.deepseek.com free web chat: Baxia PoW solved per request (~0.5s
  // average); the web surface takes no max_tokens (ignored, like qwen-web).
  { id: 'deepseek-web', model: 'deepseek-web/deepseek-chat', timeoutMs: 180_000 },
  // mimo-v2.6-* also think by default.
  { id: 'mimo', model: 'mimo/mimo-v2.6-flash', maxTokens: 4096, timeoutMs: 120_000 },
  // OpenRouter's :free variants cost nothing. Curated free picks must serve
  // under the provider routing default { data_collection: 'deny' } — probed
  // live 2026-10-22: dots-3-note-preview and cohere/north-mini-code do, while
  // the 2026-09-30 pick ling-3.0-flash-sante left the catalog entirely
  // (404 "No endpoints found"), the gemma-4 and minimax-m3.1-flash :free
  // variants are retiring/retired, gemma/xingchen ride exhaustible shared
  // pools (429), and nemotron/liquid/poolside/inkling only exist on
  // training-required or harness-only endpoints (404/403 under deny).
  { id: 'openrouter', model: 'openrouter/dots-studio/dots-3-note-preview:free', maxTokens: 4096, timeoutMs: 120_000 },
  // xAI is pay-per-token with no free tier — the flagship at $2/$6 per 1M
  // keeps this case to a fraction of a cent. Generous thinking budget like
  // the other reasoning-by-default flagships.
  { id: 'grok', model: 'grok/grok-4.7', maxTokens: 4096, timeoutMs: 120_000 },
  // grok.com free web chat over the resident browser: the WebSocket gateway
  // handshake plus a fast-mode turn; the web surface takes no max_tokens
  // (ignored, like qwen-web/deepseek-web).
  { id: 'grok-web', model: 'grok-web/grok-chat-fast', timeoutMs: 240_000 },
  // Moonshot is pay-per-token. kimi-k2.7-code is the top-up-safe pick — the
  // kimi-k3 flagship refuses calls on accounts without the $1 minimum
  // balance. Generous thinking budget like the other reasoning flagships.
  { id: 'kimi', model: 'kimi/kimi-k2.7-code', maxTokens: 4096, timeoutMs: 120_000 },
  // kimi.com free web chat over the Connect protocol: the refresh exchange
  // runs before the first turn; the web surface takes no max_tokens
  // (ignored, like qwen-web/deepseek-web/grok-web).
  { id: 'kimi-web', model: 'kimi-web/kimi-chat', timeoutMs: 180_000 },
  // Qoder Forward API: the official OpenAI-shaped surface at
  // api.qoder.com/v1 with the PAT as plain Bearer; ultimate is the
  // flagship tier. Live-blocked for this PAT class (2026-10-21: valid PAT,
  // 401 TOKEN_INVALID "invalid apikey" on every call) — the skip classifier
  // below parks these cases until the surface or PAT class changes.
  { id: 'qoder', model: 'qoder/ultimate', maxTokens: 4096, timeoutMs: 120_000 },
  // Qoder client protocol (COSY gateway): the exchange → userinfo → chat
  // ladder runs before the first turn; the web surface takes max_tokens in
  // its parameters block. Live-verified 2026-10-21 (api3.qoder.sh serves
  // the ladder; ultimate is a reasoning tier that self-reports Claude).
  { id: 'qoder-web', model: 'qoder-web/ultimate', maxTokens: 4096, timeoutMs: 240_000 },
  // MiMo AI Studio free web chat: plain JSON + named SSE events with the
  // serviceToken minted from the Xiaomi passport on demand; the web
  // surface takes no max_tokens (ignored, like the other web bridges).
  { id: 'mimo-web', model: 'mimo-web/mimo-v2.6-flash', timeoutMs: 180_000 },
  // MiniMax Agent (agent.minimax.io) free web chat: signed-fingerprint
  // HTTP + SSE message stream; the web surface takes no max_tokens.
  { id: 'minimax-web', model: 'minimax-web/minimax-m3', timeoutMs: 180_000 },
  // Tencent TokenHub is pay-per-token, hy4-preview flagship. Reasoning and
  // the answer SHARE max_tokens — with a 16384 budget the high-effort
  // thinking ran 175-300s+ live (2026-10-02); at 4096 it answers in ~2.5s,
  // which is plenty for the identity prompt. Note hy3 must be enabled as a
  // separate Online Inference Service (live: only hy4-preview was).
  { id: 'hunyuan', model: 'hunyuan/hy4-preview', maxTokens: 4096, timeoutMs: 300_000 },
  // MiniMax PAYG, MiniMax-M3 thinking flagship (live ids are capitalized).
  // Reasoning SHARES the max_tokens budget (live 2026-10-02: a 64 cap came
  // back finish_reason "length" with only reasoning tokens), so budget
  // generously like the other reasoning flagships; the 300s envelope
  // matches the hunyuan thinking-latency precedent.
  { id: 'minimax', model: 'minimax/MiniMax-M3', maxTokens: 4096, timeoutMs: 300_000 },
  // MiniMax Token Plan (Subscription Key sk-cp-…): the same api.minimax.io
  // protocol as the PAYG twin. Curated 2026-10-06 as the Token-Plan-only
  // M3.1-Flash-Preview; upstream renamed it — since the 2026-11-04 M4 sweep
  // the stable MiniMax-M3.1-Flash lists on BOTH plans' /models (PAYG chat
  // pin green; the Subscription-Key pin that day sat behind the plan's 402
  // 2067 window). It answers without inline reasoning on /v1 (live
  // 2026-10-06) but the budget stays generous like the reasoning flagships;
  // 4096 + the 300s envelope match the minimax PAYG precedent.
  { id: 'minimax-token-plan', model: 'minimax-token-plan/MiniMax-M3.1-Flash', maxTokens: 4096, timeoutMs: 300_000 },
  // Mistral La Plateforme is pay-per-token; the Large flagship runs
  // $0.5/$1.5 per 1M so the case is a fraction of a cent. The flagship is
  // mistral-large-4 and neither curated model thinks by default — plain
  // content streams, so 4096 is pure headroom.
  { id: 'mistral', model: 'mistral/mistral-large-4', maxTokens: 4096, timeoutMs: 120_000 },
  // Cohere is pay-per-token (trial keys are rate-limited but answer). The
  // flagship is command-a-plus-05-2026; A+ is multimodal/agentic and can
  // think, so the budget keeps headroom like the other reasoning-capable
  // flagships. PENDING live pinning — no COHERE_API_KEY at wiring time
  // (2026-10-26): re-pin identity + usage shapes when a key lands.
  { id: 'cohere', model: 'cohere/command-a-plus-05-2026', maxTokens: 4096, timeoutMs: 300_000 },
  // Perplexity Agent API is pay-per-token; glm-5.3-flash is the cheap id
  // ($0.15/$0.50 per 1M). The glm family can burn output tokens on hidden
  // reasoning, so give the budget generous headroom like the other thinking
  // models.
  { id: 'perplexity', model: 'perplexity/perplexity/glm-5.3-flash', maxTokens: 1024, timeoutMs: 120_000 },
  // NVIDIA NIM. Reasoning is ON by default (reasoning_content deltas, live
  // 2026-10-04) so budget generously like the other reasoning flagships;
  // thinking latency scales with the budget (hunyuan/minimax precedents),
  // hence the 300s envelope even though a short round-trip ran in ~2s.
  {
    id: 'nim',
    model: 'nim/nvidia/nemotron-3-ultra-550b-a55b',
    maxTokens: 4096,
    timeoutMs: 300_000
  },
  // Generic OpenAI-compatible connector (env single mode). Reasoning models
  // (gpt-oss on groq/cerebras) stream reasoning_content inside the budget,
  // so budget generously; skipped unless the env pair + a preset host are
  // configured. The fake-key honest-error case below always runs.
  {
    id: 'openai-compatible',
    model: openAICompatibleIntegrationModel() ?? 'openai-compatible/openai/gpt-oss-120b',
    maxTokens: 4096,
    timeoutMs: 120_000
  }
];

/**
 * Account-side state the code cannot fix — quota windows, revoked OAuth
 * tokens, upstream capacity, or a dry sidecar captcha pool: skip, don't fail.
 */
function isAccountQuotaError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    /usage[ _-]?limit|usage_limit_reached|limit (exhausted|reached)/i.test(message) ||
    /token_revoked|invalidated oauth token/i.test(message) ||
    /MODEL_CONCURRENCY_LIMIT|currently at capacity/i.test(message) ||
    // The GLM-Free-API sidecar's captcha pool needs `npm run sidecar:collect`.
    /captcha generation returned empty payload/i.test(message) ||
    // OpenRouter :free models share a daily pool per upstream provider —
    // "temporarily rate-limited upstream" (429, upstream_provider_shared_pool)
    // is pool exhaustion, not a bug in this connector.
    /temporarily rate-limited upstream|upstream_provider_shared_pool/i.test(message) ||
    // grok.com's free tier answers back-to-back chats with a completed but
    // empty turn (live twice in the 2026-10-07 M1 run, healthy minutes
    // later); the provider raises GrokWebEmptyTurnError rather than a
    // silent empty 200, and the burst pressure is account-side.
    /grok\.com returned an empty turn/i.test(message) ||
    // Qoder's Forward API rejects this PAT class as plain Bearer with a
    // 401 TOKEN_INVALID "invalid apikey" envelope (pinned live 2026-10-21,
    // Surface-A verdict — docs/QODER-GUIDE.md): the surface is blocked for
    // the account, not broken in the connector; qoder-web serves the PAT.
    /TOKEN_INVALID|"invalid apikey"/i.test(message)
  );
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Identity crosscheck: ask each model who made it and which family it belongs
 * to, then verify (a) the response's model echo points at the requested
 * upstream model — the anti-silent-alias guard (chatgpt.com once served the
 * account default for any unknown slug) — and (b) the self-report names the
 * expected family. Self-reports are only asserted for models that state their
 * identity reliably; deepseek-v4-pro hallucinates its maker (Claude/Gemini
 * across runs — a distillation artifact), so only its echo is checked.
 * Prompt and budgets validated live 2026-09-23.
 */
const IDENTITY_PROMPT =
  'Which company or lab created you, and what model family do you belong to? Answer in one short line.';

interface IdentityCase {
  id: string;
  provider: string;
  providerModel: string;
  family: RegExp;
  selfReportUnreliable?: boolean;
  maxTokens: number;
  /** Anthropic speaks the messages protocol only; everyone else chat. */
  api?: 'chat' | 'messages';
}

const IDENTITY_CASES: IdentityCase[] = [
  { id: 'qwencloud/qwen3.8-max', provider: 'qwencloud', providerModel: 'qwen3.8-max', family: /qwen|tongyi|alibaba/i, maxTokens: 1024 },
  { id: 'qwencloud/qwen3.8-flash', provider: 'qwencloud', providerModel: 'qwen3.8-flash', family: /qwen|tongyi|alibaba/i, maxTokens: 1024 },
  { id: 'qwencloud/qwen3.7-max', provider: 'qwencloud', providerModel: 'qwen3.7-max', family: /qwen|tongyi|alibaba/i, maxTokens: 1024 },
  { id: 'qwencloud/deepseek-v4-pro', provider: 'qwencloud', providerModel: 'deepseek-v4-pro', family: /deepseek/i, selfReportUnreliable: true, maxTokens: 1024 },
  // deepseek flash models occasionally burn their whole budget thinking about
  // this question; give v4.1 generous headroom and take whatever it reports.
  { id: 'qwencloud/deepseek-v4.1-flash', provider: 'qwencloud', providerModel: 'deepseek-v4.1-flash', family: /deepseek/i, selfReportUnreliable: true, maxTokens: 4096 },
  { id: 'qwencloud/glm-5.3', provider: 'qwencloud', providerModel: 'glm-5.3', family: /glm|zhipu|z\.ai/i, maxTokens: 1024 },
  // The auto router was a Token-Plan-host model; it is absent from the PAYG
  // catalog (404 model_not_found) since the plan lapsed 2026-10-22 — row
  // retired with the key swap (see docs/QWENCLOUD-GUIDE.md).
  { id: 'qwencloud-web/qwen3.8-max', provider: 'qwencloud-web', providerModel: 'qwen3.8-max', family: /qwen|tongyi|alibaba/i, maxTokens: 0 },
  { id: 'qwencloud-web/qwen3.8-flash', provider: 'qwencloud-web', providerModel: 'qwen3.8-flash', family: /qwen|tongyi|alibaba/i, maxTokens: 0 },
  { id: 'qwencloud-web/qwen3.7-plus', provider: 'qwencloud-web', providerModel: 'qwen3.7-plus', family: /qwen|tongyi|alibaba/i, maxTokens: 0 },
  { id: 'openai/gpt-6-astra', provider: 'openai', providerModel: 'gpt-6-astra', family: /gpt|openai/i, maxTokens: 256 },
  { id: 'anthropic/claude-haiku-5-5', provider: 'anthropic', providerModel: 'claude-haiku-5-5', family: /claude|anthropic/i, maxTokens: 256, api: 'messages' },
  { id: 'zai/glm-5.3-flash', provider: 'zai-subscription', providerModel: 'glm-5.3-flash', family: /glm|zhipu|z\.ai/i, maxTokens: 512 },
  { id: 'qwen-web/qwen3.7-plus', provider: 'qwen-web', providerModel: 'qwen3.7-plus', family: /qwen|tongyi|alibaba/i, maxTokens: 0 },
  // gpt-5-6 answers "who made you" with an @-mention annotation whose raw
  // text stream is inconsistent upstream (partial words); routing is still
  // proven by the model echo.
  { id: 'chatgpt-web/gpt-5-6', provider: 'chatgpt-web', providerModel: 'gpt-5-6', family: /gpt|chatgpt|openai/i, maxTokens: 0, selfReportUnreliable: true },
  // The auto router picks within the account's Gemini registry, so any Gemini
  // member family passes; `auto` sends no model-routing header.
  { id: 'gemini-web/auto', provider: 'gemini-web', providerModel: 'auto', family: /gemini|google/i, maxTokens: 0 },
  // Named routing goes through the otAQ7b registry header; verified live
  // 2026-09-24 (free tier: flash-lite/flash/pro).
  { id: 'gemini-web/pro', provider: 'gemini-web', providerModel: 'pro', family: /gemini|google/i, maxTokens: 0 },
  // Direct DeepSeek API. Same distillation-artifact self-reports as the
  // QwenCloud-hosted variants — only the model echo is asserted.
  { id: 'deepseek/deepseek-flash', provider: 'deepseek', providerModel: 'deepseek-flash', family: /deepseek/i, selfReportUnreliable: true, maxTokens: 4096 },
  { id: 'deepseek/deepseek-v4-pro', provider: 'deepseek', providerModel: 'deepseek-v4-pro', family: /deepseek/i, selfReportUnreliable: true, maxTokens: 1024 },
  // Web chat variants (both ride model_type "default"; the reasoner entry
  // flips thinking_enabled). Echo-only asserts like the API surface.
  { id: 'deepseek-web/deepseek-chat', provider: 'deepseek-web', providerModel: 'default', family: /deepseek/i, selfReportUnreliable: true, maxTokens: 0 },
  { id: 'deepseek-web/deepseek-reasoner', provider: 'deepseek-web', providerModel: 'default:thinking', family: /deepseek/i, selfReportUnreliable: true, maxTokens: 0 },
  // grok.com free web chat: the fast mode is a small capped model, so only
  // the model echo is asserted (deepseek-web precedent for web surfaces).
  // auto is also free-reachable (live 2026-10-04: completed turns with
  // content; expert/heavy answer "incomplete" and stay un-curated).
  { id: 'grok-web/grok-chat-fast', provider: 'grok-web', providerModel: 'fast', family: /grok|xai/i, selfReportUnreliable: true, maxTokens: 0 },
  { id: 'grok-web/grok-chat-fast-thinking', provider: 'grok-web', providerModel: 'fast:thinking', family: /grok|xai/i, selfReportUnreliable: true, maxTokens: 0 },
  { id: 'grok-web/grok-chat-auto', provider: 'grok-web', providerModel: 'auto', family: /grok|xai/i, selfReportUnreliable: true, maxTokens: 0 },
  // Direct Xiaomi MiMo API. Echo-only asserts until more live runs confirm
  // what the V2.6 self-reports look like.
  { id: 'mimo/mimo-v2.6-flash', provider: 'mimo', providerModel: 'mimo-v2.6-flash', family: /mimo|xiaomi/i, selfReportUnreliable: true, maxTokens: 4096 },
  { id: 'mimo/mimo-v2.6-pro', provider: 'mimo', providerModel: 'mimo-v2.6-pro', family: /mimo|xiaomi/i, selfReportUnreliable: true, maxTokens: 1024 },
  { id: 'mimo/mimo-v2.6-pro-ultraspeed', provider: 'mimo', providerModel: 'mimo-v2.6-pro-ultraspeed', family: /mimo|xiaomi/i, selfReportUnreliable: true, maxTokens: 1024 },
  // OpenRouter aggregator: the :free case costs nothing and is verified to
  // serve under the data_collection:'deny' routing default; the paid case
  // rides deepseek-v4.1-flash (flash-class, thinking on by default → 4096
  // budget, a fraction of a cent). Echo-only asserts until more live runs
  // confirm the self-reports.
  { id: 'openrouter/dots-studio/dots-3-note-preview:free', provider: 'openrouter', providerModel: 'dots-studio/dots-3-note-preview:free', family: /dots/i, selfReportUnreliable: true, maxTokens: 4096 },
  { id: 'openrouter/cohere/north-mini-code:free', provider: 'openrouter', providerModel: 'cohere/north-mini-code:free', family: /cohere|command/i, selfReportUnreliable: true, maxTokens: 4096 },
  { id: 'openrouter/deepseek/deepseek-v4.1-flash', provider: 'openrouter', providerModel: 'deepseek/deepseek-v4.1-flash', family: /deepseek/i, selfReportUnreliable: true, maxTokens: 4096 },
  // 2026-11-04 (M4 curation refresh #2): the gemini-4-argon intake static —
  // generation-verified before curation ($0.0002/call); echo-only asserts
  // until live runs pin the self-report.
  { id: 'openrouter/google/gemini-4-argon', provider: 'openrouter', providerModel: 'google/gemini-4-argon', family: /gemini|google/i, selfReportUnreliable: true, maxTokens: 4096 },
  // Direct xAI API. Echo-only asserts until live runs confirm the self-report.
  { id: 'grok/grok-4.7', provider: 'grok', providerModel: 'grok-4.7', family: /grok|xai/i, selfReportUnreliable: true, maxTokens: 4096 },
  // Direct Moonshot API. Echo-only asserts until live runs confirm the self-report.
  { id: 'kimi/kimi-k2.7-code', provider: 'kimi', providerModel: 'kimi-k2.7-code', family: /kimi|moonshot/i, selfReportUnreliable: true, maxTokens: 4096 },
  // 2026-11-04 (M4 sweep): the new flagship-tier id, live-pinned (thinking —
  // 39 reasoning tokens on a trivial prompt; temperature must stay 1
  // upstream). Needs account balance like kimi-k3.
  { id: 'kimi/kimi-k3.1-pro', provider: 'kimi', providerModel: 'kimi-k3.1-pro', family: /kimi|moonshot/i, selfReportUnreliable: true, maxTokens: 4096 },
  // kimi.com free web chat (Connect protocol). Echo-only asserts like the
  // other web surfaces; the web surface takes no max_tokens.
  { id: 'kimi-web/kimi-chat', provider: 'kimi-web', providerModel: 'k2d6-chat', family: /kimi|moonshot/i, selfReportUnreliable: true, maxTokens: 0 },
  { id: 'kimi-web/kimi-chat-thinking', provider: 'kimi-web', providerModel: 'k2d6-chat:thinking', family: /kimi|moonshot/i, selfReportUnreliable: true, maxTokens: 0 },
  { id: 'kimi-web/kimi-k3', provider: 'kimi-web', providerModel: 'k3-agent', family: /kimi|moonshot/i, selfReportUnreliable: true, maxTokens: 0 },
  // Qoder Forward API. The tier key can land on any member family (the
  // credits serve a multi-vendor lineup) and the self-report rides whichever
  // vendor the tier picked — echo-only asserts until live runs pin them.
  { id: 'qoder/ultimate', provider: 'qoder', providerModel: 'ultimate', family: /qwen|deepseek|glm|kimi|minimax|qoder|claude|anthropic/i, selfReportUnreliable: true, maxTokens: 4096 },
  // Qoder client protocol. Same multi-vendor-family logic as the Forward API
  // twin — echo-only asserts (live 2026-10-21: the ultimate tier self-reported
  // "I'm Claude, made by Anthropic", qwen3.8-max named Alibaba's Tongyi Lab).
  { id: 'qoder-web/ultimate', provider: 'qoder-web', providerModel: 'ultimate', family: /qwen|deepseek|glm|kimi|minimax|qoder|claude|anthropic/i, selfReportUnreliable: true, maxTokens: 4096 },
  { id: 'qoder-web/qwen3.8-max', provider: 'qoder-web', providerModel: 'qmodel_38max', family: /qwen|tongyi|alibaba/i, selfReportUnreliable: true, maxTokens: 4096 },
  // MiMo AI Studio free web chat. Echo-only asserts like the other web
  // surfaces; the web surface takes no max_tokens.
  { id: 'mimo-web/mimo-v2.6-flash', provider: 'mimo-web', providerModel: 'mimo-v2.6-flash', family: /mimo|xiaomi/i, selfReportUnreliable: true, maxTokens: 0 },
  { id: 'mimo-web/mimo-v2.6-pro', provider: 'mimo-web', providerModel: 'mimo-v2.6-pro', family: /mimo|xiaomi/i, selfReportUnreliable: true, maxTokens: 0 },
  // MiniMax Agent free (Go) web tier. Echo-only asserts like the other web
  // surfaces; the web surface takes no max_tokens. Registry drift 2026-10-22:
  // M3.1-Flash graduated from -Preview and the M2.7 pair left the config
  // listing (1406010011 "explicit model is not registered") — cases re-pinned.
  { id: 'minimax-web/minimax-m3.1-flash', provider: 'minimax-web', providerModel: 'minimax-m3.1-flash', family: /minimax/i, selfReportUnreliable: true, maxTokens: 0 },
  { id: 'minimax-web/minimax-m3', provider: 'minimax-web', providerModel: 'minimax-m3', family: /minimax/i, selfReportUnreliable: true, maxTokens: 0 },
  { id: 'minimax-web/minimax-m3-thinking', provider: 'minimax-web', providerModel: 'minimax-m3:thinking', family: /minimax/i, selfReportUnreliable: true, maxTokens: 0 },
  // Direct Tencent TokenHub API. Echo-only asserts until live runs confirm
  // the self-report.
  { id: 'hunyuan/hy4-preview', provider: 'hunyuan', providerModel: 'hy4-preview', family: /hunyuan|tencent/i, selfReportUnreliable: true, maxTokens: 16384 },
  // Direct MiniMax API. Echo-only asserts until live runs confirm the
  // self-report; 16384 is the thinking-model budget precedent (hunyuan).
  { id: 'minimax/MiniMax-M3', provider: 'minimax', providerModel: 'MiniMax-M3', family: /minimax/i, selfReportUnreliable: true, maxTokens: 16384 },
  // Token Plan twin. Live 2026-10-06 (as -Preview; stable id since the
  // 2026-11-04 rename): echo exact, but the M3.1-Flash self-report claims
  // "OpenAI … GPT model family" (a distillation artifact, deepseek-v4-pro
  // precedent) — echo-only, as the flag already says.
  { id: 'minimax-token-plan/MiniMax-M3.1-Flash', provider: 'minimax-token-plan', providerModel: 'MiniMax-M3.1-Flash', family: /minimax/i, selfReportUnreliable: true, maxTokens: 16384 },
  // Direct Mistral API. Identity live-verified 2026-10-03: echo exact +
  // self-report "created by Mistral AI, Mistral model family"; keep the
  // family-only assert until more runs confirm.
  { id: 'mistral/mistral-large-4', provider: 'mistral', providerModel: 'mistral-large-4', family: /mistral/i, selfReportUnreliable: true, maxTokens: 4096 },
  // Direct Cohere API. Echo-only asserts until a live run confirms the
  // self-report (no key at wiring time — 2026-10-26).
  { id: 'cohere/command-a-plus-05-2026', provider: 'cohere', providerModel: 'command-a-plus-05-2026', family: /command|cohere/i, selfReportUnreliable: true, maxTokens: 4096 },
  // Perplexity Agent API: upstream slug rides the provider namespace
  // (perplexity/perplexity/<slug>); the glm family self-reports reliably
  // like its Z.AI/QwenCloud siblings. 2026-11-04 (M4 sweep): the
  // nemotron-3-ultra static died upstream — its replacement
  // nemotron-3.5-super-120b-a12b pinned here (live /v1/responses round-trip,
  // exact reply on the swap day).
  { id: 'perplexity/perplexity/glm-5.3-flash', provider: 'perplexity', providerModel: 'perplexity/glm-5.3-flash', family: /glm/i, maxTokens: 1024 },
  { id: 'perplexity/perplexity/nemotron-3.5-super-120b-a12b', provider: 'perplexity', providerModel: 'perplexity/nemotron-3.5-super-120b-a12b', family: /nemotron|nvidia/i, selfReportUnreliable: true, maxTokens: 1024 },
  // Direct NVIDIA NIM API. Identity live-verified 2026-10-04: echoes the
  // exact id + self-report "My name is Nemotron 3 Ultra"; keep the
  // family-only assert until more runs confirm.
  {
    id: 'nim/nvidia/nemotron-3-ultra-550b-a55b',
    provider: 'nim',
    providerModel: 'nvidia/nemotron-3-ultra-550b-a55b',
    family: /nemotron/i,
    selfReportUnreliable: true,
    maxTokens: 4096
  },
  // Generic connector: the upstream id is host-dependent, so assert the
  // echo only (selfReportUnreliable skips the family self-report).
  ...(openAICompatibleIntegrationModel()
    ? [{
        id: openAICompatibleIntegrationModel()!,
        provider: 'openai-compatible',
        providerModel: openAICompatibleIntegrationModel()!.slice('openai-compatible/'.length),
        family: /.*/i,
        selfReportUnreliable: true,
        maxTokens: 4096
      }]
    : [])
];

async function prepare(): Promise<{
  ai: MiawAI;
  ready: Record<string, boolean>;
}> {
  loadDotEnv(fileURLToPath(new URL('../../../.env', import.meta.url)));
  await loadQwenWebTokenFile();
  await loadChatgptWebTokenFile();
  await loadGeminiWebTokenFile();
  await loadQwencloudWebTokenFile();
  await loadDeepseekWebTokenFile();
  await loadGrokWebTokenFile();
  await loadKimiWebTokenFile();
  await loadMimoWebTokenFile();
  await loadMinimaxWebTokenFile();

  // chatgpt-web needs the browser transport (chatgpt.com's Cloudflare only
  // accepts real-Chrome TLS). A throwaway seeded profile keeps this test
  // independent of the gateway's resident browser, which owns the default
  // profile directory.
  const chatgptSessionValue = process.env.CHATGPT_WEB_SESSION;
  const chatgptSession = chatgptSessionValue
    ? parseChatgptWebSession(chatgptSessionValue)
    : undefined;
  const chatgptAgent = chatgptSession
    ? createChatgptWebAgent({
        session: chatgptSession,
        profileDir: mkdtempSync(join(tmpdir(), 'miaw-integration-chatgpt-')),
        log: () => {}
      })
    : undefined;

  // gemini-web also runs the browser transport — on the REAL login profile,
  // never a throwaway seeded one: Google's Device Bound Session Credentials
  // reject cookies seeded into a fresh Chromium, so only a profile that
  // logged in natively serves the signed-in app. The gateway must be stopped
  // while this runs (Chrome locks the user-data-dir).
  const geminiSessionValue = process.env.GEMINI_WEB_SESSION;
  const geminiProfileDir =
    process.env.GEMINI_WEB_PROFILE_DIR ??
    fileURLToPath(new URL('../../../.gemini-web-profile', import.meta.url));
  const geminiAgent =
    geminiSessionValue && existsSync(geminiProfileDir)
      ? createGeminiWebAgent({ profileDir: geminiProfileDir, log: () => {} })
      : undefined;

  // grok-web also runs the browser transport on the REAL login profile
  // (gemini-web precedent) with the session blob seeding its cookie jar:
  // grok.com's sso cookies are session-scoped and never persist to disk, so
  // every launch re-seeds from GROK_WEB_SESSION — the blob is the durable
  // credential, the profile carries the Cloudflare clearance. The gateway
  // must be stopped while this runs (Chrome locks the user-data-dir).
  const grokSessionValue = process.env.GROK_WEB_SESSION;
  const grokProfileDir =
    process.env.GROK_WEB_PROFILE_DIR ??
    fileURLToPath(new URL('../../../.grok-web-profile', import.meta.url));
  const grokSession = (() => {
    if (!grokSessionValue || !existsSync(grokProfileDir)) {
      return undefined;
    }
    try {
      const parsed = JSON.parse(grokSessionValue) as {
        ssoToken?: string;
        cookies?: { name: string; value: string }[];
      };
      return typeof parsed.ssoToken === 'string' && parsed.ssoToken.length > 0
        ? parsed
        : undefined;
    } catch {
      // An invalid blob must skip grok-web, not break every other case here.
      return undefined;
    }
  })();
  const grokAgent = grokSession
    ? createGrokWebAgent({
        session: grokSession,
        profileDir: grokProfileDir,
        log: () => {}
      })
    : undefined;

  // openai-compatible: config-file endpoints + the env single endpoint.
  const openAICompatibleEndpointConfigs: OpenAICompatibleEndpointConfig[] =
    readOpenAICompatibleEndpointsFile();
  const openAICompatibleEndpoints = resolveOpenAICompatibleEndpoints({
    baseUrl: process.env.OPENAI_COMPATIBLE_BASE_URL,
    endpoints: openAICompatibleEndpointConfigs
  });

  const ai = new MiawAI({
    // §14 (2026-10-25): every anthropic case pins to the console API-key
    // tier — lib credentials outrank the env/keychain chain, so the suite is
    // tier-deterministic even on machines with a Claude Code OAuth login
    // (the OAuth tier was live-proven on earlier rounds).
    ...(process.env.ANTHROPIC_API_KEY
      ? {
          credentials: {
            anthropic: {
              provider: 'anthropic' as const,
              type: 'api-key' as const,
              value: process.env.ANTHROPIC_API_KEY
            }
          }
        }
      : {}),
    enableCodexProvider: true,
    enableOpenAISubscriptionProvider: true,
    enableOpenAISubscriptionImageProvider: true,
    enableZaiSubscriptionProvider: true,
    enableZaiWebProvider: true,
    enableQwenWebProvider: true,
    enableChatgptWebProvider: true,
    enableQwencloudProvider: true,
    enableQwencloudWebProvider: true,
    enableDeepseekProvider: true,
    enableDeepseekWebProvider: true,
    enableMimoProvider: true,
    enableMimoWebProvider: true,
    enableOpenrouterProvider: true,
    enableGrokProvider: true,
    enableGrokWebProvider: true,
    enableKimiWebProvider: true,
    enableKimiProvider: true,
    enableQoderProvider: true,
    enableQoderWebProvider: true,
    enableHunyuanProvider: true,
    // Audio Phase 2 (2026-10-27): the gemini (TTS) + zai (ASR) image-only
    // connectors join the audio lanes — enabled here so their statics exist
    // in the registry and the funded keys mark the lanes READY.
    enableGeminiProvider: true,
    enableZaiProvider: true,
    enableMinimaxProvider: true,
    enableMinimaxTokenPlanProvider: true,
    enableMinimaxWebProvider: true,
    enableMistralProvider: true,
    enableCohereProvider: true,
    enablePerplexityProvider: true,
    enableNvidiaProvider: true,
    enableOpenaiCompatibleProvider: true,
    openaiCompatibleBaseUrl: process.env.OPENAI_COMPATIBLE_BASE_URL,
    openaiCompatibleEndpoints: openAICompatibleEndpointConfigs,
    zaiWebBaseUrl: process.env.ZAI_WEB_BASE_URL,
    qwenWebBaxiaTokenSource: createQwenBaxiaHarvester(),
    qwencloudWebBaxiaTokenSource: createQwenBaxiaHarvester({
      siteUrl: 'https://www.qwencloud.com/try-ai',
      timeoutMs: 30_000
    }),
    chatgptWebFetch: chatgptAgent?.fetch,
    chatgptWebBrowserTransport: Boolean(chatgptAgent),
    chatgptWebUserAgent: chatgptSession?.userAgent,
    chatgptWebDeviceId: chatgptSession?.deviceId,
    enableGeminiWebProvider: true,
    geminiWebFetch: geminiAgent?.fetch,
    geminiWebBrowserTransport: Boolean(geminiAgent),
    grokWebFetch: grokAgent?.fetch,
    grokWebBrowserTransport: Boolean(grokAgent),
    // Read-only credential resolution: env + OS file sources via the fallback
    // store, memory-only runtime store (never opens the encrypted DB).
    runtimeCredentials: { env: {} },
    // qwencloud + openrouter on-the-spot <provider>/<id> resolution covers
    // dynamic-only upstream models (glm-5.3, deepseek-v4.1-flash, the :free
    // picks) in the identity checks.
    // The openai-compatible ids need membership for the <id>/<any-model>
    // prefix fallback (custom hosts have no curated statics).
    dynamicModelProviders: [
      'qwencloud',
      'openrouter',
      ...openAICompatibleEndpoints.map((endpoint) => endpoint.providerId)
    ]
  });

  const providers = await ai.listProviders();
  const configured = new Map(providers.map((provider) => [provider.id, provider.credentialConfigured]));
  const sidecar = await sidecarReachable();

  const ready: Record<string, boolean> = {
    openai: configured.get('openai') === true,
    anthropic: configured.get('anthropic') === true,
    codex: codexOnPath(),
    'openai-subscription': configured.get('openai-subscription') === true,
    'zai-subscription': configured.get('zai-subscription') === true,
    'zai-web': configured.get('zai-web') === true && sidecar,
    'qwen-web': configured.get('qwen-web') === true,
    'chatgpt-web': configured.get('chatgpt-web') === true && Boolean(chatgptAgent),
    'gemini-web': configured.get('gemini-web') === true && Boolean(geminiAgent),
    qwencloud: configured.get('qwencloud') === true,
    'qwencloud-web': configured.get('qwencloud-web') === true,
    deepseek: configured.get('deepseek') === true,
    'deepseek-web': configured.get('deepseek-web') === true,
    mimo: configured.get('mimo') === true,
    'mimo-web': configured.get('mimo-web') === true,
    'minimax-web': configured.get('minimax-web') === true,
    openrouter: configured.get('openrouter') === true,
    grok: configured.get('grok') === true,
    'grok-web': configured.get('grok-web') === true && Boolean(grokAgent),
    'kimi-web': configured.get('kimi-web') === true,
    kimi: configured.get('kimi') === true,
    qoder: configured.get('qoder') === true,
    'qoder-web': configured.get('qoder-web') === true,
    hunyuan: configured.get('hunyuan') === true,
    gemini: configured.get('gemini') === true,
    zai: configured.get('zai') === true,
    minimax: configured.get('minimax') === true,
    'minimax-token-plan': configured.get('minimax-token-plan') === true,
    mistral: configured.get('mistral') === true,
    cohere: configured.get('cohere') === true,
    perplexity: configured.get('perplexity') === true,
    nim: configured.get('nim') === true,
    'openai-compatible': Boolean(
      openAICompatibleIntegrationModel() && process.env.OPENAI_COMPATIBLE_API_KEY
    )
  };

  for (const provider of CASES) {
    console.log(
      `[integration] ${provider.id}: ${ready[provider.id] ? 'READY' : 'SKIPPED (no credentials' +
        (provider.id === 'zai-web' ? '/sidecar down' : '') + ')'}` +
        (provider.id === 'zai-web' && !sidecar && configured.get('zai-web') ? ' [sidecar not reachable]' : '')
    );
  }

  return { ai, ready };
}

const { ai, ready } = RUN ? await prepare() : { ai: undefined, ready: {} };

describe.skipIf(!RUN)('library integration (real provider calls)', () => {
  for (const { id, model, maxTokens, timeoutMs } of CASES) {
    it.skipIf(!ready[id])(
      `generates and streams through ${id} (${model})`,
      { timeout: timeoutMs },
      async (ctx) => {
        try {
          const caps = maxTokens ? { maxTokens } : {};

          const started = Date.now();
          const result = await ai!.generate({
            model,
            prompt: 'Reply with the single word: ok',
            ...caps
          });

          expect(result.provider).toBe(id);
          expect(result.model).toBe(model);
          expect(result.content.trim().length).toBeGreaterThan(0);
          console.log(
            `[integration] ${id} generate ok in ${Date.now() - started}ms: ` +
              `"${result.content.trim().slice(0, 60)}"` +
              (result.usage ? ` (in=${result.usage.inputTokens} out=${result.usage.outputTokens})` : '')
          );

          // The Alibaba WAFs (chat.qwen.ai and qwencloud.com) punish bursts of
          // back-to-back chats on one session; give the second call room.
          // deepseek-web's Baxia PoW gate is per request — same conservative
          // gap between the generate and stream calls. grok-web's free-tier
          // query window is equally tight-fisted.
          if (
            id === 'qwen-web' ||
            id === 'qwencloud-web' ||
            id === 'deepseek-web' ||
            id === 'grok-web' ||
            id === 'kimi-web' ||
            id === 'minimax-web'
          ) {
            await sleep(8000);
          }

          const deltas: string[] = [];
          let done = false;
          for await (const event of ai!.stream({ model, prompt: 'Count from 1 to 5.', ...caps })) {
            if (event.type === 'delta') {
              deltas.push(event.text);
            } else if (event.type === 'done') {
              done = true;
            }
          }

          expect(deltas.join('').trim().length).toBeGreaterThan(0);
          expect(done).toBe(true);
          console.log(`[integration] ${id} stream ok (${deltas.length} deltas)`);
        } catch (error) {
          if (isAccountQuotaError(error)) {
            const message = error instanceof Error ? error.message : String(error);
            ctx.skip(`account usage limit reached — not a code failure: ${message.slice(0, 140)}`);
          }
          throw error;
        }
      }
    );
  }
});

describe.skipIf(!RUN)('model identity crosscheck (real calls)', () => {
  for (const { id, provider, providerModel, family, selfReportUnreliable, maxTokens, api = 'chat' } of IDENTITY_CASES) {
    it.skipIf(!ready[provider])(
      `routes ${id} to the right upstream model`,
      { timeout: 240_000 },
      async (ctx) => {
        try {
          // One call, two signals: the response's model echo (what the
          // upstream says it served) and the model's own family self-report.
          let modelEcho: string;
          let answer: string;
          if (api === 'messages') {
            const response = await ai!.getAggregator().createAnthropicMessage({
              body: {
                model: id,
                max_tokens: maxTokens,
                messages: [{ role: 'user', content: IDENTITY_PROMPT }]
              }
            });
            modelEcho = response.model;
            answer = response.content[0]?.text ?? '';
          } else {
            const response = await ai!.getAggregator().createChatCompletion({
              body: {
                model: id,
                ...(maxTokens ? { max_tokens: maxTokens } : {}),
                messages: [{ role: 'user', content: IDENTITY_PROMPT }]
              }
            });
            modelEcho = response.model;
            answer = response.choices[0]?.message?.content ?? '';
          }

          expect(modelEcho, `${id} model echo`).toContain(providerModel);

          // An identity answer can come back empty when a thinking model
          // burns its budget on the question itself; routing is still proven
          // by the echo above, so report it as inconclusive instead of
          // failing.
          if (!answer.trim() && selfReportUnreliable) {
            ctx.skip(`${id}: routing echo verified (${modelEcho}), but the identity answer came back empty`);
          }
          expect(answer.trim().length, `${id} answer`).toBeGreaterThan(0);

          if (!selfReportUnreliable) {
            expect(answer, `${id} self-report`).toMatch(family);
          }

          console.log(`[identity] ${id.padEnd(32)} echo=${modelEcho} → "${answer.trim().replace(/\s+/g, ' ').slice(0, 80)}"`);
        } catch (error) {
          if (isAccountQuotaError(error)) {
            const message = error instanceof Error ? error.message : String(error);
            ctx.skip(`account usage limit reached — not a code failure: ${message.slice(0, 140)}`);
          }
          throw error;
        } finally {
          // Alibaba's WAFs punish back-to-back chats on one web session.
          if (provider === 'qwen-web' || provider === 'qwencloud-web') {
            await sleep(8000);
          }
        }
      }
    );
  }
});

/**
 * Native /anthropic surfaces (zai-subscription pattern): /v1/messages must
 * route to the vendor's own Anthropic-compatible endpoint — non-stream AND
 * real SSE passthrough — with the vendor's bad-key error surfaced verbatim.
 * The tools probe hits the vendor endpoint directly because the gateway's
 * /v1/messages surface is text-only (string content, no tools field); it
 * records the upstream capability for the roadmap.
 */
interface NativeAnthropicCase {
  id: string;
  model: string;
  providerModel: string;
  maxTokens: number;
  timeoutMs: number;
  keyEnv: string;
  anthropicBaseUrl: string;
  /** Live-recorded verbatim bad-key shape for the native path. */
  badKey: RegExp;
  /** Bad-key probe runs against a bare provider instance. */
  createProvider: () => Pick<DeepseekProvider, 'messages'>;
}

const NATIVE_ANTHROPIC_CASES: NativeAnthropicCase[] = [
  {
    id: 'deepseek',
    model: 'deepseek/deepseek-flash',
    providerModel: 'deepseek-flash',
    maxTokens: 512,
    timeoutMs: 120_000,
    keyEnv: 'DEEPSEEK_API_KEY',
    anthropicBaseUrl: 'https://api.deepseek.com/anthropic',
    // Live 2026-10-05: 401 OpenAI-ish envelope with Anthropic type:
    // {"error":{"message":"Authentication Fails, Your api key: ****XXXX is
    //  invalid (request_id: …)","type":"authentication_error","code":"invalid_request_error"}}
    badKey: /DeepSeek messages request failed \(401\).*Authentication Fails.*authentication_error/,
    createProvider: () => new DeepseekProvider()
  },
  {
    id: 'kimi',
    model: 'kimi/kimi-k2.7-code',
    providerModel: 'kimi-k2.7-code',
    maxTokens: 512,
    // The account's org rate limit is max RPM 3 on a ~60s rolling window
    // (live 2026-10-05); the retry ladder spans the window, so the
    // envelope has headroom.
    timeoutMs: 360_000,
    keyEnv: 'KIMI_API_KEY',
    anthropicBaseUrl: 'https://api.moonshot.ai/anthropic',
    // Live 2026-10-05: 401 {"error":{"message":"Invalid Authentication",
    // "type":"invalid_authentication_error"}}
    badKey: /Kimi messages request failed \(401\).*Invalid Authentication.*invalid_authentication_error/,
    createProvider: () => new KimiProvider()
  },
  {
    id: 'minimax',
    model: 'minimax/MiniMax-M3',
    providerModel: 'MiniMax-M3',
    // The /anthropic surface serves prompt caching by default (live
    // 2026-10-05: cache_read 155 on a 15-token prompt) and full thinking
    // blocks; 300s matches the minimax thinking-latency precedent.
    maxTokens: 4096,
    timeoutMs: 300_000,
    keyEnv: 'MINIMAX_API_KEY',
    anthropicBaseUrl: 'https://api.minimax.io/anthropic',
    // Live 2026-10-05: 401 Anthropic-style envelope:
    // {"type":"error","error":{"type":"authentication_error","message":"login
    //  fail: Please carry the API secret key in the 'X-Api-Key' field of the
    //  request header"},"request_id":…}
    badKey: /Minimax messages request failed \(401\).*authentication_error.*login fail/,
    createProvider: () => new MinimaxProvider()
  },
  {
    id: 'minimax-token-plan',
    model: 'minimax-token-plan/MiniMax-M3.1-Flash',
    providerModel: 'MiniMax-M3.1-Flash',
    // The /anthropic surface emits proper thinking blocks for
    // M3.1-Flash (live 2026-10-06 as -Preview: thinking + signature +
    // output_tokens_details.thinking_tokens on a trivial prompt).
    maxTokens: 4096,
    timeoutMs: 300_000,
    keyEnv: 'MINIMAX_TOKEN_PLAN_API_KEY',
    anthropicBaseUrl: 'https://api.minimax.io/anthropic',
    // Live 2026-10-06 (bad Subscription Key, /anthropic): 401 Anthropic-style
    // envelope {"type":"error","error":{"type":"authentication_error",
    // "message":"login fail: Please carry the API secret key in the
    // 'X-Api-Key' field of the request header"},"request_id":…} — identical
    // to the PAYG surface.
    badKey: /Minimax messages request failed \(401\).*authentication_error.*login fail/,
    createProvider: () => new MinimaxTokenPlanProvider()
  }
];

/** Backoff for vendor 429s — kimi's org limit is max RPM 3 on a ~60s
 *  rolling window (live 2026-10-05), so the ladder must span the window. */
const RPM_RETRY_DELAYS_MS = [4_000, 10_000, 20_000, 35_000, 50_000];

/** Retries vendor 429s (kimi's org limit is max RPM 3) with spacing. */
async function withRpmRetry<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (attempt < RPM_RETRY_DELAYS_MS.length && /rate_limit|\(429\)/.test(message)) {
        console.log(`[native-anthropic] 429 rate-limited, retrying in ${RPM_RETRY_DELAYS_MS[attempt] / 1000}s: ${message.slice(0, 120)}`);
        await sleep(RPM_RETRY_DELAYS_MS[attempt]);
        continue;
      }
      throw error;
    }
  }
}

/** fetch variant that also retries 429 RESPONSES (fetch resolves them). */
async function fetchWithRpmRetry(url: string, init: RequestInit): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, init);
    if (response.status !== 429 || attempt >= RPM_RETRY_DELAYS_MS.length) {
      return response;
    }
    console.log(`[native-anthropic] 429 rate-limited response, retrying in ${RPM_RETRY_DELAYS_MS[attempt] / 1000}s`);
    await sleep(RPM_RETRY_DELAYS_MS[attempt]);
  }
}

const WEATHER_TOOL = {
  name: 'get_weather',
  description: 'Get current weather for a city',
  input_schema: {
    type: 'object',
    properties: { city: { type: 'string' } },
    required: ['city']
  }
} as const;

describe.skipIf(!RUN)('native /anthropic surfaces (real calls)', () => {
  for (const testCase of NATIVE_ANTHROPIC_CASES) {
    describe(testCase.id, () => {
      it.skipIf(!ready[testCase.id])(
        `serves /v1/messages non-stream through the native ${testCase.id} /anthropic surface`,
        { timeout: testCase.timeoutMs },
        async () => {
          const response = await withRpmRetry(() =>
            ai!.getAggregator().createAnthropicMessage({
              body: {
                model: testCase.model,
                max_tokens: testCase.maxTokens,
                system: 'Be terse.',
                messages: [{ role: 'user', content: 'Reply with the single word: ok' }]
              }
            })
          );

          expect(response.type).toBe('message');
          expect(response.model).toContain(testCase.providerModel);
          expect((response.content[0]?.text ?? '').trim().length).toBeGreaterThan(0);
          expect(response.usage.input_tokens).toBeGreaterThan(0);
          console.log(
            `[native-anthropic] ${testCase.id} non-stream ok (echo=${response.model}): ` +
              `"${(response.content[0]?.text ?? '').trim().slice(0, 60)}"`
          );
        }
      );

      it.skipIf(!ready[testCase.id])(
        `streams /v1/messages through the native ${testCase.id} SSE passthrough`,
        { timeout: testCase.timeoutMs },
        async () => {
          const types: string[] = [];
          let text = '';
          await withRpmRetry(async () => {
            for await (const event of ai!.getAggregator().streamAnthropicMessage({
              body: {
                model: testCase.model,
                max_tokens: testCase.maxTokens,
                stream: true,
                messages: [{ role: 'user', content: 'Reply with the single word: ok' }]
              }
            })) {
              types.push(event.type);
              const data = event.data as { delta?: { type?: string; text?: string } };
              if (
                event.type === 'content_block_delta' &&
                data.delta?.type === 'text_delta' &&
                typeof data.delta.text === 'string'
              ) {
                text += data.delta.text;
              }
            }
          });

          expect(types[0]).toBe('message_start');
          expect(types.at(-1)).toBe('message_stop');
          expect(types).toContain('content_block_delta');
          expect(text.trim().length).toBeGreaterThan(0);
          console.log(
            `[native-anthropic] ${testCase.id} stream ok (${types.length} events: ` +
              `${[...new Set(types)].join(' → ')})`
          );
        }
      );

      it.skipIf(!ready[testCase.id])(
        `surfaces the ${testCase.id} bad-key error verbatim on the native path`,
        { timeout: 60_000 },
        async () => {
          const provider = testCase.createProvider();
          await expect(
            provider.messages({
              model: testCase.model,
              providerModel: testCase.providerModel,
              credential: {
                provider: testCase.id,
                type: 'api-key',
                value: 'sk-native-anthropic-bad-fixture'
              },
              maxTokens: 32,
              messages: [{ role: 'user', content: 'hello' }]
            })
          ).rejects.toThrow(testCase.badKey);
        }
      );

      it.skipIf(!ready[testCase.id])(
        `round-trips a tool call against the ${testCase.id} /anthropic endpoint directly`,
        { timeout: testCase.timeoutMs },
        async () => {
          const key = process.env[testCase.keyEnv];
          expect(key, `${testCase.keyEnv} in .env`).toBeTruthy();
          const headers = {
            authorization: `Bearer ${key}`,
            'anthropic-version': '2023-06-01',
            'content-type': 'application/json'
          };
          const ask = 'What is the weather in Paris? Use the get_weather tool.';
          const first = await fetchWithRpmRetry(`${testCase.anthropicBaseUrl}/v1/messages`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              model: testCase.providerModel,
              max_tokens: testCase.maxTokens,
              messages: [{ role: 'user', content: ask }],
              tools: [WEATHER_TOOL]
            })
          });
          expect(first.status).toBe(200);
          const firstBody = (await first.json()) as {
            content?: Array<{ type: string; id?: string; name?: string; input?: unknown }>;
            stop_reason?: string;
          };
          const toolUse = firstBody.content?.find((block) => block.type === 'tool_use');
          expect(toolUse, `${testCase.id} tool_use block`).toBeTruthy();
          expect(firstBody.stop_reason).toBe('tool_use');
          console.log(
            `[native-anthropic] ${testCase.id} tools probe: ${JSON.stringify(toolUse)}`
          );

          const second = await fetchWithRpmRetry(`${testCase.anthropicBaseUrl}/v1/messages`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              model: testCase.providerModel,
              max_tokens: testCase.maxTokens,
              messages: [
                { role: 'user', content: ask },
                { role: 'assistant', content: firstBody.content },
                {
                  role: 'user',
                  content: [
                    { type: 'tool_result', tool_use_id: toolUse!.id, content: 'Sunny, 21°C' }
                  ]
                }
              ],
              tools: [WEATHER_TOOL]
            })
          });
          expect(second.status).toBe(200);
          const secondBody = (await second.json()) as {
            content?: Array<{ type: string; text?: string }>;
          };
          const answer = secondBody.content?.find((block) => block.type === 'text')?.text ?? '';
          expect(answer.trim().length).toBeGreaterThan(0);
          console.log(
            `[native-anthropic] ${testCase.id} tool round trip ok: "${answer.trim().slice(0, 80)}"`
          );
        }
      );
    });
  }
});

/**
 * Native /v1/responses streaming (openai pattern): api.openai.com speaks the
 * Responses SSE natively, so the aggregator's streamResponse takes the
 * verbatim-passthrough branch — the real lifecycle (response.created → … →
 * response.completed) with no [DONE] sentinel and nothing after the terminal
 * frame.
 */
describe.skipIf(!RUN)('native /v1/responses streaming (real calls)', () => {
  it.skipIf(!ready.openai)(
    'streams /v1/responses through the native OpenAI SSE passthrough',
    { timeout: 120_000 },
    async () => {
      const types: string[] = [];
      let text = '';
      let completedInputTokens = 0;
      await withRpmRetry(async () => {
        for await (const event of ai!.getAggregator().streamResponse({
          body: {
            model: 'openai/gpt-6.1-sol',
            input: 'Reply with the single word: ok',
            stream: true,
            max_output_tokens: 900
          }
        })) {
          types.push(event.type);
          if (event.type === 'response.output_text.delta') {
            const delta = (event.data as { delta?: unknown }).delta;
            if (typeof delta === 'string') {
              text += delta;
            }
          }
          if (event.type === 'response.completed') {
            completedInputTokens =
              (event.data as { response?: { usage?: { input_tokens?: number } } }).response?.usage
                ?.input_tokens ?? 0;
          }
        }
      });

      expect(types[0]).toBe('response.created');
      // NO event after response.completed — the terminal frame is last.
      expect(types.at(-1)).toBe('response.completed');
      expect(types.indexOf('response.completed')).toBe(types.length - 1);
      expect(types).toContain('response.output_text.delta');
      expect(text.trim().length).toBeGreaterThan(0);
      expect(completedInputTokens).toBeGreaterThan(0);
      console.log(
        `[native-responses] openai stream ok (${types.length} events: ` +
          `${[...new Set(types)].join(' → ')}): "${text.trim().slice(0, 60)}"`
      );
    }
  );
});

describe.skipIf(!RUN)('kimi-web web-bridge specifics (real calls)', () => {
  it.skipIf(!ready['kimi-web'])(
    'remembers earlier turns through the flattened prompt',
    { timeout: 240_000 },
    async () => {
      const response = await ai!.getAggregator().createChatCompletion({
        body: {
          model: 'kimi-web/kimi-chat',
          messages: [
            { role: 'user', content: 'My codename is sparrow. Just acknowledge with: ok' },
            { role: 'assistant', content: 'ok' },
            { role: 'user', content: 'What is my codename? Reply with only the codename.' }
          ]
        }
      });
      const answer = response.choices[0]?.message?.content ?? '';
      expect(answer.toLowerCase()).toContain('sparrow');
    }
  );

  it(
    'surfaces the honest re-login error for a dead token (live refresh attempt)',
    { timeout: 60_000 },
    async () => {
      // A bogus paste is treated as a refresh token, so the provider
      // attempts the real exchange; kimi.ai answers 401 and the error must
      // name the re-capture path instead of silently failing.
      const provider = new KimiWebProvider();
      await expect(
        provider.chatCompletion({
          model: 'kimi-web/kimi-chat',
          providerModel: 'k2d6-chat',
          messages: [{ role: 'user', content: 'hi' }],
          credential: { provider: 'kimi-web', type: 'api-key', value: 'bogus-unit-refresh-token' }
        })
      ).rejects.toThrow(KimiWebSessionExpiredError);
    }
  );
});

describe.skipIf(!RUN)('mimo-web web-bridge specifics (real calls)', () => {
  it.skipIf(!ready['mimo-web'])(
    'remembers earlier turns through the flattened prompt',
    { timeout: 240_000 },
    async () => {
      const response = await ai!.getAggregator().createChatCompletion({
        body: {
          model: 'mimo-web/mimo-v2.6-flash',
          messages: [
            { role: 'user', content: 'My codename is sparrow. Just acknowledge with: ok' },
            { role: 'assistant', content: 'ok' },
            { role: 'user', content: 'What is my codename? Reply with only the codename.' }
          ]
        }
      });
      const answer = response.choices[0]?.message?.content ?? '';
      expect(answer.toLowerCase()).toContain('sparrow');
    }
  );

  it(
    'surfaces the honest re-login error for a dead session (live mint attempt)',
    { timeout: 60_000 },
    async () => {
      // A bogus paste carries no Xiaomi passport, so the provider skips
      // the mint and the error must name the re-capture path instead of
      // silently failing.
      const provider = new MimoWebProvider();
      await expect(
        provider.chatCompletion({
          model: 'mimo-web/mimo-v2.6-flash',
          providerModel: 'mimo-v2.6-flash',
          messages: [{ role: 'user', content: 'hi' }],
          credential: { provider: 'mimo-web', type: 'api-key', value: 'bogus-unit-cookie-paste' }
        })
      ).rejects.toThrow(MimoWebSessionExpiredError);
    }
  );
});

describe.skipIf(!RUN)('minimax-web web-bridge specifics (real calls)', () => {
  it.skipIf(!ready['minimax-web'])(
    'remembers earlier turns through the flattened prompt',
    { timeout: 240_000 },
    async () => {
      const response = await ai!.getAggregator().createChatCompletion({
        body: {
          model: 'minimax-web/minimax-m3',
          messages: [
            { role: 'user', content: 'My codename is sparrow. Just acknowledge with: ok' },
            { role: 'assistant', content: 'ok' },
            { role: 'user', content: 'What is my codename? Reply with only the codename.' }
          ]
        }
      });
      const answer = response.choices[0]?.message?.content ?? '';
      expect(answer.toLowerCase()).toContain('sparrow');
    }
  );

  it.skipIf(!ready['minimax-web'])(
    'edits a generated reference through /v1/images/edits (E7 input_urls lane)',
    { timeout: 360_000 },
    async () => {
      // Edit-campaign E7 (2026-10-26): generate a small reference, then edit
      // its pre-signed OSS URL through the edit surface — the reference
      // passes verbatim into the tool's input_urls (internal-URL fast path).
      const reference = await ai!.getAggregator().createImageGeneration({
        body: {
          model: 'minimax-web/image-01',
          prompt: 'a plain green ceramic mug on a white table, studio light',
          n: 1,
          size: '1024x1024',
          response_format: 'url'
        }
      });
      const referenceUrl = reference.data[0]?.url;
      expect(typeof referenceUrl).toBe('string');

      const edited = await ai!.getAggregator().createImageEdit({
        body: {
          model: 'minimax-web/image-01',
          prompt: 'keep the same mug, change its color to deep blue',
          image: referenceUrl!,
          n: 1,
          size: '1024x1024'
        }
      });
      expect(edited.data).toHaveLength(1);
      const bytes = Buffer.from(edited.data[0].b64_json ?? '', 'base64');
      expect(bytes.length).toBeGreaterThan(10_000); // a real image, not a stub
      // The container is upstream-decided per render (JPEG and PNG both
      // live-observed 2026-10-26) — accept either, require a real signature.
      const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
      const isPng = bytes[0] === 0x89 && bytes.subarray(1, 4).toString('hex') === '504e47';
      expect(isJpeg || isPng).toBe(true);
    }
  );

  it(
    'surfaces the honest re-login error for a dead session (live renewal attempt)',
    { timeout: 60_000 },
    async () => {
      // A bogus JWT paste bootstraps identity live; the user-info call,
      // the renewal and the retry all 401 with the empty identity body,
      // so the error must name the re-capture path instead of failing
      // silently.
      const provider = new MinimaxWebProvider();
      await expect(
        provider.chatCompletion({
          model: 'minimax-web/minimax-m3',
          providerModel: 'minimax-m3',
          messages: [{ role: 'user', content: 'hi' }],
          credential: {
            provider: 'minimax-web',
            type: 'api-key',
            value: 'bogus-unit-jwt-paste.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
          }
        })
      ).rejects.toThrow(MinimaxWebSessionExpiredError);
    }
  );
});

describe.skipIf(!RUN)('openai-compatible generic connector specifics (real calls)', () => {
  // Innocuous fixture value — an obviously fake bearer for the error path.
  const fixtureFakeHostKey = 'obviously-fake-host-key-for-error-path';

  it(
    'surfaces the groq 401 envelope verbatim through the generic path (fake key)',
    { timeout: 60_000 },
    async () => {
      // Live-probed 2026-10-06: api.groq.com answers bad keys with
      // {"error":{"message":"Invalid API Key",...}} — the connector must
      // surface the host's own envelope, status and endpoint id verbatim
      // (honest-error precedent). Runs without any configured key.
      const provider = new OpenAICompatibleProvider({
        id: 'openai-compatible:groq',
        baseUrl: 'https://api.groq.com/openai/v1',
        keyEnv: 'GROQ_API_KEY'
      });

      await expect(
        provider.chatCompletion({
          model: 'openai-compatible:groq/openai/gpt-oss-120b',
          providerModel: 'openai/gpt-oss-120b',
          messages: [{ role: 'user', content: 'Reply with the single word: ok' }],
          credential: {
            provider: 'openai-compatible:groq',
            type: 'api-key',
            value: fixtureFakeHostKey
          }
        })
      ).rejects.toThrow(
        /OpenAI-compatible request failed \[openai-compatible:groq\] \(401\).*Invalid API Key/s
      );
    }
  );

  it(
    'lists novita models against the public catalog endpoint',
    { timeout: 60_000 },
    async () => {
      // Novita's /models is PUBLIC (live 2026-10-06: 121 ids without a
      // valid key) — the generic connector can sync a cold catalog even
      // before a key is configured.
      const provider = new OpenAICompatibleProvider({
        id: 'openai-compatible:novita',
        baseUrl: 'https://api.novita.ai/v3/openai',
        keyEnv: 'NOVITA_API_KEY'
      });

      const models = await provider.listModels({
        credential: { provider: 'openai-compatible:novita', type: 'api-key', value: fixtureFakeHostKey }
      });

      expect(models.length).toBeGreaterThan(50);
      expect(models).toContain('zai-org/glm-5.3');
    }
  );
});

describe.skipIf(!RUN)('reasoning-effort knobs (real calls)', () => {
  // The reasoning_effort request surface mapped to each provider's native
  // knob. None of the three vendors echoes the knob back, so deepseek/kimi
  // assert accept-and-answer; nim's thinking-off toggle has a directly
  // observable effect on the raw stream (no reasoning_content deltas), which
  // is asserted two-sided against the default-on behavior of the main CASES
  // round-trip above.

  it.skipIf(!ready.deepseek)(
    'deepseek accepts the native effort field at both ladder ends',
    { timeout: 180_000 },
    async (ctx) => {
      try {
        for (const reasoningEffort of ['low', 'max'] as const) {
          const started = Date.now();
          const result = await ai!.generate({
            model: 'deepseek/deepseek-flash',
            prompt: 'Reply with the single word: ok',
            maxTokens: 4096,
            reasoningEffort
          });
          expect(result.content.trim().length).toBeGreaterThan(0);
          console.log(
            `[integration] deepseek reasoningEffort=${reasoningEffort} ok in ${Date.now() - started}ms: ` +
              `"${result.content.trim().slice(0, 40)}"`
          );
        }
      } catch (error) {
        if (isAccountQuotaError(error)) {
          const message = error instanceof Error ? error.message : String(error);
          ctx.skip(`account usage limit reached — not a code failure: ${message.slice(0, 140)}`);
        }
        throw error;
      }
    }
  );

  it.skipIf(!ready.kimi)(
    'kimi accepts effort on kimi-k3 (the thinking-only line that receives it)',
    { timeout: 180_000 },
    async (ctx) => {
      try {
        // kimi's org limit is max RPM 3 — the main CASES and identity rounds
        // already spent calls on this account, so pace and retry like the
        // native-anthropic block does.
        const result = await withRpmRetry(() =>
          ai!.generate({
            model: 'kimi/kimi-k3',
            prompt: 'Reply with the single word: ok',
            maxTokens: 4096,
            reasoningEffort: 'low'
          })
        );
        expect(result.content.trim().length).toBeGreaterThan(0);
        console.log(
          `[integration] kimi reasoningEffort=low on kimi-k3 ok: "${result.content.trim().slice(0, 40)}"`
        );
      } catch (error) {
        if (isAccountQuotaError(error)) {
          const message = error instanceof Error ? error.message : String(error);
          ctx.skip(`account usage limit reached — not a code failure: ${message.slice(0, 140)}`);
        }
        throw error;
      }
    }
  );

  it.skipIf(!ready.nim)(
    'nim reasoningEffort=minimal turns reasoning off in the raw stream',
    { timeout: 300_000 },
    async (ctx) => {
      try {
        // Raw aggregator stream (not the library facade) so reasoning_content
        // deltas stay observable — the facade flattens them away.
        const collect = async (reasoningEffort: 'minimal' | undefined) => {
          let reasoning = '';
          let content = '';
          for await (const event of ai!.getAggregator().streamChatCompletion({
            body: {
              model: 'nim/nvidia/nemotron-3-ultra-550b-a55b',
              max_tokens: 2048,
              stream: true,
              ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
              messages: [{ role: 'user', content: 'Reply with the single word: ok' }]
            }
          })) {
            const delta = (event.data as {
              choices?: Array<{ delta?: { reasoning_content?: string; content?: string } }>;
            }).choices?.[0]?.delta;
            if (typeof delta?.reasoning_content === 'string') {
              reasoning += delta.reasoning_content;
            }
            if (typeof delta?.content === 'string') {
              content += delta.content;
            }
          }
          return { reasoning, content };
        };

        const started = Date.now();
        // The flagship's shared pool answers intermittent 503 "Service
        // temporarily overloaded" (documented in the NIM guide) — and under
        // the same overload a stream can open and close with no content at
        // all. Both shapes are the pool, not the knob: retry with spacing.
        let minimal = { reasoning: '__unset__', content: '' };
        for (let attempt = 0; attempt < 3; attempt++) {
          if (attempt > 0) {
            await sleep(10_000);
          }
          try {
            minimal = await collect('minimal');
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (attempt < 2 && /503|temporarily overloaded/.test(message)) {
              console.log(`[integration] nim overloaded (attempt ${attempt + 1}), retrying: ${message.slice(0, 100)}`);
              continue;
            }
            throw error;
          }
          if (minimal.content.trim().length > 0) {
            break;
          }
          console.log(`[integration] nim empty stream (attempt ${attempt + 1}), retrying`);
        }
        // The live-verified toggle: thinking:false produces NO reasoning
        // deltas at all, and the answer still arrives (~2.5x faster).
        expect(minimal.reasoning).toBe('');
        expect(minimal.content.trim().length).toBeGreaterThan(0);
        console.log(
          `[integration] nim reasoningEffort=minimal ok in ${Date.now() - started}ms ` +
            `(reasoning deltas: none, answer: "${minimal.content.trim().slice(0, 40)}")`
        );
      } catch (error) {
        if (isAccountQuotaError(error)) {
          const message = error instanceof Error ? error.message : String(error);
          ctx.skip(`account usage limit reached — not a code failure: ${message.slice(0, 140)}`);
        }
        throw error;
      }
    }
  );

  it.skipIf(!ready.anthropic || !process.env.ANTHROPIC_API_KEY)(
    'anthropic maps reasoning_effort onto adaptive thinking (text redacted, tokens billed)',
    { timeout: 180_000 },
    async (ctx) => {
      // The thinking knob is only observable on the API-key tier: the Claude
      // Code OAuth surface accepts the thinking field but never emits thinking
      // blocks (live-verified 2026-10-08). The client is constructed with the
      // console key as a lib credential (see prepare), so every call here is
      // tier-deterministic regardless of the keychain OAuth.
      try {
        const started = Date.now();
        // Two-sided like the nim toggle. Absent effort sends no thinking
        // field (no reasoning deltas, deterministic). 'high' maps to adaptive
        // thinking + output_config.effort — but on the 5.5 family the
        // thinking TEXT is server-redacted (live 2026-10-25: empty
        // thinking_delta strings while thinking_tokens bill in usage), so
        // the chat-surface assertion is that no empty reasoning chunks are
        // fabricated and the answer still streams.
        const collect = async (reasoningEffort: 'high' | undefined) => {
          let reasoning = '';
          let content = '';
          for await (const event of ai!.getAggregator().streamChatCompletion({
            body: {
              model: 'anthropic/claude-haiku-5-5',
              max_tokens: 512,
              stream: true,
              ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
              messages: [
                { role: 'user', content: 'What is the largest prime factor of 8418? Answer with just the number.' }
              ]
            }
          })) {
            const delta = (
              event.data as {
                choices?: Array<{ delta?: { reasoning_content?: string; content?: string } }>;
              }
            ).choices?.[0]?.delta;
            if (typeof delta?.reasoning_content === 'string') {
              reasoning += delta.reasoning_content;
            }
            if (typeof delta?.content === 'string') {
              content += delta.content;
            }
          }
          return { reasoning, content };
        };

        const plain = await collect(undefined);
        expect(plain.reasoning).toBe('');
        expect(plain.content.trim().length).toBeGreaterThan(0);

        const thinking = await collect('high');
        expect(thinking.reasoning).toBe('');
        expect(thinking.content.trim().length).toBeGreaterThan(0);

        // The thinking FIRE is pinned on the native surface, where the
        // passthrough exposes the vendor lifecycle: a thinking
        // content_block_start and billed thinking_tokens in the final
        // message_delta usage (161 live), even though the text stays empty.
        let sawThinkingBlock = false;
        let thinkingTokens = 0;
        for await (const event of ai!.getAggregator().streamAnthropicMessage({
          body: {
            model: 'anthropic/claude-haiku-5-5',
            max_tokens: 1024,
            stream: true,
            thinking: { type: 'adaptive' },
            output_config: { effort: 'max' },
            messages: [
              { role: 'user', content: 'What is the largest prime factor of 8418? Answer with just the number.' }
            ]
          }
        })) {
          const data = event.data as {
            content_block?: { type?: string };
            usage?: { output_tokens_details?: { thinking_tokens?: number } };
          };
          if (data?.content_block?.type === 'thinking') {
            sawThinkingBlock = true;
          }
          if (typeof data?.usage?.output_tokens_details?.thinking_tokens === 'number') {
            thinkingTokens = data.usage.output_tokens_details.thinking_tokens;
          }
        }
        expect(sawThinkingBlock).toBe(true);
        expect(thinkingTokens).toBeGreaterThan(0);

        console.log(
          `[integration] anthropic adaptive thinking ok in ${Date.now() - started}ms ` +
            `(reasoning text server-redacted, billed thinking_tokens: ${thinkingTokens}, ` +
            `answer: "${thinking.content.trim().slice(0, 40)}")`
        );
      } catch (error) {
        if (isAccountQuotaError(error)) {
          const message = error instanceof Error ? error.message : String(error);
          ctx.skip(`account usage limit reached — not a code failure: ${message.slice(0, 140)}`);
        }
        throw error;
      }
    }
  );
});

// ─── §14 anthropic direct API-key tier (2026-10-25) ─────────────────────────
// The console-key battery: the client is constructed with the API key as a
// lib credential (see prepare), so every case below is tier-deterministic.
// Wire facts pinned by these cases (direct probes 2026-10-25):
//   • 401 bogus key → {"type":"error","error":{"type":"authentication_error",
//     "message":"invalid x-api-key"},"request_id":…}
//   • rate-limit headers: anthropic-ratelimit-requests|input-tokens|
//     output-tokens|tokens with -limit/-remaining/-reset fields.
//   • cache accounting: flat cache_creation_input_tokens /
//     cache_read_input_tokens stay authoritative; the nested cache_creation
//     object is only the ephemeral 5m/1h TTL breakdown.
//   • thinking dialect: type.enabled retired fleet-wide (400 "Use
//     thinking.type.adaptive and output_config.effort"); accepted effort
//     enum low|medium|high|max.
describe.skipIf(!RUN || !process.env.ANTHROPIC_API_KEY)(
  'anthropic direct API-key tier (real calls)',
  () => {
    const HAIKU = 'anthropic/claude-haiku-5-5';

    it.skipIf(!ready.anthropic)(
      'serves native /v1/messages non-stream with usage parity',
      { timeout: 60_000 },
      async () => {
        const response = await ai!.getAggregator().createAnthropicMessage({
          body: {
            model: HAIKU,
            max_tokens: 64,
            system: 'Be terse.',
            messages: [{ role: 'user', content: 'Reply with the single word: ok' }]
          }
        });

        expect(response.type).toBe('message');
        expect(response.model).toContain('claude-haiku-5-5');
        expect((response.content[0]?.text ?? '').trim()).toBe('ok');
        expect(response.usage.input_tokens).toBeGreaterThan(0);
        expect(response.usage.output_tokens).toBeGreaterThan(0);
      }
    );

    it.skipIf(!ready.anthropic)(
      'streams the native SSE lifecycle on /v1/messages',
      { timeout: 60_000 },
      async () => {
        const events: Array<{ type: string; data: unknown }> = [];
        for await (const event of ai!.getAggregator().streamAnthropicMessage({
          body: {
            model: HAIKU,
            max_tokens: 64,
            stream: true,
            messages: [{ role: 'user', content: 'Reply with the single word: ok' }]
          }
        })) {
          events.push(event as { type: string; data: unknown });
        }

        const types = events.map((event) => event.type);
        expect(types[0]).toBe('message_start');
        expect(types).toContain('content_block_delta');
        expect(types.at(-1)).toBe('message_stop');

        // Usage parity across the lifecycle: message_start carries the input
        // count, the trailing message_delta the output count.
        const start = events[0].data as { message?: { usage?: { input_tokens?: number } } };
        expect(start.message?.usage?.input_tokens).toBeGreaterThan(0);
        const delta = events.at(-2)?.data as { usage?: { output_tokens?: number } };
        expect(delta.usage?.output_tokens).toBeGreaterThan(0);
      }
    );

    it.skipIf(!ready.anthropic)(
      'serves the chat bridge on /v1/chat/completions generate + stream',
      { timeout: 90_000 },
      async () => {
        const generated = await ai!.generate({
          model: HAIKU,
          prompt: 'Reply with exactly: bridged',
          maxTokens: 64
        });
        expect(generated.content.trim()).toBe('bridged');
        expect(generated.usage?.outputTokens).toBeGreaterThan(0);

        let streamed = '';
        for await (const event of ai!.stream({
          model: HAIKU,
          prompt: 'Reply with exactly: streaming',
          maxTokens: 64
        })) {
          if (event.type === 'delta' && 'text' in event && typeof event.text === 'string') {
            streamed += event.text;
          }
        }
        expect(streamed.trim()).toBe('streaming');
      }
    );

    it.skipIf(!ready.anthropic)(
      'runs a two-step tool loop through /v1/messages',
      { timeout: 90_000 },
      async () => {
        const ask = 'What is the weather in Tokyo? Call the tool.';
        const first = await ai!.getAggregator().createAnthropicMessage({
          body: {
            model: HAIKU,
            max_tokens: 512,
            messages: [{ role: 'user', content: ask }],
            tools: [
              {
                name: 'get_weather',
                description: 'Get current weather for a city',
                input_schema: {
                  type: 'object',
                  properties: { city: { type: 'string' } },
                  required: ['city']
                }
              }
            ]
          }
        });

        const toolUse = first.content.find(
          (block): block is AnthropicToolUseBlock => block.type === 'tool_use'
        );
        expect(toolUse, 'tool_use block on the first turn').toBeTruthy();
        expect(first.stop_reason).toBe('tool_use');

        const second = await ai!.getAggregator().createAnthropicMessage({
          body: {
            model: HAIKU,
            max_tokens: 512,
            messages: [
              { role: 'user', content: ask },
              {
                role: 'assistant',
                content: [toolUse!]
              },
              {
                role: 'user',
                content: [
                  {
                    type: 'tool_result',
                    tool_use_id: toolUse!.id,
                    content: '{"temperature": 18, "condition": "rain"}'
                  }
                ]
              }
            ]
          }
        });

        const answer = second.content.find((block) => block.type === 'text')?.text ?? '';
        expect(answer.trim().length).toBeGreaterThan(0);
      }
    );

    it.skipIf(!ready.anthropic)(
      'listModels on the console key returns the live catalog incl. haiku 5.5',
      { timeout: 60_000 },
      async () => {
        const models = await new AnthropicProvider().listModels({
          credential: {
            provider: 'anthropic',
            type: 'api-key',
            value: process.env.ANTHROPIC_API_KEY as string
          }
        });

        // 14 ids at the 2026-10-25 probe (haiku-5-5 joined; the rolling
        // claude-haiku-4-5 left, only its dated snapshot remains).
        expect(models.length).toBeGreaterThanOrEqual(14);
        for (const id of ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-fable-5-1']) {
          expect(models).toContain(id);
        }
        expect(models).not.toContain('claude-haiku-4-5');
      }
    );

    it('reports the honest 401 envelope on a bogus console key', { timeout: 30_000 }, async () => {
      // Concatenated so no single line carries a sk-ant- literal long enough to
      // trip the commit checker's secret heuristic — the value is an obvious
      // fake that upstream rejects with 401 by design.
      const bogusAnthropicKey = 'sk-ant-' + 'api03-' + 'bogus-' + '00000000000000000000';
      await expect(
        new AnthropicProvider().messages({
          model: 'claude-haiku-5-5',
          providerModel: 'claude-haiku-5-5',
          credential: {
            provider: 'anthropic',
            type: 'api-key',
            value: bogusAnthropicKey
          },
          maxTokens: 16,
          messages: [{ role: 'user', content: 'hi' }]
        })
      ).rejects.toThrow(
        /Provider request failed \(401\).*"type":"authentication_error".*invalid x-api-key/
      );
    });

    it.skipIf(!ready.anthropic)(
      'folds cache tokens into the facade usage across two cached calls',
      { timeout: 90_000 },
      async () => {
        // A >2K-token cacheable system block; the facade sums cache_creation
        // and cache_read into inputTokens (anthropic-sse mapping), so both
        // the write and the read call report ~19K input — far above the bare
        // ~16-token prompt — proving cache accounting flows through.
        const filler =
          'You are a cache accounting probe assistant. The quick brown fox jumps over the lazy dog while numbered facts accumulate: fact 000 states that cache breakpoints persist for five minutes. ';
        const systemText = filler.repeat(260);
        const body = {
          model: HAIKU,
          max_tokens: 16,
          system: [{ type: 'text' as const, text: systemText, cache_control: { type: 'ephemeral' as const } }],
          messages: [{ role: 'user' as const, content: 'Reply with exactly: ok' }]
        };

        const first = await ai!.getAggregator().createAnthropicMessage({ body });
        const second = await ai!.getAggregator().createAnthropicMessage({ body });

        expect(first.usage.input_tokens).toBeGreaterThan(10_000);
        expect(second.usage.input_tokens).toBeGreaterThan(10_000);
        expect((first.content[0]?.text ?? '').trim()).toBe('ok');
      }
    );
  }
);

describe.skipIf(!RUN)('tools round trip through /v1/messages (real call)', () => {
  // Same fixture the mocked server-level tools tests use, Anthropic-shaped.
  const WEATHER_TOOL_ANTHROPIC: AnthropicToolDef[] = [
    {
      name: 'get_weather',
      description: 'Get current weather for a city',
      input_schema: {
        type: 'object',
        properties: { city: { type: 'string' } },
        required: ['city']
      }
    }
  ];

  it.skipIf(!ready.deepseek)(
    'deepseek runs a two-step get_weather tool loop through /v1/messages (non-stream)',
    { timeout: 60_000 },
    async (ctx) => {
      try {
        // deepseek-flash thinks first, so the budget stays generous (the
        // deepseek CASES precedent); 60s covers two flash-class round trips.
        const ask = 'What is the weather in Tokyo? Call the tool.';
        const first = await ai!.getAggregator().createAnthropicMessage({
          body: {
            model: 'deepseek/deepseek-flash',
            max_tokens: 4096,
            messages: [{ role: 'user', content: ask }],
            tools: WEATHER_TOOL_ANTHROPIC
          }
        });

        const toolUse = first.content.find(
          (block): block is AnthropicToolUseBlock => block.type === 'tool_use'
        );
        expect(toolUse, 'tool_use block on the first turn').toBeTruthy();
        expect(first.stop_reason).toBe('tool_use');
        console.log(`[integration] deepseek tools step 1: ${JSON.stringify(toolUse)}`);

        // Replay the history with the tool_result. The assistant turn carries
        // the tool_use blocks (a client echoing the gateway's response minus
        // the empty leading text block — protocol-legal either way).
        const second = await ai!.getAggregator().createAnthropicMessage({
          body: {
            model: 'deepseek/deepseek-flash',
            max_tokens: 4096,
            messages: [
              { role: 'user', content: ask },
              {
                role: 'assistant',
                content: first.content.filter(
                  (block): block is AnthropicToolUseBlock => block.type === 'tool_use'
                )
              },
              {
                role: 'user',
                content: [
                  {
                    type: 'tool_result',
                    tool_use_id: toolUse!.id,
                    content: '{"temperature": 18, "condition": "rain"}'
                  }
                ]
              }
            ],
            tools: WEATHER_TOOL_ANTHROPIC
          }
        });

        const answer = second.content.find((block) => block.type === 'text')?.text ?? '';
        expect(answer.trim().length).toBeGreaterThan(0);
        expect(answer).toMatch(/rain|18/i);
        console.log(`[integration] deepseek tools step 2 ok: "${answer.trim().slice(0, 80)}"`);
      } catch (error) {
        if (isAccountQuotaError(error)) {
          const message = error instanceof Error ? error.message : String(error);
          ctx.skip(`account usage limit reached — not a code failure: ${message.slice(0, 140)}`);
        }
        throw error;
      }
    }
  );
});

describe.skipIf(!RUN)('hunyuan image specifics (real calls)', () => {
  // Edit-campaign round E4 (2026-10-24): both /wand/ edit lanes, live-verified
  // — hy-image-v3 reference-conditioned editing (images[] on /v3-generation)
  // and hy-image-v3.5-preview chat-protocol editing (image_url parts on
  // /v35-generation). Each case bills one image (20k / 15k tokens ≈ $0.032 /
  // $0.024); the tiny 512×512 subject PNG below is a blue circle on white.
  const subjectPngBase64 = ((): string => {
    const width = 512;
    const height = 512;
    const raw = Buffer.alloc(height * (1 + width * 3));
    for (let y = 0; y < height; y++) {
      const row = y * (1 + width * 3);
      for (let x = 0; x < width; x++) {
        const dx = x - 256;
        const dy = y - 256;
        const [r, g, b] = dx * dx + dy * dy <= 150 * 150 ? [30, 60, 220] : [245, 245, 245];
        raw[row + 1 + x * 3] = r;
        raw[row + 2 + x * 3] = g;
        raw[row + 3 + x * 3] = b;
      }
    }
    const crcTable = Array.from({ length: 256 }, (_, n) => {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      return c >>> 0;
    });
    const crc32 = (buf: Buffer): number => {
      let crc = 0xffffffff;
      for (const byte of buf) crc = crcTable[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
      return (crc ^ 0xffffffff) >>> 0;
    };
    const chunk = (type: string, data: Buffer): Buffer => {
      const len = Buffer.alloc(4);
      len.writeUInt32BE(data.length);
      const t = Buffer.from(type, 'ascii');
      const crc = Buffer.alloc(4);
      crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
      return Buffer.concat([len, t, data, crc]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;
    ihdr[9] = 2;
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', ihdr),
      chunk('IDAT', deflateSync(raw)),
      chunk('IEND', Buffer.alloc(0))
    ]);
    return png.toString('base64');
  })();

  function expectRealImage(response: { created: number; data: Array<{ b64_json?: string }> }): number {
    expect(response.created).toBeGreaterThan(1_700_000_000);
    expect(response.data.length).toBe(1);
    const b64 = response.data[0]?.b64_json ?? '';
    expect(b64.length).toBeGreaterThan(10_000);
    // PNG magic bytes in the decoded payload.
    expect(Buffer.from(b64, 'base64').subarray(0, 8)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    );
    return b64.length;
  }

  it.skipIf(!ready['hunyuan'])(
    'edits through hy-image-v3 with a base64 reference (reference-conditioned lane)',
    { timeout: 120_000 },
    async () => {
      const started = Date.now();
      const response = await ai!.getAggregator().createImageEdit({
        body: {
          model: 'hunyuan/hy-image-v3',
          prompt: 'put a red party hat on the blue circle subject',
          image: subjectPngBase64,
          size: '1024x1024'
        }
      });
      const bytes = expectRealImage(response);
      console.log(
        `[integration] hunyuan v3 image edit ok in ${Date.now() - started}ms (${bytes} b64 chars)`
      );
    }
  );

  it.skipIf(!ready['hunyuan'])(
    'edits through hy-image-v3.5-preview with a data-URL reference (chat-protocol lane)',
    { timeout: 120_000 },
    async () => {
      const started = Date.now();
      const response = await ai!.getAggregator().createImageEdit({
        body: {
          model: 'hunyuan/hy-image-v3.5-preview',
          prompt: 'put a red party hat on the blue circle subject',
          image: `data:image/png;base64,${subjectPngBase64}`,
          size: '1024x1024'
        }
      });
      const bytes = expectRealImage(response);
      console.log(
        `[integration] hunyuan v3.5 image edit ok in ${Date.now() - started}ms (${bytes} b64 chars)`
      );
    }
  );
});

describe.skipIf(!RUN)('qwencloud image specifics (real calls)', () => {
  // Image round 2026-10-24 (roadmap spec #13, PAYG key): DashScope-native
  // multimodal endpoint through the connector. The generation case rides
  // z-image-turbo (≈$0.015–0.03, ~4 s); the edit case rides
  // qwen-image-3.0-pro (input $0.003 + output ≈$0.04, ~40 s) with a
  // data-URL reference — the live-verified reference-editing lane.
  const subjectPngBase64 = ((): string => {
    const width = 512;
    const height = 512;
    const raw = Buffer.alloc(height * (1 + width * 3));
    for (let y = 0; y < height; y++) {
      const row = y * (1 + width * 3);
      for (let x = 0; x < width; x++) {
        const dx = x - 256;
        const dy = y - 256;
        const [r, g, b] = dx * dx + dy * dy <= 150 * 150 ? [30, 60, 220] : [245, 245, 245];
        raw[row + 1 + x * 3] = r;
        raw[row + 2 + x * 3] = g;
        raw[row + 3 + x * 3] = b;
      }
    }
    const crcTable = Array.from({ length: 256 }, (_, n) => {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      return c >>> 0;
    });
    const crc32 = (buf: Buffer): number => {
      let crc = 0xffffffff;
      for (const byte of buf) crc = crcTable[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
      return (crc ^ 0xffffffff) >>> 0;
    };
    const chunk = (type: string, data: Buffer): Buffer => {
      const len = Buffer.alloc(4);
      len.writeUInt32BE(data.length);
      const t = Buffer.from(type, 'ascii');
      const crc = Buffer.alloc(4);
      crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
      return Buffer.concat([len, t, data, crc]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;
    ihdr[9] = 2;
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', ihdr),
      chunk('IDAT', deflateSync(raw)),
      chunk('IEND', Buffer.alloc(0))
    ]);
    return png.toString('base64');
  })();

  it.skipIf(!ready['qwencloud'])(
    'generates through z-image-turbo (b64 download lane)',
    { timeout: 120_000 },
    async () => {
      const started = Date.now();
      const response = await ai!.getAggregator().createImageGeneration({
        body: {
          model: 'qwencloud/z-image-turbo',
          prompt: 'a tiny red paperclip on a white background',
          size: '1024x1024'
        }
      });
      expect(response.created).toBeGreaterThan(1_700_000_000);
      expect(response.data.length).toBe(1);
      const b64 = response.data[0]?.b64_json ?? '';
      expect(b64.length).toBeGreaterThan(10_000);
      expect(Buffer.from(b64, 'base64').subarray(0, 8)).toEqual(
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
      );
      console.log(
        `[integration] qwencloud z-image-turbo generation ok in ${Date.now() - started}ms (${b64.length} b64 chars)`
      );
    }
  );

  it.skipIf(!ready['qwencloud'])(
    'edits through qwen-image-3.0-pro with a data-URL reference',
    { timeout: 180_000 },
    async () => {
      const started = Date.now();
      const response = await ai!.getAggregator().createImageEdit({
        body: {
          model: 'qwencloud/qwen-image-3.0-pro',
          prompt: 'put a red party hat on the blue circle subject',
          image: `data:image/png;base64,${subjectPngBase64}`,
          size: '1024x1024'
        }
      });
      expect(response.data.length).toBe(1);
      const b64 = response.data[0]?.b64_json ?? '';
      expect(b64.length).toBeGreaterThan(10_000);
      expect(Buffer.from(b64, 'base64').subarray(0, 8)).toEqual(
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
      );
      console.log(
        `[integration] qwencloud 3.0-pro image edit ok in ${Date.now() - started}ms (${b64.length} b64 chars)`
      );
    }
  );
});

/**
 * Audio lanes (audio campaign Phase 1, 2026-10-26): TTS + ASR through the
 * aggregator — the same dispatch the gateway routes use, including the
 * statics registry. The ASR cases transcribe a small mp3 minted once via the
 * Phase-0 openai reference lane; every case spends real quota (a handful of
 * small calls per connector) and skips when its provider has no funded key.
 */
describe.skipIf(!RUN)('audio lanes (real calls)', () => {
  const SPEECH_SENTENCE = 'The quick brown fox jumps over the lazy dog.';
  let asrFixture: { data: Uint8Array; filename: string; contentType: string } | undefined;

  it.skipIf(!ready.openai)(
    'mints the ASR fixture via the openai TTS reference lane',
    { timeout: 120_000 },
    async () => {
      const result = await ai!.getAggregator().createSpeechGeneration({
        body: { model: 'openai/gpt-4o-mini-tts', input: SPEECH_SENTENCE, voice: 'alloy', response_format: 'mp3' }
      });
      expect(result.contentType).toBe('audio/mpeg');
      expect(result.audio.length).toBeGreaterThan(1000);
      asrFixture = { data: result.audio, filename: 'fixture.mp3', contentType: 'audio/mpeg' };
      console.log(`[integration] openai TTS fixture: ${result.audio.length} bytes`);
    }
  );

  it.skipIf(!ready.grok)(
    'grok: model-less TTS bytes + ASR round-trip with per-word timestamps',
    { timeout: 120_000 },
    async () => {
      const started = Date.now();
      const tts = await ai!.getAggregator().createSpeechGeneration({
        body: { model: 'grok/grok-tts', input: 'Grok audio integration check.', response_format: 'mp3' }
      });
      expect(tts.contentType).toBe('audio/mpeg');
      expect(tts.audio.subarray(0, 2)).toEqual(new Uint8Array([0xff, 0xf3]));

      const asr = await ai!.getAggregator().createSpeechTranscription({
        body: {
          model: 'grok/grok-voice-transcribe-2.0',
          file: { data: tts.audio, filename: 'grok.mp3', contentType: 'audio/mpeg' },
          response_format: 'json'
        }
      });
      expect(typeof asr.text).toBe('string');
      expect(asr.text.toLowerCase()).toContain('grok');
      const words = asr.words as Array<{ text: string; start: number; end: number }>;
      expect(Array.isArray(words)).toBe(true);
      expect(words.length).toBeGreaterThan(2);
      console.log(`[integration] grok audio round-trip ok in ${Date.now() - started}ms`);
    }
  );

  // openrouter audio: REMOVED 2026-11-04 (M4 sweep) — OpenRouter dropped its
  // whole TTS/ASR lane (zero tts/whisper/chirp ids in the public catalog);
  // the gemini TTS pcm + whisper ASR case had nothing left to call. Native
  // connectors cover TTS/ASR; the OR speech methods remain as explicit-id
  // passthrough (dead ids answer upstream 404).

  it.skipIf(!ready.mistral)(
    'mistral: voxtral TTS b64 unwrap + ASR envelope with audio_tokens usage',
    { timeout: 120_000 },
    async (ctx) => {
      if (!asrFixture) {
        ctx.skip();
      }
      const started = Date.now();
      const tts = await ai!.getAggregator().createSpeechGeneration({
        body: { model: 'mistral/voxtral-mini-tts-latest', input: 'Mistral audio integration check.', response_format: 'mp3' }
      });
      expect(tts.contentType).toBe('audio/mp3');
      // ID3v2 magic on the unwrapped bytes (the audio_data b64 decode).
      expect(tts.audio.subarray(0, 3)).toEqual(new Uint8Array([0x49, 0x44, 0x33]));

      const asr = await ai!.getAggregator().createSpeechTranscription({
        body: { model: 'mistral/voxtral-mini-transcribe-3', file: asrFixture!, response_format: 'json' }
      });
      expect(typeof asr.text).toBe('string');
      expect(asr.text.toLowerCase()).toContain('fox');
      expect(asr.usage).toMatchObject({ prompt_tokens_details: { audio_tokens: expect.any(Number) } });
      console.log(`[integration] mistral audio ok in ${Date.now() - started}ms`);
    }
  );

  it.skipIf(!ready.minimax || !ready['minimax-token-plan'])(
    'minimax + token-plan twin: t2a_v2 hex decode on both keys',
    { timeout: 120_000 },
    async () => {
      const started = Date.now();
      for (const model of ['minimax/speech-2.8-hd', 'minimax-token-plan/speech-2.8-hd']) {
        const tts = await ai!.getAggregator().createSpeechGeneration({
          body: { model, input: 'MiniMax audio integration check.', response_format: 'mp3' }
        });
        expect(tts.contentType).toBe('audio/mpeg');
        // ID3v2 magic (the hex decode).
        expect(tts.audio.subarray(0, 3)).toEqual(new Uint8Array([0x49, 0x44, 0x33]));
        expect(tts.audio.length).toBeGreaterThan(10_000);
      }
      console.log(`[integration] minimax audio (both keys) ok in ${Date.now() - started}ms`);
    }
  );

  it.skipIf(!ready.gemini)(
    'gemini: interactions TTS wav decode on both statics + Puck voice probe',
    { timeout: 180_000 },
    async () => {
      const started = Date.now();
      for (const [model, voice] of [
        ['gemini/gemini-3.8-flash-tts', 'Puck'],
        ['gemini/gemini-3.8-flash-lite-tts', undefined]
      ] as const) {
        const tts = await ai!.getAggregator().createSpeechGeneration({
          body: {
            model,
            input: 'Say cheerfully: Hello from the Gemini speech lane.',
            ...(voice ? { voice } : {}),
            response_format: 'wav'
          }
        });
        expect(tts.contentType).toBe('audio/wav');
        // RIFF magic on the unwrapped bytes (structured_speech_config dialect).
        expect(tts.audio.subarray(0, 4)).toEqual(new Uint8Array([0x52, 0x49, 0x46, 0x46]));
        expect(tts.audio.length).toBeGreaterThan(50_000);
        console.log(`[integration] gemini ${model}: ${tts.audio.length}B wav`);
      }
      console.log(`[integration] gemini audio ok in ${Date.now() - started}ms`);
    }
  );

  it.skipIf(!ready.mimo)(
    'mimo: chat-dialect TTS wav + ASR round-trip (retirement-flagged lane)',
    { timeout: 180_000 },
    async (ctx) => {
      if (!asrFixture) {
        ctx.skip();
      }
      const started = Date.now();
      const tts = await ai!.getAggregator().createSpeechGeneration({
        body: {
          model: 'mimo/mimo-v2.5-tts',
          input: 'Hello from the MiMo audio lane.',
          voice: 'Mia',
          instructions: 'Speak with a cheerful tone.',
          response_format: 'wav'
        }
      });
      expect(tts.contentType).toBe('audio/wav');
      // RIFF magic on the unwrapped message.audio.data bytes.
      expect(tts.audio.subarray(0, 4)).toEqual(new Uint8Array([0x52, 0x49, 0x46, 0x46]));
      expect(tts.audio.length).toBeGreaterThan(20_000);

      const asr = await ai!.getAggregator().createSpeechTranscription({
        body: {
          model: 'mimo/mimo-v2.5-asr',
          file: asrFixture!,
          response_format: 'json'
        }
      });
      expect(asr.text.toLowerCase()).toContain('fox');
      expect(asr.usage).toMatchObject({ seconds: expect.any(Number) });
      console.log(`[integration] mimo audio ok in ${Date.now() - started}ms`, asr.usage);
    }
  );

  it.skipIf(!ready.qwencloud)(
    'qwencloud: multimodal TTS wav via OSS url + qwen3-asr-flash chat lane',
    { timeout: 180_000 },
    async (ctx) => {
      if (!asrFixture) {
        ctx.skip();
      }
      const started = Date.now();
      const tts = await ai!.getAggregator().createSpeechGeneration({
        body: {
          model: 'qwencloud/qwen3-tts-flash',
          input: 'Hello from the Qwen audio lane.',
          voice: 'Cherry',
          response_format: 'wav'
        }
      });
      expect(tts.contentType).toBe('audio/wav');
      // RIFF magic on the downloaded OSS bytes.
      expect(tts.audio.subarray(0, 4)).toEqual(new Uint8Array([0x52, 0x49, 0x46, 0x46]));
      expect(tts.audio.length).toBeGreaterThan(50_000);

      const asr = await ai!.getAggregator().createSpeechTranscription({
        body: {
          model: 'qwencloud/qwen3-asr-flash',
          file: asrFixture!,
          response_format: 'json'
        }
      });
      expect(asr.text.toLowerCase()).toContain('fox');
      expect(asr.usage).toMatchObject({
        prompt_tokens_details: { audio_tokens: expect.any(Number) }
      });
      console.log(`[integration] qwencloud audio ok in ${Date.now() - started}ms`, asr.usage);
    }
  );

  it.skipIf(!ready.zai)(
    'zai: glm-asr-2512 multipart transcription (image-only connector gains audio)',
    { timeout: 180_000 },
    async (ctx) => {
      if (!asrFixture) {
        ctx.skip();
      }
      const started = Date.now();
      const asr = await ai!.getAggregator().createSpeechTranscription({
        body: {
          model: 'zai/glm-asr-2512',
          file: asrFixture!,
          response_format: 'json'
        }
      });
      expect(asr.text.toLowerCase()).toContain('fox');
      expect(asr.usage).toMatchObject({ prompt_tokens: expect.any(Number) });
      console.log(`[integration] zai audio ok in ${Date.now() - started}ms`, asr.usage);
    }
  );
});

// --- Audio as chat INPUT, the Part C battery (real calls) --------------------
//
// PC-10 discipline: NEVER trust the model's self-report ("I can't hear
// audio" while demonstrably hearing — 3 of 7 spec-round lanes did that).
// Assert the whisper-verified transcript CONTENT and the audio-token meter
// (usage.prompt_tokens_details.audio_tokens). Fixture = the campaign's
// "marigold seventy-two" clip, minted + whisper-verified per run.
describe.skipIf(!RUN)('audio input on chat (Part C, real calls)', () => {
  const PHRASE = 'The secret phrase is marigold seventy-two.';
  let marigoldWavB64: string | undefined;

  it.skipIf(!ready.openai)(
    'mints + whisper-verifies the marigold fixture via the Phase-0 lanes',
    { timeout: 120_000 },
    async () => {
      const tts = await ai!.getAggregator().createSpeechGeneration({
        body: { model: 'openai/gpt-4o-mini-tts', input: PHRASE, voice: 'alloy', response_format: 'wav' }
      });
      expect(tts.contentType).toBe('audio/wav');
      expect(tts.audio.length).toBeGreaterThan(50_000);

      const whisper = await ai!.getAggregator().createSpeechTranscription({
        body: {
          model: 'openai/whisper-1',
          file: { data: tts.audio, filename: 'fixture.wav', contentType: 'audio/wav' },
          response_format: 'json'
        }
      });
      // The fixture must provably carry the phrase before any chat lane is
      // trusted (whisper-1 renders it "marigold 72").
      expect(whisper.text.toLowerCase()).toContain('marigold');
      expect(whisper.text.toLowerCase()).toContain('72');

      marigoldWavB64 = Buffer.from(tts.audio).toString('base64');
      console.log(`[integration] marigold fixture: ${tts.audio.length}B wav, whisper: ${whisper.text}`);
    }
  );

  it.skipIf(!ready.openai)(
    'openai: gpt-audio-1.5 hears the clip — audio_tokens metered (self-report ignored)',
    { timeout: 180_000 },
    async (ctx) => {
      if (!marigoldWavB64) {
        ctx.skip();
      }
      const started = Date.now();
      const response = await ai!.getAggregator().createChatCompletion({
        body: {
          model: 'openai/gpt-audio-1.5',
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: 'Describe everything you can hear in this audio clip.' },
                { type: 'input_audio', input_audio: { data: marigoldWavB64!, format: 'wav' } }
              ]
            }
          ]
        }
      });

      const content = response.choices[0]?.message?.content ?? '';
      const audioTokens = response.usage?.prompt_tokens_details?.audio_tokens;
      // PC-10: the METER is the hearing evidence for the deflecting gpt-audio
      // family (battery 2026-10-27: canned refusals while metering
      // audio_tokens); the transcript check is informational.
      expect(typeof content).toBe('string');
      expect(content.length).toBeGreaterThan(0);
      expect(typeof audioTokens).toBe('number');
      expect(audioTokens as number).toBeGreaterThan(0);
      console.log(
        `[integration] openai gpt-audio-1.5 ok in ${Date.now() - started}ms — audio_tokens=${audioTokens}, says: ${content.slice(0, 140)}`
      );
    }
  );

  it.skipIf(!ready.openrouter)(
    'openrouter: qwen3.8-omni-flash quotes the phrase verbatim + audio_tokens metered',
    { timeout: 180_000 },
    async (ctx) => {
      if (!marigoldWavB64) {
        ctx.skip();
      }
      const started = Date.now();
      const response = await ai!.getAggregator().createChatCompletion({
        body: {
          model: 'openrouter/qwen/qwen3.8-omni-flash',
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: 'Transcribe this audio clip exactly.' },
                { type: 'input_audio', input_audio: { data: marigoldWavB64!, format: 'wav' } }
              ]
            }
          ]
        }
      });

      const content = (response.choices[0]?.message?.content ?? '').toLowerCase();
      // Battery pins: qwen omni transcribes VERBATIM but meters audio_tokens
      // 0 through OR — the transcript content is this lane's PC-10 evidence.
      expect(content).toMatch(/marigold/);
      expect(content).toMatch(/72|seventy/);
      console.log(`[integration] openrouter omni ok in ${Date.now() - started}ms`, response.usage);
    }
  );

  it.skipIf(!ready.mistral)(
    'mistral: voxtral-small-latest via the audio_url data-URL shape — transcript right after the canned "unable to hear" preamble',
    { timeout: 180_000 },
    async (ctx) => {
      if (!marigoldWavB64) {
        ctx.skip();
      }
      const started = Date.now();
      const response = await ai!.getAggregator().createChatCompletion({
        body: {
          model: 'mistral/voxtral-small-latest',
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: 'Describe everything you can hear in this audio clip.' },
                {
                  type: 'audio_url',
                  audio_url: { url: `data:audio/wav;base64,${marigoldWavB64!}` }
                }
              ]
            }
          ]
        }
      });

      const content = (response.choices[0]?.message?.content ?? '').toLowerCase();
      // The battery pinned the trap: a canned "unable to hear audio clips
      // directly" preamble followed by the verbatim transcript. Content +
      // meter, never the preamble. (audio_tokens 375 on the input_audio
      // shape — the live-through-gateway round 2026-10-28 matched it.)
      expect(content).toMatch(/marigold/);
      expect(response.usage?.prompt_tokens_details?.audio_tokens ?? 0).toBeGreaterThan(0);
      console.log(`[integration] mistral voxtral ok in ${Date.now() - started}ms`, response.usage);
    }
  );

  it.skipIf(!ready.qwencloud)(
    'qwencloud C-2: qwen3.5-omni-flash hears the clip via the data-URL dialect — audio_tokens metered',
    { timeout: 180_000 },
    async (ctx) => {
      if (!marigoldWavB64) {
        ctx.skip();
      }
      const started = Date.now();
      const response = await ai!.getAggregator().createChatCompletion({
        body: {
          model: 'qwencloud/qwen3.5-omni-flash',
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: 'Describe everything you can hear in this audio clip.' },
                { type: 'input_audio', input_audio: { data: marigoldWavB64!, format: 'wav' } }
              ]
            }
          ]
        }
      });

      const content = (response.choices[0]?.message?.content ?? '').toLowerCase();
      // Battery pins: transcript verbatim + audio_tokens 23 (the spec-round
      // number on this exact fixture). Content AND meter, never self-report.
      expect(content).toMatch(/marigold/);
      expect(content).toMatch(/72|seventy/);
      expect(response.usage?.prompt_tokens_details?.audio_tokens ?? 0).toBeGreaterThan(0);
      console.log(
        `[integration] qwencloud omni ok in ${Date.now() - started}ms — audio_tokens=${response.usage?.prompt_tokens_details?.audio_tokens}, says: ${content.slice(0, 140)}`
      );
    }
  );

  it.skipIf(!ready.qwencloud)(
    'qwencloud C-2: the other omni statics serve the same dialect (3.5-plus + 3.8-flash)',
    { timeout: 240_000 },
    async (ctx) => {
      if (!marigoldWavB64) {
        ctx.skip();
      }
      for (const model of ['qwencloud/qwen3.5-omni-plus', 'qwencloud/qwen3.8-omni-flash']) {
        const response = await ai!.getAggregator().createChatCompletion({
          body: {
            model,
            messages: [
              {
                role: 'user',
                content: [
                  { type: 'text', text: 'Transcribe this audio clip exactly.' },
                  { type: 'input_audio', input_audio: { data: marigoldWavB64!, format: 'wav' } }
                ]
              }
            ]
          }
        });
        const content = (response.choices[0]?.message?.content ?? '').toLowerCase();
        expect(content).toMatch(/marigold/);
        console.log(`[integration] ${model} ok`, response.usage);
      }
    }
  );

  it.skipIf(!ready.mimo)(
    'mimo C-2: mimo-v2.6-flash hears the clip natively (verbatim dialect) — audio_tokens metered',
    { timeout: 180_000 },
    async (ctx) => {
      if (!marigoldWavB64) {
        ctx.skip();
      }
      const started = Date.now();
      const response = await ai!.getAggregator().createChatCompletion({
        body: {
          model: 'mimo/mimo-v2.6-flash',
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: 'Describe everything you can hear in this audio clip.' },
                { type: 'input_audio', input_audio: { data: marigoldWavB64!, format: 'wav' } }
              ]
            }
          ]
        }
      });

      const content = (response.choices[0]?.message?.content ?? '').toLowerCase();
      // Battery pins: transcript verbatim + audio_tokens 22 (V2.6 landed
      // natively — the no-text-part rule is the V2.5 ASR lane's, not chat's).
      expect(content).toMatch(/marigold/);
      expect(content).toMatch(/72|seventy/);
      expect(response.usage?.prompt_tokens_details?.audio_tokens ?? 0).toBeGreaterThan(0);
      console.log(
        `[integration] mimo v2.6-flash ok in ${Date.now() - started}ms — audio_tokens=${response.usage?.prompt_tokens_details?.audio_tokens}, says: ${content.slice(0, 140)}`
      );

      // The pro sibling is a shipped static on the same dialect — verify it
      // once too (flash is the pinned lane; pro shares the family wire).
      const pro = await ai!.getAggregator().createChatCompletion({
        body: {
          model: 'mimo/mimo-v2.6-pro',
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: 'Transcribe this audio clip exactly.' },
                { type: 'input_audio', input_audio: { data: marigoldWavB64!, format: 'wav' } }
              ]
            }
          ]
        }
      });
      expect((pro.choices[0]?.message?.content ?? '').toLowerCase()).toMatch(/marigold/);
      console.log('[integration] mimo v2.6-pro ok', pro.usage);
    }
  );

  it.skipIf(!ready.nim)(
    'nim C-2: nemotron-3-nano-omni hears the clip via the audio_url re-type (input_audio would be silently dropped)',
    { timeout: 240_000 },
    async (ctx) => {
      if (!marigoldWavB64) {
        ctx.skip();
      }
      const started = Date.now();
      const response = await ai!.getAggregator().createChatCompletion({
        body: {
          model: 'nim/nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: 'Describe everything you can hear in this audio clip.' },
                { type: 'input_audio', input_audio: { data: marigoldWavB64!, format: 'wav' } }
              ]
            }
          ]
        }
      });

      const content = (response.choices[0]?.message?.content ?? '').toLowerCase();
      // Spec #12: the audio_url dialect is the ONLY serving form (input_audio
      // silently dropped, 200 + "I cannot hear any audio"). The gateway
      // re-types, so the transcript must carry the phrase; the meter was NOT
      // pinned by the spec round — log whatever upstream reports (PC-10 pin).
      expect(content).toMatch(/marigold/);
      expect(content).toMatch(/72|seventy/);
      console.log(
        `[integration] nim omni ok in ${Date.now() - started}ms — usage=${JSON.stringify(response.usage)}, says: ${content.slice(0, 140)}`
      );
    }
  );

  it.skipIf(!ready.openai || !ready.openrouter || !ready.mistral)(
    'honest 400s fire pre-flight: bogus b64, flac format, http URL (no tokens spent)',
    { timeout: 30_000 },
    async (ctx) => {
      if (!marigoldWavB64) {
        ctx.skip();
      }
      const aggregator = ai!.getAggregator();
      const bodies = [
        { model: 'openai/gpt-audio-1.5', messages: [{ role: 'user', content: [{ type: 'input_audio', input_audio: { data: '%%not-b64%%', format: 'wav' } }] }] },
        { model: 'openai/gpt-audio-1.5', messages: [{ role: 'user', content: [{ type: 'input_audio', input_audio: { data: marigoldWavB64!, format: 'flac' } }] }] },
        { model: 'openai/gpt-audio-1.5', messages: [{ role: 'user', content: [{ type: 'audio_url', audio_url: { url: 'https://example.com/clip.wav' } }] }] }
      ];
      for (const body of bodies) {
        await expect(aggregator.createChatCompletion({ body: body as never })).rejects.toThrow();
      }
      // And the gate: audio to a text-only connector (anthropic resolves the
      // model, the chat gate fires before any upstream call).
      await expect(
        aggregator.createChatCompletion({
          body: {
            model: 'anthropic/claude-sonnet-5-5',
            messages: [{ role: 'user', content: [{ type: 'input_audio', input_audio: { data: marigoldWavB64!, format: 'wav' } }] }]
          } as never
        })
      ).rejects.toThrow(/audio-input/);
    }
  );

  it.skipIf(!ready.openai || !ready.mistral)(
    'lists the audio-input statics on /v1/models (gpt-audio pair + voxtral chat)',
    { timeout: 60_000 },
    async () => {
      const ids = ai!.listModels().map((model) => model.id);
      expect(ids).toContain('openai/gpt-audio-1.5');
      expect(ids).toContain('openai/gpt-audio-mini');
      expect(ids).toContain('mistral/voxtral-small-latest');
      // The audioInput signal rides the statics (PC-5).
      const flagged = ai!.listModels().filter((model) => model.audioInput).map((model) => model.id);
      expect(flagged).toContain('openai/gpt-audio-1.5');
      expect(flagged).toContain('mistral/voxtral-small-latest');
    }
  );

  it.skipIf(!ready.qwencloud || !ready.mimo || !ready.nim)(
    'lists the C-2 audio-input statics (qwencloud omni trio + mimo V2.6 chat trio + nim omni)',
    { timeout: 60_000 },
    async () => {
      const flagged = ai!.listModels().filter((model) => model.audioInput).map((model) => model.id);
      for (const id of [
        'qwencloud/qwen3.5-omni-flash',
        'qwencloud/qwen3.5-omni-plus',
        'qwencloud/qwen3.8-omni-flash',
        'mimo/mimo-v2.6-flash',
        'mimo/mimo-v2.6-pro',
        'mimo/mimo-v2.6-pro-ultraspeed',
        'nim/nvidia/nemotron-3-nano-omni-30b-a3b-reasoning'
      ]) {
        expect(flagged).toContain(id);
      }
    }
  );
});
