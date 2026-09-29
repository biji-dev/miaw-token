import { describe, expect, it } from 'vitest';
import { humanizeModelName, modelFamily } from './humanize';

describe('humanizeModelName', () => {
  it('strips the provider prefix and humanizes segments', () => {
    expect(humanizeModelName('zai/glm-5.3-flash')).toBe('GLM 5.3 Flash');
    expect(humanizeModelName('openai/gpt-5.5')).toBe('GPT 5.5');
    expect(humanizeModelName('qwen-web/qwen3.8-max')).toBe('Qwen3.8 Max');
    expect(humanizeModelName('qwencloud/deepseek-v4-pro')).toBe('DeepSeek V4 Pro');
    expect(humanizeModelName('gemini-web/flash-lite')).toBe('Flash Lite');
  });

  it('merges single-digit version pairs and drops snapshot suffixes', () => {
    expect(humanizeModelName('anthropic/claude-sonnet-4-6')).toBe('Claude Sonnet 4.6');
    expect(humanizeModelName('anthropic/claude-opus-4-5-20251101')).toBe('Claude Opus 4.5');
    expect(humanizeModelName('openai/gpt-4-0613')).toBe('GPT 4');
    expect(humanizeModelName('chatgpt-web/gpt-5-6')).toBe('GPT 5.6');
  });

  it('keeps brands and known acronyms intact', () => {
    expect(humanizeModelName('openai/chatgpt-image-latest')).toBe('ChatGPT Image Latest');
    expect(humanizeModelName('zai-web/GLM-5-Turbo')).toBe('GLM 5 Turbo');
    expect(humanizeModelName('openai/gpt-image-2.5-sunburst')).toBe('GPT Image 2.5 Sunburst');
    expect(humanizeModelName('mimo/mimo-v2.6-flash')).toBe('MiMo V2.6 Flash');
    expect(humanizeModelName('mimo/mimo-v2.6-pro-ultraspeed')).toBe('MiMo V2.6 Pro UltraSpeed');
  });
});

describe('modelFamily', () => {
  it('strips versions so a model line shares one family', () => {
    expect(modelFamily('anthropic/claude-opus-4-8')).toBe('Claude Opus');
    expect(modelFamily('openai/gpt-6-astra')).toBe('GPT Astra');
    expect(modelFamily('zai/glm-5.3-flash')).toBe('GLM Flash');
    expect(modelFamily('zai/glm-5.3')).toBe('GLM');
    expect(modelFamily('qwen-web/qwen3.8-max')).toBe('Qwen Max');
    expect(modelFamily('qwencloud/deepseek-v4-pro')).toBe('DeepSeek Pro');
    expect(modelFamily('mimo/mimo-v2.6-pro-ultraspeed')).toBe('MiMo Pro UltraSpeed');
    expect(modelFamily('openai/gpt-4o')).toBe('GPT');
  });

  it('falls back to the humanized name when nothing version-like remains', () => {
    expect(modelFamily('chatgpt-web/research')).toBe('Research');
    expect(modelFamily('gemini-web/flash-lite')).toBe('Flash Lite');
  });
});
