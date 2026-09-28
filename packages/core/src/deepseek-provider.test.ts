import { afterEach, describe, expect, it, vi } from 'vitest';
import { DeepseekProvider, DEEPSEEK_DEFAULT_BASE_URL } from './deepseek-provider.js';

const fixtureCredential = {
  provider: 'deepseek',
  type: 'api-key' as const,
  value: 'sk-deepseek-fixture'
};

function createChatCompletionResponse(): Response {
  return new Response(
    JSON.stringify({
      id: 'chatcmpl_ds_123',
      model: 'deepseek-flash',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: 'Hello from DeepSeek' },
          finish_reason: 'stop'
        }
      ],
      usage: { prompt_tokens: 11, completion_tokens: 7 }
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
  provider: DeepseekProvider,
  request: Parameters<DeepseekProvider['streamChatCompletion']>[0]
) {
  const events = [];
  for await (const event of provider.streamChatCompletion(request)) {
    events.push(event);
  }
  return events;
}

describe('DeepseekProvider', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('posts chat completions to the default base URL with bearer auth', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new DeepseekProvider({ fetch: fetchMock });

    const response = await provider.chatCompletion({
      model: 'deepseek/deepseek-flash',
      providerModel: 'deepseek-flash',
      credential: fixtureCredential,
      messages: [
        { role: 'system', content: 'You are helpful.' },
        { role: 'user', content: 'Say hello.' }
      ],
      temperature: 0.2,
      maxTokens: 256
    });

    expect(response).toEqual({
      id: 'chatcmpl_ds_123',
      model: 'deepseek-flash',
      content: 'Hello from DeepSeek',
      usage: { inputTokens: 11, outputTokens: 7 }
    });
    expect(fetchMock).toHaveBeenCalledWith(
      `${DEEPSEEK_DEFAULT_BASE_URL}/chat/completions`,
      expect.objectContaining({
        method: 'POST',
        headers: {
          authorization: 'Bearer sk-deepseek-fixture',
          'content-type': 'application/json'
        }
      })
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'deepseek-flash',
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
    const provider = new DeepseekProvider({
      fetch: fetchMock,
      baseUrl: 'https://deepseek.test/api/'
    });

    await provider.chatCompletion({
      model: 'deepseek/deepseek-flash',
      providerModel: 'deepseek-flash',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(fetchMock.mock.calls[0][0]).toBe('https://deepseek.test/api/chat/completions');
  });

  it('throws a helpful error when the API key is missing', async () => {
    const provider = new DeepseekProvider({ fetch: vi.fn() });

    await expect(
      provider.chatCompletion({
        model: 'deepseek/deepseek-flash',
        providerModel: 'deepseek-flash',
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('DEEPSEEK_API_KEY');
  });

  it('surfaces upstream failures with status and body', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { message: 'Insufficient Balance' } }), { status: 402 })
    );
    const provider = new DeepseekProvider({ fetch: fetchMock });

    await expect(
      provider.chatCompletion({
        model: 'deepseek/deepseek-flash',
        providerModel: 'deepseek-flash',
        credential: fixtureCredential,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('DeepSeek request failed (402)');
  });

  it('streams SSE chunks with reasoning and content deltas, usage on stop', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl_ds_s","model":"deepseek-flash","choices":[{"index":0,"delta":{"role":"assistant"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_ds_s","choices":[{"index":0,"delta":{"reasoning_content":"thinking"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_ds_s","choices":[{"index":0,"delta":{"content":"Hello"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_ds_s","choices":[{"index":0,"delta":{"content":" world"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_ds_s","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":9,"completion_tokens":4}}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new DeepseekProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'deepseek/deepseek-flash',
      providerModel: 'deepseek-flash',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    const chunks = events.map((event) => event.data as Record<string, unknown>);
    expect(chunks).toHaveLength(5);

    expect(chunks[0].choices).toEqual([{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }]);
    expect(chunks[1].choices).toEqual([{ index: 0, delta: { reasoning_content: 'thinking' }, finish_reason: null }]);
    expect(chunks[2].choices).toEqual([{ index: 0, delta: { content: 'Hello' }, finish_reason: null }]);
    expect(chunks[3].choices).toEqual([{ index: 0, delta: { content: ' world' }, finish_reason: null }]);
    expect(chunks[4].choices).toEqual([{ index: 0, delta: {}, finish_reason: 'stop' }]);
    expect(chunks[4].usage).toEqual({ prompt_tokens: 9, completion_tokens: 4 });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).stream).toBe(true);
  });

  it('closes a stream that ends without a finish_reason', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl_ds_s","choices":[{"index":0,"delta":{"content":"partial"},"finish_reason":null}]}\n\n'
      ])
    );
    const provider = new DeepseekProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'deepseek/deepseek-flash',
      providerModel: 'deepseek-flash',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    const chunks = events.map((event) => event.data as { choices?: Array<{ finish_reason?: string | null }> });
    expect(chunks.at(-1)?.choices?.[0]?.finish_reason).toBe('stop');
  });

  it('rejects a 200 response that is not an event stream', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { message: 'bad model' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
    );
    const provider = new DeepseekProvider({ fetch: fetchMock });

    await expect(
      collectStream(provider, {
        model: 'deepseek/deepseek-flash',
        providerModel: 'deepseek-flash',
        credential: fixtureCredential,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('DeepSeek stream failed (200)');
  });

  it('lists models from the OpenAI-compatible endpoint', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          object: 'list',
          data: [
            { id: 'deepseek-flash', object: 'model' },
            { id: 'deepseek-v4-pro', object: 'model' },
            { id: '', object: 'model' }
          ]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    const provider = new DeepseekProvider({ fetch: fetchMock });

    const models = await provider.listModels({ credential: fixtureCredential });

    expect(models).toEqual(['deepseek-flash', 'deepseek-v4-pro']);
    expect(fetchMock.mock.calls[0][0]).toBe(`${DEEPSEEK_DEFAULT_BASE_URL}/models`);
  });

  it('returns an empty model list without a credential', async () => {
    const fetchMock = vi.fn();
    const provider = new DeepseekProvider({ fetch: fetchMock });

    expect(await provider.listModels({})).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
