import { afterEach, describe, expect, it, vi } from 'vitest';
import { KIMI_DEFAULT_BASE_URL, KimiProvider, createKimiHeaders } from './kimi-provider.js';

// Fixture values stay innocuous — inline real-looking key prefixes trip the
// commit-checker even though every value here is an obvious fake.
const fixtureCredential = {
  provider: 'kimi',
  type: 'api-key' as const,
  value: 'kimi-fixture-key'
};

function createChatCompletionResponse(): Response {
  return new Response(
    JSON.stringify({
      id: 'chatcmpl_moonshot_123',
      model: 'kimi-k2.7-code',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: 'Hello from Kimi' },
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
  provider: KimiProvider,
  request: Parameters<KimiProvider['streamChatCompletion']>[0]
) {
  const events = [];
  for await (const event of provider.streamChatCompletion(request)) {
    events.push(event);
  }
  return events;
}

describe('KimiProvider', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('posts chat completions with bearer auth against the Moonshot API', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new KimiProvider({ fetch: fetchMock });

    const response = await provider.chatCompletion({
      model: 'kimi/kimi-k2.7-code',
      providerModel: 'kimi-k2.7-code',
      credential: fixtureCredential,
      messages: [
        { role: 'system', content: 'You are helpful.' },
        { role: 'user', content: 'Say hello.' }
      ],
      temperature: 0.2,
      maxTokens: 256
    });

    expect(response).toEqual({
      id: 'chatcmpl_moonshot_123',
      model: 'kimi-k2.7-code',
      content: 'Hello from Kimi',
      usage: { inputTokens: 11, outputTokens: 7 }
    });
    expect(fetchMock).toHaveBeenCalledWith(
      `${KIMI_DEFAULT_BASE_URL}/chat/completions`,
      expect.objectContaining({
        method: 'POST',
        headers: {
          authorization: 'Bearer kimi-fixture-key',
          'content-type': 'application/json'
        }
      })
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'kimi-k2.7-code',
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
    const provider = new KimiProvider({
      fetch: fetchMock,
      baseUrl: 'https://moonshot.test/api/v1/'
    });

    await provider.chatCompletion({
      model: 'kimi/kimi-k2.7-code',
      providerModel: 'kimi-k2.7-code',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(fetchMock.mock.calls[0][0]).toBe('https://moonshot.test/api/v1/chat/completions');
  });

  it('throws a helpful error when the API key is missing', async () => {
    const provider = new KimiProvider({ fetch: vi.fn() });

    await expect(
      provider.chatCompletion({
        model: 'kimi/kimi-k2.7-code',
        providerModel: 'kimi-k2.7-code',
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('KIMI_API_KEY');
  });

  it('surfaces upstream failures with status and body', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: 'Insufficient balance' }), { status: 402 })
    );
    const provider = new KimiProvider({ fetch: fetchMock });

    await expect(
      provider.chatCompletion({
        model: 'kimi/kimi-k2.7-code',
        providerModel: 'kimi-k2.7-code',
        credential: fixtureCredential,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('Kimi request failed (402)');
  });

  it('streams SSE chunks and defers usage to the trailing pre-DONE chunk', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl_moonshot_s","model":"kimi-k2.7-code","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_moonshot_s","choices":[{"index":0,"delta":{"content":"Hello"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_moonshot_s","choices":[{"index":0,"delta":{"content":" world"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_moonshot_s","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
        // With stream_options.include_usage, usage rides a trailing
        // choices-EMPTY chunk just before [DONE].
        'data: {"id":"chatcmpl_moonshot_s","choices":[],"usage":{"prompt_tokens":9,"completion_tokens":4}}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new KimiProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'kimi/kimi-k2.7-code',
      providerModel: 'kimi-k2.7-code',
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
        'data: {"id":"chatcmpl_moonshot_s","choices":[{"index":0,"delta":{"reasoning_content":"thinking"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_moonshot_s","choices":[{"index":0,"delta":{"content":"Answer"},"finish_reason":null}]}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new KimiProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'kimi/kimi-k2.7-code',
      providerModel: 'kimi-k2.7-code',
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
        'data: {"id":"chatcmpl_moonshot_s","choices":[{"index":0,"delta":{"content":"partial"},"finish_reason":null}]}\n\n'
      ])
    );
    const provider = new KimiProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'kimi/kimi-k2.7-code',
      providerModel: 'kimi-k2.7-code',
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
    const provider = new KimiProvider({ fetch: fetchMock });

    await expect(
      collectStream(provider, {
        model: 'kimi/kimi-k2.7-code',
        providerModel: 'kimi-k2.7-code',
        credential: fixtureCredential,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('Kimi stream failed (200)');
  });

  it.each([
    ['minimal', 'low'],
    ['low', 'low'],
    ['medium', 'high'],
    ['high', 'high'],
    ['max', 'max']
  ] as const)(
    'forwards reasoningEffort %s as effort %s on kimi-k3 in both request bodies',
    async (reasoningEffort, effort) => {
      const request = {
        model: 'kimi/kimi-k3',
        providerModel: 'kimi-k3',
        credential: fixtureCredential,
        messages: [{ role: 'user' as const, content: 'hello' }],
        temperature: 0.2,
        maxTokens: 256,
        reasoningEffort
      };

      const nonStreamMock = vi.fn(async () => createChatCompletionResponse());
      await new KimiProvider({ fetch: nonStreamMock }).chatCompletion(request);
      const [, nonStreamInit] = nonStreamMock.mock.calls[0] as [string, RequestInit];
      expect(JSON.parse(String(nonStreamInit.body)).effort).toBe(effort);

      const streamMock = vi.fn(async () => sseResponse(['data: [DONE]\n\n']));
      await collectStream(new KimiProvider({ fetch: streamMock }), request);
      const [, streamInit] = streamMock.mock.calls[0] as [string, RequestInit];
      expect(JSON.parse(String(streamInit.body)).effort).toBe(effort);
    }
  );

  it('omits effort when reasoningEffort is undefined on kimi-k3 in both request bodies', async () => {
    const request = {
      model: 'kimi/kimi-k3',
      providerModel: 'kimi-k3',
      credential: fixtureCredential,
      messages: [{ role: 'user' as const, content: 'hello' }],
      temperature: 0.2,
      maxTokens: 256
    };

    const nonStreamMock = vi.fn(async () => createChatCompletionResponse());
    await new KimiProvider({ fetch: nonStreamMock }).chatCompletion(request);
    const [, nonStreamInit] = nonStreamMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(nonStreamInit.body))).toEqual({
      model: 'kimi-k3',
      messages: [{ role: 'user', content: 'hello' }],
      temperature: 0.2,
      max_tokens: 256,
      stream: false
    });

    const streamMock = vi.fn(async () => sseResponse(['data: [DONE]\n\n']));
    await collectStream(new KimiProvider({ fetch: streamMock }), request);
    const [, streamInit] = streamMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(streamInit.body))).toEqual({
      model: 'kimi-k3',
      messages: [{ role: 'user', content: 'hello' }],
      temperature: 0.2,
      max_tokens: 256,
      stream: true,
      stream_options: { include_usage: true }
    });
  });

  it('omits effort on kimi-k2.7-code even when reasoningEffort is set in both request bodies', async () => {
    const request = {
      model: 'kimi/kimi-k2.7-code',
      providerModel: 'kimi-k2.7-code',
      credential: fixtureCredential,
      messages: [{ role: 'user' as const, content: 'hello' }],
      temperature: 0.2,
      maxTokens: 256,
      reasoningEffort: 'max' as const
    };

    const nonStreamMock = vi.fn(async () => createChatCompletionResponse());
    await new KimiProvider({ fetch: nonStreamMock }).chatCompletion(request);
    const [, nonStreamInit] = nonStreamMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(nonStreamInit.body))).toEqual({
      model: 'kimi-k2.7-code',
      messages: [{ role: 'user', content: 'hello' }],
      temperature: 0.2,
      max_tokens: 256,
      stream: false
    });

    const streamMock = vi.fn(async () => sseResponse(['data: [DONE]\n\n']));
    await collectStream(new KimiProvider({ fetch: streamMock }), request);
    const [, streamInit] = streamMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(streamInit.body))).toEqual({
      model: 'kimi-k2.7-code',
      messages: [{ role: 'user', content: 'hello' }],
      temperature: 0.2,
      max_tokens: 256,
      stream: true,
      stream_options: { include_usage: true }
    });
  });

  it('lists models from the OpenAI-compatible endpoint', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          object: 'list',
          data: [
            { id: 'kimi-k3', object: 'model' },
            { id: 'kimi-k2.7-code', object: 'model' },
            { id: '', object: 'model' }
          ]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    const provider = new KimiProvider({ fetch: fetchMock });

    const models = await provider.listModels({ credential: fixtureCredential });

    expect(models).toEqual(['kimi-k3', 'kimi-k2.7-code']);
    expect(fetchMock.mock.calls[0][0]).toBe(`${KIMI_DEFAULT_BASE_URL}/models`);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)['authorization']).toBe(
      'Bearer kimi-fixture-key'
    );
  });

  it('returns an empty model list without a credential', async () => {
    const fetchMock = vi.fn();
    const provider = new KimiProvider({ fetch: fetchMock });

    expect(await provider.listModels({})).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('surfaces model-list failures with status and body', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: 'No auth credentials found' }), { status: 401 })
    );
    const provider = new KimiProvider({ fetch: fetchMock });

    await expect(provider.listModels({ credential: fixtureCredential })).rejects.toThrow(
      'Kimi model list failed (401)'
    );
  });

  it('builds bearer headers from the credential', () => {
    expect(createKimiHeaders(fixtureCredential)).toEqual({
      authorization: 'Bearer kimi-fixture-key',
      'content-type': 'application/json'
    });
  });
});

