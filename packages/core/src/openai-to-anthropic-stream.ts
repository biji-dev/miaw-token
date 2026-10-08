import type { ProviderStreamEvent } from './types.js';

/**
 * Pure OpenAI-chunk → Anthropic-event stream translator — the streaming
 * inverse of `anthropicSseToChatChunks` in `anthropic-chat-bridge.ts`. Lets
 * `Aggregator.streamAnthropicMessage` serve `/v1/messages` incrementally for
 * chat-only providers (`streamChatCompletion`, no native `messages()`)
 * instead of one buffered delta.
 *
 * The input iterable yields `ProviderStreamEvent`s whose `data` is a
 * `ProviderChatCompletionChunk`; the output is a full Anthropic Messages SSE
 * lifecycle: `message_start` on the first chunk, text/thinking blocks opened
 * lazily (one at a time, indexes rising monotonically), and the closing
 * `content_block_stop` / `message_delta` / `message_stop` sequence emitted
 * only after the input ends — never on the first `finish_reason` chunk, so
 * trailing usage-only `choices: []` chunks (kimi/mimo/grok/minimax) are
 * consumed first. No fetch, no I/O; errors from the input iterable propagate
 * unchanged and an empty input yields an empty output.
 */
export async function* openaiChunksToAnthropicEvents(
  chunks: AsyncIterable<ProviderStreamEvent>
): AsyncIterable<ProviderStreamEvent> {
  let started = false;
  let openKind: 'thinking' | 'text' | undefined;
  let openIndex = 0;
  let nextIndex = 0;
  let everOpened = false;
  let finishReason: string | null | undefined;
  let completionTokens: number | undefined;

  // Lazily opens (or switches to) a block of the given kind, returning the
  // events to emit. Empty-string deltas never reach here — they must not open
  // a block (imitates anthropic-chat-bridge.ts's `length > 0` guards).
  const ensureOpen = (kind: 'thinking' | 'text'): ProviderStreamEvent[] => {
    if (openKind === kind) {
      return [];
    }

    const events: ProviderStreamEvent[] = [];
    if (openKind !== undefined) {
      events.push({ type: 'content_block_stop', data: { index: openIndex } });
    }

    const index = nextIndex++;
    openIndex = index;
    openKind = kind;
    everOpened = true;
    events.push({
      type: 'content_block_start',
      data: {
        index,
        content_block:
          kind === 'thinking' ? { type: 'thinking', thinking: '' } : { type: 'text', text: '' }
      }
    });
    return events;
  };

  for await (const event of chunks) {
    const data: unknown = event?.data;
    if (!isRecord(data)) {
      continue;
    }

    if (!started) {
      started = true;
      const id = typeof data.id === 'string' ? data.id : `msg_${crypto.randomUUID()}`;
      const model = typeof data.model === 'string' ? data.model : '';
      yield {
        type: 'message_start',
        data: {
          message: {
            id,
            type: 'message',
            role: 'assistant',
            model,
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 0, output_tokens: 0 }
          }
        }
      };
    }

    // Usage can ride any chunk (including the trailing `choices: []` tail);
    // keep the last completion_tokens seen across all chunks.
    const usage = isRecord(data.usage) ? data.usage : undefined;
    const completionTokensValue = usage?.completion_tokens;
    if (typeof completionTokensValue === 'number' && Number.isFinite(completionTokensValue)) {
      completionTokens = completionTokensValue;
    }

    // Chunks with `choices: []` or missing `choices` contribute no deltas.
    const choices = Array.isArray(data.choices) ? data.choices : [];
    const choice = isRecord(choices[0]) ? choices[0] : undefined;
    const finish = choice?.finish_reason;
    if (typeof finish === 'string' && finish.length > 0) {
      finishReason = finish;
    }

    const delta = choice !== undefined && isRecord(choice.delta) ? choice.delta : undefined;
    if (!delta) {
      continue;
    }

    // Reasoning before text (deepseek/nim order → thinking at index 0, text
    // at index 1); empty-string deltas are skipped, never opening a block.
    const thinking = delta.reasoning_content;
    if (typeof thinking === 'string' && thinking.length > 0) {
      yield* ensureOpen('thinking');
      yield {
        type: 'content_block_delta',
        data: { index: openIndex, delta: { type: 'thinking_delta', thinking } }
      };
    }

    const text = delta.content;
    if (typeof text === 'string' && text.length > 0) {
      yield* ensureOpen('text');
      yield {
        type: 'content_block_delta',
        data: { index: openIndex, delta: { type: 'text_delta', text } }
      };
    }
  }

  if (!started) {
    // Empty (or fully skipped) input → empty output, no events.
    return;
  }

  if (openKind !== undefined) {
    yield { type: 'content_block_stop', data: { index: openIndex } };
  } else if (!everOpened) {
    // No block was ever opened (empty response): emit a well-formed empty
    // text block so the lifecycle stays complete.
    yield {
      type: 'content_block_start',
      data: { index: 0, content_block: { type: 'text', text: '' } }
    };
    yield { type: 'content_block_stop', data: { index: 0 } };
  }

  yield {
    type: 'message_delta',
    data: {
      delta: { stop_reason: mapFinishReasonToStopReason(finishReason), stop_sequence: null },
      usage: { output_tokens: completionTokens ?? 0 }
    }
  };
  yield { type: 'message_stop', data: { type: 'message_stop' } };
}

function mapFinishReasonToStopReason(
  finishReason: string | null | undefined
): 'end_turn' | 'max_tokens' | 'refusal' {
  switch (finishReason) {
    case 'length':
      return 'max_tokens';
    case 'content_filter':
      return 'refusal';
    default:
      // stop / null / never-set / unknown all close politely (mirrors
      // anthropicStopReasonToFinishReason's default).
      return 'end_turn';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
