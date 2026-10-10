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
