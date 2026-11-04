import { describe, expect, it } from 'vitest';
import { createDefaultProviders } from '@miaw-token/core';
import { PROVIDER_CATALOG, getProviderDescriptor, isProviderEnabled } from './catalog.js';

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

describe('provider catalog', () => {
  it('matches the provider set core can construct, in both directions', () => {
    const coreProviderIds = Object.keys(createDefaultProviders(ALL_FLAGS_ON)).sort();
    expect(PROVIDER_CATALOG.map((provider) => provider.id).sort()).toEqual(coreProviderIds);
  });

  it('uses OAuth as the preferred auth for Claude and ChatGPT sign-in providers', () => {
    expect(getProviderDescriptor('anthropic')?.auth.preferred).toBe('oauth');
    expect(getProviderDescriptor('openai-subscription')?.auth).toMatchObject({
      preferred: 'oauth',
      oauth: { flow: 'authorization-code-pkce' }
    });
  });

  it('classifies every connector with the kind clients filter by', () => {    const byKind: Record<string, string[]> = {};
    for (const provider of PROVIDER_CATALOG) {
      (byKind[provider.kind] ??= []).push(provider.id);
    }

    expect(new Set(byKind.api ?? [])).toEqual(
      new Set([
        'openai', 'anthropic', 'gemini', 'deepseek', 'grok', 'kimi', 'hunyuan', 'minimax',
        'mistral', 'cohere', 'perplexity', 'nim', 'qwencloud', 'zai', 'openrouter', 'mimo'
      ])
    );
    expect(new Set(byKind.subscription ?? [])).toEqual(
      new Set(['codex', 'openai-subscription', 'zai-subscription', 'minimax-token-plan', 'qoder'])
    );
    expect(new Set(byKind.web ?? [])).toEqual(
      new Set([
        'zai-web', 'qwen-web', 'chatgpt-web', 'gemini-web', 'qwencloud-web', 'deepseek-web',
        'grok-web', 'kimi-web', 'mimo-web', 'minimax-web', 'qoder-web'
      ])
    );
    expect(byKind.compat).toEqual(['openai-compatible']);
  });

  it('ships a short config-relevant summary for every connector', () => {
    for (const provider of PROVIDER_CATALOG) {
      expect(provider.summary, `${provider.id} summary`).toBeDefined();
      expect((provider.summary ?? '').length, `${provider.id} summary length`).toBeGreaterThan(20);
      // Compact UI surfaces — one line, not a paragraph.
      expect((provider.summary ?? '').length, `${provider.id} summary length`).toBeLessThanOrEqual(90);
      expect(provider.summary).not.toMatch(/\.\s+[A-Z]/);
    }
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
    expect(getProviderDescriptor('qwen-web')?.auth).toMatchObject({
      preferred: 'api-key',
      envVars: ['QWEN_WEB_TOKEN']
    });
    expect(getProviderDescriptor('chatgpt-web')?.auth).toMatchObject({
      preferred: 'api-key',
      envVars: ['CHATGPT_WEB_SESSION']
    });
    expect(getProviderDescriptor('gemini-web')?.auth).toMatchObject({
      preferred: 'api-key',
      envVars: ['GEMINI_WEB_SESSION']
    });
    expect(getProviderDescriptor('qwencloud')?.auth).toMatchObject({
      preferred: 'api-key',
      envVars: ['QWENCLOUD_API_KEY']
    });
    expect(getProviderDescriptor('qwencloud-web')?.auth).toMatchObject({
      preferred: 'api-key',
      envVars: ['QWENCLOUD_WEB_SESSION']
    });
    expect(getProviderDescriptor('deepseek')?.auth).toMatchObject({
      preferred: 'api-key',
      envVars: ['DEEPSEEK_API_KEY']
    });
    expect(getProviderDescriptor('deepseek-web')?.auth).toMatchObject({
      preferred: 'api-key',
      envVars: ['DEEPSEEK_WEB_TOKEN']
    });
    expect(getProviderDescriptor('mimo')?.auth).toMatchObject({
      preferred: 'api-key',
      envVars: ['MIMO_API_KEY']
    });
    expect(getProviderDescriptor('openrouter')?.auth).toMatchObject({
      preferred: 'api-key',
      envVars: ['OPENROUTER_API_KEY']
    });
    expect(getProviderDescriptor('grok')?.auth).toMatchObject({
      preferred: 'api-key',
      envVars: ['XAI_API_KEY']
    });
    expect(getProviderDescriptor('grok-web')?.auth).toMatchObject({
      preferred: 'api-key',
      envVars: ['GROK_WEB_SESSION']
    });
    expect(getProviderDescriptor('kimi-web')?.auth).toMatchObject({
      preferred: 'api-key',
      envVars: ['KIMI_WEB_TOKEN']
    });
    expect(getProviderDescriptor('mimo-web')?.auth).toMatchObject({
      preferred: 'api-key',
      envVars: ['MIMO_WEB_TOKEN', 'MIMO_WEB_SESSION']
    });
    expect(getProviderDescriptor('kimi')?.auth).toMatchObject({
      preferred: 'api-key',
      envVars: ['KIMI_API_KEY']
    });
    expect(getProviderDescriptor('qoder')?.auth).toMatchObject({
      preferred: 'api-key',
      envVars: ['QODER_API_KEY']
    });
    expect(getProviderDescriptor('qoder-web')?.auth).toMatchObject({
      preferred: 'api-key',
      envVars: ['QODER_WEB_PAT']
    });
    expect(getProviderDescriptor('hunyuan')?.auth).toMatchObject({
      preferred: 'api-key',
      envVars: ['HUNYUAN_API_KEY']
    });
    expect(getProviderDescriptor('minimax')?.auth).toMatchObject({
      preferred: 'api-key',
      envVars: ['MINIMAX_API_KEY']
    });
    expect(getProviderDescriptor('minimax-token-plan')?.auth).toMatchObject({
      preferred: 'api-key',
      envVars: ['MINIMAX_TOKEN_PLAN_API_KEY']
    });
    expect(getProviderDescriptor('minimax-web')?.auth).toMatchObject({
      preferred: 'api-key',
      envVars: ['MINIMAX_WEB_TOKEN']
    });
    expect(getProviderDescriptor('mistral')?.auth).toMatchObject({
      preferred: 'api-key',
      envVars: ['MISTRAL_API_KEY']
    });
    expect(getProviderDescriptor('cohere')?.auth).toMatchObject({
      preferred: 'api-key',
      envVars: ['COHERE_API_KEY']
    });
    expect(getProviderDescriptor('perplexity')?.auth).toMatchObject({
      preferred: 'api-key',
      envVars: ['PERPLEXITY_API_KEY']
    });
    expect(getProviderDescriptor('nim')?.auth).toMatchObject({
      preferred: 'api-key',
      envVars: ['NVIDIA_API_KEY']
    });
    expect(getProviderDescriptor('openai-compatible')?.auth).toMatchObject({
      preferred: 'api-key',
      envVars: ['OPENAI_COMPATIBLE_API_KEY']
    });
  });

  it('claims chat, stream, the image + audio surfaces for the openai-compatible catalog entry', () => {
    // The bare entry claims the image surface broadly: preset dialects cover
    // together/siliconflow/novita and the passthrough serves any custom host
    // implementing /v1/images/generations (named-endpoint cards refine this
    // per endpoint in openai-compatible-endpoints.test.ts). Edit-campaign E5
    // (2026-10-13): the edit flag joins where the doc-verified Kontext lanes
    // ship (siliconflow + together). Part C C-3 (2026-10-28): the speech
    // halves + audio-input join the same convention — the lane serves them
    // on some preset or custom host (deepinfra Voxtral + siliconflow
    // Qwen3-Omni; the input_audio passthrough), per-endpoint cards stay the
    // preset-gated truth.
    expect(getProviderDescriptor('openai-compatible')?.capabilities).toEqual([
      'chat',
      'stream',
      'image-generation',
      'image-edit',
      'speech-generation',
      'speech-transcription',
      'audio-input'
    ]);
  });

  it('claims chat, stream, image-generation and image-edit for the grok catalog entry', () => {
    // Edit-campaign round E1 (2026-10-13): the grok image static gains the
    // edit lane, mirroring the openai descriptor's capability ordering.
    // Audio Phase 1 (2026-10-26): the model-less /v1/tts + /v1/stt lanes add
    // both speech capabilities.
    expect(getProviderDescriptor('grok')?.capabilities).toEqual([
      'chat',
      'stream',
      'image-generation',
      'image-edit',
      'speech-generation',
      'speech-transcription'
    ]);
  });

  it('claims chat, stream, messages, image-generation and image-edit for both minimax catalog entries', () => {
    // Edit-campaign round E2 (2026-10-13): minimax + the token-plan twin gain
    // subject_reference editing on the same image-01 statics. Audio Phase 1
    // (2026-10-26): both entries gain speech-generation (t2a_v2; ASR is the
    // documented upstream non-goal).
    expect(getProviderDescriptor('minimax')?.capabilities).toEqual([
      'chat',
      'stream',
      'messages',
      'image-generation',
      'image-edit',
      'speech-generation'
    ]);
    expect(getProviderDescriptor('minimax-token-plan')?.capabilities).toEqual([
      'chat',
      'stream',
      'messages',
      'image-generation',
      'image-edit',
      'speech-generation'
    ]);
  });

  it('claims image-generation, image-edit and speech-generation for the gemini catalog entry', () => {
    // Edit-campaign round E3 (2026-10-13): the Interactions-API connector
    // gains reference-block editing on the same statics (inline base64 refs).
    // Audio Phase 2 (2026-10-27): TTS rides the SAME interactions endpoint.
    expect(getProviderDescriptor('gemini')?.capabilities).toEqual([
      'image-generation',
      'image-edit',
      'speech-generation'
    ]);
  });

  it('claims chat, stream, image-generation and image-edit for the openrouter catalog entry', () => {
    // Edit-campaign round E6 (2026-10-13): the aggregator image statics gain
    // the edit lane on the same images endpoint. Audio Phase 1 (2026-10-26):
    // the announced Audio APIs lanes (drifted model set) add both speech
    // capabilities. Part C (2026-10-27): verbatim input_audio passthrough on
    // a curated audio-in shortlist adds 'audio-input'. 2026-11-04 (M4
    // sweep): OR dropped its whole TTS/ASR lane — the speech capabilities
    // leave with the dead statics (native connectors cover TTS/ASR);
    // audio-input stays (the C-1 shortlist all re-verified live).
    expect(getProviderDescriptor('openrouter')?.capabilities).toEqual([
      'chat',
      'stream',
      'image-generation',
      'image-edit',
      'audio-input'
    ]);
  });

  it('claims audio-input for the C-2 native-dialect catalog entries (qwencloud, mimo, nim)', () => {
    // Part C C-2 (2026-10-28): the three native dialects join the audio-input
    // set — qwencloud omni (data-URL translation), the mimo V2.6 chat trio
    // (verbatim), nim omni (audio_url re-type).
    expect(getProviderDescriptor('qwencloud')?.capabilities).toEqual([
      'chat',
      'stream',
      'messages',
      'image-generation',
      'image-edit',
      'speech-generation',
      'speech-transcription',
      'audio-input'
    ]);
    expect(getProviderDescriptor('mimo')?.capabilities).toEqual([
      'chat',
      'stream',
      'speech-generation',
      'speech-transcription',
      'audio-input'
    ]);
    expect(getProviderDescriptor('nim')?.capabilities).toEqual([
      'chat',
      'stream',
      'image-generation',
      'audio-input'
    ]);
  });

  it('claims chat, stream, messages, image-generation and image-edit for the minimax-web catalog entry', () => {
    // Edit-campaign round E7 (2026-10-26): the agentic input_urls i2i lane on
    // the same image-01 static (public http(s) URL references only).
    expect(getProviderDescriptor('minimax-web')?.capabilities).toEqual([
      'chat',
      'stream',
      'messages',
      'image-generation',
      'image-edit'
    ]);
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

    const qwenWeb = getProviderDescriptor('qwen-web')!;
    expect(isProviderEnabled(qwenWeb)).toBe(false);
    expect(isProviderEnabled(qwenWeb, { enableQwenWebProvider: true })).toBe(true);

    const chatgptWeb = getProviderDescriptor('chatgpt-web')!;
    expect(isProviderEnabled(chatgptWeb)).toBe(false);
    expect(isProviderEnabled(chatgptWeb, { enableChatgptWebProvider: true })).toBe(true);

    const geminiWeb = getProviderDescriptor('gemini-web')!;
    expect(isProviderEnabled(geminiWeb)).toBe(false);
    expect(isProviderEnabled(geminiWeb, { enableGeminiWebProvider: true })).toBe(true);

    const qwencloud = getProviderDescriptor('qwencloud')!;
    expect(isProviderEnabled(qwencloud)).toBe(false);
    expect(isProviderEnabled(qwencloud, { enableQwencloudProvider: true })).toBe(true);

    const qwencloudWeb = getProviderDescriptor('qwencloud-web')!;
    expect(isProviderEnabled(qwencloudWeb)).toBe(false);
    expect(isProviderEnabled(qwencloudWeb, { enableQwencloudWebProvider: true })).toBe(true);

    const deepseek = getProviderDescriptor('deepseek')!;
    expect(isProviderEnabled(deepseek)).toBe(false);
    expect(isProviderEnabled(deepseek, { enableDeepseekProvider: true })).toBe(true);

    const deepseekWeb = getProviderDescriptor('deepseek-web')!;
    expect(isProviderEnabled(deepseekWeb)).toBe(false);
    expect(isProviderEnabled(deepseekWeb, { enableDeepseekWebProvider: true })).toBe(true);

    const mimo = getProviderDescriptor('mimo')!;
    expect(isProviderEnabled(mimo)).toBe(false);
    expect(isProviderEnabled(mimo, { enableMimoProvider: true })).toBe(true);

    const openrouter = getProviderDescriptor('openrouter')!;
    expect(isProviderEnabled(openrouter)).toBe(false);
    expect(isProviderEnabled(openrouter, { enableOpenrouterProvider: true })).toBe(true);

    const grok = getProviderDescriptor('grok')!;
    expect(isProviderEnabled(grok)).toBe(false);
    expect(isProviderEnabled(grok, { enableGrokProvider: true })).toBe(true);

    const grokWeb = getProviderDescriptor('grok-web')!;
    expect(isProviderEnabled(grokWeb)).toBe(false);
    expect(isProviderEnabled(grokWeb, { enableGrokWebProvider: true })).toBe(true);

    const kimiWeb = getProviderDescriptor('kimi-web')!;
    expect(isProviderEnabled(kimiWeb)).toBe(false);
    expect(isProviderEnabled(kimiWeb, { enableKimiWebProvider: true })).toBe(true);

    const mimoWeb = getProviderDescriptor('mimo-web')!;
    expect(isProviderEnabled(mimoWeb)).toBe(false);
    expect(isProviderEnabled(mimoWeb, { enableMimoWebProvider: true })).toBe(true);

    const kimi = getProviderDescriptor('kimi')!;
    expect(isProviderEnabled(kimi)).toBe(false);
    expect(isProviderEnabled(kimi, { enableKimiProvider: true })).toBe(true);

    const qoder = getProviderDescriptor('qoder')!;
    expect(isProviderEnabled(qoder)).toBe(false);
    expect(isProviderEnabled(qoder, { enableQoderProvider: true })).toBe(true);

    const qoderWeb = getProviderDescriptor('qoder-web')!;
    expect(isProviderEnabled(qoderWeb)).toBe(false);
    expect(isProviderEnabled(qoderWeb, { enableQoderWebProvider: true })).toBe(true);

    const hunyuan = getProviderDescriptor('hunyuan')!;
    expect(isProviderEnabled(hunyuan)).toBe(false);
    expect(isProviderEnabled(hunyuan, { enableHunyuanProvider: true })).toBe(true);

    const minimax = getProviderDescriptor('minimax')!;
    expect(isProviderEnabled(minimax)).toBe(false);
    expect(isProviderEnabled(minimax, { enableMinimaxProvider: true })).toBe(true);

    const minimaxTokenPlan = getProviderDescriptor('minimax-token-plan')!;
    expect(isProviderEnabled(minimaxTokenPlan)).toBe(false);
    expect(isProviderEnabled(minimaxTokenPlan, { enableMinimaxTokenPlanProvider: true })).toBe(true);

    const minimaxWeb = getProviderDescriptor('minimax-web')!;
    expect(isProviderEnabled(minimaxWeb)).toBe(false);
    expect(isProviderEnabled(minimaxWeb, { enableMinimaxWebProvider: true })).toBe(true);

    const mistral = getProviderDescriptor('mistral')!;
    expect(isProviderEnabled(mistral)).toBe(false);
    expect(isProviderEnabled(mistral, { enableMistralProvider: true })).toBe(true);

    const cohere = getProviderDescriptor('cohere')!;
    expect(isProviderEnabled(cohere)).toBe(false);
    expect(isProviderEnabled(cohere, { enableCohereProvider: true })).toBe(true);

    const perplexity = getProviderDescriptor('perplexity')!;
    expect(isProviderEnabled(perplexity)).toBe(false);
    expect(isProviderEnabled(perplexity, { enablePerplexityProvider: true })).toBe(true);

    const nim = getProviderDescriptor('nim')!;
    expect(isProviderEnabled(nim)).toBe(false);
    expect(isProviderEnabled(nim, { enableNvidiaProvider: true })).toBe(true);

    const gemini = getProviderDescriptor('gemini')!;
    expect(isProviderEnabled(gemini)).toBe(false);
    expect(isProviderEnabled(gemini, { enableGeminiProvider: true })).toBe(true);

    const zaiPayg = getProviderDescriptor('zai')!;
    expect(isProviderEnabled(zaiPayg)).toBe(false);
    expect(isProviderEnabled(zaiPayg, { enableZaiProvider: true })).toBe(true);

    const compat = getProviderDescriptor('openai-compatible')!;
    expect(isProviderEnabled(compat)).toBe(false);
    expect(isProviderEnabled(compat, { enableOpenaiCompatibleProvider: true })).toBe(true);

    const chatgpt = getProviderDescriptor('openai-subscription')!;
    expect(isProviderEnabled(chatgpt)).toBe(false);
    expect(isProviderEnabled(chatgpt, { enableOpenAISubscriptionImageProvider: true })).toBe(true);

    const openai = getProviderDescriptor('openai')!;
    expect(isProviderEnabled(openai)).toBe(true);
  });
});

describe('hunyuan image-edit capability (E4)', () => {
  it('claims chat, stream, messages, image-generation and image-edit for the hunyuan catalog entry', () => {
    // Edit-campaign round E4 (2026-10-24): hy-image-v3 reference-conditioned
    // editing + the hy-image-v3.5-preview chat-protocol lane on the same
    // connector.
    expect(getProviderDescriptor('hunyuan')?.capabilities).toEqual([
      'chat',
      'stream',
      'messages',
      'image-generation',
      'image-edit'
    ]);
  });
});
