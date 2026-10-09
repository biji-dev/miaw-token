import { describe, expect, it } from 'vitest';
import {
  chatChunksToResponsesEvents,
  chatToolCallsToResponsesOutputItems,
  chatToolsToResponsesTools,
  parseResponsesSseFrames,
  responsesInputToChatMessages,
  responsesToolChoiceToChatToolChoice,
  responsesToolsToChatTools
} from './responses-events.js';
import type { ProviderStreamEvent, ResponsesInputItem, ResponsesToolDef } from './types.js';

/** One chat-completion chunk shaped like the wire (usage omitted unless passed;
 *  pass `null` for the live api.openai.com `"usage": null` placeholder). */
function chatChunk(
  delta: Record<string, unknown>,
  finishReason: string | null = null,
  usage?: unknown
): ProviderStreamEvent {
  return {
    type: 'chat.completion.chunk',
    data: {
      id: 'chatcmpl-1',
      object: 'chat.completion.chunk',
      created: 1_700_000_000,
      model: 'test-model',
      choices: [{ index: 0, delta, finish_reason: finishReason }],
      ...(usage !== undefined ? { usage } : {})
    }
  };
}

async function collectChunks(
  chunks: ProviderStreamEvent[],
  options?: { id?: string; model?: string; now?: () => number }
): Promise<ProviderStreamEvent[]> {
  async function* iterate(): AsyncIterable<ProviderStreamEvent> {
    for (const chunk of chunks) {
      yield chunk;
    }
  }
  const events: ProviderStreamEvent[] = [];
  for await (const event of chatChunksToResponsesEvents(iterate(), options)) {
    events.push(event);
  }
  return events;
}

describe('responsesInputToChatMessages', () => {
  it('maps a bare string onto one user message', () => {
    expect(responsesInputToChatMessages('weather in SF?')).toEqual([
      { role: 'user', content: 'weather in SF?' }
    ]);
  });

  it('maps a mixed array in order: plain + typed messages, function_call, function_call_output', () => {
    const input: ResponsesInputItem[] = [
      { role: 'system', content: 'be brief' },
      { type: 'message', role: 'user', content: 'weather?' },
      { type: 'function_call', call_id: 'call_1', name: 'get_weather', arguments: '{"city":"SF"}' },
      { type: 'function_call_output', call_id: 'call_1', output: '18C sunny' }
    ];

    expect(responsesInputToChatMessages(input)).toEqual([
      { role: 'system', content: 'be brief' },
      // The typed message's `type` discriminator is dropped.
      { role: 'user', content: 'weather?' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: 'call_1',
            type: 'function',
            function: { name: 'get_weather', arguments: '{"city":"SF"}' }
          }
        ]
      },
      { role: 'tool', tool_call_id: 'call_1', content: '18C sunny' }
    ]);
  });
});

describe('tool + tool_choice mappers', () => {
  it('responsesToolsToChatTools: flat → nested, strict dropped, undefined/empty → undefined', () => {
    const flat: ResponsesToolDef[] = [
      {
        type: 'function',
        name: 'get_weather',
        description: 'Reads the weather',
        parameters: { type: 'object', properties: { city: { type: 'string' } } },
        strict: true
      }
    ];
    expect(responsesToolsToChatTools(flat)).toEqual([
      {
        type: 'function',
        function: {
          name: 'get_weather',
          description: 'Reads the weather',
          parameters: { type: 'object', properties: { city: { type: 'string' } } }
        }
      }
    ]);
    expect(responsesToolsToChatTools(undefined)).toBeUndefined();
    expect(responsesToolsToChatTools([])).toBeUndefined();
  });

  it('responsesToolChoiceToChatToolChoice: strings verbatim, named function nested, undefined → undefined', () => {
    expect(responsesToolChoiceToChatToolChoice('auto')).toBe('auto');
    expect(responsesToolChoiceToChatToolChoice('none')).toBe('none');
    expect(responsesToolChoiceToChatToolChoice('required')).toBe('required');
    expect(responsesToolChoiceToChatToolChoice({ type: 'function', name: 'get_weather' })).toEqual({
      type: 'function',
      function: { name: 'get_weather' }
    });
    expect(responsesToolChoiceToChatToolChoice(undefined)).toBeUndefined();
  });

  it('chatToolCallsToResponsesOutputItems: one flat function_call item per call', () => {
    expect(
      chatToolCallsToResponsesOutputItems([
        { id: 'call_1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"SF"}' } },
        { id: 'call_2', type: 'function', function: { name: 'get_time', arguments: '{}' } }
      ])
    ).toEqual([
      { type: 'function_call', call_id: 'call_1', name: 'get_weather', arguments: '{"city":"SF"}' },
      { type: 'function_call', call_id: 'call_2', name: 'get_time', arguments: '{}' }
    ]);
  });

  it('chatToolsToResponsesTools: nested → flat (inverse of responsesToolsToChatTools), undefined/empty → undefined', () => {
    const nested = [
      {
        type: 'function' as const,
        function: {
          name: 'get_weather',
          description: 'Reads the weather',
          parameters: { type: 'object' }
        }
      }
    ];
    const flat = chatToolsToResponsesTools(nested);
    expect(flat).toEqual([
      {
        type: 'function',
        name: 'get_weather',
        description: 'Reads the weather',
        parameters: { type: 'object' }
      }
    ]);
    // Round trip is lossless for the fields chat carries.
    expect(responsesToolsToChatTools(flat)).toEqual(nested);
    expect(chatToolsToResponsesTools(undefined)).toBeUndefined();
    expect(chatToolsToResponsesTools([])).toBeUndefined();
  });
});