describe('KimiProvider native Anthropic surface', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const messageRequest = {
    model: 'kimi/kimi-k2.7-code',
    providerModel: 'kimi-k2.7-code',
    credential: fixtureCredential,
    maxTokens: 512,
    system: 'Be terse.',
    messages: [{ role: 'user', content: 'hello' }]
  };

  function createAnthropicMessageResponse(): Response {
    return new Response(
      JSON.stringify({
        id: 'chatcmpl_moonshot_anthropic',
        type: 'message',
        role: 'assistant',
        model: 'kimi-k2.7-code',
        content: [
          { type: 'thinking', thinking: 'brief thought' },
          { type: 'text', text: 'Hello from /anthropic' }
        ],
        stop_reason: 'end_turn',
        usage: { input_tokens: 14, output_tokens: 36 }
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }

  async function collectMessagesStream(provider: KimiProvider) {
    const events = [];
    for await (const event of provider.streamMessages(messageRequest)) {
      events.push(event);
    }
    return events;
  }

  it('posts Anthropic messages to the /anthropic surface with version headers', async () => {
    const fetchMock = vi.fn(async () => createAnthropicMessageResponse());
    const provider = new KimiProvider({ fetch: fetchMock });

    const response = await provider.messages(messageRequest);

    expect(response).toEqual({
      id: 'chatcmpl_moonshot_anthropic',
      model: 'kimi-k2.7-code',
      content: 'Hello from /anthropic',
      usage: { inputTokens: 14, outputTokens: 36 }
    });
    expect(fetchMock).toHaveBeenCalledWith(
      `${KIMI_DEFAULT_BASE_URL.replace(/\/v1$/, '')}/anthropic/v1/messages`,
      expect.objectContaining({
        method: 'POST',
        headers: {
          authorization: 'Bearer kimi-fixture-key',
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json'
        }
      })
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'kimi-k2.7-code',
      max_tokens: 512,
      system: 'Be terse.',
      messages: [{ role: 'user', content: 'hello' }]
    });
  });

  it('derives the CN anthropic twin from the CN base URL and lets an explicit override win', async () => {
    const fetchMock = vi.fn(async () => createAnthropicMessageResponse());
    const cn = new KimiProvider({
      fetch: fetchMock,
      baseUrl: 'https://api.moonshot.cn/v1/'
    });
    await cn.messages(messageRequest);
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.moonshot.cn/anthropic/v1/messages');

    const explicit = new KimiProvider({
      fetch: fetchMock,
      baseUrl: 'https://api.moonshot.cn/v1',
      anthropicBaseUrl: 'https://anthropic-proxy.test/anthropic/'
    });
    await explicit.messages(messageRequest);
    expect(fetchMock.mock.calls[1][0]).toBe('https://anthropic-proxy.test/anthropic/v1/messages');
  });

  it('sums cache-hit input tokens (input_tokens 0, count in cache_read)', async () => {
    // Live 2026-10-05: repeated identical prompts get served from the prompt
    // cache with input_tokens 0 and the real count in cache_read_input_tokens.
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            id: 'chatcmpl_moonshot_cached',
            type: 'message',
            model: 'kimi-k2.7-code',
            content: [{ type: 'text', text: 'ok' }],
            usage: { input_tokens: 0, cache_read_input_tokens: 14, output_tokens: 36 }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    );
    const provider = new KimiProvider({ fetch: fetchMock });

    const response = await provider.messages(messageRequest);

    expect(response.usage).toEqual({ inputTokens: 14, outputTokens: 36 });
  });

  it('throws a helpful error when the API key is missing', async () => {
    const provider = new KimiProvider({ fetch: vi.fn() });

    await expect(provider.messages({ ...messageRequest, credential: undefined })).rejects.toThrow(
      'KIMI_API_KEY'
    );
  });

  it('surfaces upstream messages failures with status and verbatim body', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ error: { message: 'Invalid Authentication', type: 'invalid_authentication_error' } }),
          { status: 401 }
        )
    );
    const provider = new KimiProvider({ fetch: fetchMock });

    await expect(provider.messages(messageRequest)).rejects.toThrow(
      'Kimi messages request failed (401): {"error":{"message":"Invalid Authentication"'
    );
  });

  it('passes the vendor SSE lifecycle through verbatim on streamMessages', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'event: message_start\ndata: {"type":"message_start","message":{"id":"chatcmpl_kimi_s","model":"kimi-k2.7-code","usage":{"input_tokens":14,"output_tokens":0}}}\n\n',
        'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":"","signature":""}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"brief thought"}}\n\n',
        'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
        'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Hello"}}\n\n',
        'event: content_block_stop\ndata: {"type":"content_block_stop","index":1}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"input_tokens":14,"output_tokens":36}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n'
      ])
    );
    const provider = new KimiProvider({ fetch: fetchMock });

    const events = await collectMessagesStream(provider);

    expect(events.map((event) => event.type)).toEqual([
      'message_start',
      'content_block_start',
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
        new Response(
          JSON.stringify({ error: { message: 'Organization Rate limit exceeded', type: 'rate_limit_reached_error' } }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    );
    const provider = new KimiProvider({ fetch: fetchMock });

    await expect(collectMessagesStream(provider)).rejects.toThrow('Kimi message stream failed (200)');
  });
});

