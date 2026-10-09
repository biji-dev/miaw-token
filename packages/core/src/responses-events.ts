import type {
  ChatMessage,
  OpenAIResponseRequest,
  ProviderStreamEvent,
  ProviderTool,
  ProviderToolCall,
  ProviderToolChoice,
  ResponsesFunctionCallItem,
  ResponsesFunctionCallOutputItem,
  ResponsesOutputFunctionCallItem,
  ResponsesToolChoice,
  ResponsesToolDef
} from './types.js';

/**
 * The shared `/v1/responses` translation layer: chat-completion chunks →
 * Responses SSE events (the emulated stream), Responses items/tools ↔ chat
 * shapes (the aggregator's emulation helpers), and the generic Responses-SSE
 * wire parser both native providers reuse. Frame shapes are pinned to OpenAI's
 * live wire format (2026-10-09): `response.created` → lazy message item/part
 * lifecycle → `response.output_text.delta` → at close `output_text.done` /
 * `content_part.done` / `output_item.done` per item → `response.completed`.
 * No fetch, no I/O; errors from the input iterable propagate unchanged.
 */

/**
 * Responses-protocol `input` → OpenAI chat messages. A bare string becomes one
 * user message; `function_call` items fold into an assistant message with a
 * single tool_call; `function_call_output` becomes the correlated role:'tool'
 * message; message items (typed or plain) ride verbatim by role/content with
 * the Responses `type` discriminator dropped.
 */
export function responsesInputToChatMessages(input: OpenAIResponseRequest['input']): ChatMessage[] {
  if (typeof input === 'string') {
    return [{ role: 'user', content: input }];
  }
  const messages: ChatMessage[] = [];
  for (const item of input) {
    if ('type' in item && item.type === 'function_call') {
      const call = item as ResponsesFunctionCallItem;
      messages.push({
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: call.call_id,
            type: 'function',
            function: { name: call.name, arguments: call.arguments }
          }
        ]
      });
      continue;
    }
    if ('type' in item && item.type === 'function_call_output') {
      const output = item as ResponsesFunctionCallOutputItem;
      messages.push({ role: 'tool', tool_call_id: output.call_id, content: output.output });
      continue;
    }
    messages.push({ role: item.role, content: item.content });
  }
  return messages;
}

/** Flat Responses tool defs → nested chat tools. `strict` is dropped (chat has
 *  no such knob); `undefined`/empty → `undefined`. */
export function responsesToolsToChatTools(tools?: ResponsesToolDef[]): ProviderTool[] | undefined {
  if (tools === undefined || tools.length === 0) {
    return undefined;
  }
  return tools.map((tool) => ({
    type: 'function' as const,
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters
    }
  }));
}

/** Responses `tool_choice` → chat `tool_choice`. Strings pass verbatim; the
 *  flat named-function shape nests under `function`; `undefined` → `undefined`. */
export function responsesToolChoiceToChatToolChoice(
  choice?: ResponsesToolChoice
): ProviderToolChoice | undefined {
  if (choice === undefined) {
    return undefined;
  }
  if (typeof choice === 'string') {
    return choice;
  }
  return { type: 'function', function: { name: choice.name } };
}

/** Chat tool calls → flat Responses `function_call` output items (one per
 *  call, correlated by `call_id` — the id clients echo back). */
export function chatToolCallsToResponsesOutputItems(
  toolCalls: ProviderToolCall[]
): ResponsesOutputFunctionCallItem[] {
  return toolCalls.map((call) => ({
    type: 'function_call' as const,
    call_id: call.id,
    name: call.function.name,
    arguments: call.function.arguments
  }));
}

/** Nested chat tools → flat Responses tool defs (inverse of
 *  `responsesToolsToChatTools`). `undefined`/empty → `undefined`. */
export function chatToolsToResponsesTools(tools?: ProviderTool[]): ResponsesToolDef[] | undefined {
  if (tools === undefined || tools.length === 0) {
    return undefined;
  }
  return tools.map((tool) => ({
    type: 'function' as const,
    name: tool.function.name,
    description: tool.function.description,
    parameters: tool.function.parameters
  }));
}

