import { afterEach, describe, expect, it, vi } from 'vitest';
import { InvalidRequestError, ProviderCredentialMissingError } from './errors.js';
import { QwencloudProvider } from './qwencloud-provider.js';
import type { ProviderChatCompletionRequest, ProviderStreamEvent } from './types.js';

const paygCredential = {
  provider: 'qwencloud',
  type: 'api-key' as const,
  value: 'sk-payg-key'
};

const tokenPlanCredential = {
  provider: 'qwencloud',
  type: 'api-key' as const,
  value: 'sk-sp-token-plan-key'
};

function createChatCompletionResponse(): Response {
  return new Response(
    JSON.stringify({
      id: 'chatcmpl_qc_123',
      model: 'qwen3.8-max',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: 'Hello from QwenCloud' },
          finish_reason: 'stop'
        }
      ],
      usage: { prompt_tokens: 11, completion_tokens: 7 }
    }),
    { status: 200, headers: { 'content-type': 'application/json' } }
  );
}

function createMessagesResponse(): Response {
  return new Response(
    JSON.stringify({
      id: 'msg_qc_123',
      type: 'message',
      role: 'assistant',
      model: 'qwen3.8-max',
      content: [{ type: 'text', text: 'Hello via Anthropic protocol' }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 13, output_tokens: 5 }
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
  provider: QwencloudProvider,
  request: Parameters<QwencloudProvider['streamChatCompletion']>[0]
) {
  const events = [];
  for await (const event of provider.streamChatCompletion(request)) {
    events.push(event);
  }
  return events;
}

async function collectMessageStream(
  provider: QwencloudProvider,
  request: Parameters<QwencloudProvider['streamMessages']>[0]
) {
  const events = [];
  for await (const event of provider.streamMessages(request)) {
    events.push(event);
  }
  return events;
}

describe('QwencloudProvider', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('posts chat completions to the PAYG base URL with bearer auth', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new QwencloudProvider({ fetch: fetchMock });

    const response = await provider.chatCompletion({
      model: 'qwencloud/qwen3.8-max',
      providerModel: 'qwen3.8-max',
      credential: paygCredential,
      messages: [
        { role: 'system', content: 'You are helpful.' },
        { role: 'user', content: 'Say hello.' }
      ],
      temperature: 0.2,
      maxTokens: 256
    });

    expect(response).toEqual({
      id: 'chatcmpl_qc_123',
      model: 'qwen3.8-max',
      content: 'Hello from QwenCloud',
      usage: { inputTokens: 11, outputTokens: 7 }
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://maas.qwencloudapi.com/compatible-mode/v1/chat/completions',
      expect.objectContaining({
        method: 'POST',
        headers: {
          authorization: 'Bearer sk-payg-key',
          'content-type': 'application/json'
        }
      })
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'qwen3.8-max',
      messages: [
        { role: 'system', content: 'You are helpful.' },
        { role: 'user', content: 'Say hello.' }
      ],
      temperature: 0.2,
      max_tokens: 256,
      stream: false,
      enable_thinking: true
    });
  });

  it('routes Token Plan keys (sk-sp-…) to the token-plan base URL', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new QwencloudProvider({ fetch: fetchMock });

    await provider.chatCompletion({
      model: 'qwencloud/qwen3.8-max',
      providerModel: 'qwen3.8-max',
      credential: tokenPlanCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://token-plan.maas.qwencloudapi.com/compatible-mode/v1/chat/completions'
    );
  });

  it('lets an explicit base URL override auto-routing', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new QwencloudProvider({
      fetch: fetchMock,
      openaiBaseUrl: 'https://qwencloud.test/compatible-mode/v1/'
    });

    await provider.chatCompletion({
      model: 'qwencloud/qwen3.8-max',
      providerModel: 'qwen3.8-max',
      credential: tokenPlanCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(fetchMock.mock.calls[0][0]).toBe('https://qwencloud.test/compatible-mode/v1/chat/completions');
  });

  it('only sends enable_thinking for Qwen3-family models', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new QwencloudProvider({ fetch: fetchMock });

    await provider.chatCompletion({
      model: 'qwencloud/deepseek-v4-pro',
      providerModel: 'deepseek-v4-pro',
      credential: paygCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).enable_thinking).toBeUndefined();
  });

  it('posts Anthropic messages to the apps/anthropic endpoint with x-api-key', async () => {
    const fetchMock = vi.fn(async () => createMessagesResponse());
    const provider = new QwencloudProvider({
      fetch: fetchMock,
      anthropicBaseUrl: 'https://qwencloud.test/apps/anthropic'
    });

    const response = await provider.messages({
      model: 'qwencloud/qwen3.8-max',
      providerModel: 'qwen3.8-max',
      credential: paygCredential,
      maxTokens: 512,
      system: 'You are helpful.',
      messages: [{ role: 'user', content: 'Say hello.' }]
    });

    expect(response).toEqual({
      id: 'msg_qc_123',
      model: 'qwen3.8-max',
      content: 'Hello via Anthropic protocol',
      usage: { inputTokens: 13, outputTokens: 5 }
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://qwencloud.test/apps/anthropic/v1/messages',
      expect.objectContaining({
        method: 'POST',
        headers: {
          'x-api-key': 'sk-payg-key',
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json'
        }
      })
    );
  });

  it('routes Token Plan messages through the OpenAI-compatible endpoint (anthropic host is PAYG-only)', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new QwencloudProvider({ fetch: fetchMock });

    const response = await provider.messages({
      model: 'qwencloud/qwen3.8-max',
      providerModel: 'qwen3.8-max',
      credential: tokenPlanCredential,
      maxTokens: 512,
      system: 'You are helpful.',
      messages: [{ role: 'user', content: 'Say hello.' }]
    });

    expect(response.content).toBe('Hello from QwenCloud');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://token-plan.maas.qwencloudapi.com/compatible-mode/v1/chat/completions'
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).messages).toEqual([
      { role: 'system', content: 'You are helpful.' },
      { role: 'user', content: 'Say hello.' }
    ]);
  });

  it('throws a helpful error when the API key is missing', async () => {
    const provider = new QwencloudProvider({ fetch: vi.fn() });

    await expect(
      provider.chatCompletion({
        model: 'qwencloud/qwen3.8-max',
        providerModel: 'qwen3.8-max',
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('QWENCLOUD_API_KEY');

    await expect(
      provider.messages({
        model: 'qwencloud/qwen3.8-max',
        providerModel: 'qwen3.8-max',
        maxTokens: 64,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('QWENCLOUD_API_KEY');
  });

  it('surfaces upstream failures with status and body', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ code: 'Throttling.RateQuota', message: 'Request throttled' }),
          { status: 429 }
        )
    );
    const provider = new QwencloudProvider({ fetch: fetchMock });

    await expect(
      provider.chatCompletion({
        model: 'qwencloud/qwen3.8-max',
        providerModel: 'qwen3.8-max',
        credential: paygCredential,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('QwenCloud request failed (429)');
  });

  it('streams SSE chunks with reasoning and content deltas, usage on stop', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl_qc_s","model":"qwen3.8-max","choices":[{"index":0,"delta":{"role":"assistant"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_qc_s","choices":[{"index":0,"delta":{"reasoning_content":"thinking"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_qc_s","choices":[{"index":0,"delta":{"content":"Hello"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_qc_s","choices":[{"index":0,"delta":{"content":" world"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_qc_s","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":9,"completion_tokens":4}}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new QwencloudProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'qwencloud/qwen3.8-max',
      providerModel: 'qwen3.8-max',
      credential: paygCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    const chunks = events.map((event) => event.data as Record<string, unknown>);
    expect(chunks).toHaveLength(5);

    expect(chunks[0].choices).toEqual([{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }]);
    expect(chunks[1].choices).toEqual([{ index: 0, delta: { reasoning_content: 'thinking' }, finish_reason: null }]);
    expect(chunks[2].choices).toEqual([{ index: 0, delta: { content: 'Hello' }, finish_reason: null }]);
    expect(chunks[3].choices).toEqual([{ index: 0, delta: { content: ' world' }, finish_reason: null }]);
    expect(chunks[4].choices).toEqual([{ index: 0, delta: {}, finish_reason: 'stop' }]);
    expect(chunks[4].usage).toEqual({ prompt_tokens: 9, completion_tokens: 4 });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).stream).toBe(true);
  });

  it('closes a stream that ends without a finish_reason', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl_qc_s","choices":[{"index":0,"delta":{"content":"partial"},"finish_reason":null}]}\n\n'
      ])
    );
    const provider = new QwencloudProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'qwencloud/qwen3.8-max',
      providerModel: 'qwen3.8-max',
      credential: paygCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    const chunks = events.map((event) => event.data as { choices?: Array<{ finish_reason?: string | null }> });
    expect(chunks.at(-1)?.choices?.[0]?.finish_reason).toBe('stop');
  });

  it('rejects a 200 response that is not an event stream', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ code: 'InvalidParameter', message: 'bad model' }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
    );
    const provider = new QwencloudProvider({ fetch: fetchMock });

    await expect(
      collectStream(provider, {
        model: 'qwencloud/qwen3.8-max',
        providerModel: 'qwen3.8-max',
        credential: paygCredential,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('QwenCloud stream failed (200)');
  });

  it('streams PAYG /v1/messages natively, passing the Anthropic SSE lifecycle through verbatim', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"type":"message_start","message":{"id":"msg_qc_s","type":"message","role":"assistant","model":"qwen3.8-max","content":[],"stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":13,"output_tokens":0}}}\n\n',
        'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hello"}}\n\n',
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":" world"}}\n\n',
        'data: {"type":"content_block_stop","index":0}\n\n',
        'data: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":5}}\n\n',
        'data: {"type":"message_stop"}\n\n'
      ])
    );
    const provider = new QwencloudProvider({ fetch: fetchMock });

    const events = await collectMessageStream(provider, {
      model: 'qwencloud/qwen3.8-max',
      providerModel: 'qwen3.8-max',
      credential: paygCredential,
      maxTokens: 512,
      system: 'You are helpful.',
      messages: [{ role: 'user', content: 'Say hello.' }]
    });

    expect(events).toEqual([
      {
        type: 'message_start',
        data: {
          type: 'message_start',
          message: {
            id: 'msg_qc_s',
            type: 'message',
            role: 'assistant',
            model: 'qwen3.8-max',
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 13, output_tokens: 0 }
          }
        }
      },
      {
        type: 'content_block_start',
        data: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }
      },
      {
        type: 'content_block_delta',
        data: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hello' } }
      },
      {
        type: 'content_block_delta',
        data: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: ' world' } }
      },
      { type: 'content_block_stop', data: { type: 'content_block_stop', index: 0 } },
      {
        type: 'message_delta',
        data: {
          type: 'message_delta',
          delta: { stop_reason: 'end_turn', stop_sequence: null },
          usage: { output_tokens: 5 }
        }
      },
      { type: 'message_stop', data: { type: 'message_stop' } }
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://maas.qwencloudapi.com/apps/anthropic/v1/messages',
      expect.objectContaining({
        method: 'POST',
        headers: {
          'x-api-key': 'sk-payg-key',
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json'
        }
      })
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).stream).toBe(true);
  });

  it('streams Token Plan messages via streamChatCompletion composed with the local translator', async () => {
    const fetchMock = vi.fn();
    const provider = new QwencloudProvider({ fetch: fetchMock });

    const chatChunk = (
      delta: Record<string, unknown>,
      finishReason: string | null = null,
      usage?: Record<string, unknown>
    ): ProviderStreamEvent => ({
      type: 'chat.completion.chunk',
      data: {
        id: 'chatcmpl_fx',
        object: 'chat.completion.chunk',
        created: 0,
        model: 'qwen3.8-max',
        choices: [{ index: 0, delta, finish_reason: finishReason }],
        ...(usage !== undefined ? { usage } : {})
      }
    });
    const streamChatCompletion = vi.fn(async function* (): AsyncGenerator<ProviderStreamEvent> {
      yield chatChunk({ role: 'assistant', content: '' });
      yield chatChunk({ reasoning_content: 'thinking hard' });
      yield chatChunk({ content: 'Hello' });
      yield chatChunk({ content: ' world' });
      yield chatChunk({}, 'stop');
      // Trailing usage-only tail (kimi/qwencloud shape) — must be consumed
      // before the closing lifecycle events are emitted.
      yield {
        type: 'chat.completion.chunk',
        data: {
          id: 'chatcmpl_fx',
          object: 'chat.completion.chunk',
          created: 0,
          model: 'qwen3.8-max',
          choices: [],
          usage: { prompt_tokens: 9, completion_tokens: 4 }
        }
      };
    });
    provider.streamChatCompletion = streamChatCompletion;

    const events = await collectMessageStream(provider, {
      model: 'qwencloud/qwen3.8-max',
      providerModel: 'qwen3.8-max',
      credential: tokenPlanCredential,
      maxTokens: 512,
      system: 'You are helpful.',
      messages: [{ role: 'user', content: 'Say hello.' }]
    });

    expect(events).toEqual([
      {
        type: 'message_start',
        data: {
          message: {
            id: 'chatcmpl_fx',
            type: 'message',
            role: 'assistant',
            model: 'qwen3.8-max',
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 0, output_tokens: 0 }
          }
        }
      },
      { type: 'content_block_start', data: { index: 0, content_block: { type: 'thinking', thinking: '' } } },
      {
        type: 'content_block_delta',
        data: { index: 0, delta: { type: 'thinking_delta', thinking: 'thinking hard' } }
      },
      { type: 'content_block_stop', data: { index: 0 } },
      { type: 'content_block_start', data: { index: 1, content_block: { type: 'text', text: '' } } },
      { type: 'content_block_delta', data: { index: 1, delta: { type: 'text_delta', text: 'Hello' } } },
      { type: 'content_block_delta', data: { index: 1, delta: { type: 'text_delta', text: ' world' } } },
      { type: 'content_block_stop', data: { index: 1 } },
      {
        type: 'message_delta',
        data: { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 4 } }
      },
      { type: 'message_stop', data: { type: 'message_stop' } }
    ]);

    expect(streamChatCompletion).toHaveBeenCalledTimes(1);
    const forwarded = streamChatCompletion.mock.calls[0][0] as ProviderChatCompletionRequest;
    expect(forwarded.model).toBe('qwencloud/qwen3.8-max');
    expect(forwarded.providerModel).toBe('qwen3.8-max');
    expect(forwarded.maxTokens).toBe(512);
    expect(forwarded.messages).toEqual([
      { role: 'system', content: 'You are helpful.' },
      { role: 'user', content: 'Say hello.' }
    ]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('streams Token Plan keys natively when an explicit anthropic base URL opts in', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"type":"message_start","message":{"id":"msg_qc_t","type":"message","role":"assistant","model":"qwen3.8-max","content":[],"stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":1,"output_tokens":0}}}\n\n',
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"native"}}\n\n',
        'data: {"type":"message_stop"}\n\n'
      ])
    );
    const provider = new QwencloudProvider({
      fetch: fetchMock,
      anthropicBaseUrl: 'https://qwencloud.test/apps/anthropic'
    });

    const events = await collectMessageStream(provider, {
      model: 'qwencloud/qwen3.8-max',
      providerModel: 'qwen3.8-max',
      credential: tokenPlanCredential,
      maxTokens: 512,
      messages: [{ role: 'user', content: 'Say hello.' }]
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('https://qwencloud.test/apps/anthropic/v1/messages');
    expect(events.map((event) => event.type)).toEqual([
      'message_start',
      'content_block_delta',
      'message_stop'
    ]);
  });

  it('surfaces native message stream failures with status and body', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ code: 'Throttling.RateQuota', message: 'Request throttled' }),
          { status: 429 }
        )
    );
    const provider = new QwencloudProvider({ fetch: fetchMock });

    await expect(
      collectMessageStream(provider, {
        model: 'qwencloud/qwen3.8-max',
        providerModel: 'qwen3.8-max',
        credential: paygCredential,
        maxTokens: 512,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow(/QwenCloud messages request failed \(429\).*Request throttled/s);
  });

  it('rejects a 200 message response that is not an event stream', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ code: 'InvalidParameter', message: 'bad model' }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
    );
    const provider = new QwencloudProvider({ fetch: fetchMock });

    await expect(
      collectMessageStream(provider, {
        model: 'qwencloud/qwen3.8-max',
        providerModel: 'qwen3.8-max',
        credential: paygCredential,
        maxTokens: 512,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('QwenCloud message stream failed (200)');
  });

  it('lists models from the OpenAI-compatible endpoint', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          object: 'list',
          data: [
            { id: 'qwen3.8-max', object: 'model' },
            { id: 'qwen3.8-flash', object: 'model' },
            { id: '', object: 'model' }
          ]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    const provider = new QwencloudProvider({ fetch: fetchMock });

    const models = await provider.listModels({ credential: paygCredential });

    expect(models).toEqual(['qwen3.8-max', 'qwen3.8-flash']);
    expect(fetchMock.mock.calls[0][0]).toBe('https://maas.qwencloudapi.com/compatible-mode/v1/models');
  });
});

