import { describe, expect, it } from 'vitest';
import {
  ANTHROPIC_THINKING_BUDGET_BY_REASONING_EFFORT,
  anthropicMessagesToChatMessages,
  anthropicSseToChatChunks,
  anthropicStopReasonToFinishReason,
  anthropicToolChoiceToOpenAi,
  anthropicToolsToOpenAiTools,
  openAiChatRequestToAnthropic,
  openAiToolChoiceToAnthropic,
  openAiToolsToAnthropicTools,
  toolCallsToAnthropicToolUseBlocks
} from './anthropic-chat-bridge.js';
import { toProviderTextResult } from './anthropic-sse.js';
import type {
  ProviderChatCompletionChunk,
  ProviderChatCompletionRequest,
  ProviderStreamEvent,
  ProviderToolCall
} from './types.js';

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

async function collect(response: Response, providerModel = 'claude-sonnet-4-5') {
  const events: ProviderStreamEvent[] = [];
  for await (const event of anthropicSseToChatChunks(response, providerModel)) {
    events.push(event);
  }
  return events;
}

type ChunkData = ProviderChatCompletionChunk;

function chunkData(event: ProviderStreamEvent): ChunkData {
  return event.data as ChunkData;
}

const baseRequest = (overrides: Partial<ProviderChatCompletionRequest>): ProviderChatCompletionRequest => ({
  model: 'claude-sonnet-4-5',
  providerModel: 'claude-sonnet-4-5',
  messages: [{ role: 'user', content: 'hi' }],
  ...overrides
});

describe('tool_choice mapping table (OpenAI → Anthropic)', () => {
  it('maps auto/required/named-function and returns undefined for none and undefined', () => {
    expect(openAiToolChoiceToAnthropic('auto')).toEqual({ type: 'auto' });
    expect(openAiToolChoiceToAnthropic('required')).toEqual({ type: 'any' });
    expect(openAiToolChoiceToAnthropic({ type: 'function', function: { name: 'get_weather' } })).toEqual({
      type: 'tool',
      name: 'get_weather'
    });
    // 'none' AND undefined input both → undefined; the CALLER drops tools.
    expect(openAiToolChoiceToAnthropic('none')).toBeUndefined();
    expect(openAiToolChoiceToAnthropic(undefined)).toBeUndefined();
  });

  it('maps tools onto Anthropic tool definitions (parameters → input_schema, missing parameters → {})', () => {
    expect(
      openAiToolsToAnthropicTools([
        {
          type: 'function',
          function: {
            name: 'get_weather',
            description: 'Reads the weather',
            parameters: { type: 'object', properties: { city: { type: 'string' } } }
          }
        },
        { type: 'function', function: { name: 'ping' } }
      ])
    ).toEqual([
      {
        name: 'get_weather',
        description: 'Reads the weather',
        input_schema: { type: 'object', properties: { city: { type: 'string' } } }
      },
      { name: 'ping', input_schema: {} }
    ]);
    expect(openAiToolsToAnthropicTools(undefined)).toBeUndefined();
  });

  it("openAiChatRequestToAnthropic: toolChoice 'none' drops BOTH the tools and tool_choice fields", () => {
    const translated = openAiChatRequestToAnthropic(
      baseRequest({
        tools: [{ type: 'function', function: { name: 'get_weather', parameters: {} } }],
        toolChoice: 'none'
      })
    );
    expect('tools' in translated).toBe(false);
    expect('toolChoice' in translated).toBe(false);
  });

  it('openAiChatRequestToAnthropic: auto/required/named tool_choice map onto tools + toolChoice', () => {
    const tools = [
      { type: 'function' as const, function: { name: 'get_weather', parameters: { type: 'object' } } }
    ];
    expect(openAiChatRequestToAnthropic(baseRequest({ tools, toolChoice: 'auto' }))).toMatchObject({
      tools: [{ name: 'get_weather', input_schema: { type: 'object' } }],
      toolChoice: { type: 'auto' }
    });
    expect(openAiChatRequestToAnthropic(baseRequest({ tools, toolChoice: 'required' }))).toMatchObject({
      toolChoice: { type: 'any' }
    });
    expect(
      openAiChatRequestToAnthropic(
        baseRequest({ tools, toolChoice: { type: 'function', function: { name: 'get_weather' } } })
      )
    ).toMatchObject({ toolChoice: { type: 'tool', name: 'get_weather' } });
  });
});

