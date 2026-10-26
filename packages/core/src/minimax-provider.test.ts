import { afterEach, describe, expect, it, vi } from 'vitest';
import { InvalidRequestError, ProviderCredentialMissingError } from './errors.js';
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

  it('forwards service_tier to the upstream body when the request carries serviceTier', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new MinimaxProvider({ fetch: fetchMock });

    await provider.chatCompletion({
      model: 'minimax/MiniMax-M3',
      providerModel: 'MiniMax-M3',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }],
      serviceTier: 'priority'
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).service_tier).toBe('priority');
  });

  it('forwards service_tier on the stream path too (shared body builder)', async () => {
    const fetchMock = vi.fn(async () => sseResponse(['data: [DONE]\n\n']));
    const provider = new MinimaxProvider({ fetch: fetchMock });

    await collectStream(provider, {
      model: 'minimax/MiniMax-M3',
      providerModel: 'MiniMax-M3',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }],
      serviceTier: 'priority'
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.stream).toBe(true);
    expect(body.service_tier).toBe('priority');
  });

  it('omits service_tier from the body when the request carries no serviceTier', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new MinimaxProvider({ fetch: fetchMock });

    await provider.chatCompletion({
      model: 'minimax/MiniMax-M3',
      providerModel: 'MiniMax-M3',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect('service_tier' in JSON.parse(String(init.body))).toBe(false);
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

describe('MinimaxProvider tools', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // Anthropic-shaped fixture (rides the /anthropic body verbatim).
  const anthropicTool = {
    name: 'get_weather',
    description: 'Look up current weather',
    input_schema: { type: 'object', properties: { city: { type: 'string' } } }
  };
  // OpenAI-shaped fixture (rides the chat body verbatim).
  const chatTool = {
    type: 'function' as const,
    function: {
      name: 'get_weather',
      description: 'Look up current weather',
      parameters: { type: 'object', properties: { city: { type: 'string' } } }
    }
  };

  const messageRequest = {
    model: 'minimax/MiniMax-M3',
    providerModel: 'MiniMax-M3',
    credential: fixtureCredential,
    maxTokens: 2048,
    messages: [{ role: 'user' as const, content: 'Weather in Tokyo?' }],
    tools: [anthropicTool],
    toolChoice: { type: 'tool' as const, name: 'get_weather' }
  };

  const chatRequest = {
    model: 'minimax/MiniMax-M3',
    providerModel: 'MiniMax-M3',
    credential: fixtureCredential,
    messages: [{ role: 'user' as const, content: 'Weather in Tokyo?' }]
  };

  function createToolUseMessageResponse(): Response {
    // Live-probed 2026-10-08 (MiniMax-M3): text + tool_use blocks, NO
    // stop_sequence field, base_resp-style wrapper tolerated upstream.
    return new Response(
      JSON.stringify({
        id: 'minimax_tool_123',
        type: 'message',
        model: 'MiniMax-M3',
        content: [
          { type: 'text', text: 'Checking the weather.' },
          { type: 'tool_use', id: 'call_fixture', name: 'get_weather', input: { city: 'Tokyo' } }
        ],
        stop_reason: 'tool_use',
        usage: { input_tokens: 25, output_tokens: 18 }
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }

  function createToolCallsChatResponse(): Response {
    return new Response(
      JSON.stringify({
        id: 'chatcmpl_minimax_tool',
        model: 'MiniMax-M3',
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: 'Checking the weather.',
              tool_calls: [
                {
                  index: 0,
                  id: 'call_fixture',
                  type: 'function',
                  function: { name: 'get_weather', arguments: '{"city":"Tokyo"}' }
                }
              ]
            },
            finish_reason: 'tool_calls'
          }
        ],
        usage: { prompt_tokens: 19, completion_tokens: 12 }
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }

  it('declares tool support', () => {
    expect(new MinimaxProvider({ fetch: vi.fn() }).supportsTools).toBe(true);
  });

  it('carries tools and tool_choice on both /anthropic request bodies', async () => {
    const messagesMock = vi.fn(async () => createToolUseMessageResponse());
    await new MinimaxProvider({ fetch: messagesMock }).messages(messageRequest);
    const [, messagesInit] = messagesMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(messagesInit.body)).tools).toEqual([anthropicTool]);
    expect(JSON.parse(String(messagesInit.body)).tool_choice).toEqual({
      type: 'tool',
      name: 'get_weather'
    });

    const streamMock = vi.fn(async () =>
      sseResponse([
        'data: {"type":"message_start","message":{"id":"minimax_s"}}\n\n',
        'data: {"type":"message_stop"}\n\n'
      ])
    );
    const provider = new MinimaxProvider({ fetch: streamMock });
    for await (const _ of provider.streamMessages(messageRequest)) {
      // Drain the stream; the assertion is on the outgoing body.
      void _;
    }
    const [, streamInit] = streamMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(streamInit.body)).tools).toEqual([anthropicTool]);
    expect(JSON.parse(String(streamInit.body)).tool_choice).toEqual({
      type: 'tool',
      name: 'get_weather'
    });
  });

  it('maps a non-stream /anthropic tool_use response onto toolCalls and finishReason', async () => {
    const provider = new MinimaxProvider({ fetch: vi.fn(async () => createToolUseMessageResponse()) });

    const response = await provider.messages(messageRequest);

    expect(response.content).toBe('Checking the weather.');
    expect(response.toolCalls).toEqual([
      {
        id: 'call_fixture',
        type: 'function',
        function: { name: 'get_weather', arguments: '{"city":"Tokyo"}' }
      }
    ]);
    expect(response.finishReason).toBe('tool_calls');
  });

  it('carries tools and tool_choice on the chat body and omits both on toolChoice none', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    await new MinimaxProvider({ fetch: fetchMock }).chatCompletion({
      ...chatRequest,
      tools: [chatTool],
      toolChoice: 'auto'
    });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.tools).toEqual([chatTool]);
    expect(body.tool_choice).toBe('auto');

    const noneMock = vi.fn(async () => createChatCompletionResponse());
    await new MinimaxProvider({ fetch: noneMock }).chatCompletion({
      ...chatRequest,
      tools: [chatTool],
      toolChoice: 'none'
    });
    const [, noneInit] = noneMock.mock.calls[0] as [string, RequestInit];
    const noneBody = JSON.parse(String(noneInit.body));
    expect('tools' in noneBody).toBe(false);
    expect('tool_choice' in noneBody).toBe(false);
  });

  it('maps chat message.tool_calls onto toolCalls and finishReason (vendor index field dropped)', async () => {
    const provider = new MinimaxProvider({ fetch: vi.fn(async () => createToolCallsChatResponse()) });

    const response = await provider.chatCompletion({ ...chatRequest, tools: [chatTool] });

    expect(response.toolCalls).toEqual([
      {
        id: 'call_fixture',
        type: 'function',
        function: { name: 'get_weather', arguments: '{"city":"Tokyo"}' }
      }
    ]);
    expect(response.finishReason).toBe('tool_calls');
  });

  it('passes delta.tool_calls fragments through verbatim (untouched by the think splitter), closing with finish_reason tool_calls', async () => {
    // No `data: [DONE]` — MiniMax ends the stream after the trailing
    // choices-empty usage chunk, so the post-loop closing chunk carries the
    // finish + usage.
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl_minimax_s","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_minimax_s","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_fixture","type":"function","function":{"name":"get_weather","arguments":""}}]},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_minimax_s","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"city\\":\\"Tokyo\\"}"}}]},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_minimax_s","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n',
        'data: {"id":"chatcmpl_minimax_s","choices":[],"usage":{"prompt_tokens":19,"completion_tokens":12}}\n\n'
      ])
    );
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const events = await collectStream(provider, { ...chatRequest, tools: [chatTool] });

    const chunks = events.map((event) => event.data as Record<string, unknown>);
    expect(chunks[1].choices).toEqual([
      {
        index: 0,
        delta: {
          tool_calls: [
            {
              index: 0,
              id: 'call_fixture',
              type: 'function',
              function: { name: 'get_weather', arguments: '' }
            }
          ]
        },
        finish_reason: null
      }
    ]);
    expect(chunks[2].choices).toEqual([
      {
        index: 0,
        delta: {
          tool_calls: [{ index: 0, function: { arguments: '{"city":"Tokyo"}' } }]
        },
        finish_reason: null
      }
    ]);
    expect(chunks[3].choices).toEqual([{ index: 0, delta: {}, finish_reason: 'tool_calls' }]);
    expect(chunks.at(-1)?.choices).toEqual([{ index: 0, delta: {}, finish_reason: 'tool_calls' }]);
    expect(chunks.at(-1)?.usage).toEqual({ prompt_tokens: 19, completion_tokens: 12 });
  });
});

