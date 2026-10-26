import { describe, expect, it } from 'vitest';
import type { CredentialStore, ProviderAdapter, ProviderCredential } from '@miaw-token/core';
import { createDefaultModelRegistry } from '@miaw-token/core';
import { PROVIDER_CATALOG } from './catalog.js';
import { MiawAI } from './miaw-ai.js';
import type { MiawAIOptions } from './miaw-ai.js';

const ALL_FLAGS_ON = {
  enableCodexProvider: true,
  enableOpenAISubscriptionProvider: true,
  enableOpenAISubscriptionImageProvider: true,
  enableZaiSubscriptionProvider: true,
  enableZaiWebProvider: true,
  enableQwenWebProvider: true,
  enableChatgptWebProvider: true,
  enableGeminiWebProvider: true,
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
  enableMinimaxProvider: true,
  enableMinimaxTokenPlanProvider: true,
  enableMinimaxWebProvider: true,
  enableMistralProvider: true,
  enableCohereProvider: true,
  enablePerplexityProvider: true,
  enableNvidiaProvider: true,
  enableGeminiProvider: true,
  enableZaiProvider: true,
  enableOpenaiCompatibleProvider: true,
  // Env single mode pointed at the groq preset so the bare provider
  // registers (and parity/models fixtures hold); config-file endpoints
  // are covered separately in openai-compatible-endpoints.test.ts.
  openaiCompatibleBaseUrl: 'https://api.groq.com/openai/v1'
};

const emptyFallbackStore: CredentialStore = { getCredential: () => undefined };

/** MiawAI with no OS/env credentials and dynamic catalogs off: fully offline. */
function offlineAi(options: MiawAIOptions = {}): MiawAI {
  return new MiawAI({
    runtimeCredentials: { env: {} },
    fallbackCredentialStore: emptyFallbackStore,
    dynamicModelProviders: [],
    ...options
  });
}

interface RecordedCall {
  providerModel: string;
  credential?: ProviderCredential;
  messages: Array<{ role: string; content: string }>;
}

function recordingChatAdapter(id: string): { adapter: ProviderAdapter; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const adapter: ProviderAdapter = {
    id,
    chatCompletion: async (request) => {
      calls.push({
        providerModel: request.providerModel,
        credential: request.credential,
        messages: request.messages
      });
      return {
        id: `${id}-resp-1`,
        model: request.providerModel,
        content: `${id} reply`,
        usage: { inputTokens: 3, outputTokens: 5 }
      };
    }
  };
  return { adapter, calls };
}