describe('KimiProvider tools', () => {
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
    model: 'kimi/kimi-k2.7-code',
    providerModel: 'kimi-k2.7-code',
    credential: fixtureCredential,
    maxTokens: 512,
    messages: [{ role: 'user' as const, content: 'Weather in Tokyo?' }],
    tools: [anthropicTool],
    toolChoice: { type: 'tool' as const, name: 'get_weather' }
  };

  const chatRequest = {
    model: 'kimi/kimi-k2.7-code',
    providerModel: 'kimi-k2.7-code',
    credential: fixtureCredential,
    messages: [{ role: 'user' as const, content: 'Weather in Tokyo?' }]
  };

  function createToolUseMessageResponse(): Response {
    // Live-probed 2026-10-08 (kimi-k2.7-code): thinking WITHOUT signature +
    // tool_use, standard shape.
    return new Response(
      JSON.stringify({
        id: 'chatcmpl_moonshot_tool',
        type: 'message',
        model: 'kimi-k2.7-code',
        content: [
          { type: 'thinking', thinking: 'Need the weather tool.' },
          { type: 'text', text: 'Checking the weather.' },
          { type: 'tool_use', id: 'call_fixture', name: 'get_weather', input: { city: 'Tokyo' } }
        ],
        stop_reason: 'tool_use',
        usage: { input_tokens: 17, output_tokens: 24 }
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }

  function createToolCallsChatResponse(): Response {
    // Live-probed 2026-10-08 (kimi chat): message.tool_calls[].index present,
    // reasoning_content alongside, finish_reason 'tool_calls'.
    return new Response(
      JSON.stringify({
        id: 'chatcmpl_moonshot_toolchat',
        model: 'kimi-k2.7-code',
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: '',
              reasoning_content: 'Need the weather tool.',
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
        usage: { prompt_tokens: 15, completion_tokens: 9 }
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }

  it('declares tool support', () => {
    expect(new KimiProvider({ fetch: vi.fn() }).supportsTools).toBe(true);
  });

  it('carries tools and tool_choice on both /anthropic request bodies', async () => {
    const messagesMock = vi.fn(async () => createToolUseMessageResponse());
    await new KimiProvider({ fetch: messagesMock }).messages(messageRequest);
    const [, messagesInit] = messagesMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(messagesInit.body)).tools).toEqual([anthropicTool]);
    expect(JSON.parse(String(messagesInit.body)).tool_choice).toEqual({
      type: 'tool',
      name: 'get_weather'
    });

    const streamMock = vi.fn(async () =>
      sseResponse([
        'data: {"type":"message_start","message":{"id":"msg_kimi_s"}}\n\n',
        'data: {"type":"message_stop"}\n\n'
      ])
    );
    const provider = new KimiProvider({ fetch: streamMock });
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
    const provider = new KimiProvider({ fetch: vi.fn(async () => createToolUseMessageResponse()) });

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
    await new KimiProvider({ fetch: fetchMock }).chatCompletion({
      ...chatRequest,
      tools: [chatTool],
      toolChoice: 'auto'
    });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.tools).toEqual([chatTool]);
    expect(body.tool_choice).toBe('auto');

    const noneMock = vi.fn(async () => createChatCompletionResponse());
    await new KimiProvider({ fetch: noneMock }).chatCompletion({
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
    const provider = new KimiProvider({ fetch: vi.fn(async () => createToolCallsChatResponse()) });

    const response = await provider.chatCompletion({ ...chatRequest, tools: [chatTool] });

    expect(response.content).toBe('');
    expect(response.toolCalls).toEqual([
      {
        id: 'call_fixture',
        type: 'function',
        function: { name: 'get_weather', arguments: '{"city":"Tokyo"}' }
      }
    ]);
    expect(response.finishReason).toBe('tool_calls');
  });

  it('passes delta.tool_calls fragments through verbatim and closes with finish_reason tool_calls', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl_moonshot_s","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_moonshot_s","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_fixture","type":"function","function":{"name":"get_weather","arguments":""}}]},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_moonshot_s","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"city\\":\\"Tokyo\\"}"}}]},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_moonshot_s","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n',
        'data: {"id":"chatcmpl_moonshot_s","choices":[],"usage":{"prompt_tokens":15,"completion_tokens":9}}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new KimiProvider({ fetch: fetchMock });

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
    // The deferred closing chunk carries the recorded tool_calls finish and
    // the trailing pre-DONE usage.
    expect(chunks[3].choices).toEqual([{ index: 0, delta: {}, finish_reason: 'tool_calls' }]);
    expect(chunks[3].usage).toEqual({ prompt_tokens: 15, completion_tokens: 9 });
  });
});