describe('QwencloudProvider tools', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // Anthropic-shaped fixture (rides the /anthropic body verbatim).
  const anthropicTool = {
    name: 'get_weather',
    description: 'Look up current weather',
    input_schema: { type: 'object', properties: { city: { type: 'string' } } }
  };
  // OpenAI-shaped fixture (what the shared helpers map the above onto).
  const mappedChatTool = {
    type: 'function' as const,
    function: {
      name: 'get_weather',
      description: 'Look up current weather',
      parameters: { type: 'object', properties: { city: { type: 'string' } } }
    }
  };
  // OpenAI-shaped fixture (rides the chat body verbatim).
  const chatTool = mappedChatTool;

  const paygMessageRequest = {
    model: 'qwencloud/qwen3.8-max',
    providerModel: 'qwen3.8-max',
    credential: paygCredential,
    maxTokens: 512,
    messages: [{ role: 'user' as const, content: 'Weather in Tokyo?' }],
    tools: [anthropicTool],
    toolChoice: { type: 'tool' as const, name: 'get_weather' }
  };

  const chatRequest = {
    model: 'qwencloud/qwen3.8-max',
    providerModel: 'qwen3.8-max',
    credential: paygCredential,
    messages: [{ role: 'user' as const, content: 'Weather in Tokyo?' }]
  };

  function createToolUseMessageResponse(): Response {
    return new Response(
      JSON.stringify({
        id: 'msg_qc_tool',
        type: 'message',
        model: 'qwen3.8-max',
        content: [
          { type: 'text', text: 'Checking the weather.' },
          { type: 'tool_use', id: 'call_fixture', name: 'get_weather', input: { city: 'Tokyo' } }
        ],
        stop_reason: 'tool_use',
        usage: { input_tokens: 25, output_tokens: 18 }
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }

  function createToolCallsChatResponse(): Response {
    return new Response(
      JSON.stringify({
        id: 'chatcmpl_qc_tool',
        model: 'qwen3.8-max',
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [
                {
                  index: 0,
                  id: 'call_fixture',
                  type: 'function',
                  function: { name: 'get_weather', arguments: '{"city":"Tokyo"}' }
                }
              ]
            },
            finish_reason: 'tool_calls'
          }
        ],
        usage: { prompt_tokens: 19, completion_tokens: 12 }
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }

  it('declares tool support', () => {
    expect(new QwencloudProvider({ fetch: vi.fn() }).supportsTools).toBe(true);
  });

  it('carries tools and tool_choice on both native PAYG /anthropic request bodies', async () => {
    const messagesMock = vi.fn(async () => createToolUseMessageResponse());
    await new QwencloudProvider({ fetch: messagesMock }).messages(paygMessageRequest);
    const [, messagesInit] = messagesMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(messagesInit.body)).tools).toEqual([anthropicTool]);
    expect(JSON.parse(String(messagesInit.body)).tool_choice).toEqual({
      type: 'tool',
      name: 'get_weather'
    });

    const streamMock = vi.fn(async () =>
      sseResponse([
        'data: {"type":"message_start","message":{"id":"msg_qc_s"}}\n\n',
        'data: {"type":"message_stop"}\n\n'
      ])
    );
    const provider = new QwencloudProvider({ fetch: streamMock });
    for await (const _ of provider.streamMessages(paygMessageRequest)) {
      // Drain the stream; the assertion is on the outgoing body.
      void _;
    }
    const [, streamInit] = streamMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(streamInit.body)).tools).toEqual([anthropicTool]);
    expect(JSON.parse(String(streamInit.body)).tool_choice).toEqual({
      type: 'tool',
      name: 'get_weather'
    });
  });

  it('maps a non-stream /anthropic tool_use response onto toolCalls and finishReason', async () => {
    const provider = new QwencloudProvider({ fetch: vi.fn(async () => createToolUseMessageResponse()) });

    const response = await provider.messages(paygMessageRequest);

    expect(response.content).toBe('Checking the weather.');
    expect(response.toolCalls).toEqual([
      {
        id: 'call_fixture',
        type: 'function',
        function: { name: 'get_weather', arguments: '{"city":"Tokyo"}' }
      }
    ]);
    expect(response.finishReason).toBe('tool_calls');
  });

  it('carries tools and tool_choice on the chat body and omits both on toolChoice none', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    await new QwencloudProvider({ fetch: fetchMock }).chatCompletion({
      ...chatRequest,
      tools: [chatTool],
      toolChoice: 'auto'
    });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.tools).toEqual([chatTool]);
    expect(body.tool_choice).toBe('auto');

    const noneMock = vi.fn(async () => createChatCompletionResponse());
    await new QwencloudProvider({ fetch: noneMock }).chatCompletion({
      ...chatRequest,
      tools: [chatTool],
      toolChoice: 'none'
    });
    const [, noneInit] = noneMock.mock.calls[0] as [string, RequestInit];
    const noneBody = JSON.parse(String(noneInit.body));
    expect('tools' in noneBody).toBe(false);
    expect('tool_choice' in noneBody).toBe(false);
  });

  it('maps chat message.tool_calls onto toolCalls and finishReason (vendor index field dropped)', async () => {
    const provider = new QwencloudProvider({ fetch: vi.fn(async () => createToolCallsChatResponse()) });

    const response = await provider.chatCompletion({ ...chatRequest, tools: [chatTool] });

    expect(response.toolCalls).toEqual([
      {
        id: 'call_fixture',
        type: 'function',
        function: { name: 'get_weather', arguments: '{"city":"Tokyo"}' }
      }
    ]);
    expect(response.finishReason).toBe('tool_calls');
  });

  it('passes delta.tool_calls fragments through verbatim and closes with finish_reason tool_calls', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl_qc_s","choices":[{"index":0,"delta":{"role":"assistant"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_qc_s","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_fixture","type":"function","function":{"name":"get_weather","arguments":""}}]},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_qc_s","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"city\\":\\"Tokyo\\"}"}}]},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_qc_s","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":19,"completion_tokens":12}}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new QwencloudProvider({ fetch: fetchMock });

    const events = await collectStream(provider, { ...chatRequest, tools: [chatTool] });

    const chunks = events.map((event) => event.data as Record<string, unknown>);
    expect(chunks[1].choices).toEqual([
      {
        index: 0,
        delta: {
          tool_calls: [
            {
              index: 0,
              id: 'call_fixture',
              type: 'function',
              function: { name: 'get_weather', arguments: '' }
            }
          ]
        },
        finish_reason: null
      }
    ]);
    expect(chunks[2].choices).toEqual([
      {
        index: 0,
        delta: {
          tool_calls: [{ index: 0, function: { arguments: '{"city":"Tokyo"}' } }]
        },
        finish_reason: null
      }
    ]);
    expect(chunks[3].choices).toEqual([{ index: 0, delta: {}, finish_reason: 'tool_calls' }]);
    expect(chunks[3].usage).toEqual({ prompt_tokens: 19, completion_tokens: 12 });
  });

  it('converts Anthropic history and forwards OpenAI-shaped tools on the Token Plan messages branch', async () => {
    // Quota-blocked upstream until 2026-10-22 — hermetic fixture only;
    // the Token Plan surface is treated as OpenAI-shaped.
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new QwencloudProvider({ fetch: fetchMock });

    await provider.messages({
      model: 'qwencloud/qwen3.8-max',
      providerModel: 'qwen3.8-max',
      credential: tokenPlanCredential,
      maxTokens: 512,
      system: 'You are helpful.',
      tools: [anthropicTool],
      toolChoice: { type: 'tool', name: 'get_weather' },
      messages: [
        { role: 'user', content: 'Weather in Tokyo?' },
        {
          role: 'assistant',
          content: [
            { type: 'tool_use', id: 'call_fixture', name: 'get_weather', input: { city: 'Tokyo' } }
          ]
        },
        {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'call_fixture', content: 'sunny, 22°C' }]
        }
      ]
    });

    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://token-plan.maas.qwencloudapi.com/compatible-mode/v1/chat/completions'
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.messages).toEqual([
      { role: 'system', content: 'You are helpful.' },
      { role: 'user', content: 'Weather in Tokyo?' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: 'call_fixture',
            type: 'function',
            function: { name: 'get_weather', arguments: '{"city":"Tokyo"}' }
          }
        ]
      },
      { role: 'tool', tool_call_id: 'call_fixture', content: 'sunny, 22°C' }
    ]);
    expect(body.tools).toEqual([mappedChatTool]);
    expect(body.tool_choice).toEqual({ type: 'function', function: { name: 'get_weather' } });
  });

  it('forwards OpenAI-shaped tools from the Token Plan stream branch to streamChatCompletion', async () => {
    const provider = new QwencloudProvider({ fetch: vi.fn() });
    const streamChatCompletion = vi.fn(async function* (): AsyncGenerator<ProviderStreamEvent> {
      // Empty stream: the translator yields no events for no input.
    });
    provider.streamChatCompletion = streamChatCompletion;

    const events = await collectMessageStream(provider, {
      model: 'qwencloud/qwen3.8-max',
      providerModel: 'qwen3.8-max',
      credential: tokenPlanCredential,
      maxTokens: 512,
      messages: [{ role: 'user', content: 'Weather in Tokyo?' }],
      tools: [anthropicTool],
      toolChoice: { type: 'any' }
    });

    expect(events).toEqual([]);
    const forwarded = streamChatCompletion.mock.calls[0][0] as ProviderChatCompletionRequest;
    expect(forwarded.tools).toEqual([mappedChatTool]);
    expect(forwarded.toolChoice).toBe('required');
  });
});

