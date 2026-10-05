import { describe, expect, it } from 'vitest';
import {
  providerCompany,
  providerDisplayName,
  providerEnableVar,
  providerLinks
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

  it('reports the shared enable flag for the whole family', () => {
    expect(providerEnableVar('openai-compatible')).toBe('ENABLE_OPENAI_COMPATIBLE_PROVIDER');
    expect(providerEnableVar('openai-compatible:groq')).toBe('ENABLE_OPENAI_COMPATIBLE_PROVIDER');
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
