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

  it('declares chat-surface tool support', () => {
    expect(new MistralProvider({ fetch: vi.fn() }).supportsTools).toBe(true);
  });

  it('forwards tools and tool_choice in the chat body, omitting both on tool_choice none', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new MistralProvider({ fetch: fetchMock });
    const toolChoice = { type: 'function' as const, function: { name: 'get_weather' } };

    await provider.chatCompletion({
      model: 'mistral/mistral-large-4',
      providerModel: 'mistral-large-4',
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
      model: 'mistral/mistral-large-4',
      providerModel: 'mistral-large-4',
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

  it('normalizes thinking-block array content to joined text (live 2026-10-08 round-trip defect)', async () => {
    // Live shape captured 2026-10-08 on mistral-large-4 (thinking by default):
    // message.content arrives as an ARRAY of blocks. A raw array would break
    // every string-typed consumer — clients round-tripping the gateway's own
    // response hit Fastify's content:string validation, and the /v1/messages
    // translation stringifies it to "[object Object]".
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            id: 'chatcmpl_mistral_think',
            model: 'mistral-medium-3.5',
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
    const provider = new MistralProvider({ fetch: fetchMock });

    const response = await provider.chatCompletion({
      model: 'mistral/mistral-medium-3.5',
      providerModel: 'mistral-medium-3.5',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'Reply with the single word: ok' }]
    });

    expect(response.content).toBe('The answer is 42.');
  });

  it('maps a mistral-shape tool_calls response (extra index field) onto toolCalls + finishReason tool_calls', async () => {
    // Live shape captured 2026-10-08 on mistral-large-4: tool_calls items
    // carry an extra `index` field. The shared helper drops it.
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            id: 'chatcmpl_mistral_tool',
            model: 'mistral-large-4',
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
    const provider = new MistralProvider({ fetch: fetchMock });

    const response = await provider.chatCompletion({
      model: 'mistral/mistral-large-4',
      providerModel: 'mistral-large-4',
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
            id: 'chatcmpl_mistral_tool',
            model: 'mistral-large-4',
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
    const provider = new MistralProvider({ fetch: fetchMock });

    const response = await provider.chatCompletion({
      model: 'mistral/mistral-large-4',
      providerModel: 'mistral-large-4',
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
        'data: {"id":"chatcmpl_mistral_s","model":"mistral-large-4","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n',
        `data: {"id":"chatcmpl_mistral_s","choices":[{"index":0,"delta":{"tool_calls":${fragment1}},"finish_reason":null}]}\n\n`,
        `data: {"id":"chatcmpl_mistral_s","choices":[{"index":0,"delta":{"tool_calls":${fragment2}},"finish_reason":null}]}\n\n`,
        `data: {"id":"chatcmpl_mistral_s","choices":[{"index":0,"delta":{"tool_calls":${fragment3}},"finish_reason":null}]}\n\n`,
        'data: {"id":"chatcmpl_mistral_s","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new MistralProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'mistral/mistral-large-4',
      providerModel: 'mistral-large-4',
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
