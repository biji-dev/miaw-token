import { parseAnthropicSseStream } from './anthropic-sse.js';
import { flattenChatMessagesForTextProviders } from './chat-content-parts.js';
import type {
  AnthropicMessageContent,
  AnthropicToolChoice,
  AnthropicToolDef,
  AnthropicToolResultBlock,
  AnthropicToolUseBlock,
  ChatMessage,
  ProviderAnthropicMessageRequest,
  ProviderChatCompletionChunk,
  ProviderChatCompletionRequest,
  ProviderStreamEvent,
  ProviderTool,
  ProviderToolCall,
  ProviderToolChoice,
  ReasoningEffort
} from './types.js';

/**
 * Bridges the OpenAI chat-completions surface onto Anthropic's Messages API —
 * the inverse of the vendor `/anthropic` helpers in `anthropic-sse.ts`. Lets
 * `AnthropicProvider` serve `chatCompletion` / `streamChatCompletion` natively
 * so `anthropic/claude-*` ids work on `/v1/chat/completions` (and on
 * `/v1/responses` through the aggregator's chat emulation) with no aggregator
 * changes.
 */

/**
 * Thinking dialect (live 2026-10-25, direct API): `thinking.type.enabled` +
 * `budget_tokens` is retired across the whole current fleet — every model
 * answers 400 "Use thinking.type.adaptive and output_config.effort". The
 * gateway's five-level ladder maps onto the accepted effort enum
 * (low|medium|high|max); minimal/low stay unmapped so no `thinking` field is
 * sent and the model's adaptive default (usually no thinking block) applies.
 */
export const ANTHROPIC_EFFORT_BY_REASONING_EFFORT: Partial<
  Record<ReasoningEffort, 'medium' | 'high' | 'max'>
> = {
  medium: 'medium',
  high: 'high',
  max: 'max'
};

// ─── Shared tool mapping helpers ─────────────────────────────────────────────
// The one true tool_choice table (identical in the aggregator/provider layers):
//
//   OpenAI → Anthropic                            Anthropic → OpenAI
//   'auto'     → { type: 'auto' }                 { type: 'auto' }       → 'auto'
//   'none'     → tools omitted entirely;          { type: 'any' }        → 'required'
//                no tool_choice sent              { type: 'tool', name } → { type: 'function', function: { name } }
//   'required' → { type: 'any' }                  disable_parallel_tool_use is dropped (v1)
//   { type: 'function', function: { name } }
//              → { type: 'tool', name }

/** OpenAI tool definitions → Anthropic tool definitions. Missing
 *  `parameters` becomes an empty `input_schema` (Anthropic requires the
 *  field); unknown vendor fields are dropped. */
export function openAiToolsToAnthropicTools(
  tools: ProviderTool[] | undefined
): AnthropicToolDef[] | undefined {
  if (tools === undefined) {
    return undefined;
  }
  return tools.map((tool) => ({
    name: tool.function.name,
    ...(tool.function.description !== undefined ? { description: tool.function.description } : {}),
    input_schema: tool.function.parameters ?? {}
  }));
}

/** OpenAI `tool_choice` → Anthropic `tool_choice`. Returns `undefined` for
 *  `'none'` AND for `undefined` input — the CALLER drops the tools field when
 *  `toolChoice === 'none'` (Anthropic has no "no tools but here they are"
 *  representation). */
export function openAiToolChoiceToAnthropic(
  toolChoice: ProviderToolChoice | undefined
): AnthropicToolChoice | undefined {
  if (toolChoice === undefined || toolChoice === 'none') {
    return undefined;
  }
  if (toolChoice === 'auto') {
    return { type: 'auto' };
  }
  if (toolChoice === 'required') {
    return { type: 'any' };
  }
  return { type: 'tool', name: toolChoice.function.name };
}

/** Anthropic tool definitions → OpenAI tool definitions (inverse of
 *  `openAiToolsToAnthropicTools`). */
export function anthropicToolsToOpenAiTools(
  tools: AnthropicToolDef[] | undefined
): ProviderTool[] | undefined {
  if (tools === undefined) {
    return undefined;
  }
  return tools.map((tool) => ({
    type: 'function' as const,
    function: {
      name: tool.name,
      ...(tool.description !== undefined ? { description: tool.description } : {}),
      parameters: tool.input_schema
    }
  }));
}

/** Anthropic `tool_choice` → OpenAI `tool_choice`. `disable_parallel_tool_use`
 *  is dropped (v1) — the OpenAI chat protocol has no equivalent. */