/** One case per catalog provider, using its real default-registry model. */
const PROVIDER_CASES = [
  { id: 'openai', model: 'openai/gpt-6-astra', providerModel: 'gpt-6-astra', flags: {} },
  { id: 'anthropic', model: 'anthropic/claude-sonnet-5-5', providerModel: 'claude-sonnet-5-5', flags: {} },
  { id: 'codex', model: 'codex/gpt-6.1-sol', providerModel: 'gpt-6.1-sol', flags: { enableCodexProvider: true } },
  {
    id: 'openai-subscription',
    model: 'chatgpt/gpt-6.1-sol',
    providerModel: 'gpt-6.1-sol',
    flags: { enableOpenAISubscriptionProvider: true }
  },
  {
    id: 'zai-subscription',
    model: 'zai/glm-5.3',
    providerModel: 'glm-5.3',
    flags: { enableZaiSubscriptionProvider: true }
  },
  { id: 'zai-web', model: 'zai-web/glm-5.3', providerModel: 'glm-5.3', flags: { enableZaiWebProvider: true } },
  {
    id: 'qwen-web',
    model: 'qwen-web/qwen3.8-max',
    providerModel: 'qwen3.8-max',
    flags: { enableQwenWebProvider: true }
  },
  {
    id: 'chatgpt-web',
    model: 'chatgpt-web/auto',
    providerModel: 'auto',
    flags: { enableChatgptWebProvider: true }
  },
  {
    id: 'gemini-web',
    model: 'gemini-web/auto',
    providerModel: 'auto',
    flags: { enableGeminiWebProvider: true }
  },
  {
    id: 'qwencloud',
    model: 'qwencloud/qwen3.8-max',
    providerModel: 'qwen3.8-max',
    flags: { enableQwencloudProvider: true }
  },
  {
    id: 'qwencloud-web',
    model: 'qwencloud-web/qwen3.7-plus',
    providerModel: 'qwen3.7-plus',
    flags: { enableQwencloudWebProvider: true }
  },
  {
    id: 'deepseek',
    model: 'deepseek/deepseek-flash',
    providerModel: 'deepseek-flash',
    flags: { enableDeepseekProvider: true }
  },
  {
    id: 'deepseek-web',
    model: 'deepseek-web/deepseek-chat',
    providerModel: 'default',
    flags: { enableDeepseekWebProvider: true }
  },
  {
    id: 'grok-web',
    model: 'grok-web/grok-chat-fast',
    providerModel: 'fast',
    flags: { enableGrokWebProvider: true }
  },
  {
    id: 'kimi-web',
    model: 'kimi-web/kimi-chat',
    providerModel: 'k2d6-chat',
    flags: { enableKimiWebProvider: true }
  },
  {
    id: 'mimo',
    model: 'mimo/mimo-v2.6-flash',
    providerModel: 'mimo-v2.6-flash',
    flags: { enableMimoProvider: true }
  },
  {
    id: 'mimo-web',
    model: 'mimo-web/mimo-v2.6-flash',
    providerModel: 'mimo-v2.6-flash',
    flags: { enableMimoWebProvider: true }
  },
  {
    id: 'openrouter',
    model: 'openrouter/deepseek/deepseek-v4.1-flash',
    providerModel: 'deepseek/deepseek-v4.1-flash',
    flags: { enableOpenrouterProvider: true }
  },
  {
    id: 'grok',
    model: 'grok/grok-4.7',
    providerModel: 'grok-4.7',
    flags: { enableGrokProvider: true }
  },
  {
    id: 'kimi',
    model: 'kimi/kimi-k3',
    providerModel: 'kimi-k3',
    flags: { enableKimiProvider: true }
  },
  {
    id: 'qoder',
    model: 'qoder/ultimate',
    providerModel: 'ultimate',
    flags: { enableQoderProvider: true }
  },
  {
    id: 'qoder-web',
    model: 'qoder-web/qwen3.8-max',
    providerModel: 'qmodel_38max',
    flags: { enableQoderWebProvider: true }
  },
  {
    id: 'hunyuan',
    model: 'hunyuan/hy4-preview',
    providerModel: 'hy4-preview',
    flags: { enableHunyuanProvider: true }
  },
  {
    id: 'minimax',
    model: 'minimax/MiniMax-M3',
    providerModel: 'MiniMax-M3',
    flags: { enableMinimaxProvider: true }
  },
  {
    id: 'minimax-token-plan',
    model: 'minimax-token-plan/MiniMax-M3.1-Flash-Preview',
    providerModel: 'MiniMax-M3.1-Flash-Preview',
    flags: { enableMinimaxTokenPlanProvider: true }
  },
  {
    id: 'minimax-web',
    model: 'minimax-web/minimax-m3',
    providerModel: 'minimax-m3',
    flags: { enableMinimaxWebProvider: true }
  },
  {
    id: 'mistral',
    model: 'mistral/mistral-large-4',
    providerModel: 'mistral-large-4',
    flags: { enableMistralProvider: true }
  },
  {
    id: 'cohere',
    model: 'cohere/command-a-plus-05-2026',
    providerModel: 'command-a-plus-05-2026',
    flags: { enableCohereProvider: true }
  },
  // Perplexity Agent API: the curated quartet, double-prefixed ids over the
  // upstream perplexity/* slugs (openrouter/nim precedent).
  {
    id: 'perplexity',
    model: 'perplexity/perplexity/kimi-k3',
    providerModel: 'perplexity/kimi-k3',
    flags: { enablePerplexityProvider: true }
  },
  {
    id: 'perplexity',
    model: 'perplexity/perplexity/glm-5.3',
    providerModel: 'perplexity/glm-5.3',
    flags: { enablePerplexityProvider: true }
  },
  {
    id: 'perplexity',
    model: 'perplexity/perplexity/glm-5.3-flash',
    providerModel: 'perplexity/glm-5.3-flash',
    flags: { enablePerplexityProvider: true }
  },
  {
    id: 'perplexity',
    model: 'perplexity/perplexity/nemotron-3-ultra-550b-a55b',
    providerModel: 'perplexity/nemotron-3-ultra-550b-a55b',
    flags: { enablePerplexityProvider: true }
  },
  {
    id: 'openai-compatible',
    model: 'openai-compatible/openai/gpt-oss-120b',
    providerModel: 'openai/gpt-oss-120b',
    flags: {
      enableOpenaiCompatibleProvider: true,
      openaiCompatibleBaseUrl: 'https://api.groq.com/openai/v1'
    }
  },
  {
    id: 'nim',
    model: 'nim/nvidia/nemotron-3-ultra-550b-a55b',
    providerModel: 'nvidia/nemotron-3-ultra-550b-a55b',
    flags: { enableNvidiaProvider: true }
  }
] as const;

