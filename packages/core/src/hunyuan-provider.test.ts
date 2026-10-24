import { afterEach, describe, expect, it, vi } from 'vitest';
import { InvalidRequestError, ProviderCredentialMissingError } from './errors.js';
import {
  HUNYUAN_DEFAULT_BASE_URL,
  HUNYUAN_IMAGE_GENERATION_PATH,
  HunyuanProvider,
  createHunyuanHeaders
} from './hunyuan-provider.js';

// Fixture values stay innocuous — inline real-looking key prefixes trip the
// commit-checker even though every value here is an obvious fake.
const fixtureCredential = {
  provider: 'hunyuan',
  type: 'api-key' as const,
  value: 'hunyuan-fixture-key'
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
      id: 'chatcmpl_hunyuan_123',
      model: 'hy4-preview',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: 'Hello from Hunyuan' },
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
  provider: HunyuanProvider,
  request: Parameters<HunyuanProvider['streamChatCompletion']>[0]
) {
  const events = [];
  for await (const event of provider.streamChatCompletion(request)) {
    events.push(event);
  }
  return events;
}

describe('HunyuanProvider', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('posts chat completions with bearer auth against the TokenHub API', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const response = await provider.chatCompletion({
      model: 'hunyuan/hy4-preview',
      providerModel: 'hy4-preview',
      credential: fixtureCredential,
      messages: [
        { role: 'system', content: 'You are helpful.' },
        { role: 'user', content: 'Say hello.' }
      ],
      temperature: 0.2,
      maxTokens: 256
    });

    expect(response).toEqual({
      id: 'chatcmpl_hunyuan_123',
      model: 'hy4-preview',
      content: 'Hello from Hunyuan',
      usage: { inputTokens: 11, outputTokens: 7 }
    });
    expect(fetchMock).toHaveBeenCalledWith(
      `${HUNYUAN_DEFAULT_BASE_URL}/chat/completions`,
      expect.objectContaining({
        method: 'POST',
        headers: {
          authorization: 'Bearer hunyuan-fixture-key',
          'content-type': 'application/json'
        }
      })
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'hy4-preview',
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
    const provider = new HunyuanProvider({
      fetch: fetchMock,
      baseUrl: 'https://tokenhub.test/api/v1/'
    });

    await provider.chatCompletion({
      model: 'hunyuan/hy4-preview',
      providerModel: 'hy4-preview',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(fetchMock.mock.calls[0][0]).toBe('https://tokenhub.test/api/v1/chat/completions');
  });

  it('throws a helpful error when the API key is missing', async () => {
    const provider = new HunyuanProvider({ fetch: vi.fn() });

    await expect(
      provider.chatCompletion({
        model: 'hunyuan/hy4-preview',
        providerModel: 'hy4-preview',
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('HUNYUAN_API_KEY');
  });

  it('surfaces upstream failures with status and body', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: 'Insufficient balance' }), { status: 402 })
    );
    const provider = new HunyuanProvider({ fetch: fetchMock });

    await expect(
      provider.chatCompletion({
        model: 'hunyuan/hy4-preview',
        providerModel: 'hy4-preview',
        credential: fixtureCredential,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('Hunyuan request failed (402)');
  });

  it('streams SSE chunks and defers usage to the trailing pre-DONE chunk', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl_hunyuan_s","model":"hy4-preview","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_hunyuan_s","choices":[{"index":0,"delta":{"content":"Hello"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_hunyuan_s","choices":[{"index":0,"delta":{"content":" world"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_hunyuan_s","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
        // With stream_options.include_usage, usage rides a trailing
        // choices-EMPTY chunk just before [DONE].
        'data: {"id":"chatcmpl_hunyuan_s","choices":[],"usage":{"prompt_tokens":9,"completion_tokens":4}}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'hunyuan/hy4-preview',
      providerModel: 'hy4-preview',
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
        'data: {"id":"chatcmpl_hunyuan_s","choices":[{"index":0,"delta":{"reasoning_content":"thinking"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_hunyuan_s","choices":[{"index":0,"delta":{"content":"Answer"},"finish_reason":null}]}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'hunyuan/hy4-preview',
      providerModel: 'hy4-preview',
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
        'data: {"id":"chatcmpl_hunyuan_s","choices":[{"index":0,"delta":{"content":"partial"},"finish_reason":null}]}\n\n'
      ])
    );
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'hunyuan/hy4-preview',
      providerModel: 'hy4-preview',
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
    const provider = new HunyuanProvider({ fetch: fetchMock });

    await expect(
      collectStream(provider, {
        model: 'hunyuan/hy4-preview',
        providerModel: 'hy4-preview',
        credential: fixtureCredential,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('Hunyuan stream failed (200)');
  });

  it('lists models from the OpenAI-compatible endpoint', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          object: 'list',
          data: [
            { id: 'hy4-preview', object: 'model' },
            { id: 'hy3', object: 'model' },
            { id: '', object: 'model' }
          ]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const models = await provider.listModels({ credential: fixtureCredential });

    expect(models).toEqual(['hy4-preview', 'hy3']);
    expect(fetchMock.mock.calls[0][0]).toBe(`${HUNYUAN_DEFAULT_BASE_URL}/models`);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)['authorization']).toBe(
      'Bearer hunyuan-fixture-key'
    );
  });

  it('returns an empty model list without a credential', async () => {
    const fetchMock = vi.fn();
    const provider = new HunyuanProvider({ fetch: fetchMock });

    expect(await provider.listModels({})).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('surfaces model-list failures with status and body', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: 'No auth credentials found' }), { status: 401 })
    );
    const provider = new HunyuanProvider({ fetch: fetchMock });

    await expect(provider.listModels({ credential: fixtureCredential })).rejects.toThrow(
      'Hunyuan model list failed (401)'
    );
  });

  it('builds bearer headers from the credential', () => {
    expect(createHunyuanHeaders(fixtureCredential)).toEqual({
      authorization: 'Bearer hunyuan-fixture-key',
      'content-type': 'application/json'
    });
  });

  it('declares chat-surface tool support', () => {
    expect(new HunyuanProvider({ fetch: vi.fn() }).supportsTools).toBe(true);
  });

  it('forwards tools and tool_choice in the chat body, omitting both on tool_choice none', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new HunyuanProvider({ fetch: fetchMock });
    const toolChoice = { type: 'function' as const, function: { name: 'get_weather' } };

    await provider.chatCompletion({
      model: 'hunyuan/hy4-preview',
      providerModel: 'hy4-preview',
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
      model: 'hunyuan/hy4-preview',
      providerModel: 'hy4-preview',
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
            id: 'chatcmpl_hunyuan_tool',
            model: 'hy4-preview',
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
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const response = await provider.chatCompletion({
      model: 'hunyuan/hy4-preview',
      providerModel: 'hy4-preview',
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
            id: 'chatcmpl_hunyuan_tool',
            model: 'hy4-preview',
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
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const response = await provider.chatCompletion({
      model: 'hunyuan/hy4-preview',
      providerModel: 'hy4-preview',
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
        'data: {"id":"chatcmpl_hunyuan_s","model":"hy4-preview","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n',
        `data: {"id":"chatcmpl_hunyuan_s","choices":[{"index":0,"delta":{"tool_calls":${fragment1}},"finish_reason":null}]}\n\n`,
        `data: {"id":"chatcmpl_hunyuan_s","choices":[{"index":0,"delta":{"tool_calls":${fragment2}},"finish_reason":null}]}\n\n`,
        `data: {"id":"chatcmpl_hunyuan_s","choices":[{"index":0,"delta":{"tool_calls":${fragment3}},"finish_reason":null}]}\n\n`,
        'data: {"id":"chatcmpl_hunyuan_s","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'hunyuan/hy4-preview',
      providerModel: 'hy4-preview',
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

describe('HunyuanProvider imageGeneration', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // Docs-shaped + live-probed success fixture (2026-10-10): the envelope's
  // id / tokenhub_usage / request_id have no gateway mapping and are dropped.
  // Overrides shallow-merge at the top level.
  const signedCosUrl =
    'https://aigc-output-image-hk-fixture.cos.ap-hongkong.myqcloud.com/fixture.png?q-signature=fixture';

  function imageGenerationResponse(overrides?: Record<string, unknown>): Response {
    return new Response(
      JSON.stringify({
        created: 1791618888,
        data: [
          {
            revised_prompt: 'a red cube on white background',
            url: signedCosUrl
          }
        ],
        id: '1499322878-WandImage-fixture',
        tokenhub_usage: { total_tokens: 20000 },
        request_id: 'fixture-request-id',
        ...overrides
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }

  // "hello" bytes → base64 'aGVsbG8='
  function imageBytesResponse(bytes = 'hello'): Response {
    return new Response(bytes, { status: 200, headers: { 'content-type': 'image/png' } });
  }

  // Two-response fetch mock: the generation POST plus the signed-URL download,
  // routed on the URL (the signed COS link carries `.cos.`).
  function createImageFetchMock(bytes = 'hello') {
    return vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) =>
      String(input).includes('.cos.') ? imageBytesResponse(bytes) : imageGenerationResponse()
    );
  }

  const baseImageRequest = {
    model: 'hunyuan/hy-image-v3',
    providerModel: 'hy-image-v3',
    credential: fixtureCredential,
    prompt: 'a red cube on white background'
  };

  it('generates via /wand/hunyuan-image/v3-generation, downloading the signed COS url to b64 by default', async () => {
    const fetchMock = createImageFetchMock();
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const response = await provider.imageGeneration(baseImageRequest);

    // The upstream `created` passes through — not the local clock.
    expect(response.created).toBe(1791618888);
    // Exactly the b64 + revised_prompt keys — no url, and none of the Hunyuan
    // envelope fields (id/tokenhub_usage/request_id) survive the mapping.
    expect(response.data).toEqual([
      { b64_json: 'aGVsbG8=', revised_prompt: 'a red cube on white background' }
    ]);
    expect(response.data[0]).not.toHaveProperty('url');
    expect(response).not.toHaveProperty('id');
    expect(response).not.toHaveProperty('request_id');
    expect(response).not.toHaveProperty('tokenhub_usage');

    // Generation POST: same bearer key and TokenHub base as chat.
    expect(fetchMock).toHaveBeenCalledWith(
      `${HUNYUAN_DEFAULT_BASE_URL}${HUNYUAN_IMAGE_GENERATION_PATH}`,
      expect.objectContaining({
        method: 'POST',
        headers: {
          authorization: 'Bearer hunyuan-fixture-key',
          'content-type': 'application/json'
        }
      })
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const requestBody = JSON.parse(String(init.body));
    expect(requestBody).toEqual({
      model: 'hy-image-v3',
      prompt: 'a red cube on white background'
    });
    for (const key of [
      'size',
      'n',
      'quality',
      'response_format',
      'output_format',
      'seed',
      'footnote',
      'revise',
      'images'
    ]) {
      expect(requestBody).not.toHaveProperty(key);
    }

    // The download rides the signed url bare — NO authorization header (the
    // COS signature is self-contained in the query string).
    expect(fetchMock.mock.calls[1][0]).toBe(signedCosUrl);
    const downloadInit = fetchMock.mock.calls[1][1];
    const downloadHeaders = (downloadInit?.headers ?? {}) as Record<string, string>;
    expect(downloadHeaders.authorization).toBeUndefined();
  });

  it('treats explicit responseFormat b64_json as the default — no upstream response_format key', async () => {
    const fetchMock = createImageFetchMock();
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const response = await provider.imageGeneration({
      ...baseImageRequest,
      responseFormat: 'b64_json'
    });

    expect(response.data).toEqual([
      { b64_json: 'aGVsbG8=', revised_prompt: 'a red cube on white background' }
    ]);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const requestBody = JSON.parse(String(init.body));
    expect(requestBody).toEqual({
      model: 'hy-image-v3',
      prompt: 'a red cube on white background'
    });
    expect(requestBody).not.toHaveProperty('response_format');
  });

  it('synthesizes created from the injected clock when upstream omits it', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) =>
      String(input).includes('.cos.')
        ? imageBytesResponse()
        : imageGenerationResponse({ created: undefined })
    );
    const provider = new HunyuanProvider({ fetch: fetchMock, now: () => 1_700_000_000_000 });

    const response = await provider.imageGeneration(baseImageRequest);

    expect(response.created).toBe(1_700_000_000);
  });

  // Legal sizes pass through VERBATIM — the gateway never snaps to a preset.
  // 2048x512 / 512x2048 are the area-cap extremes, 1448x724 is off-preset but
  // under the cap (1,048,352 px), 960x960 / 512x512 sit on the minimums.
  it.each(['1024x1024', '2048x512', '512x2048', '1448x724', '960x960', '512x512'])(
    'passes size %s through verbatim',
    async (size) => {
      const fetchMock = createImageFetchMock();
      const provider = new HunyuanProvider({ fetch: fetchMock });

      await provider.imageGeneration({ ...baseImageRequest, size });

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(JSON.parse(String(init.body)).size).toBe(size);
    }
  );

  it('sends no size key when size is omitted — the model picks from its presets', async () => {
    const fetchMock = createImageFetchMock();
    const provider = new HunyuanProvider({ fetch: fetchMock });

    await provider.imageGeneration(baseImageRequest);

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).not.toHaveProperty('size');
  });

  it.each(['1024', '1024x', 'axb', '1024.5x768', '1024x0', '0x1024'])(
    'rejects malformed size %s before any fetch',
    async (size) => {
      const fetchMock = vi.fn();
      const provider = new HunyuanProvider({ fetch: fetchMock });

      const error = await provider
        .imageGeneration({ ...baseImageRequest, size })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(InvalidRequestError);
      const requestError = error as InvalidRequestError;
      expect(requestError.message).toContain('Invalid size');
      expect(requestError.message).toContain('WxH');
      expect(requestError.message).toContain('512–2048');
      expect(requestError.message).toContain('1048576');
      expect(requestError.statusCode).toBe(400);
      expect(requestError.code).toBe('invalid_request');
      expect(fetchMock).not.toHaveBeenCalled();
    }
  );

  it.each(['511x1024', '1024x2049', '4096x256', '3000x300'])(
    'rejects out-of-range size %s before any fetch',
    async (size) => {
      const fetchMock = vi.fn();
      const provider = new HunyuanProvider({ fetch: fetchMock });

      const error = await provider
        .imageGeneration({ ...baseImageRequest, size })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(InvalidRequestError);
      const requestError = error as InvalidRequestError;
      expect(requestError.message).toContain('Invalid size');
      expect(requestError.message).toContain('512–2048');
      expect(requestError.statusCode).toBe(400);
      expect(requestError.code).toBe('invalid_request');
      expect(fetchMock).not.toHaveBeenCalled();
    }
  );

  it.each(['2048x1024', '1600x1000', '2048x2048'])(
    'rejects size %s over the 1024×1024 area cap before any fetch',
    async (size) => {
      const fetchMock = vi.fn();
      const provider = new HunyuanProvider({ fetch: fetchMock });

      const error = await provider
        .imageGeneration({ ...baseImageRequest, size })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(InvalidRequestError);
      const requestError = error as InvalidRequestError;
      expect(requestError.message).toContain('Invalid size');
      expect(requestError.message).toContain('area cap');
      expect(requestError.statusCode).toBe(400);
      expect(requestError.code).toBe('invalid_request');
      expect(fetchMock).not.toHaveBeenCalled();
    }
  );

  it('rejects quality before any fetch — hy-image-v3 has no quality knob', async () => {
    const fetchMock = vi.fn();
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const error = await provider
      .imageGeneration({ ...baseImageRequest, quality: 'high' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toContain('"quality"');
    expect(requestError.message).toContain('1048576');
    expect(requestError.statusCode).toBe(400);
    expect(requestError.code).toBe('invalid_request');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([2, 0])('rejects n %i before any fetch — one image per call', async (n) => {
    const fetchMock = vi.fn();
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const error = await provider
      .imageGeneration({ ...baseImageRequest, n })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toContain('one image per call');
    expect(requestError.statusCode).toBe(400);
    expect(requestError.code).toBe('invalid_request');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('treats n 1 as the default — no n key, request succeeds', async () => {
    const fetchMock = createImageFetchMock();
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const response = await provider.imageGeneration({ ...baseImageRequest, n: 1 });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'hy-image-v3',
      prompt: 'a red cube on white background'
    });
    expect(response.data).toEqual([
      { b64_json: 'aGVsbG8=', revised_prompt: 'a red cube on white background' }
    ]);
  });

  it('rejects responseFormat url before any fetch — the gateway downloads server-side', async () => {
    const fetchMock = vi.fn();
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const error = await provider
      .imageGeneration({ ...baseImageRequest, responseFormat: 'url' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toContain('12-hour');
    expect(requestError.message).toContain('b64_json');
    expect(requestError.statusCode).toBe(400);
    expect(requestError.code).toBe('invalid_request');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('forwards output_format verbatim when the request carries outputFormat', async () => {
    const fetchMock = createImageFetchMock();
    const provider = new HunyuanProvider({ fetch: fetchMock });

    await provider.imageGeneration({ ...baseImageRequest, outputFormat: 'jpeg' });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).output_format).toBe('jpeg');
  });

  it.each([400, 401, 422, 429, 500])(
    'passes a %s upstream failure through with status and the verbatim request_id',
    async (status) => {
      const bodyText = JSON.stringify({
        error: { code: 'moderation_failed', message: 'content blocked' },
        request_id: 'rid-fixture-422'
      });
      const fetchMock = vi.fn(
        async () =>
          new Response(bodyText, { status, headers: { 'content-type': 'application/json' } })
      );
      const provider = new HunyuanProvider({ fetch: fetchMock });

      const error = await provider.imageGeneration(baseImageRequest).catch((caught: unknown) => caught);

      expect((error as Error).message).toContain(`Hunyuan image generation failed (${status})`);
      expect((error as Error).message).toContain('rid-fixture-422');
    }
  );

  it('surfaces a failed signed-URL download with status and body', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) =>
      String(input).includes('.cos.')
        ? new Response('denied', { status: 403, headers: { 'content-type': 'text/plain' } })
        : imageGenerationResponse()
    );
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const error = await provider.imageGeneration(baseImageRequest).catch((caught: unknown) => caught);

    expect((error as Error).message).toContain('Hunyuan image download failed (403)');
    expect((error as Error).message).toContain('denied');
  });

  it('downloads multiple data items in order', async () => {
    // "hello" → 'aGVsbG8=', "worlds" → 'd29ybGRz'
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      if (url.includes('fixture-0.png')) {
        return imageBytesResponse('hello');
      }
      if (url.includes('fixture-1.png')) {
        return imageBytesResponse('worlds');
      }
      return imageGenerationResponse({
        data: [
          {
            url: 'https://aigc-output-image-hk-fixture.cos.ap-hongkong.myqcloud.com/fixture-0.png?q-signature=fixture'
          },
          {
            url: 'https://aigc-output-image-hk-fixture.cos.ap-hongkong.myqcloud.com/fixture-1.png?q-signature=fixture'
          }
        ]
      });
    });
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const response = await provider.imageGeneration(baseImageRequest);

    expect(response.data).toEqual([{ b64_json: 'aGVsbG8=' }, { b64_json: 'd29ybGRz' }]);
    expect(fetchMock.mock.calls[1][0]).toBe(
      'https://aigc-output-image-hk-fixture.cos.ap-hongkong.myqcloud.com/fixture-0.png?q-signature=fixture'
    );
    expect(fetchMock.mock.calls[2][0]).toBe(
      'https://aigc-output-image-hk-fixture.cos.ap-hongkong.myqcloud.com/fixture-1.png?q-signature=fixture'
    );
  });

  it('throws when an item carries no url', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) =>
      String(input).includes('.cos.')
        ? imageBytesResponse()
        : imageGenerationResponse({ data: [{ revised_prompt: 'x' }] })
    );
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const error = await provider.imageGeneration(baseImageRequest).catch((caught: unknown) => caught);

    expect((error as Error).message).toContain('missing data[0].url');
  });

  it('throws when the upstream data array is empty', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) =>
      String(input).includes('.cos.')
        ? imageBytesResponse()
        : imageGenerationResponse({ data: [] })
    );
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const error = await provider.imageGeneration(baseImageRequest).catch((caught: unknown) => caught);

    expect((error as Error).message).toContain('contained no images');
  });

  it('surfaces an in-band moderation failure carried in a 200 envelope verbatim', async () => {
    // Live-found 2026-10-10 (docs/HUNYUAN-GUIDE.md "Image generation"):
    // content-moderation rejections arrive as HTTP 200 with an error envelope
    // and no data[] — NOT the documented 422. The verbatim body carries the
    // policy message and the capitalized RequestId trace.
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            RequestId: 'b07f49ca-fixture',
            error: {
              message: 'type:business, code:1002, msg:Input Prompt violates policy',
              type: 'server_error',
              code: 'internal_server_error'
            }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    );
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const error = await provider.imageGeneration(baseImageRequest).catch((caught: unknown) => caught);

    expect((error as Error).message).toContain('Hunyuan image generation failed (200)');
    expect((error as Error).message).toContain('violates policy');
    expect((error as Error).message).toContain('b07f49ca-fixture');
  });

  it('names a non-JSON 200 body instead of throwing a bare parse error', async () => {
    const fetchMock = vi.fn(async () => new Response('gateway glitch', { status: 200 }));
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const error = await provider.imageGeneration(baseImageRequest).catch((caught: unknown) => caught);

    expect((error as Error).message).toContain('non-JSON');
    expect((error as Error).message).toContain('gateway glitch');
  });

  it('throws the missing-credential error before any fetch for image generation', async () => {
    const fetchMock = vi.fn();
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const error = await provider
      .imageGeneration({
        model: 'hunyuan/hy-image-v3',
        providerModel: 'hy-image-v3',
        prompt: 'a red cube on white background'
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProviderCredentialMissingError);
    expect((error as Error).message).toContain('HUNYUAN_API_KEY');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('moves the image path with a CN base URL override', async () => {
    const fetchMock = createImageFetchMock();
    const provider = new HunyuanProvider({
      fetch: fetchMock,
      baseUrl: 'https://tokenhub.tencentmaas.com/v1'
    });

    await provider.imageGeneration(baseImageRequest);

    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://tokenhub.tencentmaas.com/v1/wand/hunyuan-image/v3-generation'
    );
  });
});

