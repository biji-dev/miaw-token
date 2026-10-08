import { describe, expect, it } from 'vitest';
import { openaiChunksToAnthropicEvents } from './openai-to-anthropic-stream.js';
import type { ProviderStreamEvent } from './types.js';

type DeltaChunk = {
  id?: string;
  model?: string;
  choices: Array<{
    index: number;
    delta: Record<string, unknown>;
    finish_reason: string | null;
  }>;
  usage?: { completion_tokens?: number };
};

function deltaChunk(delta: Record<string, unknown>, finishReason: string | null = null): DeltaChunk {
  return { id: 'chatcmpl-1', model: 'test-model', choices: [{ index: 0, delta, finish_reason: finishReason }] };
}

async function* chunksOf(parts: DeltaChunk[]): AsyncIterable<ProviderStreamEvent> {
  for (const part of parts) {
    yield { type: 'chat.completion.chunk', data: part };
  }
}

async function collect(parts: DeltaChunk[]): Promise<ProviderStreamEvent[]> {
  const events: ProviderStreamEvent[] = [];
  for await (const event of openaiChunksToAnthropicEvents(chunksOf(parts))) {
    events.push(event);
  }
  return events;
}

describe('openaiChunksToAnthropicEvents tool_use lifecycle', () => {
  it('emits the full tool_use block lifecycle from FRAGMENTED OpenAI deltas; finish_reason tool_calls → stop_reason tool_use', async () => {
    const events = await collect([
      deltaChunk({ role: 'assistant', content: '' }),
      deltaChunk({
        tool_calls: [
          { index: 0, id: 'call_1', type: 'function', function: { name: 'get_weather', arguments: '' } }
        ]
      }),
      deltaChunk({ tool_calls: [{ index: 0, function: { arguments: '{"city"' } }] }),
      deltaChunk({ tool_calls: [{ index: 0, function: { arguments: ':"SF"}' } }] }),
      deltaChunk({}, 'tool_calls')
    ]);

    expect(events.map((event) => event.type)).toEqual([
      'message_start',
      'content_block_start',
      'content_block_delta',
      'content_block_stop',
      'message_delta',
      'message_stop'
    ]);
    expect(events[0]?.data).toMatchObject({ message: { id: 'chatcmpl-1', role: 'assistant' } });
    expect(events[1]?.data).toEqual({
      index: 0,
      content_block: { type: 'tool_use', id: 'call_1', name: 'get_weather', input: {} }
    });
    expect(events[2]?.data).toEqual({
      index: 0,
      delta: { type: 'input_json_delta', partial_json: '{"city":"SF"}' }
    });
    expect(events[3]?.data).toEqual({ index: 0 });
    expect(events[4]?.data).toEqual({
      delta: { stop_reason: 'tool_use', stop_sequence: null },
      usage: { output_tokens: 0 }
    });
  });

  it('coalesces index-less fragments (grok precedent) into one arrival-ordinal call', async () => {
    const events = await collect([
      deltaChunk({
        tool_calls: [
          { id: 'call_9', type: 'function', function: { name: 'lookup', arguments: '{"q"' } }
        ]
      }),
      deltaChunk({ tool_calls: [{ function: { arguments: ':"x"}' } }] }),
      deltaChunk({}, 'tool_calls')
    ]);

    const starts = events.filter((event) => event.type === 'content_block_start');
    expect(starts).toHaveLength(1);
    expect(starts[0]?.data).toEqual({
      index: 0,
      content_block: { type: 'tool_use', id: 'call_9', name: 'lookup', input: {} }
    });
    const jsonDelta = events.find((event) => event.type === 'content_block_delta');
    expect(jsonDelta?.data).toEqual({
      index: 0,
      delta: { type: 'input_json_delta', partial_json: '{"q":"x"}' }
    });
  });

  it('emits multiple calls in ascending index order even when fragments arrive out of order', async () => {
    const events = await collect([
      deltaChunk({
        tool_calls: [
          { index: 1, id: 'call_b', type: 'function', function: { name: 'second', arguments: '{}' } }
        ]
      }),
      deltaChunk({
        tool_calls: [
          { index: 0, id: 'call_a', type: 'function', function: { name: 'first', arguments: '{}' } }
        ]
      }),
      deltaChunk({}, 'tool_calls')
    ]);

    const blockIndexes = events
      .filter((event) => event.type === 'content_block_start')
      .map((event) => (event.data as { index: number }).index);
    expect(blockIndexes).toEqual([0, 1]);
    const ids = events
      .filter((event) => event.type === 'content_block_start')
      .map((event) => (event.data as { content_block: { id: string } }).content_block.id);
    expect(ids).toEqual(['call_a', 'call_b']);
    // Every opened block is stopped (Claude-Code-style lifecycle validity).
    expect(events.filter((event) => event.type === 'content_block_stop')).toHaveLength(2);
  });

  it('closes an open text block BEFORE opening tool_use blocks (indexes rise monotonically)', async () => {
    const events = await collect([
      deltaChunk({ content: 'Let me check.' }),
      deltaChunk({
        tool_calls: [
          { index: 0, id: 'call_1', type: 'function', function: { name: 'f', arguments: '{}' } }
        ]
      }),
      deltaChunk({}, 'tool_calls')
    ]);

    expect(events.map((event) => event.type)).toEqual([
      'message_start',
      'content_block_start', // text
      'content_block_delta',
      'content_block_stop', // text closed first
      'content_block_start', // tool_use
      'content_block_delta',
      'content_block_stop',
      'message_delta',
      'message_stop'
    ]);
    const starts = events.filter((event) => event.type === 'content_block_start');
    expect(starts[0]?.data).toEqual({ index: 0, content_block: { type: 'text', text: '' } });
    expect(starts[1]?.data).toEqual({
      index: 1,
      content_block: { type: 'tool_use', id: 'call_1', name: 'f', input: {} }
    });
    expect((events.at(-2)?.data as { delta: { stop_reason: string } }).delta.stop_reason).toBe(
      'tool_use'
    );
  });

  it("reports stop_reason tool_use on finish_reason 'tool_calls' alone (no accumulated calls) without breaking the lifecycle", async () => {
    const events = await collect([deltaChunk({ role: 'assistant', content: '' }, 'tool_calls')]);

    expect(events.map((event) => event.type)).toEqual([
      'message_start',
      'content_block_start',
      'content_block_stop',
      'message_delta',
      'message_stop'
    ]);
    expect((events.at(-2)?.data as { delta: { stop_reason: string } }).delta.stop_reason).toBe(
      'tool_use'
    );
  });

  it("degrades a call with no accumulated arguments to partial_json '{}'", async () => {
    const events = await collect([
      deltaChunk({
        tool_calls: [
          { index: 0, id: 'call_1', type: 'function', function: { name: 'no_args' } }
        ]
      }),
      deltaChunk({}, 'tool_calls')
    ]);

    const jsonDelta = events.find((event) => event.type === 'content_block_delta');
    expect(jsonDelta?.data).toEqual({
      index: 0,
      delta: { type: 'input_json_delta', partial_json: '{}' }
    });
  });

  it("drops an arguments-only orphan whose seed never arrived (no valid tool_use representation)", async () => {
    const events = await collect([
      deltaChunk({ tool_calls: [{ index: 0, function: { arguments: '{"x":1}' } }] }),
      deltaChunk({}, 'tool_calls')
    ]);

    // No tool_use block (incomplete call dropped); lifecycle still closes as
    // tool_use because finish_reason says so.
    expect(events.filter((event) => event.type === 'content_block_start')).toHaveLength(1);
    expect(
      (events.filter((event) => event.type === 'content_block_start')[0]?.data as { content_block: { type: string } })
        .content_block.type
    ).toBe('text');
    expect((events.at(-2)?.data as { delta: { stop_reason: string } }).delta.stop_reason).toBe(
      'tool_use'
    );
  });

  it('keeps the plain-text lifecycle (stop → end_turn) and the empty-input → empty-output contract', async () => {
    const textEvents = await collect([deltaChunk({ content: 'hi' }), deltaChunk({}, 'stop')]);
    expect(textEvents.map((event) => event.type)).toEqual([
      'message_start',
      'content_block_start',
      'content_block_delta',
      'content_block_stop',
      'message_delta',
      'message_stop'
    ]);
    expect((textEvents.at(-2)?.data as { delta: { stop_reason: string } }).delta.stop_reason).toBe(
      'end_turn'
    );

    const emptyEvents: ProviderStreamEvent[] = [];
    for await (const event of openaiChunksToAnthropicEvents(chunksOf([]))) {
      emptyEvents.push(event);
    }
    expect(emptyEvents).toEqual([]);
  });
});
