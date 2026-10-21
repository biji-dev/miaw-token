import { afterEach, describe, expect, it, vi } from 'vitest';
import { QoderProvider, QODER_DEFAULT_BASE_URL } from './qoder-provider.js';

const fixtureCredential = {
  provider: 'qoder',
  type: 'api-key' as const,
  value: 'pt-fixture-token'
};

function createChatCompletionResponse(): Response {
  return new Response(
    JSON.stringify({
      id: 'chatcmpl_qoder_123',
      model: 'ultimate',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: 'Hello from Qoder' },
          finish_reason: 'stop'
        }
      ],
      usage: { prompt_tokens: 9, completion_tokens: 5 }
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

async function collectStream(
  provider: QoderProvider,
  request: Parameters<QoderProvider['streamChatCompletion']>[0]
) {
  const events = [];
  for await (const event of provider.streamChatCompletion(request)) {
    events.push(event);
  }
  return events;
}

describe('QoderProvider', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('posts chat completions to the default base URL with the PAT as bearer', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new QoderProvider({ fetch: fetchMock });

    const response = await provider.chatCompletion({
      model: 'qoder/ultimate',
      providerModel: 'ultimate',
      credential: fixtureCredential,
      messages: [
        { role: 'system', content: 'You are helpful.' },
        { role: 'user', content: 'Say hello.' }
      ],
      temperature: 0.2,
      maxTokens: 256
    });

    expect(response).toEqual({
      id: 'chatcmpl_qoder_123',
      model: 'ultimate',
      content: 'Hello from Qoder',
      usage: { inputTokens: 9, outputTokens: 5 },
      toolCalls: undefined,
      // normalizeChatFinishReason maps 'stop' to undefined (default stop).
      finishReason: undefined
    });
    expect(fetchMock).toHaveBeenCalledWith(
      `${QODER_DEFAULT_BASE_URL}/chat/completions`,
      expect.objectContaining({
        method: 'POST',
        headers: {
          authorization: 'Bearer pt-fixture-token',
          'content-type': 'application/json'
        }
      })
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'ultimate',
      messages: [
        { role: 'system', content: 'You are helpful.' },
        { role: 'user', content: 'Say hello.' }
      ],
      temperature: 0.2,
      max_tokens: 256,
      stream: false
    });
  });

  it('lets an explicit base URL override the default', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new QoderProvider({
      fetch: fetchMock,
      baseUrl: 'https://qoder.test/api/'
    });

    await provider.chatCompletion({
      model: 'qoder/ultimate',
      providerModel: 'ultimate',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(fetchMock.mock.calls[0][0]).toBe('https://qoder.test/api/chat/completions');
  });

  it('throws a helpful error naming QODER_API_KEY when the PAT is missing', async () => {
    const provider = new QoderProvider({ fetch: vi.fn() });

    await expect(
      provider.chatCompletion({
        model: 'qoder/ultimate',
        providerModel: 'ultimate',
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('QODER_API_KEY');
  });

  it('surfaces upstream failures with status and body', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ message: 'invalid personal access token' }), { status: 401 })
    );
    const provider = new QoderProvider({ fetch: fetchMock });

    await expect(
      provider.chatCompletion({
        model: 'qoder/ultimate',
        providerModel: 'ultimate',
        credential: fixtureCredential,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('Qoder request failed (401)');
  });

  it('streams SSE chunks with usage deferred to the closing chunk', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n',
        'data: {"choices":[{"index":0,"delta":{"content":"Hel"},"finish_reason":null}]}\n\n',
        'data: {"choices":[{"index":0,"delta":{"content":"lo"},"finish_reason":null}]}\n\n',
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
        'data: {"choices":[],"usage":{"prompt_tokens":8,"completion_tokens":2}}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new QoderProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'qoder/ultimate',
      providerModel: 'ultimate',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(events).toEqual([
      {
        type: 'chat.completion.chunk',
        data: expect.objectContaining({
          choices: [expect.objectContaining({ delta: { role: 'assistant', content: '' } })]
        })
      },
      {
        type: 'chat.completion.chunk',
        data: expect.objectContaining({
          choices: [expect.objectContaining({ delta: { content: 'Hel' } })]
        })
      },
      {
        type: 'chat.completion.chunk',
        data: expect.objectContaining({
          choices: [expect.objectContaining({ delta: { content: 'lo' } })]
        })
      },
      {
        type: 'chat.completion.chunk',
        data: expect.objectContaining({
          choices: [
            expect.objectContaining({
              delta: {},
              finish_reason: 'stop'
            })
          ],
          usage: { prompt_tokens: 8, completion_tokens: 2 }
        })
      }
    ]);

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toMatchObject({
      stream: true,
      stream_options: { include_usage: true }
    });
  });

  it('throws on in-band SSE error frames instead of ending as an empty 200', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"error":{"code":105,"message":"login expired"}}\n\n'
      ])
    );
    const provider = new QoderProvider({ fetch: fetchMock });

    await expect(
      collectStream(provider, {
        model: 'qoder/ultimate',
        providerModel: 'ultimate',
        credential: fixtureCredential,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('login expired');
  });

  it('rejects a 200 JSON body that is not an SSE stream', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ code: 'NotEnabled', message: 'forward api disabled' }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
    );
    const provider = new QoderProvider({ fetch: fetchMock });

    await expect(
      collectStream(provider, {
        model: 'qoder/ultimate',
        providerModel: 'ultimate',
        credential: fixtureCredential,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('Qoder stream failed (200)');
  });

  it('lists models from the OpenAI-shaped endpoint and skips unauthenticated calls', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            data: [{ id: 'ultimate' }, { id: 'performance' }, { id: 'efficient' }]
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    );
    const provider = new QoderProvider({ fetch: fetchMock });

    const models = await provider.listModels({ credential: fixtureCredential });
    expect(models).toEqual(['ultimate', 'performance', 'efficient']);
    expect(fetchMock).toHaveBeenCalledWith(
      `${QODER_DEFAULT_BASE_URL}/models`,
      expect.objectContaining({
        headers: { authorization: 'Bearer pt-fixture-token', 'content-type': 'application/json' }
      })
    );

    expect(await provider.listModels({})).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
