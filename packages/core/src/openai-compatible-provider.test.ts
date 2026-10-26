import { afterEach, describe, expect, it, vi } from 'vitest';
import { InvalidRequestError, ProviderCredentialMissingError } from './errors.js';
import {
  OPENAI_COMPATIBLE_IMAGE_DIALECTS,
  OPENAI_COMPATIBLE_IMAGE_EDIT_DIALECTS,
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
  openAICompatibleEndpointSupportsImageEdits,
  openAICompatibleEndpointSupportsImages,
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

describe('OpenAICompatibleProvider imageGeneration', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // Named-const fixture (commit-checker rule: no inline fake-key strings).
  const apiKey = {
    provider: 'openai-compatible',
    type: 'api-key' as const,
    value: 'compat-image-key-fixture'
  };
  // Injected clock — a synthesized `created` is Math.floor(FIXED_NOW / 1000).
  const FIXED_NOW = 1_700_000_000_000;
  const SYNTHESIZED_CREATED = 1_700_000_000;

  const TOGETHER_CDN_URL = 'https://together-cdn.example/img.png';
  const SILICONFLOW_CDN_URL = 'https://sf-cdn.example/img.png';

  // Envelope builders per dialect (spec fixtures; shallow top-level merges —
  // the nim image-suite override pattern).
  function togetherImageResponse(overrides?: Record<string, unknown>): Response {
    return new Response(
      JSON.stringify({
        id: 'img-1',
        model: 'black-forest-labs/FLUX.1-schnell-Free',
        object: 'list',
        data: [{ index: 0, b64_json: 'QUJD', type: 'b64_json' }],
        ...overrides
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }

  function siliconflowImageResponse(overrides?: Record<string, unknown>): Response {
    return new Response(
      JSON.stringify({
        images: [{ url: SILICONFLOW_CDN_URL }],
        timings: { inference: 1.2 },
        seed: 7,
        ...overrides
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }

  function novitaImageResponse(overrides?: Record<string, unknown>): Response {
    return new Response(
      JSON.stringify({
        created: 1789642354,
        data: [{ b64_json: 'QUJD' }],
        output_format: 'png',
        size: null,
        usage: { total_tokens: 16384 },
        model: 'Ming-Image-0.1-Design',
        id: 'n1',
        ...overrides
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }

  /** Bare OpenAI `data[]` shape — the passthrough host's contract. */
  function openAIImageResponse(): Response {
    return new Response(JSON.stringify({ data: [{ b64_json: 'QUJD' }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  }

  function bytesResponse(bytes: Uint8Array<ArrayBuffer>): Response {
    return new Response(bytes, {
      status: 200,
      headers: { 'content-type': 'application/octet-stream' }
    });
  }

  function baseImageRequest(providerModel: string) {
    return {
      model: providerModel,
      providerModel,
      credential: apiKey,
      prompt: 'a red cube on white background'
    };
  }

  // One constructor per dialect (the spec sample shape); `now` is injected so
  // every synthesized `created` is deterministic.
  function togetherProvider(fetchSpy: typeof fetch): OpenAICompatibleProvider {
    return new OpenAICompatibleProvider({
      id: 'openai-compatible',
      baseUrl: 'https://api.together.ai/v1',
      keyEnv: 'TOGETHER_API_KEY',
      presetId: 'together',
      fetch: fetchSpy,
      now: () => FIXED_NOW
    });
  }

  function siliconflowProvider(fetchSpy: typeof fetch): OpenAICompatibleProvider {
    return new OpenAICompatibleProvider({
      id: 'openai-compatible',
      baseUrl: 'https://api.siliconflow.com/v1',
      keyEnv: 'SILICONFLOW_API_KEY',
      presetId: 'siliconflow',
      fetch: fetchSpy,
      now: () => FIXED_NOW
    });
  }

  function novitaProvider(fetchSpy: typeof fetch): OpenAICompatibleProvider {
    return new OpenAICompatibleProvider({
      id: 'openai-compatible',
      baseUrl: 'https://api.novita.ai/v3/openai',
      keyEnv: 'NOVITA_API_KEY',
      presetId: 'novita',
      fetch: fetchSpy,
      now: () => FIXED_NOW
    });
  }

  function passthroughProvider(fetchSpy: typeof fetch): OpenAICompatibleProvider {
    // No presetId — a custom/self-hosted host on the OpenAI passthrough
    // dialect; the named id mirrors the config-file endpoint lane.
    return new OpenAICompatibleProvider({
      id: 'openai-compatible:vllm',
      baseUrl: 'https://vllm.internal:8000/v1',
      keyEnv: 'OPENAI_COMPATIBLE_VLLM_API_KEY',
      fetch: fetchSpy,
      now: () => FIXED_NOW
    });
  }

  it('posts to the together images endpoint with Bearer auth and the together response_format enum', async () => {
    const fetchSpy = vi.fn(async () => togetherImageResponse());
    const provider = togetherProvider(fetchSpy);

    await provider.imageGeneration(baseImageRequest('black-forest-labs/FLUX.1-schnell-Free'));

    expect(fetchSpy.mock.calls[0][0]).toBe('https://api.together.ai/v1/images/generations');
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://api.together.ai/v1/images/generations',
      expect.objectContaining({
        method: 'POST',
        headers: {
          authorization: 'Bearer compat-image-key-fixture',
          'content-type': 'application/json'
        }
      })
    );
    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    // Exact key set: omitted size → 1024×1024 sent explicit (together's own
    // default), schnell's per-model steps constant, native n, and together's
    // OWN "base64" enum (b64_json is not a together spelling). No
    // size/image_size/guidance_scale/seed/output_format keys exist.
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'black-forest-labs/FLUX.1-schnell-Free',
      prompt: 'a red cube on white background',
      width: 1024,
      height: 1024,
      steps: 4,
      n: 1,
      response_format: 'base64'
    });
  });

  it('forwards a WxH size verbatim as width/height on together (no snapping)', async () => {
    const fetchSpy = vi.fn(async () => togetherImageResponse());
    const provider = togetherProvider(fetchSpy);

    await provider.imageGeneration({
      ...baseImageRequest('black-forest-labs/FLUX.1-schnell-Free'),
      size: '1344x768'
    });

    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.width).toBe(1344);
    expect(body.height).toBe(768);
  });

  it('routes FLUX.2-dev to the 20-step per-model constant', async () => {
    const fetchSpy = vi.fn(async () => togetherImageResponse());
    const provider = togetherProvider(fetchSpy);

    await provider.imageGeneration(baseImageRequest('black-forest-labs/FLUX.2-dev'));

    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).steps).toBe(20);
  });

  it('forwards responseFormat url as the together "url" enum value', async () => {
    const fetchSpy = vi.fn(async () => togetherImageResponse());
    const provider = togetherProvider(fetchSpy);

    await provider.imageGeneration({
      ...baseImageRequest('black-forest-labs/FLUX.1-schnell-Free'),
      responseFormat: 'url'
    });

    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).response_format).toBe('url');
  });

  it('forwards output_format on together when set and leaves the key absent when unset', async () => {
    const withSpy = vi.fn(async () => togetherImageResponse());
    await togetherProvider(withSpy).imageGeneration({
      ...baseImageRequest('black-forest-labs/FLUX.1-schnell-Free'),
      outputFormat: 'png'
    });
    const [, withInit] = withSpy.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(withInit.body)).output_format).toBe('png');

    const withoutSpy = vi.fn(async () => togetherImageResponse());
    await togetherProvider(withoutSpy).imageGeneration(
      baseImageRequest('black-forest-labs/FLUX.1-schnell-Free')
    );
    const [, withoutInit] = withoutSpy.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(withoutInit.body))).not.toHaveProperty('output_format');
  });

  it('accepts n 4 and rejects n 5 / n 0 naming the value, the cap and native n serving', async () => {
    const fetchSpy = vi.fn(async () => togetherImageResponse());
    const provider = togetherProvider(fetchSpy);

    const ok = await provider.imageGeneration({
      ...baseImageRequest('black-forest-labs/FLUX.1-schnell-Free'),
      n: 4
    });
    expect(ok.data).toHaveLength(1);
    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).n).toBe(4);

    for (const n of [5, 0]) {
      const error = await provider
        .imageGeneration({ ...baseImageRequest('black-forest-labs/FLUX.1-schnell-Free'), n })
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(InvalidRequestError);
      const requestError = error as InvalidRequestError;
      expect(requestError.message).toBe(
        `Invalid n ${n} for OpenAI-compatible image generation [openai-compatible] — ` +
          'n is forwarded as the native `n` parameter, capped at 4 — see ' +
          'docs/OPENAI-COMPATIBLE-GUIDE.md#image-generation.'
      );
      expect(requestError.statusCode).toBe(400);
      expect(requestError.code).toBe('invalid_request');
    }
    // The over-cap rejections happen before any fetch — only n 4 hit the wire.
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('rejects quality before any fetch — no OpenAI-compatible host exposes a quality knob', async () => {
    const fetchSpy = vi.fn();
    const provider = togetherProvider(fetchSpy);

    const error = await provider
      .imageGeneration({ ...baseImageRequest('black-forest-labs/FLUX.1-schnell-Free'), quality: 'high' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toBe(
      'OpenAI-compatible image generation [openai-compatible] does not support the "quality" parameter — ' +
        'OpenAI-compatible image hosts expose no quality knob (dialects translate size, n and ' +
        'steps instead) — see docs/OPENAI-COMPATIBLE-GUIDE.md#image-generation.'
    );
    expect(requestError.statusCode).toBe(400);
    expect(requestError.code).toBe('invalid_request');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects a malformed size naming the received value and the WxH form', async () => {
    const fetchSpy = vi.fn();
    const provider = togetherProvider(fetchSpy);

    const error = await provider
      .imageGeneration({ ...baseImageRequest('black-forest-labs/FLUX.1-schnell-Free'), size: 'big' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toBe(
      'Invalid size "big" for OpenAI-compatible image generation — expected "WxH" — two integer ' +
        'pixel dimensions, e.g. "1024x1024" — see docs/OPENAI-COMPATIBLE-GUIDE.md#image-generation.'
    );
    expect(requestError.statusCode).toBe(400);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('maps the together b64 envelope and synthesizes created from the clock (together sends none)', async () => {
    const fetchSpy = vi.fn(async () => togetherImageResponse());
    const provider = togetherProvider(fetchSpy);

    const response = await provider.imageGeneration(
      baseImageRequest('black-forest-labs/FLUX.1-schnell-Free')
    );

    expect(response).toEqual({ created: SYNTHESIZED_CREATED, data: [{ b64_json: 'QUJD' }] });
  });

  it('downloads url items for b64 clients with the CDN-required user-agent header', async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(
        togetherImageResponse({ data: [{ index: 0, url: TOGETHER_CDN_URL, type: 'url' }] })
      )
      .mockResolvedValueOnce(bytesResponse(new Uint8Array([1, 2, 3])));
    const provider = togetherProvider(fetchSpy);

    const response = await provider.imageGeneration(
      baseImageRequest('black-forest-labs/FLUX.1-schnell-Free')
    );

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(fetchSpy.mock.calls[1][0]).toBe(TOGETHER_CDN_URL);
    // Together's CDN 403s a blank UA (node fetch sends none) — the explicit
    // gateway UA is the exact value the downloader sets.
    const [, downloadInit] = fetchSpy.mock.calls[1] as [string, RequestInit];
    expect(downloadInit.headers).toEqual({ 'user-agent': 'miaw-token-gateway' });
    // The downloaded bytes ride back base64'd, replacing the url.
    expect(response).toEqual({ created: SYNTHESIZED_CREATED, data: [{ b64_json: 'AQID' }] });
  });

  it('keeps url items for url clients without any download fetch', async () => {
    const fetchSpy = vi.fn(async () =>
      togetherImageResponse({ data: [{ index: 0, url: TOGETHER_CDN_URL, type: 'url' }] })
    );
    const provider = togetherProvider(fetchSpy);

    const response = await provider.imageGeneration({
      ...baseImageRequest('black-forest-labs/FLUX.1-schnell-Free'),
      responseFormat: 'url'
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(response).toEqual({ created: SYNTHESIZED_CREATED, data: [{ url: TOGETHER_CDN_URL }] });
  });

  it('surfaces a host 404 verbatim with the endpoint id — bare and named forms', async () => {
    const notFoundBody = '{"error":{"message":"Model not found: FLUX.1-schnell-Free"}}';

    const bareSpy = vi.fn(
      async () =>
        new Response(notFoundBody, { status: 404, headers: { 'content-type': 'application/json' } })
    );
    const bareError = await togetherProvider(bareSpy)
      .imageGeneration(baseImageRequest('black-forest-labs/FLUX.1-schnell-Free'))
      .catch((caught: unknown) => caught);
    expect((bareError as Error).message).toBe(
      `OpenAI-compatible image generation failed [openai-compatible] (404): ${notFoundBody}`
    );

    const namedSpy = vi.fn(
      async () =>
        new Response(notFoundBody, { status: 404, headers: { 'content-type': 'application/json' } })
    );
    const namedProvider = new OpenAICompatibleProvider({
      id: 'openai-compatible:together',
      baseUrl: 'https://api.together.ai/v1',
      keyEnv: 'TOGETHER_API_KEY',
      presetId: 'together',
      fetch: namedSpy,
      now: () => FIXED_NOW
    });
    const namedError = await namedProvider
      .imageGeneration(baseImageRequest('black-forest-labs/FLUX.1-schnell-Free'))
      .catch((caught: unknown) => caught);
    expect((namedError as Error).message).toBe(
      `OpenAI-compatible image generation failed [openai-compatible:together] (404): ${notFoundBody}`
    );
  });

  it('posts the siliconflow dialect body — image_size + batch_size, no response_format/size/n/steps', async () => {
    const fetchSpy = vi.fn(async () => siliconflowImageResponse());
    const provider = siliconflowProvider(fetchSpy);

    await provider.imageGeneration(baseImageRequest('black-forest-labs/FLUX.1-schnell'));

    expect(fetchSpy.mock.calls[0][0]).toBe('https://api.siliconflow.com/v1/images/generations');
    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    // Exact key set: image_size is REQUIRED upstream (their 1024x1024 default
    // sent explicit), schnell has no steps entry (only FLUX.1-dev does), 'never'
    // response_format (upstream is URL-only), and batch_size carries the count.
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'black-forest-labs/FLUX.1-schnell',
      prompt: 'a red cube on white background',
      image_size: '1024x1024',
      batch_size: 1
    });
  });

  it('snaps off-preset sizes to the nearest image_size preset in log space', async () => {
    const fetchSpy = vi.fn(async () => siliconflowImageResponse());
    const provider = siliconflowProvider(fetchSpy);

    await provider.imageGeneration({
      ...baseImageRequest('black-forest-labs/FLUX.1-schnell'),
      size: '1024x768'
    });

    // Computed, not guessed: in (ln W, ln H)² space '1024x768' ties '1024x1024'
    // and '1024x576' EXACTLY (both 0.08276097481015166 — ln(1024/768)² and
    // ln(768/576)² are the same ln(4/3)²), and the strict `<` keeps the EARLIER
    // list entry → '1024x1024'.
    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).image_size).toBe('1024x1024');

    // A clean non-tie proves real snapping, not the tie rule: '512x512' is
    // nearest '768x512' (0.1644 vs 0.2472+ for everything else).
    const snapSpy = vi.fn(async () => siliconflowImageResponse());
    await siliconflowProvider(snapSpy).imageGeneration({
      ...baseImageRequest('black-forest-labs/FLUX.1-schnell'),
      size: '512x512'
    });
    const [, snapInit] = snapSpy.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(snapInit.body)).image_size).toBe('768x512');
  });

  it('translates n 4 to batch_size 4 and rejects n 5 naming batch_size and the cap', async () => {
    const fetchSpy = vi.fn(async () => siliconflowImageResponse());
    const provider = siliconflowProvider(fetchSpy);

    const ok = await provider.imageGeneration({
      ...baseImageRequest('black-forest-labs/FLUX.1-schnell'),
      n: 4
    });
    expect(ok.data).toHaveLength(1);
    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).batch_size).toBe(4);

    const error = await provider
      .imageGeneration({ ...baseImageRequest('black-forest-labs/FLUX.1-schnell'), n: 5 })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toBe(
      'Invalid n 5 for OpenAI-compatible image generation [openai-compatible] — n maps to ' +
        '`batch_size`, capped at 4 — see docs/OPENAI-COMPATIBLE-GUIDE.md#image-generation.'
    );
    expect(requestError.statusCode).toBe(400);
  });

  it('routes FLUX.1-dev to the num_inference_steps param with its 20-step constant', async () => {
    const fetchSpy = vi.fn(async () => siliconflowImageResponse());
    const provider = siliconflowProvider(fetchSpy);

    await provider.imageGeneration(baseImageRequest('black-forest-labs/FLUX.1-dev'));

    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    // The steps PARAM itself differs from together's `steps`.
    expect(body.num_inference_steps).toBe(20);
    expect(body).not.toHaveProperty('steps');
  });

  it('maps the siliconflow images[] envelope, downloads urls for b64 clients, drops timings/seed', async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(siliconflowImageResponse())
      .mockResolvedValueOnce(bytesResponse(new Uint8Array([4, 5, 6])));
    const provider = siliconflowProvider(fetchSpy);

    const response = await provider.imageGeneration(
      baseImageRequest('black-forest-labs/FLUX.1-schnell')
    );

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(fetchSpy.mock.calls[1][0]).toBe(SILICONFLOW_CDN_URL);
    // Their own {images, timings, seed} envelope maps onto OpenAI data[] with
    // the extras dropped and created synthesized (siliconflow sends none).
    expect(response).toEqual({
      created: SYNTHESIZED_CREATED,
      data: [{ b64_json: Buffer.from(new Uint8Array([4, 5, 6])).toString('base64') }]
    });
  });

  it('downloads every batch_size image keeping envelope order', async () => {
    const firstUrl = 'https://sf-cdn.example/img-0.png';
    const secondUrl = 'https://sf-cdn.example/img-1.png';
    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === firstUrl) {
        return bytesResponse(new Uint8Array([1]));
      }
      if (url === secondUrl) {
        return bytesResponse(new Uint8Array([2]));
      }
      return siliconflowImageResponse({ images: [{ url: firstUrl }, { url: secondUrl }] });
    });
    const provider = siliconflowProvider(fetchSpy);

    const response = await provider.imageGeneration({
      ...baseImageRequest('black-forest-labs/FLUX.1-schnell'),
      n: 2
    });

    // 1 POST + 2 downloads, downloads in envelope order.
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(fetchSpy.mock.calls[1][0]).toBe(firstUrl);
    expect(fetchSpy.mock.calls[2][0]).toBe(secondUrl);
    expect(response).toEqual({
      created: SYNTHESIZED_CREATED,
      data: [
        { b64_json: Buffer.from(new Uint8Array([1])).toString('base64') },
        { b64_json: Buffer.from(new Uint8Array([2])).toString('base64') }
      ]
    });
  });

  it('rejects quality on siliconflow with the same message shape as together', async () => {
    const fetchSpy = vi.fn();
    const provider = siliconflowProvider(fetchSpy);

    const error = await provider
      .imageGeneration({ ...baseImageRequest('black-forest-labs/FLUX.1-schnell'), quality: 'high' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    expect((error as InvalidRequestError).message).toBe(
      'OpenAI-compatible image generation [openai-compatible] does not support the "quality" parameter — ' +
        'OpenAI-compatible image hosts expose no quality knob (dialects translate size, n and ' +
        'steps instead) — see docs/OPENAI-COMPATIBLE-GUIDE.md#image-generation.'
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('posts to the novita SPLIT image-plane base, never the chat base', async () => {
    const fetchSpy = vi.fn(async () => novitaImageResponse());
    const provider = novitaProvider(fetchSpy);

    await provider.imageGeneration(baseImageRequest('ming-image-0.1-design'));

    // The chat preset base is https://api.novita.ai/v3/openai — images answer
    // on the /openai/v1 plane (imageBaseUrl override).
    expect(fetchSpy.mock.calls[0][0]).toBe('https://api.novita.ai/openai/v1/images/generations');
  });

  it('posts the novita OpenAI-enum body without size/width/height/batch_size/steps keys', async () => {
    const fetchSpy = vi.fn(async () => novitaImageResponse());
    const provider = novitaProvider(fetchSpy);

    await provider.imageGeneration(baseImageRequest('ming-image-0.1-design'));

    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    // response_format is the STANDARD OpenAI enum verbatim here; size omitted
    // → key absent (ming's "auto" default applies upstream).
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'ming-image-0.1-design',
      prompt: 'a red cube on white background',
      response_format: 'b64_json'
    });
  });

  it('passes novita size verbatim — WxH strings and "auto" alike', async () => {
    const pixelSpy = vi.fn(async () => novitaImageResponse());
    await novitaProvider(pixelSpy).imageGeneration({
      ...baseImageRequest('ming-image-0.1-design'),
      size: '2048x2048'
    });
    const [, pixelInit] = pixelSpy.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(pixelInit.body)).size).toBe('2048x2048');

    const autoSpy = vi.fn(async () => novitaImageResponse());
    await novitaProvider(autoSpy).imageGeneration({
      ...baseImageRequest('ming-image-0.1-design'),
      size: 'auto'
    });
    const [, autoInit] = autoSpy.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(autoInit.body)).size).toBe('auto');
  });

  it('forwards output_format jpeg on novita (png/jpeg documented)', async () => {
    const fetchSpy = vi.fn(async () => novitaImageResponse());
    const provider = novitaProvider(fetchSpy);

    await provider.imageGeneration({
      ...baseImageRequest('ming-image-0.1-design'),
      outputFormat: 'jpeg'
    });

    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).output_format).toBe('jpeg');
  });

  it('serves n 2 with two sequential novita calls, no n key, items in order', async () => {
    const fetchSpy = vi.fn(async () => novitaImageResponse());
    const provider = novitaProvider(fetchSpy);

    const response = await provider.imageGeneration({
      ...baseImageRequest('ming-image-0.1-design'),
      n: 2
    });

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    const [, firstInit] = fetchSpy.mock.calls[0] as [string, RequestInit];
    const [, secondInit] = fetchSpy.mock.calls[1] as [string, RequestInit];
    // 'loop' serving: the body never carries n — one image per call.
    expect(JSON.parse(String(firstInit.body))).toEqual({
      model: 'ming-image-0.1-design',
      prompt: 'a red cube on white background',
      response_format: 'b64_json'
    });
    expect(JSON.parse(String(secondInit.body))).toEqual(JSON.parse(String(firstInit.body)));
    expect(response).toEqual({
      created: 1789642354,
      data: [{ b64_json: 'QUJD' }, { b64_json: 'QUJD' }]
    });
  });

  it('keeps the first novita success when a later loop call fails — never padded', async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(novitaImageResponse())
      .mockResolvedValueOnce(new Response('boom', { status: 500 }));
    const provider = novitaProvider(fetchSpy);

    const response = await provider.imageGeneration({
      ...baseImageRequest('ming-image-0.1-design'),
      n: 2
    });

    // Partial-result contract: 1 item kept, no throw, data never padded to 2.
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(response).toEqual({ created: 1789642354, data: [{ b64_json: 'QUJD' }] });
  });

  it('throws the LAST recorded error when every novita loop call fails', async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(new Response('first boom', { status: 500 }))
      .mockResolvedValueOnce(new Response('boom', { status: 500 }));
    const provider = novitaProvider(fetchSpy);

    const error = await provider
      .imageGeneration({ ...baseImageRequest('ming-image-0.1-design'), n: 2 })
      .catch((caught: unknown) => caught);

    // The verbatim body is the SECOND call's — the loop surfaces the last
    // recorded error, not the first.
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect((error as Error).message).toBe(
      'OpenAI-compatible image generation failed [openai-compatible] (500): boom'
    );
  });

  it('keeps the novita upstream created and drops the usage/output_format/size extras', async () => {
    const fetchSpy = vi.fn(async () => novitaImageResponse());
    const provider = novitaProvider(fetchSpy);

    const response = await provider.imageGeneration(baseImageRequest('ming-image-0.1-design'));

    // created is the UPSTREAM epoch (not the injected clock's 1700000000);
    // the exact key set proves usage/output_format/size never leak through.
    expect(response).toEqual({ created: 1789642354, data: [{ b64_json: 'QUJD' }] });
  });

  it('forwards the passthrough body verbatim — n uncapped, size only when the client sent one', async () => {
    const fetchSpy = vi.fn(async () => openAIImageResponse());
    const provider = passthroughProvider(fetchSpy);

    // No documented cap on the passthrough dialect: n 9 forwards verbatim.
    await provider.imageGeneration({
      ...baseImageRequest('flux.local'),
      size: '768x768',
      n: 9
    });

    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    // Exact key set: NO width/height/steps/batch_size/image_size/output_format.
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'flux.local',
      prompt: 'a red cube on white background',
      size: '768x768',
      n: 9,
      response_format: 'b64_json'
    });

    const minimalSpy = vi.fn(async () => openAIImageResponse());
    await passthroughProvider(minimalSpy).imageGeneration(baseImageRequest('flux.local'));
    const [, minimalInit] = minimalSpy.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(minimalInit.body))).toEqual({
      model: 'flux.local',
      prompt: 'a red cube on white background',
      response_format: 'b64_json'
    });
  });

  it('normalizes both envelopes on passthrough — OpenAI data[] and a siliconflow-shaped images[]', async () => {
    const openAISpy = vi.fn(async () => openAIImageResponse());
    const openAIResponse = await passthroughProvider(openAISpy).imageGeneration(
      baseImageRequest('flux.local')
    );
    expect(openAIResponse).toEqual({ created: SYNTHESIZED_CREATED, data: [{ b64_json: 'QUJD' }] });

    // Envelope tolerance is universal: a passthrough host answering with the
    // siliconflow-shaped images[] envelope ALSO normalizes → download path.
    const tolerantSpy = vi
      .fn()
      .mockResolvedValueOnce(siliconflowImageResponse())
      .mockResolvedValueOnce(bytesResponse(new Uint8Array([1, 2, 3])));
    const tolerantResponse = await passthroughProvider(tolerantSpy).imageGeneration(
      baseImageRequest('flux.local')
    );
    expect(tolerantSpy.mock.calls[1][0]).toBe(SILICONFLOW_CDN_URL);
    expect(tolerantResponse).toEqual({
      created: SYNTHESIZED_CREATED,
      data: [{ b64_json: 'AQID' }]
    });
  });

  it('surfaces a vLLM-style plain-text 404 verbatim with the endpoint id', async () => {
    const fetchSpy = vi.fn(async () => new Response('404 page not found', { status: 404 }));
    const provider = passthroughProvider(fetchSpy);

    const error = await provider
      .imageGeneration(baseImageRequest('flux.local'))
      .catch((caught: unknown) => caught);

    expect((error as Error).message).toBe(
      'OpenAI-compatible image generation failed [openai-compatible:vllm] (404): 404 page not found'
    );
  });

  it('rejects quality on the passthrough dialect too — no dialect maps it', async () => {
    const fetchSpy = vi.fn();
    const provider = passthroughProvider(fetchSpy);

    const error = await provider
      .imageGeneration({ ...baseImageRequest('flux.local'), quality: 'high' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    expect((error as InvalidRequestError).message).toBe(
      'OpenAI-compatible image generation [openai-compatible:vllm] does not support the "quality" parameter — ' +
        'OpenAI-compatible image hosts expose no quality knob (dialects translate size, n and ' +
        'steps instead) — see docs/OPENAI-COMPATIBLE-GUIDE.md#image-generation.'
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('throws the missing-credential error before any fetch, naming the endpoint key env', async () => {
    const fetchSpy = vi.fn();
    const provider = togetherProvider(fetchSpy);

    const error = await provider
      .imageGeneration({
        ...baseImageRequest('black-forest-labs/FLUX.1-schnell-Free'),
        credential: undefined
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProviderCredentialMissingError);
    expect((error as Error).message).toContain('TOGETHER_API_KEY');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('surfaces a download network rejection instead of a silent partial 200', async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(
        togetherImageResponse({ data: [{ index: 0, url: TOGETHER_CDN_URL, type: 'url' }] })
      )
      .mockRejectedValueOnce(new Error('download network exploded'));
    const provider = togetherProvider(fetchSpy);

    // The upstream POST succeeded, but the download fetch REJECTING surfaces
    // (the implementation propagates download rejections unwrapped) — never a
    // silent 200 with the item missing.
    await expect(provider.imageGeneration(
      baseImageRequest('black-forest-labs/FLUX.1-schnell-Free')
    )).rejects.toThrow('download network exploded');
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('pins the dialect table keys and the supports-images predicate', () => {
    expect(Object.keys(OPENAI_COMPATIBLE_IMAGE_DIALECTS)).toEqual([
      'together',
      'siliconflow',
      'novita'
    ]);
    expect(openAICompatibleEndpointSupportsImages(undefined)).toBe(true);
    for (const presetId of ['together', 'siliconflow', 'novita']) {
      expect(openAICompatibleEndpointSupportsImages(presetId)).toBe(true);
    }
    for (
      const presetId of [
        'groq',
        'cerebras',
        'fireworks',
        'deepinfra',
        'chutes',
        'sambanova',
        'nebius',
        'baseten',
        'hyperbolic'
      ]
    ) {
      expect(openAICompatibleEndpointSupportsImages(presetId)).toBe(false);
    }
  });
});

describe('OpenAICompatibleProvider imageEdit', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // Named-const fixture (commit-checker rule: no inline fake-key strings).
  const editApiKey = {
    provider: 'openai-compatible',
    type: 'api-key' as const,
    value: 'compat-edit-key-fixture'
  };
  // Injected clock — a synthesized `created` is Math.floor(FIXED_NOW / 1000).
  const FIXED_NOW = 1_700_000_000_000;
  const SYNTHESIZED_CREATED = 1_700_000_000;

  // E5 reference fixtures: jpeg/png magic-byte prefixes, an unrecognized-magic
  // body (png default) and a public https URL for the url-or-data lane.
  const jpegB64 = '/9j/4AAQSkZJRg';
  const pngB64 = 'iVBORw0KGgo=';
  const nonMagicB64 = 'ZZnotmagic';
  const httpsRef = 'https://example.com/cat.jpg';

  const SILICONFLOW_IMAGES_URL = 'https://api.siliconflow.com/v1/images/generations';
  const TOGETHER_IMAGES_URL = 'https://api.together.ai/v1/images/generations';
  const EDIT_OSS_URL = 'https://oss.example.com/x.png';
  const EDIT_PROMPT = 'make the cat wear a tiny hat';

  // Siliconflow answers THEIR OWN {images:[{url}]} envelope on the edit lane
  // (edits ride /images/generations — there is no /images/edits route).
  function siliconflowEditResponse(overrides?: Record<string, unknown>): Response {
    return new Response(
      JSON.stringify({
        images: [{ url: EDIT_OSS_URL }],
        timings: { inference: 0.8 },
        seed: 3,
        ...overrides
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }

  // Together answers the standard OpenAI data[] shape, b64 bytes inline.
  function togetherEditResponse(overrides?: Record<string, unknown>): Response {
    return new Response(
      JSON.stringify({ data: [{ b64_json: 'togetherbytes' }], ...overrides }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }

  function bytesResponse(bytes: Uint8Array<ArrayBuffer>): Response {
    return new Response(bytes, {
      status: 200,
      headers: { 'content-type': 'application/octet-stream' }
    });
  }

  function baseEditRequest(providerModel: string, image: string | string[]) {
    return {
      model: providerModel,
      providerModel,
      credential: editApiKey,
      prompt: EDIT_PROMPT,
      image
    };
  }

  function generationRequest(providerModel: string) {
    return {
      model: providerModel,
      providerModel,
      credential: editApiKey,
      prompt: 'a red cube on white background'
    };
  }

  // The endpoint id matches the file's generation tests ('openai-compatible'),
  // so every bracketed-name expectation below is consistent with it.
  function siliconflowEditProvider(fetchSpy: typeof fetch): OpenAICompatibleProvider {
    return new OpenAICompatibleProvider({
      id: 'openai-compatible',
      baseUrl: 'https://api.siliconflow.com/v1',
      keyEnv: 'SILICONFLOW_API_KEY',
      presetId: 'siliconflow',
      fetch: fetchSpy,
      now: () => FIXED_NOW
    });
  }

  function togetherEditProvider(fetchSpy: typeof fetch): OpenAICompatibleProvider {
    return new OpenAICompatibleProvider({
      id: 'openai-compatible',
      baseUrl: 'https://api.together.ai/v1',
      keyEnv: 'TOGETHER_API_KEY',
      presetId: 'together',
      fetch: fetchSpy,
      now: () => FIXED_NOW
    });
  }

  it('posts the strict Kontext-dev edit body — sniffed jpeg wrap, no size/batch/steps/response_format keys', async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(siliconflowEditResponse())
      .mockResolvedValueOnce(bytesResponse(new Uint8Array([7, 8, 9])));
    const provider = siliconflowEditProvider(fetchSpy);

    const response = await provider.imageEdit(
      baseEditRequest('black-forest-labs/FLUX.1-Kontext-dev', jpegB64)
    );

    // ONE POST to the generations route (no /images/edits on siliconflow);
    // the second fetch is the url download for the b64 client default.
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    const [postUrl, postInit] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(postUrl).toBe(SILICONFLOW_IMAGES_URL);
    expect(postInit.method).toBe('POST');
    expect(postInit.headers).toEqual({
      authorization: 'Bearer compat-edit-key-fixture',
      'content-type': 'application/json'
    });
    expect(fetchSpy.mock.calls[1][0]).toBe(EDIT_OSS_URL);
    // EXACT body: the bare jpeg wrapped into a SNIFFED data:image/jpeg URL,
    // and no image_size/batch_size/num_inference_steps/response_format/n/
    // seed/output_format key at all (Kontext-dev's curated edit schema).
    expect(JSON.parse(String(postInit.body))).toEqual({
      model: 'black-forest-labs/FLUX.1-Kontext-dev',
      prompt: EDIT_PROMPT,
      image: 'data:image/jpeg;base64,/9j/4AAQSkZJRg'
    });
    // The url-only envelope is downloaded for the b64 client default.
    expect(response).toEqual({
      created: SYNTHESIZED_CREATED,
      data: [{ b64_json: Buffer.from(new Uint8Array([7, 8, 9])).toString('base64') }]
    });
  });

  it('passes a declared-mime data URL through verbatim (declared mime wins over sniffing)', async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(siliconflowEditResponse())
      .mockResolvedValueOnce(bytesResponse(new Uint8Array([1])));
    const declared = 'data:image/png;base64,iVBORw0KGgo=';

    await siliconflowEditProvider(fetchSpy).imageEdit(
      baseEditRequest('black-forest-labs/FLUX.1-Kontext-dev', declared)
    );

    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).image).toBe(declared);
  });

  it.each([
    ['png magic bytes', pngB64, `data:image/png;base64,${pngB64}`],
    ['unrecognized magic (png default)', nonMagicB64, `data:image/png;base64,${nonMagicB64}`],
    ['gif magic bytes', 'R0lGODlh', 'data:image/gif;base64,R0lGODlh'],
    ['webp magic bytes', 'UklGRhoAAA', 'data:image/webp;base64,UklGRhoAAA']
  ])('sniffs the wrap mime for a bare reference with %s', async (_label, bare, expected) => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(siliconflowEditResponse())
      .mockResolvedValueOnce(bytesResponse(new Uint8Array([1])));

    await siliconflowEditProvider(fetchSpy).imageEdit(
      baseEditRequest('black-forest-labs/FLUX.1-Kontext-dev', bare)
    );

    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).image).toBe(expected);
  });

  it('collapses an exactly-1 array reference into the single upstream image key', async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(siliconflowEditResponse())
      .mockResolvedValueOnce(bytesResponse(new Uint8Array([1])));

    await siliconflowEditProvider(fetchSpy).imageEdit(
      baseEditRequest('black-forest-labs/FLUX.1-Kontext-dev', [jpegB64])
    );

    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).image).toBe(`data:image/jpeg;base64,${jpegB64}`);
  });

  it('rejects an array of 2 references before any fetch — the exactly-1 contract', async () => {
    const fetchSpy = vi.fn();
    const error = await siliconflowEditProvider(fetchSpy)
      .imageEdit(baseEditRequest('black-forest-labs/FLUX.1-Kontext-dev', [jpegB64, pngB64]))
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toMatch(
      /^Too many image references for OpenAI-compatible image editing/
    );
    expect(requestError.message).toContain('at most 1 accepted');
    expect(requestError.statusCode).toBe(400);
    expect(requestError.code).toBe('invalid_request');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects an empty reference array before any fetch', async () => {
    const fetchSpy = vi.fn();
    const error = await siliconflowEditProvider(fetchSpy)
      .imageEdit(baseEditRequest('black-forest-labs/FLUX.1-Kontext-dev', []))
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    expect((error as InvalidRequestError).message).toMatch(
      /^OpenAI-compatible image editing \[openai-compatible\] needs exactly one reference image/
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects a blank reference before any fetch', async () => {
    const fetchSpy = vi.fn();
    const error = await siliconflowEditProvider(fetchSpy)
      .imageEdit(baseEditRequest('black-forest-labs/FLUX.1-Kontext-dev', ['   ']))
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    expect((error as InvalidRequestError).message).toContain('reference 1 is empty');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects a malformed data URL before any fetch', async () => {
    const fetchSpy = vi.fn();
    const error = await siliconflowEditProvider(fetchSpy)
      .imageEdit(baseEditRequest('black-forest-labs/FLUX.1-Kontext-dev', 'data:image/png,rawbytes'))
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    expect((error as InvalidRequestError).message).toContain('reference 1 is a malformed data URL');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects an https reference on the inline-only siliconflow dialect before any fetch', async () => {
    const fetchSpy = vi.fn();
    const error = await siliconflowEditProvider(fetchSpy)
      .imageEdit(baseEditRequest('black-forest-labs/FLUX.1-Kontext-dev', httpsRef))
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toMatch(/^OpenAI-compatible image editing/);
    expect(requestError.message).toContain(
      "reference 1 is an http(s) URL — this host's edit dialect is inline-only"
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects a file: reference before any fetch', async () => {
    const fetchSpy = vi.fn();
    const error = await siliconflowEditProvider(fetchSpy)
      .imageEdit(baseEditRequest('black-forest-labs/FLUX.1-Kontext-dev', 'file:///tmp/cat.jpg'))
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    expect((error as InvalidRequestError).message).toContain('reference 1 is a file path');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects size on the reject dialect with the exact no-size-knob message', async () => {
    const fetchSpy = vi.fn();
    const error = await siliconflowEditProvider(fetchSpy)
      .imageEdit({
        ...baseEditRequest('black-forest-labs/FLUX.1-Kontext-dev', jpegB64),
        size: '1024x1024'
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    // Exact message — edits match the reference's dimensions, so size is an
    // honest 400 on siliconflow's edit schema.
    expect((error as InvalidRequestError).message).toBe(
      'OpenAI-compatible image editing [openai-compatible] does not support the "size" parameter — the upstream ' +
        "edit schema has no size knob: edits match the reference image's dimensions (Kontext in-context " +
        'editing). Omit "size" — see docs/OPENAI-COMPATIBLE-GUIDE.md#image-editing.'
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects mask before any fetch', async () => {
    const fetchSpy = vi.fn();
    const error = await siliconflowEditProvider(fetchSpy)
      .imageEdit({
        ...baseEditRequest('black-forest-labs/FLUX.1-Kontext-dev', jpegB64),
        mask: 'data:image/png;base64,iVBORw0KGgo='
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toMatch(/^OpenAI-compatible image editing/);
    expect(requestError.message).toContain('does not support the "mask" parameter');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects quality before any fetch', async () => {
    const fetchSpy = vi.fn();
    const error = await siliconflowEditProvider(fetchSpy)
      .imageEdit({
        ...baseEditRequest('black-forest-labs/FLUX.1-Kontext-dev', jpegB64),
        quality: 'high'
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    expect((error as InvalidRequestError).message).toContain(
      'does not support the "quality" parameter'
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each([0, 5, 1.5])(
    'rejects invalid n %s for the sequential loop before any fetch',
    (n) => {
      const fetchSpy = vi.fn();
      const error = siliconflowEditProvider(fetchSpy)
        .imageEdit({ ...baseEditRequest('black-forest-labs/FLUX.1-Kontext-dev', jpegB64), n })
        .catch((caught: unknown) => caught);

      return error.then((caught: unknown) => {
        expect(caught).toBeInstanceOf(InvalidRequestError);
        const requestError = caught as InvalidRequestError;
        expect(requestError.message).toContain(
          `Invalid n ${n} for OpenAI-compatible image editing`
        );
        expect(requestError.message).toContain('capped at 4');
        expect(requestError.statusCode).toBe(400);
        expect(fetchSpy).not.toHaveBeenCalled();
      });
    }
  );

  it('serves n 2 with two sequential identical POSTs, downloading each result in call order', async () => {
    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === SILICONFLOW_IMAGES_URL) {
        return siliconflowEditResponse();
      }
      return bytesResponse(new Uint8Array([9]));
    });

    const response = await siliconflowEditProvider(fetchSpy).imageEdit({
      ...baseEditRequest('black-forest-labs/FLUX.1-Kontext-dev', jpegB64),
      n: 2
    });

    // 2 POSTs + 2 downloads (downloads run after the loop); the loop bodies
    // are byte-identical (no n key).
    expect(fetchSpy).toHaveBeenCalledTimes(4);
    const [, firstInit] = fetchSpy.mock.calls[0] as [string, RequestInit];
    const [, secondInit] = fetchSpy.mock.calls[1] as [string, RequestInit];
    expect(String(secondInit.body)).toBe(String(firstInit.body));
    expect(fetchSpy.mock.calls[2][0]).toBe(EDIT_OSS_URL);
    expect(fetchSpy.mock.calls[3][0]).toBe(EDIT_OSS_URL);
    const bytes = Buffer.from(new Uint8Array([9])).toString('base64');
    expect(response).toEqual({
      created: SYNTHESIZED_CREATED,
      data: [{ b64_json: bytes }, { b64_json: bytes }]
    });
  });

  it('keeps the first loop success when a later call fails — never padded', async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(siliconflowEditResponse())
      .mockResolvedValueOnce(new Response('boom', { status: 500 }))
      .mockResolvedValueOnce(bytesResponse(new Uint8Array([1])));

    const response = await siliconflowEditProvider(fetchSpy).imageEdit({
      ...baseEditRequest('black-forest-labs/FLUX.1-Kontext-dev', jpegB64),
      n: 2
    });

    // 2 POSTs (the second failed) + 1 download; data stays at 1, no padding.
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(response.data).toHaveLength(1);
  });

  it('throws the LAST recorded host error with the editing wording when every loop call fails', async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(new Response('{"error":"boom one"}', { status: 500 }))
      .mockResolvedValueOnce(new Response('{"error":"boom two"}', { status: 500 }));

    const error = await siliconflowEditProvider(fetchSpy)
      .imageEdit({ ...baseEditRequest('black-forest-labs/FLUX.1-Kontext-dev', jpegB64), n: 2 })
      .catch((caught: unknown) => caught);

    // The verbatim body is the SECOND call's — the loop surfaces the last
    // recorded error, worded as editing.
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect((error as Error).message).toBe(
      'OpenAI-compatible image editing failed [openai-compatible] (500): {"error":"boom two"}'
    );
  });

  it('surfaces a non-JSON 200 body with the editing wording', async () => {
    const fetchSpy = vi.fn(async () => new Response('not json', { status: 200 }));
    const error = await siliconflowEditProvider(fetchSpy)
      .imageEdit(baseEditRequest('black-forest-labs/FLUX.1-Kontext-dev', jpegB64))
      .catch((caught: unknown) => caught);

    expect((error as Error).message).toMatch(
      /^OpenAI-compatible image editing returned a non-JSON body/
    );
  });

  it('surfaces a missing-images envelope with the editing wording', async () => {
    const fetchSpy = vi.fn(
      async () =>
        new Response(JSON.stringify({}), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
    );
    const error = await siliconflowEditProvider(fetchSpy)
      .imageEdit(baseEditRequest('black-forest-labs/FLUX.1-Kontext-dev', jpegB64))
      .catch((caught: unknown) => caught);

    expect((error as Error).message).toMatch(
      /^OpenAI-compatible image editing response missing images/
    );
  });

  it('words the download failure with the editing operation and the url target', async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(siliconflowEditResponse())
      .mockResolvedValueOnce(new Response('forbidden', { status: 403 }));

    const error = await siliconflowEditProvider(fetchSpy)
      .imageEdit(baseEditRequest('black-forest-labs/FLUX.1-Kontext-dev', jpegB64))
      .catch((caught: unknown) => caught);

    expect((error as Error).message).toBe(
      'OpenAI-compatible image editing download failed [openai-compatible] (403) for oss.example.com/x.png'
    );
  });

  it('400s models with no edit lane — siliconflow generation ids, novita, custom hosts', async () => {
    // (a) A siliconflow GENERATION id is not in the edit table.
    const siliconflowSpy = vi.fn();
    const siliconflowError = await siliconflowEditProvider(siliconflowSpy)
      .imageEdit(baseEditRequest('black-forest-labs/FLUX.1-schnell', jpegB64))
      .catch((caught: unknown) => caught);
    expect(siliconflowError).toBeInstanceOf(InvalidRequestError);
    const siliconflowRequestError = siliconflowError as InvalidRequestError;
    expect(siliconflowRequestError.message).toMatch(/^OpenAI-compatible image editing/);
    expect(siliconflowRequestError.message).toContain(
      'has no edit lane for model "black-forest-labs/FLUX.1-schnell"'
    );
    expect(siliconflowSpy).not.toHaveBeenCalled();

    // (b) Novita documents no edit dialect at all.
    const novitaSpy = vi.fn();
    const novitaError = await new OpenAICompatibleProvider({
      id: 'openai-compatible',
      baseUrl: 'https://api.novita.ai/v3/openai',
      keyEnv: 'NOVITA_API_KEY',
      presetId: 'novita',
      fetch: novitaSpy,
      now: () => FIXED_NOW
    })
      .imageEdit(baseEditRequest('ming-image-0.1-design', jpegB64))
      .catch((caught: unknown) => caught);
    expect(novitaError).toBeInstanceOf(InvalidRequestError);
    expect((novitaError as InvalidRequestError).message).toContain(
      'has no edit lane for model "ming-image-0.1-design"'
    );
    expect(novitaSpy).not.toHaveBeenCalled();

    // (c) A custom host (no presetId) claims no edit surface — no passthrough.
    const customSpy = vi.fn();
    const customError = await new OpenAICompatibleProvider({
      id: 'openai-compatible:vllm',
      baseUrl: 'https://vllm.internal:8000/v1',
      keyEnv: 'OPENAI_COMPATIBLE_VLLM_API_KEY',
      fetch: customSpy,
      now: () => FIXED_NOW
    })
      .imageEdit(baseEditRequest('black-forest-labs/FLUX.1-Kontext-dev', jpegB64))
      .catch((caught: unknown) => caught);
    expect(customError).toBeInstanceOf(InvalidRequestError);
    const customRequestError = customError as InvalidRequestError;
    expect(customRequestError.message).toMatch(/^OpenAI-compatible image editing/);
    expect(customRequestError.message).toContain(
      'has no edit lane for model "black-forest-labs/FLUX.1-Kontext-dev"'
    );
    expect(customSpy).not.toHaveBeenCalled();
  });

  it('throws the missing-credential error before any fetch, naming the endpoint key env', async () => {
    const fetchSpy = vi.fn();
    const error = await siliconflowEditProvider(fetchSpy)
      .imageEdit({
        ...baseEditRequest('black-forest-labs/FLUX.1-Kontext-dev', jpegB64),
        credential: undefined
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProviderCredentialMissingError);
    expect((error as Error).message).toContain('SILICONFLOW_API_KEY');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('keeps the ~1h upstream url for url clients without any download fetch', async () => {
    const fetchSpy = vi.fn(async () => siliconflowEditResponse());

    const response = await siliconflowEditProvider(fetchSpy).imageEdit({
      ...baseEditRequest('black-forest-labs/FLUX.1-Kontext-dev', jpegB64),
      responseFormat: 'url'
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(response).toEqual({ created: SYNTHESIZED_CREATED, data: [{ url: EDIT_OSS_URL }] });
  });

  it('passes a together https reference verbatim with their enum — no width/height when size omitted', async () => {
    const fetchSpy = vi.fn(async () => togetherEditResponse());
    const provider = togetherEditProvider(fetchSpy);

    const response = await provider.imageEdit(
      baseEditRequest('black-forest-labs/FLUX.1-kontext-pro', httpsRef)
    );

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0][0]).toBe(TOGETHER_IMAGES_URL);
    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    // Exact key set: the https reference passes VERBATIM (url-or-data lane),
    // together's OWN "base64" enum carries the b64 client default, n is
    // native — and NO width/height keys (the edit default matches the
    // reference, unlike generation's explicit 1024×1024).
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'black-forest-labs/FLUX.1-kontext-pro',
      prompt: EDIT_PROMPT,
      image_url: httpsRef,
      response_format: 'base64',
      n: 1
    });
    expect(response).toEqual({
      created: SYNTHESIZED_CREATED,
      data: [{ b64_json: 'togetherbytes' }]
    });
  });

  it('wraps a together bare-b64 reference into a sniffed data URL (live-pending lane)', async () => {
    const fetchSpy = vi.fn(async () => togetherEditResponse());

    await togetherEditProvider(fetchSpy).imageEdit(
      baseEditRequest('black-forest-labs/FLUX.1-kontext-pro', jpegB64)
    );

    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).image_url).toBe(`data:image/jpeg;base64,${jpegB64}`);
  });

  it('translates an edit size WxH into together width/height ints', async () => {
    const fetchSpy = vi.fn(async () => togetherEditResponse());

    await togetherEditProvider(fetchSpy).imageEdit({
      ...baseEditRequest('black-forest-labs/FLUX.1-kontext-pro', httpsRef),
      size: '1536x1024'
    });

    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.width).toBe(1536);
    expect(body.height).toBe(1024);
  });

  it('rejects a malformed edit size with the shared parser generation-worded message', async () => {
    const fetchSpy = vi.fn();
    const error = await togetherEditProvider(fetchSpy)
      .imageEdit({
        ...baseEditRequest('black-forest-labs/FLUX.1-kontext-pro', httpsRef),
        size: 'big'
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    // The shared parseOpenAICompatibleImageSize message is pinned verbatim by
    // the generation suite — the edit lane keeps it byte-identical.
    expect((error as InvalidRequestError).message).toMatch(
      /^Invalid size "big" for OpenAI-compatible image generation/
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('forwards n natively on together — ONE POST, both upstream items pass through', async () => {
    const fetchSpy = vi.fn(async () =>
      togetherEditResponse({ data: [{ b64_json: 'a' }, { b64_json: 'b' }] })
    );

    const response = await togetherEditProvider(fetchSpy).imageEdit({
      ...baseEditRequest('black-forest-labs/FLUX.1-kontext-pro', httpsRef),
      n: 2
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).n).toBe(2);
    expect(response).toEqual({
      created: SYNTHESIZED_CREATED,
      data: [{ b64_json: 'a' }, { b64_json: 'b' }]
    });
  });

  it('forwards the together "url" enum for url clients without any download', async () => {
    const fetchSpy = vi.fn(async () =>
      togetherEditResponse({ data: [{ url: 'https://cdn.example/y.png' }] })
    );

    const response = await togetherEditProvider(fetchSpy).imageEdit({
      ...baseEditRequest('black-forest-labs/FLUX.1-kontext-pro', httpsRef),
      responseFormat: 'url'
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).response_format).toBe('url');
    expect(response).toEqual({
      created: SYNTHESIZED_CREATED,
      data: [{ url: 'https://cdn.example/y.png' }]
    });
  });

  it('guards edit-only models out of imageGeneration and keeps real generation models working', async () => {
    // Kontext-dev's upstream schema REQUIRES the reference image — a
    // generation POST would 400 upstream, so the gateway 400s honestly first.
    const guardSpy = vi.fn();
    const error = await siliconflowEditProvider(guardSpy)
      .imageGeneration(generationRequest('black-forest-labs/FLUX.1-Kontext-dev'))
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toMatch(
      /^"black-forest-labs\/FLUX\.1-Kontext-dev" is an edit-only image lane on/
    );
    expect(requestError.message).toContain('/v1/images/edits');
    expect(requestError.statusCode).toBe(400);
    expect(guardSpy).not.toHaveBeenCalled();

    // The counter-case: FLUX.1-dev keeps its generation lane — one normal
    // POST carrying the existing siliconflow dialect keys.
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(siliconflowEditResponse())
      .mockResolvedValueOnce(bytesResponse(new Uint8Array([1])));
    await siliconflowEditProvider(fetchSpy).imageGeneration(
      generationRequest('black-forest-labs/FLUX.1-dev')
    );
    expect(fetchSpy).toHaveBeenCalledTimes(2); // POST + download
    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'black-forest-labs/FLUX.1-dev',
      prompt: 'a red cube on white background',
      image_size: '1024x1024',
      num_inference_steps: 20,
      batch_size: 1
    });
  });

  it('pins the siliconflow curated statics with Kontext-dev appended last', () => {
    expect(findOpenAICompatiblePresetById('siliconflow')!.imageModels).toEqual([
      'black-forest-labs/FLUX.1-schnell',
      'black-forest-labs/FLUX.1-dev',
      'black-forest-labs/FLUX.1-Kontext-dev'
    ]);

    const [endpoint] = resolveOpenAICompatibleEndpoints({
      endpoints: [{ name: 'siliconflow' }]
    });
    expect(endpoint.imageModels).toEqual([
      'black-forest-labs/FLUX.1-schnell',
      'black-forest-labs/FLUX.1-dev',
      'black-forest-labs/FLUX.1-Kontext-dev'
    ]);
  });

  it('routes Kontext-max through input_image and Qwen-Image-Edit through image', async () => {
    // Kontext-max/pro ride the input_image field (still data-URL wrapped).
    const maxSpy = vi
      .fn()
      .mockResolvedValueOnce(siliconflowEditResponse())
      .mockResolvedValueOnce(bytesResponse(new Uint8Array([1])));
    await siliconflowEditProvider(maxSpy).imageEdit(
      baseEditRequest('black-forest-labs/FLUX.1-Kontext-max', jpegB64)
    );
    const [, maxInit] = maxSpy.mock.calls[0] as [string, RequestInit];
    const maxBody = JSON.parse(String(maxInit.body));
    expect(maxBody.input_image).toBe(`data:image/jpeg;base64,${jpegB64}`);
    expect(maxBody).not.toHaveProperty('image');

    // Qwen-Image-Edit rides the Qwen-Image schema with `image`.
    const qwenSpy = vi
      .fn()
      .mockResolvedValueOnce(siliconflowEditResponse())
      .mockResolvedValueOnce(bytesResponse(new Uint8Array([1])));
    await siliconflowEditProvider(qwenSpy).imageEdit(
      baseEditRequest('Qwen/Qwen-Image-Edit', jpegB64)
    );
    const [, qwenInit] = qwenSpy.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(qwenInit.body)).image).toBe(`data:image/jpeg;base64,${jpegB64}`);
  });

  it('pins the edit dialect table keys, the siliconflow model lane ids and the supports-edits predicate', () => {
    expect(Object.keys(OPENAI_COMPATIBLE_IMAGE_EDIT_DIALECTS)).toEqual([
      'siliconflow',
      'together'
    ]);
    expect(Object.keys(OPENAI_COMPATIBLE_IMAGE_EDIT_DIALECTS.siliconflow.models)).toEqual([
      'black-forest-labs/FLUX.1-Kontext-dev',
      'black-forest-labs/FLUX.1-Kontext-max',
      'black-forest-labs/FLUX.1-Kontext-pro',
      'Qwen/Qwen-Image-Edit'
    ]);
    expect(openAICompatibleEndpointSupportsImageEdits('siliconflow')).toBe(true);
    expect(openAICompatibleEndpointSupportsImageEdits('together')).toBe(true);
    expect(openAICompatibleEndpointSupportsImageEdits('novita')).toBe(false);
    expect(openAICompatibleEndpointSupportsImageEdits('groq')).toBe(false);
    expect(openAICompatibleEndpointSupportsImageEdits(undefined)).toBe(false);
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
  it('covers the twelve roadmap hosts with unique ids and 2-3 curated chat ids', () => {
    expect(OPENAI_COMPATIBLE_PRESETS.map((preset) => preset.id)).toEqual([
      'groq',
      'cerebras',
      'together',
      'fireworks',
      'deepinfra',
      'novita',
      'siliconflow',
      'chutes',
      'sambanova',
      'nebius',
      'baseten',
      'hyperbolic'
    ]);
    for (const preset of OPENAI_COMPATIBLE_PRESETS) {
      expect(preset.models.length).toBeGreaterThanOrEqual(2);
      expect(preset.models.length).toBeLessThanOrEqual(3);
      expect(preset.keyEnv).toMatch(/_API_KEY$/);
    }
  });

  it('pins each host casing exactly (the minimax trap: same model, different hosts, different spellings)', () => {
    // Kimi: novita live /models (fetched 2026-10-06) slugs it lowercase
    // under a `moonshotai/` + short org; together CamelCases it (deepinfra's
    // Kimi-K3 left the catalog 2026-10 — K2.6 there now, same CamelCase).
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
    // 2026-10-26 pack: GLM-5.3 is org-prefixed `zai-org/GLM-5.3` on
    // baseten but bare lowercase `glm-5.3` on hyperbolic (both verified
    // from each host's own docs); sambanova is un-namespaced CamelCase.
    expect(findOpenAICompatiblePresetById('baseten')!.models).toContain('zai-org/GLM-5.3');
    expect(findOpenAICompatiblePresetById('hyperbolic')!.models).toContain('glm-5.3');
    expect(findOpenAICompatiblePresetById('sambanova')!.models).toContain('DeepSeek-V3.1');
    // Nebius ids are case-sensitive org-prefixed (MiniMaxAI capital-M org).
    expect(findOpenAICompatiblePresetById('nebius')!.models).toContain('MiniMaxAI/MiniMax-M3');
  });

  it('pins the 2026-10-26 pack hosts: base URLs, key envs and curated statics all resolve', () => {
    const expectations: Array<[id: string, baseUrl: string, keyEnv: string]> = [
      ['sambanova', 'https://api.sambanova.ai/v1', 'SAMBANOVA_API_KEY'],
      ['nebius', 'https://api.tokenfactory.nebius.com/v1', 'NEBIUS_API_KEY'],
      ['baseten', 'https://inference.baseten.co/v1', 'BASETEN_API_KEY'],
      ['hyperbolic', 'https://api.hyperbolic.ai/inference/v1', 'HYPERBOLIC_API_KEY']
    ];
    for (const [id, baseUrl, keyEnv] of expectations) {
      const preset = findOpenAICompatiblePresetById(id);
      expect(preset).toBeDefined();
      expect(preset!.baseUrl).toBe(baseUrl);
      expect(preset!.keyEnv).toBe(keyEnv);
      // A preset-named endpoint resolves to the preset base + key env +
      // curated statics (the cold-start contract the sidebar relies on).
      const [endpoint] = resolveOpenAICompatibleEndpoints({
        endpoints: [{ name: id }]
      });
      expect(endpoint.providerId).toBe(`openai-compatible:${id}`);
      expect(endpoint.baseUrl).toBe(baseUrl);
      expect(endpoint.keyEnv).toBe(keyEnv);
      expect(endpoint.models).toEqual(preset!.models);
      // None of the pack hosts documents an image lane — no statics, and
      // the key is omitted entirely (the exact-shape contract).
      expect(endpoint).not.toHaveProperty('imageModels');
    }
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

  it('accepts curated imageModels and rejects non-string-array values naming the field', () => {
    const [config] = parseOpenAICompatibleEndpointsFile({
      'work-vllm': { baseUrl: 'http://10.0.0.5:8000/v1', imageModels: ['flux.local'] }
    });
    expect(config.imageModels).toEqual(['flux.local']);

    expect(() => parseOpenAICompatibleEndpointsFile({ 'work-vllm': { imageModels: 'x' } })).toThrow(
      '"imageModels" must be an array'
    );
    expect(() =>
      parseOpenAICompatibleEndpointsFile({ 'work-vllm': { imageModels: ['a', 3] } })
    ).toThrow('"imageModels" must be an array');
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

  it('carries image statics: presets get theirs, custom curation passes through, env bases too', () => {
    // (a) A preset-named endpoint carries the preset's curated image ids.
    const [together] = resolveOpenAICompatibleEndpoints({
      endpoints: parseOpenAICompatibleEndpointsFile({ together: {} })
    });
    expect(together.imageModels).toEqual([
      'black-forest-labs/FLUX.1-schnell-Free',
      'black-forest-labs/FLUX.2-dev'
    ]);

    // (b) An image-less preset resolves none — the key is omitted entirely
    // (empty arrays don't land on the endpoint; read via `?? []`).
    const [groq] = resolveOpenAICompatibleEndpoints({
      endpoints: parseOpenAICompatibleEndpointsFile({ groq: {} })
    });
    expect(groq.imageModels ?? []).toEqual([]);
    expect(groq).not.toHaveProperty('imageModels');

    // (c) A custom host's config-file curation carries through.
    const [custom] = resolveOpenAICompatibleEndpoints({
      endpoints: parseOpenAICompatibleEndpointsFile({
        'work-vllm': { baseUrl: 'http://10.0.0.5:8000/v1', imageModels: ['flux.local'] }
      })
    });
    expect(custom.imageModels).toEqual(['flux.local']);

    // (d) A bare env base matching a preset resolves its statics + presetId.
    const [env] = resolveOpenAICompatibleEndpoints({ baseUrl: 'https://api.together.ai/v1' });
    expect(env.presetId).toBe('together');
    expect(env.imageModels).toEqual([
      'black-forest-labs/FLUX.1-schnell-Free',
      'black-forest-labs/FLUX.2-dev'
    ]);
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