describe('chatChunksToResponsesEvents', () => {
  it('emits the full emulated Responses lifecycle: text + fragmented tool calls + usage (exact frames)', async () => {
    const events = await collectChunks(
      [
        chatChunk({ role: 'assistant', content: '' }),
        chatChunk({ content: 'Hel' }),
        chatChunk({ content: 'lo' }),
        chatChunk({
          tool_calls: [
            {
              index: 0,
              id: 'call_1',
              type: 'function',
              function: { name: 'get_weather', arguments: '{"city"' }
            }
          ]
        }),
        chatChunk({ tool_calls: [{ index: 0, function: { arguments: ':"SF"}' } }] }),
        // Unknown usage fields (total_tokens) must be dropped.
        chatChunk({}, 'tool_calls', { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 })
      ],
      { id: 'resp_test_1', model: 'test-model', now: () => 1_700_000_000_000 }
    );

    expect(events.map((event) => event.type)).toEqual([
      'response.created',
      'response.output_item.added',
      'response.content_part.added',
      'response.output_text.delta',
      'response.output_text.delta',
      'response.output_text.done',
      'response.content_part.done',
      'response.output_item.done',
      'response.output_item.added',
      'response.function_call_arguments.delta',
      'response.function_call_arguments.done',
      'response.output_item.done',
      'response.completed'
    ]);

    expect(events[0]?.data).toEqual({
      type: 'response.created',
      response: {
        id: 'resp_test_1',
        object: 'response',
        created_at: 1_700_000_000,
        status: 'in_progress',
        model: 'test-model',
        output: [],
        usage: null
      }
    });

    const itemAdded = events[1]?.data as {
      output_index: number;
      item: { id: string; type: string; status: string; content: unknown[]; role: string };
    };
    expect(itemAdded).toEqual({
      type: 'response.output_item.added',
      output_index: 0,
      item: {
        id: itemAdded.item.id,
        type: 'message',
        status: 'in_progress',
        content: [],
        role: 'assistant'
      }
    });
    expect(itemAdded.item.id).toMatch(/^msg_/);
    const messageId = itemAdded.item.id;

    expect(events[2]?.data).toEqual({
      type: 'response.content_part.added',
      item_id: messageId,
      output_index: 0,
      content_index: 0,
      part: { type: 'output_text', annotations: [], text: '' }
    });

    expect(events[3]?.data).toEqual({
      type: 'response.output_text.delta',
      item_id: messageId,
      output_index: 0,
      content_index: 0,
      delta: 'Hel'
    });
    expect(events[4]?.data).toEqual({
      type: 'response.output_text.delta',
      item_id: messageId,
      output_index: 0,
      content_index: 0,
      delta: 'lo'
    });

    expect(events[5]?.data).toEqual({
      type: 'response.output_text.done',
      item_id: messageId,
      output_index: 0,
      content_index: 0,
      text: 'Hello'
    });
    expect(events[6]?.data).toEqual({
      type: 'response.content_part.done',
      item_id: messageId,
      output_index: 0,
      content_index: 0,
      part: { type: 'output_text', annotations: [], text: 'Hello' }
    });
    const messageDoneItem = {
      id: messageId,
      type: 'message',
      status: 'completed',
      content: [{ type: 'output_text', annotations: [], text: 'Hello' }],
      role: 'assistant'
    };
    expect(events[7]?.data).toEqual({
      type: 'response.output_item.done',
      output_index: 0,
      item: messageDoneItem
    });

    // Function-call lifecycle at output_index 1 — arguments arrive WHOLE.
    const fcAdded = events[8]?.data as {
      output_index: number;
      item: { id: string; type: string; status: string; arguments: string; call_id: string; name: string };
    };
    expect(fcAdded).toEqual({
      type: 'response.output_item.added',
      output_index: 1,
      item: {
        id: fcAdded.item.id,
        type: 'function_call',
        status: 'in_progress',
        arguments: '',
        call_id: 'call_1',
        name: 'get_weather'
      }
    });
    expect(fcAdded.item.id).toMatch(/^fc_/);
    const fcId = fcAdded.item.id;

    expect(events[9]?.data).toEqual({
      type: 'response.function_call_arguments.delta',
      item_id: fcId,
      output_index: 1,
      delta: '{"city":"SF"}'
    });
    expect(events[10]?.data).toEqual({
      type: 'response.function_call_arguments.done',
      item_id: fcId,
      output_index: 1,
      arguments: '{"city":"SF"}'
    });
    const fcDoneItem = {
      id: fcId,
      type: 'function_call',
      status: 'completed',
      arguments: '{"city":"SF"}',
      call_id: 'call_1',
      name: 'get_weather'
    };
    expect(events[11]?.data).toEqual({
      type: 'response.output_item.done',
      output_index: 1,
      item: fcDoneItem
    });

    expect(events[12]?.data).toEqual({
      type: 'response.completed',
      response: {
        id: 'resp_test_1',
        object: 'response',
        created_at: 1_700_000_000,
        status: 'completed',
        model: 'test-model',
        output: [messageDoneItem, fcDoneItem],
        usage: { input_tokens: 11, output_tokens: 7 }
      }
    });
  });

  it('emits function_call frames starting at output_index 0 when no text ever arrives', async () => {
    const events = await collectChunks([
      chatChunk({
        tool_calls: [
          { index: 0, id: 'call_a', type: 'function', function: { name: 'lookup', arguments: '' } }
        ]
      }),
      chatChunk({ tool_calls: [{ index: 0, function: { arguments: '{"q":"x"}' } }] }),
      chatChunk({}, 'tool_calls')
    ]);

    expect(events.map((event) => event.type)).toEqual([
      'response.created',
      'response.output_item.added',
      'response.function_call_arguments.delta',
      'response.function_call_arguments.done',
      'response.output_item.done',
      'response.completed'
    ]);
    // No message-item frames at all; the first fc sits at output_index 0.
    expect(events[1]?.data).toMatchObject({ output_index: 0 });
    const completed = events.at(-1)?.data as {
      response: { output: Array<{ type: string; call_id: string }> };
    };
    expect(completed.response.output).toHaveLength(1);
    expect(completed.response.output[0]).toMatchObject({ type: 'function_call', call_id: 'call_a' });
  });

  it('emits reasoning_text deltas on the same frame shape WITHOUT accumulating them into output text', async () => {
    const events = await collectChunks([
      chatChunk({ role: 'assistant', content: null, reasoning_content: '' }),
      chatChunk({ content: null, reasoning_content: 'We think' }),
      chatChunk({ content: 'Answer', reasoning_content: null }),
      chatChunk({}, 'stop')
    ]);

    const reasoningDeltas = events.filter((event) => event.type === 'response.reasoning_text.delta');
    expect(reasoningDeltas).toHaveLength(1);
    expect(reasoningDeltas[0]?.data).toMatchObject({
      output_index: 0,
      content_index: 0,
      delta: 'We think'
    });

    const textDone = events.find((event) => event.type === 'response.output_text.done');
    expect(textDone?.data).toMatchObject({ text: 'Answer' });

    const completed = events.at(-1)?.data as {
      response: { output: Array<{ content: Array<{ text: string }> }> };
    };
    expect(completed.response.output[0]?.content[0]?.text).toBe('Answer');
  });

  it('consumes a trailing usage-only `choices: []` chunk without crashing; its usage wins over an earlier null', async () => {
    const usageTail: ProviderStreamEvent = {
      type: 'chat.completion.chunk',
      data: {
        id: 'chatcmpl-1',
        object: 'chat.completion.chunk',
        created: 1_700_000_000,
        model: 'test-model',
        choices: [],
        usage: { prompt_tokens: 5, completion_tokens: 2 }
      }
    };

    const events = await collectChunks([
      chatChunk({ role: 'assistant', content: 'hi' }),
      chatChunk({}, 'stop', null), // live api.openai.com shape: `"usage": null` placeholder
      usageTail
    ]);

    expect(events.map((event) => event.type)).toEqual([
      'response.created',
      'response.output_item.added',
      'response.content_part.added',
      'response.output_text.delta',
      'response.output_text.done',
      'response.content_part.done',
      'response.output_item.done',
      'response.completed'
    ]);
    const completed = events.at(-1)?.data as { response: { usage: unknown } };
    expect(completed.response.usage).toEqual({ input_tokens: 5, output_tokens: 2 });
  });

  it('closes politely when the stream ends without a finish_reason (completed still emitted, usage null)', async () => {
    const events = await collectChunks([chatChunk({ role: 'assistant', content: 'partial' })]);

    expect(events.map((event) => event.type)).toEqual([
      'response.created',
      'response.output_item.added',
      'response.content_part.added',
      'response.output_text.delta',
      'response.output_text.done',
      'response.content_part.done',
      'response.output_item.done',
      'response.completed'
    ]);
    const completed = events.at(-1)?.data as { response: { status: string; usage: unknown } };
    expect(completed.response.status).toBe('completed');
    expect(completed.response.usage).toBeNull();
  });

  it('emits nothing for a stream that ends with no chunks at all', async () => {
    expect(await collectChunks([])).toEqual([]);
  });

  it('defaults id/timestamps and reuses the first chunk model when options are absent', async () => {
    const events = await collectChunks([chatChunk({ content: 'x' })]);

    const created = events[0]?.data as {
      response: { id: string; model: string; created_at: number };
    };
    expect(created.response.id).toMatch(/^resp_/);
    expect(created.response.model).toBe('test-model');
    expect(typeof created.response.created_at).toBe('number');
  });
});

