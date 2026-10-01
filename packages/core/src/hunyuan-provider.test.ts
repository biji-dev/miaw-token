import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HUNYUAN_DEFAULT_BASE_URL,
  HunyuanProvider,
  createHunyuanHeaders
} from './hunyuan-provider.js';

// Fixture values stay innocuous — inline real-looking key prefixes trip the
// commit-checker even though every value here is an obvious fake.
const fixtureCredential = {
  provider: 'hunyuan',
  type: 'api-key' as const,
  value: 'hunyuan-fixture-key'
};

function createChatCompletionResponse(): Response {
  return new Response(
    JSON.stringify({
      id: 'chatcmpl_hunyuan_123',
      model: 'hy4-preview',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: 'Hello from Hunyuan' },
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
  provider: HunyuanProvider,
  request: Parameters<HunyuanProvider['streamChatCompletion']>[0]
) {
  const events = [];
  for await (const event of provider.streamChatCompletion(request)) {
    events.push(event);
  }
  return events;
}

describe('HunyuanProvider', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('posts chat completions with bearer auth against the TokenHub API', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const response = await provider.chatCompletion({
      model: 'hunyuan/hy4-preview',
      providerModel: 'hy4-preview',
      credential: fixtureCredential,
      messages: [
        { role: 'system', content: 'You are helpful.' },
        { role: 'user', content: 'Say hello.' }
      ],
      temperature: 0.2,
      maxTokens: 256
    });

    expect(response).toEqual({
      id: 'chatcmpl_hunyuan_123',
      model: 'hy4-preview',
      content: 'Hello from Hunyuan',
      usage: { inputTokens: 11, outputTokens: 7 }
    });
    expect(fetchMock).toHaveBeenCalledWith(
      `${HUNYUAN_DEFAULT_BASE_URL}/chat/completions`,
      expect.objectContaining({
        method: 'POST',
        headers: {
          authorization: 'Bearer hunyuan-fixture-key',
          'content-type': 'application/json'
        }
      })
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'hy4-preview',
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
    const provider = new HunyuanProvider({
      fetch: fetchMock,
      baseUrl: 'https://tokenhub.test/api/v1/'
    });

    await provider.chatCompletion({
      model: 'hunyuan/hy4-preview',
      providerModel: 'hy4-preview',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(fetchMock.mock.calls[0][0]).toBe('https://tokenhub.test/api/v1/chat/completions');
  });

  it('throws a helpful error when the API key is missing', async () => {
    const provider = new HunyuanProvider({ fetch: vi.fn() });

    await expect(
      provider.chatCompletion({
        model: 'hunyuan/hy4-preview',
        providerModel: 'hy4-preview',
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('HUNYUAN_API_KEY');
  });

  it('surfaces upstream failures with status and body', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: 'Insufficient balance' }), { status: 402 })
    );
    const provider = new HunyuanProvider({ fetch: fetchMock });

    await expect(
      provider.chatCompletion({
        model: 'hunyuan/hy4-preview',
        providerModel: 'hy4-preview',
        credential: fixtureCredential,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('Hunyuan request failed (402)');
  });

  it('streams SSE chunks and defers usage to the trailing pre-DONE chunk', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl_hunyuan_s","model":"hy4-preview","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_hunyuan_s","choices":[{"index":0,"delta":{"content":"Hello"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_hunyuan_s","choices":[{"index":0,"delta":{"content":" world"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_hunyuan_s","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
        // With stream_options.include_usage, usage rides a trailing
        // choices-EMPTY chunk just before [DONE].
        'data: {"id":"chatcmpl_hunyuan_s","choices":[],"usage":{"prompt_tokens":9,"completion_tokens":4}}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'hunyuan/hy4-preview',
      providerModel: 'hy4-preview',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    const chunks = events.map((event) => event.data as Record<string, unknown>);
    expect(chunks).toHaveLength(4);

    expect(chunks[0].choices).toEqual([
      { index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }
    ]);
    expect(chunks[1].choices).toEqual([
      { index: 0, delta: { content: 'Hello' }, finish_reason: null }
    ]);
    expect(chunks[2].choices).toEqual([
      { index: 0, delta: { content: ' world' }, finish_reason: null }
    ]);
    // The closing chunk carries both the finish reason and the usage from the
    // trailing pre-DONE chunk.
    expect(chunks[3].choices).toEqual([{ index: 0, delta: {}, finish_reason: 'stop' }]);
    expect(chunks[3].usage).toEqual({ prompt_tokens: 9, completion_tokens: 4 });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.stream).toBe(true);
    expect(body.stream_options).toEqual({ include_usage: true });
  });

  it('forwards reasoning_content deltas when the model streams them', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl_hunyuan_s","choices":[{"index":0,"delta":{"reasoning_content":"thinking"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_hunyuan_s","choices":[{"index":0,"delta":{"content":"Answer"},"finish_reason":null}]}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'hunyuan/hy4-preview',
      providerModel: 'hy4-preview',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    const chunks = events.map((event) => event.data as Record<string, unknown>);
    expect(chunks[1].choices).toEqual([
      { index: 0, delta: { reasoning_content: 'thinking' }, finish_reason: null }
    ]);
    expect(chunks[2].choices).toEqual([
      { index: 0, delta: { content: 'Answer' }, finish_reason: null }
    ]);
  });

  it('closes a stream that ends without [DONE] or a finish_reason', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl_hunyuan_s","choices":[{"index":0,"delta":{"content":"partial"},"finish_reason":null}]}\n\n'
      ])
    );
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'hunyuan/hy4-preview',
      providerModel: 'hy4-preview',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    const chunks = events.map(
      (event) => event.data as { choices?: Array<{ finish_reason?: string | null }> }
    );
    expect(chunks.at(-1)?.choices?.[0]?.finish_reason).toBe('stop');
  });

  it('rejects a 200 response that is not an event stream', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: 'bad model' }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
    );
    const provider = new HunyuanProvider({ fetch: fetchMock });

    await expect(
      collectStream(provider, {
        model: 'hunyuan/hy4-preview',
        providerModel: 'hy4-preview',
        credential: fixtureCredential,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('Hunyuan stream failed (200)');
  });

  it('lists models from the OpenAI-compatible endpoint', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          object: 'list',
          data: [
            { id: 'hy4-preview', object: 'model' },
            { id: 'hy3', object: 'model' },
            { id: '', object: 'model' }
          ]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const models = await provider.listModels({ credential: fixtureCredential });

    expect(models).toEqual(['hy4-preview', 'hy3']);
    expect(fetchMock.mock.calls[0][0]).toBe(`${HUNYUAN_DEFAULT_BASE_URL}/models`);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)['authorization']).toBe(
      'Bearer hunyuan-fixture-key'
    );
  });

  it('returns an empty model list without a credential', async () => {
    const fetchMock = vi.fn();
    const provider = new HunyuanProvider({ fetch: fetchMock });

    expect(await provider.listModels({})).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('surfaces model-list failures with status and body', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: 'No auth credentials found' }), { status: 401 })
    );
    const provider = new HunyuanProvider({ fetch: fetchMock });

    await expect(provider.listModels({ credential: fixtureCredential })).rejects.toThrow(
      'Hunyuan model list failed (401)'
    );
  });

  it('builds bearer headers from the credential', () => {
    expect(createHunyuanHeaders(fixtureCredential)).toEqual({
      authorization: 'Bearer hunyuan-fixture-key',
      'content-type': 'application/json'
    });
  });
});
