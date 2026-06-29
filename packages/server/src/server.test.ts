import { describe, expect, it } from 'vitest';
import { buildServer } from './index.js';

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

  it('returns OpenAI-compatible models with auth', async () => {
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
        data: expect.arrayContaining([
          expect.objectContaining({ id: 'coding-fast', object: 'model' })
        ])
      })
    );
  });

  it('serves OpenAI-compatible chat completions', async () => {
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      providers: {
        openai: {
          id: 'openai',
          async chatCompletion(request) {
            return {
              id: 'chatcmpl_test',
              model: request.model,
              content: 'hello from openai'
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
        messages: [{ role: 'user', content: 'hello' }]
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(
      expect.objectContaining({
        object: 'chat.completion',
        choices: [
          expect.objectContaining({
            message: expect.objectContaining({ content: 'hello from openai' })
          })
        ]
      })
    );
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

  it('serves Anthropic-compatible messages', async () => {
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      providers: {
        anthropic: {
          id: 'anthropic',
          async messages(request) {
            return {
              id: 'msg_test',
              model: request.model,
              content: 'hello from anthropic'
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
        model: 'anthropic/claude-sonnet-4-5',
        max_tokens: 256,
        messages: [{ role: 'user', content: 'hello' }]
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(
      expect.objectContaining({
        type: 'message',
        content: [{ type: 'text', text: 'hello from anthropic' }]
      })
    );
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
        model: 'anthropic/claude-sonnet-4-5',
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
