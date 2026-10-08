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

describe('DeepseekProvider native Anthropic surface', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const messageRequest = {
    model: 'deepseek/deepseek-flash',
    providerModel: 'deepseek-flash',
    credential: fixtureCredential,
    maxTokens: 512,
    system: 'Be terse.',
    messages: [{ role: 'user', content: 'hello' }]
  };

  function createAnthropicMessageResponse(): Response {
    return new Response(
      JSON.stringify({
        id: 'msg_ds_123',
        type: 'message',
        role: 'assistant',
        model: 'deepseek-flash',
        content: [
          { type: 'thinking', thinking: 'brief thought', signature: 'sig-fixture' },
          { type: 'text', text: 'Hello from /anthropic' }
        ],
        stop_reason: 'end_turn',
        usage: { input_tokens: 37, output_tokens: 21 }
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }

  async function collectMessagesStream(provider: DeepseekProvider) {
    const events = [];
    for await (const event of provider.streamMessages(messageRequest)) {
      events.push(event);
    }
    return events;
  }

  it('posts Anthropic messages to the /anthropic surface with version headers', async () => {
    const fetchMock = vi.fn(async () => createAnthropicMessageResponse());
    const provider = new DeepseekProvider({ fetch: fetchMock });

    const response = await provider.messages(messageRequest);

    expect(response).toEqual({
      id: 'msg_ds_123',
      model: 'deepseek-flash',
      content: 'Hello from /anthropic',
      usage: { inputTokens: 37, outputTokens: 21 }
    });
    expect(fetchMock).toHaveBeenCalledWith(
      `${DEEPSEEK_DEFAULT_BASE_URL}/anthropic/v1/messages`,
      expect.objectContaining({
        method: 'POST',
        headers: {
          authorization: 'Bearer sk-deepseek-fixture',
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json'
        }
      })
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'deepseek-flash',
      max_tokens: 512,
      system: 'Be terse.',
      messages: [{ role: 'user', content: 'hello' }]
    });
  });

  it('derives the anthropic base URL from a custom base URL and lets an explicit override win', async () => {
    const fetchMock = vi.fn(async () => createAnthropicMessageResponse());
    const derived = new DeepseekProvider({
      fetch: fetchMock,
      baseUrl: 'https://deepseek-proxy.test/v1/'
    });
    await derived.messages(messageRequest);
    expect(fetchMock.mock.calls[0][0]).toBe('https://deepseek-proxy.test/anthropic/v1/messages');

    const explicit = new DeepseekProvider({
      fetch: fetchMock,
      baseUrl: 'https://deepseek-proxy.test/v1',
      anthropicBaseUrl: 'https://anthropic-proxy.test/anthropic/'
    });
    await explicit.messages(messageRequest);
    expect(fetchMock.mock.calls[1][0]).toBe('https://anthropic-proxy.test/anthropic/v1/messages');
  });

  it('throws a helpful error when the API key is missing', async () => {
    const provider = new DeepseekProvider({ fetch: vi.fn() });

    await expect(provider.messages({ ...messageRequest, credential: undefined })).rejects.toThrow(
      'DEEPSEEK_API_KEY'
    );
  });

  it('surfaces upstream messages failures with status and verbatim body', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            error: {
              message:
                'Authentication Fails, Your api key: ****ined is invalid (request_id: fixture-req)',
              type: 'authentication_error',
              code: 'invalid_request_error'
            }
          }),
          { status: 401 }
        )
    );
    const provider = new DeepseekProvider({ fetch: fetchMock });

    await expect(provider.messages(messageRequest)).rejects.toThrow(
      'DeepSeek messages request failed (401): {"error":{"message":"Authentication Fails'
    );
  });

  it('passes the vendor SSE lifecycle through verbatim on streamMessages', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_ds_s","model":"deepseek-flash","usage":{"input_tokens":37,"output_tokens":0}}}\n\n',
        'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":"","signature":""}}\n\n',
        'event: ping\ndata: {"type":"ping"}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"brief thought"}}\n\n',
        'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
        'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Hello"}}\n\n',
        'event: content_block_stop\ndata: {"type":"content_block_stop","index":1}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"input_tokens":37,"output_tokens":21}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n'
      ])
    );
    const provider = new DeepseekProvider({ fetch: fetchMock });

    const events = await collectMessagesStream(provider);

    expect(events.map((event) => event.type)).toEqual([
      'message_start',
      'content_block_start',
      'ping',
      'content_block_delta',
      'content_block_stop',
      'content_block_start',
      'content_block_delta',
      'content_block_stop',
      'message_delta',
      'message_stop'
    ]);
    expect((events[0].data as { message: { model: string } }).message.model).toBe('deepseek-flash');
    expect((events.at(-1)?.data as { type: string }).type).toBe('message_stop');

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).stream).toBe(true);
  });

  it('infers event types from the data payload and tolerates a [DONE] sentinel', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"type":"message_start","message":{"id":"msg_ds_s"}}\n\n',
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}\n\n',
        'data: {"type":"message_stop"}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new DeepseekProvider({ fetch: fetchMock });

    const events = await collectMessagesStream(provider);

    expect(events.map((event) => event.type)).toEqual([
      'message_start',
      'content_block_delta',
      'message_stop'
    ]);
  });

  it('rejects a stream response that is a 200 JSON body', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { message: 'bad model' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
    );
    const provider = new DeepseekProvider({ fetch: fetchMock });

    await expect(collectMessagesStream(provider)).rejects.toThrow(
      'DeepSeek message stream failed (200)'
    );
  });
});

