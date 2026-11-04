import { describe, expect, it } from 'vitest';
import type { CredentialStore } from '@miaw-token/core';
import { openAICompatibleEndpointDescriptors } from './openai-compatible-endpoints.js';
import { MiawAI } from './miaw-ai.js';

const emptyFallbackStore: CredentialStore = { getCredential: () => undefined };

describe('openAICompatibleEndpointDescriptors', () => {
  it('synthesizes nothing when nothing is configured', () => {
    expect(openAICompatibleEndpointDescriptors({})).toEqual([]);
  });

  it('skips the bare env single endpoint (the static catalog entry covers it)', () => {
    const descriptors = openAICompatibleEndpointDescriptors({
      baseUrl: 'https://api.groq.com/openai/v1'
    });
    expect(descriptors).toEqual([]);
  });

  it('builds a descriptor per config-file endpoint with its own key env', () => {
    const [groq, vllm] = openAICompatibleEndpointDescriptors({
      endpoints: [
        { name: 'groq' },
        { name: 'work-vllm', baseUrl: 'http://10.0.0.5:8000/v1', keyEnv: 'WORK_VLLM_API_KEY' }
      ]
    });

    expect(groq).toMatchObject({
      id: 'openai-compatible:groq',
      displayName: 'Groq',
      auth: { preferred: 'api-key', envVars: ['GROQ_API_KEY'] },
      capabilities: ['chat', 'stream', 'speech-generation', 'speech-transcription'],
      defaultEnabled: true
    });
    expect(groq!.description).toContain('https://api.groq.com/openai/v1');

    expect(vllm).toMatchObject({
      id: 'openai-compatible:work-vllm',
      displayName: 'work-vllm',
      auth: { envVars: ['WORK_VLLM_API_KEY'] },
      // Custom/self-hosted endpoints (no presetId) claim the image + audio
      // surfaces — the passthrough dialects serve any host implementing
      // the routes (audio-input included, Part C C-3: the input_audio
      // passthrough).
      capabilities: [
        'chat',
        'stream',
        'image-generation',
        'speech-generation',
        'speech-transcription',
        'audio-input'
      ],
      defaultEnabled: true
    });
  });

  it('claims image-generation only where the dialect table (or passthrough) covers the endpoint', () => {
    // Doc-verified 2026-10-10 semantics: together (dialect table) and custom
    // work-vllm (passthrough) claim the surface; groq lists no image
    // endpoints upstream, so it stays chat-only. Edit-campaign E5
    // (2026-10-13): siliconflow and together also claim image-edit (the
    // doc-verified Kontext lanes); novita's OpenAI-compat lane has no
    // documented image-input so it does NOT; custom hosts claim no edit lane
    // (the edit body is per-host dialect, no passthrough).
    const [together, groq, vllm, siliconflow, novita] = openAICompatibleEndpointDescriptors({
      endpoints: [
        { name: 'together' },
        { name: 'groq' },
        { name: 'work-vllm', baseUrl: 'https://vllm.internal/v1' },
        { name: 'siliconflow' },
        { name: 'novita' }
      ]
    });

    expect(together!.capabilities).toEqual(['chat', 'stream', 'image-generation', 'image-edit']);
    expect(groq!.capabilities).toEqual([
      'chat',
      'stream',
      'speech-generation',
      'speech-transcription'
    ]);
    expect(vllm!.capabilities).toEqual([
      'chat',
      'stream',
      'image-generation',
      'speech-generation',
      'speech-transcription',
      'audio-input'
    ]);
    expect(siliconflow!.capabilities).toEqual([
      'chat',
      'stream',
      'image-generation',
      'image-edit',
      'speech-generation',
      'audio-input'
    ]);
    // Roadmap-pinned 2026-10-13: novita's OpenAI-compat lane has no
    // documented image-input — no edit claim.
    expect(novita!.capabilities).not.toContain('image-edit');
  });

  it('claims the audio halves exactly where the dialect table covers them (audio Phase 3, spec #10)', () => {
    // groq + deepinfra: both halves. siliconflow: TTS only. sambanova: the
    // ASR-only claim RETIRED 2026-11-04 (M4 sweep — Whisper-Large-V3 left
    // its catalog; audio-less like together). together (audio-less preset)
    // and novita (shape ⚠ uncurated): neither. Custom hosts: both (the
    // passthrough).
    const [together, deepinfra, siliconflow, sambanova, novita, vllm] = openAICompatibleEndpointDescriptors({
      endpoints: [
        { name: 'together' },
        { name: 'deepinfra' },
        { name: 'siliconflow' },
        { name: 'sambanova' },
        { name: 'novita' },
        { name: 'work-vllm', baseUrl: 'https://vllm.internal/v1' }
      ]
    });

    expect(deepinfra!.capabilities).toEqual(
      expect.arrayContaining(['speech-generation', 'speech-transcription'])
    );
    expect(siliconflow!.capabilities).toContain('speech-generation');
    expect(siliconflow!.capabilities).not.toContain('speech-transcription');
    expect(sambanova!.capabilities).not.toContain('speech-generation');
    expect(sambanova!.capabilities).not.toContain('speech-transcription');
    expect(together!.capabilities).not.toContain('speech-generation');
    expect(together!.capabilities).not.toContain('speech-transcription');
    expect(novita!.capabilities).not.toContain('speech-generation');
    expect(novita!.capabilities).not.toContain('speech-transcription');
    expect(vllm!.capabilities).toEqual(
      expect.arrayContaining(['speech-generation', 'speech-transcription'])
    );
  });

  it('claims audio-input exactly where the chat-audio dialect table covers the endpoint (Part C C-3)', () => {
    // deepinfra (Voxtral pair, public-/models id-verified) + siliconflow
    // (Qwen3-Omni pair, docs-derived) + custom hosts (input_audio
    // passthrough); audio-less presets claim nothing — the aggregator's PC-4
    // gate honest-400s audio parts there instead of forwarding them.
    const [together, deepinfra, siliconflow, groq, vllm] = openAICompatibleEndpointDescriptors({
      endpoints: [
        { name: 'together' },
        { name: 'deepinfra' },
        { name: 'siliconflow' },
        { name: 'groq' },
        { name: 'work-vllm', baseUrl: 'https://vllm.internal/v1' }
      ]
    });

    expect(deepinfra!.capabilities).toContain('audio-input');
    expect(siliconflow!.capabilities).toContain('audio-input');
    expect(vllm!.capabilities).toContain('audio-input');
    expect(together!.capabilities).not.toContain('audio-input');
    expect(groq!.capabilities).not.toContain('audio-input');
  });
});

