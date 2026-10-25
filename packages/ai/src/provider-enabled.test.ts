import { describe, expect, it } from 'vitest';
import type { CredentialStore, ProviderAdapter } from '@miaw-token/core';
import { ProviderDisabledError } from '@miaw-token/core';
import { MiawAI } from './miaw-ai.js';

const emptyFallbackStore: CredentialStore = { getCredential: () => undefined };

function fakeChatProvider(id: string): ProviderAdapter {
  return {
    id,
    chatCompletion: async (request) => ({
      id: 'chat_1',
      model: request.providerModel,
      content: 'ok',
      usage: { inputTokens: 1, outputTokens: 1 }
    })
  };
}

function buildAi(options: Parameters<typeof MiawAI>[0] = {}) {
  return new MiawAI({
    providers: { openai: fakeChatProvider('openai') },
    registry: [{ id: 'openai/mini', provider: 'openai', providerModel: 'mini' }],
    runtimeCredentials: { env: {} },
    fallbackCredentialStore: emptyFallbackStore,
    ...options
  });
}

describe('runtime provider enable/disable', () => {
  it('disables a provider: hidden from models, refused at dispatch, flagged in listProviders', async () => {
    const ai = buildAi();

    expect(ai.listModels().map((model) => model.id)).toContain('openai/mini');

    ai.setProviderEnabled('openai', false);

    const providers = await ai.listProviders();
    const openai = providers.find((provider) => provider.id === 'openai');
    expect(openai?.enabled).toBe(false);
    expect(openai?.enabledOverridden).toBe(true);

    expect(ai.listModels().map((model) => model.id)).not.toContain('openai/mini');

    const failure = await ai
      .generate({ model: 'openai/mini', prompt: 'hi' })
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ProviderDisabledError);
    expect((failure as ProviderDisabledError).code).toBe('provider_disabled');
    expect((failure as ProviderDisabledError).statusCode).toBe(409);
  });

  it('clearProviderEnabled returns the provider to the env default and models come back', async () => {
    const ai = buildAi();
    ai.setProviderEnabled('openai', false);
    ai.clearProviderEnabled('openai');

    const openai = (await ai.listProviders()).find((provider) => provider.id === 'openai');
    expect(openai?.enabled).toBe(true);
    expect(openai?.enabledOverridden).toBeUndefined();
    expect(ai.listModels().map((model) => model.id)).toContain('openai/mini');

    const result = await ai.generate({ model: 'openai/mini', prompt: 'hi' });
    expect(result.content).toBe('ok');
  });

  it('notifies the host with the full override map after every change', () => {
    const changes: Record<string, boolean>[] = [];
    const ai = buildAi({ onProviderEnabledChange: (overrides) => changes.push(overrides) });

    ai.setProviderEnabled('openai', false);
    ai.setProviderEnabled('openai', true);
    ai.clearProviderEnabled('openai');

    expect(changes).toEqual([{ openai: false }, { openai: true }, {}]);
  });

  it('reports every catalog kind so clients can filter without local tables', async () => {
    const ai = buildAi();
    const providers = await ai.listProviders();

    expect(providers.find((provider) => provider.id === 'grok-web')?.kind).toBe('web');
    expect(providers.find((provider) => provider.id === 'deepseek')?.kind).toBe('api');
    expect(providers.find((provider) => provider.id === 'codex')?.kind).toBe('subscription');
    expect(providers.find((provider) => provider.id === 'openai-compatible')?.kind).toBe('compat');
    // enableEnvVar rides along so no client ever re-derives it.
    expect(providers.find((provider) => provider.id === 'deepseek')?.enableEnvVar).toBe(
      'ENABLE_DEEPSEEK_PROVIDER'
    );
  });

  it('a runtime enable cannot resurrect a provider the env opted out of', async () => {
    const ai = buildAi();

    ai.setProviderEnabled('deepseek', true);
    const deepseek = (await ai.listProviders()).find((provider) => provider.id === 'deepseek');
    // Env default is off (no enableDeepseekProvider), so enabled stays honest…
    expect(deepseek?.enabled).toBe(false);
    // …while the override is still recorded for when the env flips on.
    expect(deepseek?.enabledOverridden).toBe(true);
  });

  it('rejects enable toggles for unknown providers', () => {
    const ai = buildAi();
    expect(() => ai.setProviderEnabled('not-a-provider', false)).toThrow(/Unknown provider/);
  });
});