export function anthropicToolChoiceToOpenAi(
  toolChoice: AnthropicToolChoice | undefined
): ProviderToolChoice | undefined {
  if (toolChoice === undefined) {
    return undefined;
  }
  if (toolChoice.type === 'auto') {
    return 'auto';
  }
  if (toolChoice.type === 'any') {
    return 'required';
  }
  return { type: 'function', function: { name: toolChoice.name ?? '' } };
}

/** Anthropic /v1/messages history → OpenAI chat messages (chat-only providers
 *  serving the `/v1/messages` surface). Text joins use the house `\n\n`
 *  separator (flattenAnthropicSystem precedent). Tool_result blocks fan out to
 *  one `role: 'tool'` message per block; a trailing text block in the same user
 *  message becomes one follow-up user message AFTER the tool messages
 *  (OpenAI ordering rule). */
export function anthropicMessagesToChatMessages(
  messages: Array<{ role: 'user' | 'assistant'; content: AnthropicMessageContent }>
): ChatMessage[] {
  const result: ChatMessage[] = [];
  for (const message of messages) {
    if (typeof message.content === 'string') {
      result.push({ role: message.role, content: message.content });
      continue;
    }

    const textParts: string[] = [];
    const toolUseBlocks: AnthropicToolUseBlock[] = [];
    const toolResultMessages: ChatMessage[] = [];
    for (const block of message.content) {
      if (block.type === 'text') {
        textParts.push(block.text);
      } else if (block.type === 'tool_use') {
        toolUseBlocks.push(block);
      } else {
        toolResultMessages.push({
          role: 'tool',
          tool_call_id: block.tool_use_id,
          content: anthropicToolResultContentToString(block.content)
        });
      }
    }

    if (message.role === 'assistant') {
      // Tool_use blocks → ONE assistant message carrying the joined text plus
      // the tool_calls array (OpenAI history shape); no text → ''.
      result.push({
        role: 'assistant',
        content: textParts.join('\n\n'),
        ...(toolUseBlocks.length > 0 ? { tool_calls: toolUseBlocksToOpenAi(toolUseBlocks) } : {})
      });
      continue;
    }

    // User message: tool_result blocks first (one role:'tool' message each),
    // then any trailing text as one follow-up user message.
    result.push(...toolResultMessages);
    if (textParts.length > 0) {
      result.push({ role: 'user', content: textParts.join('\n\n') });
    }
  }
  return result;
}

/** OpenAI assistant tool_calls → Anthropic tool_use blocks. `arguments` is
 *  parsed back to the JSON object Anthropic expects; a parse failure degrades
 *  to `{}` rather than failing the whole request. */
export function toolCallsToAnthropicToolUseBlocks(
  toolCalls: ProviderToolCall[] | undefined
): AnthropicToolUseBlock[] {
  if (toolCalls === undefined) {
    return [];
  }
  return toolCalls.map((call) => ({
    type: 'tool_use' as const,
    id: call.id,
    name: call.function.name,
    input: safeJsonParse(call.function.arguments)
  }));
}

function toolUseBlocksToOpenAi(blocks: AnthropicToolUseBlock[]): ProviderToolCall[] {
  return blocks.map((block) => ({
    id: block.id,
    type: 'function' as const,
    function: { name: block.name, arguments: JSON.stringify(block.input ?? {}) }
  }));
}

function anthropicToolResultContentToString(
  content: AnthropicToolResultBlock['content']
): string {
  if (typeof content === 'string') {
    return content;
  }
  return content
    .map((item) => item.text)
    .join('\n\n');
}

