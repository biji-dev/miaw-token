import { describe, expect, it } from 'vitest';
import { humanizeModelName, modelFamily } from './humanize';

describe('humanizeModelName', () => {
  it('strips the provider prefix and humanizes segments', () => {
    expect(humanizeModelName('zai/glm-5.3-flash')).toBe('GLM 5.3 Flash');
    expect(humanizeModelName('openai/gpt-6-astra')).toBe('GPT 6 Astra');
    expect(humanizeModelName('openai/gpt-6.1-sol')).toBe('GPT 6.1 Sol');
    expect(humanizeModelName('qwen-web/qwen3.8-max')).toBe('Qwen3.8 Max');
    expect(humanizeModelName('qwencloud/deepseek-v4-pro')).toBe('DeepSeek V4 Pro');
    expect(humanizeModelName('gemini-web/flash-lite')).toBe('Flash Lite');
  });

  it('merges single-digit version pairs and drops snapshot suffixes', () => {
    expect(humanizeModelName('anthropic/claude-sonnet-5-5')).toBe('Claude Sonnet 5.5');
    expect(humanizeModelName('anthropic/claude-opus-5-5')).toBe('Claude Opus 5.5');
    expect(humanizeModelName('anthropic/claude-opus-4-5-20251101')).toBe('Claude Opus 4.5');
    expect(humanizeModelName('openai/gpt-4-0613')).toBe('GPT 4');
    expect(humanizeModelName('chatgpt-web/gpt-5-6')).toBe('GPT 5.6');
  });

  it('drops month-year snapshot suffixes whole (Cohere Command A family)', () => {
    expect(humanizeModelName('cohere/command-a-plus-05-2026')).toBe('Command A Plus');
    expect(humanizeModelName('cohere/command-a-03-2025')).toBe('Command A');
    expect(humanizeModelName('cohere/command-a-reasoning-08-2025')).toBe('Command A Reasoning');
  });

  it('keeps brands and known acronyms intact', () => {
    expect(humanizeModelName('openai/chatgpt-image-latest')).toBe('ChatGPT Image Latest');
    expect(humanizeModelName('zai-web/GLM-5-Turbo')).toBe('GLM 5 Turbo');
    expect(humanizeModelName('openai/gpt-image-2.5-sunburst')).toBe('GPT Image 2.5 Sunburst');
    expect(humanizeModelName('openai/gpt-image-2.5-flare')).toBe('GPT Image 2.5 Flare');
    // Generic capitalization would yield "Flashx" — the internal caps come
    // from BRANDS, like MiniMax/MiMo.
    expect(humanizeModelName('zai/glm-5.3-flashx')).toBe('GLM 5.3 FlashX');
    expect(humanizeModelName('mimo/mimo-v2.6-flash')).toBe('MiMo V2.6 Flash');
    expect(humanizeModelName('mimo/mimo-v2.6-pro-ultraspeed')).toBe('MiMo V2.6 Pro UltraSpeed');
  });

  it('renders grok ids without a vendor prefix', () => {
    // Generic capitalization already yields the brand casing — no BRANDS
    // entry needed, unlike deepseek/mimo.
    expect(humanizeModelName('grok/grok-4.7')).toBe('Grok 4.7');
    expect(humanizeModelName('grok/grok-4.7-fast')).toBe('Grok 4.7 Fast');
    expect(humanizeModelName('grok/grok-4.6')).toBe('Grok 4.6');
  });

  it('renders kimi ids without a vendor prefix', () => {
    // Same as grok — generic capitalization already yields the brand casing.
    expect(humanizeModelName('kimi/kimi-k3')).toBe('Kimi K3');
    expect(humanizeModelName('kimi/kimi-k2.7-code')).toBe('Kimi K2.7 Code');
    expect(humanizeModelName('kimi/kimi-k2.7-code-highspeed')).toBe('Kimi K2.7 Code Highspeed');
  });

  it('renders hunyuan ids with the Hunyuan brand prefix', () => {
    // hy* ids don't repeat the brand, so the vendor slug becomes a prefix.
    expect(humanizeModelName('hunyuan/hy4-preview')).toBe('Hunyuan Hy4 Preview');
    expect(humanizeModelName('hunyuan/hy3')).toBe('Hunyuan Hy3');
    expect(humanizeModelName('hunyuan/hy3-preview')).toBe('Hunyuan Hy3 Preview');
  });

  it('renders minimax ids with the MiniMax internal capitalization', () => {
    // The brand word needs its internal caps from BRANDS — generic
    // capitalization would yield the wrong "Minimax".
    expect(humanizeModelName('minimax/MiniMax-M3')).toBe('MiniMax M3');
    expect(humanizeModelName('minimax/MiniMax-M2.7')).toBe('MiniMax M2.7');
  });

  it('renders mistral ids without a vendor prefix', () => {
    // Same as grok/kimi — generic capitalization already yields the brand
    // casing. Pinned to the curated ids: the Large flagship carries its
    // generation number while Medium 3.5 keeps its version.
    expect(humanizeModelName('mistral/mistral-large-4')).toBe('Mistral Large 4');
    expect(humanizeModelName('mistral/mistral-medium-3.5')).toBe('Mistral Medium 3.5');
  });

  it('renders nim ids with the NVIDIA prefix and no MoE size suffixes', () => {
    // Pinned to the LIVE curated spellings (verified 2026-10-04): the
    // 550b-a55b / 30b-a3b MoE parameter-count suffixes drop so the display
    // name reads like the family, while the vendor prefix survives (the
    // model name doesn't repeat it).
    expect(humanizeModelName('nim/nvidia/nemotron-3-ultra-550b-a55b')).toBe(
      'NVIDIA Nemotron 3 Ultra'
    );
    expect(humanizeModelName('nim/nvidia/nemotron-3.5-lightning-30b-a3b')).toBe(
      'NVIDIA Nemotron 3.5 Lightning'
    );
  });

  it('groups aggregator vendor/model ids by their vendor prefix', () => {
    // A vendor that repeats in the model name is dropped…
    expect(humanizeModelName('openrouter/deepseek/deepseek-v4.1-flash')).toBe('DeepSeek V4.1 Flash');
    expect(humanizeModelName('openrouter/xiaomi/mimo-v2.6-flash')).toBe('Xiaomi MiMo V2.6 Flash');
    expect(humanizeModelName('openrouter/qwen/qwen3.8-27b:free')).toBe('Qwen3.8 27b Free');
    // …one that doesn't becomes a brand prefix.
    expect(humanizeModelName('openrouter/z-ai/glm-5.3-flash')).toBe('Z.AI GLM 5.3 Flash');
    expect(humanizeModelName('openrouter/x-ai/grok-4.7')).toBe('xAI Grok 4.7');
    expect(humanizeModelName('openrouter/moonshotai/kimi-k3')).toBe('Moonshot AI Kimi K3');
    expect(humanizeModelName('openrouter/stealth/space-bunny-alpha')).toBe('Stealth Space Bunny Alpha');
    expect(humanizeModelName('openrouter/nvidia/nemotron-3-ultra-550b-a55b:free')).toBe(
      'NVIDIA Nemotron 3 Ultra Free'
    );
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
    expect(modelFamily('grok/grok-4.7')).toBe('Grok');
    expect(modelFamily('grok/grok-4.7-fast')).toBe('Grok Fast');
    // Kimi's single-letter version prefixes drop instead of collapsing to
    // "K" — same per-variant families as the mimo line.
    expect(modelFamily('kimi/kimi-k3')).toBe('Kimi');
    expect(modelFamily('kimi/kimi-k2.7-code')).toBe('Kimi Code');
    expect(modelFamily('kimi/kimi-k2.7-code-highspeed')).toBe('Kimi Code Highspeed');
    // Tencent's "Hy" version marker drops the same way; the preview variant
    // word stays, mirroring kimi's -code families.
    expect(modelFamily('hunyuan/hy4-preview')).toBe('Hunyuan Preview');
    expect(modelFamily('hunyuan/hy3')).toBe('Hunyuan');
    expect(modelFamily('hunyuan/hy3-preview')).toBe('Hunyuan Preview');
    // MiniMax's single-letter "M" version marker drops like Kimi's K3 — the
    // brand word carries the family.
    expect(modelFamily('minimax/MiniMax-M3')).toBe('MiniMax');
    expect(modelFamily('minimax/MiniMax-M2.7')).toBe('MiniMax');
    // Mistral's version suffixes drop, leaving Large/Medium line families.
    expect(modelFamily('mistral/mistral-large-4')).toBe('Mistral Large');
    expect(modelFamily('mistral/mistral-medium-3.5')).toBe('Mistral Medium');
    // NVIDIA ids group by their vendor segment (nim/nvidia/… is 3 segments).
    expect(modelFamily('nim/nvidia/nemotron-3-ultra-550b-a55b')).toBe('NVIDIA');
  });

  it('falls back to the humanized name when nothing version-like remains', () => {
    expect(modelFamily('chatgpt-web/research')).toBe('Research');
    expect(modelFamily('gemini-web/flash-lite')).toBe('Flash Lite');
  });

  it('uses the vendor segment as the family for aggregator ids', () => {
    expect(modelFamily('openrouter/deepseek/deepseek-v4.1-flash')).toBe('DeepSeek');
    expect(modelFamily('openrouter/deepseek/deepseek-v4-pro')).toBe('DeepSeek');
    expect(modelFamily('openrouter/z-ai/glm-5.3-flash')).toBe('Z.AI');
    expect(modelFamily('openrouter/openai/gpt-6.1-sol')).toBe('OpenAI');
    expect(modelFamily('openrouter/z-ai/glm-5.3-prime')).toBe('Z.AI');
    expect(modelFamily('openrouter/mistralai/mistral-large-4-0')).toBe('Mistral AI');
    expect(modelFamily('openrouter/nvidia/nemotron-3-ultra-550b-a55b:free')).toBe('NVIDIA');
  });
});