describe('QwencloudProvider image generation (DashScope-native multimodal endpoint)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  function createImageResponse(urls: string[], extraContent: unknown[] = []): Response {
    return new Response(
      JSON.stringify({
        request_id: 'req_img_1',
        output: {
          choices: urls.map((url) => ({
            finish_reason: 'stop',
            message: {
              role: 'assistant',
              content: [{ image: url }, ...extraContent]
            }
          }))
        },
        usage: { image_count: urls.length }
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }

  function createDownloadResponse(): Response {
    return new Response(pngBytes, { status: 200, headers: { 'content-type': 'image/png' } });
  }

  it('posts generations to the native multimodal path with size x→* conversion and downloads b64', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(createImageResponse(['https://oss.example/signed.png']))
      .mockResolvedValueOnce(createDownloadResponse());
    const provider = new QwencloudProvider({ fetch: fetchMock, now: () => 1_790_000_000_000 });

    const response = await provider.imageGeneration({
      model: 'qwencloud/z-image-turbo',
      providerModel: 'z-image-turbo',
      credential: paygCredential,
      prompt: 'a tiny red paperclip',
      n: 1,
      size: '1024x1024'
    });

    expect(response).toEqual({
      created: 1_790_000_000,
      data: [{ b64_json: pngBytes.toString('base64') }]
    });
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      'https://maas.qwencloudapi.com/api/v1/services/aigc/multimodal-generation/generation',
      {
        method: 'POST',
        headers: {
          authorization: 'Bearer sk-payg-key',
          'content-type': 'application/json'
        },
        body: JSON.stringify({
          model: 'z-image-turbo',
          input: {
            messages: [{ role: 'user', content: [{ text: 'a tiny red paperclip' }] }]
          },
          parameters: { size: '1024*1024', n: 1 }
        })
      }
    );
    // No auth headers on the signed-URL download.
    expect(fetchMock).toHaveBeenNthCalledWith(2, 'https://oss.example/signed.png');
  });

  it('collects one image per choice (wan n=2 envelope) and skips text echoes', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(createImageResponse(['https://oss.example/a.png', 'https://oss.example/b.png']))
      .mockResolvedValueOnce(createDownloadResponse())
      .mockResolvedValueOnce(createDownloadResponse());
    const provider = new QwencloudProvider({ fetch: fetchMock });

    const response = await provider.imageGeneration({
      model: 'qwencloud/wan2.7-image',
      providerModel: 'wan2.7-image',
      credential: paygCredential,
      prompt: 'a tiny red paperclip'
    });

    expect(response.data).toEqual([
      { b64_json: pngBytes.toString('base64') },
      { b64_json: pngBytes.toString('base64') }
    ]);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    // size/n omitted → no parameters keys.
    expect(body.parameters).toEqual({});
  });

  it('returns signed URLs verbatim in url mode without downloading', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      createImageResponse(['https://oss.example/signed.png'])
    );
    const provider = new QwencloudProvider({ fetch: fetchMock });

    const response = await provider.imageGeneration({
      model: 'qwencloud/qwen-image-3.0-pro',
      providerModel: 'qwen-image-3.0-pro',
      credential: paygCredential,
      prompt: 'a tiny red paperclip',
      responseFormat: 'url'
    });

    expect(response.data).toEqual([{ url: 'https://oss.example/signed.png' }]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('routes the native image path to the token-plan host for sk-sp- keys', async () => {
    const fetchMock = vi.fn().mockResolvedValue(createImageResponse(['https://oss.example/s.png']));
    const provider = new QwencloudProvider({ fetch: fetchMock });

    await provider.imageGeneration({
      model: 'qwencloud/qwen-image-3.0-pro',
      providerModel: 'qwen-image-3.0-pro',
      credential: tokenPlanCredential,
      prompt: 'p',
      responseFormat: 'url'
    });

    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://token-plan.maas.qwencloudapi.com/api/v1/services/aigc/multimodal-generation/generation'
    );
  });

  it('surfaces vendor InvalidParameter failures verbatim', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          request_id: 'r1',
          code: 'InvalidParameter',
          message: 'Input should be less than or equal to 1: parameters.n'
        }),
        { status: 400 }
      )
    );
    const provider = new QwencloudProvider({ fetch: fetchMock });

    await expect(
      provider.imageGeneration({
        model: 'qwencloud/z-image-turbo',
        providerModel: 'z-image-turbo',
        credential: paygCredential,
        prompt: 'p',
        n: 4
      })
    ).rejects.toThrow(
      /QwenCloud image generation failed \(400\).*less than or equal to 1: parameters\.n/
    );
  });

  it('rejects a no-images 200 envelope with the body head', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ output: { choices: [] } }), { status: 200 })
    );
    const provider = new QwencloudProvider({ fetch: fetchMock });

    await expect(
      provider.imageGeneration({
        model: 'qwencloud/wan2.7-image',
        providerModel: 'wan2.7-image',
        credential: paygCredential,
        prompt: 'p'
      })
    ).rejects.toThrow(/response contained no images/);
  });

  it.each([
    ['quality', { quality: 'hd' } as const, /does not support the "quality" parameter/],
    ['output_format', { outputFormat: 'jpeg' } as const, /does not support the "output_format" parameter/]
  ])('honest-400s %s before any network call', async (_label, extra, pattern) => {
    const fetchMock = vi.fn();
    const provider = new QwencloudProvider({ fetch: fetchMock });

    await expect(
      provider.imageGeneration({
        model: 'qwencloud/qwen-image-3.0-pro',
        providerModel: 'qwen-image-3.0-pro',
        credential: paygCredential,
        prompt: 'p',
        ...extra
      })
    ).rejects.toThrow(pattern);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['huge', /expected "width\*height"/],
    ['1024', /expected "width\*height"/]
  ])('honest-400s malformed size "%s" pre-network', async (size, pattern) => {
    const fetchMock = vi.fn();
    const provider = new QwencloudProvider({ fetch: fetchMock });

    await expect(
      provider.imageGeneration({
        model: 'qwencloud/wan2.7-image',
        providerModel: 'wan2.7-image',
        credential: paygCredential,
        prompt: 'p',
        size
      })
    ).rejects.toThrow(pattern);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('QwencloudProvider image editing (reference-conditioned)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  function createImageResponse(url: string): Response {
    return new Response(
      JSON.stringify({
        output: {
          choices: [
            { finish_reason: 'stop', message: { role: 'assistant', content: [{ image: url }] } }
          ]
        }
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }

  it('sends references as {image} content items ahead of the prompt and wraps raw b64', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(createImageResponse('https://oss.example/edited.png'))
      .mockResolvedValueOnce(new Response(pngBytes, { status: 200 }));
    const provider = new QwencloudProvider({ fetch: fetchMock });

    const response = await provider.imageEdit({
      model: 'qwencloud/qwen-image-3.0-pro',
      providerModel: 'qwen-image-3.0-pro',
      credential: paygCredential,
      prompt: 'put a red party hat on the subject',
      image: ['data:image/png;base64,AAA', 'https://example.com/ref.png', 'BBBB'],
      size: '1024x1024'
    });

    expect(response.data[0]?.b64_json).toBe(pngBytes.toString('base64'));
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.model).toBe('qwen-image-3.0-pro');
    expect(body.input.messages[0].content).toEqual([
      { image: 'data:image/png;base64,AAA' },
      { image: 'https://example.com/ref.png' },
      { image: 'data:image/png;base64,BBBB' },
      { text: 'put a red party hat on the subject' }
    ]);
    expect(body.parameters).toEqual({ size: '1024*1024' });
  });

  it('honest-400s mask (no region mask upstream)', async () => {
    const fetchMock = vi.fn();
    const provider = new QwencloudProvider({ fetch: fetchMock });

    await expect(
      provider.imageEdit({
        model: 'qwencloud/qwen-image-3.0-pro',
        providerModel: 'qwen-image-3.0-pro',
        credential: paygCredential,
        prompt: 'p',
        image: 'AAAA',
        mask: 'MASK'
      })
    ).rejects.toThrow(/does not support the "mask" parameter/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('honest-400s an empty reference array', async () => {
    const fetchMock = vi.fn();
    const provider = new QwencloudProvider({ fetch: fetchMock });

    await expect(
      provider.imageEdit({
        model: 'qwencloud/qwen-image-3.0-pro',
        providerModel: 'qwen-image-3.0-pro',
        credential: paygCredential,
        prompt: 'p',
        image: []
      })
    ).rejects.toThrow(/needs at least one image reference.*an empty array/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['empty string', '', /Blank image reference at index 0/],
    ['blank entry', ['  '], /Blank image reference at index 0/]
  ])('honest-400s %s references', async (_label, image, pattern) => {
    const fetchMock = vi.fn();
    const provider = new QwencloudProvider({ fetch: fetchMock });

    await expect(
      provider.imageEdit({
        model: 'qwencloud/qwen-image-3.0-pro',
        providerModel: 'qwen-image-3.0-pro',
        credential: paygCredential,
        prompt: 'p',
        image
      })
    ).rejects.toThrow(pattern);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('QwencloudProvider speechGeneration (audio Phase 2, spec #8)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const wavBytes = Buffer.from([0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00]);

  function createTtsResponse(url: string): Response {
    return new Response(
      JSON.stringify({
        output: {
          audio: { data: '', expires_at: 1793139978, id: 'audio_test', url },
          finish_reason: 'stop'
        },
        usage: { characters: 47 },
        request_id: 'req_tts_1'
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }

  it('posts the TTS dialect, downloads the OSS url, and answers wav bytes', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(createTtsResponse('https://oss.example/signed.wav'))
      .mockResolvedValueOnce(new Response(wavBytes, { status: 200, headers: { 'content-type': 'audio/wav' } }));
    const provider = new QwencloudProvider({ fetch: fetchMock });

    const response = await provider.speechGeneration({
      model: 'qwencloud/qwen3-tts-flash',
      providerModel: 'qwen3-tts-flash',
      credential: paygCredential,
      input: 'Hello from the Qwen audio lane.',
      voice: 'Cherry',
      responseFormat: 'wav'
    });

    expect(response.contentType).toBe('audio/wav');
    expect(Array.from(response.audio)).toEqual([0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00]);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://maas.qwencloudapi.com/api/v1/services/aigc/multimodal-generation/generation');
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'qwen3-tts-flash',
      input: { text: 'Hello from the Qwen audio lane.', voice: 'Cherry' }
    });
    // The OSS download carries no auth headers (self-contained signature) —
    // the call passes the URL alone.
    const downloadCall = fetchMock.mock.calls[1] as unknown[];
    expect(downloadCall[0]).toBe('https://oss.example/signed.wav');
    expect(downloadCall[1]).toBeUndefined();
  });

  it('maps the gateway default voice "alloy" to Cherry and routes token-plan keys to their host', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(createTtsResponse('https://oss.example/signed.wav'))
      .mockResolvedValueOnce(new Response(wavBytes, { status: 200 }));
    const provider = new QwencloudProvider({ fetch: fetchMock });

    await provider.speechGeneration({
      model: 'qwencloud/qwen3-tts-flash',
      providerModel: 'qwen3-tts-flash',
      credential: tokenPlanCredential,
      input: 'hello',
      voice: 'alloy',
      responseFormat: 'wav'
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://token-plan.maas.qwencloudapi.com/api/v1/services/aigc/multimodal-generation/generation');
    expect(JSON.parse(String(init.body))).toMatchObject({ input: { voice: 'Cherry' } });
  });

  it('honest-400s non-wav formats, >600-char input, speed, and instructions', async () => {
    const fetchMock = vi.fn();
    const provider = new QwencloudProvider({ fetch: fetchMock });

    const cases = [
      { responseFormat: 'mp3' },
      { speed: 1.2 },
      { instructions: 'cheerful' },
      { input: 'x'.repeat(601) }
    ];
    for (const extra of cases) {
      const error = await provider
        .speechGeneration({
          model: 'qwencloud/qwen3-tts-flash',
          providerModel: 'qwen3-tts-flash',
          credential: paygCredential,
          input: 'hello',
          voice: 'Cherry',
          responseFormat: 'wav',
          ...extra
        })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(InvalidRequestError);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('surfaces upstream InvalidParameter verbatim and names the gap when no url arrives', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ code: 'InvalidParameter', message: 'The voice property is required.', request_id: 'r1' }),
          { status: 400, headers: { 'content-type': 'application/json' } }
        )
    );
    const provider = new QwencloudProvider({ fetch: fetchMock });

    const error = await provider
      .speechGeneration({
        model: 'qwencloud/qwen3-tts-flash',
        providerModel: 'qwen3-tts-flash',
        credential: paygCredential,
        input: 'hi',
        voice: 'NotAVoice',
        responseFormat: 'wav'
      })
      .catch((caught: unknown) => caught);

    expect((error as Error).message).toContain('QwenCloud TTS failed (400)');
    expect((error as Error).message).toContain('The voice property is required.');
  });

  it('throws the missing-credential error before any fetch for TTS', async () => {
    const fetchMock = vi.fn();
    const provider = new QwencloudProvider({ fetch: fetchMock });

    const error = await provider
      .speechGeneration({
        model: 'qwencloud/qwen3-tts-flash',
        providerModel: 'qwen3-tts-flash',
        input: 'hi',
        voice: 'Cherry',
        responseFormat: 'wav'
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProviderCredentialMissingError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('QwencloudProvider speechTranscription (audio Phase 2, spec #8)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function createAsrResponse(): Response {
    return new Response(
      JSON.stringify({
        id: 'chatcmpl_qc_asr',
        model: 'qwen3-asr-flash',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: 'The quick brown fox jumps over the lazy dog.' },
            finish_reason: 'stop'
          }
        ],
        usage: {
          prompt_tokens: 85,
          completion_tokens: 17,
          total_tokens: 102,
          seconds: 3,
          prompt_tokens_details: { audio_tokens: 85, text_tokens: 0 }
        }
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }

  it('posts the data-URL input_audio dialect on the compatible-mode lane and passes usage through', async () => {
    const fetchMock = vi.fn(async () => createAsrResponse());
    const provider = new QwencloudProvider({ fetch: fetchMock });
    const payload = new Uint8Array([0x49, 0x44, 0x33, 0x04]);

    const response = await provider.speechTranscription({
      model: 'qwencloud/qwen3-asr-flash',
      providerModel: 'qwen3-asr-flash',
      credential: paygCredential,
      file: { data: payload, filename: 'clip.mp3', contentType: 'audio/mpeg' },
      responseFormat: 'json'
    });

    expect(response.text).toBe('The quick brown fox jumps over the lazy dog.');
    expect(response.usage).toMatchObject({ seconds: 3 });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://maas.qwencloudapi.com/compatible-mode/v1/chat/completions');
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'qwen3-asr-flash',
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'input_audio',
              input_audio: { data: `data:audio/mpeg;base64,${Buffer.from(payload).toString('base64')}` }
            }
          ]
        }
      ]
    });
  });

  it('serves text as {text} alone and derives the mime from the filename when the content-type is generic', async () => {
    const fetchMock = vi.fn(async () => createAsrResponse());
    const provider = new QwencloudProvider({ fetch: fetchMock });

    const response = await provider.speechTranscription({
      model: 'qwencloud/qwen3-asr-flash',
      providerModel: 'qwen3-asr-flash',
      credential: paygCredential,
      file: { data: new Uint8Array([0x52, 0x49]), filename: 'clip.wav', contentType: 'application/octet-stream' },
      responseFormat: 'text'
    });

    expect(response).toEqual({ text: 'The quick brown fox jumps over the lazy dog.' });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toMatchObject({
      messages: [{ content: [{ input_audio: { data: expect.stringMatching(/^data:audio\/wav;base64,/) } }] }]
    });
  });

  it('honest-400s srt/vtt, undeterminable formats, and the language/prompt/temperature knobs', async () => {
    const fetchMock = vi.fn();
    const provider = new QwencloudProvider({ fetch: fetchMock });

    const cases: Array<Parameters<QwencloudProvider['speechTranscription']>[0]> = [
      {
        model: 'qwencloud/qwen3-asr-flash',
        providerModel: 'qwen3-asr-flash',
        credential: paygCredential,
        file: { data: new Uint8Array([1]), filename: 'clip.mp3', contentType: 'audio/mpeg' },
        responseFormat: 'srt'
      },
      {
        model: 'qwencloud/qwen3-asr-flash',
        providerModel: 'qwen3-asr-flash',
        credential: paygCredential,
        file: { data: new Uint8Array([1]), filename: 'clip.bin', contentType: 'application/octet-stream' }
      },
      {
        model: 'qwencloud/qwen3-asr-flash',
        providerModel: 'qwen3-asr-flash',
        credential: paygCredential,
        file: { data: new Uint8Array([1]), filename: 'clip.mp3', contentType: 'audio/mpeg' },
        language: 'en'
      }
    ];
    for (const request of cases) {
      const error = await provider.speechTranscription(request).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(InvalidRequestError);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('surfaces the bare-base64 upstream rejection verbatim when it leaks through', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            error: {
              message:
                '<400> InternalError.Algo.InvalidParameter: The provided URL does not appear to be valid. Ensure it is correctly formatted.',
              type: 'invalid_request_error',
              code: 'invalid_parameter_error'
            }
          }),
          { status: 400, headers: { 'content-type': 'application/json' } }
        )
    );
    const provider = new QwencloudProvider({ fetch: fetchMock });

    const error = await provider
      .speechTranscription({
        model: 'qwencloud/qwen3-asr-flash',
        providerModel: 'qwen3-asr-flash',
        credential: paygCredential,
        file: { data: new Uint8Array([1]), filename: 'clip.mp3', contentType: 'audio/mpeg' }
      })
      .catch((caught: unknown) => caught);

    expect((error as Error).message).toContain('QwenCloud transcription failed (400)');
    expect((error as Error).message).toContain('The provided URL does not appear to be valid');
  });
});

// --- Audio input on the chat lane (audio roadmap Part C, C-2) ---------------
// The qwencloud dialect: input_audio with `data` = data-URL (the DashScope
// quirk the ASR lane pinned — bare b64 400s upstream), format riding alongside.
describe('QwencloudProvider audio-input chat (Part C)', () => {
  const fixtureRequest = (content: unknown, providerModel = 'qwen3.5-omni-flash') => ({
    model: `qwencloud/${providerModel}`,
    providerModel,
    credential: paygCredential,
    messages: [{ role: 'user' as const, content: content as never }]
  });

  it('declares supportsAudioInput and wraps b64 into the data-URL input_audio dialect (sync)', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          id: 'chatcmpl_omni_1',
          model: 'qwen3.5-omni-flash',
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: 'The secret phrase is marigold 72.' },
              finish_reason: 'stop'
            }
          ],
          usage: {
            prompt_tokens: 41,
            completion_tokens: 14,
            prompt_tokens_details: { audio_tokens: 23 }
          }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    const provider = new QwencloudProvider({ fetch: fetchMock });
    expect(provider.supportsAudioInput).toBe(true);

    const result = await provider.chatCompletion(
      fixtureRequest([
        { type: 'text', text: 'Describe everything you can hear in this audio clip.' },
        { type: 'audio', data: 'AAEC', format: 'wav' }
      ])
    );

    const body = JSON.parse((fetchMock.mock.calls[0]?.[1] as { body: string }).body);
    // data-URL in `data` — the Phase-2 ASR-lane quirk, same on omni chat —
    // with the format field alongside (the live-pinned wire).
    expect(body.messages[0].content).toEqual([
      { type: 'text', text: 'Describe everything you can hear in this audio clip.' },
      { type: 'input_audio', input_audio: { data: 'data:audio/wav;base64,AAEC', format: 'wav' } }
    ]);
    // The thinking switch never rides omni ids (the pinned wire has none).
    expect(body.enable_thinking).toBeUndefined();

    // PC-10: the upstream audio-token meter maps into the hub usage.
    expect(result.usage).toEqual({
      inputTokens: 41,
      outputTokens: 14,
      audioInputTokens: 23
    });
  });

  it('derives mp3 mimes as audio/mpeg in the data-URL wrap', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new QwencloudProvider({ fetch: fetchMock });

    await provider.chatCompletion(fixtureRequest([{ type: 'audio', data: 'AAEC', format: 'mp3' }]));

    const body = JSON.parse((fetchMock.mock.calls[0]?.[1] as { body: string }).body);
    expect(body.messages[0].content).toEqual([
      { type: 'input_audio', input_audio: { data: 'data:audio/mpeg;base64,AAEC', format: 'mp3' } }
    ]);
  });

  it('forwards the same dialect on the stream lane and carries the audio-token detail block (PC-8/PC-10)', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"v1","object":"chat.completion.chunk","created":1,"model":"qwen3.5-omni-flash","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n',
        'data: {"id":"v1","object":"chat.completion.chunk","created":1,"model":"qwen3.5-omni-flash","choices":[{"index":0,"delta":{"content":"marigold 72"},"finish_reason":"stop"}],"usage":{"prompt_tokens":9,"completion_tokens":2,"prompt_tokens_details":{"audio_tokens":23}}}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new QwencloudProvider({ fetch: fetchMock });

    const events = await collectStream(
      provider,
      fixtureRequest([{ type: 'audio', data: 'AAEC', format: 'wav' }], 'qwen3.8-omni-flash')
    );

    const body = JSON.parse((fetchMock.mock.calls[0]?.[1] as { body: string }).body);
    expect(body.messages[0].content).toEqual([
      { type: 'input_audio', input_audio: { data: 'data:audio/wav;base64,AAEC', format: 'wav' } }
    ]);
    expect(body.enable_thinking).toBeUndefined();
    const closing = events.at(-1)?.data as { usage?: Record<string, unknown> };
    expect(closing.usage).toEqual({
      prompt_tokens: 9,
      completion_tokens: 2,
      prompt_tokens_details: { audio_tokens: 23 }
    });
  });

  it('keeps enable_thinking on qwen3 TEXT ids (existing lane untouched) and string content byte-identical', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new QwencloudProvider({ fetch: fetchMock });

    await provider.chatCompletion(fixtureRequest('hello', 'qwen3.8-max'));

    const body = JSON.parse((fetchMock.mock.calls[0]?.[1] as { body: string }).body);
    expect(body.messages).toEqual([{ role: 'user', content: 'hello' }]);
    expect(body.enable_thinking).toBe(true);
  });
});