describe('library provider/model completeness', () => {
  it('gives every catalog provider at least one default-registry model', () => {
    const catalogIds = PROVIDER_CATALOG.map((provider) => provider.id);
    const models = createDefaultModelRegistry(ALL_FLAGS_ON).list();

    for (const providerId of catalogIds) {
      const providerModels = models.filter((model) => model.provider === providerId);
      expect(providerModels.length, `models for ${providerId}`).toBeGreaterThan(0);
    }

    const known = new Set(catalogIds);
    for (const model of models) {
      expect(known.has(model.provider), `model ${model.id} -> unknown provider ${model.provider}`).toBe(
        true
      );
    }
  });

  it('exposes every catalog provider enabled with models when all flags are on', async () => {
    const ai = offlineAi(ALL_FLAGS_ON);
    const providers = await ai.listProviders();

    expect(providers.map((provider) => provider.id).sort()).toEqual(
      [...PROVIDER_CATALOG.map((provider) => provider.id)].sort()
    );

    for (const provider of providers) {
      expect(provider.enabled, `${provider.id} enabled`).toBe(true);
      expect(provider.models.length, `${provider.id} models`).toBeGreaterThan(0);
    }
  });

  it('ships the flagship model for every provider', () => {
    const ids = offlineAi(ALL_FLAGS_ON)
      .listModels()
      .map((model) => model.id);

    for (const { model } of PROVIDER_CASES) {
      expect(ids, `flagship ${model}`).toContain(model);
    }
  });

  it('enables only the built-in providers by default', async () => {
    const providers = await offlineAi().listProviders();
    const byId = Object.fromEntries(providers.map((provider) => [provider.id, provider]));

    for (const descriptor of PROVIDER_CATALOG) {
      const expected = descriptor.defaultEnabled ?? false;
      const provider = byId[descriptor.id];
      expect(provider.enabled, `${descriptor.id} enabled`).toBe(expected);
      if (!expected) {
        expect(provider.models, `${descriptor.id} exposes no models while disabled`).toEqual([]);
      }
    }

    expect(byId.openai.models.length).toBeGreaterThan(0);
    expect(byId.anthropic.models.length).toBeGreaterThan(0);
  });

  it('claims the real OpenAI chat surface in the anthropic descriptor capabilities', () => {
    // The catalog already claims chat/stream (5662d55); the bridge in
    // anthropic-chat-bridge.ts makes the claim literally true, and this pins
    // the descriptor against regressions.
    const anthropic = PROVIDER_CATALOG.find((provider) => provider.id === 'anthropic');
    expect(anthropic?.capabilities).toEqual(['chat', 'stream', 'messages']);
  });

  it('lights the image-only gemini connector up through its enable flag', async () => {
    // No chat routing here on purpose: the connector is image-first
    // (Interactions API) — PROVIDER_CASES' generate/stream each() must
    // never include it.
    const ai = offlineAi({ enableGeminiProvider: true });
    await ai.setCredential('gemini', { type: 'api-key', value: 'sk-gemini' });

    const provider = (await ai.listProviders()).find((entry) => entry.id === 'gemini');
    expect(provider?.enabled).toBe(true);
    expect(provider?.credentialConfigured).toBe(true);
    const ids = ai.listModels({ provider: 'gemini' }).map((model) => model.id);
    expect(ids).toContain('gemini/gemini-nano-banana-2.1');
    expect(ids).toContain('gemini/gemini-3-pro-image');
    expect(ids).toContain('gemini/gemini-3.1-flash-lite-image');
    expect(ids).toContain('image-fast-gm');
  });

  it('lights the image-only zai connector up through its enable flag', async () => {
    // No chat routing here on purpose: PAYG images only — PROVIDER_CASES'
    // generate/stream each() must never include it.
    const ai = offlineAi({ enableZaiProvider: true });
    await ai.setCredential('zai', { type: 'api-key', value: 'sk-zai' });

    const provider = (await ai.listProviders()).find((entry) => entry.id === 'zai');
    expect(provider?.enabled).toBe(true);
    expect(provider?.credentialConfigured).toBe(true);
    const ids = ai.listModels({ provider: 'zai' }).map((model) => model.id);
    expect(ids).toContain('zai/glm-image');
    expect(ids).toContain('zai/cogview-4-250304');
    expect(ids).toContain('image-fast-zai');
  });
});

