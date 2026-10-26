import { afterEach, describe, expect, it, vi } from 'vitest';
import { InvalidRequestError, ProviderCredentialMissingError } from './errors.js';
import { GROK_DEFAULT_BASE_URL, GrokProvider, createGrokHeaders } from './grok-provider.js';

// Fixture values stay innocuous — inline real-looking key prefixes trip the
// commit-checker even though every value here is an obvious fake.
const fixtureCredential = {
  provider: 'grok',
  type: 'api-key' as const,
  value: 'grok-fixture-key'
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
      id: 'chatcmpl_xai_123',
      model: 'grok-4.7',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: 'Hello from Grok' },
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
  provider: GrokProvider,
  request: Parameters<GrokProvider['streamChatCompletion']>[0]
) {
  const events = [];
  for await (const event of provider.streamChatCompletion(request)) {
    events.push(event);
  }
  return events;
}

describe('GrokProvider', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('posts chat completions with bearer auth against the xAI API', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new GrokProvider({ fetch: fetchMock });

    const response = await provider.chatCompletion({
      model: 'grok/grok-4.7',
      providerModel: 'grok-4.7',
      credential: fixtureCredential,
      messages: [
        { role: 'system', content: 'You are helpful.' },
        { role: 'user', content: 'Say hello.' }
      ],
      temperature: 0.2,
      maxTokens: 256
    });

    expect(response).toEqual({
      id: 'chatcmpl_xai_123',
      model: 'grok-4.7',
      content: 'Hello from Grok',
      usage: { inputTokens: 11, outputTokens: 7 }
    });
    expect(fetchMock).toHaveBeenCalledWith(
      `${GROK_DEFAULT_BASE_URL}/chat/completions`,
      expect.objectContaining({
        method: 'POST',
        headers: {
          authorization: 'Bearer grok-fixture-key',
          'content-type': 'application/json'
        }
      })
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'grok-4.7',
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
    const provider = new GrokProvider({
      fetch: fetchMock,
      baseUrl: 'https://xai.test/api/v1/'
    });

    await provider.chatCompletion({
      model: 'grok/grok-4.7',
      providerModel: 'grok-4.7',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(fetchMock.mock.calls[0][0]).toBe('https://xai.test/api/v1/chat/completions');
  });

  it('throws a helpful error when the API key is missing', async () => {
    const provider = new GrokProvider({ fetch: vi.fn() });

    await expect(
      provider.chatCompletion({
        model: 'grok/grok-4.7',
        providerModel: 'grok-4.7',
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('XAI_API_KEY');
  });

  it('surfaces upstream failures with status and body', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: 'Insufficient balance' }), { status: 402 })
    );
    const provider = new GrokProvider({ fetch: fetchMock });

    await expect(
      provider.chatCompletion({
        model: 'grok/grok-4.7',
        providerModel: 'grok-4.7',
        credential: fixtureCredential,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('Grok request failed (402)');
  });

  it('streams SSE chunks and defers usage to the trailing pre-DONE chunk', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl_xai_s","model":"grok-4.7","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_xai_s","choices":[{"index":0,"delta":{"content":"Hello"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_xai_s","choices":[{"index":0,"delta":{"content":" world"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_xai_s","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
        // Live-verified 2026-10-01: with stream_options.include_usage, xAI
        // sends usage on a trailing choices-EMPTY chunk just before [DONE].
        'data: {"id":"chatcmpl_xai_s","choices":[],"usage":{"prompt_tokens":9,"completion_tokens":4}}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new GrokProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'grok/grok-4.7',
      providerModel: 'grok-4.7',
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
        'data: {"id":"chatcmpl_xai_s","choices":[{"index":0,"delta":{"reasoning_content":"thinking"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_xai_s","choices":[{"index":0,"delta":{"content":"Answer"},"finish_reason":null}]}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new GrokProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'grok/grok-4.7',
      providerModel: 'grok-4.7',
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
        'data: {"id":"chatcmpl_xai_s","choices":[{"index":0,"delta":{"content":"partial"},"finish_reason":null}]}\n\n'
      ])
    );
    const provider = new GrokProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'grok/grok-4.7',
      providerModel: 'grok-4.7',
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
    const provider = new GrokProvider({ fetch: fetchMock });

    await expect(
      collectStream(provider, {
        model: 'grok/grok-4.7',
        providerModel: 'grok-4.7',
        credential: fixtureCredential,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('Grok stream failed (200)');
  });

  it('lists models from the OpenAI-compatible endpoint', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          object: 'list',
          data: [
            { id: 'grok-4.7', object: 'model' },
            { id: 'grok-4.6', object: 'model' },
            { id: '', object: 'model' }
          ]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    const provider = new GrokProvider({ fetch: fetchMock });

    const models = await provider.listModels({ credential: fixtureCredential });

    expect(models).toEqual(['grok-4.7', 'grok-4.6']);
    expect(fetchMock.mock.calls[0][0]).toBe(`${GROK_DEFAULT_BASE_URL}/models`);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)['authorization']).toBe(
      'Bearer grok-fixture-key'
    );
  });

  it('returns an empty model list without a credential', async () => {
    const fetchMock = vi.fn();
    const provider = new GrokProvider({ fetch: fetchMock });

    expect(await provider.listModels({})).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('surfaces model-list failures with status and body', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: 'No auth credentials found' }), { status: 401 })
    );
    const provider = new GrokProvider({ fetch: fetchMock });

    await expect(provider.listModels({ credential: fixtureCredential })).rejects.toThrow(
      'Grok model list failed (401)'
    );
  });

  it('builds bearer headers from the credential', () => {
    expect(createGrokHeaders(fixtureCredential)).toEqual({
      authorization: 'Bearer grok-fixture-key',
      'content-type': 'application/json'
    });
  });

  it('declares chat-surface tool support', () => {
    expect(new GrokProvider({ fetch: vi.fn() }).supportsTools).toBe(true);
  });

  it('forwards tools and tool_choice in the chat body, omitting both on tool_choice none', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new GrokProvider({ fetch: fetchMock });
    const toolChoice = { type: 'function' as const, function: { name: 'get_weather' } };

    await provider.chatCompletion({
      model: 'grok/grok-4.7',
      providerModel: 'grok-4.7',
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
      model: 'grok/grok-4.7',
      providerModel: 'grok-4.7',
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
            id: 'chatcmpl_xai_tool',
            model: 'grok-4.7',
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
    const provider = new GrokProvider({ fetch: fetchMock });

    const response = await provider.chatCompletion({
      model: 'grok/grok-4.7',
      providerModel: 'grok-4.7',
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
    // id/function/type with NO index.
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            id: 'chatcmpl_xai_tool',
            model: 'grok-4.7',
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
    const provider = new GrokProvider({ fetch: fetchMock });

    const response = await provider.chatCompletion({
      model: 'grok/grok-4.7',
      providerModel: 'grok-4.7',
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
        'data: {"id":"chatcmpl_xai_s","model":"grok-4.7","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n',
        `data: {"id":"chatcmpl_xai_s","choices":[{"index":0,"delta":{"tool_calls":${fragment1}},"finish_reason":null}]}\n\n`,
        `data: {"id":"chatcmpl_xai_s","choices":[{"index":0,"delta":{"tool_calls":${fragment2}},"finish_reason":null}]}\n\n`,
        `data: {"id":"chatcmpl_xai_s","choices":[{"index":0,"delta":{"tool_calls":${fragment3}},"finish_reason":null}]}\n\n`,
        'data: {"id":"chatcmpl_xai_s","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new GrokProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'grok/grok-4.7',
      providerModel: 'grok-4.7',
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

  describe('imageGeneration', () => {
    function createMinimalImageResponse(): Response {
      return new Response(JSON.stringify({ created: 1759978000, data: [{ b64_json: 'aGVsbG8=' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }

    it('generates images via /images/generations, dropping mime_type and usage', async () => {
      // Docs shape: b64_json items also carry mime_type — no gateway field for
      // it, so it is dropped; usage (cost_in_usd_ticks) has no mapping either.
      const fetchMock = vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              created: 1759978000,
              data: [{ b64_json: 'aGVsbG8=', mime_type: 'image/jpeg' }]
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
      );
      const provider = new GrokProvider({ fetch: fetchMock });

      const response = await provider.imageGeneration({
        model: 'grok/grok-imagine-image-2.0',
        providerModel: 'grok-imagine-image-2.0',
        credential: fixtureCredential,
        prompt: 'a watercolor cat astronaut',
        responseFormat: 'b64_json'
      });

      expect(response).toEqual({ created: 1759978000, data: [{ b64_json: 'aGVsbG8=' }] });
      expect(response.data[0]).not.toHaveProperty('mime_type');
      expect(response.data[0]).not.toHaveProperty('revised_prompt');
      expect(response).not.toHaveProperty('usage');

      expect(fetchMock).toHaveBeenCalledWith(
        `${GROK_DEFAULT_BASE_URL}/images/generations`,
        expect.objectContaining({
          method: 'POST',
          headers: {
            authorization: 'Bearer grok-fixture-key',
            'content-type': 'application/json'
          }
        })
      );
      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      const requestBody = JSON.parse(String(init.body));
      expect(requestBody).toEqual({
        model: 'grok-imagine-image-2.0',
        prompt: 'a watercolor cat astronaut',
        response_format: 'b64_json'
      });
      for (const key of ['n', 'aspect_ratio', 'resolution', 'size', 'quality', 'output_format']) {
        expect(requestBody).not.toHaveProperty(key);
      }
    });

    it('sends no response_format key when responseFormat is omitted', async () => {
      const fetchMock = vi.fn(async () => createMinimalImageResponse());
      const provider = new GrokProvider({ fetch: fetchMock });

      await provider.imageGeneration({
        model: 'grok/grok-imagine-image-2.0',
        providerModel: 'grok-imagine-image-2.0',
        credential: fixtureCredential,
        prompt: 'a watercolor cat astronaut'
      });

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(JSON.parse(String(init.body))).not.toHaveProperty('response_format');
    });

    it('passes response_format url through and maps url items verbatim', async () => {
      // Unlike OpenRouter, xAI serves url mode natively — no local rejection.
      const fetchMock = vi.fn(
        async () =>
          new Response(
            JSON.stringify({ data: [{ url: 'https://assets.x.ai/img_abc.jpeg', mime_type: 'image/jpeg' }] }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
      );
      const provider = new GrokProvider({ fetch: fetchMock });

      const response = await provider.imageGeneration({
        model: 'grok/grok-imagine-image-2.0',
        providerModel: 'grok-imagine-image-2.0',
        credential: fixtureCredential,
        prompt: 'a watercolor cat astronaut',
        responseFormat: 'url'
      });

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(JSON.parse(String(init.body)).response_format).toBe('url');
      expect(response.data[0]).toEqual({ url: 'https://assets.x.ai/img_abc.jpeg' });
    });

    it('synthesizes created from the injected clock when upstream omits it', async () => {
      const fetchMock = vi.fn(
        async () =>
          new Response(JSON.stringify({ data: [{ b64_json: 'aGVsbG8=' }] }), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          })
      );
      const provider = new GrokProvider({ fetch: fetchMock, now: () => 1_700_000_000_000 });

      const response = await provider.imageGeneration({
        model: 'grok/grok-imagine-image-2.0',
        providerModel: 'grok-imagine-image-2.0',
        credential: fixtureCredential,
        prompt: 'a watercolor cat astronaut'
      });

      expect(response.created).toBe(1_700_000_000);
    });

    it('maps revised_prompt through when upstream sends one', async () => {
      const fetchMock = vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              data: [{ b64_json: 'aGVsbG8=', revised_prompt: 'a cat astronaut in watercolors' }]
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
      );
      const provider = new GrokProvider({ fetch: fetchMock });

      const response = await provider.imageGeneration({
        model: 'grok/grok-imagine-image-2.0',
        providerModel: 'grok-imagine-image-2.0',
        credential: fixtureCredential,
        prompt: 'a watercolor cat astronaut'
      });

      expect(response.data[0]).toEqual({
        b64_json: 'aGVsbG8=',
        revised_prompt: 'a cat astronaut in watercolors'
      });
    });

    // Gateway size "WxH" snaps to the nearest xAI aspect_ratio in log space;
    // resolution follows the long edge (>=2048 → 2k, >=1500 → 1.5k, else 1k).
    it.each([
      ['1024x1024', '1:1', '1k'],
      ['1536x1024', '3:2', '1.5k'],
      ['1024x1536', '2:3', '1.5k'],
      ['1920x1080', '16:9', '1.5k'],
      ['1080x1920', '9:16', '1.5k'],
      ['2048x2048', '1:1', '2k'],
      // 2.37:1 snaps past 20:9 to 21:9 in log space.
      ['2560x1080', '21:9', '2k'],
      ['1024x512', '2:1', '1k'],
      ['512x1024', '1:2', '1k'],
      // Resolution boundaries: 1500 is the 1.5k floor, 2047 just misses 2k.
      ['1500x750', '2:1', '1.5k'],
      ['2047x1024', '2:1', '1.5k']
    ])('translates size %s to aspect_ratio %s and resolution %s', async (size, aspectRatio, resolution) => {
      const fetchMock = vi.fn(async () => createMinimalImageResponse());
      const provider = new GrokProvider({ fetch: fetchMock });

      await provider.imageGeneration({
        model: 'grok/grok-imagine-image-2.0',
        providerModel: 'grok-imagine-image-2.0',
        credential: fixtureCredential,
        prompt: 'a watercolor cat astronaut',
        size
      });

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      const body = JSON.parse(String(init.body));
      expect(body.aspect_ratio).toBe(aspectRatio);
      expect(body.resolution).toBe(resolution);
      expect(body).not.toHaveProperty('size');
    });

    it('forwards n alongside the translated size params', async () => {
      const fetchMock = vi.fn(async () => createMinimalImageResponse());
      const provider = new GrokProvider({ fetch: fetchMock });

      await provider.imageGeneration({
        model: 'grok/grok-imagine-image-2.0',
        providerModel: 'grok-imagine-image-2.0',
        credential: fixtureCredential,
        prompt: 'a watercolor cat astronaut',
        n: 3,
        size: '1024x1024'
      });

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      const body = JSON.parse(String(init.body));
      expect(body.n).toBe(3);
      expect(body.aspect_ratio).toBe('1:1');
      expect(body.resolution).toBe('1k');
    });

    it('maps a short data array verbatim when n exceeds returned images', async () => {
      const fetchMock = vi.fn(async () => createMinimalImageResponse());
      const provider = new GrokProvider({ fetch: fetchMock });

      const response = await provider.imageGeneration({
        model: 'grok/grok-imagine-image-2.0',
        providerModel: 'grok-imagine-image-2.0',
        credential: fixtureCredential,
        prompt: 'a watercolor cat astronaut',
        n: 2
      });

      expect(response.data).toHaveLength(1);
    });

    it('rejects quality before any fetch — xAI has no quality knob', async () => {
      const fetchMock = vi.fn();
      const provider = new GrokProvider({ fetch: fetchMock });

      const error = await provider
        .imageGeneration({
          model: 'grok/grok-imagine-image-2.0',
          providerModel: 'grok-imagine-image-2.0',
          credential: fixtureCredential,
          prompt: 'a watercolor cat astronaut',
          quality: 'high'
        })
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
      const provider = new GrokProvider({ fetch: fetchMock });

      const error = await provider
        .imageGeneration({
          model: 'grok/grok-imagine-image-2.0',
          providerModel: 'grok-imagine-image-2.0',
          credential: fixtureCredential,
          prompt: 'a watercolor cat astronaut',
          size
        })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(InvalidRequestError);
      const requestError = error as InvalidRequestError;
      expect(requestError.message).toContain('Invalid size');
      expect(requestError.message).toContain('WxH');
      expect(requestError.statusCode).toBe(400);
      expect(requestError.code).toBe('invalid_request');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('passes an upstream failure through with status and body', async () => {
      const fetchMock = vi.fn(
        async () =>
          new Response(JSON.stringify({ error: { message: 'Model grok-bogus not found' } }), {
            status: 404,
            headers: { 'content-type': 'application/json' }
          })
      );
      const provider = new GrokProvider({ fetch: fetchMock });

      const error = await provider
        .imageGeneration({
          model: 'grok/grok-imagine-image-2.0',
          providerModel: 'grok-imagine-image-2.0',
          credential: fixtureCredential,
          prompt: 'a watercolor cat astronaut'
        })
        .catch((caught: unknown) => caught);

      expect((error as Error).message).toContain('Grok image generation failed (404)');
      expect((error as Error).message).toContain('Model grok-bogus not found');
    });

    it('throws the missing-credential error before any fetch for image generation', async () => {
      const fetchMock = vi.fn();
      const provider = new GrokProvider({ fetch: fetchMock });

      const error = await provider
        .imageGeneration({
          model: 'grok/grok-imagine-image-2.0',
          providerModel: 'grok-imagine-image-2.0',
          prompt: 'a watercolor cat astronaut'
        })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ProviderCredentialMissingError);
      expect((error as Error).message).toContain('XAI_API_KEY');
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('imageEdit', () => {
    type ImageEditRequest = Parameters<GrokProvider['imageEdit']>[0];

    const PNG_B64 = 'iVBORw0KGgo=';
    const JPEG_B64 = '/9j/4AAQSkZJRg=';
    const GIF_B64 = 'R0lGODlhAQABAIAAAAAAAP///yH5BAE=';
    const WEBP_B64 = 'UklGRhIAAABXRUJQVlA4';

    function createEditResponse(
      body: unknown = { created: 1759978000, data: [{ b64_json: 'aGVsbG8=', mime_type: 'image/jpeg' }] }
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
        model: 'grok/grok-imagine-image-2.0',
        providerModel: 'grok-imagine-image-2.0',
        credential: fixtureCredential,
        prompt: 'add a tiny hat to <IMAGE_0>',
        image,
        ...extra
      };
    }

    it('edits via /images/edits, wrapping bare base64 as a sniffed PNG data URL', async () => {
      const fetchMock = vi.fn(async () => createEditResponse());
      const provider = new GrokProvider({ fetch: fetchMock });

      const response = await provider.imageEdit(
        createEditRequest(PNG_B64, { responseFormat: 'b64_json' })
      );

      expect(response).toEqual({ created: 1759978000, data: [{ b64_json: 'aGVsbG8=' }] });
      expect(response.data[0]).not.toHaveProperty('mime_type');
      expect(response.data[0]).not.toHaveProperty('revised_prompt');

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledWith(
        `${GROK_DEFAULT_BASE_URL}/images/edits`,
        expect.objectContaining({
          method: 'POST',
          headers: {
            authorization: 'Bearer grok-fixture-key',
            'content-type': 'application/json'
          }
        })
      );
      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      const body = JSON.parse(String(init.body));
      expect(body).toEqual({
        model: 'grok-imagine-image-2.0',
        prompt: 'add a tiny hat to <IMAGE_0>',
        image: { url: 'data:image/png;base64,iVBORw0KGgo=', type: 'image_url' },
        response_format: 'b64_json'
      });
      for (const key of ['images', 'n', 'aspect_ratio', 'resolution', 'size', 'mask', 'quality', 'output_format']) {
        expect(body).not.toHaveProperty(key);
      }
    });

    it.each([
      ['JPEG', JPEG_B64, 'data:image/jpeg;base64,/9j/4AAQSkZJRg='],
      ['GIF', GIF_B64, 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAE='],
      ['WebP', WEBP_B64, 'data:image/webp;base64,UklGRhIAAABXRUJQVlA4'],
      ['unknown-magic', 'notamagic', 'data:image/png;base64,notamagic']
    ])('sniffs %s base64 references into an ImageUrl object', async (_format, reference, wrapped) => {
      const fetchMock = vi.fn(async () => createEditResponse());
      const provider = new GrokProvider({ fetch: fetchMock });

      await provider.imageEdit(createEditRequest(reference));

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(JSON.parse(String(init.body)).image).toEqual({ url: wrapped, type: 'image_url' });
    });

    it('passes data URLs through without re-wrapping', async () => {
      const fetchMock = vi.fn(async () => createEditResponse());
      const provider = new GrokProvider({ fetch: fetchMock });

      await provider.imageEdit(createEditRequest('data:image/webp;base64,AAAA'));

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(JSON.parse(String(init.body)).image).toEqual({
        url: 'data:image/webp;base64,AAAA',
        type: 'image_url'
      });
    });

    it('passes public http(s) URLs through verbatim', async () => {
      const fetchMock = vi.fn(async () => createEditResponse());
      const provider = new GrokProvider({ fetch: fetchMock });

      await provider.imageEdit(createEditRequest('https://imgen.x.ai/probe.jpeg'));

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(JSON.parse(String(init.body)).image).toEqual({
        url: 'https://imgen.x.ai/probe.jpeg',
        type: 'image_url'
      });
    });

    it('maps a multi-reference array onto upstream images[] and drops the singular image key', async () => {
      const fetchMock = vi.fn(async () => createEditResponse());
      const provider = new GrokProvider({ fetch: fetchMock });

      await provider.imageEdit(
        createEditRequest([PNG_B64, JPEG_B64, 'https://imgen.x.ai/probe.jpeg'])
      );

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      const body = JSON.parse(String(init.body));
      expect(body.images).toEqual([
        { url: 'data:image/png;base64,iVBORw0KGgo=', type: 'image_url' },
        { url: 'data:image/jpeg;base64,/9j/4AAQSkZJRg=', type: 'image_url' },
        { url: 'https://imgen.x.ai/probe.jpeg', type: 'image_url' }
      ]);
      expect(body).not.toHaveProperty('image');
    });

    it('keeps the images[] array form even for a single-element array', async () => {
      const fetchMock = vi.fn(async () => createEditResponse());
      const provider = new GrokProvider({ fetch: fetchMock });

      await provider.imageEdit(createEditRequest([PNG_B64]));

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      const body = JSON.parse(String(init.body));
      expect(body.images).toEqual([{ url: 'data:image/png;base64,iVBORw0KGgo=', type: 'image_url' }]);
      expect(body).not.toHaveProperty('image');
    });

    it('rejects a blank reference naming its index before any fetch', async () => {
      const fetchMock = vi.fn();
      const provider = new GrokProvider({ fetch: fetchMock });

      const error = await provider
        .imageEdit(createEditRequest([PNG_B64, '   ']))
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(InvalidRequestError);
      const requestError = error as InvalidRequestError;
      expect(requestError.message).toContain('Invalid image reference at index 1');
      expect(requestError.statusCode).toBe(400);
      expect(requestError.code).toBe('invalid_request');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('rejects Files API file_id references before any fetch', async () => {
      const fetchMock = vi.fn();
      const provider = new GrokProvider({ fetch: fetchMock });

      const error = await provider
        .imageEdit(createEditRequest('file-abc123notbase64'))
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(InvalidRequestError);
      const requestError = error as InvalidRequestError;
      expect(requestError.message).toContain('Files API file_id');
      expect(requestError.statusCode).toBe(400);
      expect(requestError.code).toBe('invalid_request');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('rejects an empty image array before any fetch', async () => {
      const fetchMock = vi.fn();
      const provider = new GrokProvider({ fetch: fetchMock });

      const error = await provider
        .imageEdit(createEditRequest([]))
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(InvalidRequestError);
      const requestError = error as InvalidRequestError;
      expect(requestError.message).toContain('at least one image reference');
      expect(requestError.statusCode).toBe(400);
      expect(requestError.code).toBe('invalid_request');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('rejects more than 5 references before any fetch, naming the limit', async () => {
      const fetchMock = vi.fn();
      const provider = new GrokProvider({ fetch: fetchMock });
      const sixReferences = Array.from({ length: 6 }, (_, index) => `iVBORw0KGgo=${index}`);

      const error = await provider
        .imageEdit(createEditRequest(sixReferences))
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(InvalidRequestError);
      const requestError = error as InvalidRequestError;
      expect(requestError.message).toContain('6 provided, at most 5 accepted');
      expect(requestError.statusCode).toBe(400);
      expect(requestError.code).toBe('invalid_request');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('accepts exactly 5 references and forwards them upstream', async () => {
      const fetchMock = vi.fn(async () => createEditResponse());
      const provider = new GrokProvider({ fetch: fetchMock });
      const fiveReferences = Array.from({ length: 5 }, (_, index) => `iVBORw0KGgo=${index}`);

      await provider.imageEdit(createEditRequest(fiveReferences));

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(JSON.parse(String(init.body)).images).toHaveLength(5);
    });

    it('rejects mask before any fetch — xAI edits are prompt-driven', async () => {
      const fetchMock = vi.fn();
      const provider = new GrokProvider({ fetch: fetchMock });

      const error = await provider
        .imageEdit(createEditRequest(PNG_B64, { mask: PNG_B64 }))
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(InvalidRequestError);
      const requestError = error as InvalidRequestError;
      expect(requestError.message).toContain('"mask"');
      expect(requestError.message).toContain('<IMAGE_0>');
      expect(requestError.statusCode).toBe(400);
      expect(requestError.code).toBe('invalid_request');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('rejects quality before any fetch — xAI has no quality knob on edits either', async () => {
      const fetchMock = vi.fn();
      const provider = new GrokProvider({ fetch: fetchMock });

      const error = await provider
        .imageEdit(createEditRequest(PNG_B64, { quality: 'high' }))
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(InvalidRequestError);
      const requestError = error as InvalidRequestError;
      expect(requestError.message).toContain('"quality"');
      expect(requestError.message).toContain('Grok image editing');
      expect(requestError.statusCode).toBe(400);
      expect(requestError.code).toBe('invalid_request');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it.each(['1024', '1024x0'])('rejects malformed size %s with the editing wording before any fetch', async (size) => {
      const fetchMock = vi.fn();
      const provider = new GrokProvider({ fetch: fetchMock });

      const error = await provider
        .imageEdit(createEditRequest(PNG_B64, { size }))
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(InvalidRequestError);
      const requestError = error as InvalidRequestError;
      expect(requestError.message).toContain('Invalid size');
      expect(requestError.message).toContain('Grok image editing');
      expect(requestError.message).not.toContain('Grok image generation');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it.each([
      ['1536x1024', '3:2', '1.5k'],
      ['2048x2048', '1:1', '2k']
    ])('reuses the shared size translation on edits — %s becomes %s/%s', async (size, aspectRatio, resolution) => {
      const fetchMock = vi.fn(async () => createEditResponse());
      const provider = new GrokProvider({ fetch: fetchMock });

      await provider.imageEdit(createEditRequest(PNG_B64, { size }));

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      const body = JSON.parse(String(init.body));
      expect(body.aspect_ratio).toBe(aspectRatio);
      expect(body.resolution).toBe(resolution);
      expect(body).not.toHaveProperty('size');
    });

    it('omits aspect_ratio and resolution when size is omitted', async () => {
      const fetchMock = vi.fn(async () => createEditResponse());
      const provider = new GrokProvider({ fetch: fetchMock });

      await provider.imageEdit(createEditRequest(PNG_B64));

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      const body = JSON.parse(String(init.body));
      expect(body).not.toHaveProperty('aspect_ratio');
      expect(body).not.toHaveProperty('resolution');
    });

    it('forwards n, response_format url, and output_format; maps url items verbatim', async () => {
      const fetchMock = vi.fn(
        async () =>
          createEditResponse({ data: [{ url: 'https://imgen.x.ai/edit_abc.jpeg', mime_type: 'image/jpeg' }] })
      );
      const provider = new GrokProvider({ fetch: fetchMock });

      const response = await provider.imageEdit(
        createEditRequest(PNG_B64, { n: 2, responseFormat: 'url', outputFormat: 'png' })
      );

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      const body = JSON.parse(String(init.body));
      expect(body.n).toBe(2);
      expect(body.response_format).toBe('url');
      expect(body.output_format).toBe('png');

      expect(response.data[0]).toEqual({ url: 'https://imgen.x.ai/edit_abc.jpeg' });
    });

    it('synthesizes created from the injected clock and maps revised_prompt through', async () => {
      const fetchMock = vi.fn(
        async () => createEditResponse({ data: [{ b64_json: 'aGVsbG8=', revised_prompt: 'a hat added' }] })
      );
      const provider = new GrokProvider({ fetch: fetchMock, now: () => 1_700_000_000_000 });

      const response = await provider.imageEdit(createEditRequest(PNG_B64));

      expect(response.created).toBe(1_700_000_000);
      expect(response.data[0]).toEqual({ b64_json: 'aGVsbG8=', revised_prompt: 'a hat added' });
    });

    it('passes an upstream failure through with status and body', async () => {
      const fetchMock = vi.fn(
        async () =>
          new Response(JSON.stringify({ error: { message: 'invalid image' } }), {
            status: 400,
            headers: { 'content-type': 'application/json' }
          })
      );
      const provider = new GrokProvider({ fetch: fetchMock });

      const error = await provider
        .imageEdit(createEditRequest(PNG_B64))
        .catch((caught: unknown) => caught);

      expect((error as Error).message).toContain('Grok image edit failed (400)');
      expect((error as Error).message).toContain('invalid image');
    });

    it('throws the missing-credential error before any fetch for image editing', async () => {
      const fetchMock = vi.fn();
      const provider = new GrokProvider({ fetch: fetchMock });

      const error = await provider
        .imageEdit({
          model: 'grok/grok-imagine-image-2.0',
          providerModel: 'grok-imagine-image-2.0',
          prompt: 'add a tiny hat to <IMAGE_0>',
          image: PNG_B64
        })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ProviderCredentialMissingError);
      expect((error as Error).message).toContain('XAI_API_KEY');
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('speechGeneration', () => {
    const MP3_BYTES = new Uint8Array([0xff, 0xf3, 0xc4, 0xc4]);

    it('posts the model-less /v1/tts dialect and returns raw bytes with the upstream content-type', async () => {
      const fetchMock = vi.fn(async () =>
        new Response(MP3_BYTES as unknown as BodyInit, {
          status: 200,
          headers: { 'content-type': 'audio/mpeg' }
        })
      );
      const provider = new GrokProvider({ fetch: fetchMock });

      const response = await provider.speechGeneration({
        model: 'grok/grok-tts',
        providerModel: 'grok-tts',
        credential: fixtureCredential,
        input: 'hello there',
        voice: 'rex',
        responseFormat: 'mp3',
        speed: 1.2
      });

      expect(response).toEqual({ audio: MP3_BYTES, contentType: 'audio/mpeg' });
      expect(fetchMock).toHaveBeenCalledWith(
        `${GROK_DEFAULT_BASE_URL}/tts`,
        expect.objectContaining({
          method: 'POST',
          headers: {
            authorization: 'Bearer grok-fixture-key',
            'content-type': 'application/json'
          }
        })
      );
      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(JSON.parse(String(init.body))).toEqual({
        text: 'hello there',
        voice_id: 'rex',
        language: 'auto',
        output_format: { codec: 'mp3', sample_rate: 24000 },
        speed: 1.2
      });
    });

    it('maps the gateway default voice "alloy" to xAI default "eve" and defaults the codec to mp3', async () => {
      const fetchMock = vi.fn(async () =>
        new Response(MP3_BYTES as unknown as BodyInit, {
          status: 200,
          headers: { 'content-type': 'audio/mpeg' }
        })
      );
      const provider = new GrokProvider({ fetch: fetchMock });

      await provider.speechGeneration({
        model: 'grok/grok-tts',
        providerModel: 'grok-tts',
        credential: fixtureCredential,
        input: 'hello',
        voice: 'alloy',
        responseFormat: 'mp3'
      });

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      const body = JSON.parse(String(init.body));
      expect(body.voice_id).toBe('eve');
      expect(body.output_format.codec).toBe('mp3');
      expect(body.speed).toBeUndefined();
    });

    it('honors the OpenAI-common codecs and omits speed when the client did not send it', async () => {
      for (const codec of ['wav', 'pcm']) {
        const fetchMock = vi.fn(async () =>
          new Response(new Uint8Array([0]), { status: 200, headers: { 'content-type': 'application/octet-stream' } })
        );
        const provider = new GrokProvider({ fetch: fetchMock });

        await provider.speechGeneration({
          model: 'grok/grok-tts',
          providerModel: 'grok-tts',
          credential: fixtureCredential,
          input: 'hi',
          voice: 'eve',
          responseFormat: codec
        });

        const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        const body = JSON.parse(String(init.body));
        expect(body.output_format).toEqual({ codec, sample_rate: 24000 });
        expect(body.speed).toBeUndefined();
      }
    });

    it('honest-400s response formats outside the wired codec set, naming the set', async () => {
      const fetchMock = vi.fn();
      const provider = new GrokProvider({ fetch: fetchMock });

      const error = await provider
        .speechGeneration({
          model: 'grok/grok-tts',
          providerModel: 'grok-tts',
          credential: fixtureCredential,
          input: 'hi',
          voice: 'eve',
          responseFormat: 'mulaw'
        })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(InvalidRequestError);
      expect((error as Error).message).toContain('mp3, wav and pcm');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('honest-400s instructions (xAI steers via speech tags, no knob)', async () => {
      const fetchMock = vi.fn();
      const provider = new GrokProvider({ fetch: fetchMock });

      const error = await provider
        .speechGeneration({
          model: 'grok/grok-tts',
          providerModel: 'grok-tts',
          credential: fixtureCredential,
          input: 'hi',
          voice: 'eve',
          responseFormat: 'mp3',
          instructions: 'whisper'
        })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(InvalidRequestError);
      expect((error as Error).message).toContain('instructions');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('honest-400s speed outside 0.7–1.5 (no clamping), before any fetch', async () => {
      const fetchMock = vi.fn();
      const provider = new GrokProvider({ fetch: fetchMock });

      const error = await provider
        .speechGeneration({
          model: 'grok/grok-tts',
          providerModel: 'grok-tts',
          credential: fixtureCredential,
          input: 'hi',
          voice: 'eve',
          responseFormat: 'mp3',
          speed: 2.0
        })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(InvalidRequestError);
      expect((error as Error).message).toContain('0.7');
      expect((error as Error).message).toContain('1.5');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('surfaces upstream failures with status and body', async () => {
      const fetchMock = vi.fn(
        async () =>
          new Response(JSON.stringify({ error: "TTS synthesis failed: Voice 'bogus' not found" }), {
            status: 400,
            headers: { 'content-type': 'application/json' }
          })
      );
      const provider = new GrokProvider({ fetch: fetchMock });

      const error = await provider
        .speechGeneration({
          model: 'grok/grok-tts',
          providerModel: 'grok-tts',
          credential: fixtureCredential,
          input: 'hi',
          voice: 'bogus',
          responseFormat: 'mp3'
        })
        .catch((caught: unknown) => caught);

      expect((error as Error).message).toContain('Grok TTS failed (400)');
      expect((error as Error).message).toContain("Voice 'bogus' not found");
    });
  });

  describe('speechTranscription', () => {
    const WORDS_ENVELOPE = {
      text: 'Hello from the gateway audio round.',
      language: 'en',
      duration: 2.28,
      words: [
        { text: 'Hello', start: 0.121, end: 0.343 },
        { text: 'from', start: 0.525, end: 0.666 }
      ]
    };

    it('posts multipart to /v1/stt with the file part LAST and passes words[] through on json', async () => {
      const fetchMock = vi.fn(
        async () =>
          new Response(JSON.stringify(WORDS_ENVELOPE), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          })
      );
      const provider = new GrokProvider({ fetch: fetchMock });

      const response = await provider.speechTranscription({
        model: 'grok/grok-voice-transcribe-2.0',
        providerModel: 'grok-voice-transcribe-2.0',
        credential: fixtureCredential,
        file: { data: new Uint8Array([1, 2, 3, 4]), filename: 'clip.mp3', contentType: 'audio/mpeg' },
        language: 'en',
        responseFormat: 'json'
      });

      expect(response).toEqual(WORDS_ENVELOPE);
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe(`${GROK_DEFAULT_BASE_URL}/stt`);
      expect(init.headers).toEqual({ authorization: 'Bearer grok-fixture-key' });
      const form = init.body as FormData;
      expect([...form.keys()]).toEqual(['model', 'language', 'file']);
      expect(form.get('model')).toBe('grok-voice-transcribe-2.0');
      const blob = form.get('file') as File;
      expect(blob.name).toBe('clip.mp3');
      expect(blob.type).toBe('audio/mpeg');
      expect(new Uint8Array(await blob.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4]));
    });

    it('synthesizes per-word segments for verbose_json', async () => {
      const fetchMock = vi.fn(
        async () =>
          new Response(JSON.stringify(WORDS_ENVELOPE), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          })
      );
      const provider = new GrokProvider({ fetch: fetchMock });

      const response = await provider.speechTranscription({
        model: 'grok/grok-voice-transcribe-2.0',
        providerModel: 'grok-voice-transcribe-2.0',
        credential: fixtureCredential,
        file: { data: new Uint8Array([9]) },
        responseFormat: 'verbose_json'
      });

      expect(response.segments).toEqual([
        { id: 0, start: 0.121, end: 0.343, text: 'Hello' },
        { id: 1, start: 0.525, end: 0.666, text: 'from' }
      ]);
      expect(response.language).toBe('en');
      expect(response.duration).toBe(2.28);
    });

    it('renders srt cue sheets from the per-word timestamps', async () => {
      const fetchMock = vi.fn(
        async () =>
          new Response(JSON.stringify(WORDS_ENVELOPE), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          })
      );
      const provider = new GrokProvider({ fetch: fetchMock });

      const response = await provider.speechTranscription({
        model: 'grok/grok-voice-transcribe-2.0',
        providerModel: 'grok-voice-transcribe-2.0',
        credential: fixtureCredential,
        file: { data: new Uint8Array([9]) },
        responseFormat: 'srt'
      });

      expect(response.text).toContain('00:00:00,121 --> 00:00:00,343');
      expect(response.text).toContain('Hello');
      expect(response.text).toContain('2'); // cue counter
    });

    it('renders vtt cue sheets with WEBVTT headers and dot-separated timestamps', async () => {
      const fetchMock = vi.fn(
        async () =>
          new Response(JSON.stringify(WORDS_ENVELOPE), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          })
      );
      const provider = new GrokProvider({ fetch: fetchMock });

      const response = await provider.speechTranscription({
        model: 'grok/grok-voice-transcribe-2.0',
        providerModel: 'grok-voice-transcribe-2.0',
        credential: fixtureCredential,
        file: { data: new Uint8Array([9]) },
        responseFormat: 'vtt'
      });

      expect(response.text.startsWith('WEBVTT')).toBe(true);
      expect(response.text).toContain('00:00:00.121 --> 00:00:00.343');
    });

    it('answers {text} for the plain text format', async () => {
      const fetchMock = vi.fn(
        async () =>
          new Response(JSON.stringify(WORDS_ENVELOPE), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          })
      );
      const provider = new GrokProvider({ fetch: fetchMock });

      const response = await provider.speechTranscription({
        model: 'grok/grok-voice-transcribe-2.0',
        providerModel: 'grok-voice-transcribe-2.0',
        credential: fixtureCredential,
        file: { data: new Uint8Array([9]) },
        responseFormat: 'text'
      });

      expect(response).toEqual({ text: WORDS_ENVELOPE.text });
    });

    it('honest-400s prompt and temperature (no xAI analog; keyterms not wired)', async () => {
      const fetchMock = vi.fn();
      const provider = new GrokProvider({ fetch: fetchMock });

      for (const extra of [{ prompt: 'greeting words' }, { temperature: 0 }]) {
        const error = await provider
          .speechTranscription({
            model: 'grok/grok-voice-transcribe-2.0',
            providerModel: 'grok-voice-transcribe-2.0',
            credential: fixtureCredential,
            file: { data: new Uint8Array([9]) },
            ...extra
          })
          .catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(InvalidRequestError);
      }
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('throws the missing-credential error before any fetch for transcription', async () => {
      const fetchMock = vi.fn();
      const provider = new GrokProvider({ fetch: fetchMock });

      const error = await provider
        .speechTranscription({
          model: 'grok/grok-voice-transcribe-2.0',
          providerModel: 'grok-voice-transcribe-2.0',
          file: { data: new Uint8Array([9]) }
        })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ProviderCredentialMissingError);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});
