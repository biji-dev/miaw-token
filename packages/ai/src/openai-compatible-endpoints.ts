import {
  findOpenAICompatiblePresetById,
  openAICompatibleEndpointSupportsAudioInput,
  openAICompatibleEndpointSupportsImageEdits,
  openAICompatibleEndpointSupportsImages,
  openAICompatibleEndpointSupportsSpeech,
  openAICompatibleEndpointSupportsTranscription,
  resolveOpenAICompatibleEndpoints,
  type OpenAICompatibleEndpointConfig
} from '@miaw-token/core';

import type { ProviderDescriptor } from './types.js';

/**
 * Synthesizes a catalog descriptor per configured config-file endpoint so
 * the Connect drawer renders each named endpoint as its own card
 * (`openai-compatible:groq`, `openai-compatible:work-vllm`, …). Endpoints
 * only exist because the user configured them, so they report enabled
 * without needing a per-id enable flag (the shared
 * ENABLE_OPENAI_COMPATIBLE_PROVIDER still gates their construction in core).
 */
export function openAICompatibleEndpointDescriptors(options: {
  baseUrl?: string;
  endpoints?: OpenAICompatibleEndpointConfig[];
}): ProviderDescriptor[] {
  return resolveOpenAICompatibleEndpoints(options)
    .filter((endpoint) => endpoint.name !== '')
    .map((endpoint) => {
      const preset = endpoint.presetId
        ? findOpenAICompatiblePresetById(endpoint.presetId)
        : undefined;

      return {
        id: endpoint.providerId,
        displayName: endpoint.label,
        kind: 'compat',
        summary: `OpenAI-compatible endpoint at ${endpoint.baseUrl}.`,
        description:
          `OpenAI-compatible endpoint at ${endpoint.baseUrl}. ` +
          (preset ? `${preset.notes} ` : '') +
          `Set ${endpoint.keyEnv} to the endpoint's API key. ` +
          'See docs/OPENAI-COMPATIBLE-GUIDE.md.',
        auth: {
          methods: ['api-key'],
          preferred: 'api-key',
          envVars: [endpoint.keyEnv]
        },
        // Doc-verified 2026-10-10 (re-checked 2026-10-26): together/siliconflow/
        // novita presets claim the image surface; groq/cerebras/fireworks/
        // deepinfra/chutes + the 2026-10-26 pack (sambanova/nebius/baseten/
        // hyperbolic) list no image endpoints so don't claim; custom/self-hosted
        // endpoints (no presetId) claim — the passthrough serves any host
        // implementing the route. E5 2026-10-13: image-edit claims only where
        // the core edit dialect table covers the preset (siliconflow Kontext
        // family + together kontext pro/max) — custom hosts claim NO edit lane
        // (the edit body is per-host dialect, no passthrough). Audio Phase 3
        // 2026-10-27 (roadmap spec #10): speech/transcription claims follow the
        // core audio dialect table (groq + deepinfra both halves, siliconflow
        // TTS, sambanova ASR) — custom hosts claim both (passthrough), audio-
        // less presets claim neither. Part C C-3 2026-10-28: audio-input
        // claims follow the chat-audio dialect table (deepinfra Voxtral pair
        // + siliconflow Qwen3-Omni pair, both hermetic) — custom hosts claim
        // (the input_audio passthrough), audio-less presets claim nothing.
        capabilities: [
          'chat',
          'stream',
          ...(openAICompatibleEndpointSupportsImages(endpoint.presetId)
            ? (['image-generation'] as const)
            : []),
          ...(openAICompatibleEndpointSupportsImageEdits(endpoint.presetId)
            ? (['image-edit'] as const)
            : []),
          ...(openAICompatibleEndpointSupportsSpeech(endpoint.presetId)
            ? (['speech-generation'] as const)
            : []),
          ...(openAICompatibleEndpointSupportsTranscription(endpoint.presetId)
            ? (['speech-transcription'] as const)
            : []),
          ...(openAICompatibleEndpointSupportsAudioInput(endpoint.presetId)
            ? (['audio-input'] as const)
            : [])
        ] as ProviderDescriptor['capabilities'],
        defaultEnabled: true
      };
    });
}
