import { describe, expect, it } from 'vitest';
import {
  normalizeChatFinishReason,
  parseOpenAiChatSse,
  toProviderToolCalls
} from './openai-chat-sse.js';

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

type CollectedEvents = Awaited<ReturnType<typeof collect>>;

async function collect(response: Response, model = 'gpt-5.5', now?: () => number) {
  const events = [];
  for await (const event of parseOpenAiChatSse(response, model, now ? { now } : {})) {
    events.push(event);
  }
  return events;
}

function deltas(events: CollectedEvents) {
  return events.map((event) => {
    if (event.type !== 'chat.completion.chunk') {
      return event;
    }
    const data = event.data as { choices: Array<{ delta: Record<string, unknown> }> };
    return data.choices[0]?.delta;
  });
}

describe('parseOpenAiChatSse', () => {
  it('emits the incremental lifecycle for the api.openai.com shape (usage on a trailing choices-empty chunk, recorded live 2026-10-08)', async () => {
    const events = await collect(
      sseResponse([
        'data: {"id":"chatcmpl-EWc","object":"chat.completion.chunk","created":1791442587,"model":"gpt-5.5-2026-04-23","service_tier":"default","system_fingerprint":null,"choices":[{"index":0,"delta":{"role":"assistant","content":"","refusal":null},"finish_reason":null}],"usage":null,"obfuscation":"PZhrRQjI"}\n\n',
        'data: {"id":"chatcmpl-EWc","object":"chat.completion.chunk","created":1791442587,"model":"gpt-5.5-2026-04-23","choices":[{"index":0,"delta":{"content":"1"},"finish_reason":null}],"usage":null}\n\n',
        'data: {"id":"chatcmpl-EWc","object":"chat.completion.chunk","created":1791442587,"model":"gpt-5.5-2026-04-23","choices":[{"index":0,"delta":{"content":","},"finish_reason":null}],"usage":null}\n\n',
        'data: {"id":"chatcmpl-EWc","object":"chat.completion.chunk","created":1791442587,"model":"gpt-5.5-2026-04-23","choices":[{"index":0,"delta":{"content":"2"},"finish_reason":null}],"usage":null}\n\n',
        'data: {"id":"chatcmpl-EWc","object":"chat.completion.chunk","created":1791442587,"model":"gpt-5.5-2026-04-23","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":null}\n\n',
        'data: {"id":"chatcmpl-EWc","object":"chat.completion.chunk","created":1791442587,"model":"gpt-5.5-2026-04-23","choices":[],"usage":{"prompt_tokens":18,"completion_tokens":39,"total_tokens":57,"completion_tokens_details":{"reasoning_tokens":21}}}\n\n',
        'data: [DONE]\n\n'
      ])
    );

    expect(deltas(events)).toEqual([
      { role: 'assistant', content: '' },
      { content: '1' },
      { content: ',' },
      { content: '2' },
      {}
    ]);
    const closing = events.at(-1)?.data as {
      choices: Array<{ finish_reason: string | null }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    expect(closing.choices[0]?.finish_reason).toBe('stop');
    expect(closing.usage).toEqual({ prompt_tokens: 18, completion_tokens: 39 });
  });

  it('emits the incremental lifecycle for the deepseek shape (reasoning deltas, usage inline on the finish chunk, recorded live 2026-10-08)', async () => {
    const events = await collect(
      sseResponse([
        'data: {"id":"f48c","object":"chat.completion.chunk","created":1791442614,"model":"deepseek-flash","system_fingerprint":"aeb5","choices":[{"index":0,"delta":{"role":"assistant","content":null,"reasoning_content":""},"logprobs":null,"finish_reason":null}]}\n\n',
        'data: {"id":"f48c","object":"chat.completion.chunk","created":1791442614,"model":"deepseek-flash","choices":[{"index":0,"delta":{"content":null,"reasoning_content":"We"},"logprobs":null,"finish_reason":null}]}\n\n',
        'data: {"id":"f48c","object":"chat.completion.chunk","created":1791442614,"model":"deepseek-flash","choices":[{"index":0,"delta":{"content":null,"reasoning_content":" need to count."},"logprobs":null,"finish_reason":null}]}\n\n',
        'data: {"id":"f48c","object":"chat.completion.chunk","created":1791442614,"model":"deepseek-flash","choices":[{"index":0,"delta":{"content":"1, 2, 3, 4, 5","reasoning_content":null},"logprobs":null,"finish_reason":null}]}\n\n',
        'data: {"id":"f48c","object":"chat.completion.chunk","created":1791442614,"model":"deepseek-flash","choices":[{"index":0,"delta":{"content":"","reasoning_content":null},"logprobs":null,"finish_reason":"stop"}],"usage":{"prompt_tokens":42,"completion_tokens":48,"total_tokens":90,"prompt_tokens_details":{"cached_tokens":0},"completion_tokens_details":{"reasoning_tokens":38}}}\n\n',
        'data: [DONE]\n\n'
      ]),
      'deepseek-flash'
    );

    expect(deltas(events)).toEqual([
      { role: 'assistant', content: '' },
      { reasoning_content: 'We' },
      { reasoning_content: ' need to count.' },
      { content: '1, 2, 3, 4, 5' },
      {}
    ]);
    const closing = events.at(-1)?.data as {
      model: string;
      choices: Array<{ finish_reason: string | null }>;
      usage?: unknown;
    };
    expect(closing.model).toBe('deepseek-flash');
    expect(closing.choices[0]?.finish_reason).toBe('stop');
    // Part C (PC-10): prompt_tokens_details rides the closing chunk verbatim
    // when upstream sends it (audio_tokens metering on the audio-input lane).
    expect(closing.usage).toEqual({
      prompt_tokens: 42,
      completion_tokens: 48,
      prompt_tokens_details: { cached_tokens: 0 }
    });
  });

  it('emits the incremental lifecycle for the zai-web sidecar shape (no role field, no usage ever, bursts; recorded live 2026-10-08)', async () => {
    const events = await collect(
      sseResponse([
        'data: {"choices":[{"delta":{"content":""},"finish_reason":null,"index":0}],"created":1791442906,"id":"chatcmpl-2500","model":"glm-5.3","object":"chat.completion.chunk"}\n\n',
        'data: {"choices":[{"delta":{"reasoning_content":"The user wants me to count from one to five, using digits only,"},"finish_reason":null,"index":0}],"created":1791442906,"id":"chatcmpl-2500","model":"glm-5.3","object":"chat.completion.chunk"}\n\n',
        'data: {"choices":[{"delta":{"reasoning_content":" comma separated.\\n\\nSo: 1, 2, 3, 4, 5"},"finish_reason":null,"index":0}],"created":1791442906,"id":"chatcmpl-2500","model":"glm-5.3","object":"chat.completion.chunk"}\n\n',
        'data: {"choices":[{"delta":{"content":"\\n1, 2, 3, 4, 5"},"finish_reason":null,"index":0}],"created":1791442909,"id":"chatcmpl-2500","model":"glm-5.3","object":"chat.completion.chunk"}\n\n',
        'data: {"choices":[{"delta":{"content":""},"finish_reason":"stop","index":0}],"created":1791442909,"id":"chatcmpl-2500","model":"glm-5.3","object":"chat.completion.chunk"}\n\n',
        'data: [DONE]\n\n'
      ]),
      'glm-5.3'
    );

    expect(deltas(events)).toEqual([
      { role: 'assistant', content: '' },
      { reasoning_content: 'The user wants me to count from one to five, using digits only,' },
      { reasoning_content: ' comma separated.\n\nSo: 1, 2, 3, 4, 5' },
      { content: '\n1, 2, 3, 4, 5' },
      {}
    ]);
    const closing = events.at(-1)?.data as {
      model: string;
      choices: Array<{ finish_reason: string | null }>;
      usage?: unknown;
    };
    expect(closing.model).toBe('glm-5.3');
    expect(closing.choices[0]?.finish_reason).toBe('stop');
    expect(closing.usage).toBeUndefined();
  });

  it('reassembles chunks whose SSE frames are split across network reads mid-JSON', async () => {
    const whole =
      'data: {"choices":[{"delta":{"content":"hel"},"finish_reason":null,"index":0}]}\n\n' +
      'data: {"choices":[{"delta":{"content":"lo"},"finish_reason":null,"index":0}]}\n\n' +
      'data: {"choices":[{"delta":{},"finish_reason":"stop","index":0}]}\n\n' +
      'data: [DONE]\n\n';
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        // Split at awkward boundaries: inside a JSON payload and between the
        // two newlines that terminate a frame.
        controller.enqueue(encoder.encode(whole.slice(0, 37)));
        controller.enqueue(encoder.encode(whole.slice(37, 121)));
        controller.enqueue(encoder.encode(whole.slice(121)));
        controller.close();
      }
    });

    const events = await collect(
      new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    );

    expect(deltas(events)).toEqual([
      { role: 'assistant', content: '' },
      { content: 'hel' },
      { content: 'lo' },
      {}
    ]);
  });

  it('skips unparseable data lines instead of failing the stream (zai-web newline-in-JSON hiccup precedent)', async () => {
    const events = await collect(
      sseResponse([
        'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":null,"index":0}]}\n\n',
        'data: {"choices":[{"delta":{"content":"bro\nken"},"finish_reason":null,"index":0}]}\n\n',
        'data: not-json\n\n',
        'data: {"choices":[{"delta":{},"finish_reason":"stop","index":0}]}\n\n',
        'data: [DONE]\n\n'
      ])
    );

    expect(deltas(events)).toEqual([
      { role: 'assistant', content: '' },
      { content: 'ok' },
      {}
    ]);
  });

  it('throws on an in-band error frame instead of ending as a silent empty stream (zai-web capacity errors, live 2026-10-08)', async () => {
    await expect(
      collect(
        sseResponse([
          'data: {"choices":[{"delta":{"content":""},"finish_reason":null,"index":0}],"id":"chatcmpl-x","model":"glm-5.3","object":"chat.completion.chunk"}\n\n',
          'data: {"error":{"code":500,"message":"Model is currently at capacity. Please try again later or switch to another model.","param":null,"type":"api_error"}}\n\n',
          'data: [DONE]\n\n'
        ]),
        'glm-5.3'
      )
    ).rejects.toThrow(
      'OpenAI-compatible stream error: Model is currently at capacity. Please try again later or switch to another model.'
    );
  });

  it('throws on an in-band error frame with a non-object error value', async () => {
    await expect(
      collect(
        sseResponse([
          'data: {"error":"upstream exploded"}\n\n',
          'data: [DONE]\n\n'
        ])
      )
    ).rejects.toThrow('OpenAI-compatible stream error: upstream exploded');
  });

  it('closes politely when the stream ends without [DONE] (minimax precedent) and without a finish_reason', async () => {
    const events = await collect(
      sseResponse([
        'data: {"choices":[{"delta":{"content":"partial"},"finish_reason":null,"index":0}]}\n\n'
      ])
    );

    expect(deltas(events)).toEqual([
      { role: 'assistant', content: '' },
      { content: 'partial' },
      {}
    ]);
    const closing = events.at(-1)?.data as {
      choices: Array<{ finish_reason: string | null }>;
      usage?: unknown;
    };
    expect(closing.choices[0]?.finish_reason).toBe('stop');
    expect(closing.usage).toBeUndefined();
  });

  it('closes exactly once when [DONE] follows the finish chunk and maps finish_reason length through', async () => {
    const events = await collect(
      sseResponse([
        'data: {"choices":[{"delta":{"content":"cut off"},"finish_reason":"length","index":0}],"usage":{"prompt_tokens":5,"completion_tokens":6}}\n\n',
        'data: [DONE]\n\n'
      ])
    );

    expect(deltas(events)).toEqual([
      { role: 'assistant', content: '' },
      { content: 'cut off' },
      {}
    ]);
    expect(events).toHaveLength(3);
    const closing = events.at(-1)?.data as {
      choices: Array<{ finish_reason: string | null }>;
      usage?: unknown;
    };
    expect(closing.choices[0]?.finish_reason).toBe('length');
    expect(closing.usage).toEqual({ prompt_tokens: 5, completion_tokens: 6 });
  });

  it('lets the last usage seen on any chunk win (inline superseded by trailing)', async () => {
    const events = await collect(
      sseResponse([
        'data: {"choices":[{"delta":{},"finish_reason":"stop","index":0}],"usage":{"prompt_tokens":5,"completion_tokens":6}}\n\n',
        'data: {"choices":[],"usage":{"prompt_tokens":7,"completion_tokens":8}}\n\n',
        'data: [DONE]\n\n'
      ])
    );

    const closing = events.at(-1)?.data as { usage?: { prompt_tokens?: number } };
    expect(closing.usage).toEqual({ prompt_tokens: 7, completion_tokens: 8 });
  });

  it('uses the injected clock for the chunk created timestamp', async () => {
    const events = await collect(
      sseResponse([
        'data: {"choices":[{"delta":{"content":"x"},"finish_reason":null,"index":0}]}\n\n',
        'data: [DONE]\n\n'
      ]),
      'gpt-5.5',
      () => 1_700_000_000_000
    );

    const data = events[0]?.data as { created: number };
    expect(data.created).toBe(1_700_000_000);
  });

  it('passes delta.tool_calls fragments through VERBATIM and records finish_reason tool_calls on the closing chunk', async () => {
    const fragment1 =
      '[{"index":0,"id":"call_abc","type":"function","function":{"name":"get_weather","arguments":""}}]';
    const fragment2 = '[{"index":0,"function":{"arguments":"{\\"city\\":"}}]';
    const fragment3 = '[{"index":0,"function":{"arguments":"\\"SF\\"}"}}]';

    const events = await collect(
      sseResponse([
        'data: {"choices":[{"delta":{"role":"assistant","content":""},"finish_reason":null,"index":0}]}\n\n',
        `data: {"choices":[{"delta":{"tool_calls":${fragment1}},"finish_reason":null,"index":0}]}\n\n`,
        `data: {"choices":[{"delta":{"tool_calls":${fragment2}},"finish_reason":null,"index":0}]}\n\n`,
        `data: {"choices":[{"delta":{"tool_calls":${fragment3}},"finish_reason":null,"index":0}]}\n\n`,
        'data: {"choices":[{"delta":{},"finish_reason":"tool_calls","index":0}]}\n\n',
        'data: [DONE]\n\n'
      ])
    );

    // One chunk per arriving fragment, byte-identical to the wire shape.
    const toolChunks = events.filter((event) => {
      if (event.type !== 'chat.completion.chunk') {
        return false;
      }
      const delta = (event.data as { choices: Array<{ delta: Record<string, unknown> }> }).choices[0]
        ?.delta;
      return delta?.tool_calls !== undefined;
    });
    expect(toolChunks.map((event) => (event.data as { choices: Array<{ delta: { tool_calls: unknown } }> }).choices[0]?.delta.tool_calls)).toEqual([
      JSON.parse(fragment1),
      JSON.parse(fragment2),
      JSON.parse(fragment3)
    ]);

    const closing = events.at(-1)?.data as {
      choices: Array<{ finish_reason: string | null }>;
    };
    expect(closing.choices[0]?.finish_reason).toBe('tool_calls');
  });

  it('records finish_reason content_filter on the closing chunk', async () => {
    const events = await collect(
      sseResponse([
        'data: {"choices":[{"delta":{"content":"no"},"finish_reason":"content_filter","index":0}]}\n\n',
        'data: [DONE]\n\n'
      ])
    );

    const closing = events.at(-1)?.data as {
      choices: Array<{ finish_reason: string | null }>;
    };
    expect(closing.choices[0]?.finish_reason).toBe('content_filter');
  });
});

