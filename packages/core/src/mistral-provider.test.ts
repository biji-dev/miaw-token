import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MISTRAL_DEFAULT_BASE_URL,
  MistralProvider,
  createMistralHeaders
} from './mistral-provider.js';

// Fixture values stay innocuous — inline real-looking key prefixes trip the
// commit-checker even though every value here is an obvious fake.
const fixtureCredential = {
  provider: 'mistral',
  type: 'api-key' as const,
  value: 'mistral-fixture-key'
};

function createChatCompletionResponse(): Response {
  return new Response(
    JSON.stringify({
      id: 'chatcmpl_mistral_123',
      model: 'mistral-large-4',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: 'Hello from Mistral' },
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
  provider: MistralProvider,
  request: Parameters<MistralProvider['streamChatCompletion']>[0]
) {
  const events = [];
  for await (const event of provider.streamChatCompletion(request)) {
    events.push(event);
  }
  return events;
}

describe('MistralProvider', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('posts chat completions with bearer auth against the Mistral API', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new MistralProvider({ fetch: fetchMock });

    const response = await provider.chatCompletion({
      model: 'mistral/mistral-large-4',
      providerModel: 'mistral-large-4',
      credential: fixtureCredential,
      messages: [
        { role: 'system', content: 'You are helpful.' },
        { role: 'user', content: 'Say hello.' }
      ],
      temperature: 0.2,
      maxTokens: 256
    });

    expect(response).toEqual({
      id: 'chatcmpl_mistral_123',
      model: 'mistral-large-4',
      content: 'Hello from Mistral',
      usage: { inputTokens: 11, outputTokens: 7 }
    });
    expect(fetchMock).toHaveBeenCalledWith(
      `${MISTRAL_DEFAULT_BASE_URL}/chat/completions`,
      expect.objectContaining({
        method: 'POST',
        headers: {
          authorization: 'Bearer mistral-fixture-key',
          'content-type': 'application/json'
        }
      })
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'mistral-large-4',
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
    const provider = new MistralProvider({
      fetch: fetchMock,
      baseUrl: 'https://mistral.test/api/v1/'
    });

    await provider.chatCompletion({
      model: 'mistral/mistral-large-4',
      providerModel: 'mistral-large-4',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(fetchMock.mock.calls[0][0]).toBe('https://mistral.test/api/v1/chat/completions');
  });

  it('throws a helpful error when the API key is missing', async () => {
    const provider = new MistralProvider({ fetch: vi.fn() });

    await expect(
      provider.chatCompletion({
        model: 'mistral/mistral-large-4',
        providerModel: 'mistral-large-4',
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('MISTRAL_API_KEY');
  });

  it('surfaces the FastAPI-style bad-key 401 body verbatim', async () => {
    // Live-verified 2026-10-03: a wrong key answers 401 with a `detail`
    // envelope, not OpenAI's error object.
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ detail: 'Invalid API Key' }), { status: 401 })
    );
    const provider = new MistralProvider({ fetch: fetchMock });

    await expect(
      provider.chatCompletion({
        model: 'mistral/mistral-large-4',
        providerModel: 'mistral-large-4',
        credential: fixtureCredential,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('Mistral request failed (401): {"detail":"Invalid API Key"}');
  });

  it('surfaces upstream failures with status and body', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ detail: 'Insufficient balance' }), { status: 402 })
    );
    const provider = new MistralProvider({ fetch: fetchMock });

    await expect(
      provider.chatCompletion({
        model: 'mistral/mistral-large-4',
        providerModel: 'mistral-large-4',
        credential: fixtureCredential,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('Mistral request failed (402)');
  });

  it('streams SSE chunks and defers usage to the trailing pre-DONE chunk', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl_mistral_s","model":"mistral-large-4","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_mistral_s","choices":[{"index":0,"delta":{"content":"Hello"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_mistral_s","choices":[{"index":0,"delta":{"content":" world"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_mistral_s","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
        // With stream_options.include_usage, usage rides a trailing
        // choices-EMPTY chunk just before [DONE].
        'data: {"id":"chatcmpl_mistral_s","choices":[],"usage":{"prompt_tokens":9,"completion_tokens":4}}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new MistralProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'mistral/mistral-large-4',
      providerModel: 'mistral-large-4',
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

  it('parses the live Mistral shape: usage inline on the finish chunk, [DONE], rolling "p" field', async () => {
    // Captured live 2026-10-03 on the then-current flagship (stream_options
    // include_usage); the SSE strings below now carry the curated
    // `mistral-large-4` id. The pinned shape: usage rides the finish_reason
    // chunk itself (no trailing choices-empty chunk), the stream ends with
    // [DONE], and chunks carry an undocumented rolling `"p"` field that must
    // be ignored.
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"e5ce98055a294205b4e7139c29e2c589","object":"chat.completion.chunk","created":1791035152,"model":"mistral-large-4","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n',
        'data: {"id":"e5ce98055a294205b4e7139c29e2c589","object":"chat.completion.chunk","created":1791035152,"model":"mistral-large-4","choices":[{"index":0,"delta":{"content":"mia"},"finish_reason":null}],"p":"abcdefghijklmnopqrstuvwxyz0"}\n\n',
        'data: {"id":"e5ce98055a294205b4e7139c29e2c589","object":"chat.completion.chunk","created":1791035152,"model":"mistral-large-4","choices":[{"index":0,"delta":{"content":"w stream ok"},"finish_reason":"stop"}],"usage":{"prompt_tokens":11,"total_tokens":16,"completion_tokens":5,"prompt_tokens_details":{"cached_tokens":0},"service_tier":"standard"},"p":"abcdefghijklmnopqrstuvwxyz012"}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new MistralProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'mistral/mistral-large-4',
      providerModel: 'mistral-large-4',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    const chunks = events.map((event) => event.data as Record<string, unknown>);
    // Role frame, one content delta, then the deferred closing chunk
    // carrying the inline-captured usage + finish reason.
    expect(chunks[0].choices).toEqual([
      { index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }
    ]);
    expect(chunks[1].choices).toEqual([
      { index: 0, delta: { content: 'mia' }, finish_reason: null }
    ]);
    expect(chunks.at(-1)?.choices).toEqual([{ index: 0, delta: {}, finish_reason: 'stop' }]);
    expect(chunks.at(-1)?.usage).toEqual({ prompt_tokens: 11, completion_tokens: 5 });
  });

  it('keeps the last usage when a surface reports it inline and trailing', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl_mistral_s","choices":[{"index":0,"delta":{"content":"Hi"},"finish_reason":null}],"usage":{"prompt_tokens":3,"completion_tokens":1}}\n\n',
        'data: {"id":"chatcmpl_mistral_s","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
        'data: {"id":"chatcmpl_mistral_s","choices":[],"usage":{"prompt_tokens":9,"completion_tokens":4}}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new MistralProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'mistral/mistral-large-4',
      providerModel: 'mistral-large-4',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    const chunks = events.map((event) => event.data as Record<string, unknown>);
    expect(chunks.at(-1)?.usage).toEqual({ prompt_tokens: 9, completion_tokens: 4 });
  });

  it('closes a stream that ends without [DONE] or a finish_reason', async () => {
    // minimax precedent: some OpenAI-compatible surfaces end the stream
    // without a [DONE] terminator — the post-loop deferred close still lands.
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl_mistral_s","choices":[{"index":0,"delta":{"content":"partial"},"finish_reason":null}]}\n\n'
      ])
    );
    const provider = new MistralProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'mistral/mistral-large-4',
      providerModel: 'mistral-large-4',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    const chunks = events.map(
      (event) => event.data as { choices?: Array<{ finish_reason?: string | null }> }
    );
    expect(chunks.at(-1)?.choices?.[0]?.finish_reason).toBe('stop');
  });

  it('forwards reasoning_content deltas when a reasoning surface streams them', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl_mistral_s","choices":[{"index":0,"delta":{"reasoning_content":"thinking"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_mistral_s","choices":[{"index":0,"delta":{"content":"Answer"},"finish_reason":null}]}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new MistralProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'mistral/mistral-large-4',
      providerModel: 'mistral-large-4',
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

  it('rejects a 200 response that is not an event stream', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ detail: 'bad model' }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
    );
    const provider = new MistralProvider({ fetch: fetchMock });

    await expect(
      collectStream(provider, {
        model: 'mistral/mistral-large-4',
        providerModel: 'mistral-large-4',
        credential: fixtureCredential,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('Mistral stream failed (200)');
  });

  it('lists models from the OpenAI-compatible endpoint', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          object: 'list',
          data: [
            { id: 'mistral-large-4', object: 'model' },
            { id: 'mistral-medium-3.5', object: 'model' },
            { id: '', object: 'model' }
          ]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    const provider = new MistralProvider({ fetch: fetchMock });

    const models = await provider.listModels({ credential: fixtureCredential });

    expect(models).toEqual(['mistral-large-4', 'mistral-medium-3.5']);
    expect(fetchMock.mock.calls[0][0]).toBe(`${MISTRAL_DEFAULT_BASE_URL}/models`);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)['authorization']).toBe(
      'Bearer mistral-fixture-key'
    );
  });

  it('returns an empty model list without a credential', async () => {
    const fetchMock = vi.fn();
    const provider = new MistralProvider({ fetch: fetchMock });

    expect(await provider.listModels({})).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('surfaces model-list failures with status and body', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ detail: 'Invalid API Key' }), { status: 401 })
    );
    const provider = new MistralProvider({ fetch: fetchMock });

    await expect(provider.listModels({ credential: fixtureCredential })).rejects.toThrow(
      'Mistral model list failed (401)'
    );
  });

  it('builds bearer headers from the credential', () => {
    expect(createMistralHeaders(fixtureCredential)).toEqual({
      authorization: 'Bearer mistral-fixture-key',
      'content-type': 'application/json'
    });
  });
});
