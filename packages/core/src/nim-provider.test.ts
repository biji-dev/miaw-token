import { afterEach, describe, expect, it, vi } from 'vitest';
import { NIM_DEFAULT_BASE_URL, NimProvider, createNimHeaders } from './nim-provider.js';

// Fixture values stay innocuous — inline real-looking key prefixes trip the
// commit-checker even though every value here is an obvious fake.
const fixtureCredential = {
  provider: 'nim',
  type: 'api-key' as const,
  value: 'nvidia-env-key-fixture'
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
      id: 'chatcmpl_nim_123',
      model: 'nvidia/nemotron-3-ultra-550b-a55b',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: 'Hello from Nemotron' },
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
  provider: NimProvider,
  request: Parameters<NimProvider['streamChatCompletion']>[0]
) {
  const events = [];
  for await (const event of provider.streamChatCompletion(request)) {
    events.push(event);
  }
  return events;
}

describe('NimProvider', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('posts chat completions with bearer auth against the NIM API', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new NimProvider({ fetch: fetchMock });

    const response = await provider.chatCompletion({
      model: 'nim/nvidia/nemotron-3-ultra-550b-a55b',
      providerModel: 'nvidia/nemotron-3-ultra-550b-a55b',
      credential: fixtureCredential,
      messages: [
        { role: 'system', content: 'You are helpful.' },
        { role: 'user', content: 'Say hello.' }
      ],
      temperature: 0.2,
      maxTokens: 256
    });

    expect(response).toEqual({
      id: 'chatcmpl_nim_123',
      model: 'nvidia/nemotron-3-ultra-550b-a55b',
      content: 'Hello from Nemotron',
      usage: { inputTokens: 11, outputTokens: 7 }
    });
    expect(fetchMock).toHaveBeenCalledWith(
      `${NIM_DEFAULT_BASE_URL}/chat/completions`,
      expect.objectContaining({
        method: 'POST',
        headers: {
          authorization: 'Bearer nvidia-env-key-fixture',
          'content-type': 'application/json'
        }
      })
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'nvidia/nemotron-3-ultra-550b-a55b',
      messages: [
        { role: 'system', content: 'You are helpful.' },
        { role: 'user', content: 'Say hello.' }
      ],
      temperature: 0.2,
      max_tokens: 256,
      stream: false
    });
  });

  it('maps reasoningEffort minimal to the thinking-off toggle in the non-stream body', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new NimProvider({ fetch: fetchMock });

    await provider.chatCompletion({
      model: 'nim/nvidia/nemotron-3-ultra-550b-a55b',
      providerModel: 'nvidia/nemotron-3-ultra-550b-a55b',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }],
      reasoningEffort: 'minimal'
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    // Live-verified 2026-10-04: {"thinking": false} disables Nemotron's
    // default-on upstream reasoning (~2.5x faster).
    expect(JSON.parse(String(init.body)).chat_template_kwargs).toEqual({ thinking: false });
  });

  it('maps reasoningEffort minimal to the thinking-off toggle in the stream body', async () => {
    const fetchMock = vi.fn(async () => sseResponse(['data: [DONE]\n\n']));
    const provider = new NimProvider({ fetch: fetchMock });

    await collectStream(provider, {
      model: 'nim/nvidia/nemotron-3-ultra-550b-a55b',
      providerModel: 'nvidia/nemotron-3-ultra-550b-a55b',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }],
      reasoningEffort: 'minimal'
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.stream).toBe(true);
    expect(body.chat_template_kwargs).toEqual({ thinking: false });
  });

  it('omits chat_template_kwargs for reasoningEffort high (non-stream)', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new NimProvider({ fetch: fetchMock });

    await provider.chatCompletion({
      model: 'nim/nvidia/nemotron-3-ultra-550b-a55b',
      providerModel: 'nvidia/nemotron-3-ultra-550b-a55b',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }],
      reasoningEffort: 'high'
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    // Default thinking-on is preserved — the key must not appear at all.
    expect(JSON.parse(String(init.body))).not.toHaveProperty('chat_template_kwargs');
  });

  it('omits chat_template_kwargs for reasoningEffort high (stream)', async () => {
    const fetchMock = vi.fn(async () => sseResponse(['data: [DONE]\n\n']));
    const provider = new NimProvider({ fetch: fetchMock });

    await collectStream(provider, {
      model: 'nim/nvidia/nemotron-3-ultra-550b-a55b',
      providerModel: 'nvidia/nemotron-3-ultra-550b-a55b',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }],
      reasoningEffort: 'high'
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.stream).toBe(true);
    expect(body).not.toHaveProperty('chat_template_kwargs');
  });

  it('omits chat_template_kwargs when reasoningEffort is absent (non-stream)', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new NimProvider({ fetch: fetchMock });

    await provider.chatCompletion({
      model: 'nim/nvidia/nemotron-3-ultra-550b-a55b',
      providerModel: 'nvidia/nemotron-3-ultra-550b-a55b',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).not.toHaveProperty('chat_template_kwargs');
  });

  it('omits chat_template_kwargs when reasoningEffort is absent (stream)', async () => {
    const fetchMock = vi.fn(async () => sseResponse(['data: [DONE]\n\n']));
    const provider = new NimProvider({ fetch: fetchMock });

    await collectStream(provider, {
      model: 'nim/nvidia/nemotron-3-ultra-550b-a55b',
      providerModel: 'nvidia/nemotron-3-ultra-550b-a55b',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.stream).toBe(true);
    expect(body).not.toHaveProperty('chat_template_kwargs');
  });

  it('lets an explicit base URL override the default', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new NimProvider({
      fetch: fetchMock,
      baseUrl: 'https://nim.test/api/v1/'
    });

    await provider.chatCompletion({
      model: 'nim/nvidia/nemotron-3-ultra-550b-a55b',
      providerModel: 'nvidia/nemotron-3-ultra-550b-a55b',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(fetchMock.mock.calls[0][0]).toBe('https://nim.test/api/v1/chat/completions');
  });

  it('throws a helpful error when the API key is missing', async () => {
    const provider = new NimProvider({ fetch: vi.fn() });

    await expect(
      provider.chatCompletion({
        model: 'nim/nvidia/nemotron-3-ultra-550b-a55b',
        providerModel: 'nvidia/nemotron-3-ultra-550b-a55b',
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('NVIDIA_API_KEY');
  });

  it('surfaces the problem+json bad-key 403 body verbatim', async () => {
    // Live-verified 2026-10-04: a wrong key answers 403 with a problem+json
    // envelope ({"status":403,"title":"Forbidden","detail":"Authorization
    // failed"}), not OpenAI's error object and not a 401.
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ status: 403, title: 'Forbidden', detail: 'Authorization failed' }), {
          status: 403,
          headers: { 'content-type': 'application/problem+json' }
        })
    );
    const provider = new NimProvider({ fetch: fetchMock });

    await expect(
      provider.chatCompletion({
        model: 'nim/nvidia/nemotron-3-ultra-550b-a55b',
        providerModel: 'nvidia/nemotron-3-ultra-550b-a55b',
        credential: fixtureCredential,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow(
      'Nim request failed (403): {"status":403,"title":"Forbidden","detail":"Authorization failed"}'
    );
  });

  it('surfaces the plain-text unknown-model 404 body verbatim', async () => {
    // Live-verified 2026-10-04: an unknown model id answers 404 with a
    // plain-text Go-router body, not a JSON error envelope.
    const fetchMock = vi.fn(async () => new Response('404 page not found', { status: 404 }));
    const provider = new NimProvider({ fetch: fetchMock });

    await expect(
      provider.chatCompletion({
        model: 'nim/nvidia/does-not-exist',
        providerModel: 'nvidia/does-not-exist',
        credential: fixtureCredential,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('Nim request failed (404): 404 page not found');
  });

  it('streams SSE chunks and defers usage to the trailing pre-DONE chunk', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl_nim_s","model":"nvidia/nemotron-3-ultra-550b-a55b","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_nim_s","choices":[{"index":0,"delta":{"content":"Hello"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_nim_s","choices":[{"index":0,"delta":{"content":" world"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_nim_s","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
        // With stream_options.include_usage, usage rides a trailing
        // choices-EMPTY chunk just before [DONE].
        'data: {"id":"chatcmpl_nim_s","choices":[],"usage":{"prompt_tokens":9,"completion_tokens":4}}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new NimProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'nim/nvidia/nemotron-3-ultra-550b-a55b',
      providerModel: 'nvidia/nemotron-3-ultra-550b-a55b',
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

  it('parses the live NIM shape: role rides the first reasoning delta, trailing usage, [DONE]', async () => {
    // Captured live 2026-10-04 on nvidia/nemotron-3-ultra-550b-a55b
    // (stream_options include_usage): reasoning is ON by default and the
    // first delta carries the role AND the first reasoning token together;
    // usage rides only the trailing choices-empty chunk; the stream ends
    // with [DONE].
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl-1d2a0203","object":"chat.completion.chunk","created":1791050942,"model":"nvidia/nemotron-3-ultra-550b-a55b","choices":[{"index":0,"delta":{"role":"assistant","reasoning_content":"The user"},"finish_reason":null,"logprobs":null}],"usage":null}\n\n',
        'data: {"id":"chatcmpl-1d2a0203","object":"chat.completion.chunk","created":1791050942,"model":"nvidia/nemotron-3-ultra-550b-a55b","choices":[{"index":0,"delta":{"reasoning_content":" wants a greeting."},"finish_reason":null,"logprobs":null}],"usage":null}\n\n',
        'data: {"id":"chatcmpl-1d2a0203","object":"chat.completion.chunk","created":1791050942,"model":"nvidia/nemotron-3-ultra-550b-a55b","choices":[{"index":0,"delta":{"content":"Hello!"},"finish_reason":null,"logprobs":null}],"usage":null}\n\n',
        'data: {"id":"chatcmpl-1d2a0203","object":"chat.completion.chunk","created":1791050942,"model":"nvidia/nemotron-3-ultra-550b-a55b","choices":[{"index":0,"delta":{"role":"assistant"},"finish_reason":"stop","logprobs":null}],"usage":null}\n\n',
        'data: {"id":"chatcmpl-1d2a0203","object":"chat.completion.chunk","created":1791050942,"model":"nvidia/nemotron-3-ultra-550b-a55b","choices":[],"usage":{"prompt_tokens":24,"completion_tokens":36,"total_tokens":60}}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new NimProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'nim/nvidia/nemotron-3-ultra-550b-a55b',
      providerModel: 'nvidia/nemotron-3-ultra-550b-a55b',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    const chunks = events.map((event) => event.data as Record<string, unknown>);
    // Synthetic role frame, two reasoning deltas, one content delta, then the
    // deferred closing chunk carrying the trailing usage + finish reason.
    expect(chunks[0].choices).toEqual([
      { index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }
    ]);
    expect(chunks[1].choices).toEqual([
      { index: 0, delta: { reasoning_content: 'The user' }, finish_reason: null }
    ]);
    expect(chunks[2].choices).toEqual([
      { index: 0, delta: { reasoning_content: ' wants a greeting.' }, finish_reason: null }
    ]);
    expect(chunks[3].choices).toEqual([
      { index: 0, delta: { content: 'Hello!' }, finish_reason: null }
    ]);
    expect(chunks.at(-1)?.choices).toEqual([{ index: 0, delta: {}, finish_reason: 'stop' }]);
    expect(chunks.at(-1)?.usage).toEqual({ prompt_tokens: 24, completion_tokens: 36 });
  });

  it('keeps the last usage when a surface reports it inline and trailing', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl_nim_s","choices":[{"index":0,"delta":{"content":"Hi"},"finish_reason":null}],"usage":{"prompt_tokens":3,"completion_tokens":1}}\n\n',
        'data: {"id":"chatcmpl_nim_s","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
        'data: {"id":"chatcmpl_nim_s","choices":[],"usage":{"prompt_tokens":9,"completion_tokens":4}}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new NimProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'nim/nvidia/nemotron-3-ultra-550b-a55b',
      providerModel: 'nvidia/nemotron-3-ultra-550b-a55b',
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
        'data: {"id":"chatcmpl_nim_s","choices":[{"index":0,"delta":{"content":"partial"},"finish_reason":null}]}\n\n'
      ])
    );
    const provider = new NimProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'nim/nvidia/nemotron-3-ultra-550b-a55b',
      providerModel: 'nvidia/nemotron-3-ultra-550b-a55b',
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
        new Response(JSON.stringify({ detail: 'bad model' }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
    );
    const provider = new NimProvider({ fetch: fetchMock });

    await expect(
      collectStream(provider, {
        model: 'nim/nvidia/nemotron-3-ultra-550b-a55b',
        providerModel: 'nvidia/nemotron-3-ultra-550b-a55b',
        credential: fixtureCredential,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('Nim stream failed (200)');
  });

  it('lists models from the OpenAI-compatible endpoint', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          object: 'list',
          data: [
            { id: 'nvidia/nemotron-3-ultra-550b-a55b', object: 'model' },
            { id: 'nvidia/llama-3.1-nemoguard-8b-content-safety', object: 'model' },
            { id: '', object: 'model' }
          ]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    const provider = new NimProvider({ fetch: fetchMock });

    const models = await provider.listModels({ credential: fixtureCredential });

    expect(models).toEqual([
      'nvidia/nemotron-3-ultra-550b-a55b',
      'nvidia/llama-3.1-nemoguard-8b-content-safety'
    ]);
    expect(fetchMock.mock.calls[0][0]).toBe(`${NIM_DEFAULT_BASE_URL}/models`);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)['authorization']).toBe(
      'Bearer nvidia-env-key-fixture'
    );
  });

  it('returns an empty model list without a credential', async () => {
    const fetchMock = vi.fn();
    const provider = new NimProvider({ fetch: fetchMock });

    expect(await provider.listModels({})).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('surfaces model-list failures with status and body', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ status: 403, detail: 'Authorization failed' }), {
          status: 403
        })
    );
    const provider = new NimProvider({ fetch: fetchMock });

    await expect(provider.listModels({ credential: fixtureCredential })).rejects.toThrow(
      'Nim model list failed (403)'
    );
  });

  it('builds bearer headers from the credential', () => {
    expect(createNimHeaders(fixtureCredential)).toEqual({
      authorization: 'Bearer nvidia-env-key-fixture',
      'content-type': 'application/json'
    });
  });

  it('declares chat-surface tool support', () => {
    expect(new NimProvider({ fetch: vi.fn() }).supportsTools).toBe(true);
  });

  it('forwards tools and tool_choice in the chat body, omitting both on tool_choice none', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new NimProvider({ fetch: fetchMock });
    const toolChoice = { type: 'function' as const, function: { name: 'get_weather' } };

    await provider.chatCompletion({
      model: 'nim/nvidia/nemotron-3-ultra-550b-a55b',
      providerModel: 'nvidia/nemotron-3-ultra-550b-a55b',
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
      model: 'nim/nvidia/nemotron-3-ultra-550b-a55b',
      providerModel: 'nvidia/nemotron-3-ultra-550b-a55b',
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
            id: 'chatcmpl_nim_tool',
            model: 'nvidia/nemotron-3-ultra-550b-a55b',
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
    const provider = new NimProvider({ fetch: fetchMock });

    const response = await provider.chatCompletion({
      model: 'nim/nvidia/nemotron-3-ultra-550b-a55b',
      providerModel: 'nvidia/nemotron-3-ultra-550b-a55b',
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
            id: 'chatcmpl_nim_tool',
            model: 'nvidia/nemotron-3-ultra-550b-a55b',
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
    const provider = new NimProvider({ fetch: fetchMock });

    const response = await provider.chatCompletion({
      model: 'nim/nvidia/nemotron-3-ultra-550b-a55b',
      providerModel: 'nvidia/nemotron-3-ultra-550b-a55b',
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
        'data: {"id":"chatcmpl_nim_s","model":"nvidia/nemotron-3-ultra-550b-a55b","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n',
        `data: {"id":"chatcmpl_nim_s","choices":[{"index":0,"delta":{"tool_calls":${fragment1}},"finish_reason":null}]}\n\n`,
        `data: {"id":"chatcmpl_nim_s","choices":[{"index":0,"delta":{"tool_calls":${fragment2}},"finish_reason":null}]}\n\n`,
        `data: {"id":"chatcmpl_nim_s","choices":[{"index":0,"delta":{"tool_calls":${fragment3}},"finish_reason":null}]}\n\n`,
        'data: {"id":"chatcmpl_nim_s","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new NimProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'nim/nvidia/nemotron-3-ultra-550b-a55b',
      providerModel: 'nvidia/nemotron-3-ultra-550b-a55b',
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