describe('tool_choice mapping table (Anthropic → OpenAI)', () => {
  it('maps auto/any/named-tool and drops disable_parallel_tool_use (v1)', () => {
    expect(anthropicToolChoiceToOpenAi({ type: 'auto' })).toBe('auto');
    expect(anthropicToolChoiceToOpenAi({ type: 'any' })).toBe('required');
    expect(anthropicToolChoiceToOpenAi({ type: 'tool', name: 'get_weather' })).toEqual({
      type: 'function',
      function: { name: 'get_weather' }
    });
    expect(anthropicToolChoiceToOpenAi({ type: 'auto', disable_parallel_tool_use: true })).toBe('auto');
    expect(anthropicToolChoiceToOpenAi(undefined)).toBeUndefined();
  });

  it('maps Anthropic tool definitions back onto OpenAI tools', () => {
    expect(
      anthropicToolsToOpenAiTools([
        {
          name: 'get_weather',
          description: 'Reads the weather',
          input_schema: { type: 'object', properties: { city: { type: 'string' } } }
        }
      ])
    ).toEqual([
      {
        type: 'function',
        function: {
          name: 'get_weather',
          description: 'Reads the weather',
          parameters: { type: 'object', properties: { city: { type: 'string' } } }
        }
      }
    ]);
    expect(anthropicToolsToOpenAiTools(undefined)).toBeUndefined();
  });
});

describe('openAiChatRequestToAnthropic history translation', () => {
  it('turns assistant tool_calls into text + tool_use content blocks (arguments parsed, {} fallback)', () => {
    const translated = openAiChatRequestToAnthropic(
      baseRequest({
        messages: [
          { role: 'user', content: 'Weather in SF?' },
          {
            role: 'assistant',
            content: 'Let me check.',
            tool_calls: [
              {
                id: 'call_1',
                type: 'function',
                function: { name: 'get_weather', arguments: '{"city":"SF","unit":"c"}' }
              },
              {
                id: 'call_2',
                type: 'function',
                function: { name: 'broken', arguments: 'not-json' }
              }
            ]
          }
        ]
      })
    );

    expect(translated.messages).toHaveLength(2);
    expect(translated.messages[1]).toEqual({
      role: 'assistant',
      content: [
        { type: 'text', text: 'Let me check.' },
        { type: 'tool_use', id: 'call_1', name: 'get_weather', input: { city: 'SF', unit: 'c' } },
        { type: 'tool_use', id: 'call_2', name: 'broken', input: {} }
      ]
    });
  });

  it('omits the text block when the assistant turn has no prose', () => {
    const translated = openAiChatRequestToAnthropic(
      baseRequest({
        messages: [
          {
            role: 'assistant',
            content: '',
            tool_calls: [
              { id: 'call_1', type: 'function', function: { name: 'ping', arguments: '{}' } }
            ]
          }
        ]
      })
    );

    expect(translated.messages[0]).toEqual({
      role: 'assistant',
      content: [{ type: 'tool_use', id: 'call_1', name: 'ping', input: {} }]
    });
  });

  it('coalesces CONSECUTIVE role:tool messages into ONE user message of tool_result blocks', () => {
    const translated = openAiChatRequestToAnthropic(
      baseRequest({
        messages: [
          { role: 'user', content: 'Weather?' },
          {
            role: 'assistant',
            content: '',
            tool_calls: [
              { id: 'call_1', type: 'function', function: { name: 'f', arguments: '{}' } },
              { id: 'call_2', type: 'function', function: { name: 'g', arguments: '{}' } }
            ]
          },
          { role: 'tool', tool_call_id: 'call_1', content: '18C sunny' },
          { role: 'tool', tool_call_id: 'call_2', content: 'n/a' },
          { role: 'user', content: 'thanks' }
        ]
      })
    );

    expect(translated.messages).toEqual([
      { role: 'user', content: 'Weather?' },
      {
        role: 'assistant',
        content: [
          { type: 'tool_use', id: 'call_1', name: 'f', input: {} },
          { type: 'tool_use', id: 'call_2', name: 'g', input: {} }
        ]
      },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'call_1', content: '18C sunny' },
          { type: 'tool_result', tool_use_id: 'call_2', content: 'n/a' }
        ]
      },
      { role: 'user', content: 'thanks' }
    ]);
  });
});

