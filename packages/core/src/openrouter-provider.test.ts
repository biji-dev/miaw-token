import { afterEach, describe, expect, it, vi } from 'vitest';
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
});
