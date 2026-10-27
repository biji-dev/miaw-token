import { afterEach, describe, expect, it, vi } from 'vitest';
import { InvalidRequestError, ProviderCredentialMissingError } from './errors.js';
import {
  OPENROUTER_DEFAULT_BASE_URL,
  OpenrouterProvider,
  OPENROUTER_HTTP_REFERER,
  OPENROUTER_X_TITLE
} from './openrouter-provider.js';

// Fixture values stay innocuous — inline real-looking key prefixes trip the
// commit-checker even though every value here is an obvious fake.
const fixtureCredential = {
  provider: 'openrouter',
  type: 'api-key' as const,
  value: 'openrouter-fixture-key'
};

const fixtureTool = {
  type: 'function' as const,
  function: {
    name: 'get_weather',
    description: 'Current weather for a city',
    parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] }
  }
};

function createChatCompletionResponse(): Response {
  return new Response(
    JSON.stringify({
      id: 'chatcmpl_or_123',
      model: 'deepseek/deepseek-v4.1-flash',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: 'Hello from OpenRouter' },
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
  provider: OpenrouterProvider,
  request: Parameters<OpenrouterProvider['streamChatCompletion']>[0]
) {
  const events = [];
  for await (const event of provider.streamChatCompletion(request)) {
    events.push(event);
  }
  return events;
}

describe('OpenrouterProvider', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('posts chat completions with attribution headers and the routing object', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new OpenrouterProvider({ fetch: fetchMock });

    const response = await provider.chatCompletion({
      model: 'openrouter/deepseek/deepseek-v4.1-flash',
      providerModel: 'deepseek/deepseek-v4.1-flash',
      credential: fixtureCredential,
      messages: [
        { role: 'system', content: 'You are helpful.' },
        { role: 'user', content: 'Say hello.' }
      ],
      temperature: 0.2,
      maxTokens: 256
    });

    expect(response).toEqual({
      id: 'chatcmpl_or_123',
      model: 'deepseek/deepseek-v4.1-flash',
      content: 'Hello from OpenRouter',
      usage: { inputTokens: 11, outputTokens: 7 }
    });
    expect(fetchMock).toHaveBeenCalledWith(
      `${OPENROUTER_DEFAULT_BASE_URL}/chat/completions`,
      expect.objectContaining({
        method: 'POST',
        headers: {
          authorization: 'Bearer openrouter-fixture-key',
          'content-type': 'application/json',
          'http-referer': OPENROUTER_HTTP_REFERER,
          'x-title': OPENROUTER_X_TITLE
        }
      })
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'deepseek/deepseek-v4.1-flash',
      messages: [
        { role: 'system', content: 'You are helpful.' },
        { role: 'user', content: 'Say hello.' }
      ],
      temperature: 0.2,
      max_tokens: 256,
      stream: false,
      provider: { data_collection: 'deny' }
    });
  });

  it('lets an explicit base URL override the default', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new OpenrouterProvider({
      fetch: fetchMock,
      baseUrl: 'https://openrouter.test/api/v1/'
    });

    await provider.chatCompletion({
      model: 'openrouter/deepseek/deepseek-v4.1-flash',
      providerModel: 'deepseek/deepseek-v4.1-flash',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(fetchMock.mock.calls[0][0]).toBe('https://openrouter.test/api/v1/chat/completions');
  });

  it('throws a helpful error when the API key is missing', async () => {
    const provider = new OpenrouterProvider({ fetch: vi.fn() });

    await expect(
      provider.chatCompletion({
        model: 'openrouter/deepseek/deepseek-v4.1-flash',
        providerModel: 'deepseek/deepseek-v4.1-flash',
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('OPENROUTER_API_KEY');
  });

  it('surfaces upstream failures with status and body', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { message: 'Insufficient credits' } }), { status: 402 })
    );
    const provider = new OpenrouterProvider({ fetch: fetchMock });

    await expect(
      provider.chatCompletion({
        model: 'openrouter/deepseek/deepseek-v4.1-flash',
        providerModel: 'deepseek/deepseek-v4.1-flash',
        credential: fixtureCredential,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('OpenRouter request failed (402)');
  });

  it('streams SSE chunks and defers usage to the trailing pre-DONE chunk', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        ': OPENROUTER PROCESSING\n\n',
        'data: {"id":"chatcmpl_or_s","model":"deepseek/deepseek-v4.1-flash","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n',
        ': OPENROUTER PROCESSING\n\n',
        'data: {"id":"chatcmpl_or_s","choices":[{"index":0,"delta":{"reasoning_content":"thinking"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_or_s","choices":[{"index":0,"delta":{"content":"Hello"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_or_s","choices":[{"index":0,"delta":{"content":" world"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_or_s","choices":[{"index":0,"delta":{},"finish_reason":"stop","native_finish_reason":"stop"}]}\n\n',
        'data: {"id":"chatcmpl_or_s","choices":[{"index":0,"delta":{},"finish_reason":"stop","native_finish_reason":"stop"}],"usage":{"prompt_tokens":9,"completion_tokens":4}}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new OpenrouterProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'openrouter/deepseek/deepseek-v4.1-flash',
      providerModel: 'deepseek/deepseek-v4.1-flash',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    const chunks = events.map((event) => event.data as Record<string, unknown>);
    expect(chunks).toHaveLength(5);

    expect(chunks[0].choices).toEqual([
      { index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }
    ]);
    expect(chunks[1].choices).toEqual([
      { index: 0, delta: { reasoning_content: 'thinking' }, finish_reason: null }
    ]);
    expect(chunks[2].choices).toEqual([{ index: 0, delta: { content: 'Hello' }, finish_reason: null }]);
    expect(chunks[3].choices).toEqual([
      { index: 0, delta: { content: ' world' }, finish_reason: null }
    ]);
    expect(chunks[4].choices).toEqual([{ index: 0, delta: {}, finish_reason: 'stop' }]);
    expect(chunks[4].usage).toEqual({ prompt_tokens: 9, completion_tokens: 4 });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).stream).toBe(true);
  });

  it('closes a stream that ends without [DONE] or a finish_reason', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl_or_s","choices":[{"index":0,"delta":{"content":"partial"},"finish_reason":null}]}\n\n'
      ])
    );
    const provider = new OpenrouterProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'openrouter/deepseek/deepseek-v4.1-flash',
      providerModel: 'deepseek/deepseek-v4.1-flash',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    const chunks = events.map(
      (event) => event.data as { choices?: Array<{ finish_reason?: string | null }> }
    );
    expect(chunks.at(-1)?.choices?.[0]?.finish_reason).toBe('stop');
  });

  it('surfaces a mid-stream upstream error chunk as a thrown error', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl_or_s","choices":[{"index":0,"delta":{"content":"so far so"},"finish_reason":null}]}\n\n',
        'data: {"id":"cmpl-err","error":{"code":"server_error","message":"Provider disconnected unexpectedly"},"choices":[{"index":0,"delta":{"content":""},"finish_reason":"error"}]}\n\n'
      ])
    );
    const provider = new OpenrouterProvider({ fetch: fetchMock });

    await expect(
      collectStream(provider, {
        model: 'openrouter/deepseek/deepseek-v4.1-flash',
        providerModel: 'deepseek/deepseek-v4.1-flash',
        credential: fixtureCredential,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('OpenRouter stream error: Provider disconnected unexpectedly');
  });

  it('surfaces an error chunk that is the first and only event', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"cmpl-err","error":{"code":502,"message":"Upstream provider error"},"choices":[{"index":0,"delta":{"content":""},"finish_reason":"error"}]}\n\n'
      ])
    );
    const provider = new OpenrouterProvider({ fetch: fetchMock });

    await expect(
      collectStream(provider, {
        model: 'openrouter/deepseek/deepseek-v4.1-flash',
        providerModel: 'deepseek/deepseek-v4.1-flash',
        credential: fixtureCredential,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('Upstream provider error');
  });

  it('surfaces a finish_reason error even without an error object', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"cmpl-err","choices":[{"index":0,"delta":{"content":""},"finish_reason":"error"}]}\n\n'
      ])
    );
    const provider = new OpenrouterProvider({ fetch: fetchMock });

    await expect(
      collectStream(provider, {
        model: 'openrouter/deepseek/deepseek-v4.1-flash',
        providerModel: 'deepseek/deepseek-v4.1-flash',
        credential: fixtureCredential,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('OpenRouter stream error: upstream failed mid-stream (finish_reason: error)');
  });

  it('rejects a 200 response that is not an event stream', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { message: 'bad model' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
    );
    const provider = new OpenrouterProvider({ fetch: fetchMock });

    await expect(
      collectStream(provider, {
        model: 'openrouter/deepseek/deepseek-v4.1-flash',
        providerModel: 'deepseek/deepseek-v4.1-flash',
        credential: fixtureCredential,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('OpenRouter stream failed (200)');
  });

  it('lists models from the OpenAI-compatible endpoint with attribution headers', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          object: 'list',
          data: [
            { id: 'deepseek/deepseek-v4.1-flash', object: 'model' },
            { id: 'z-ai/glm-5.3-flash', object: 'model' },
            { id: '', object: 'model' }
          ]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    const provider = new OpenrouterProvider({ fetch: fetchMock });

    const models = await provider.listModels({ credential: fixtureCredential });

    expect(models).toEqual(['deepseek/deepseek-v4.1-flash', 'z-ai/glm-5.3-flash']);
    expect(fetchMock.mock.calls[0][0]).toBe(`${OPENROUTER_DEFAULT_BASE_URL}/models`);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)['http-referer']).toBe(OPENROUTER_HTTP_REFERER);
    expect((init.headers as Record<string, string>)['x-title']).toBe(OPENROUTER_X_TITLE);
    expect(url).toBe(`${OPENROUTER_DEFAULT_BASE_URL}/models`);
  });

  it('returns an empty model list without a credential', async () => {
    const fetchMock = vi.fn();
    const provider = new OpenrouterProvider({ fetch: fetchMock });

    expect(await provider.listModels({})).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reports key credit status from the /key endpoint', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          data: {
            label: 'miaw-token-fixture',
            usage: 1.25,
            limit: 10,
            is_free_tier: false,
            rate_limit: { requests: 20, interval: '10s' }
          }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    const provider = new OpenrouterProvider({ fetch: fetchMock });

    const status = await provider.keyStatus({ credential: fixtureCredential });

    expect(status).toEqual({
      label: 'miaw-token-fixture',
      usage: 1.25,
      limit: 10,
      isFreeTier: false
    });
    expect(fetchMock.mock.calls[0][0]).toBe(`${OPENROUTER_DEFAULT_BASE_URL}/key`);
  });

  it('normalizes an unlimited free-tier key status', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          data: { usage: 0.5, limit: null, is_free_tier: true }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    const provider = new OpenrouterProvider({ fetch: fetchMock });

    expect(await provider.keyStatus({ credential: fixtureCredential })).toEqual({
      usage: 0.5,
      isFreeTier: true
    });
  });

  it('surfaces /key failures with status and body', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { message: 'No auth credentials found' } }), {
          status: 401
        })
    );
    const provider = new OpenrouterProvider({ fetch: fetchMock });

    await expect(provider.keyStatus({ credential: fixtureCredential })).rejects.toThrow(
      'OpenRouter key status failed (401)'
    );
  });

  it('declares chat-surface tool support', () => {
    expect(new OpenrouterProvider({ fetch: vi.fn() }).supportsTools).toBe(true);
  });

  it('forwards tools and tool_choice in the chat body alongside the routing object, omitting both on tool_choice none', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new OpenrouterProvider({ fetch: fetchMock });
    const toolChoice = { type: 'function' as const, function: { name: 'get_weather' } };

    await provider.chatCompletion({
      model: 'openrouter/deepseek/deepseek-v4.1-flash',
      providerModel: 'deepseek/deepseek-v4.1-flash',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'What is the weather in SF?' }],
      tools: [fixtureTool],
      toolChoice
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.tools).toEqual([fixtureTool]);
    expect(body.tool_choice).toEqual(toolChoice);
    // The existing body quirk rides untouched — tools are added alongside.
    expect(body.provider).toEqual({ data_collection: 'deny' });

    // toolChoice 'none' means "do not call tools" — both keys stay off.
    await provider.chatCompletion({
      model: 'openrouter/deepseek/deepseek-v4.1-flash',
      providerModel: 'deepseek/deepseek-v4.1-flash',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'What is the weather in SF?' }],
      tools: [fixtureTool],
      toolChoice: 'none'
    });

    const [, noneInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    const noneBody = JSON.parse(String(noneInit.body));
    expect(noneBody).not.toHaveProperty('tools');
    expect(noneBody).not.toHaveProperty('tool_choice');
  });

  it('merges providerOptions into the routing object with data_collection deny last', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new OpenrouterProvider({ fetch: fetchMock });

    await provider.chatCompletion({
      model: 'openrouter/deepseek/deepseek-v4.1-flash',
      providerModel: 'deepseek/deepseek-v4.1-flash',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }],
      providerOptions: { order: ['DeepInfra'], allow_fallbacks: false }
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).provider).toEqual({
      order: ['DeepInfra'],
      allow_fallbacks: false,
      data_collection: 'deny'
    });
  });

  it('keeps data_collection deny immutable when providerOptions tries to allow', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new OpenrouterProvider({ fetch: fetchMock });

    await provider.chatCompletion({
      model: 'openrouter/deepseek/deepseek-v4.1-flash',
      providerModel: 'deepseek/deepseek-v4.1-flash',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }],
      providerOptions: { data_collection: 'allow' }
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    // Exactly the deny literal — the client-supplied allow must be gone.
    expect(JSON.parse(String(init.body)).provider).toEqual({ data_collection: 'deny' });
  });

  it('merges providerOptions into the routing object on the stream path too', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl_or_s","choices":[{"index":0,"delta":{"content":"hi"},"finish_reason":null}]}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new OpenrouterProvider({ fetch: fetchMock });

    await collectStream(provider, {
      model: 'openrouter/deepseek/deepseek-v4.1-flash',
      providerModel: 'deepseek/deepseek-v4.1-flash',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }],
      providerOptions: { order: ['DeepInfra'], allow_fallbacks: false }
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.stream).toBe(true);
    expect(body.provider).toEqual({
      order: ['DeepInfra'],
      allow_fallbacks: false,
      data_collection: 'deny'
    });
  });

  it('maps a mistral-shape tool_calls response (extra index field) onto toolCalls + finishReason tool_calls', async () => {
    // Live shape captured 2026-10-08 on mistral-large-4: tool_calls items
    // carry an extra `index` field. The shared helper drops it.
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            id: 'chatcmpl_or_tool',
            model: 'deepseek/deepseek-v4.1-flash',
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: '',
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_mistral_1',
                      type: 'function',
                      function: { name: 'get_weather', arguments: '{"city":"SF"}' }
                    }
                  ]
                },
                finish_reason: 'tool_calls'
              }
            ],
            usage: { prompt_tokens: 12, completion_tokens: 5 }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    );
    const provider = new OpenrouterProvider({ fetch: fetchMock });

    const response = await provider.chatCompletion({
      model: 'openrouter/deepseek/deepseek-v4.1-flash',
      providerModel: 'deepseek/deepseek-v4.1-flash',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'What is the weather in SF?' }]
    });

    expect(response.toolCalls).toEqual([
      {
        id: 'call_mistral_1',
        type: 'function',
        function: { name: 'get_weather', arguments: '{"city":"SF"}' }
      }
    ]);
    expect(response.finishReason).toBe('tool_calls');
  });

  it('maps a grok-shape tool_calls response (no index) onto toolCalls + finishReason tool_calls', async () => {
    // Live shape captured 2026-10-08 on grok-4.7: tool_calls items carry
    // id/function/type with NO index — the shared helper tolerates both.
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            id: 'chatcmpl_or_tool',
            model: 'deepseek/deepseek-v4.1-flash',
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      id: 'call_grok_1',
                      type: 'function',
                      function: { name: 'get_weather', arguments: '{"city":"SF"}' }
                    }
                  ]
                },
                finish_reason: 'tool_calls'
              }
            ],
            usage: { prompt_tokens: 9, completion_tokens: 6 }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    );
    const provider = new OpenrouterProvider({ fetch: fetchMock });

    const response = await provider.chatCompletion({
      model: 'openrouter/deepseek/deepseek-v4.1-flash',
      providerModel: 'deepseek/deepseek-v4.1-flash',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'What is the weather in SF?' }]
    });

    expect(response.toolCalls).toEqual([
      {
        id: 'call_grok_1',
        type: 'function',
        function: { name: 'get_weather', arguments: '{"city":"SF"}' }
      }
    ]);
    expect(response.finishReason).toBe('tool_calls');
  });

  it('passes fragmented delta.tool_calls through verbatim and closes with finish_reason tool_calls', async () => {
    const fragment1 =
      '[{"index":0,"id":"call_frag","type":"function","function":{"name":"get_weather","arguments":""}}]';
    const fragment2 = '[{"index":0,"function":{"arguments":"{\\"city\\":"}}]';
    const fragment3 = '[{"index":0,"function":{"arguments":"\\"SF\\"}"}}]';

    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl_or_s","model":"deepseek/deepseek-v4.1-flash","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n',
        `data: {"id":"chatcmpl_or_s","choices":[{"index":0,"delta":{"tool_calls":${fragment1}},"finish_reason":null}]}\n\n`,
        `data: {"id":"chatcmpl_or_s","choices":[{"index":0,"delta":{"tool_calls":${fragment2}},"finish_reason":null}]}\n\n`,
        `data: {"id":"chatcmpl_or_s","choices":[{"index":0,"delta":{"tool_calls":${fragment3}},"finish_reason":null}]}\n\n`,
        'data: {"id":"chatcmpl_or_s","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new OpenrouterProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'openrouter/deepseek/deepseek-v4.1-flash',
      providerModel: 'deepseek/deepseek-v4.1-flash',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'What is the weather in SF?' }],
      tools: [fixtureTool],
      toolChoice: 'auto'
    });

    const chunks = events.map((event) => event.data as Record<string, unknown>);
    // One chunk per arriving fragment, byte-value-identical to the wire shape.
    const toolDeltas = chunks
      .map((chunk) => (chunk.choices as Array<{ delta: Record<string, unknown> }>)[0]?.delta)
      .filter((delta) => delta?.tool_calls !== undefined)
      .map((delta) => delta.tool_calls);
    expect(toolDeltas).toEqual([
      JSON.parse(fragment1),
      JSON.parse(fragment2),
      JSON.parse(fragment3)
    ]);

    expect(chunks.at(-1)?.choices).toEqual([{ index: 0, delta: {}, finish_reason: 'tool_calls' }]);

    // The tool request rides the outgoing stream body too.
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.tools).toEqual([fixtureTool]);
    expect(body.tool_choice).toBe('auto');
  });

  it('generates images via the dedicated /images endpoint, dropping media_type and usage', async () => {
    // Fixture shape live-captured 2026-10-09 on google/gemini-nano-banana-2.1
    // (b64 shortened): media_type is image/jpeg by default there, created is
    // unreliable upstream (0 observed), and usage/cost have no mapped field.
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            created: 0,
            data: [{ b64_json: 'aGVsbG8=', media_type: 'image/jpeg' }],
            usage: { prompt_tokens: 5, completion_tokens: 1406, total_tokens: 1411, cost: 0.0357525 }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    );
    const provider = new OpenrouterProvider({ fetch: fetchMock, now: () => 1_700_000_000_000 });

    const response = await provider.imageGeneration({
      model: 'openrouter/google/gemini-nano-banana-2.1',
      providerModel: 'google/gemini-nano-banana-2.1',
      credential: fixtureCredential,
      prompt: 'a watercolor cat astronaut'
    });

    expect(response).toEqual({ created: 1_700_000_000, data: [{ b64_json: 'aGVsbG8=' }] });
    expect(response.data[0]).not.toHaveProperty('media_type');
    expect(response.data[0]).not.toHaveProperty('revised_prompt');
    expect(response).not.toHaveProperty('usage');

    expect(fetchMock).toHaveBeenCalledWith(
      `${OPENROUTER_DEFAULT_BASE_URL}/images`,
      expect.objectContaining({
        method: 'POST',
        headers: {
          authorization: 'Bearer openrouter-fixture-key',
          'content-type': 'application/json',
          'http-referer': OPENROUTER_HTTP_REFERER,
          'x-title': OPENROUTER_X_TITLE
        }
      })
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const requestBody = JSON.parse(String(init.body));
    expect(requestBody).toEqual({
      model: 'google/gemini-nano-banana-2.1',
      prompt: 'a watercolor cat astronaut',
      provider: { data_collection: 'deny' }
    });
    for (const key of ['n', 'size', 'quality', 'output_format', 'response_format']) {
      expect(requestBody).not.toHaveProperty(key);
    }
  });

  it('maps revised_prompt through when upstream sends one', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            created: 0,
            data: [{ b64_json: 'aGVsbG8=', revised_prompt: 'a cat astronaut in watercolors' }]
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    );
    const provider = new OpenrouterProvider({ fetch: fetchMock });

    const response = await provider.imageGeneration({
      model: 'openrouter/openai/gpt-image-2',
      providerModel: 'openai/gpt-image-2',
      credential: fixtureCredential,
      prompt: 'a watercolor cat astronaut'
    });

    expect(response.data[0]).toEqual({
      b64_json: 'aGVsbG8=',
      revised_prompt: 'a cat astronaut in watercolors'
    });
  });

  it('forwards optional image params snake_case to /images', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ created: 0, data: [{ b64_json: 'aGVsbG8=' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
    );
    const provider = new OpenrouterProvider({ fetch: fetchMock });

    await provider.imageGeneration({
      model: 'openrouter/google/gemini-nano-banana-2.1',
      providerModel: 'google/gemini-nano-banana-2.1',
      credential: fixtureCredential,
      prompt: 'a watercolor cat astronaut',
      n: 2,
      size: '1024x1024',
      quality: 'high',
      outputFormat: 'jpeg'
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.n).toBe(2);
    expect(body.size).toBe('1024x1024');
    expect(body.quality).toBe('high');
    expect(body.output_format).toBe('jpeg');
  });

  it('maps short data verbatim when n exceeds returned images (seedream quirk)', async () => {
    // Live-verified 2026-10-09: n:2 on seedream-5-0-lite returned 200 with a
    // single image — data.length may be < n, never padded.
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ created: 0, data: [{ b64_json: 'aGVsbG8=' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
    );
    const provider = new OpenrouterProvider({ fetch: fetchMock });

    const response = await provider.imageGeneration({
      model: 'openrouter/bytedance-seed/seedream-5-0-lite',
      providerModel: 'bytedance-seed/seedream-5-0-lite',
      credential: fixtureCredential,
      prompt: 'a watercolor cat astronaut',
      n: 2
    });

    expect(response.data).toHaveLength(1);
  });

  it('rejects response_format url before any fetch', async () => {
    const fetchMock = vi.fn();
    const provider = new OpenrouterProvider({ fetch: fetchMock });

    const error = await provider
      .imageGeneration({
        model: 'openrouter/google/gemini-nano-banana-2.1',
        providerModel: 'google/gemini-nano-banana-2.1',
        credential: fixtureCredential,
        prompt: 'a watercolor cat astronaut',
        responseFormat: 'url'
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toContain('b64_json only');
    expect(requestError.statusCode).toBe(400);
    expect(requestError.code).toBe('invalid_request');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends no response_format key for the b64_json default', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ created: 0, data: [{ b64_json: 'aGVsbG8=' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
    );
    const provider = new OpenrouterProvider({ fetch: fetchMock });

    await provider.imageGeneration({
      model: 'openrouter/google/gemini-nano-banana-2.1',
      providerModel: 'google/gemini-nano-banana-2.1',
      credential: fixtureCredential,
      prompt: 'a watercolor cat astronaut',
      responseFormat: 'b64_json'
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).not.toHaveProperty('response_format');
  });

  it('passes a 404 no-model envelope through with status and body', async () => {
    // Verbatim envelope live-captured 2026-10-09 — text-only model ids on
    // /images get the same 404 as bogus ids.
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            error: { message: 'No model found for "totally/bogus-model-xyz"', code: 404 }
          }),
          { status: 404, headers: { 'content-type': 'application/json' } }
        )
    );
    const provider = new OpenrouterProvider({ fetch: fetchMock });

    const error = await provider
      .imageGeneration({
        model: 'openrouter/totally/bogus-model-xyz',
        providerModel: 'totally/bogus-model-xyz',
        credential: fixtureCredential,
        prompt: 'a watercolor cat astronaut'
      })
      .catch((caught: unknown) => caught);

    expect((error as Error).message).toContain('OpenRouter image generation failed (404)');
    // The body rides the message verbatim, so the quotes arrive JSON-escaped.
    expect((error as Error).message).toContain('No model found for \\"totally/bogus-model-xyz\\"');
  });

  it('passes a 400 param-rejection envelope through with status and body', async () => {
    // Verbatim envelope live-captured 2026-10-09: n beyond the model max.
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            error: {
              message:
                'No provider for google/gemini-nano-banana-2.1 supports the requested parameter(s): n "2". Provider rejections: Google AI Studio: n: must be exactly 1',
              code: 400,
              metadata: {
                routing_funnel: [{ step: 'Initial Endpoints', endpoint_count: 1 }],
                failed_routing_step: 'Filter by Image Capabilities'
              }
            }
          }),
          { status: 400, headers: { 'content-type': 'application/json' } }
        )
    );
    const provider = new OpenrouterProvider({ fetch: fetchMock });

    const error = await provider
      .imageGeneration({
        model: 'openrouter/google/gemini-nano-banana-2.1',
        providerModel: 'google/gemini-nano-banana-2.1',
        credential: fixtureCredential,
        prompt: 'a watercolor cat astronaut',
        n: 2
      })
      .catch((caught: unknown) => caught);

    expect((error as Error).message).toContain('OpenRouter image generation failed (400)');
    expect((error as Error).message).toContain('must be exactly 1');
  });

  it('throws the missing-credential error before any fetch for image generation', async () => {
    const fetchMock = vi.fn();
    const provider = new OpenrouterProvider({ fetch: fetchMock });

    const error = await provider
      .imageGeneration({
        model: 'openrouter/google/gemini-nano-banana-2.1',
        providerModel: 'google/gemini-nano-banana-2.1',
        prompt: 'a watercolor cat astronaut'
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProviderCredentialMissingError);
    expect((error as Error).message).toContain('OPENROUTER_API_KEY');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  describe('imageEdit', () => {
    type ImageEditRequest = Parameters<OpenrouterProvider['imageEdit']>[0];

    // E6 reference fixtures: magic-byte prefixes per mime. Nothing decodes
    // them — the adapter only sniffs the prefix and wraps.
    const PNG_B64 = 'iVBORw0KGgo=';
    const JPEG_B64 = '/9j/4AAQSkZJRg=';
    const GIF_B64 = 'R0lGODlhAQAB';
    const WEBP_B64 = 'UklGRhIAAABXRUJQ';
    const EDIT_PROMPT = 'make the cat wear a tiny hat';

    // Injected clock — a synthesized `created` is Math.floor(FIXED_NOW / 1000).
    const FIXED_NOW = 1_700_000_000_000;
    const SYNTHESIZED_CREATED = 1_700_000_000;

    // Curated cap-table model ids (edit-campaign E6, live-probed 2026-10-13).
    const KLEIN = 'black-forest-labs/flux.2-klein-4b';
    const NANO_BANANA = 'google/gemini-nano-banana-2.1';
    const UN_CURATED = 'openai/gpt-image-1';

    // REAL edit-lane envelope shape (live-probed 2026-10-13): `created` is a
    // literal 0 upstream (the mapper synthesizes), media_type/usage are
    // present-and-ignored.
    function createEditResponse(
      body: unknown = {
        created: 0,
        data: [{ b64_json: 'aGVsbG8=', media_type: 'image/jpeg' }],
        usage: { prompt_tokens: 246, completion_tokens: 4096, cost: 0.015 }
      }
    ): Response {
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }

    function createEditRequest(
      image: ImageEditRequest['image'],
      extra: Partial<Omit<ImageEditRequest, 'image'>> = {}
    ): ImageEditRequest {
      return {
        model: `openrouter/${KLEIN}`,
        providerModel: KLEIN,
        credential: fixtureCredential,
        prompt: EDIT_PROMPT,
        image,
        ...extra
      };
    }

    function b64References(count: number): string[] {
      return Array.from({ length: count }, (_, index) => `${PNG_B64}${index}`);
    }

    it('wraps a single bare-b64 reference into the input_references dialect with generation-parity body keys', async () => {
      const fetchMock = vi.fn(async () => createEditResponse());
      const provider = new OpenrouterProvider({ fetch: fetchMock, now: () => FIXED_NOW });

      await provider.imageEdit(createEditRequest(PNG_B64));

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledWith(
        `${OPENROUTER_DEFAULT_BASE_URL}/images`,
        expect.objectContaining({ method: 'POST' })
      );
      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      const requestBody = JSON.parse(String(init.body));
      expect(requestBody).toEqual({
        model: KLEIN,
        prompt: EDIT_PROMPT,
        input_references: [
          { type: 'image_url', image_url: { url: `data:image/png;base64,${PNG_B64}` } }
        ],
        provider: { data_collection: 'deny' }
      });
      for (const key of ['n', 'size', 'quality', 'output_format']) {
        expect(requestBody).not.toHaveProperty(key);
      }
    });

    it('maps an array of two bare-b64 references in order, each wrapped', async () => {
      const fetchMock = vi.fn(async () => createEditResponse());
      const provider = new OpenrouterProvider({ fetch: fetchMock });

      await provider.imageEdit(createEditRequest([JPEG_B64, PNG_B64]));

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      const body = JSON.parse(String(init.body));
      expect(body.input_references).toEqual([
        { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${JPEG_B64}` } },
        { type: 'image_url', image_url: { url: `data:image/png;base64,${PNG_B64}` } }
      ]);
    });

    it.each([
      ['jpeg', '/9j/xxx', 'data:image/jpeg;base64,/9j/xxx'],
      ['gif', 'R0lGOxxx', 'data:image/gif;base64,R0lGOxxx'],
      ['webp', 'UklGRxxx', 'data:image/webp;base64,UklGRxxx'],
      ['png', 'iVBORw0KGgo', 'data:image/png;base64,iVBORw0KGgo']
    ])('sniffs %s magic bytes on a bare reference into the data-URL wrap', async (_mime, bare, wrapped) => {
      const fetchMock = vi.fn(async () => createEditResponse());
      const provider = new OpenrouterProvider({ fetch: fetchMock });

      await provider.imageEdit(createEditRequest(bare));

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(JSON.parse(String(init.body)).input_references).toEqual([
        { type: 'image_url', image_url: { url: wrapped } }
      ]);
    });

    it('passes data:, https:// and http:// references through verbatim (no re-wrap)', async () => {
      const fetchMock = vi.fn(async () => createEditResponse());
      const provider = new OpenrouterProvider({ fetch: fetchMock });
      const dataUrl = `data:image/webp;base64,${WEBP_B64}`;
      const httpsUrl = 'https://example.com/cat.jpg';
      const httpUrl = 'http://example.com/dog.png';

      await provider.imageEdit(createEditRequest([dataUrl, httpsUrl, httpUrl]));

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(JSON.parse(String(init.body)).input_references).toEqual([
        { type: 'image_url', image_url: { url: dataUrl } },
        { type: 'image_url', image_url: { url: httpsUrl } },
        { type: 'image_url', image_url: { url: httpUrl } }
      ]);
    });

    it('rides optional n/size/quality/output_format params on the edit body when present', async () => {
      const fetchMock = vi.fn(async () => createEditResponse());
      const provider = new OpenrouterProvider({ fetch: fetchMock });

      await provider.imageEdit(
        createEditRequest(PNG_B64, {
          n: 2,
          size: '1024x1024',
          quality: 'high',
          outputFormat: 'png'
        })
      );

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(JSON.parse(String(init.body))).toEqual({
        model: KLEIN,
        prompt: EDIT_PROMPT,
        n: 2,
        size: '1024x1024',
        quality: 'high',
        output_format: 'png',
        provider: { data_collection: 'deny' },
        input_references: [
          { type: 'image_url', image_url: { url: `data:image/png;base64,${PNG_B64}` } }
        ]
      });
    });

    it('carries the attribution headers on the edit POST, mirroring the generation lane', async () => {
      const fetchMock = vi.fn(async () => createEditResponse());
      const provider = new OpenrouterProvider({ fetch: fetchMock });

      await provider.imageEdit(createEditRequest(PNG_B64));

      expect(fetchMock).toHaveBeenCalledWith(
        `${OPENROUTER_DEFAULT_BASE_URL}/images`,
        expect.objectContaining({
          method: 'POST',
          headers: {
            authorization: 'Bearer openrouter-fixture-key',
            'content-type': 'application/json',
            'http-referer': OPENROUTER_HTTP_REFERER,
            'x-title': OPENROUTER_X_TITLE
          }
        })
      );
    });

    it('rejects response_format url before any fetch with the honest b64-only message', async () => {
      const fetchMock = vi.fn();
      const provider = new OpenrouterProvider({ fetch: fetchMock });

      const error = await provider
        .imageEdit(createEditRequest(PNG_B64, { responseFormat: 'url' }))
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(InvalidRequestError);
      expect((error as InvalidRequestError).message).toBe(
        'OpenRouter image editing returns b64_json only — response_format "url" is not supported (see docs/OPENROUTER-GUIDE.md#image-editing).'
      );
      expect((error as InvalidRequestError).statusCode).toBe(400);
      expect((error as InvalidRequestError).code).toBe('invalid_request');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('rejects mask before any fetch — the images API has no region mask', async () => {
      const fetchMock = vi.fn();
      const provider = new OpenrouterProvider({ fetch: fetchMock });

      const error = await provider
        .imageEdit(createEditRequest(PNG_B64, { mask: 'x' }))
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(InvalidRequestError);
      expect((error as InvalidRequestError).message).toBe(
        'OpenRouter image editing does not support the "mask" parameter — the images API has no region mask; every entry in "image" becomes an input_reference the prompt addresses directly — see docs/OPENROUTER-GUIDE.md#image-editing.'
      );
      expect((error as InvalidRequestError).statusCode).toBe(400);
      expect((error as InvalidRequestError).code).toBe('invalid_request');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('rejects an empty image array before any fetch', async () => {
      const fetchMock = vi.fn();
      const provider = new OpenrouterProvider({ fetch: fetchMock });

      const error = await provider
        .imageEdit(createEditRequest([]))
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(InvalidRequestError);
      expect((error as InvalidRequestError).message).toBe(
        'OpenRouter image editing needs at least one reference image — "image" was empty. Pass base64 image data (or a "data:"/"http(s)://" URL) per reference — see docs/OPENROUTER-GUIDE.md#image-editing.'
      );
      expect((error as InvalidRequestError).statusCode).toBe(400);
      expect((error as InvalidRequestError).code).toBe('invalid_request');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('rejects a blank reference among valid ones, naming its 1-based position', async () => {
      const fetchMock = vi.fn();
      const provider = new OpenrouterProvider({ fetch: fetchMock });

      const error = await provider
        .imageEdit(createEditRequest([PNG_B64, '   ']))
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(InvalidRequestError);
      expect((error as InvalidRequestError).message).toBe(
        'OpenRouter image editing reference 2 is empty — pass base64 image data, a "data:" URL, or an "http(s)://" URL — see docs/OPENROUTER-GUIDE.md#image-editing.'
      );
      expect((error as InvalidRequestError).statusCode).toBe(400);
      expect((error as InvalidRequestError).code).toBe('invalid_request');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('rejects over-cap references on curated models, naming the pinned per-model limit', async () => {
      const kleinError = await new OpenrouterProvider({ fetch: vi.fn() })
        .imageEdit(createEditRequest(b64References(5)))
        .catch((caught: unknown) => caught);

      expect(kleinError).toBeInstanceOf(InvalidRequestError);
      expect((kleinError as InvalidRequestError).message).toBe(
        'Too many image references for OpenRouter image editing on "black-forest-labs/flux.2-klein-4b" — 5 provided, at most 4 accepted (the per-model input_references limit from openrouter.ai\'s images models listing) — see docs/OPENROUTER-GUIDE.md#image-editing.'
      );

      const bananaError = await new OpenrouterProvider({ fetch: vi.fn() })
        .imageEdit(
          createEditRequest(b64References(15), {
            model: `openrouter/${NANO_BANANA}`,
            providerModel: NANO_BANANA
          })
        )
        .catch((caught: unknown) => caught);

      expect(bananaError).toBeInstanceOf(InvalidRequestError);
      expect((bananaError as InvalidRequestError).message).toBe(
        'Too many image references for OpenRouter image editing on "google/gemini-nano-banana-2.1" — 15 provided, at most 14 accepted (the per-model input_references limit from openrouter.ai\'s images models listing) — see docs/OPENROUTER-GUIDE.md#image-editing.'
      );
    });

    it('does not pre-400 an un-curated model id — the request reaches upstream', async () => {
      const fetchMock = vi.fn(async () => createEditResponse());
      const provider = new OpenrouterProvider({ fetch: fetchMock });

      // openai/gpt-image-1 is absent from the curated cap table on purpose:
      // upstream's routing-funnel 400 is the honest answer there.
      await provider.imageEdit(
        createEditRequest(b64References(20), {
          model: `openrouter/${UN_CURATED}`,
          providerModel: UN_CURATED
        })
      );

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      const body = JSON.parse(String(init.body));
      expect(body.model).toBe(UN_CURATED);
      expect(body.input_references).toHaveLength(20);
    });

    it('maps the real edit-lane envelope: synthesized created, b64 + optional revised_prompt only', async () => {
      const fetchMock = vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              created: 0,
              data: [
                {
                  b64_json: 'editbytes0',
                  media_type: 'image/jpeg',
                  revised_prompt: 'a cat wearing a tiny hat'
                },
                { b64_json: 'editbytes1', media_type: 'image/png' }
              ],
              usage: { prompt_tokens: 246, completion_tokens: 4096, cost: 0.015 }
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
      );
      const provider = new OpenrouterProvider({ fetch: fetchMock, now: () => FIXED_NOW });

      const response = await provider.imageEdit(createEditRequest([PNG_B64, JPEG_B64]));

      // `created` is synthesized from the injected clock (upstream sends
      // literal 0 — it must NOT be 0 here), media_type/usage are dropped.
      expect(response).toEqual({
        created: SYNTHESIZED_CREATED,
        data: [
          { b64_json: 'editbytes0', revised_prompt: 'a cat wearing a tiny hat' },
          { b64_json: 'editbytes1' }
        ]
      });
      expect(response.created).not.toBe(0);
      expect(response.data[1]).not.toHaveProperty('revised_prompt');
      expect(response.data[0]).not.toHaveProperty('media_type');
      expect(response).not.toHaveProperty('usage');
    });

    it('surfaces upstream edit failures with status and body', async () => {
      const fetchMock = vi.fn(
        async () =>
          new Response(JSON.stringify({ error: { message: 'nope' } }), {
            status: 400,
            headers: { 'content-type': 'application/json' }
          })
      );
      const provider = new OpenrouterProvider({ fetch: fetchMock });

      const error = await provider
        .imageEdit(createEditRequest(PNG_B64))
        .catch((caught: unknown) => caught);

      expect((error as Error).message).toBe(
        'OpenRouter image edit failed (400): {"error":{"message":"nope"}}'
      );
    });

    it('throws the missing-credential error before any fetch for image edit', async () => {
      const fetchMock = vi.fn();
      const provider = new OpenrouterProvider({ fetch: fetchMock });

      const error = await provider
        .imageEdit({
          model: `openrouter/${KLEIN}`,
          providerModel: KLEIN,
          prompt: EDIT_PROMPT,
          image: PNG_B64
        })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ProviderCredentialMissingError);
      expect((error as Error).message).toContain('OPENROUTER_API_KEY');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('pins the imageGeneration POST body — unchanged by the shared body-builder extraction', async () => {
      const fetchMock = vi.fn(
        async () =>
          new Response(JSON.stringify({ created: 0, data: [{ b64_json: 'aGVsbG8=' }] }), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          })
      );
      const provider = new OpenrouterProvider({ fetch: fetchMock });

      await provider.imageGeneration({
        model: 'openrouter/google/gemini-nano-banana-2.1',
        providerModel: 'google/gemini-nano-banana-2.1',
        credential: fixtureCredential,
        prompt: 'a watercolor cat astronaut',
        n: 2,
        size: '1024x1024',
        quality: 'high',
        outputFormat: 'png'
      });

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      // FULL deep-equal: the extraction must not add, drop, or reorder any
      // generation-lane key — and no edit-lane key (input_references) leaks in.
      expect(JSON.parse(String(init.body))).toEqual({
        model: 'google/gemini-nano-banana-2.1',
        prompt: 'a watercolor cat astronaut',
        n: 2,
        size: '1024x1024',
        quality: 'high',
        output_format: 'png',
        provider: { data_collection: 'deny' }
      });
      expect(JSON.parse(String(init.body))).not.toHaveProperty('input_references');
    });
  });

  describe('speechGeneration', () => {
    const PCM_BYTES = new Uint8Array([0x00, 0x01, 0x02, 0x03]);

    it('posts the audio speech dialect and returns raw bytes with the upstream content-type', async () => {
      const fetchMock = vi.fn(async () =>
        new Response(PCM_BYTES as unknown as BodyInit, {
          status: 200,
          headers: { 'content-type': 'audio/pcm;rate=24000;channels=1' }
        })
      );
      const provider = new OpenrouterProvider({ fetch: fetchMock });

      const response = await provider.speechGeneration({
        model: 'openrouter/google/gemini-3.1-flash-tts-preview',
        providerModel: 'google/gemini-3.1-flash-tts-preview',
        credential: fixtureCredential,
        input: 'hello there',
        voice: 'Kore',
        responseFormat: 'pcm',
        instructions: 'speak warmly',
        speed: 1.2
      });

      expect(response).toEqual({ audio: PCM_BYTES, contentType: 'audio/pcm;rate=24000;channels=1' });
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe(`${OPENROUTER_DEFAULT_BASE_URL}/audio/speech`);
      expect(init.headers).toEqual(
        expect.objectContaining({
          authorization: 'Bearer openrouter-fixture-key',
          'content-type': 'application/json',
          'http-referer': OPENROUTER_HTTP_REFERER,
          'x-title': OPENROUTER_X_TITLE
        })
      );
      expect(JSON.parse(String(init.body))).toEqual({
        model: 'google/gemini-3.1-flash-tts-preview',
        input: 'hello there',
        voice: 'Kore',
        response_format: 'pcm',
        instructions: 'speak warmly',
        speed: 1.2
      });
    });

    it('maps the gateway default voice "alloy" to Kore on the gemini lane and defaults the format to mp3', async () => {
      const fetchMock = vi.fn(async () =>
        new Response(PCM_BYTES as unknown as BodyInit, {
          status: 200,
          headers: { 'content-type': 'audio/mpeg' }
        })
      );
      const provider = new OpenrouterProvider({ fetch: fetchMock });

      await provider.speechGeneration({
        model: 'openrouter/openai/some-mp3-model',
        providerModel: 'openai/some-mp3-model',
        credential: fixtureCredential,
        input: 'hello',
        voice: 'alloy',
        responseFormat: 'mp3'
      });

      // Un-curated model: alloy passes through verbatim (it may be a valid
      // OpenAI-family voice there), and mp3 is a legal endpoint format.
      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(JSON.parse(String(init.body))).toMatchObject({ voice: 'alloy', response_format: 'mp3' });
    });

    it('applies the alloy mapping on the curated gemini lane', async () => {
      const fetchMock = vi.fn(async () =>
        new Response(PCM_BYTES as unknown as BodyInit, {
          status: 200,
          headers: { 'content-type': 'audio/pcm;rate=24000;channels=1' }
        })
      );
      const provider = new OpenrouterProvider({ fetch: fetchMock });

      await provider.speechGeneration({
        model: 'openrouter/google/gemini-3.1-flash-tts-preview',
        providerModel: 'google/gemini-3.1-flash-tts-preview',
        credential: fixtureCredential,
        input: 'hello',
        voice: 'alloy',
        responseFormat: 'pcm'
      });

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(JSON.parse(String(init.body))).toMatchObject({ voice: 'Kore' });
    });

    it('honest-400s response formats outside the endpoint schema (mp3|pcm)', async () => {
      const fetchMock = vi.fn();
      const provider = new OpenrouterProvider({ fetch: fetchMock });

      const error = await provider
        .speechGeneration({
          model: 'openrouter/google/gemini-3.1-flash-tts-preview',
          providerModel: 'google/gemini-3.1-flash-tts-preview',
          credential: fixtureCredential,
          input: 'hi',
          voice: 'Kore',
          responseFormat: 'wav'
        })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(InvalidRequestError);
      expect((error as Error).message).toContain('mp3 and pcm');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('honest-400s mp3 on the pcm-only gemini lane, mirroring the upstream message', async () => {
      const fetchMock = vi.fn();
      const provider = new OpenrouterProvider({ fetch: fetchMock });

      const error = await provider
        .speechGeneration({
          model: 'openrouter/google/gemini-3.1-flash-tts-preview',
          providerModel: 'google/gemini-3.1-flash-tts-preview',
          credential: fixtureCredential,
          input: 'hi',
          voice: 'Kore',
          responseFormat: 'mp3'
        })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(InvalidRequestError);
      expect((error as Error).message).toContain('pcm only');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('surfaces upstream failures with status and body', async () => {
      const fetchMock = vi.fn(
        async () =>
          new Response(JSON.stringify({ error: { message: 'Model openai/gpt-4o-mini-tts-2025-12-15 does not exist', code: 400 } }), {
            status: 400,
            headers: { 'content-type': 'application/json' }
          })
      );
      const provider = new OpenrouterProvider({ fetch: fetchMock });

      const error = await provider
        .speechGeneration({
          model: 'openrouter/openai/gpt-4o-mini-tts-2025-12-15',
          providerModel: 'openai/gpt-4o-mini-tts-2025-12-15',
          credential: fixtureCredential,
          input: 'hi',
          voice: 'alloy',
          responseFormat: 'mp3'
        })
        .catch((caught: unknown) => caught);

      expect((error as Error).message).toContain('OpenRouter TTS failed (400)');
      expect((error as Error).message).toContain('does not exist');
    });

    it('throws the missing-credential error before any fetch for TTS', async () => {
      const fetchMock = vi.fn();
      const provider = new OpenrouterProvider({ fetch: fetchMock });

      const error = await provider
        .speechGeneration({
          model: 'openrouter/google/gemini-3.1-flash-tts-preview',
          providerModel: 'google/gemini-3.1-flash-tts-preview',
          input: 'hi',
          voice: 'Kore',
          responseFormat: 'pcm'
        })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ProviderCredentialMissingError);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('speechTranscription', () => {
    it('posts multipart to the audio transcriptions endpoint and passes the envelope through', async () => {
      const fetchMock = vi.fn(
        async () =>
          new Response(
            JSON.stringify({ text: 'hello world', usage: { seconds: 2.9, cost: 0.00002 } }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
      );
      const provider = new OpenrouterProvider({ fetch: fetchMock });

      const response = await provider.speechTranscription({
        model: 'openrouter/openai/whisper-large-v3',
        providerModel: 'openai/whisper-large-v3',
        credential: fixtureCredential,
        file: { data: new Uint8Array([1, 2, 3, 4]), filename: 'clip.mp3', contentType: 'audio/mpeg' },
        language: 'en',
        prompt: 'greeting words',
        temperature: 0,
        responseFormat: 'json'
      });

      expect(response).toEqual({ text: 'hello world', usage: { seconds: 2.9, cost: 0.00002 } });
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe(`${OPENROUTER_DEFAULT_BASE_URL}/audio/transcriptions`);
      expect(init.headers).toEqual(
        expect.objectContaining({
          authorization: 'Bearer openrouter-fixture-key',
          'http-referer': OPENROUTER_HTTP_REFERER,
          'x-title': OPENROUTER_X_TITLE
        })
      );
      // Multipart bodies must NOT carry a JSON content-type.
      expect((init.headers as Record<string, string>)['content-type']).toBeUndefined();
      const form = init.body as FormData;
      expect([...form.keys()]).toEqual(['model', 'language', 'prompt', 'temperature', 'response_format', 'file']);
      expect(form.get('model')).toBe('openai/whisper-large-v3');
      expect(form.get('response_format')).toBe('json');
      const blob = form.get('file') as File;
      expect(blob.name).toBe('clip.mp3');
      expect(new Uint8Array(await blob.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4]));
    });

    it('honest-400s response formats outside json|verbose_json, mirroring the upstream message', async () => {
      const fetchMock = vi.fn();
      const provider = new OpenrouterProvider({ fetch: fetchMock });

      for (const format of ['text', 'srt', 'vtt']) {
        const error = await provider
          .speechTranscription({
            model: 'openrouter/openai/whisper-large-v3',
            providerModel: 'openai/whisper-large-v3',
            credential: fixtureCredential,
            file: { data: new Uint8Array([9]) },
            responseFormat: format
          })
          .catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(InvalidRequestError);
        expect((error as Error).message).toContain('json and verbose_json only');
      }
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('passes verbose_json through untouched (real Whisper segments ride upstream)', async () => {
      const envelope = {
        text: 'hello world',
        usage: { seconds: 2.9, cost: 0.00002 },
        task: 'transcribe',
        language: 'en',
        duration: 2.9,
        segments: [{ id: 0, start: 0, end: 2.8, text: ' hello world' }]
      };
      const fetchMock = vi.fn(
        async () => new Response(JSON.stringify(envelope), { status: 200, headers: { 'content-type': 'application/json' } })
      );
      const provider = new OpenrouterProvider({ fetch: fetchMock });

      const response = await provider.speechTranscription({
        model: 'openrouter/openai/whisper-large-v3',
        providerModel: 'openai/whisper-large-v3',
        credential: fixtureCredential,
        file: { data: new Uint8Array([9]) },
        responseFormat: 'verbose_json'
      });

      expect(response).toEqual(envelope);
    });

    it('surfaces upstream failures with status and body', async () => {
      const fetchMock = vi.fn(
        async () =>
          new Response(JSON.stringify({ error: { message: 'Provider returned 401', code: 401 } }), {
            status: 401,
            headers: { 'content-type': 'application/json' }
          })
      );
      const provider = new OpenrouterProvider({ fetch: fetchMock });

      const error = await provider
        .speechTranscription({
          model: 'openrouter/openai/gpt-4o-transcribe',
          providerModel: 'openai/gpt-4o-transcribe',
          credential: fixtureCredential,
          file: { data: new Uint8Array([9]) }
        })
        .catch((caught: unknown) => caught);

      expect((error as Error).message).toContain('OpenRouter transcription failed (401)');
      expect((error as Error).message).toContain('Provider returned 401');
    });
  });
});

// --- Audio input on the chat lane (audio roadmap Part C, C-1) ---------------
describe('OpenrouterProvider audio-input chat (Part C)', () => {
  const fixtureRequest = (content: unknown) => ({
    model: 'openrouter/qwen/qwen3.8-omni-flash',
    providerModel: 'qwen/qwen3.8-omni-flash',
    credential: fixtureCredential,
    messages: [{ role: 'user' as const, content: content as never }]
  });

  it('declares supportsAudioInput and forwards the verbatim input_audio dialect (sync)', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          id: 'chatcmpl_or_audio',
          model: 'qwen/qwen3.8-omni-flash',
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: 'The secret phrase is marigold 72.' },
              finish_reason: 'stop'
            }
          ],
          usage: {
            prompt_tokens: 60,
            completion_tokens: 14,
            prompt_tokens_details: { audio_tokens: 35 }
          }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    const provider = new OpenrouterProvider({ fetch: fetchMock });
    expect(provider.supportsAudioInput).toBe(true);

    const result = await provider.chatCompletion(
      fixtureRequest([
        { type: 'text', text: 'Describe everything you can hear in this audio clip.' },
        { type: 'audio', data: 'AAEC', format: 'wav' }
      ])
    );

    const body = JSON.parse((fetchMock.mock.calls[0]?.[1] as { body: string }).body);
    expect(body.messages[0].content).toEqual([
      { type: 'text', text: 'Describe everything you can hear in this audio clip.' },
      { type: 'input_audio', input_audio: { data: 'AAEC', format: 'wav' } }
    ]);
    // The immutable privacy default still rides the same body.
    expect(body.provider).toEqual({ data_collection: 'deny' });

    expect(result.usage).toEqual({
      inputTokens: 60,
      outputTokens: 14,
      audioInputTokens: 35
    });
  });

  it('forwards the same dialect on the stream lane and meters audio tokens on the closing chunk', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"o1","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n',
        'data: {"id":"o1","choices":[{"index":0,"delta":{"content":"marigold 72"},"finish_reason":"stop"}]}\n\n',
        'data: {"id":"o1","choices":[],"usage":{"prompt_tokens":9,"completion_tokens":2,"prompt_tokens_details":{"audio_tokens":23}}}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new OpenrouterProvider({ fetch: fetchMock });

    const events = await collectStream(
      provider,
      fixtureRequest([{ type: 'audio', data: 'AAEC', format: 'mp3' }])
    );

    const body = JSON.parse((fetchMock.mock.calls[0]?.[1] as { body: string }).body);
    expect(body.messages[0].content).toEqual([
      { type: 'input_audio', input_audio: { data: 'AAEC', format: 'mp3' } }
    ]);
    const closing = events.at(-1)?.data as { usage?: Record<string, unknown> };
    expect(closing.usage).toEqual({
      prompt_tokens: 9,
      completion_tokens: 2,
      prompt_tokens_details: { audio_tokens: 23 }
    });
  });

  it('leaves plain-string message traffic byte-identical (back-compat)', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new OpenrouterProvider({ fetch: fetchMock });

    await provider.chatCompletion(fixtureRequest('hello'));

    const body = JSON.parse((fetchMock.mock.calls[0]?.[1] as { body: string }).body);
    expect(body.messages).toEqual([{ role: 'user', content: 'hello' }]);
  });
});