describe('anthropicMessagesToChatMessages', () => {
  it('folds assistant tool_use blocks into ONE assistant message with joined text + tool_calls', () => {
    expect(
      anthropicMessagesToChatMessages([
        {
          role: 'assistant',
          content: [
            { type: 'text', text: 'Checking.' },
            { type: 'tool_use', id: 'toolu_1', name: 'get_weather', input: { city: 'SF' } }
          ]
        }
      ])
    ).toEqual([
      {
        role: 'assistant',
        content: 'Checking.',
        tool_calls: [
          {
            id: 'toolu_1',
            type: 'function',
            function: { name: 'get_weather', arguments: '{"city":"SF"}' }
          }
        ]
      }
    ]);
  });

  it('fans user tool_result blocks out to one role:tool message each (array content joined), trailing text AFTER', () => {
    expect(
      anthropicMessagesToChatMessages([
        {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: 'toolu_1', content: '18C sunny' },
            {
              type: 'tool_result',
              tool_use_id: 'toolu_2',
              content: [
                { type: 'text', text: 'line1' },
                { type: 'text', text: 'line2' }
              ]
            },
            { type: 'text', text: 'both results above' }
          ]
        }
      ])
    ).toEqual([
      { role: 'tool', tool_call_id: 'toolu_1', content: '18C sunny' },
      { role: 'tool', tool_call_id: 'toolu_2', content: 'line1\n\nline2' },
      { role: 'user', content: 'both results above' }
    ]);
  });

  it('keeps plain string content verbatim and joins text-only arrays, role preserved', () => {
    expect(
      anthropicMessagesToChatMessages([
        { role: 'user', content: 'plain' },
        {
          role: 'assistant',
          content: [
            { type: 'text', text: 'part one' },
            { type: 'text', text: 'part two' }
          ]
        }
      ])
    ).toEqual([
      { role: 'user', content: 'plain' },
      { role: 'assistant', content: 'part one\n\npart two' }
    ]);
  });
});

describe('toolCallsToAnthropicToolUseBlocks', () => {
  it('maps arguments back to a parsed input object, {} on parse failure, [] on undefined', () => {
    const calls: ProviderToolCall[] = [
      { id: 'call_1', type: 'function', function: { name: 'f', arguments: '{"x":1}' } },
      { id: 'call_2', type: 'function', function: { name: 'g', arguments: 'oops' } }
    ];
    expect(toolCallsToAnthropicToolUseBlocks(calls)).toEqual([
      { type: 'tool_use', id: 'call_1', name: 'f', input: { x: 1 } },
      { type: 'tool_use', id: 'call_2', name: 'g', input: {} }
    ]);
    expect(toolCallsToAnthropicToolUseBlocks(undefined)).toEqual([]);
  });
});

describe('anthropicStopReasonToFinishReason', () => {
  it('maps tool_use → tool_calls alongside the existing ladder', () => {
    expect(anthropicStopReasonToFinishReason('tool_use')).toBe('tool_calls');
    expect(anthropicStopReasonToFinishReason('max_tokens')).toBe('length');
    expect(anthropicStopReasonToFinishReason('refusal')).toBe('content_filter');
    expect(anthropicStopReasonToFinishReason('end_turn')).toBe('stop');
    expect(anthropicStopReasonToFinishReason('stop_sequence')).toBe('stop');
    expect(anthropicStopReasonToFinishReason(null)).toBe('stop');
    expect(anthropicStopReasonToFinishReason(undefined)).toBe('stop');
  });
});

