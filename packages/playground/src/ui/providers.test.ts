import { describe, expect, it } from 'vitest';
import {
  providerCompany,
  providerDisplayName,
  providerKindLabel,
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
    expect(providerKindLabel({ kind: 'compat' })).toBe('Compatible');
    expect(providerKindLabel({ kind: 'web' })).toBe('Web session');
    expect(providerKindLabel({ kind: 'subscription' })).toBe('Plan / subs');
    expect(providerKindLabel({ kind: 'api' })).toBe('API');
    // Legacy shapes without a kind fall back to the API bucket.
    expect(providerKindLabel({})).toBe('API');
    expect(providerMethodLabel({ id: 'openai-compatible:groq', kind: 'compat', auth })).toBe(
      'API · metered'
    );
    expect(providerMethodLabel({ id: 'grok-web', kind: 'web', auth })).toBe('Web · session');
    expect(providerMethodLabel({ id: 'zai-subscription', kind: 'subscription', auth })).toBe(
      'API · plan'
    );
    expect(providerMethodLabel({ id: 'qwencloud', kind: 'api', auth })).toBe('API · plan/PAYG');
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
