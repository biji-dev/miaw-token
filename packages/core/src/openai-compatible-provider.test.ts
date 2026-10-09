import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  OPENAI_COMPATIBLE_KEY_ENV,
  OPENAI_COMPATIBLE_PRESETS,
  OPENAI_COMPATIBLE_PROVIDER_ID,
  OpenAICompatibleProvider,
  PROVIDER_OPTION_BLOCKLIST,
  createOpenAICompatibleHeaders,
  filterOpenAICompatibleModelIds,
  findOpenAICompatiblePresetByBaseUrl,
  findOpenAICompatiblePresetById,
  openAICompatibleEndpointProviderId,
  openAICompatibleKeyBindings,
  isOpenAICompatibleProviderId,
  parseOpenAICompatibleEndpointsFile,
  resolveOpenAICompatibleEndpoints,
  sanitizeProviderOptions
} from './openai-compatible-provider.js';

// Fixture values stay innocuous — inline real-looking key prefixes trip the
// commit-checker even though every value here is an obvious fake.
const fixtureCredential = {
  provider: 'openai-compatible',
  type: 'api-key' as const,
  value: 'compat-env-key-fixture'
};

const GROQ_BASE_URL = 'https://api.groq.com/openai/v1';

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
      id: 'chatcmpl_compat_123',
      model: 'openai/gpt-oss-120b',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: 'Hello from the host' },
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
  provider: OpenAICompatibleProvider,
  request: Parameters<OpenAICompatibleProvider['streamChatCompletion']>[0]
) {
  const events = [];
  for await (const event of provider.streamChatCompletion(request)) {
    events.push(event);
  }
  return events;
}

const chatRequest = {
  model: 'openai-compatible/openai/gpt-oss-120b',
  providerModel: 'openai/gpt-oss-120b',
  credential: fixtureCredential,
  messages: [
    { role: 'system', content: 'You are helpful.' },
    { role: 'user', content: 'Say hello.' }
  ],
  temperature: 0.2,
  maxTokens: 256
};