describe('MiawAI openai-compatible endpoint surfacing', () => {
  function offlineAi() {
    return new MiawAI({
      runtimeCredentials: { env: {} },
      fallbackCredentialStore: emptyFallbackStore,
      dynamicModelProviders: [],
      enableOpenaiCompatibleProvider: true,
      openaiCompatibleEndpoints: [
        { name: 'groq' },
        { name: 'work-vllm', baseUrl: 'http://10.0.0.5:8000/v1', keyEnv: 'WORK_VLLM_API_KEY' }
      ]
    });
  }

  it('lists configured endpoints as providers alongside the static catalog', async () => {
    const providers = await offlineAi().listProviders();
    const ids = providers.map((provider) => provider.id);

    expect(ids).toContain('openai-compatible');
    expect(ids).toContain('openai-compatible:groq');
    expect(ids).toContain('openai-compatible:work-vllm');

    const groq = providers.find((provider) => provider.id === 'openai-compatible:groq')!;
    expect(groq.displayName).toBe('Groq');
    expect(groq.enabled).toBe(true);
    expect(groq.auth.envVars).toEqual(['GROQ_API_KEY']);
    // Preset curated statics surface on the endpoint card.
    expect(groq.models.map((model) => model.id)).toContain(
      'openai-compatible:groq/openai/gpt-oss-120b'
    );
  });

  it('reports credentials for configured endpoint ids', async () => {
    const ai = offlineAi();
    const before = await ai.listCredentials();
    expect(before.find((credential) => credential.provider === 'openai-compatible:groq')?.configured).toBe(
      false
    );

    // The runtime layer behind PUT /v1/ai/credentials/:provider accepts the
    // synthesized ids because they are registered on the aggregator.
    await ai.setCredential('openai-compatible:groq', { type: 'api-key', value: 'groq-runtime-fixture' });
    const after = await ai.listCredentials();
    expect(after.find((credential) => credential.provider === 'openai-compatible:groq')?.configured).toBe(
      true
    );
  });

  it('hides endpoint cards when the provider flag is off', async () => {
    const ai = new MiawAI({
      runtimeCredentials: { env: {} },
      fallbackCredentialStore: emptyFallbackStore,
      dynamicModelProviders: [],
      enableOpenaiCompatibleProvider: false,
      openaiCompatibleEndpoints: [{ name: 'groq' }]
    });

    const ids = (await ai.listProviders()).map((provider) => provider.id);
    expect(ids).not.toContain('openai-compatible:groq');
    // The static catalog entry remains, just disabled.
    expect(ids).toContain('openai-compatible');
  });
});
