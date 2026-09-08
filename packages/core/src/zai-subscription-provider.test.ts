import { afterEach, describe, expect, it, vi } from 'vitest';
import { ZaiSubscriptionProvider } from './zai-subscription-provider.js';

const zaiCredential = {
  provider: 'zai-subscription',
  type: 'api-key' as const,
  value: 'zai-api-key'
};

function createChatCompletionResponse() {
  return new Response(
    JSON.stringify({
      id: 'chatcmpl_zai_123',
      model: 'glm-5.3',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: 'Hello from GLM' },
          finish_reason: 'stop'
        }
      ],
      usage: { prompt_tokens: 11, completion_tokens: 7 }
    }),
    { status: 200, headers: { 'content-type': 'application/json' } }
  );
}

function createMessagesResponse() {
  return new Response(
    JSON.stringify({
      id: 'msg_zai_123',
      type: 'message',
      role: 'assistant',
      model: 'glm-5.3',
      content: [{ type: 'text', text: 'Hello via Anthropic protocol' }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 13, output_tokens: 5 }
    }),
    { status: 200, headers: { 'content-type': 'application/json' } }
  );
}

describe('ZaiSubscriptionProvider', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('posts chat completions to the Z.AI coding endpoint with bearer auth', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new ZaiSubscriptionProvider({
      fetch: fetchMock,
      codingBaseUrl: 'https://zai.test/api/coding/paas/v4'
    });

    const response = await provider.chatCompletion({
      model: 'glm-5.3',
      providerModel: 'glm-5.3',
      credential: zaiCredential,
      messages: [
        { role: 'system', content: 'You are helpful.' },
        { role: 'user', content: 'Say hello.' }
      ],
      temperature: 0.2,
      maxTokens: 256
    });

    expect(response).toEqual({
      id: 'chatcmpl_zai_123',
      model: 'glm-5.3',
      content: 'Hello from GLM',
      usage: { inputTokens: 11, outputTokens: 7 }
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://zai.test/api/coding/paas/v4/chat/completions',
      expect.objectContaining({
        method: 'POST',
        headers: {
          authorization: 'Bearer zai-api-key',
          'content-type': 'application/json'
        }
      })
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'glm-5.3',
      messages: [
        { role: 'system', content: 'You are helpful.' },
        { role: 'user', content: 'Say hello.' }
      ],
      temperature: 0.2,
      max_tokens: 256
    });
  });

  it('uses the production Z.AI coding base URL by default', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new ZaiSubscriptionProvider({ fetch: fetchMock });

    await provider.chatCompletion({
      model: 'glm-5.3',
      providerModel: 'glm-5.3',
      credential: zaiCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(fetchMock.mock.calls[0][0]).toBe('https://api.z.ai/api/coding/paas/v4/chat/completions');
  });

  it('posts Anthropic messages to the Z.AI anthropic endpoint with version headers', async () => {
    const fetchMock = vi.fn(async () => createMessagesResponse());
    const provider = new ZaiSubscriptionProvider({
      fetch: fetchMock,
      anthropicBaseUrl: 'https://zai.test/api/anthropic'
    });

    const response = await provider.messages({
      model: 'glm-5.3',
      providerModel: 'glm-5.3',
      credential: zaiCredential,
      maxTokens: 512,
      system: 'You are helpful.',
      messages: [{ role: 'user', content: 'Say hello.' }]
    });

    expect(response).toEqual({
      id: 'msg_zai_123',
      model: 'glm-5.3',
      content: 'Hello via Anthropic protocol',
      usage: { inputTokens: 13, outputTokens: 5 }
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://zai.test/api/anthropic/v1/messages',
      expect.objectContaining({
        method: 'POST',
        headers: {
          authorization: 'Bearer zai-api-key',
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json'
        }
      })
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'glm-5.3',
      max_tokens: 512,
      system: 'You are helpful.',
      messages: [{ role: 'user', content: 'Say hello.' }]
    });
  });

  it('throws a helpful error when the coding plan API key is missing', async () => {
    const provider = new ZaiSubscriptionProvider({ fetch: vi.fn() });

    await expect(
      provider.chatCompletion({
        model: 'glm-5.3',
        providerModel: 'glm-5.3',
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('ZAI_SUBSCRIPTION_API_KEY');

    await expect(
      provider.messages({
        model: 'glm-5.3',
        providerModel: 'glm-5.3',
        maxTokens: 64,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('ZAI_SUBSCRIPTION_API_KEY');
  });

  it('surfaces upstream failures with status and body', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { message: 'insufficient quota' } }), { status: 429 })
    );
    const provider = new ZaiSubscriptionProvider({ fetch: fetchMock });

    await expect(
      provider.chatCompletion({
        model: 'glm-5.3',
        providerModel: 'glm-5.3',
        credential: zaiCredential,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('Z.AI subscription request failed (429)');
  });
});
