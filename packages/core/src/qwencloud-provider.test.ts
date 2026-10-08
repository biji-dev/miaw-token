import { afterEach, describe, expect, it, vi } from 'vitest';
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
