import { describe, expect, it } from 'vitest';
import type { CredentialStore } from '@miaw-token/core';
import { MiawAI } from './miaw-ai.js';

const emptyFallbackStore: CredentialStore = { getCredential: () => undefined };

describe('schema document', () => {
  it('describes the unified and compatibility endpoints with JSON schemas', async () => {
    const ai = new MiawAI({
      runtimeCredentials: { env: {} },
      fallbackCredentialStore: emptyFallbackStore
    });
    const schema = await ai.getSchema();

    expect(schema.name).toBe('miaw-token');
    expect(schema.auth.headers).toEqual(
      expect.arrayContaining(['Authorization: Bearer <gateway-key>', 'x-api-key: <gateway-key>'])
    );

    const paths = schema.endpoints.map((endpoint) => `${endpoint.method} ${endpoint.path}`);
    expect(paths).toEqual(
      expect.arrayContaining([
        'GET /v1/ai/schema',
        'GET /v1/ai/providers',
        'GET /v1/ai/models',
        'POST /v1/ai/generate',
        'GET /v1/ai/credentials',
        'PUT /v1/ai/credentials/{provider}',
        'DELETE /v1/ai/credentials/{provider}',
        'POST /v1/ai/providers/{provider}/login',
        'GET /v1/ai/auth/callback',
        'GET /healthz',
        'POST /v1/chat/completions',
        'POST /v1/messages'
      ])
    );

    const generate = schema.endpoints.find(
      (endpoint) => endpoint.path === '/v1/ai/generate'
    )!;
    expect(generate.requestSchema).toMatchObject({
      type: 'object',
      required: ['model'],
      oneOf: [{ required: ['prompt'] }, { required: ['messages'] }]
    });
    expect(generate.responseSchema).toMatchObject({
      properties: { object: { const: 'ai.generation' } }
    });
    expect(generate.stream?.contentType).toBe('text/event-stream');
  });

  it('embeds the live provider and model catalog', async () => {
    const ai = new MiawAI({
      enableZaiSubscriptionProvider: true,
      runtimeCredentials: { env: {} },
      fallbackCredentialStore: emptyFallbackStore
    });
    const schema = await ai.getSchema();

    expect(schema.models.map((model) => model.id)).toContain('zai/glm-5.3');
    const zai = schema.providers.find((provider) => provider.id === 'zai-subscription');
    expect(zai?.enabled).toBe(true);
    expect(zai?.models.map((model) => model.id)).toContain('zai/glm-5.3');
  });
});