/**
 * Pure chat-chunk → Responses-event stream translator — the emulated
 * `/v1/responses` stream for chat-only providers. Consumes
 * `{ type: 'chat.completion.chunk', data: ProviderChatCompletionChunk }`
 * events (input `choices` may be EMPTY — usage-only trailing tails are never
 * indexed) and emits the full Responses SSE lifecycle: `response.created` on
 * the first chunk, the message item opened LAZILY on the first delta carrying
 * role/content/reasoning_content, per-delta text/reasoning events, and the
 * closing `output_text.done` / `content_part.done` / `output_item.done` +
 * per-call function_call lifecycle + `response.completed` sequence emitted
 * only after the input ends — never on the first `finish_reason` chunk, so
 * trailing usage-only `choices: []` chunks (api.openai.com precedent) are
 * consumed first and the LAST chunk carrying usage wins. `delta.tool_calls`
 * fragments accumulate by `index` (id/name may fragment across chunks; id
 * from the first fragment carrying one, fallback `call_${index}`). No
 * `[DONE]` — the generator simply ends after `response.completed`; an input
 * that ends with NO chunks at all emits nothing.
 */
export async function* chatChunksToResponsesEvents(
  chunks: AsyncIterable<ProviderStreamEvent>,
  options?: { id?: string; model?: string; now?: () => number }
): AsyncIterable<ProviderStreamEvent> {
  const now = options?.now ?? Date.now;
  const responseId = options?.id ?? `resp_${crypto.randomUUID()}`;
  const createdAt = Math.floor(now() / 1000);
  // options.model wins; otherwise the first chunk's `data.model`; else ''.
  let model: string | undefined = options?.model;

  let seenChunk = false;
  let messageId: string | undefined;
  let contentText = '';
  let lastUsage: Record<string, unknown> | undefined;

  // delta.tool_calls fragments accumulate by their `index`; id/name/arguments
  // fragment across chunks. Missing index (grok precedent): a seeding fragment
  // opens the next arrival-ordinal call, argument-only continuations join the
  // previous one. `sortIndex` drives the ascending emission order at close.
  type ToolCallAccumulator = { sortIndex: number; id: string; name: string; arguments: string };
  const toolCallsByFragmentKey = new Map<string, ToolCallAccumulator>();
  const toolCallOrder: ToolCallAccumulator[] = [];
  let arrivalOrdinal = 0;
  let lastFragmentKey: string | undefined;

  const accumulateToolCallFragment = (fragment: unknown): void => {
    if (!isRecord(fragment)) {
      return;
    }
    const fn = isRecord(fragment.function) ? fragment.function : undefined;
    const seedsCall =
      (typeof fragment.id === 'string' && fragment.id.length > 0) ||
      (typeof fn?.name === 'string' && fn.name.length > 0);

    let key: string;
    if (typeof fragment.index === 'number') {
      key = `idx:${fragment.index}`;
    } else if (seedsCall || lastFragmentKey === undefined) {
      key = `arr:${arrivalOrdinal++}`;
    } else {
      key = lastFragmentKey;
    }
    lastFragmentKey = key;

    let call = toolCallsByFragmentKey.get(key);
    if (call === undefined) {
      call = {
        sortIndex: typeof fragment.index === 'number' ? fragment.index : arrivalOrdinal - 1,
        id: '',
        name: '',
        arguments: ''
      };
      toolCallsByFragmentKey.set(key, call);
      toolCallOrder.push(call);
    }
    // id: FIRST fragment carrying one wins; name/arguments concatenate.
    if (typeof fragment.id === 'string' && fragment.id.length > 0 && call.id.length === 0) {
      call.id = fragment.id;
    }
    if (typeof fn?.name === 'string') {
      call.name += fn.name;
    }
    if (typeof fn?.arguments === 'string') {
      call.arguments += fn.arguments;
    }
  };

  for await (const event of chunks) {
    const data: unknown = event?.data;
    if (!isRecord(data)) {
      continue;
    }

    if (!seenChunk) {
      seenChunk = true;
      if (model === undefined) {
        model = typeof data.model === 'string' ? data.model : '';
      }
      yield {
        type: 'response.created',
        data: {
          type: 'response.created',
          response: {
            id: responseId,
            object: 'response',
            created_at: createdAt,
            status: 'in_progress',
            model,
            output: [],
            usage: null
          }
        }
      };
    }

    // Usage may ride any chunk, including trailing `choices: []` tails; the
    // LAST chunk carrying one wins (`usage: null` placeholders don't count).
    if (isRecord(data.usage)) {
      lastUsage = data.usage;
    }

    // Chunks with `choices: []` or missing `choices` contribute no deltas.
    const choices = Array.isArray(data.choices) ? data.choices : [];
    const choice = isRecord(choices[0]) ? choices[0] : undefined;
    const delta = choice !== undefined && isRecord(choice.delta) ? choice.delta : undefined;
    if (!delta) {
      continue;
    }

    const role = typeof delta.role === 'string' ? delta.role : undefined;
    const content = typeof delta.content === 'string' ? delta.content : undefined;
    const reasoning =
      typeof delta.reasoning_content === 'string' ? delta.reasoning_content : undefined;

    // The message item opens LAZILY on the first delta carrying role, content
    // or reasoning_content — an empty role-only placeholder starts it too
    // (Perplexity's empty message placeholder precedent).
    if (
      messageId === undefined &&
      (role !== undefined || content !== undefined || reasoning !== undefined)
    ) {
      const openedId = `msg_${crypto.randomUUID()}`;
      messageId = openedId;
      yield {
        type: 'response.output_item.added',
        data: {
          type: 'response.output_item.added',
          output_index: 0,
          item: {
            id: openedId,
            type: 'message',
            status: 'in_progress',
            content: [],
            role: 'assistant'
          }
        }
      };
      yield {
        type: 'response.content_part.added',
        data: {
          type: 'response.content_part.added',
          item_id: openedId,
          output_index: 0,
          content_index: 0,
          part: { type: 'output_text', annotations: [], text: '' }
        }
      };
    }

    const activeMessageId = messageId;

    // Reasoning deltas ride the same frame shape but are NOT accumulated into
    // the output text (deepseek/nim convention); empty strings emit nothing.
    if (activeMessageId !== undefined && reasoning !== undefined && reasoning.length > 0) {
      yield {
        type: 'response.reasoning_text.delta',
        data: {
          type: 'response.reasoning_text.delta',
          item_id: activeMessageId,
          output_index: 0,
          content_index: 0,
          delta: reasoning
        }
      };
    }

    if (activeMessageId !== undefined && content !== undefined && content.length > 0) {
      contentText += content;
      yield {
        type: 'response.output_text.delta',
        data: {
          type: 'response.output_text.delta',
          item_id: activeMessageId,
          output_index: 0,
          content_index: 0,
          delta: content
        }
      };
    }

    if (Array.isArray(delta.tool_calls)) {
      for (const fragment of delta.tool_calls) {
        accumulateToolCallFragment(fragment);
      }
    }
  }

  if (!seenChunk) {
    // A stream that ends with NO chunks at all emits nothing.
    return;
  }

  // Closing sequence — emitted once the input ends (never on the finish chunk)
  // so trailing usage-only `choices: []` chunks are consumed first.
  const output: Array<Record<string, unknown>> = [];

  if (messageId !== undefined) {
    yield {
      type: 'response.output_text.done',
      data: {
        type: 'response.output_text.done',
        item_id: messageId,
        output_index: 0,
        content_index: 0,
        text: contentText
      }
    };
    yield {
      type: 'response.content_part.done',
      data: {
        type: 'response.content_part.done',
        item_id: messageId,
        output_index: 0,
        content_index: 0,
        part: { type: 'output_text', annotations: [], text: contentText }
      }
    };
    const messageDone = {
      id: messageId,
      type: 'message',
      status: 'completed',
      content: [{ type: 'output_text', annotations: [], text: contentText }],
      role: 'assistant'
    };
    yield {
      type: 'response.output_item.done',
      data: { type: 'response.output_item.done', output_index: 0, item: messageDone }
    };
    output.push(messageDone);
  }

  // Per complete accumulated tool call, in index order, at output_index =
  // (message started ? 1 : 0) + call ordinal — arguments arrive WHOLE here
  // (chat providers already accumulated the fragments).
  const completeCalls = [...toolCallOrder].sort((a, b) => a.sortIndex - b.sortIndex);
  const outputIndexBase = messageId !== undefined ? 1 : 0;
  let callOrdinal = 0;
  for (const call of completeCalls) {
    const outputIndex = outputIndexBase + callOrdinal;
    callOrdinal += 1;
    const fcId = `fc_${crypto.randomUUID()}`;
    const callId = call.id.length > 0 ? call.id : `call_${call.sortIndex}`;

    yield {
      type: 'response.output_item.added',
      data: {
        type: 'response.output_item.added',
        output_index: outputIndex,
        item: {
          id: fcId,
          type: 'function_call',
          status: 'in_progress',
          arguments: '',
          call_id: callId,
          name: call.name
        }
      }
    };
    yield {
      type: 'response.function_call_arguments.delta',
      data: {
        type: 'response.function_call_arguments.delta',
        item_id: fcId,
        output_index: outputIndex,
        delta: call.arguments
      }
    };
    yield {
      type: 'response.function_call_arguments.done',
      data: {
        type: 'response.function_call_arguments.done',
        item_id: fcId,
        output_index: outputIndex,
        arguments: call.arguments
      }
    };
    const callDone = {
      id: fcId,
      type: 'function_call',
      status: 'completed',
      arguments: call.arguments,
      call_id: callId,
      name: call.name
    };
    yield {
      type: 'response.output_item.done',
      data: { type: 'response.output_item.done', output_index: outputIndex, item: callDone }
    };
    output.push(callDone);
  }

  yield {
    type: 'response.completed',
    data: {
      type: 'response.completed',
      response: {
        id: responseId,
        object: 'response',
        created_at: createdAt,
        status: 'completed',
        model: model ?? '',
        output,
        usage: mapResponsesUsage(lastUsage)
      }
    }
  };
}