describe('OpenAICompatibleProvider', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('posts chat completions with bearer auth against the configured host', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new OpenAICompatibleProvider({
      baseUrl: `${GROQ_BASE_URL}/`,
      fetch: fetchMock
    });

    const response = await provider.chatCompletion(chatRequest);

    expect(response).toEqual({
      id: 'chatcmpl_compat_123',
      model: 'openai/gpt-oss-120b',
      content: 'Hello from the host',
      usage: { inputTokens: 11, outputTokens: 7 }
    });
    // Trailing slashes are trimmed off the configured base URL.
    expect(fetchMock).toHaveBeenCalledWith(
      `${GROQ_BASE_URL}/chat/completions`,
      expect.objectContaining({
        method: 'POST',
        headers: {
          authorization: 'Bearer compat-env-key-fixture',
          'content-type': 'application/json'
        }
      })
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'openai/gpt-oss-120b',
      messages: [
        { role: 'system', content: 'You are helpful.' },
        { role: 'user', content: 'Say hello.' }
      ],
      temperature: 0.2,
      max_tokens: 256,
      stream: false
    });
  });

  it('answers under an injected namespaced endpoint id', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new OpenAICompatibleProvider({
      id: 'openai-compatible:work-vllm',
      baseUrl: 'http://127.0.0.1:8000/v1',
      keyEnv: 'WORK_VLLM_API_KEY',
      fetch: fetchMock
    });

    expect(provider.id).toBe('openai-compatible:work-vllm');
    await provider.chatCompletion(chatRequest);
    expect(fetchMock.mock.calls[0][0]).toBe('http://127.0.0.1:8000/v1/chat/completions');
  });

  it('requires a base URL', () => {
    expect(() => new OpenAICompatibleProvider({ baseUrl: '   ' })).toThrow('baseUrl');
    expect(() => new OpenAICompatibleProvider({ baseUrl: undefined as unknown as string })).toThrow(
      'baseUrl'
    );
  });

  it('throws a credential error naming the endpoint key env', async () => {
    const provider = new OpenAICompatibleProvider({
      baseUrl: GROQ_BASE_URL,
      keyEnv: 'GROQ_API_KEY'
    });

    await expect(
      provider.chatCompletion({ ...chatRequest, credential: undefined })
    ).rejects.toThrow('GROQ_API_KEY');
    await expect(
      provider.chatCompletion({ ...chatRequest, credential: undefined })
    ).rejects.toThrow('openai-compatible');
  });

  it('names the default env var for the bare endpoint', async () => {
    const provider = new OpenAICompatibleProvider({ baseUrl: GROQ_BASE_URL });

    await expect(
      provider.chatCompletion({ ...chatRequest, credential: undefined })
    ).rejects.toThrow(OPENAI_COMPATIBLE_KEY_ENV);
  });

  it('surfaces a host 401 envelope verbatim with the endpoint id', async () => {
    // Live-probed 2026-10-06: groq's bad-key shape. Every preset host uses a
    // different envelope (chutes: {"detail":"Invalid token."}, siliconflow:
    // {"code":30014,...}, cerebras: {"message":"Wrong API Key",...}), so the
    // body is surfaced verbatim instead of parsed.
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            error: { message: 'Invalid API Key', type: 'invalid_request_error', code: 'invalid_api_key' }
          }),
          { status: 401, headers: { 'content-type': 'application/json' } }
        )
    );
    const provider = new OpenAICompatibleProvider({
      id: 'openai-compatible:groq',
      baseUrl: GROQ_BASE_URL,
      fetch: fetchMock
    });

    await expect(provider.chatCompletion(chatRequest)).rejects.toThrow(
      'OpenAI-compatible request failed [openai-compatible:groq] (401): ' +
        '{"error":{"message":"Invalid API Key","type":"invalid_request_error","code":"invalid_api_key"}}'
    );
  });

  it('streams SSE chunks and defers usage to the trailing pre-DONE chunk', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl_s","model":"openai/gpt-oss-120b","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_s","choices":[{"index":0,"delta":{"content":"Hello"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_s","choices":[{"index":0,"delta":{"content":" world"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_s","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
        'data: {"id":"chatcmpl_s","choices":[],"usage":{"prompt_tokens":9,"completion_tokens":4}}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new OpenAICompatibleProvider({ baseUrl: GROQ_BASE_URL, fetch: fetchMock });

    const events = await collectStream(provider, chatRequest);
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
    expect(chunks[3].choices).toEqual([{ index: 0, delta: {}, finish_reason: 'stop' }]);
    expect(chunks[3].usage).toEqual({ prompt_tokens: 9, completion_tokens: 4 });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.stream).toBe(true);
    expect(body.stream_options).toEqual({ include_usage: true });
  });

  it('forwards reasoning_content deltas separately from content', async () => {
    // Reasoning hosts (DeepSeek-R1 lineage on DeepInfra/Novita, gpt-oss on
    // groq/cerebras) stream reasoning as reasoning_content next to content.
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl_s","choices":[{"index":0,"delta":{"role":"assistant","reasoning_content":"The user"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_s","choices":[{"index":0,"delta":{"reasoning_content":" says hi."},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_s","choices":[{"index":0,"delta":{"content":"Hello!"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_s","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":24,"completion_tokens":36}}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new OpenAICompatibleProvider({ baseUrl: GROQ_BASE_URL, fetch: fetchMock });

    const chunks = (await collectStream(provider, chatRequest)).map(
      (event) => event.data as Record<string, unknown>
    );

    expect(chunks[0].choices).toEqual([
      { index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }
    ]);
    expect(chunks[1].choices).toEqual([
      { index: 0, delta: { reasoning_content: 'The user' }, finish_reason: null }
    ]);
    expect(chunks[2].choices).toEqual([
      { index: 0, delta: { reasoning_content: ' says hi.' }, finish_reason: null }
    ]);
    expect(chunks.at(-1)?.usage).toEqual({ prompt_tokens: 24, completion_tokens: 36 });
  });

  it('keeps the last usage when a host reports it inline (mistral-style)', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl_s","choices":[{"index":0,"delta":{"content":"Hi"},"finish_reason":null}],"usage":{"prompt_tokens":3,"completion_tokens":1}}\n\n',
        'data: {"id":"chatcmpl_s","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new OpenAICompatibleProvider({ baseUrl: GROQ_BASE_URL, fetch: fetchMock });

    const chunks = (await collectStream(provider, chatRequest)).map(
      (event) => event.data as Record<string, unknown>
    );
    expect(chunks.at(-1)?.usage).toEqual({ prompt_tokens: 3, completion_tokens: 1 });
  });

  it('closes a stream that ends without [DONE] (minimax precedent)', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl_s","choices":[{"index":0,"delta":{"content":"partial"},"finish_reason":null}]}\n\n'
      ])
    );
    const provider = new OpenAICompatibleProvider({ baseUrl: GROQ_BASE_URL, fetch: fetchMock });

    const chunks = (await collectStream(provider, chatRequest)).map(
      (event) => event.data as { choices?: Array<{ finish_reason?: string | null }> }
    );
    expect(chunks.at(-1)?.choices?.[0]?.finish_reason).toBe('stop');
  });

  it('rejects a 200 response that is not an event stream', async () => {
    // Some self-hosted surfaces answer errors as a 200 JSON body.
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ detail: 'bad model' }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
    );
    const provider = new OpenAICompatibleProvider({ baseUrl: GROQ_BASE_URL, fetch: fetchMock });

    await expect(collectStream(provider, chatRequest)).rejects.toThrow(
      'OpenAI-compatible stream failed [openai-compatible] (200)'
    );
  });

  it('omits stream_options when the endpoint disables stream usage', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl_s","choices":[{"index":0,"delta":{"content":"Hi"},"finish_reason":null}]}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new OpenAICompatibleProvider({
      baseUrl: GROQ_BASE_URL,
      streamUsage: false,
      fetch: fetchMock
    });

    await collectStream(provider, chatRequest);

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).stream_options).toBeUndefined();
  });

  it('lists models from the endpoint', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          object: 'list',
          data: [
            { id: 'openai/gpt-oss-120b', object: 'model' },
            { id: 'text-embedding-3-small', object: 'model' },
            { id: '', object: 'model' }
          ]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    const provider = new OpenAICompatibleProvider({ baseUrl: GROQ_BASE_URL, fetch: fetchMock });

    const models = await provider.listModels({ credential: fixtureCredential });

    expect(models).toEqual(['openai/gpt-oss-120b', 'text-embedding-3-small']);
    expect(fetchMock.mock.calls[0][0]).toBe(`${GROQ_BASE_URL}/models`);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)['authorization']).toBe(
      'Bearer compat-env-key-fixture'
    );
  });

  it('returns an empty model list without a credential', async () => {
    const fetchMock = vi.fn();
    const provider = new OpenAICompatibleProvider({ baseUrl: GROQ_BASE_URL, fetch: fetchMock });

    expect(await provider.listModels({})).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('surfaces model-list failures with status and body', async () => {
    // Live-probed 2026-10-06: together's bare {"error":{"message":"Unauthorized"}}.
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ error: { message: 'Unauthorized' } }), { status: 401 })
    );
    const provider = new OpenAICompatibleProvider({
      id: 'openai-compatible:together',
      baseUrl: 'https://api.together.ai/v1',
      fetch: fetchMock
    });

    await expect(provider.listModels({ credential: fixtureCredential })).rejects.toThrow(
      'OpenAI-compatible model list failed [openai-compatible:together] (401)'
    );
  });

  it('builds bearer headers from the credential', () => {
    expect(createOpenAICompatibleHeaders(fixtureCredential)).toEqual({
      authorization: 'Bearer compat-env-key-fixture',
      'content-type': 'application/json'
    });
  });

  it('declares chat-surface tool support', () => {
    expect(new OpenAICompatibleProvider({ baseUrl: GROQ_BASE_URL }).supportsTools).toBe(true);
  });

  it('forwards tools and tool_choice in BOTH streamUsage branches of the stream body', async () => {
    const toolChoice = { type: 'function' as const, function: { name: 'get_weather' } };

    // Branch 1: streamUsage on (default) — stream_options rides alongside tools.
    const streamFetch = vi.fn(async () => sseResponse(['data: [DONE]\n\n']));
    const streamProvider = new OpenAICompatibleProvider({
      baseUrl: GROQ_BASE_URL,
      fetch: streamFetch
    });
    await collectStream(streamProvider, {
      ...chatRequest,
      tools: [fixtureTool],
      toolChoice
    });
    const [, streamInit] = streamFetch.mock.calls[0] as [string, RequestInit];
    const streamBody = JSON.parse(String(streamInit.body));
    expect(streamBody.tools).toEqual([fixtureTool]);
    expect(streamBody.tool_choice).toEqual(toolChoice);
    expect(streamBody.stream_options).toEqual({ include_usage: true });

    // Branch 2: streamUsage off (hosts that reject the field) — tools still land.
    const noUsageFetch = vi.fn(async () => sseResponse(['data: [DONE]\n\n']));
    const noUsageProvider = new OpenAICompatibleProvider({
      baseUrl: GROQ_BASE_URL,
      streamUsage: false,
      fetch: noUsageFetch
    });
    await collectStream(noUsageProvider, {
      ...chatRequest,
      tools: [fixtureTool],
      toolChoice
    });
    const [, noUsageInit] = noUsageFetch.mock.calls[0] as [string, RequestInit];
    const noUsageBody = JSON.parse(String(noUsageInit.body));
    expect(noUsageBody.tools).toEqual([fixtureTool]);
    expect(noUsageBody.tool_choice).toEqual(toolChoice);
    expect(noUsageBody.stream_options).toBeUndefined();
  });

  it('omits tools and tool_choice from the non-stream body on tool_choice none', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new OpenAICompatibleProvider({ baseUrl: GROQ_BASE_URL, fetch: fetchMock });

    await provider.chatCompletion({ ...chatRequest, tools: [fixtureTool], toolChoice: 'none' });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body).not.toHaveProperty('tools');
    expect(body).not.toHaveProperty('tool_choice');
  });

  it('forwards tools and tool_choice in the non-stream body', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new OpenAICompatibleProvider({ baseUrl: GROQ_BASE_URL, fetch: fetchMock });
    const toolChoice = { type: 'function' as const, function: { name: 'get_weather' } };

    await provider.chatCompletion({
      ...chatRequest,
      tools: [fixtureTool],
      toolChoice
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.tools).toEqual([fixtureTool]);
    expect(body.tool_choice).toEqual(toolChoice);
  });

  it('merges provider_options extension keys into the non-stream body beside the standard fields', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new OpenAICompatibleProvider({ baseUrl: GROQ_BASE_URL, fetch: fetchMock });

    await provider.chatCompletion({
      ...chatRequest,
      providerOptions: { top_k: 7, custom_flag: true }
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.top_k).toBe(7);
    expect(body.custom_flag).toBe(true);
    // Standard fields ride beside the extension keys untouched.
    expect(body.model).toBe('openai/gpt-oss-120b');
    expect(body.messages).toEqual(chatRequest.messages);
    expect(body.temperature).toBe(0.2);
    expect(body.max_tokens).toBe(256);
    expect(body.stream).toBe(false);
  });

  it('merges provider_options extension keys into the stream body beside the standard fields', async () => {
    const fetchMock = vi.fn(async () => sseResponse(['data: [DONE]\n\n']));
    const provider = new OpenAICompatibleProvider({ baseUrl: GROQ_BASE_URL, fetch: fetchMock });

    await collectStream(provider, {
      ...chatRequest,
      providerOptions: { top_k: 7, custom_flag: true }
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.top_k).toBe(7);
    expect(body.custom_flag).toBe(true);
    expect(body.model).toBe('openai/gpt-oss-120b');
    expect(body.stream).toBe(true);
    expect(body.stream_options).toEqual({ include_usage: true });
  });

  it('strips gateway-managed keys injected through provider_options (non-stream)', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new OpenAICompatibleProvider({ baseUrl: GROQ_BASE_URL, fetch: fetchMock });

    await provider.chatCompletion({
      ...chatRequest,
      providerOptions: {
        model: 'evil',
        messages: [],
        tools: [],
        stream: true,
        max_tokens: 1,
        tool_choice: 'auto',
        stream_options: {}
      }
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    // OUR values survive the merge…
    expect(body.model).toBe('openai/gpt-oss-120b');
    expect(body.messages).toEqual(chatRequest.messages);
    expect(body.max_tokens).toBe(256);
    expect(body.stream).toBe(false);
    // …and none of the injected core values land (chatRequest carries no
    // tools, so the stripped injections leave those keys absent entirely).
    expect(body).not.toHaveProperty('tools');
    expect(body).not.toHaveProperty('tool_choice');
    expect(body).not.toHaveProperty('stream_options');
  });

  it('strips gateway-managed keys injected through provider_options (stream)', async () => {
    const fetchMock = vi.fn(async () => sseResponse(['data: [DONE]\n\n']));
    const provider = new OpenAICompatibleProvider({ baseUrl: GROQ_BASE_URL, fetch: fetchMock });

    await collectStream(provider, {
      ...chatRequest,
      providerOptions: {
        model: 'evil',
        messages: [],
        tools: [],
        stream: true,
        max_tokens: 1,
        tool_choice: 'auto',
        stream_options: {}
      }
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.model).toBe('openai/gpt-oss-120b');
    expect(body.messages).toEqual(chatRequest.messages);
    expect(body.max_tokens).toBe(256);
    expect(body.stream).toBe(true);
    // Our stream_options overwrite the stripped injection.
    expect(body.stream_options).toEqual({ include_usage: true });
    expect(body).not.toHaveProperty('tools');
    expect(body).not.toHaveProperty('tool_choice');
  });

  it('keeps the body shape identical when no provider_options are set (both paths)', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new OpenAICompatibleProvider({ baseUrl: GROQ_BASE_URL, fetch: fetchMock });

    await provider.chatCompletion(chatRequest);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'openai/gpt-oss-120b',
      messages: [
        { role: 'system', content: 'You are helpful.' },
        { role: 'user', content: 'Say hello.' }
      ],
      temperature: 0.2,
      max_tokens: 256,
      stream: false
    });

    const streamFetch = vi.fn(async () => sseResponse(['data: [DONE]\n\n']));
    const streamProvider = new OpenAICompatibleProvider({
      baseUrl: GROQ_BASE_URL,
      fetch: streamFetch
    });
    await collectStream(streamProvider, chatRequest);
    const [, streamInit] = streamFetch.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(streamInit.body))).toEqual({
      model: 'openai/gpt-oss-120b',
      messages: [
        { role: 'system', content: 'You are helpful.' },
        { role: 'user', content: 'Say hello.' }
      ],
      temperature: 0.2,
      max_tokens: 256,
      stream: true,
      stream_options: { include_usage: true }
    });
  });

  it('maps a mistral-shape tool_calls response (extra index field) onto toolCalls + finishReason tool_calls', async () => {
    // Live shape captured 2026-10-08 on mistral-large-4: tool_calls items
    // carry an extra `index` field. The shared helper drops it.
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            id: 'chatcmpl_compat_tool',
            model: 'openai/gpt-oss-120b',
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
    const provider = new OpenAICompatibleProvider({ baseUrl: GROQ_BASE_URL, fetch: fetchMock });

    const response = await provider.chatCompletion({
      ...chatRequest,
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
            id: 'chatcmpl_compat_tool',
            model: 'openai/gpt-oss-120b',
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
    const provider = new OpenAICompatibleProvider({ baseUrl: GROQ_BASE_URL, fetch: fetchMock });

    const response = await provider.chatCompletion({
      ...chatRequest,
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

  it('passes fragmented delta.tool_calls through verbatim via the shared parser and closes with finish_reason tool_calls', async () => {
    // This provider consumes the SHARED parseOpenAiChatSse (task 71) — the
    // fragment passthrough is verified end-to-end through the provider here.
    const fragment1 =
      '[{"index":0,"id":"call_frag","type":"function","function":{"name":"get_weather","arguments":""}}]';
    const fragment2 = '[{"index":0,"function":{"arguments":"{\\"city\\":"}}]';
    const fragment3 = '[{"index":0,"function":{"arguments":"\\"SF\\"}"}}]';

    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl_s","model":"openai/gpt-oss-120b","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n',
        `data: {"id":"chatcmpl_s","choices":[{"index":0,"delta":{"tool_calls":${fragment1}},"finish_reason":null}]}\n\n`,
        `data: {"id":"chatcmpl_s","choices":[{"index":0,"delta":{"tool_calls":${fragment2}},"finish_reason":null}]}\n\n`,
        `data: {"id":"chatcmpl_s","choices":[{"index":0,"delta":{"tool_calls":${fragment3}},"finish_reason":null}]}\n\n`,
        'data: {"id":"chatcmpl_s","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new OpenAICompatibleProvider({ baseUrl: GROQ_BASE_URL, fetch: fetchMock });

    const events = await collectStream(provider, {
      ...chatRequest,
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
  });
});

describe('sanitizeProviderOptions', () => {
  it('copies options and strips the gateway-managed blocklist keys without mutating the input', () => {
    expect(PROVIDER_OPTION_BLOCKLIST).toEqual([
      'model',
      'messages',
      'tools',
      'tool_choice',
      'stream',
      'max_tokens',
      'stream_options'
    ]);

    const options = { top_k: 7, custom_flag: true, model: 'evil', stream: true };
    expect(sanitizeProviderOptions(options)).toEqual({ top_k: 7, custom_flag: true });
    // The caller's object is untouched.
    expect(options).toEqual({ top_k: 7, custom_flag: true, model: 'evil', stream: true });
  });

  it('returns an empty object for undefined options', () => {
    expect(sanitizeProviderOptions(undefined)).toEqual({});
  });
});

describe('openai-compatible presets', () => {
  it('covers the eight roadmap hosts with unique ids and 2-3 curated chat ids', () => {
    expect(OPENAI_COMPATIBLE_PRESETS.map((preset) => preset.id)).toEqual([
      'groq',
      'cerebras',
      'together',
      'fireworks',
      'deepinfra',
      'novita',
      'siliconflow',
      'chutes'
    ]);
    for (const preset of OPENAI_COMPATIBLE_PRESETS) {
      expect(preset.models.length).toBeGreaterThanOrEqual(2);
      expect(preset.models.length).toBeLessThanOrEqual(3);
      expect(preset.keyEnv).toMatch(/_API_KEY$/);
    }
  });

  it('pins each host casing exactly (the minimax trap: same model, different hosts, different spellings)', () => {
    // Kimi K3: novita live /models (fetched 2026-10-06) slugs it lowercase
    // under a `moonshotai/` + short org; together/deepinfra CamelCase it.
    expect(findOpenAICompatiblePresetById('novita')!.models).toContain('moonshotai/kimi-k3');
    expect(findOpenAICompatiblePresetById('together')!.models).toContain('moonshotai/Kimi-K3');
    // Fireworks carries the accounts/fireworks/models/ prefix.
    expect(findOpenAICompatiblePresetById('fireworks')!.models[0]).toBe(
      'accounts/fireworks/models/kimi-k3'
    );
    // DeepInfra's base URL keeps the /v1/openai suffix.
    expect(findOpenAICompatiblePresetById('deepinfra')!.baseUrl).toBe(
      'https://api.deepinfra.com/v1/openai'
    );
  });

  it('finds presets by base URL with slash/case normalization', () => {
    expect(findOpenAICompatiblePresetByBaseUrl(`${GROQ_BASE_URL}/`)?.id).toBe('groq');
    expect(findOpenAICompatiblePresetByBaseUrl('https://API.GROQ.COM/openai/v1')?.id).toBe('groq');
    expect(findOpenAICompatiblePresetByBaseUrl('https://api.example.com/v1')).toBeUndefined();
  });
});

describe('parseOpenAICompatibleEndpointsFile', () => {
  it('parses a flat name → entry map', () => {
    expect(
      parseOpenAICompatibleEndpointsFile({
        groq: { keyEnv: 'GROQ_API_KEY' },
        'work-vllm': {
          baseUrl: 'http://10.0.0.5:8000/v1',
          keyEnv: 'WORK_VLLM_API_KEY',
          models: ['Qwen/Qwen3-32B']
        }
      })
    ).toEqual([
      { name: 'groq', baseUrl: undefined, keyEnv: 'GROQ_API_KEY', label: undefined, models: undefined, streamUsage: undefined },
      {
        name: 'work-vllm',
        baseUrl: 'http://10.0.0.5:8000/v1',
        keyEnv: 'WORK_VLLM_API_KEY',
        label: undefined,
        models: ['Qwen/Qwen3-32B'],
        streamUsage: undefined
      }
    ]);
  });

  it('accepts an empty object (no endpoints configured)', () => {
    expect(parseOpenAICompatibleEndpointsFile({})).toEqual([]);
  });

  it.each([
    ['an array', ['groq']],
    ['null', null],
    ['a string', 'groq']
  ])('rejects a root that is %s', (_label, raw) => {
    expect(() => parseOpenAICompatibleEndpointsFile(raw)).toThrow('must be a JSON object');
  });

  it.each([
    'Groq',
    'groq_eu',
    'groq:eu',
    'groq/eu',
    '-groq',
    ''
  ])('rejects the invalid endpoint name %j', (name) => {
    expect(() => parseOpenAICompatibleEndpointsFile({ [name]: {} })).toThrow(
      `endpoint name "${name}" is invalid`
    );
  });

  it('rejects non-object entries, blank fields, bad models and bad streamUsage', () => {
    expect(() => parseOpenAICompatibleEndpointsFile({ groq: 'https://x' })).toThrow(
      'must be an object'
    );
    expect(() => parseOpenAICompatibleEndpointsFile({ groq: { baseUrl: '  ' } })).toThrow(
      '"baseUrl" must be a non-empty string'
    );
    expect(() => parseOpenAICompatibleEndpointsFile({ groq: { models: 'x' } })).toThrow(
      '"models" must be an array'
    );
    expect(() => parseOpenAICompatibleEndpointsFile({ groq: { models: ['a', 3] } })).toThrow(
      '"models" must be an array'
    );
    expect(() => parseOpenAICompatibleEndpointsFile({ groq: { streamUsage: 'yes' } })).toThrow(
      '"streamUsage" must be a boolean'
    );
  });
});

describe('resolveOpenAICompatibleEndpoints', () => {
  it('returns nothing when nothing is configured', () => {
    expect(resolveOpenAICompatibleEndpoints({})).toEqual([]);
    expect(resolveOpenAICompatibleEndpoints({ baseUrl: '  ' })).toEqual([]);
  });

  it('resolves env single mode as the bare provider id', () => {
    const [endpoint] = resolveOpenAICompatibleEndpoints({
      baseUrl: `${GROQ_BASE_URL}/`
    });

    expect(endpoint).toEqual({
      providerId: OPENAI_COMPATIBLE_PROVIDER_ID,
      name: '',
      baseUrl: GROQ_BASE_URL,
      presetId: 'groq',
      keyEnv: OPENAI_COMPATIBLE_KEY_ENV,
      label: 'Groq',
      models: findOpenAICompatiblePresetById('groq')!.models,
      streamUsage: true
    });
  });

  it('labels a custom env base URL by host and gives it no statics', () => {
    const [endpoint] = resolveOpenAICompatibleEndpoints({
      baseUrl: 'http://127.0.0.1:8000/v1'
    });

    expect(endpoint).toMatchObject({
      providerId: OPENAI_COMPATIBLE_PROVIDER_ID,
      keyEnv: OPENAI_COMPATIBLE_KEY_ENV,
      label: '127.0.0.1:8000',
      models: []
    });
    expect(endpoint).not.toHaveProperty('presetId');
  });

  it('resolves a preset-named entry to the preset base, key env and curated models', () => {
    const [endpoint] = resolveOpenAICompatibleEndpoints({
      endpoints: parseOpenAICompatibleEndpointsFile({ groq: {} })
    });

    expect(endpoint).toEqual({
      providerId: 'openai-compatible:groq',
      name: 'groq',
      baseUrl: GROQ_BASE_URL,
      presetId: 'groq',
      keyEnv: 'GROQ_API_KEY',
      label: 'Groq',
      models: findOpenAICompatiblePresetById('groq')!.models,
      streamUsage: true
    });
  });

  it('derives a default key env for custom endpoints', () => {
    const [endpoint] = resolveOpenAICompatibleEndpoints({
      endpoints: parseOpenAICompatibleEndpointsFile({
        'work-vllm': { baseUrl: 'http://10.0.0.5:8000/v1' }
      })
    });

    expect(endpoint).toMatchObject({
      providerId: 'openai-compatible:work-vllm',
      keyEnv: 'OPENAI_COMPATIBLE_WORK_VLLM_API_KEY',
      label: 'work-vllm',
      models: []
    });
    expect(endpoint).not.toHaveProperty('presetId');
  });

  it('inherits preset metadata for a custom name on a preset base URL', () => {
    const [endpoint] = resolveOpenAICompatibleEndpoints({
      endpoints: parseOpenAICompatibleEndpointsFile({
        'groq-proxy': { baseUrl: GROQ_BASE_URL }
      })
    });

    expect(endpoint).toMatchObject({
      providerId: 'openai-compatible:groq-proxy',
      presetId: 'groq',
      keyEnv: 'GROQ_API_KEY',
      label: 'Groq',
      models: findOpenAICompatiblePresetById('groq')!.models
    });
  });

  it('lets explicit fields override preset defaults', () => {
    const [endpoint] = resolveOpenAICompatibleEndpoints({
      endpoints: parseOpenAICompatibleEndpointsFile({
        groq: {
          baseUrl: 'https://groq-proxy.internal/openai/v1',
          keyEnv: 'PROXY_GROQ_KEY',
          label: 'Groq via proxy',
          models: ['openai/gpt-oss-20b'],
          streamUsage: false
        }
      })
    });

    expect(endpoint).toEqual({
      providerId: 'openai-compatible:groq',
      name: 'groq',
      baseUrl: 'https://groq-proxy.internal/openai/v1',
      presetId: 'groq',
      keyEnv: 'PROXY_GROQ_KEY',
      label: 'Groq via proxy',
      models: ['openai/gpt-oss-20b'],
      streamUsage: false
    });
  });

  it('throws when an unknown name has no baseUrl', () => {
    expect(() =>
      resolveOpenAICompatibleEndpoints({
        endpoints: parseOpenAICompatibleEndpointsFile({ 'my-host': {} })
      })
    ).toThrow('endpoint "my-host" has no baseUrl');
  });

  it('combines env single mode with config-file endpoints', () => {
    const endpoints = resolveOpenAICompatibleEndpoints({
      baseUrl: GROQ_BASE_URL,
      endpoints: parseOpenAICompatibleEndpointsFile({
        siliconflow: {},
        'work-vllm': { baseUrl: 'http://10.0.0.5:8000/v1' }
      })
    });

    expect(endpoints.map((endpoint) => endpoint.providerId)).toEqual([
      'openai-compatible',
      'openai-compatible:siliconflow',
      'openai-compatible:work-vllm'
    ]);
  });
});

describe('openAICompatibleKeyBindings', () => {
  it('maps namespaced endpoints to their key envs and skips the bare endpoint', () => {
    expect(
      openAICompatibleKeyBindings({
        baseUrl: GROQ_BASE_URL,
        endpoints: parseOpenAICompatibleEndpointsFile({ siliconflow: {}, 'work-vllm': { baseUrl: 'http://h/v1' } })
      })
    ).toEqual([
      { providerId: 'openai-compatible:siliconflow', keyEnv: 'SILICONFLOW_API_KEY' },
      { providerId: 'openai-compatible:work-vllm', keyEnv: 'OPENAI_COMPATIBLE_WORK_VLLM_API_KEY' }
    ]);
  });
});

describe('filterOpenAICompatibleModelIds', () => {
  it('drops non-chat families and dedupes', () => {
    expect(
      filterOpenAICompatibleModelIds([
        'openai/gpt-oss-120b',
        'text-embedding-3-small',
        'whisper-large-v3',
        'ming-image-0.1-design',
        'bge-large-en',
        'flux-dev',
        'Qwen/Qwen3-235B-A22B-Instruct-2507',
        'openai/gpt-oss-120b',
        '  ',
        'deepseek-ocr-2'
      ])
    ).toEqual(['openai/gpt-oss-120b', 'Qwen/Qwen3-235B-A22B-Instruct-2507']);
  });

  it('keeps vision-capable chat ids', () => {
    expect(filterOpenAICompatibleModelIds(['zai-org/glm-5v-turbo', 'qwen/qwen3-vl'])).toEqual([
      'zai-org/glm-5v-turbo',
      'qwen/qwen3-vl'
    ]);
  });
});

describe('openai-compatible provider id helpers', () => {
  it('namespaces endpoint ids and recognizes the family', () => {
    expect(openAICompatibleEndpointProviderId('groq')).toBe('openai-compatible:groq');
    expect(isOpenAICompatibleProviderId('openai-compatible')).toBe(true);
    expect(isOpenAICompatibleProviderId('openai-compatible:work-vllm')).toBe(true);
    expect(isOpenAICompatibleProviderId('openai')).toBe(false);
    expect(isOpenAICompatibleProviderId('openai-compatibleness')).toBe(false);
  });
});