describe('MinimaxProvider imageGeneration', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // Docs-shaped success fixture (image API reference): MiniMax's own envelope
  // carries id + metadata + base_resp — none of which map onto the gateway
  // response. Overrides shallow-merge at the top level.
  function imageGenerationResponse(overrides?: Record<string, unknown>): Response {
    return new Response(
      JSON.stringify({
        id: '03ff3cd0820949eb8a410056b5f21d38',
        data: { image_base64: ['aGVsbG8='] },
        metadata: { success_count: '1', failed_count: '0' },
        base_resp: { status_code: 0, status_msg: 'success' },
        ...overrides
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }

  const baseRequest = {
    model: 'minimax/image-01',
    providerModel: 'image-01',
    credential: fixtureCredential,
    prompt: 'a watercolor cat astronaut'
  };

  it('generates via /image_generation, mapping image_base64 onto b64_json and dropping the MiniMax envelope', async () => {
    const fetchMock = vi.fn(async () => imageGenerationResponse());
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const response = await provider.imageGeneration({ ...baseRequest, responseFormat: 'b64_json' });

    // Exactly one key per item — no url/revised_prompt leakage — and none of
    // MiniMax's own envelope fields (id/metadata/base_resp) on the result.
    expect(response.data).toEqual([{ b64_json: 'aGVsbG8=' }]);
    expect(response.data[0]).not.toHaveProperty('url');
    expect(response.data[0]).not.toHaveProperty('revised_prompt');
    expect(response).not.toHaveProperty('id');
    expect(response).not.toHaveProperty('metadata');
    expect(response).not.toHaveProperty('base_resp');
    expect(typeof response.created).toBe('number');

    expect(fetchMock).toHaveBeenCalledWith(
      `${MINIMAX_DEFAULT_BASE_URL}/image_generation`,
      expect.objectContaining({
        method: 'POST',
        headers: {
          authorization: 'Bearer minimax-fixture-key',
          'content-type': 'application/json'
        }
      })
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const requestBody = JSON.parse(String(init.body));
    expect(requestBody).toEqual({
      model: 'image-01',
      prompt: 'a watercolor cat astronaut',
      response_format: 'base64'
    });
    for (const key of [
      'n',
      'aspect_ratio',
      'size',
      'quality',
      'output_format',
      'subject_reference',
      'width',
      'height',
      'seed'
    ]) {
      expect(requestBody).not.toHaveProperty(key);
    }
  });

  it('maps responseFormat url to MiniMax response_format url and image_urls onto url items', async () => {
    const fetchMock = vi.fn(
      async () =>
        imageGenerationResponse({
          data: { image_urls: ['https://MiniMax-fixture-bucket.example/img_abc.jpeg'] }
        })
    );
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const response = await provider.imageGeneration({ ...baseRequest, responseFormat: 'url' });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).response_format).toBe('url');
    expect(response.data).toEqual([{ url: 'https://MiniMax-fixture-bucket.example/img_abc.jpeg' }]);
    expect(response.data[0]).not.toHaveProperty('b64_json');
  });

  it('sends no response_format key when responseFormat is omitted', async () => {
    const fetchMock = vi.fn(async () => imageGenerationResponse());
    const provider = new MinimaxProvider({ fetch: fetchMock });

    await provider.imageGeneration(baseRequest);

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).not.toHaveProperty('response_format');
  });

  it('synthesizes created from the injected clock (MiniMax sends no created field)', async () => {
    const fetchMock = vi.fn(async () => imageGenerationResponse());
    const provider = new MinimaxProvider({ fetch: fetchMock, now: () => 1_700_000_000_000 });

    const response = await provider.imageGeneration(baseRequest);

    expect(response.created).toBe(1_700_000_000);
  });

  // Gateway size "WxH" snaps to the nearest MiniMax aspect_ratio in log space;
  // 2:1 input (1024x512) lands on 16:9 — nearer than 21:9 in log space.
  // MiniMax has no resolution knob, so no resolution key is ever sent.
  it.each([
    ['1024x1024', '1:1'],
    ['1920x1080', '16:9'],
    ['1152x864', '4:3'],
    ['1248x832', '3:2'],
    ['832x1248', '2:3'],
    ['864x1152', '3:4'],
    ['720x1280', '9:16'],
    ['2560x1080', '21:9'],
    ['1080x1920', '9:16'],
    ['1024x768', '4:3'],
    ['1024x512', '16:9'],
    ['512x1024', '9:16'],
    ['1300x600', '21:9']
  ])('translates size %s to aspect_ratio %s', async (size, aspectRatio) => {
    const fetchMock = vi.fn(async () => imageGenerationResponse());
    const provider = new MinimaxProvider({ fetch: fetchMock });

    await provider.imageGeneration({ ...baseRequest, size });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.aspect_ratio).toBe(aspectRatio);
    expect(body).not.toHaveProperty('size');
    expect(body).not.toHaveProperty('resolution');
  });

  it('forwards n alongside the translated aspect_ratio', async () => {
    const fetchMock = vi.fn(async () => imageGenerationResponse());
    const provider = new MinimaxProvider({ fetch: fetchMock });

    await provider.imageGeneration({ ...baseRequest, n: 3, size: '1024x1024' });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.n).toBe(3);
    expect(body.aspect_ratio).toBe('1:1');
  });

  it('maps a short data list verbatim when n exceeds returned images', async () => {
    const fetchMock = vi.fn(async () => imageGenerationResponse({ data: { image_base64: ['aGVsbG8='] } }));
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const response = await provider.imageGeneration({ ...baseRequest, n: 2 });

    expect(response.data).toHaveLength(1);
  });

  it('maps multiple image_base64 items in order', async () => {
    const fetchMock = vi.fn(
      async () => imageGenerationResponse({ data: { image_base64: ['aGVsbG8=', 'aGVsbG8y'] } })
    );
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const response = await provider.imageGeneration(baseRequest);

    expect(response.data).toEqual([{ b64_json: 'aGVsbG8=' }, { b64_json: 'aGVsbG8y' }]);
  });

  it('tolerates an empty data object with a zero base_resp status', async () => {
    const fetchMock = vi.fn(async () => imageGenerationResponse({ data: {} }));
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const response = await provider.imageGeneration(baseRequest);

    expect(response.data).toEqual([]);
  });

  it('forwards output_format verbatim when the request carries outputFormat', async () => {
    const fetchMock = vi.fn(async () => imageGenerationResponse());
    const provider = new MinimaxProvider({ fetch: fetchMock });

    await provider.imageGeneration({ ...baseRequest, outputFormat: 'png' });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).output_format).toBe('png');
  });

  it('rejects quality before any fetch — image-01 has no quality knob', async () => {
    const fetchMock = vi.fn();
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const error = await provider
      .imageGeneration({ ...baseRequest, quality: 'high' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toContain('"quality"');
    expect(requestError.message).toContain('aspect_ratio');
    expect(requestError.statusCode).toBe(400);
    expect(requestError.code).toBe('invalid_request');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['1024', '1024x0'])('rejects malformed size %s before any fetch', async (size) => {
    const fetchMock = vi.fn();
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const error = await provider
      .imageGeneration({ ...baseRequest, size })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toContain('Invalid size');
    expect(requestError.message).toContain('WxH');
    expect(requestError.statusCode).toBe(400);
    expect(requestError.code).toBe('invalid_request');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('surfaces an in-band base_resp failure carried in a 200 envelope', async () => {
    const fetchMock = vi.fn(
      async () =>
        imageGenerationResponse({
          data: {},
          base_resp: { status_code: 1026, status_msg: 'Sensitive content detected in prompt' }
        })
    );
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const error = await provider.imageGeneration(baseRequest).catch((caught: unknown) => caught);

    expect((error as Error).message).toContain('Minimax image generation failed (1026)');
    expect((error as Error).message).toContain('Sensitive content detected in prompt');
  });

  it('passes a non-OK upstream failure through with status and verbatim body', async () => {
    const bodyText = '{"base_resp":{"status_code":1004,"status_msg":"authorized_error"}}';
    const fetchMock = vi.fn(async () => new Response(bodyText, { status: 401 }));
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const error = await provider.imageGeneration(baseRequest).catch((caught: unknown) => caught);

    expect((error as Error).message).toContain('Minimax image generation failed (401)');
    expect((error as Error).message).toContain(bodyText);
  });

  it('throws the missing-credential error before any fetch for image generation', async () => {
    const fetchMock = vi.fn();
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const error = await provider
      .imageGeneration({
        model: 'minimax/image-01',
        providerModel: 'image-01',
        prompt: 'a watercolor cat astronaut'
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProviderCredentialMissingError);
    expect((error as Error).message).toContain('MINIMAX_API_KEY');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('MinimaxProvider imageEdit', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  type ImageEditRequest = Parameters<MinimaxProvider['imageEdit']>[0];

  const PNG_B64 = 'iVBORw0KGgo=';
  const JPEG_B64 = '/9j/4AAQSkZJRg=';
  const GIF_B64 = 'R0lGODlhAQABAIAAAAAAAP///yH5BAE=';
  const WEBP_B64 = 'UklGRhIAAABXRUJQVlA4';
  const EDIT_PROMPT =
    'the same orange tabby cat with its blue scarf, now on a wooden park bench in autumn';

  // Same MiniMax envelope shape the imageGeneration fixture carries (id +
  // metadata + base_resp — none of which map onto the gateway response).
  // Local copy — the generation fixture above is untouched. Overrides
  // shallow-merge at the top level.
  function imageEditResponse(overrides?: Record<string, unknown>): Response {
    return new Response(
      JSON.stringify({
        id: '03ff3cd0820949eb8a410056b5f21d38',
        data: { image_base64: ['aGVsbG8='] },
        metadata: { success_count: '1', failed_count: '0' },
        base_resp: { status_code: 0, status_msg: 'success' },
        ...overrides
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }

  function createEditRequest(
    image: ImageEditRequest['image'],
    extra: Partial<Omit<ImageEditRequest, 'image'>> = {}
  ): ImageEditRequest {
    return {
      model: 'minimax/image-01',
      providerModel: 'image-01',
      credential: fixtureCredential,
      prompt: EDIT_PROMPT,
      image,
      ...extra
    };
  }

  it('edits via /image_generation, wrapping bare base64 as a sniffed PNG data URL (b64_json mode)', async () => {
    const fetchMock = vi.fn(async () => imageEditResponse());
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const response = await provider.imageEdit(
      createEditRequest(PNG_B64, { responseFormat: 'b64_json' })
    );

    // Exactly one key per item — no url leakage — and none of MiniMax's own
    // envelope fields (id/metadata/base_resp) on the result.
    expect(response.data).toEqual([{ b64_json: 'aGVsbG8=' }]);
    expect(response.data[0]).not.toHaveProperty('url');
    expect(response).not.toHaveProperty('id');
    expect(response).not.toHaveProperty('metadata');
    expect(response).not.toHaveProperty('base_resp');
    expect(typeof response.created).toBe('number');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      `${MINIMAX_DEFAULT_BASE_URL}/image_generation`,
      expect.objectContaining({
        method: 'POST',
        headers: {
          authorization: 'Bearer minimax-fixture-key',
          'content-type': 'application/json'
        }
      })
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body).toEqual({
      model: 'image-01',
      prompt: EDIT_PROMPT,
      subject_reference: [{ type: 'character', image_file: 'data:image/png;base64,iVBORw0KGgo=' }],
      response_format: 'base64'
    });
    for (const key of [
      'n',
      'aspect_ratio',
      'size',
      'quality',
      'mask',
      'output_format',
      'image',
      'width',
      'height',
      'seed'
    ]) {
      expect(body).not.toHaveProperty(key);
    }
  });

  it.each([
    ['JPEG', JPEG_B64, 'data:image/jpeg;base64,/9j/4AAQSkZJRg='],
    ['GIF', GIF_B64, 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAE='],
    ['WebP', WEBP_B64, 'data:image/webp;base64,UklGRhIAAABXRUJQVlA4'],
    ['unknown-magic', 'notamagic', 'data:image/png;base64,notamagic']
  ])('sniffs %s base64 references into a data URL', async (_format, reference, wrapped) => {
    const fetchMock = vi.fn(async () => imageEditResponse());
    const provider = new MinimaxProvider({ fetch: fetchMock });

    await provider.imageEdit(createEditRequest(reference));

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).subject_reference[0].image_file).toBe(wrapped);
  });

  it('passes data URLs through without re-wrapping', async () => {
    const fetchMock = vi.fn(async () => imageEditResponse());
    const provider = new MinimaxProvider({ fetch: fetchMock });

    await provider.imageEdit(createEditRequest('data:image/webp;base64,AAAA'));

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).subject_reference[0].image_file).toBe(
      'data:image/webp;base64,AAAA'
    );
  });

  it('passes public https URLs through verbatim (the R2-proven public-URL lane)', async () => {
    const fetchMock = vi.fn(async () => imageEditResponse());
    const provider = new MinimaxProvider({ fetch: fetchMock });

    await provider.imageEdit(createEditRequest('https://MiniMax-fixture-bucket.example/ref.jpeg'));

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).subject_reference[0].image_file).toBe(
      'https://MiniMax-fixture-bucket.example/ref.jpeg'
    );
  });

  it('sends a single subject_reference for a single-element image array', async () => {
    const fetchMock = vi.fn(async () => imageEditResponse());
    const provider = new MinimaxProvider({ fetch: fetchMock });

    await provider.imageEdit(createEditRequest([PNG_B64], { responseFormat: 'b64_json' }));

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    // The body is identical to the string-reference happy path above.
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'image-01',
      prompt: EDIT_PROMPT,
      subject_reference: [{ type: 'character', image_file: 'data:image/png;base64,iVBORw0KGgo=' }],
      response_format: 'base64'
    });
  });

  it('rejects an empty image array before any fetch', async () => {
    const fetchMock = vi.fn();
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const error = await provider.imageEdit(createEditRequest([])).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toContain('exactly one image reference');
    expect(requestError.statusCode).toBe(400);
    expect(requestError.code).toBe('invalid_request');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects more than one reference before any fetch, quoting the upstream exactly-1 rule', async () => {
    const fetchMock = vi.fn();
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const error = await provider
      .imageEdit(createEditRequest([PNG_B64, JPEG_B64]))
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toContain('2 provided, exactly 1 accepted');
    expect(requestError.message).toContain('image_reference must be one');
    expect(requestError.statusCode).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a blank reference before any fetch', async () => {
    const fetchMock = vi.fn();
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const error = await provider
      .imageEdit(createEditRequest(['   ']))
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toContain('Invalid image reference');
    expect(requestError.statusCode).toBe(400);
    expect(requestError.code).toBe('invalid_request');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a file id as the reference before any fetch', async () => {
    const fetchMock = vi.fn();
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const error = await provider
      .imageEdit(createEditRequest('file-abc123notbase64'))
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toContain('file id');
    expect(requestError.statusCode).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects mask before any fetch — edits are identity-preserving subject_reference i2i', async () => {
    const fetchMock = vi.fn();
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const error = await provider
      .imageEdit(createEditRequest(PNG_B64, { mask: PNG_B64 }))
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toContain('"mask"');
    expect(requestError.message).toContain('identity-preserving');
    expect(requestError.statusCode).toBe(400);
    expect(requestError.code).toBe('invalid_request');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects quality before any fetch — image-01 has no quality knob on edits either', async () => {
    const fetchMock = vi.fn();
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const error = await provider
      .imageEdit(createEditRequest(PNG_B64, { quality: 'high' }))
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toContain('"quality"');
    expect(requestError.message).toContain('Minimax image editing');
    expect(requestError.statusCode).toBe(400);
    expect(requestError.code).toBe('invalid_request');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['1024', '1024x0'])('rejects malformed size %s with the editing wording before any fetch', async (size) => {
    const fetchMock = vi.fn();
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const error = await provider
      .imageEdit(createEditRequest(PNG_B64, { size }))
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toContain('Invalid size');
    expect(requestError.message).toContain('Minimax image editing');
    expect(requestError.message).not.toContain('generation');
    expect(requestError.statusCode).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reuses the shared size translation on edits — 1920x1080 becomes 16:9', async () => {
    const fetchMock = vi.fn(async () => imageEditResponse());
    const provider = new MinimaxProvider({ fetch: fetchMock });

    await provider.imageEdit(createEditRequest(PNG_B64, { size: '1920x1080' }));

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.aspect_ratio).toBe('16:9');
    expect(body).not.toHaveProperty('size');
  });

  it('omits aspect_ratio when size is omitted', async () => {
    const fetchMock = vi.fn(async () => imageEditResponse());
    const provider = new MinimaxProvider({ fetch: fetchMock });

    await provider.imageEdit(createEditRequest(PNG_B64));

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).not.toHaveProperty('aspect_ratio');
  });

  it('forwards n and output_format verbatim', async () => {
    const fetchMock = vi.fn(async () => imageEditResponse());
    const provider = new MinimaxProvider({ fetch: fetchMock });

    await provider.imageEdit(createEditRequest(PNG_B64, { n: 2, outputFormat: 'png' }));

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.n).toBe(2);
    expect(body.output_format).toBe('png');
  });

  it('maps responseFormat url to MiniMax response_format url and image_urls onto url items', async () => {
    const fetchMock = vi.fn(
      async () =>
        imageEditResponse({
          data: { image_urls: ['https://MiniMax-fixture-bucket.example/edit_abc.jpeg'] }
        })
    );
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const response = await provider.imageEdit(createEditRequest(PNG_B64, { responseFormat: 'url' }));

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).response_format).toBe('url');
    expect(response.data).toEqual([{ url: 'https://MiniMax-fixture-bucket.example/edit_abc.jpeg' }]);
    expect(response.data[0]).not.toHaveProperty('b64_json');
  });

  it('surfaces an in-band base_resp failure carried in a 200 envelope', async () => {
    const fetchMock = vi.fn(
      async () =>
        imageEditResponse({
          data: {},
          base_resp: { status_code: 2013, status_msg: 'invalid params, image_reference must be one' }
        })
    );
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const error = await provider.imageEdit(createEditRequest(PNG_B64)).catch((caught: unknown) => caught);

    expect((error as Error).message).toContain('Minimax image editing failed (2013)');
    expect((error as Error).message).toContain('image_reference must be one');
  });

  it('passes a non-OK upstream failure through with status and verbatim body', async () => {
    const bodyText = '{"base_resp":{"status_code":1004,"status_msg":"authorized_error"}}';
    const fetchMock = vi.fn(async () => new Response(bodyText, { status: 400 }));
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const error = await provider.imageEdit(createEditRequest(PNG_B64)).catch((caught: unknown) => caught);

    expect((error as Error).message).toContain('Minimax image editing failed (400)');
    expect((error as Error).message).toContain(bodyText);
  });

  it('synthesizes created from the injected clock (the fixture carries no created field)', async () => {
    const fetchMock = vi.fn(async () => imageEditResponse());
    const provider = new MinimaxProvider({ fetch: fetchMock, now: () => 1_700_000_000_000 });

    const response = await provider.imageEdit(createEditRequest(PNG_B64));

    expect(response.created).toBe(1_700_000_000);
  });

  it('throws the missing-credential error before any fetch for image editing', async () => {
    const fetchMock = vi.fn();
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const error = await provider
      .imageEdit({
        model: 'minimax/image-01',
        providerModel: 'image-01',
        prompt: EDIT_PROMPT,
        image: PNG_B64
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProviderCredentialMissingError);
    expect((error as Error).message).toContain('MINIMAX_API_KEY');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('MinimaxProvider speechGeneration', () => {
  const HEX_MP3 = Buffer.from(new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00, 0x00])).toString('hex');

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('posts the t2a_v2 dialect, decodes the hex audio to bytes, derives the content-type', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            data: { audio: HEX_MP3, status: 2 },
            extra_info: { usage_characters: 34, audio_format: 'mp3' },
            base_resp: { status_code: 0, status_msg: 'success' }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    );
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const response = await provider.speechGeneration({
      model: 'minimax/speech-2.8-hd',
      providerModel: 'speech-2.8-hd',
      credential: fixtureCredential,
      input: 'hello there',
      voice: 'male-qn-qingse',
      responseFormat: 'mp3',
      speed: 1.5
    });

    expect(Array.from(response.audio)).toEqual([0x49, 0x44, 0x33, 0x04, 0x00, 0x00]);
    expect(response.contentType).toBe('audio/mpeg');
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${MINIMAX_DEFAULT_BASE_URL}/t2a_v2`);
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'speech-2.8-hd',
      text: 'hello there',
      voice_setting: { voice_id: 'male-qn-qingse', speed: 1.5 },
      audio_setting: { format: 'mp3' }
    });
  });

  it('maps the gateway default voice "alloy" to English_expressive_narrator and omits speed when unset', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            data: { audio: HEX_MP3 },
            base_resp: { status_code: 0, status_msg: 'success' }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    );
    const provider = new MinimaxProvider({ fetch: fetchMock });

    await provider.speechGeneration({
      model: 'minimax/speech-2.8-hd',
      providerModel: 'speech-2.8-hd',
      credential: fixtureCredential,
      input: 'hello',
      voice: 'alloy',
      responseFormat: 'mp3'
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).voice_setting).toEqual({
      voice_id: 'English_expressive_narrator'
    });
  });

  it('answers audio/wav content-type for the wav format', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            data: { audio: '52494646' },
            base_resp: { status_code: 0, status_msg: 'success' }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    );
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const response = await provider.speechGeneration({
      model: 'minimax/speech-2.8-turbo',
      providerModel: 'speech-2.8-turbo',
      credential: fixtureCredential,
      input: 'hi',
      voice: 'male-qn-qingse',
      responseFormat: 'wav'
    });

    expect(response.contentType).toBe('audio/wav');
    expect(Array.from(response.audio)).toEqual([0x52, 0x49, 0x46, 0x46]);
  });

  it('honest-400s speed outside 0.5–2.0 (upstream clamps silently; the gateway refuses)', async () => {
    const fetchMock = vi.fn();
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const error = await provider
      .speechGeneration({
        model: 'minimax/speech-2.8-hd',
        providerModel: 'speech-2.8-hd',
        credential: fixtureCredential,
        input: 'hi',
        voice: 'male-qn-qingse',
        responseFormat: 'mp3',
        speed: 5.0
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    expect((error as Error).message).toContain('0.5');
    expect((error as Error).message).toContain('2');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('honest-400s instructions (no t2a_v2 knob)', async () => {
    const fetchMock = vi.fn();
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const error = await provider
      .speechGeneration({
        model: 'minimax/speech-2.8-hd',
        providerModel: 'speech-2.8-hd',
        credential: fixtureCredential,
        input: 'hi',
        voice: 'male-qn-qingse',
        responseFormat: 'mp3',
        instructions: 'whisper'
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('honest-400s response formats outside the t2a_v2 enum, naming the set', async () => {
    const fetchMock = vi.fn();
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const error = await provider
      .speechGeneration({
        model: 'minimax/speech-2.8-hd',
        providerModel: 'speech-2.8-hd',
        credential: fixtureCredential,
        input: 'hi',
        voice: 'male-qn-qingse',
        responseFormat: 'aac'
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    expect((error as Error).message).toContain('mp3, wav, pcm, flac, opus');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('surfaces in-band base_resp errors (HTTP 200, status_code != 0)', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            base_resp: { status_code: 2013, status_msg: 'invalid params, empty field' }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    );
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const error = await provider
      .speechGeneration({
        model: 'minimax/speech-2.8-hd',
        providerModel: 'speech-2.8-hd',
        credential: fixtureCredential,
        input: 'hi',
        voice: 'male-qn-qingse',
        responseFormat: 'mp3'
      })
      .catch((caught: unknown) => caught);

    expect((error as Error).message).toContain('Minimax TTS failed (2013)');
    expect((error as Error).message).toContain('invalid params, empty field');
  });

  it('surfaces upstream voice failures verbatim through the in-band channel', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            base_resp: { status_code: 1004, status_msg: 'invalid voice_id' }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    );
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const error = await provider
      .speechGeneration({
        model: 'minimax/speech-2.8-hd',
        providerModel: 'speech-2.8-hd',
        credential: fixtureCredential,
        input: 'hi',
        voice: 'not-a-voice',
        responseFormat: 'mp3'
      })
      .catch((caught: unknown) => caught);

    expect((error as Error).message).toContain('invalid voice_id');
  });

  it('throws the missing-credential error before any fetch for TTS', async () => {
    const fetchMock = vi.fn();
    const provider = new MinimaxProvider({ fetch: fetchMock });

    const error = await provider
      .speechGeneration({
        model: 'minimax/speech-2.8-hd',
        providerModel: 'speech-2.8-hd',
        input: 'hi',
        voice: 'male-qn-qingse',
        responseFormat: 'mp3'
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProviderCredentialMissingError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('has no speechTranscription — ASR is the documented non-goal (upstream 404)', () => {
    const provider = new MinimaxProvider({ fetch: vi.fn() });
    expect(provider.speechTranscription).toBeUndefined();
  });
});