describe('HunyuanProvider imageEdit (hy-image-v3 reference-conditioned lane)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const signedCosUrl =
    'https://aigc-output-image-hk-fixture.cos.ap-hongkong.myqcloud.com/fixture.png?q-signature=fixture';

  function imageEditResponse(): Response {
    return new Response(
      JSON.stringify({
        created: 1792796347,
        data: [{ revised_prompt: 'put a red hat on the subject', url: signedCosUrl }],
        id: '1499322878-WandImage-fixture',
        tokenhub_usage: { total_tokens: 20000 },
        request_id: 'fixture-request-id'
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }

  function imageBytesResponse(bytes = 'edited'): Response {
    return new Response(bytes, { status: 200, headers: { 'content-type': 'image/png' } });
  }

  function createEditFetchMock(bytes = 'edited') {
    return vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) =>
      String(input).includes('.cos.') ? imageBytesResponse(bytes) : imageEditResponse()
    );
  }

  const baseEditRequest = {
    model: 'hunyuan/hy-image-v3',
    providerModel: 'hy-image-v3',
    credential: fixtureCredential,
    prompt: 'put a red party hat on the subject',
    image: 'aGVsbG8='
  };

  it('edits on the SAME /v3-generation endpoint with an images[] array — raw b64 passes verbatim', async () => {
    const fetchMock = createEditFetchMock();
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const response = await provider.imageEdit(baseEditRequest);

    expect(fetchMock.mock.calls[0][0]).toBe(
      `${HUNYUAN_DEFAULT_BASE_URL}${HUNYUAN_IMAGE_GENERATION_PATH}`
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'hy-image-v3',
      prompt: 'put a red party hat on the subject',
      images: ['aGVsbG8=']
    });
    for (const key of ['size', 'n', 'quality', 'response_format', 'output_format', 'mask']) {
      expect(JSON.parse(String(init.body))).not.toHaveProperty(key);
    }

    // Same envelope mapping as generation: url → server-side download → b64,
    // revised_prompt rides along, created passes through.
    expect(response).toEqual({
      created: 1792796347,
      data: [{ b64_json: Buffer.from('edited').toString('base64'), revised_prompt: 'put a red hat on the subject' }]
    });
    expect(fetchMock.mock.calls[1][0]).toBe(signedCosUrl);
    const [, downloadInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect((downloadInit?.headers as Record<string, string>)?.authorization).toBeUndefined();
  });

  it('unwraps data: URL references to the raw payload — both /wand/ lanes take raw base64', async () => {
    const fetchMock = createEditFetchMock();
    const provider = new HunyuanProvider({ fetch: fetchMock });

    await provider.imageEdit({
      ...baseEditRequest,
      image: ['data:image/png;base64,aGVsbG8=', 'https://example.com/ref.jpg']
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).images).toEqual([
      'aGVsbG8=',
      'https://example.com/ref.jpg'
    ]);
  });

  it('forwards size (validated, verbatim) and output_format on the edit body', async () => {
    const fetchMock = createEditFetchMock();
    const provider = new HunyuanProvider({ fetch: fetchMock });

    await provider.imageEdit({ ...baseEditRequest, size: '1448x724', outputFormat: 'jpeg' });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.size).toBe('1448x724');
    expect(body.output_format).toBe('jpeg');
  });

  it('rejects mask before any fetch — no region mask upstream', async () => {
    const fetchMock = vi.fn();
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const error = await provider
      .imageEdit({ ...baseEditRequest, mask: 'aGVsbG8=' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    expect((error as InvalidRequestError).message).toContain('"mask"');
    expect((error as InvalidRequestError).message).toContain('reference-conditioned');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects quality and response_format url before any fetch (editing wording, v3 size rules)', async () => {
    const fetchMock = vi.fn();
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const qualityError = await provider
      .imageEdit({ ...baseEditRequest, quality: 'high' })
      .catch((caught: unknown) => caught);
    expect(qualityError).toBeInstanceOf(InvalidRequestError);
    expect((qualityError as InvalidRequestError).message).toContain('1048576');

    const urlError = await provider
      .imageEdit({ ...baseEditRequest, responseFormat: 'url' })
      .catch((caught: unknown) => caught);
    expect(urlError).toBeInstanceOf(InvalidRequestError);
    expect((urlError as InvalidRequestError).message).toContain('b64_json');

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects n 2 before any fetch — one image per call', async () => {
    const fetchMock = vi.fn();
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const error = await provider
      .imageEdit({ ...baseEditRequest, n: 2 })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    expect((error as InvalidRequestError).message).toContain('one image per call');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['an empty array', [] as string[], 'at least one image reference'],
    // An empty string is a 1-element array — it trips the blank-reference
    // check instead, which names the offending index.
    ['an empty string', '', 'Blank image reference at index 0']
  ])('rejects %s with an honest 400 naming the reference dialect', async (_label, image, phrase) => {
    const fetchMock = vi.fn();
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const error = await provider
      .imageEdit({ ...baseEditRequest, image })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    expect((error as InvalidRequestError).message).toContain(phrase);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects 4 references before any fetch — live-pinned upstream cap is 3', async () => {
    const fetchMock = vi.fn();
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const error = await provider
      .imageEdit({ ...baseEditRequest, image: ['a', 'b', 'c', 'd'] })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const message = (error as InvalidRequestError).message;
    expect(message).toContain('4 provided, at most 3 accepted');
    expect(message).toContain('image count should be less than 3');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('accepts exactly 3 references (the live-pinned ceiling)', async () => {
    const fetchMock = createEditFetchMock();
    const provider = new HunyuanProvider({ fetch: fetchMock });

    await provider.imageEdit({ ...baseEditRequest, image: ['a', 'b', 'c'] });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).images).toEqual(['a', 'b', 'c']);
  });

  it('rejects a blank reference with an honest 400 naming its index', async () => {
    const fetchMock = vi.fn();
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const error = await provider
      .imageEdit({ ...baseEditRequest, image: ['aGVsbG8=', '   '] })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    expect((error as InvalidRequestError).message).toContain('index 1');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a malformed data: URL with an honest 400', async () => {
    const fetchMock = vi.fn();
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const error = await provider
      .imageEdit({ ...baseEditRequest, image: 'data:image/png;base64,' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    expect((error as InvalidRequestError).message).toContain('Malformed data: URL');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reuses the v3 size validator — the area cap still applies on edits', async () => {
    const fetchMock = vi.fn();
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const error = await provider
      .imageEdit({ ...baseEditRequest, size: '2048x1024' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    expect((error as InvalidRequestError).message).toContain('Invalid size');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('passes an upstream failure through with the editing wording and verbatim body', async () => {
    const bodyText = JSON.stringify({
      error: { code: '400', message: 'type:business, code:400, msg:image count should be less than 3' },
      request_id: 'rid-fixture-edit'
    });
    const fetchMock = vi.fn(
      async () => new Response(bodyText, { status: 400, headers: { 'content-type': 'application/json' } })
    );
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const error = await provider.imageEdit(baseEditRequest).catch((caught: unknown) => caught);

    expect((error as Error).message).toContain('Hunyuan image editing failed (400)');
    expect((error as Error).message).toContain('rid-fixture-edit');
  });

  it('surfaces the in-band HTTP-200 error envelope verbatim (moderation channel)', async () => {
    const bodyText = JSON.stringify({
      RequestId: 'inband-fixture-edit',
      error: {
        message: 'type:business, code:1002, msg:Input Prompt violates policy',
        type: 'server_error',
        code: 'internal_server_error'
      }
    });
    const fetchMock = vi.fn(
      async () => new Response(bodyText, { status: 200, headers: { 'content-type': 'application/json' } })
    );
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const error = await provider.imageEdit(baseEditRequest).catch((caught: unknown) => caught);

    expect((error as Error).message).toContain('Hunyuan image editing failed (200)');
    expect((error as Error).message).toContain('Input Prompt violates policy');
  });

  it('requires the credential before any fetch', async () => {
    const fetchMock = vi.fn();
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const { credential: _credential, ...withoutCredential } = baseEditRequest;
    const error = await provider
      .imageEdit(withoutCredential as typeof baseEditRequest)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProviderCredentialMissingError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('HunyuanProvider hy-image-v3.5-preview (chat-protocol /v35-generation lane)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // Live-captured envelope shape (2026-10-24): a SINGLE JSON body shaped like
  // one SSE chunk — choices[0].delta.image carries the final render; the
  // agentic upstream's assembled_history (reasoning + internal generate tool
  // call + intermediate tool image) is dropped by the mapping.
  const v35CosUrl =
    'https://aigc-output-image-hk-fixture.cos.ap-hongkong.myqcloud.com/v35-fixture.png?q-signature=fixture';

  function v35Response(overrides?: Record<string, unknown>): Response {
    return new Response(
      JSON.stringify({
        assembled_history: [
          {
            role: 'assistant',
            content: [{ type: 'text', text: 'I will use the generate function tool.' }],
            reasoning: 'fixture reasoning',
            tool_calls: [
              {
                id: 'generate@call_0',
                type: 'function',
                function: { name: 'generate', arguments: '{"recaption":"fixture recaption"}' }
              }
            ]
          },
          {
            role: 'tool',
            tool_call_id: 'generate@call_0',
            content: [{ type: 'image_url', image_url: { url: 'http://intermediate-fixture.png' } }]
          },
          { role: 'assistant', content: [{ type: 'text', text: '你请求的图片已完成。' }] }
        ],
        choices: [
          {
            index: 0,
            finish_reason: null,
            delta: { type: 'image', image: { url: v35CosUrl, width: 1024, height: 1024, source: 'generate' } }
          }
        ],
        created: 1792796419,
        id: '1499322878-WandImage-fixture-v35',
        model: 'HY-Image-3.5-Preview-4090-Tob-v1.2',
        object: 'image.chat.completion.chunk',
        round: 0,
        tokenhub_usage: { total_tokens: 15000 },
        request_id: 'fixture-request-id-v35',
        ...overrides
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }

  function imageBytesResponse(bytes = 'v35bytes'): Response {
    return new Response(bytes, { status: 200, headers: { 'content-type': 'image/png' } });
  }

  function createV35FetchMock(bytes = 'v35bytes') {
    return vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) =>
      String(input).includes('.cos.') ? imageBytesResponse(bytes) : v35Response()
    );
  }

  const baseV35Request = {
    model: 'hunyuan/hy-image-v3.5-preview',
    providerModel: 'hy-image-v3.5-preview',
    credential: fixtureCredential,
    prompt: 'a red cube on a white background'
  };

  it('generates on /v35-generation with a chat-protocol text-part body and maps the delta image to b64', async () => {
    const fetchMock = createV35FetchMock();
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const response = await provider.imageGeneration({
      ...baseV35Request,
      size: '1024x1024',
      outputFormat: 'jpeg'
    });

    expect(fetchMock.mock.calls[0][0]).toBe(
      `${HUNYUAN_DEFAULT_BASE_URL}/wand/hunyuan-image/v35-generation`
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body).toEqual({
      model: 'hy-image-v3.5-preview',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'a red cube on a white background' }] }],
      size: '1024x1024',
      output_format: 'jpeg'
    });

    // created passes through; the single image maps WITHOUT revised_prompt
    // (v3.5 has no such field — the recaption lives inside assembled_history,
    // which is dropped along with the whole agentic transcript).
    expect(response).toEqual({
      created: 1792796419,
      data: [{ b64_json: Buffer.from('v35bytes').toString('base64') }]
    });
    expect(response.data[0]).not.toHaveProperty('revised_prompt');
  });

  it('accepts 4K sizes on the v3.5 validator (4096x4096 legal) and rejects beyond the area cap', async () => {
    const fetchMock = createV35FetchMock();
    const provider = new HunyuanProvider({ fetch: fetchMock });

    await provider.imageGeneration({ ...baseV35Request, size: '4096x4096' });
    let [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).size).toBe('4096x4096');

    const overArea = await provider
      .imageGeneration({ ...baseV35Request, size: '8192x8192' })
      .catch((caught: unknown) => caught);
    expect(overArea).toBeInstanceOf(InvalidRequestError);
    expect((overArea as InvalidRequestError).message).toContain('16777216');

    const underMin = await provider
      .imageGeneration({ ...baseV35Request, size: '255x1024' })
      .catch((caught: unknown) => caught);
    expect(underMin).toBeInstanceOf(InvalidRequestError);
    expect((underMin as InvalidRequestError).message).toContain('256–8192');
  });

  it('rejects quality / n / response_format url with v3.5-worded honest 400s before any fetch', async () => {
    const fetchMock = vi.fn();
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const qualityError = await provider
      .imageGeneration({ ...baseV35Request, quality: 'high' })
      .catch((caught: unknown) => caught);
    expect((qualityError as InvalidRequestError).message).toContain('16777216');

    const nError = await provider
      .imageGeneration({ ...baseV35Request, n: 2 })
      .catch((caught: unknown) => caught);
    expect((nError as InvalidRequestError).message).toContain('one image per call');

    const urlError = await provider
      .imageGeneration({ ...baseV35Request, responseFormat: 'url' })
      .catch((caught: unknown) => caught);
    expect((urlError as InvalidRequestError).message).toContain('403');

    expect(fetchMock).not.toHaveBeenCalled();
  });

  const baseV35EditRequest = {
    ...baseV35Request,
    prompt: 'put a red party hat on the subject',
    image: 'aGVsbG8='
  };

  it('edits with image_url parts after the text part — raw b64 references, in order', async () => {
    const fetchMock = createV35FetchMock();
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const response = await provider.imageEdit({
      ...baseV35EditRequest,
      image: ['aGVsbG8=', 'data:image/png;base64,Zm9v', 'https://example.com/ref.jpg'],
      size: '1024x1024'
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'hy-image-v3.5-preview',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'put a red party hat on the subject' },
            { type: 'image_url', image_url: { url: 'aGVsbG8=' } },
            { type: 'image_url', image_url: { url: 'Zm9v' } },
            { type: 'image_url', image_url: { url: 'https://example.com/ref.jpg' } }
          ]
        }
      ],
      size: '1024x1024'
    });

    expect(response).toEqual({
      created: 1792796419,
      data: [{ b64_json: Buffer.from('v35bytes').toString('base64') }]
    });
  });

  it('rejects 21 references before any fetch — the v3.5 ceiling is 20', async () => {
    const fetchMock = vi.fn();
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const error = await provider
      .imageEdit({ ...baseV35EditRequest, image: Array.from({ length: 21 }, () => 'aGVsbG8=') })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const message = (error as InvalidRequestError).message;
    expect(message).toContain('21 provided, at most 20 accepted');
    expect(message).toContain('hy-image-v3.5-preview');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects mask / quality with v3.5-worded honest 400s before any fetch', async () => {
    const fetchMock = vi.fn();
    const provider = new HunyuanProvider({ fetch: fetchMock });

    const maskError = await provider
      .imageEdit({ ...baseV35EditRequest, mask: 'aGVsbG8=' })
      .catch((caught: unknown) => caught);
    expect((maskError as InvalidRequestError).message).toContain('hy-image-v3.5-preview');

    const qualityError = await provider
      .imageEdit({ ...baseV35EditRequest, quality: 'high' })
      .catch((caught: unknown) => caught);
    expect((qualityError as InvalidRequestError).message).toContain('16777216');

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('surfaces the in-band HTTP-200 error envelope and an image-less agentic answer honestly', async () => {
    const inBand = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            RequestId: 'inband-fixture-v35',
            error: { message: 'type:business, code:1002, msg:Input Prompt violates policy' }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    );
    const provider = new HunyuanProvider({ fetch: inBand });

    const inBandError = await provider
      .imageEdit(baseV35EditRequest)
      .catch((caught: unknown) => caught);
    expect((inBandError as Error).message).toContain('Hunyuan image editing failed (200)');
    expect((inBandError as Error).message).toContain('Input Prompt violates policy');

    // An agentic text-only answer (no choices[0].delta.image) must not map to
    // an empty success.
    const noImage = vi.fn(async () => v35Response({ choices: [{ index: 0, delta: { type: 'text', text: 'no' } }] }));
    const noImageError = await new HunyuanProvider({ fetch: noImage })
      .imageGeneration(baseV35Request)
      .catch((caught: unknown) => caught);
    expect((noImageError as Error).message).toContain(
      'response contained no image (choices[0].delta.image.url missing)'
    );
  });

  it('passes upstream failures through with the operation word and surfaces download failures', async () => {
    const failing = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { code: '401' }, request_id: 'rid-v35' }), {
          status: 401,
          headers: { 'content-type': 'application/json' }
        })
    );
    const provider = new HunyuanProvider({ fetch: failing });

    const error = await provider.imageGeneration(baseV35Request).catch((caught: unknown) => caught);
    expect((error as Error).message).toContain('Hunyuan image generation failed (401)');

    const deniedDownload = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) =>
      String(input).includes('.cos.')
        ? new Response('denied', { status: 403, headers: { 'content-type': 'text/plain' } })
        : v35Response()
    );
    const downloadError = await new HunyuanProvider({ fetch: deniedDownload })
      .imageEdit(baseV35EditRequest)
      .catch((caught: unknown) => caught);
    expect((downloadError as Error).message).toContain('Hunyuan image download failed (403)');
  });
});