describe('normalizeChatFinishReason', () => {
  it('maps the full table (function_call folds into tool_calls; stop/null/unknown → undefined)', () => {
    expect(normalizeChatFinishReason('tool_calls')).toBe('tool_calls');
    expect(normalizeChatFinishReason('function_call')).toBe('tool_calls');
    expect(normalizeChatFinishReason('length')).toBe('length');
    expect(normalizeChatFinishReason('content_filter')).toBe('content_filter');
    expect(normalizeChatFinishReason('stop')).toBeUndefined();
    expect(normalizeChatFinishReason(null)).toBeUndefined();
    expect(normalizeChatFinishReason(undefined)).toBeUndefined();
    expect(normalizeChatFinishReason('weird_vendor_value')).toBeUndefined();
  });
});

describe('toProviderToolCalls', () => {
  it('maps a complete array onto ProviderToolCall shape', () => {
    expect(
      toProviderToolCalls([
        {
          id: 'call_1',
          type: 'function',
          function: { name: 'get_weather', arguments: '{"city":"SF"}' }
        }
      ])
    ).toEqual([
      { id: 'call_1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"SF"}' } }
    ]);
  });

  it('tolerates mistral’s extra index field and grok’s missing index; missing type → function', () => {
    expect(
      toProviderToolCalls([
        {
          index: 0,
          id: 'call_m',
          function: { name: 'mistral_style', arguments: '{"a":1}' }
        },
        {
          index: 1,
          id: 'call_m2',
          type: 'function',
          function: { name: 'also_mistral', arguments: '{}' }
        }
      ])
    ).toEqual([
      { id: 'call_m', type: 'function', function: { name: 'mistral_style', arguments: '{"a":1}' } },
      { id: 'call_m2', type: 'function', function: { name: 'also_mistral', arguments: '{}' } }
    ]);

    expect(
      toProviderToolCalls([
        { id: 'call_g', type: 'function', function: { name: 'grok_style', arguments: '{}' } }
      ])
    ).toEqual([
      { id: 'call_g', type: 'function', function: { name: 'grok_style', arguments: '{}' } }
    ]);
  });

  it('JSON.stringify’s non-string arguments and degrades missing arguments to {}', () => {
    expect(
      toProviderToolCalls([
        { id: 'call_o', type: 'function', function: { name: 'obj', arguments: { city: 'SF' } } },
        { id: 'call_n', type: 'function', function: { name: 'none' } }
      ])
    ).toEqual([
      { id: 'call_o', type: 'function', function: { name: 'obj', arguments: '{"city":"SF"}' } },
      { id: 'call_n', type: 'function', function: { name: 'none', arguments: '{}' } }
    ]);
  });

  it('returns undefined for non-arrays, empty arrays, and arrays with an incomplete item', () => {
    expect(toProviderToolCalls(undefined)).toBeUndefined();
    expect(toProviderToolCalls('nope')).toBeUndefined();
    expect(toProviderToolCalls([])).toBeUndefined();
    expect(toProviderToolCalls([{ function: { name: 'no_id' } }])).toBeUndefined();
    expect(toProviderToolCalls([{ id: 'call_x', function: {} }])).toBeUndefined();
    expect(
      toProviderToolCalls([
        { id: 'call_ok', type: 'function', function: { name: 'f', arguments: '{}' } },
        { id: 42, type: 'function', function: { name: 'bad', arguments: '{}' } }
      ])
    ).toBeUndefined();
  });
});
