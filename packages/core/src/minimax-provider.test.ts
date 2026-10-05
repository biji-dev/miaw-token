import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MINIMAX_DEFAULT_BASE_URL,
  MinimaxProvider,
  createMinimaxHeaders
} from './minimax-provider.js';

// Fixture values stay innocuous — inline real-looking key prefixes trip the
// commit-checker even though every value here is an obvious fake.
const fixtureCredential = {
  provider: 'minimax',
  type: 'api-key' as const,
  value: 'minimax-fixture-key'
};

function createChatCompletionResponse(): Response {
  return new Response(
    JSON.stringify({
      id: 'chatcmpl_minimax_123',
      model: 'MiniMax-M3',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: 'Hello from MiniMax' },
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
  provider: MinimaxProvider,
  request: Parameters<MinimaxProvider['streamChatCompletion']>[0]
) {
  const events = [];
  for await (const event of provider.streamChatCompletion(request)) {
    events.push(event);
  }
  return events;
}

describe('MinimaxProvider', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('posts chat completions with bearer auth against the MiniMax API', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const response = await provider.chatCompletion({
      model: 'minimax/MiniMax-M3',
      providerModel: 'MiniMax-M3',
      credential: fixtureCredential,
      messages: [
        { role: 'system', content: 'You are helpful.' },
        { role: 'user', content: 'Say hello.' }
      ],
      temperature: 0.2,
      maxTokens: 256
    });

    expect(response).toEqual({
      id: 'chatcmpl_minimax_123',
      model: 'MiniMax-M3',
      content: 'Hello from MiniMax',
      usage: { inputTokens: 11, outputTokens: 7 }
    });
    expect(fetchMock).toHaveBeenCalledWith(
      `${MINIMAX_DEFAULT_BASE_URL}/chat/completions`,
      expect.objectContaining({
        method: 'POST',
        headers: {
          authorization: 'Bearer minimax-fixture-key',
          'content-type': 'application/json'
        }
      })
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'MiniMax-M3',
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
    const provider = new MinimaxProvider({
      fetch: fetchMock,
      baseUrl: 'https://minimax.test/api/v1/'
    });

    await provider.chatCompletion({
      model: 'minimax/MiniMax-M3',
      providerModel: 'MiniMax-M3',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(fetchMock.mock.calls[0][0]).toBe('https://minimax.test/api/v1/chat/completions');
  });

  it('throws a helpful error when the API key is missing', async () => {
    const provider = new MinimaxProvider({ fetch: vi.fn() });

    await expect(
      provider.chatCompletion({
        model: 'minimax/MiniMax-M3',
        providerModel: 'MiniMax-M3',
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('MINIMAX_API_KEY');
  });

  it('surfaces upstream failures with status and body', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: 'Insufficient balance' }), { status: 402 })
    );
    const provider = new MinimaxProvider({ fetch: fetchMock });

    await expect(
      provider.chatCompletion({
        model: 'minimax/MiniMax-M3',
        providerModel: 'MiniMax-M3',
        credential: fixtureCredential,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('Minimax request failed (402)');
  });

  it('streams SSE chunks and defers usage to the trailing pre-DONE chunk', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl_minimax_s","model":"MiniMax-M3","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_minimax_s","choices":[{"index":0,"delta":{"content":"Hello"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_minimax_s","choices":[{"index":0,"delta":{"content":" world"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_minimax_s","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
        // With stream_options.include_usage, usage rides a trailing
        // choices-EMPTY chunk just before [DONE].
        'data: {"id":"chatcmpl_minimax_s","choices":[],"usage":{"prompt_tokens":9,"completion_tokens":4}}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'minimax/MiniMax-M3',
      providerModel: 'MiniMax-M3',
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

  it('keeps the last usage when a surface reports it inline and trailing', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl_minimax_s","choices":[{"index":0,"delta":{"content":"Hi"},"finish_reason":null}],"usage":{"prompt_tokens":3,"completion_tokens":1}}\n\n',
        'data: {"id":"chatcmpl_minimax_s","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
        'data: {"id":"chatcmpl_minimax_s","choices":[],"usage":{"prompt_tokens":9,"completion_tokens":4}}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'minimax/MiniMax-M3',
      providerModel: 'MiniMax-M3',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    const chunks = events.map((event) => event.data as Record<string, unknown>);
    expect(chunks.at(-1)?.usage).toEqual({ prompt_tokens: 9, completion_tokens: 4 });
  });

  it('splits the inline <think> block into reasoning_content deltas across chunk boundaries', async () => {
    // Live-verified shape (2026-10-02): M3 streams reasoning INSIDE content
    // wrapped in <think>…</think>, the closing tag can split across chunk
    // boundaries, and the stream ends after the trailing usage chunk with no
    // `data: [DONE]`.
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl_minimax_s","choices":[{"index":0,"delta":{"role":"assistant","content":"<think>\\nThinking"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_minimax_s","choices":[{"index":0,"delta":{"content":" hard</th"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_minimax_s","choices":[{"index":0,"delta":{"content":"ink>\\nanswer text"},"finish_reason":"stop"}]}\n\n',
        'data: {"id":"chatcmpl_minimax_s","choices":[],"usage":{"prompt_tokens":10,"completion_tokens":5}}\n\n'
      ])
    );
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'minimax/MiniMax-M3',
      providerModel: 'MiniMax-M3',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    const chunks = events.map((event) => event.data as Record<string, unknown>);
    expect(chunks[0].choices).toEqual([
      { index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }
    ]);
    expect(chunks[1].choices).toEqual([
      { index: 0, delta: { reasoning_content: '\nThinking' }, finish_reason: null }
    ]);
    expect(chunks[2].choices).toEqual([
      { index: 0, delta: { reasoning_content: ' hard' }, finish_reason: null }
    ]);
    expect(chunks[3].choices).toEqual([
      { index: 0, delta: { content: '\nanswer text' }, finish_reason: null }
    ]);
    // The deferred closing chunk still carries the trailing usage + finish.
    expect(chunks[4].choices).toEqual([{ index: 0, delta: {}, finish_reason: 'stop' }]);
    expect(chunks[4].usage).toEqual({ prompt_tokens: 10, completion_tokens: 5 });
  });

  it('keeps an unterminated <think> block as reasoning when the budget cuts the stream', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl_minimax_s","choices":[{"index":0,"delta":{"content":"<think>only reasoning so far"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_minimax_s","choices":[{"index":0,"delta":{},"finish_reason":"length"}]}\n\n'
      ])
    );
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'minimax/MiniMax-M3',
      providerModel: 'MiniMax-M3',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    const chunks = events.map((event) => event.data as Record<string, unknown>);
    expect(chunks[1].choices).toEqual([
      { index: 0, delta: { reasoning_content: 'only reasoning so far' }, finish_reason: null }
    ]);
    expect(chunks.at(-1)?.choices).toEqual([{ index: 0, delta: {}, finish_reason: 'length' }]);
  });

  it('strips the leading <think> block from non-stream content', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          id: 'chatcmpl_minimax_123',
          model: 'MiniMax-M3',
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: '<think>internal reasoning</think>\nFinal answer' },
              finish_reason: 'stop'
            }
          ],
          usage: { prompt_tokens: 11, completion_tokens: 7 }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const response = await provider.chatCompletion({
      model: 'minimax/MiniMax-M3',
      providerModel: 'MiniMax-M3',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(response.content).toBe('Final answer');
  });

  it('forwards reasoning_content deltas when the model streams them', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl_minimax_s","choices":[{"index":0,"delta":{"reasoning_content":"thinking"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_minimax_s","choices":[{"index":0,"delta":{"content":"Answer"},"finish_reason":null}]}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'minimax/MiniMax-M3',
      providerModel: 'MiniMax-M3',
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
        'data: {"id":"chatcmpl_minimax_s","choices":[{"index":0,"delta":{"content":"partial"},"finish_reason":null}]}\n\n'
      ])
    );
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'minimax/MiniMax-M3',
      providerModel: 'MiniMax-M3',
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
    const provider = new MinimaxProvider({ fetch: fetchMock });

    await expect(
      collectStream(provider, {
        model: 'minimax/MiniMax-M3',
        providerModel: 'MiniMax-M3',
        credential: fixtureCredential,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('Minimax stream failed (200)');
  });

  it('lists models from the OpenAI-compatible endpoint', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          object: 'list',
          data: [
            { id: 'MiniMax-M3', object: 'model' },
            { id: 'MiniMax-M2.7', object: 'model' },
            { id: '', object: 'model' }
          ]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const models = await provider.listModels({ credential: fixtureCredential });

    expect(models).toEqual(['MiniMax-M3', 'MiniMax-M2.7']);
    expect(fetchMock.mock.calls[0][0]).toBe(`${MINIMAX_DEFAULT_BASE_URL}/models`);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)['authorization']).toBe(
      'Bearer minimax-fixture-key'
    );
  });

  it('returns an empty model list without a credential', async () => {
    const fetchMock = vi.fn();
    const provider = new MinimaxProvider({ fetch: fetchMock });

    expect(await provider.listModels({})).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('surfaces model-list failures with status and body', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: 'No auth credentials found' }), { status: 401 })
    );
    const provider = new MinimaxProvider({ fetch: fetchMock });

    await expect(provider.listModels({ credential: fixtureCredential })).rejects.toThrow(
      'Minimax model list failed (401)'
    );
  });

  it('builds bearer headers from the credential', () => {
    expect(createMinimaxHeaders(fixtureCredential)).toEqual({
      authorization: 'Bearer minimax-fixture-key',
      'content-type': 'application/json'
    });
  });
});

