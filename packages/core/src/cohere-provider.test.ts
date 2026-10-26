import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  COHERE_CURATED_MODELS,
  COHERE_DEFAULT_BASE_URL,
  CohereProvider,
  createCohereHeaders
} from './cohere-provider.js';

// Fixture values stay innocuous — inline real-looking key prefixes trip the
// commit-checker even though every value here is an obvious fake.
const fixtureCredential = {
  provider: 'cohere',
  type: 'api-key' as const,
  value: 'cohere-fixture-key'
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
      id: 'chatcmpl_cohere_123',
      model: 'command-a-plus-05-2026',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: 'Hello from Cohere' },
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
  provider: CohereProvider,
  request: Parameters<CohereProvider['streamChatCompletion']>[0]
) {
  const events = [];
  for await (const event of provider.streamChatCompletion(request)) {
    events.push(event);
  }
  return events;
}

describe('CohereProvider', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('posts chat completions with bearer auth against the Cohere compatibility API', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new CohereProvider({ fetch: fetchMock });

    const response = await provider.chatCompletion({
      model: 'cohere/command-a-plus-05-2026',
      providerModel: 'command-a-plus-05-2026',
      credential: fixtureCredential,
      messages: [
        { role: 'system', content: 'You are helpful.' },
        { role: 'user', content: 'Say hello.' }
      ],
      temperature: 0.2,
      maxTokens: 256
    });

    expect(response).toEqual({
      id: 'chatcmpl_cohere_123',
      model: 'command-a-plus-05-2026',
      content: 'Hello from Cohere',
      usage: { inputTokens: 11, outputTokens: 7 }
    });
    expect(fetchMock).toHaveBeenCalledWith(
      `${COHERE_DEFAULT_BASE_URL}/chat/completions`,
      expect.objectContaining({
        method: 'POST',
        headers: {
          authorization: 'Bearer cohere-fixture-key',
          'content-type': 'application/json'
        }
      })
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'command-a-plus-05-2026',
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
    const provider = new CohereProvider({
      fetch: fetchMock,
      baseUrl: 'https://cohere.test/compatibility/v1/'
    });

    await provider.chatCompletion({
      model: 'cohere/command-a-plus-05-2026',
      providerModel: 'command-a-plus-05-2026',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(fetchMock.mock.calls[0][0]).toBe('https://cohere.test/compatibility/v1/chat/completions');
  });

  it('throws a helpful error when the API key is missing', async () => {
    const provider = new CohereProvider({ fetch: vi.fn() });

    await expect(
      provider.chatCompletion({
        model: 'cohere/command-a-plus-05-2026',
        providerModel: 'command-a-plus-05-2026',
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('COHERE_API_KEY');
  });

  it('surfaces the bad-key 401 {id,message} envelope verbatim', async () => {
    // Live-pinned 2026-10-26 (no valid key on hand): a wrong key answers 401
    // with Cohere's own envelope on BOTH /models and /chat/completions —
    // the API key is masked mid-string upstream, so the body arrives
    // already redacted.
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            id: 'fe840fb4-e2c8-4e35-a0a5-b7d9fd140e5b',
            message:
              'Incorrect API key provided: ***********robe. You can find your API key at https://dashboard.cohere.com/api-keys.'
          }),
          { status: 401, headers: { 'content-type': 'application/json' } }
        )
    );
    const provider = new CohereProvider({ fetch: fetchMock });

    await expect(
      provider.chatCompletion({
        model: 'cohere/command-a-plus-05-2026',
        providerModel: 'command-a-plus-05-2026',
        credential: fixtureCredential,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow(
      'Cohere request failed (401): {"id":"fe840fb4-e2c8-4e35-a0a5-b7d9fd140e5b","message":"Incorrect API key provided: ***********robe. You can find your API key at https://dashboard.cohere.com/api-keys."}'
    );
  });

  it('surfaces upstream failures with status and body', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ message: 'trial key limit reached' }), { status: 429 })
    );
    const provider = new CohereProvider({ fetch: fetchMock });

    await expect(
      provider.chatCompletion({
        model: 'cohere/command-a-plus-05-2026',
        providerModel: 'command-a-plus-05-2026',
        credential: fixtureCredential,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('Cohere request failed (429)');
  });

  it('streams SSE chunks and defers usage to the trailing pre-DONE chunk', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl_cohere_s","model":"command-a-plus-05-2026","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_cohere_s","choices":[{"index":0,"delta":{"content":"Hello"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_cohere_s","choices":[{"index":0,"delta":{"content":" world"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_cohere_s","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
        // With stream_options.include_usage, usage may ride a trailing
        // choices-EMPTY chunk just before [DONE] (the OpenAI-compat shape).
        'data: {"id":"chatcmpl_cohere_s","choices":[],"usage":{"prompt_tokens":9,"completion_tokens":4}}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new CohereProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'cohere/command-a-plus-05-2026',
      providerModel: 'command-a-plus-05-2026',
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

  it('parses usage riding inline on the finish chunk (mistral-shape variant)', async () => {
    // The exact usage chunk Cohere's compat lane emits is unpinned until a
    // live key pass; the parser handles the mistral shape (usage inline on
    // the finish_reason chunk) the same as the trailing-chunk shape.
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl_cohere_s","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_cohere_s","choices":[{"index":0,"delta":{"content":"mia"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_cohere_s","choices":[{"index":0,"delta":{"content":"w stream ok"},"finish_reason":"stop"}],"usage":{"prompt_tokens":11,"total_tokens":16,"completion_tokens":5}}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new CohereProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'cohere/command-a-plus-05-2026',
      providerModel: 'command-a-plus-05-2026',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    const chunks = events.map((event) => event.data as Record<string, unknown>);
    expect(chunks.at(-1)?.choices).toEqual([{ index: 0, delta: {}, finish_reason: 'stop' }]);
    expect(chunks.at(-1)?.usage).toEqual({ prompt_tokens: 11, completion_tokens: 5 });
  });

  it('keeps the last usage when a surface reports it inline and trailing', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl_cohere_s","choices":[{"index":0,"delta":{"content":"Hi"},"finish_reason":null}],"usage":{"prompt_tokens":3,"completion_tokens":1}}\n\n',
        'data: {"id":"chatcmpl_cohere_s","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
        'data: {"id":"chatcmpl_cohere_s","choices":[],"usage":{"prompt_tokens":9,"completion_tokens":4}}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new CohereProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'cohere/command-a-plus-05-2026',
      providerModel: 'command-a-plus-05-2026',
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
        'data: {"id":"chatcmpl_cohere_s","choices":[{"index":0,"delta":{"content":"partial"},"finish_reason":null}]}\n\n'
      ])
    );
    const provider = new CohereProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'cohere/command-a-plus-05-2026',
      providerModel: 'command-a-plus-05-2026',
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
        'data: {"id":"chatcmpl_cohere_s","choices":[{"index":0,"delta":{"reasoning_content":"thinking"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_cohere_s","choices":[{"index":0,"delta":{"content":"Answer"},"finish_reason":null}]}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new CohereProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'cohere/command-a-reasoning-08-2025',
      providerModel: 'command-a-reasoning-08-2025',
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
        new Response(JSON.stringify({ message: 'bad model' }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
    );
    const provider = new CohereProvider({ fetch: fetchMock });

    await expect(
      collectStream(provider, {
        model: 'cohere/command-a-plus-05-2026',
        providerModel: 'command-a-plus-05-2026',
        credential: fixtureCredential,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('Cohere stream failed (200)');
  });

  it('lists models from the OpenAI-compatible endpoint', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          object: 'list',
          data: [
            { id: 'command-a-plus-05-2026', object: 'model' },
            { id: 'command-a-03-2025', object: 'model' },
            { id: '', object: 'model' }
          ]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    const provider = new CohereProvider({ fetch: fetchMock });

    const models = await provider.listModels({ credential: fixtureCredential });

    expect(models).toEqual(['command-a-plus-05-2026', 'command-a-03-2025']);
    expect(fetchMock.mock.calls[0][0]).toBe(`${COHERE_DEFAULT_BASE_URL}/models`);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)['authorization']).toBe(
      'Bearer cohere-fixture-key'
    );
  });

  it('returns an empty model list without a credential', async () => {
    const fetchMock = vi.fn();
    const provider = new CohereProvider({ fetch: fetchMock });

    expect(await provider.listModels({})).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('surfaces model-list failures with status and body', async () => {
    // Same live-pinned 401 envelope as the chat lane (probed 2026-10-26).
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ id: '25380f62-ba21-41d6-83e7-e905ed4e3723', message: 'no api key supplied' }), {
          status: 401
        })
    );
    const provider = new CohereProvider({ fetch: fetchMock });

    await expect(provider.listModels({ credential: fixtureCredential })).rejects.toThrow(
      'Cohere model list failed (401)'
    );
  });

  it('builds bearer headers from the credential', () => {
    expect(createCohereHeaders(fixtureCredential)).toEqual({
      authorization: 'Bearer cohere-fixture-key',
      'content-type': 'application/json'
    });
  });

  it('declares chat-surface tool support', () => {
    expect(new CohereProvider({ fetch: vi.fn() }).supportsTools).toBe(true);
  });

  it('forwards tools and tool_choice in the chat body, omitting both on tool_choice none', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new CohereProvider({ fetch: fetchMock });
    const toolChoice = { type: 'function' as const, function: { name: 'get_weather' } };

    await provider.chatCompletion({
      model: 'cohere/command-a-plus-05-2026',
      providerModel: 'command-a-plus-05-2026',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'What is the weather in SF?' }],
      tools: [fixtureTool],
      toolChoice
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.tools).toEqual([fixtureTool]);
    expect(body.tool_choice).toEqual(toolChoice);

    // toolChoice 'none' means "do not call tools" — both keys stay off.
    await provider.chatCompletion({
      model: 'cohere/command-a-plus-05-2026',
      providerModel: 'command-a-plus-05-2026',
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

  it('normalizes block-array content to joined text (mistral thinking-shape defense)', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            id: 'chatcmpl_cohere_think',
            model: 'command-a-reasoning-08-2025',
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: [
                    { type: 'thinking', thinking: [{ type: 'text', text: 'internal reasoning' }], closed: true },
                    { type: 'text', text: 'The answer is 42.' }
                  ]
                },
                finish_reason: 'stop'
              }
            ],
            usage: { prompt_tokens: 9, completion_tokens: 7 }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    );
    const provider = new CohereProvider({ fetch: fetchMock });

    const response = await provider.chatCompletion({
      model: 'cohere/command-a-reasoning-08-2025',
      providerModel: 'command-a-reasoning-08-2025',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'Reply with the single word: ok' }]
    });

    expect(response.content).toBe('The answer is 42.');
  });

  it('maps an indexed tool_calls response onto toolCalls + finishReason tool_calls', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            id: 'chatcmpl_cohere_tool',
            model: 'command-a-plus-05-2026',
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: '',
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_cohere_1',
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
    const provider = new CohereProvider({ fetch: fetchMock });

    const response = await provider.chatCompletion({
      model: 'cohere/command-a-plus-05-2026',
      providerModel: 'command-a-plus-05-2026',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'What is the weather in SF?' }]
    });

    expect(response.toolCalls).toEqual([
      {
        id: 'call_cohere_1',
        type: 'function',
        function: { name: 'get_weather', arguments: '{"city":"SF"}' }
      }
    ]);
    expect(response.finishReason).toBe('tool_calls');
  });

  it('maps an index-less tool_calls response (grok shape) onto toolCalls', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            id: 'chatcmpl_cohere_tool',
            model: 'command-a-plus-05-2026',
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      id: 'call_cohere_2',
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
    const provider = new CohereProvider({ fetch: fetchMock });

    const response = await provider.chatCompletion({
      model: 'cohere/command-a-plus-05-2026',
      providerModel: 'command-a-plus-05-2026',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'What is the weather in SF?' }]
    });

    expect(response.toolCalls).toEqual([
      {
        id: 'call_cohere_2',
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
        'data: {"id":"chatcmpl_cohere_s","model":"command-a-plus-05-2026","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n',
        `data: {"id":"chatcmpl_cohere_s","choices":[{"index":0,"delta":{"tool_calls":${fragment1}},"finish_reason":null}]}\n\n`,
        `data: {"id":"chatcmpl_cohere_s","choices":[{"index":0,"delta":{"tool_calls":${fragment2}},"finish_reason":null}]}\n\n`,
        `data: {"id":"chatcmpl_cohere_s","choices":[{"index":0,"delta":{"tool_calls":${fragment3}},"finish_reason":null}]}\n\n`,
        'data: {"id":"chatcmpl_cohere_s","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new CohereProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'cohere/command-a-plus-05-2026',
      providerModel: 'command-a-plus-05-2026',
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

  it('curates only post-2025-09-wave Command A family ids', () => {
    // The classic Generate API and pre-Command-A models died in the
    // 2025-09 deprecation wave — nothing older may appear here.
    expect(COHERE_CURATED_MODELS).toEqual([
      'command-a-plus-05-2026',
      'command-a-03-2025',
      'command-a-reasoning-08-2025'
    ]);
    for (const id of COHERE_CURATED_MODELS) {
      expect(id).toMatch(/^command-a(-plus|-reasoning)?-\d{2}-\d{4}$/);
    }
  });
});