describe('library routing per provider', () => {
  it.each(PROVIDER_CASES.filter(({ id }) => id !== 'openai' && id !== 'anthropic'))(
    'lights %s up through its enable flag',
    async ({ id, flags }) => {
      const ai = offlineAi(flags);
      await ai.setCredential(id, { type: 'api-key', value: `sk-${id}` });

      const provider = (await ai.listProviders()).find((entry) => entry.id === id);
      expect(provider?.enabled).toBe(true);
      expect(provider?.credentialConfigured).toBe(true);
      expect(ai.listModels({ provider: id }).length).toBeGreaterThan(0);
    }
  );

  it.each(PROVIDER_CASES)(
    'routes generate and stream through %s',
    async ({ id, model, providerModel, flags }) => {
      const { adapter, calls } = recordingChatAdapter(id);
      const ai = offlineAi({
        ...flags,
        providers: { [id]: adapter },
        credentials: { [id]: { type: 'api-key', value: `sk-${id}` } }
      });

      const result = await ai.generate({ model, prompt: 'hello' });
      expect(result).toMatchObject({
        object: 'ai.generation',
        model,
        provider: id,
        content: `${id} reply`,
        usage: { inputTokens: 3, outputTokens: 5 },
        finishReason: 'stop'
      });
      expect(calls[0]?.providerModel).toBe(providerModel);
      expect(calls[0]?.credential?.value).toBe(`sk-${id}`);
      expect(calls[0]?.messages).toEqual([{ role: 'user', content: 'hello' }]);

      const events = [];
      for await (const event of ai.stream({ model, prompt: 'hello' })) {
        events.push(event);
      }
      expect(events).toEqual([
        { type: 'delta', text: `${id} reply` },
        { type: 'done', usage: { inputTokens: 3, outputTokens: 5 }, finishReason: 'stop' }
      ]);
    }
  );

  it('echoes the requested model id, whether canonical or alias', async () => {
    const { adapter, calls } = recordingChatAdapter('openai');
    const ai = offlineAi({ providers: { openai: adapter } });

    // Exact ids win over alias targets: requesting `openai/gpt-6.1-sol` must
    // not resolve to (and echo) the `coding-fast` alias that targets it.
    const canonical = await ai.generate({ model: 'openai/gpt-6.1-sol', prompt: 'hi' });
    expect(canonical.model).toBe('openai/gpt-6.1-sol');
    expect(canonical.provider).toBe('openai');

    const alias = await ai.generate({ model: 'coding-fast', prompt: 'hi' });
    expect(alias.model).toBe('coding-fast');
    expect(alias.provider).toBe('openai');

    expect(calls.map((call) => call.providerModel)).toEqual(['gpt-6.1-sol', 'gpt-6.1-sol']);
    const info = ai.listModels().find((model) => model.id === 'coding-fast');
    expect(info?.aliases).toContain('openai/gpt-6.1-sol');
  });
});
