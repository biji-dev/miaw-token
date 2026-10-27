import { afterEach, describe, expect, it, vi } from 'vitest';
import { InvalidRequestError, ProviderCredentialMissingError } from './errors.js';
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

describe('NimProvider imageGeneration', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // Live capture 2026-10-10 (the round's green flux.1-dev probes): the
  // envelope is a bare artifacts array — no created/usage fields of any
  // kind, exactly one artifact per call, base64 always raw JPEG. Overrides
  // shallow-merge at the top level.
  const fixtureB64 = Buffer.from('fixture-jpeg-bytes').toString('base64');

  function imageGenerationResponse(overrides?: Record<string, unknown>): Response {
    return new Response(
      JSON.stringify({
        artifacts: [{ base64: fixtureB64, finishReason: 'SUCCESS', seed: 3280846386 }],
        ...overrides
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }

  // Verbatim 422 fixture (live capture 2026-10-10): an off-ladder 1000×1000
  // trips FastAPI's per-side literal_error validator — one detail entry per
  // bad side, msg/ctx both carrying the 10-value ladder.
  const nim422Body = JSON.stringify({
    detail: [
      {
        type: 'literal_error',
        loc: ['body', 'height'],
        msg: 'Input should be 768, 832, 896, 960, 1024, 1088, 1152, 1216, 1280 or 1344',
        input: 1000,
        ctx: { expected: '768, 832, 896, 960, 1024, 1088, 1152, 1216, 1280 or 1344' }
      },
      {
        type: 'literal_error',
        loc: ['body', 'width'],
        msg: 'Input should be 768, 832, 896, 960, 1024, 1088, 1152, 1216, 1280 or 1344',
        input: 1000,
        ctx: { expected: '768, 832, 896, 960, 1024, 1088, 1152, 1216, 1280 or 1344' }
      }
    ]
  });

  const baseImageRequest = {
    model: 'flux.1-schnell',
    providerModel: 'flux.1-schnell',
    credential: { provider: 'nim', type: 'api-key' as const, value: 'nvapi-fixture' },
    prompt: 'a red cube on white background'
  };

  it('posts to the hosted-FLUX genai endpoint on ai.api.nvidia.com — never the chat baseUrl', async () => {
    // The image host is a CONSTANT (ai.api.nvidia.com); the chat host is
    // overridable via baseUrl. Constructing with an override proves images
    // never touch it.
    const fetchSpy = vi.fn(async () => imageGenerationResponse());
    const provider = new NimProvider({
      fetch: fetchSpy,
      now: () => 1_700_000_000_000,
      baseUrl: 'https://chat-override.test/v1'
    });

    const response = await provider.imageGeneration({ ...baseImageRequest, size: '1000x1000' });

    expect(fetchSpy.mock.calls[0][0]).toBe(
      'https://ai.api.nvidia.com/v1/genai/black-forest-labs/flux.1-schnell'
    );
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://ai.api.nvidia.com/v1/genai/black-forest-labs/flux.1-schnell',
      expect.objectContaining({
        method: 'POST',
        headers: {
          authorization: 'Bearer nvapi-fixture',
          accept: 'application/json',
          'content-type': 'application/json'
        }
      })
    );
    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    // Off-ladder 1000x1000 snaps to 1024x1024; steps is schnell's 4-step
    // provider constant; seed stays the server-random 0.
    expect(JSON.parse(String(init.body))).toEqual({
      prompt: 'a red cube on white background',
      width: 1024,
      height: 1024,
      seed: 0,
      steps: 4
    });
    // Upstream carries no created epoch — synthesized from the injected clock.
    expect(response).toEqual({ created: 1_700_000_000, data: [{ b64_json: fixtureB64 }] });
  });

  it('routes flux.1-dev to its own genai endpoint with the dev steps constant', async () => {
    const fetchSpy = vi.fn(async () => imageGenerationResponse());
    const provider = new NimProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    await provider.imageGeneration({ ...baseImageRequest, providerModel: 'flux.1-dev' });

    expect(fetchSpy.mock.calls[0][0]).toBe(
      'https://ai.api.nvidia.com/v1/genai/black-forest-labs/flux.1-dev'
    );
    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.steps).toBe(20);
    expect(body.seed).toBe(0);
  });

  it('sends the 1024×1024 upstream default explicitly when size is absent', async () => {
    const fetchSpy = vi.fn(async () => imageGenerationResponse());
    const provider = new NimProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    await provider.imageGeneration(baseImageRequest);

    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    // Live-pinned 2026-10-10: the size-less upstream lane returns the same
    // 1024×1024 but 5–60× slower (26s clean, 310s under concurrency vs ~4s),
    // so the default is sent EXPLICITLY to stay on the fast lane.
    expect(JSON.parse(String(init.body))).toEqual({
      prompt: 'a red cube on white background',
      width: 1024,
      height: 1024,
      seed: 0,
      steps: 4
    });
  });

  it.each([
    { size: '720x2000', width: 768, height: 1344 },
    { size: '920x920', width: 896, height: 896 },
    { size: '864x864', width: 896, height: 896 },
    { size: '1344x1344', width: 1344, height: 1344 },
    { size: '1000x1000', width: 1024, height: 1024 }
  ])('snaps size $size to ladder $width x $height', async ({ size, width, height }) => {
    // Each side snaps INDEPENDENTLY to the nearest of the 10-value ladder
    // (864 is equidistant 832/896 — the tie rounds UP, never undersizing).
    const fetchSpy = vi.fn(async () => imageGenerationResponse());
    const provider = new NimProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    await provider.imageGeneration({ ...baseImageRequest, size });

    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.width).toBe(width);
    expect(body.height).toBe(height);
  });

  it('rejects quality before any fetch — hosted FLUX exposes no quality knob', async () => {
    const fetchSpy = vi.fn();
    const provider = new NimProvider({ fetch: fetchSpy });

    const error = await provider
      .imageGeneration({ ...baseImageRequest, quality: 'high' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toBe(
      'Nim image generation does not support the "quality" parameter — hosted FLUX exposes no quality knob ' +
        '(steps and seed are provider constants). Express size as "WxH" — each side snaps to the nearest of ' +
        '768, 832, 896, 960, 1024, 1088, 1152, 1216, 1280, 1344 — see docs/NIM-GUIDE.md.'
    );
    expect(requestError.statusCode).toBe(400);
    expect(requestError.code).toBe('invalid_request');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects responseFormat url before any fetch — the upstream returns inline base64 only', async () => {
    const fetchSpy = vi.fn();
    const provider = new NimProvider({ fetch: fetchSpy });

    const error = await provider
      .imageGeneration({ ...baseImageRequest, responseFormat: 'url' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toBe(
      'Nim image generation does not support response_format "url" — the upstream returns inline base64 only ' +
        '(no URL is ever produced). The gateway default b64_json passes the bytes through — see docs/NIM-GUIDE.md.'
    );
    expect(requestError.statusCode).toBe(400);
    expect(requestError.code).toBe('invalid_request');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each(['1000', 'axb', '0x100'])('rejects malformed size %s before any fetch', async (size) => {
    const fetchSpy = vi.fn();
    const provider = new NimProvider({ fetch: fetchSpy });

    const error = await provider
      .imageGeneration({ ...baseImageRequest, size })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toBe(
      `Invalid size "${size}" for Nim image generation — expected "WxH" (e.g. "1024x1024"); ` +
        'the gateway snaps each side to the nearest of 768, 832, 896, 960, 1024, 1088, 1152, ' +
        '1216, 1280, 1344 (the upstream validator\'s ladder) — see docs/NIM-GUIDE.md.'
    );
    expect(requestError.statusCode).toBe(400);
    expect(requestError.code).toBe('invalid_request');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects an unknown providerModel before any fetch, naming both supported ids', async () => {
    const fetchSpy = vi.fn();
    const provider = new NimProvider({ fetch: fetchSpy });

    const error = await provider
      .imageGeneration({ ...baseImageRequest, providerModel: 'flux.1-pro' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toBe(
      'Unknown image model "flux.1-pro" for Nim image generation — ' +
        'supported: flux.1-schnell, flux.1-dev (hosted FLUX on ai.api.nvidia.com/v1/genai) — see docs/NIM-GUIDE.md.'
    );
    expect(requestError.statusCode).toBe(400);
    expect(requestError.code).toBe('invalid_request');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('throws the missing-credential error before any fetch for image generation', async () => {
    const fetchSpy = vi.fn();
    const provider = new NimProvider({ fetch: fetchSpy });

    const error = await provider
      .imageGeneration({ ...baseImageRequest, credential: undefined })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProviderCredentialMissingError);
    expect((error as Error).message).toContain('NVIDIA_API_KEY');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each([0, 5, 1.5])('rejects n %s before any fetch — sequential calls capped at 4', async (n) => {
    const fetchSpy = vi.fn();
    const provider = new NimProvider({ fetch: fetchSpy });

    const error = await provider
      .imageGeneration({ ...baseImageRequest, n })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toBe(
      `Invalid n ${n} for Nim image generation — hosted FLUX returns one image per call ` +
        '(~4s each on flux.1-dev); n is served by sequential calls capped at 4 — see docs/NIM-GUIDE.md.'
    );
    expect(requestError.statusCode).toBe(400);
    expect(requestError.code).toBe('invalid_request');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('issues exactly one upstream call for n 1 and for n omitted', async () => {
    const singleSpy = vi.fn(async () => imageGenerationResponse());
    const singleProvider = new NimProvider({ fetch: singleSpy, now: () => 1_700_000_000_000 });

    const single = await singleProvider.imageGeneration({ ...baseImageRequest, n: 1 });

    expect(singleSpy).toHaveBeenCalledTimes(1);
    expect(single.data).toEqual([{ b64_json: fixtureB64 }]);

    const omittedSpy = vi.fn(async () => imageGenerationResponse());
    const omittedProvider = new NimProvider({ fetch: omittedSpy, now: () => 1_700_000_000_000 });

    const omitted = await omittedProvider.imageGeneration(baseImageRequest);

    expect(omittedSpy).toHaveBeenCalledTimes(1);
    expect(omitted.data).toEqual([{ b64_json: fixtureB64 }]);
  });

  it('serves n 2 with two sequential calls carrying identical bodies', async () => {
    const fetchSpy = vi.fn(async () => imageGenerationResponse());
    const provider = new NimProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    const response = await provider.imageGeneration({ ...baseImageRequest, n: 2 });

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    const [, firstInit] = fetchSpy.mock.calls[0] as [string, RequestInit];
    const [, secondInit] = fetchSpy.mock.calls[1] as [string, RequestInit];
    // seed stays the constant 0 (= server-random) on every call, so each
    // item of the loop gets an independent image.
    expect(JSON.parse(String(secondInit.body))).toEqual(JSON.parse(String(firstInit.body)));
    expect(response).toEqual({
      created: 1_700_000_000,
      data: [{ b64_json: fixtureB64 }, { b64_json: fixtureB64 }]
    });
  });

  it('surfaces the FastAPI 422 off-ladder envelope with status and the ladder msg', async () => {
    // The gateway snaps sizes onto the ladder itself, so a live 422 means an
    // upstream disagreement (or a future ladder change) — the body rides the
    // error verbatim per the file's failed-(status)-with-body style.
    const fetchSpy = vi.fn(
      async () =>
        new Response(nim422Body, { status: 422, headers: { 'content-type': 'application/json' } })
    );
    const provider = new NimProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    const error = await provider.imageGeneration(baseImageRequest).catch((caught: unknown) => caught);

    expect((error as Error).message).toContain('Nim image generation failed (422)');
    expect((error as Error).message).toContain(
      'Input should be 768, 832, 896, 960, 1024, 1088, 1152, 1216, 1280 or 1344'
    );
  });

  it('surfaces the schnell 504 gateway timeout with status and empty body', async () => {
    // Live 2026-10-10: flux.1-schnell answered 504 with an EMPTY body 4/4
    // probes — the honest status prefix is all there is to surface.
    const fetchSpy = vi.fn(async () => new Response('', { status: 504 }));
    const provider = new NimProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    const error = await provider.imageGeneration(baseImageRequest).catch((caught: unknown) => caught);

    expect((error as Error).message).toContain('Nim image generation failed (504)');
  });

  it('names the surface and the undici cause when the fetch itself rejects', async () => {
    // Live-found 2026-10-10 on the 504ing schnell endpoint: node's 300s undici
    // headers timeout aborts just before the upstream's ~302s 504, so the
    // gateway sees a bare "fetch failed" rejection — unwrap the cause and
    // name the surface instead of surfacing it raw.
    const timeoutError = new Error('fetch failed');
    timeoutError.cause = new Error('Headers Timeout Error');
    const fetchSpy = vi.fn(async () => {
      throw timeoutError;
    });
    const provider = new NimProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    const error = await provider.imageGeneration(baseImageRequest).catch((caught: unknown) => caught);

    expect((error as Error).message).toBe(
      'Nim image generation request failed: fetch failed (Headers Timeout Error)'
    );
  });

  it('rejects a 200 response with a non-JSON body', async () => {
    const fetchSpy = vi.fn(async () => new Response('upstream text', { status: 200 }));
    const provider = new NimProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    const error = await provider.imageGeneration(baseImageRequest).catch((caught: unknown) => caught);

    expect((error as Error).message).toBe(
      'Nim image generation returned a non-JSON body: upstream text'
    );
  });

  it('rejects a 200 artifact missing base64', async () => {
    const fetchSpy = vi.fn(
      async () => imageGenerationResponse({ artifacts: [{ finishReason: 'SUCCESS', seed: 1 }] })
    );
    const provider = new NimProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    const error = await provider.imageGeneration(baseImageRequest).catch((caught: unknown) => caught);

    expect((error as Error).message).toBe(
      'Nim image generation response missing artifacts[0].base64: ' +
        '{"artifacts":[{"finishReason":"SUCCESS","seed":1}]}'
    );
  });

  it('refuses a CONTENT_FILTERED artifact even when base64 bytes are present', async () => {
    const fetchSpy = vi.fn(
      async () =>
        imageGenerationResponse({
          artifacts: [{ base64: fixtureB64, finishReason: 'CONTENT_FILTERED' }]
        })
    );
    const provider = new NimProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    const error = await provider.imageGeneration(baseImageRequest).catch((caught: unknown) => caught);

    // A filtered artifact never ships as an image — the only item failed, so
    // the recorded error throws and no data escapes.
    expect((error as Error).message).toBe(
      'Nim image generation artifact did not finish successfully (finishReason CONTENT_FILTERED)'
    );
  });

  it('keeps the first success when a later n-loop call fails — never padded', async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(imageGenerationResponse())
      .mockResolvedValueOnce(new Response('upstream exploded', { status: 500 }));
    const provider = new NimProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    const response = await provider.imageGeneration({ ...baseImageRequest, n: 2 });

    // Partial-result contract: earlier successes are kept, failures are
    // recorded, data is NEVER padded to n.
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(response.data).toEqual([{ b64_json: fixtureB64 }]);
  });

  it('throws the recorded upstream error when every n-loop call fails', async () => {
    const fetchSpy = vi.fn(
      async () =>
        new Response(nim422Body, { status: 422, headers: { 'content-type': 'application/json' } })
    );
    const provider = new NimProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    const error = await provider
      .imageGeneration({ ...baseImageRequest, n: 2 })
      .catch((caught: unknown) => caught);

    // Nothing succeeded → the recorded (last) upstream error throws.
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect((error as Error).message).toContain('Nim image generation failed (422)');
    expect((error as Error).message).toContain(
      'Input should be 768, 832, 896, 960, 1024, 1088, 1152, 1216, 1280 or 1344'
    );
  });
});

// --- Audio input on the chat lane (audio roadmap Part C, C-2) ---------------
// The nim dialect: the whole audio part RE-TYPES to audio_url with a data-URL
// — OpenAI input_audio is silently dropped upstream (spec #12), so the
// verbatim shape must never reach the nim wire.
describe('NimProvider audio-input chat (Part C)', () => {
  const OMNI_ID = 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning';
  const fixtureRequest = (content: unknown) => ({
    model: `nim/${OMNI_ID}`,
    providerModel: OMNI_ID,
    credential: fixtureCredential,
    messages: [{ role: 'user' as const, content: content as never }]
  });

  it('declares supportsAudioInput and re-types audio parts to the audio_url data-URL dialect (sync)', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          id: 'chatcmpl_omni_1',
          model: OMNI_ID,
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: 'The secret phrase is marigold 72.' },
              finish_reason: 'stop'
            }
          ],
          usage: { prompt_tokens: 30, completion_tokens: 20 }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    const provider = new NimProvider({ fetch: fetchMock });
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
      { type: 'audio_url', audio_url: { url: 'data:audio/wav;base64,AAEC' } }
    ]);
    // The silently-dropped shape never rides the nim wire.
    expect(JSON.stringify(body.messages)).not.toContain('input_audio');
    expect(result.usage).toEqual({ inputTokens: 30, outputTokens: 20 });
  });

  it('forwards the same dialect on the stream lane (PC-8: audio in, text out)', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"v1","object":"chat.completion.chunk","created":1,"model":"' + OMNI_ID + '","choices":[{"index":0,"delta":{"role":"assistant","reasoning_content":"hmm"},"finish_reason":null}]}\n\n',
        'data: {"id":"v1","object":"chat.completion.chunk","created":1,"model":"' + OMNI_ID + '","choices":[{"index":0,"delta":{"content":"marigold 72"},"finish_reason":"stop"}]}\n\n',
        'data: {"id":"v1","object":"chat.completion.chunk","created":1,"model":"' + OMNI_ID + '","choices":[{"index":0,"delta":{},"finish_reason":null}],"usage":{"prompt_tokens":9,"completion_tokens":2,"prompt_tokens_details":{"audio_tokens":41}}}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new NimProvider({ fetch: fetchMock });

    const events = await collectStream(
      provider,
      fixtureRequest([{ type: 'audio', data: 'AAEC', format: 'mp3' }])
    );

    const body = JSON.parse((fetchMock.mock.calls[0]?.[1] as { body: string }).body);
    expect(body.messages[0].content).toEqual([
      { type: 'audio_url', audio_url: { url: 'data:audio/mpeg;base64,AAEC' } }
    ]);
    // The meter passes through when upstream sends the detail block (PC-10).
    const closing = events.at(-1)?.data as { usage?: Record<string, unknown> };
    expect(closing.usage).toEqual({
      prompt_tokens: 9,
      completion_tokens: 2,
      prompt_tokens_details: { audio_tokens: 41 }
    });
  });

  it('leaves plain-string message traffic byte-identical (back-compat)', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new NimProvider({ fetch: fetchMock });

    await provider.chatCompletion(fixtureRequest('hello'));

    const body = JSON.parse((fetchMock.mock.calls[0]?.[1] as { body: string }).body);
    expect(body.messages).toEqual([{ role: 'user', content: 'hello' }]);
  });
});