function safeJsonParse(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function openAiChatRequestToAnthropic(
  request: ProviderChatCompletionRequest
): ProviderAnthropicMessageRequest {
  // Part C (PC-2): the Anthropic surface has no audio dialect, so part-array
  // content flattens to text here (the aggregator's gate already rejects
  // audio parts before an anthropic-bound chat request reaches this bridge).
  const requestMessages = flattenChatMessagesForTextProviders(request.messages);
  // System messages become the top-level system string; empty ones drop.
  const systemParts = requestMessages
    .filter((message) => message.role === 'system')
    .map((message) => message.content)
    .filter((content) => content.trim().length > 0);
  const system = systemParts.length > 0 ? systemParts.join('\n\n') : undefined;

  const messages: ProviderAnthropicMessageRequest['messages'] = [];
  // Consecutive role:'tool' messages coalesce into ONE user message holding
  // all their tool_result blocks (Anthropic requires every result of a turn
  // inside a single user message).
  let pendingToolResults: AnthropicToolResultBlock[] = [];
  const flushToolResults = () => {
    if (pendingToolResults.length > 0) {
      messages.push({ role: 'user', content: pendingToolResults });
      pendingToolResults = [];
    }
  };

  for (const message of requestMessages) {
    if (message.role === 'system') {
      continue;
    }
    if (message.role === 'tool') {
      pendingToolResults.push({
        type: 'tool_result',
        tool_use_id: message.tool_call_id ?? '',
        content: message.content
      });
      continue;
    }
    flushToolResults();

    if (message.role === 'assistant' && message.tool_calls && message.tool_calls.length > 0) {
      // Tool-calling turn: optional text block first, then the tool_use blocks
      // (arguments parsed back to Anthropic's JSON-object input, {} fallback).
      messages.push({
        role: 'assistant',
        content: [
          ...(message.content.trim().length > 0
            ? [{ type: 'text' as const, text: message.content }]
            : []),
          ...toolCallsToAnthropicToolUseBlocks(message.tool_calls)
        ]
      });
      continue;
    }

    messages.push({
      role: message.role === 'assistant' ? ('assistant' as const) : ('user' as const),
      content: message.content
    });
  }
  flushToolResults();

  // Anthropic rejects temperature above 1 (clamping, deepseek temperature passthrough).
  const temperature = request.temperature !== undefined ? Math.min(request.temperature, 1) : undefined;

  const effort = request.reasoningEffort
    ? ANTHROPIC_EFFORT_BY_REASONING_EFFORT[request.reasoningEffort]
    : undefined;
  // Adaptive thinking still spends inside max_tokens, so trivial caps can
  // starve the answer — keep a modest floor when an effort is requested.
  const maxTokens =
    effort !== undefined ? Math.max(request.maxTokens ?? 4096, 2048) : (request.maxTokens ?? 4096);

  // tool_choice 'none' suppresses BOTH fields — Anthropic has no "tools
  // present but unusable" representation.
  const tools =
    request.toolChoice === 'none'
      ? undefined
      : openAiToolsToAnthropicTools(request.tools);
  const toolChoice = openAiToolChoiceToAnthropic(request.toolChoice);

  return {
    model: request.providerModel,
    providerModel: request.providerModel,
    credential: request.credential,
    messages,
    ...(system !== undefined ? { system } : {}),
    maxTokens,
    ...(temperature !== undefined ? { temperature } : {}),
    ...(effort !== undefined
      ? { thinking: { type: 'adaptive' as const }, outputConfig: { effort } }
      : {}),
    ...(tools !== undefined ? { tools } : {}),
    ...(toolChoice !== undefined ? { toolChoice } : {})
  };
}

export function anthropicStopReasonToFinishReason(
  stopReason: string | null | undefined
): 'stop' | 'length' | 'tool_calls' | 'content_filter' {
  switch (stopReason) {
    case 'max_tokens':
      return 'length';
    case 'refusal':
      return 'content_filter';
    case 'tool_use':
      return 'tool_calls';
    default:
      // end_turn / stop_sequence / null / unknown all close politely.
      return 'stop';
  }
}

type AnthropicSseUsage = {
  input_tokens?: unknown;
  cache_read_input_tokens?: unknown;
  cache_creation_input_tokens?: unknown;
  output_tokens?: unknown;
};

export async function* anthropicSseToChatChunks(
  response: Response,
  providerModel: string
): AsyncGenerator<ProviderStreamEvent> {
  const created = Math.floor(Date.now() / 1000);
  let chunkId = `chatcmpl_${crypto.randomUUID()}`;
  let model = providerModel;

  let promptTokens: number | undefined;
  let completionTokens: number | undefined;
  let stopReason: string | null | undefined;
  let finished = false;

  // Native tool_use blocks accumulate input_json_delta fragments keyed by
  // block index; each closed block becomes ONE complete delta.tool_calls call
  // (per-response ordinal 0,1,2…). The extra `caller` field live Anthropic
  // puts on tool_use blocks is simply ignored.
  const toolAccumulators = new Map<number, { id: string; name: string; json: string }>();
  let toolCallOrdinal = 0;

  const chunk = (
    delta: ProviderChatCompletionChunk['choices'][number]['delta'],
    finishReason: ProviderChatCompletionChunk['choices'][number]['finish_reason'],
    usage?: ProviderChatCompletionChunk['usage']
  ) => ({
    type: 'chat.completion.chunk' as const,
    data: {
      id: chunkId,
      object: 'chat.completion.chunk' as const,
      created,
      model,
      choices: [{ index: 0, delta, finish_reason: finishReason }],
      ...(usage !== undefined ? { usage } : {})
    } satisfies ProviderChatCompletionChunk
  });

  const finalUsage = () =>
    promptTokens !== undefined || completionTokens !== undefined
      ? { prompt_tokens: promptTokens, completion_tokens: completionTokens }
      : undefined;

  for await (const event of parseAnthropicSseStream(response)) {
    const { type } = event;
    const data = isRecord(event.data) ? event.data : {};

    if (type === 'error') {
      const error = isRecord(data.error) ? data.error : undefined;
      const msg = typeof error?.message === 'string' ? error.message : JSON.stringify(data.error ?? data);
      throw new Error('Anthropic stream error: ' + msg);
    }

    if (type === 'message_start') {
      const message = isRecord(data.message) ? data.message : undefined;
      if (typeof message?.id === 'string' && message.id) {
        chunkId = message.id;
      }
      if (typeof message?.model === 'string' && message.model) {
        model = message.model;
      }
      // message_start carries usage inside the message object; tolerate a
      // top-level usage too (same cache-token summing as toProviderTextResult).
      const usage: AnthropicSseUsage = isRecord(message?.usage)
        ? message.usage
        : isRecord(data.usage)
          ? data.usage
          : {};
      promptTokens =
        toNumber(usage.input_tokens) +
        toNumber(usage.cache_read_input_tokens) +
        toNumber(usage.cache_creation_input_tokens);
      yield chunk({ role: 'assistant', content: '' }, null);
      continue;
    }

    if (type === 'content_block_start') {
      const index = typeof data.index === 'number' ? data.index : undefined;
      const contentBlock = isRecord(data.content_block) ? data.content_block : undefined;
      if (index !== undefined && contentBlock?.type === 'tool_use') {
        toolAccumulators.set(index, {
          id: typeof contentBlock.id === 'string' ? contentBlock.id : '',
          name: typeof contentBlock.name === 'string' ? contentBlock.name : '',
          json: ''
        });
      }
      continue;
    }

    if (type === 'content_block_delta') {
      const delta = isRecord(data.delta) ? data.delta : undefined;
      if (delta?.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
        const index = typeof data.index === 'number' ? data.index : undefined;
        const accumulator = index !== undefined ? toolAccumulators.get(index) : undefined;
        if (accumulator) {
          accumulator.json += delta.partial_json;
        }
      }
      if (delta?.type === 'text_delta' && typeof delta.text === 'string' && delta.text.length > 0) {
        yield chunk({ content: delta.text }, null);
      }
      if (delta?.type === 'thinking_delta' && typeof delta.thinking === 'string' && delta.thinking.length > 0) {
        yield chunk({ reasoning_content: delta.thinking }, null);
      }
      continue;
    }

    if (type === 'content_block_stop') {
      const index = typeof data.index === 'number' ? data.index : undefined;
      const accumulator = index !== undefined ? toolAccumulators.get(index) : undefined;
      if (index !== undefined && accumulator) {
        toolAccumulators.delete(index);
        yield chunk(
          {
            tool_calls: [
              {
                index: toolCallOrdinal++,
                id: accumulator.id,
                type: 'function',
                function: { name: accumulator.name, arguments: accumulator.json || '{}' }
              }
            ]
          },
          null
        );
      }
      continue;
    }

    if (type === 'message_delta') {
      const delta = isRecord(data.delta) ? data.delta : undefined;
      if (typeof delta?.stop_reason === 'string') {
        stopReason = delta.stop_reason;
      }
      const usage = isRecord(data.usage) ? data.usage : undefined;
      if (typeof usage?.output_tokens === 'number') {
        completionTokens = usage.output_tokens;
      }
      continue;
    }

    if (type === 'message_stop' && !finished) {
      finished = true;
      yield chunk({}, anthropicStopReasonToFinishReason(stopReason), finalUsage());
    }
    // ping / unknown → no chunk.
  }

  if (!finished) {
    // Stream ended without message_stop; close politely with what we have.
    yield chunk({}, anthropicStopReasonToFinishReason(stopReason), finalUsage());
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function toNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}
