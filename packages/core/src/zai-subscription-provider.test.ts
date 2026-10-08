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

function sseResponse(events: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) {
        controller.enqueue(encoder.encode(event));
      }
      controller.close();
    }
  });
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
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

describe('ZaiSubscriptionProvider native Anthropic streaming', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const streamRequest = {
    model: 'glm-5.3',
    providerModel: 'glm-5.3',
    credential: zaiCredential,
    maxTokens: 512,
    system: 'You are helpful.',
    messages: [{ role: 'user', content: 'Say hello.' }]
  };

  async function collectMessagesStream(provider: ZaiSubscriptionProvider) {
    const events = [];
    for await (const event of provider.streamMessages(streamRequest)) {
      events.push(event);
    }
    return events;
  }

  it('passes the vendor SSE lifecycle through verbatim on streamMessages', async () => {
    // Recorded live 2026-10-08 on glm-5.3: thinking block (with signature
    // field) opens at index 0, text at index 1, usage rides message_delta.
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_zai_s","role":"assistant","model":"glm-5.3","usage":{"input_tokens":0,"output_tokens":0}}}\n\n',
        'event: ping\ndata: {"type":"ping"}\n\n',
        'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":"","signature":""}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"Let me think"}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":" about it"}}\n\n',
        'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
        'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Hello"}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":" from GLM"}}\n\n',
        'event: content_block_stop\ndata: {"type":"content_block_stop","index":1}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"input_tokens":13,"output_tokens":42}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n'
      ])
    );
    const provider = new ZaiSubscriptionProvider({ fetch: fetchMock });

    const events = await collectMessagesStream(provider);

    expect(events).toEqual([
      {
        type: 'message_start',
        data: {
          type: 'message_start',
          message: {
            id: 'msg_zai_s',
            role: 'assistant',
            model: 'glm-5.3',
            usage: { input_tokens: 0, output_tokens: 0 }
          }
        }
      },
      { type: 'ping', data: { type: 'ping' } },
      {
        type: 'content_block_start',
        data: {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'thinking', thinking: '', signature: '' }
        }
      },
      {
        type: 'content_block_delta',
        data: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'thinking_delta', thinking: 'Let me think' }
        }
      },
      {
        type: 'content_block_delta',
        data: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'thinking_delta', thinking: ' about it' }
        }
      },
      { type: 'content_block_stop', data: { type: 'content_block_stop', index: 0 } },
      {
        type: 'content_block_start',
        data: {
          type: 'content_block_start',
          index: 1,
          content_block: { type: 'text', text: '' }
        }
      },
      {
        type: 'content_block_delta',
        data: {
          type: 'content_block_delta',
          index: 1,
          delta: { type: 'text_delta', text: 'Hello' }
        }
      },
      {
        type: 'content_block_delta',
        data: {
          type: 'content_block_delta',
          index: 1,
          delta: { type: 'text_delta', text: ' from GLM' }
        }
      },
      { type: 'content_block_stop', data: { type: 'content_block_stop', index: 1 } },
      {
        type: 'message_delta',
        data: {
          type: 'message_delta',
          delta: { stop_reason: 'end_turn', stop_sequence: null },
          usage: { input_tokens: 13, output_tokens: 42 }
        }
      },
      { type: 'message_stop', data: { type: 'message_stop' } }
    ]);

    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.z.ai/api/anthropic/v1/messages',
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
      messages: [{ role: 'user', content: 'Say hello.' }],
      stream: true
    });
  });

  it('surfaces upstream stream failures with status and body', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { message: 'rate limited' } }), { status: 429 })
    );
    const provider = new ZaiSubscriptionProvider({ fetch: fetchMock });

    await expect(collectMessagesStream(provider)).rejects.toThrow(
      'Z.AI subscription messages request failed (429): {"error":{"message":"rate limited"}}'
    );
  });

  it('rejects a stream response that is a 200 JSON body', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { message: 'bad model' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
    );
    const provider = new ZaiSubscriptionProvider({ fetch: fetchMock });

    await expect(collectMessagesStream(provider)).rejects.toThrow(
      'Z.AI subscription message stream failed (200)'
    );
  });
});