describe('parseResponsesSseFrames', () => {
  it('parses event/data pairs, joins multi-data payloads, skips [DONE] + unparseable lines, falls back to data.type', async () => {
    const sseText =
      'event: response.created\n' +
      'data: {"type":"response.created","response":{"id":"resp_1"}}\n' +
      '\n' +
      'event: response.output_text.delta\n' +
      'data: {"type":"response.output_text.delta",\n' +
      'data: "delta":"he"}\n' +
      '\n' +
      'data: [DONE]\n' +
      '\n' +
      'data: not-json\n' +
      '\n' +
      'data: {"type":"response.completed","response":{"status":"completed"}}\n' +
      '\n';

    const response = new Response(sseText, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' }
    });

    const events: ProviderStreamEvent[] = [];
    for await (const event of parseResponsesSseFrames(response)) {
      events.push(event);
    }

    // No [DONE], no unparseable frame; the last event's type comes from the
    // parsed payload (no `event:` line).
    expect(events.map((event) => event.type)).toEqual([
      'response.created',
      'response.output_text.delta',
      'response.completed'
    ]);
    expect(events[0]?.data).toEqual({ type: 'response.created', response: { id: 'resp_1' } });
    expect(events[1]?.data).toEqual({ type: 'response.output_text.delta', delta: 'he' });
    expect(events[2]?.data).toEqual({
      type: 'response.completed',
      response: { status: 'completed' }
    });
  });

  it('reassembles frames split across network reads mid-JSON', async () => {
    const whole =
      'event: response.created\n' +
      'data: {"type":"response.created","response":{"id":"resp_2"}}\n\n' +
      'event: response.output_text.delta\n' +
      'data: {"type":"response.output_text.delta","delta":"hi"}\n\n';
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        // Split inside the first JSON payload.
        controller.enqueue(encoder.encode(whole.slice(0, 40)));
        controller.enqueue(encoder.encode(whole.slice(40)));
        controller.close();
      }
    });
    const response = new Response(stream, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' }
    });

    const events: ProviderStreamEvent[] = [];
    for await (const event of parseResponsesSseFrames(response)) {
      events.push(event);
    }

    expect(events.map((event) => event.type)).toEqual([
      'response.created',
      'response.output_text.delta'
    ]);
  });

  it('flushes a final frame when the body ends without a trailing blank line', async () => {
    const response = new Response('data: {"type":"response.heartbeat"}\n', {
      status: 200,
      headers: { 'content-type': 'text/event-stream' }
    });

    const events: ProviderStreamEvent[] = [];
    for await (const event of parseResponsesSseFrames(response)) {
      events.push(event);
    }

    expect(events).toEqual([{ type: 'response.heartbeat', data: { type: 'response.heartbeat' } }]);
  });
});
