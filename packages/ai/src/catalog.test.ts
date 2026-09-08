import { describe, expect, it } from 'vitest';
import { PROVIDER_CATALOG, getProviderDescriptor, isProviderEnabled } from './catalog.js';

describe('provider catalog', () => {
  it('covers every supported provider id', () => {
    expect(PROVIDER_CATALOG.map((provider) => provider.id)).toEqual(
      expect.arrayContaining([
        'openai',
        'anthropic',
        'codex',
        'openai-subscription',
        'zai-subscription',
        'zai-web'
      ])
    );
  });

  it('uses OAuth as the preferred auth for Claude and ChatGPT sign-in providers', () => {
    expect(getProviderDescriptor('anthropic')?.auth.preferred).toBe('oauth');
    expect(getProviderDescriptor('openai-subscription')?.auth).toMatchObject({
      preferred: 'oauth',
      oauth: { flow: 'authorization-code-pkce' }
    });
  });

  it('uses API-key auth for providers without OAuth support', () => {
    expect(getProviderDescriptor('openai')?.auth).toMatchObject({
      preferred: 'api-key',
      envVars: ['OPENAI_API_KEY']
    });
    expect(getProviderDescriptor('zai-subscription')?.auth).toMatchObject({
      preferred: 'api-key',
      envVars: ['ZAI_SUBSCRIPTION_API_KEY']
    });
    expect(getProviderDescriptor('zai-web')?.auth).toMatchObject({
      preferred: 'api-key',
      envVars: ['ZAI_WEB_API_KEY']
    });
  });

  it('returns undefined for unknown providers', () => {
    expect(getProviderDescriptor('not-a-provider')).toBeUndefined();
  });

  it('gates optional providers behind their enable flags', () => {
    const codex = getProviderDescriptor('codex')!;
    expect(isProviderEnabled(codex)).toBe(false);
    expect(isProviderEnabled(codex, { enableCodexProvider: true })).toBe(true);

    const zai = getProviderDescriptor('zai-subscription')!;
    expect(isProviderEnabled(zai)).toBe(false);
    expect(isProviderEnabled(zai, { enableZaiSubscriptionProvider: true })).toBe(true);

    const zaiWeb = getProviderDescriptor('zai-web')!;
    expect(isProviderEnabled(zaiWeb)).toBe(false);
    expect(isProviderEnabled(zaiWeb, { enableZaiWebProvider: true })).toBe(true);

    const chatgpt = getProviderDescriptor('openai-subscription')!;
    expect(isProviderEnabled(chatgpt)).toBe(false);
    expect(isProviderEnabled(chatgpt, { enableOpenAISubscriptionImageProvider: true })).toBe(true);

    const openai = getProviderDescriptor('openai')!;
    expect(isProviderEnabled(openai)).toBe(true);
  });
});
