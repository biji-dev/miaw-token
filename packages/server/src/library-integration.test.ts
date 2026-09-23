import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MiawAI } from '@miaw-token/ai';
import { parseChatgptWebSession } from '@miaw-token/core';
import { createChatgptWebAgent } from './chatgpt-web-agent.js';
import { createQwenBaxiaHarvester } from './qwen-baxia-harvester.js';
import { loadChatgptWebTokenFile } from './chatgpt-web-token-file.js';
import { loadQwenWebTokenFile } from './qwen-web-token-file.js';
import { loadQwencloudWebTokenFile } from './qwencloud-web-token-file.js';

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

const CASES: ProviderCase[] = [
  { id: 'openai', model: 'openai/gpt-5.5', maxTokens: 64, timeoutMs: 60_000 },
  { id: 'anthropic', model: 'anthropic/claude-haiku-4-5', maxTokens: 64, timeoutMs: 60_000 },
  { id: 'codex', model: 'codex/gpt-5.5', maxTokens: 64, timeoutMs: 180_000 },
  { id: 'openai-subscription', model: 'chatgpt/gpt-5.5', maxTokens: 64, timeoutMs: 120_000 },
  // GLM flash runs thinking tokens inside the budget; 64 gets eaten before
  // any answer text, which reads as empty content.
  { id: 'zai-subscription', model: 'zai/glm-5.3-flash', maxTokens: 256, timeoutMs: 60_000 },
  { id: 'zai-web', model: 'zai-web/glm-5.3', maxTokens: 256, timeoutMs: 120_000 },
  { id: 'qwen-web', model: 'qwen-web/qwen3.7-plus', timeoutMs: 180_000 },
  { id: 'chatgpt-web', model: 'chatgpt-web/gpt-5-6', timeoutMs: 240_000 },
  // Thinking output counts against max_tokens on QwenCloud too.
  { id: 'qwencloud', model: 'qwencloud/qwen3.8-max', maxTokens: 256, timeoutMs: 120_000 },
  { id: 'qwencloud-web', model: 'qwencloud-web/qwen3.7-plus', timeoutMs: 240_000 }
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
    /captcha generation returned empty payload/i.test(message)
  );
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function prepare(): Promise<{
  ai: MiawAI;
  ready: Record<string, boolean>;
}> {
  loadDotEnv(fileURLToPath(new URL('../../../.env', import.meta.url)));
  await loadQwenWebTokenFile();
  await loadChatgptWebTokenFile();
  await loadQwencloudWebTokenFile();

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

  const ai = new MiawAI({
    enableCodexProvider: true,
    enableOpenAISubscriptionProvider: true,
    enableOpenAISubscriptionImageProvider: true,
    enableZaiSubscriptionProvider: true,
    enableZaiWebProvider: true,
    enableQwenWebProvider: true,
    enableChatgptWebProvider: true,
    enableQwencloudProvider: true,
    enableQwencloudWebProvider: true,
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
    // Read-only credential resolution: env + OS file sources via the fallback
    // store, memory-only runtime store (never opens the encrypted DB).
    runtimeCredentials: { env: {} },
    dynamicModelProviders: []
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
    qwencloud: configured.get('qwencloud') === true,
    'qwencloud-web': configured.get('qwencloud-web') === true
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
          if (id === 'qwen-web' || id === 'qwencloud-web') {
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
