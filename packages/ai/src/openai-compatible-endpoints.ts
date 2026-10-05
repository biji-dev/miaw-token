import {
  findOpenAICompatiblePresetById,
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
        capabilities: ['chat', 'stream'] as ProviderDescriptor['capabilities'],
        defaultEnabled: true
      };
    });
}
