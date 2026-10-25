import { describe, expect, it } from 'vitest';
import {
  providerBilling,
  providerCompany,
  providerDisplayName,
  providerKindBadges,
  providerLinks,
  providerMethodLabel
} from './providers.js';

describe('openai-compatible playground grouping', () => {
  it('groups the bare provider and every endpoint under one company', () => {
    for (const id of [
      'openai-compatible',
      'openai-compatible:groq',
      'openai-compatible:work-vllm'
    ]) {
      expect(providerCompany(id).id).toBe('openai-compatible');
    }
    expect(providerCompany('openai-compatible').displayName).toBe('OpenAI-compatible');
  });

  it('labels preset endpoints by host and custom endpoints by name', () => {
    expect(providerDisplayName('openai-compatible:groq')).toBe('Groq');
    expect(providerDisplayName('openai-compatible:work-vllm')).toBe('work-vllm');
  });

  it('derives category and method labels from the server-side kind', () => {
    const auth = { preferred: 'api-key' as const };
    // A provider card collapses its connectors' kinds to deduped badges.
    expect(
      providerKindBadges([
        { kind: 'subscription' },
        { kind: 'api' },
        { kind: 'web' },
        { kind: 'api' }
      ])
    ).toEqual(['API', 'Plan', 'Web']);
    expect(providerKindBadges([{}])).toEqual(['API']);
    expect(providerMethodLabel({ id: 'openai-compatible:groq', kind: 'compat', auth })).toBe(
      'API · metered'
    );
    expect(providerMethodLabel({ id: 'grok-web', kind: 'web', auth })).toBe('Web · session');
    expect(providerMethodLabel({ id: 'zai-subscription', kind: 'subscription', auth })).toBe(
      'API · plan'
    );
    expect(providerMethodLabel({ id: 'qwencloud', kind: 'api', auth })).toBe('API · plan/PAYG');
  });

  it('marks the dual-credential anthropic connector with both tiers', () => {
    // OAuth subscription quota AND a pay-as-you-go console key, one surface.
    expect(providerBilling('anthropic')).toBe('both');
    expect(
      providerMethodLabel({ id: 'anthropic', kind: 'api', auth: { preferred: 'oauth' } })
    ).toBe('OAuth/API · subs/PAYG');
    expect(providerLinks('anthropic')).toMatchObject({
      docs: '/docs/claude-oauth',
      setup: { url: 'https://console.anthropic.com/settings/keys' }
    });
  });

  it('links every card to the shared guide, with preset signup pages', () => {
    expect(providerLinks('openai-compatible:groq')).toMatchObject({
      docs: '/docs/openai-compatible',
      setup: { url: 'https://console.groq.com/keys' }
    });
    expect(providerLinks('openai-compatible:work-vllm')).toMatchObject({
      docs: '/docs/openai-compatible'
    });
  });
});