/** Chat usage → Responses usage: prompt/completion map to input/output
 *  tokens; unknown fields are omitted; no usage at all → `null`. */
function mapResponsesUsage(usage: Record<string, unknown> | undefined): Record<string, unknown> | null {
  if (usage === undefined) {
    return null;
  }
  return {
    ...(typeof usage.prompt_tokens === 'number' ? { input_tokens: usage.prompt_tokens } : {}),
    ...(typeof usage.completion_tokens === 'number'
      ? { output_tokens: usage.completion_tokens }
      : {})
  };
}

/**
 * The generic Responses-SSE wire parser both native providers reuse. Reads
 * `response.body` as an SSE stream (TextDecoder + reader loop, imitating
 * `parsePerplexitySse`), tracks `event:` lines, concatenates multi-`data:`
 * -line payloads (joined with `\n`, the SSE rule), ignores `[DONE]` and blank
 * lines (a blank line terminates the frame), JSON-parses — skipping
 * unparseable payloads instead of failing the stream — and yields
 * `{ type: eventName || parsed.type, data: parsed }` per event. The Responses
 * protocol has no sentinel: the parser simply stops at body end.
 */
export async function* parseResponsesSseFrames(
  response: Response
): AsyncIterable<ProviderStreamEvent> {
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();

  let buffer = '';
  let eventName = '';
  let dataLines: string[] = [];

  // Dispatches the pending frame (called on the blank line that terminates an
  // SSE event and once at body end); resets the per-event state either way.
  const flushFrame = (): ProviderStreamEvent | undefined => {
    const payload = dataLines.join('\n');
    const name = eventName;
    dataLines = [];
    eventName = '';
    if (payload.length === 0 || payload === '[DONE]') {
      return undefined;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(payload);
    } catch {
      return undefined;
    }
    if (!isRecord(parsed)) {
      return undefined;
    }
    // The SSE `event:` line wins when present; the parsed payload's `type` is
    // the fallback (every Responses event carries one).
    const type =
      name.length > 0 ? name : typeof parsed.type === 'string' ? parsed.type : undefined;
    if (type === undefined) {
      return undefined;
    }
    return { type, data: parsed };
  };

  const handleLine = (line: string): ProviderStreamEvent | undefined => {
    const trimmed = line.trim();
    if (!trimmed) {
      return flushFrame();
    }
    if (trimmed.startsWith('event:')) {
      eventName = trimmed.slice(6).trim();
      return undefined;
    }
    if (!trimmed.startsWith('data:')) {
      return undefined;
    }
    dataLines.push(trimmed.slice(5).trim());
    return undefined;
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';

    for (const line of lines) {
      const event = handleLine(line);
      if (event !== undefined) {
        yield event;
      }
    }
  }

  // Trailing bytes without a final newline still count as a line, and a
  // pending frame flushes at body end.
  const trailingEvent = handleLine(buffer);
  buffer = '';
  if (trailingEvent !== undefined) {
    yield trailingEvent;
  }
  const tailEvent = flushFrame();
  if (tailEvent !== undefined) {
    yield tailEvent;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
