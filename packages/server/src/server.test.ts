import { describe, expect, it } from 'vitest';
import { buildServer, readServerOptionsFromEnv } from './index.js';

const latestOpenAIModelIds = ['coding-fast', 'openai/gpt-5.5'];
const latestAnthropicModelIds = [
  'anthropic/claude-fable-5',
  'anthropic/claude-opus-4-8',
  'anthropic/claude-sonnet-4-6',
  'anthropic/claude-haiku-4-5'
];
const latestModelIds = [...latestOpenAIModelIds, ...latestAnthropicModelIds];

describe('server compatibility endpoints', () => {
  it('serves health checks without auth', async () => {
    const app = buildServer({ gatewayApiKeys: ['local-key'] });

    const response = await app.inject({
      method: 'GET',
      url: '/healthz'
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ ok: true });
  });

  it('rejects /v1 requests without a gateway API key', async () => {
    const app = buildServer({ gatewayApiKeys: ['local-key'] });

    const response = await app.inject({
      method: 'GET',
      url: '/v1/models'
    });

    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({
      error: {
        message: 'Missing or invalid gateway API key',
        type: 'authentication_error',
        code: 'invalid_api_key'
      }
    });
  });

  it('returns all latest model aliases with auth', async () => {
    const app = buildServer({ gatewayApiKeys: ['local-key'] });

    const response = await app.inject({
      method: 'GET',
      url: '/v1/models',
      headers: { authorization: 'Bearer local-key' }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(
      expect.objectContaining({
        object: 'list',
        data: expect.arrayContaining(
          latestModelIds.map((id) => expect.objectContaining({ id, object: 'model' }))
        )
      })
    );
  });

  it('returns Codex subscription model aliases only when enabled', async () => {
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      enableCodexProvider: true
    });

    const response = await app.inject({
      method: 'GET',
      url: '/v1/models',
      headers: { authorization: 'Bearer local-key' }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'coding-fast-subscription', owned_by: 'codex' }),
        expect.objectContaining({ id: 'codex/gpt-5.5', owned_by: 'codex' })
      ])
    );
  });

  it('returns direct ChatGPT subscription model aliases only when enabled', async () => {
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      enableOpenAISubscriptionProvider: true
    });

    const response = await app.inject({
      method: 'GET',
      url: '/v1/models',
      headers: { authorization: 'Bearer local-key' }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'chatgpt/gpt-5.5', owned_by: 'openai-subscription' }),
        expect.objectContaining({
          id: 'coding-fast-direct-subscription',
          owned_by: 'openai-subscription'
        })
      ])
    );
  });

  it('returns Z.AI subscription model aliases only when enabled', async () => {
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      enableZaiSubscriptionProvider: true
    });

    const response = await app.inject({
      method: 'GET',
      url: '/v1/models',
      headers: { authorization: 'Bearer local-key' }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'zai/glm-5.3', owned_by: 'zai-subscription' }),
        expect.objectContaining({ id: 'zai/glm-5.3-flash', owned_by: 'zai-subscription' }),
        expect.objectContaining({ id: 'coding-fast-glm', owned_by: 'zai-subscription' })
      ])
    );
  });

  it('reads ENABLE_CODEX_PROVIDER from environment options', () => {
    expect(
      readServerOptionsFromEnv({
        AGGREGATOR_API_KEYS: 'local-key',
        ENABLE_CODEX_PROVIDER: 'true'
      })
    ).toEqual(
      expect.objectContaining({
        gatewayApiKeys: ['local-key'],
        enableCodexProvider: true
      })
    );
  });

  it('reads ENABLE_OPENAI_SUBSCRIPTION_PROVIDER from environment options', () => {
    expect(
      readServerOptionsFromEnv({
        AGGREGATOR_API_KEYS: 'local-key',
        ENABLE_OPENAI_SUBSCRIPTION_PROVIDER: 'true'
      })
    ).toEqual(
      expect.objectContaining({
        gatewayApiKeys: ['local-key'],
        enableOpenAISubscriptionProvider: true
      })
    );
  });

  it('reads ENABLE_OPENAI_SUBSCRIPTION_IMAGE_PROVIDER from environment options', () => {
    expect(
      readServerOptionsFromEnv({
        AGGREGATOR_API_KEYS: 'local-key',
        ENABLE_OPENAI_SUBSCRIPTION_IMAGE_PROVIDER: 'true'
      })
    ).toEqual(
      expect.objectContaining({
        gatewayApiKeys: ['local-key'],
        enableOpenAISubscriptionImageProvider: true
      })
    );
  });

  it('reads ENABLE_ZAI_SUBSCRIPTION_PROVIDER from environment options', () => {
    expect(
      readServerOptionsFromEnv({
        AGGREGATOR_API_KEYS: 'local-key',
        ENABLE_ZAI_SUBSCRIPTION_PROVIDER: 'true'
      })
    ).toEqual(
      expect.objectContaining({
        gatewayApiKeys: ['local-key'],
        enableZaiSubscriptionProvider: true
      })
    );
  });

  it.each(latestOpenAIModelIds)('serves OpenAI-compatible chat completions for %s', async (model) => {
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      providers: {
        openai: {
          id: 'openai',
          async chatCompletion(request) {
            return {
              id: 'chatcmpl_test',
              model: request.model,
              content: `hello from ${request.model}`
            };
          }
        }
      }
    });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { authorization: 'Bearer local-key' },
      payload: {
        model,
        messages: [{ role: 'user', content: 'hello' }]
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(
      expect.objectContaining({
        object: 'chat.completion',
        choices: [
          expect.objectContaining({
            message: expect.objectContaining({ content: expect.stringMatching(/^hello from gpt-5\.5$/) })
          })
        ]
      })
    );
  });

  it('serves OpenAI-compatible image generations with the low-cost default model', async () => {
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      providers: {
        openai: {
          id: 'openai',
          async imageGeneration(request) {
            return {
              created: 1_700_000_000,
              data: [
                {
                  b64_json: `image from ${request.providerModel}`,
                  revised_prompt: request.prompt
                }
              ]
            };
          }
        }
      }
    });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/images/generations',
      headers: { authorization: 'Bearer local-key' },
      payload: {
        prompt: 'draw a cat'
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      created: 1_700_000_000,
      data: [
        {
          b64_json: 'image from gpt-image-1-mini',
          revised_prompt: 'draw a cat'
        }
      ]
    });
  });

  it('serves OpenAI-compatible image edits', async () => {
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      providers: {
        openai: {
          id: 'openai',
          async imageEdit(request) {
            return {
              created: 1_700_000_001,
              data: [{ b64_json: `${request.prompt}:${request.image}` }]
            };
          }
        }
      }
    });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/images/edits',
      headers: { authorization: 'Bearer local-key' },
      payload: {
        model: 'openai/gpt-image-2',
        prompt: 'add a hat',
        image: 'data:image/png;base64,input-image'
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      created: 1_700_000_001,
      data: [{ b64_json: 'add a hat:data:image/png;base64,input-image' }]
    });
  });

  it('rejects image generation when the resolved provider does not support images', async () => {
    const app = buildServer({ gatewayApiKeys: ['local-key'] });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/images/generations',
      headers: { authorization: 'Bearer local-key' },
      payload: {
        model: 'anthropic/claude-sonnet-4-6',
        prompt: 'draw a cat'
      }
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      error: {
        message: 'Unsupported operation: images.generations',
        type: 'invalid_request_error',
        code: 'unsupported_operation'
      }
    });
  });

  it('returns an authentication error when subscription image credentials are missing', async () => {
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      enableOpenAISubscriptionImageProvider: true,
      credentialStore: {
        getCredential() {
          return undefined;
        }
      }
    });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/images/generations',
      headers: { authorization: 'Bearer local-key' },
      payload: {
        model: 'chatgpt-image-subscription',
        prompt: 'draw a cat'
      }
    });

    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({
      error: {
        message: 'ChatGPT subscription credentials are missing. Run `npm run auth:openai-subscription` before using this provider.',
        type: 'authentication_error',
        code: 'missing_provider_credentials'
      }
    });
  });

  it('streams OpenAI-compatible chat completions as SSE', async () => {
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      providers: {
        openai: {
          id: 'openai',
          async *streamChatCompletion() {
            yield {
              type: 'chat.completion.chunk',
              data: {
                id: 'chunk_1',
                object: 'chat.completion.chunk',
                choices: [{ delta: { content: 'hello' } }]
              }
            };
          }
        }
      }
    });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { authorization: 'Bearer local-key' },
      payload: {
        model: 'coding-fast',
        stream: true,
        messages: [{ role: 'user', content: 'hello' }]
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/event-stream');
    expect(response.body).toContain('data: {"id":"chunk_1"');
    expect(response.body).toContain('data: [DONE]');
  });

  it.each(latestAnthropicModelIds)('serves Anthropic-compatible messages for %s', async (model) => {
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      providers: {
        anthropic: {
          id: 'anthropic',
          async messages(request) {
            return {
              id: 'msg_test',
              model: request.model,
              content: `hello from ${request.model}`
            };
          }
        }
      }
    });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/messages',
      headers: { authorization: 'Bearer local-key' },
      payload: {
        model,
        max_tokens: 256,
        messages: [{ role: 'user', content: 'hello' }]
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(
      expect.objectContaining({
        type: 'message',
        content: [{ type: 'text', text: expect.stringMatching(/^hello from claude-/) }]
      })
    );
  });

  it('serves Anthropic-compatible messages for Z.AI subscription models', async () => {
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      enableZaiSubscriptionProvider: true,
      providers: {
        'zai-subscription': {
          id: 'zai-subscription',
          async messages(request) {
            return {
              id: 'msg_zai',
              model: request.model,
              content: `hello from ${request.model}`
            };
          }
        }
      }
    });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/messages',
      headers: { authorization: 'Bearer local-key' },
      payload: {
        model: 'zai/glm-5.3',
        max_tokens: 256,
        messages: [{ role: 'user', content: 'hello' }]
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(
      expect.objectContaining({
        type: 'message',
        model: 'glm-5.3',
        content: [{ type: 'text', text: 'hello from glm-5.3' }]
      })
    );
  });

  it('authenticates Anthropic-compatible clients that send x-api-key instead of a bearer token', async () => {
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      enableZaiSubscriptionProvider: true,
      providers: {
        'zai-subscription': {
          id: 'zai-subscription',
          async messages(request) {
            return {
              id: 'msg_zai',
              model: request.model,
              content: 'hello via x-api-key'
            };
          }
        }
      }
    });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/messages',
      headers: {
        'x-api-key': 'local-key',
        'anthropic-version': '2023-06-01'
      },
      payload: {
        model: 'zai/glm-5.3',
        max_tokens: 64,
        messages: [{ role: 'user', content: 'hello' }]
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(
      expect.objectContaining({
        content: [{ type: 'text', text: 'hello via x-api-key' }]
      })
    );
  });

  it('rejects an invalid x-api-key gateway token', async () => {
    const app = buildServer({ gatewayApiKeys: ['local-key'] });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/messages',
      headers: { 'x-api-key': 'wrong-key' },
      payload: {
        model: 'anthropic/claude-fable-5',
        max_tokens: 64,
        messages: [{ role: 'user', content: 'hello' }]
      }
    });

    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({
      error: {
        message: 'Missing or invalid gateway API key',
        type: 'authentication_error',
        code: 'invalid_api_key'
      }
    });
  });

  it('prefers the bearer token when both authorization and x-api-key are present', async () => {
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      providers: {
        anthropic: {
          id: 'anthropic',
          async messages(request) {
            return {
              id: 'msg_test',
              model: request.model,
              content: 'ok'
            };
          }
        }
      }
    });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/messages',
      headers: {
        authorization: 'Bearer local-key',
        'x-api-key': 'wrong-key'
      },
      payload: {
        model: 'anthropic/claude-fable-5',
        max_tokens: 64,
        messages: [{ role: 'user', content: 'hello' }]
      }
    });

    expect(response.statusCode).toBe(200);
  });

  it('streams Anthropic-compatible messages as SSE', async () => {
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      providers: {
        anthropic: {
          id: 'anthropic',
          async *streamMessages() {
            yield {
              type: 'content_block_delta',
              data: {
                delta: { type: 'text_delta', text: 'hello' }
              }
            };
          }
        }
      }
    });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/messages',
      headers: { authorization: 'Bearer local-key' },
      payload: {
        model: 'anthropic/claude-sonnet-4-6',
        max_tokens: 256,
        stream: true,
        messages: [{ role: 'user', content: 'hello' }]
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/event-stream');
    expect(response.body).toContain('event: content_block_delta');
    expect(response.body).toContain('data: {"delta":{"type":"text_delta","text":"hello"}}');
  });
});