describe('anthropicSseToChatChunks tool_use handling', () => {
  it('emits one complete delta.tool_calls call per native tool_use block (start/delta/stop fixture) and closes with finish_reason tool_calls', async () => {
    // Live shape 2026-10-08: anthropic direct tool_use blocks carry an extra
    // `caller` field — tolerated (ignored) here.
    const events = await collect(
      sseResponse([
        'event: message_start\n' +
          'data: {"type":"message_start","message":{"id":"msg_1","model":"claude-sonnet-4-5","usage":{"input_tokens":10}}}\n\n',
        'event: content_block_start\n' +
          'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
        'event: content_block_delta\n' +
          'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Checking."}}\n\n',
        'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
        'event: content_block_start\n' +
          'data: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_1","name":"get_weather","caller":{"tool_use_id":"toolu_1"},"input":{}}}\n\n',
        'event: content_block_delta\n' +
          'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"city\\":"}}\n\n',
        'event: content_block_delta\n' +
          'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"\\"SF\\"}"}}\n\n',
        'event: content_block_stop\ndata: {"type":"content_block_stop","index":1}\n\n',
        'event: content_block_start\n' +
          'data: {"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"toolu_2","name":"get_time","input":{}}}\n\n',
        'event: content_block_stop\ndata: {"type":"content_block_stop","index":2}\n\n',
        'event: message_delta\n' +
          'data: {"type":"message_delta","delta":{"stop_reason":"tool_use","stop_sequence":null},"usage":{"output_tokens":25}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n'
      ])
    );

    const deltas = events.map((event) => chunkData(event).choices[0]?.delta);
    expect(deltas).toEqual([
      { role: 'assistant', content: '' },
      { content: 'Checking.' },
      {
        tool_calls: [
          {
            index: 0,
            id: 'toolu_1',
            type: 'function',
            function: { name: 'get_weather', arguments: '{"city":"SF"}' }
          }
        ]
      },
      {
        tool_calls: [
          {
            index: 1,
            id: 'toolu_2',
            type: 'function',
            function: { name: 'get_time', arguments: '{}' }
          }
        ]
      },
      {}
    ]);

    const closing = chunkData(events.at(-1)!);
    expect(closing.choices[0]?.finish_reason).toBe('tool_calls');
    expect(closing.usage).toEqual({ prompt_tokens: 10, completion_tokens: 25 });
  });

  it('still closes with stop for a plain text stream (no tool blocks)', async () => {
    const events = await collect(
      sseResponse([
        'event: message_start\n' +
          'data: {"type":"message_start","message":{"id":"msg_2","model":"claude-sonnet-4-5","usage":{"input_tokens":5}}}\n\n',
        'event: content_block_delta\n' +
          'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hello"}}\n\n',
        'event: message_delta\n' +
          'data: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":3}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n'
      ])
    );

    const deltas = events.map((event) => chunkData(event).choices[0]?.delta);
    expect(deltas).toEqual([{ role: 'assistant', content: '' }, { content: 'hello' }, {}]);
    expect(chunkData(events.at(-1)!).choices[0]?.finish_reason).toBe('stop');
  });
});

describe('toProviderTextResult (vendor /anthropic non-stream mapping)', () => {
  it('collects tool_use blocks into toolCalls (input stringified, missing input → {}) and sets finishReason tool_calls', () => {
    const result = toProviderTextResult(
      {
        id: 'msg_1',
        model: 'deepseek-chat',
        stop_reason: 'tool_use',
        content: [
          { type: 'text', text: 'Checking.' },
          // Live 2026-10-08: anthropic-direct tool_use blocks carry an extra
          // `caller` field — tolerated (ignored).
          {
            type: 'tool_use',
            id: 'toolu_1',
            name: 'get_weather',
            input: { city: 'SF' },
            caller: { tool_use_id: 'toolu_1' }
          } as never,
          { type: 'thinking', thinking: 'hmm' } as never,
          { type: 'tool_use', id: 'toolu_2', name: 'get_time' }
        ],
        usage: { input_tokens: 7, output_tokens: 21 }
      },
      'deepseek-chat'
    );

    expect(result.content).toBe('Checking.');
    expect(result.toolCalls).toEqual([
      {
        id: 'toolu_1',
        type: 'function',
        function: { name: 'get_weather', arguments: '{"city":"SF"}' }
      },
      { id: 'toolu_2', type: 'function', function: { name: 'get_time', arguments: '{}' } }
    ]);
    expect(result.finishReason).toBe('tool_calls');
    expect(result.usage).toEqual({ inputTokens: 7, outputTokens: 21 });
  });

  it('maps stop_reason max_tokens → length and refusal → content_filter; other reasons leave finishReason undefined', () => {
    expect(
      toProviderTextResult(
        { id: 'm', model: 'x', stop_reason: 'max_tokens', content: [{ type: 'text', text: 'cut' }] },
        'x'
      ).finishReason
    ).toBe('length');
    expect(
      toProviderTextResult(
        { id: 'm', model: 'x', stop_reason: 'refusal', content: [{ type: 'text', text: 'no' }] },
        'x'
      ).finishReason
    ).toBe('content_filter');
    expect(
      toProviderTextResult(
        { id: 'm', model: 'x', stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }] },
        'x'
      ).finishReason
    ).toBeUndefined();
    expect(
      toProviderTextResult({ id: 'm', model: 'x', content: [{ type: 'text', text: 'ok' }] }, 'x')
        .finishReason
    ).toBeUndefined();
  });
});

describe('ANTHROPIC_THINKING_BUDGET_BY_REASONING_EFFORT', () => {
  it('stays the shared five-level ladder (minimal/low unmapped)', () => {
    expect(ANTHROPIC_THINKING_BUDGET_BY_REASONING_EFFORT).toEqual({
      medium: 2048,
      high: 8192,
      max: 16384
    });
  });
});