describe('MinimaxProvider native Anthropic surface', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const messageRequest = {
    model: 'minimax/MiniMax-M3',
    providerModel: 'MiniMax-M3',
    credential: fixtureCredential,
    maxTokens: 2048,
    system: 'Be terse.',
    messages: [{ role: 'user', content: 'hello' }]
  };

  function createAnthropicMessageResponse(): Response {
    return new Response(
      JSON.stringify({
        id: 'minimax_anthropic_123',
        type: 'message',
        role: 'assistant',
        model: 'MiniMax-M3',
        content: [{ type: 'text', text: 'Hello from /anthropic' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 15, cache_read_input_tokens: 155, output_tokens: 1 }
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }

  async function collectMessagesStream(provider: MinimaxProvider) {
    const events = [];
    for await (const event of provider.streamMessages(messageRequest)) {
      events.push(event);
    }
    return events;
  }

  it('posts Anthropic messages to the /anthropic surface with version headers', async () => {
    const fetchMock = vi.fn(async () => createAnthropicMessageResponse());
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const response = await provider.messages(messageRequest);

    // Cache-hit prompts (input 15 + cache_read 155) sum like the OpenAI aliases.
    expect(response).toEqual({
      id: 'minimax_anthropic_123',
      model: 'MiniMax-M3',
      content: 'Hello from /anthropic',
      usage: { inputTokens: 170, outputTokens: 1 }
    });
    expect(fetchMock).toHaveBeenCalledWith(
      `${MINIMAX_DEFAULT_BASE_URL.replace(/\/v1$/, '')}/anthropic/v1/messages`,
      expect.objectContaining({
        method: 'POST',
        headers: {
          authorization: 'Bearer minimax-fixture-key',
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json'
        }
      })
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'MiniMax-M3',
      max_tokens: 2048,
      system: 'Be terse.',
      messages: [{ role: 'user', content: 'hello' }]
    });
  });

  it('derives the anthropic base URL from a custom base URL and lets an explicit override win', async () => {
    const fetchMock = vi.fn(async () => createAnthropicMessageResponse());
    const derived = new MinimaxProvider({
      fetch: fetchMock,
      baseUrl: 'https://minimax-proxy.test/v1/'
    });
    await derived.messages(messageRequest);
    expect(fetchMock.mock.calls[0][0]).toBe('https://minimax-proxy.test/anthropic/v1/messages');

    const explicit = new MinimaxProvider({
      fetch: fetchMock,
      baseUrl: 'https://minimax-proxy.test/v1',
      anthropicBaseUrl: 'https://anthropic-proxy.test/anthropic/'
    });
    await explicit.messages(messageRequest);
    expect(fetchMock.mock.calls[1][0]).toBe('https://anthropic-proxy.test/anthropic/v1/messages');
  });

  it('throws a helpful error when the API key is missing', async () => {
    const provider = new MinimaxProvider({ fetch: vi.fn() });

    await expect(provider.messages({ ...messageRequest, credential: undefined })).rejects.toThrow(
      'MINIMAX_API_KEY'
    );
  });

  it('surfaces upstream messages failures with status and verbatim body', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            type: 'error',
            error: {
              type: 'authentication_error',
              message:
                "login fail: Please carry the API secret key in the 'X-Api-Key' field of the request header"
            },
            request_id: 'fixture-request-id'
          }),
          { status: 401 }
        )
    );
    const provider = new MinimaxProvider({ fetch: fetchMock });

    await expect(provider.messages(messageRequest)).rejects.toThrow(
      'Minimax messages request failed (401): {"type":"error","error":{"type":"authentication_error"'
    );
  });

  it('passes the vendor SSE lifecycle through verbatim (ping first, signature_delta included)', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'event: message_start\ndata: {"type":"message_start","message":{"id":"minimax_s","model":"MiniMax-M2.7","usage":{"input_tokens":48,"output_tokens":0}}}\n\n',
        'event: ping\ndata: {"type":"ping"}\n\n',
        'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"brief thought"}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"sig-fixture"}}\n\n',
        'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
        'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"ok"}}\n\n',
        'event: content_block_stop\ndata: {"type":"content_block_stop","index":1}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"input_tokens":48,"output_tokens":75}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n'
      ])
    );
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const events = await collectMessagesStream(provider);

    expect(events.map((event) => event.type)).toEqual([
      'message_start',
      'ping',
      'content_block_start',
      'content_block_delta',
      'content_block_delta',
      'content_block_stop',
      'content_block_start',
      'content_block_delta',
      'content_block_stop',
      'message_delta',
      'message_stop'
    ]);
    expect((events.at(-1)?.data as { type: string }).type).toBe('message_stop');

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).stream).toBe(true);
  });

  it('rejects a stream response that is a 200 JSON body', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { message: 'bad model' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
    );
    const provider = new MinimaxProvider({ fetch: fetchMock });

    await expect(collectMessagesStream(provider)).rejects.toThrow(
      'Minimax message stream failed (200)'
    );
  });
});