describe('DeepseekProvider reasoningEffort → native effort body field', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const baseRequest = {
    model: 'deepseek/deepseek-flash',
    providerModel: 'deepseek-flash',
    credential: fixtureCredential,
    messages: [{ role: 'user', content: 'hello' }]
  };

  function effortLevelResponses(): Response {
    return sseResponse([
      'data: {"id":"chatcmpl_ds_e","model":"deepseek-flash","choices":[{"index":0,"delta":{"role":"assistant"},"finish_reason":null}]}\n\n',
      'data: {"id":"chatcmpl_ds_e","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":1,"completion_tokens":1}}\n\n',
      'data: [DONE]\n\n'
    ]);
  }

  function sentBody(fetchMock: ReturnType<typeof vi.fn>): Record<string, unknown> {
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    return JSON.parse(String(init.body)) as Record<string, unknown>;
  }

  it.each([
    ['minimal', 'low'],
    ['low', 'low'],
    ['medium', 'high'],
    ['high', 'high'],
    ['max', 'max']
  ] as const)('non-stream: reasoningEffort %s sends effort %j', async (effort, expected) => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new DeepseekProvider({ fetch: fetchMock });

    await provider.chatCompletion({ ...baseRequest, reasoningEffort: effort });

    expect(sentBody(fetchMock).effort).toBe(expected);
    expect(sentBody(fetchMock).stream).toBe(false);
  });

  it.each([
    ['minimal', 'low'],
    ['low', 'low'],
    ['medium', 'high'],
    ['high', 'high'],
    ['max', 'max']
  ] as const)('stream: reasoningEffort %s sends effort %j', async (effort, expected) => {
    const fetchMock = vi.fn(async () => effortLevelResponses());
    const provider = new DeepseekProvider({ fetch: fetchMock });

    await collectStream(provider, { ...baseRequest, reasoningEffort: effort });

    expect(sentBody(fetchMock).effort).toBe(expected);
    expect(sentBody(fetchMock).stream).toBe(true);
  });

  it('omits effort entirely when reasoningEffort is undefined on the non-stream path', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new DeepseekProvider({ fetch: fetchMock });

    await provider.chatCompletion({ ...baseRequest });

    const body = sentBody(fetchMock);
    expect('effort' in body).toBe(false);
    expect(body.stream).toBe(false);
  });

  it('omits effort entirely when reasoningEffort is undefined on the stream path', async () => {
    const fetchMock = vi.fn(async () => effortLevelResponses());
    const provider = new DeepseekProvider({ fetch: fetchMock });

    await collectStream(provider, { ...baseRequest });

    const body = sentBody(fetchMock);
    expect('effort' in body).toBe(false);
    expect(body.stream).toBe(true);
  });
});

describe('DeepseekProvider tools', () => {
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
    model: 'deepseek/deepseek-flash',
    providerModel: 'deepseek-flash',
    credential: fixtureCredential,
    maxTokens: 512,
    messages: [{ role: 'user' as const, content: 'Weather in Tokyo?' }],
    tools: [anthropicTool],
    toolChoice: { type: 'tool' as const, name: 'get_weather' }
  };

  const chatRequest = {
    model: 'deepseek/deepseek-flash',
    providerModel: 'deepseek-flash',
    credential: fixtureCredential,
    messages: [{ role: 'user' as const, content: 'Weather in Tokyo?' }]
  };

  function createToolUseMessageResponse(): Response {
    // Live-probed 2026-10-08 (deepseek-flash): thinking block + tool_use with
    // id `call_00_…`, input OBJECT, stop_reason 'tool_use'.
    return new Response(
      JSON.stringify({
        id: 'msg_ds_tool',
        type: 'message',
        model: 'deepseek-flash',
        content: [
          { type: 'thinking', thinking: 'Need the weather tool.', signature: 'sig-fixture' },
          { type: 'text', text: 'Checking the weather.' },
          { type: 'tool_use', id: 'call_00_fixture', name: 'get_weather', input: { city: 'Tokyo' } }
        ],
        stop_reason: 'tool_use',
        usage: { input_tokens: 37, output_tokens: 21 }
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }

  function createToolCallsChatResponse(): Response {
    return new Response(
      JSON.stringify({
        id: 'chatcmpl_ds_tool',
        model: 'deepseek-flash',
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [
                {
                  index: 0,
                  id: 'call_00_fixture',
                  type: 'function',
                  function: { name: 'get_weather', arguments: '{"city":"Tokyo"}' }
                }
              ]
            },
            finish_reason: 'tool_calls'
          }
        ],
        usage: { prompt_tokens: 21, completion_tokens: 13 }
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }

  it('declares tool support', () => {
    expect(new DeepseekProvider({ fetch: vi.fn() }).supportsTools).toBe(true);
  });

  it('carries tools and tool_choice on both /anthropic request bodies', async () => {
    const messagesMock = vi.fn(async () => createToolUseMessageResponse());
    await new DeepseekProvider({ fetch: messagesMock }).messages(messageRequest);
    const [, messagesInit] = messagesMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(messagesInit.body)).tools).toEqual([anthropicTool]);
    expect(JSON.parse(String(messagesInit.body)).tool_choice).toEqual({
      type: 'tool',
      name: 'get_weather'
    });

    const streamMock = vi.fn(async () =>
      sseResponse([
        'data: {"type":"message_start","message":{"id":"msg_ds_s"}}\n\n',
        'data: {"type":"message_stop"}\n\n'
      ])
    );
    const provider = new DeepseekProvider({ fetch: streamMock });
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
    const provider = new DeepseekProvider({ fetch: vi.fn(async () => createToolUseMessageResponse()) });

    const response = await provider.messages(messageRequest);

    expect(response.content).toBe('Checking the weather.');
    expect(response.toolCalls).toEqual([
      {
        id: 'call_00_fixture',
        type: 'function',
        function: { name: 'get_weather', arguments: '{"city":"Tokyo"}' }
      }
    ]);
    expect(response.finishReason).toBe('tool_calls');
  });

  it('carries tools and tool_choice on the chat body and omits both on toolChoice none', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    await new DeepseekProvider({ fetch: fetchMock }).chatCompletion({
      ...chatRequest,
      tools: [chatTool],
      toolChoice: 'auto'
    });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.tools).toEqual([chatTool]);
    expect(body.tool_choice).toBe('auto');

    const noneMock = vi.fn(async () => createChatCompletionResponse());
    await new DeepseekProvider({ fetch: noneMock }).chatCompletion({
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
    const provider = new DeepseekProvider({ fetch: vi.fn(async () => createToolCallsChatResponse()) });

    const response = await provider.chatCompletion({ ...chatRequest, tools: [chatTool] });

    expect(response.toolCalls).toEqual([
      {
        id: 'call_00_fixture',
        type: 'function',
        function: { name: 'get_weather', arguments: '{"city":"Tokyo"}' }
      }
    ]);
    expect(response.finishReason).toBe('tool_calls');
  });

  it('passes delta.tool_calls fragments through verbatim and closes with finish_reason tool_calls', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl_ds_s","choices":[{"index":0,"delta":{"role":"assistant"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_ds_s","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_00_fixture","type":"function","function":{"name":"get_weather","arguments":""}}]},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_ds_s","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"city\\":\\"Tokyo\\"}"}}]},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_ds_s","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":21,"completion_tokens":13}}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new DeepseekProvider({ fetch: fetchMock });

    const events = await collectStream(provider, { ...chatRequest, tools: [chatTool] });

    const chunks = events.map((event) => event.data as Record<string, unknown>);
    expect(chunks[1].choices).toEqual([
      {
        index: 0,
        delta: {
          tool_calls: [
            {
              index: 0,
              id: 'call_00_fixture',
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
    expect(chunks[3].usage).toEqual({ prompt_tokens: 21, completion_tokens: 13 });
  });
});
