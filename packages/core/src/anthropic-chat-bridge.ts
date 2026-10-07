import { parseAnthropicSseStream } from './anthropic-sse.js';
import type {
  ProviderAnthropicMessageRequest,
  ProviderChatCompletionChunk,
  ProviderChatCompletionRequest,
  ProviderStreamEvent,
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
 * Anthropic extended thinking requires an explicit token budget. One shared
 * truth mapping the gateway's five-level ladder (deepseek effort-map
 * precedent); minimal/low stay unmapped so no `thinking` field is sent.
 */
export const ANTHROPIC_THINKING_BUDGET_BY_REASONING_EFFORT: Partial<Record<ReasoningEffort, number>> = {
  medium: 2048,
  high: 8192,
  max: 16384
};

export function openAiChatRequestToAnthropic(
  request: ProviderChatCompletionRequest
): ProviderAnthropicMessageRequest {
  // System messages become the top-level system string; empty ones drop.
  const systemParts = request.messages
    .filter((message) => message.role === 'system')
    .map((message) => message.content)
    .filter((content) => content.trim().length > 0);
  const system = systemParts.length > 0 ? systemParts.join('\n\n') : undefined;

  const messages = request.messages
    .filter((message) => message.role !== 'system')
    .map((message) => ({
      role: message.role === 'assistant' ? ('assistant' as const) : ('user' as const),
      content: message.content
    }));

  // Anthropic rejects temperature above 1 (clamping, deepseek temperature passthrough).
  const temperature = request.temperature !== undefined ? Math.min(request.temperature, 1) : undefined;

  const budgetTokens = request.reasoningEffort
    ? ANTHROPIC_THINKING_BUDGET_BY_REASONING_EFFORT[request.reasoningEffort]
    : undefined;
  // Thinking consumes completion budget; keep maxTokens above budget + headroom.
  const maxTokens =
    budgetTokens !== undefined
      ? Math.max(request.maxTokens ?? 4096, budgetTokens + 2048)
      : (request.maxTokens ?? 4096);

  return {
    model: request.providerModel,
    providerModel: request.providerModel,
    credential: request.credential,
    messages,
    ...(system !== undefined ? { system } : {}),
    maxTokens,
    ...(temperature !== undefined ? { temperature } : {}),
    ...(budgetTokens !== undefined
      ? { thinking: { type: 'enabled' as const, budget_tokens: budgetTokens } }
      : {})
  };
}

export function anthropicStopReasonToFinishReason(
  stopReason: string | null | undefined
): 'stop' | 'length' | 'content_filter' {
  switch (stopReason) {
    case 'max_tokens':
      return 'length';
    case 'refusal':
      return 'content_filter';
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

    if (type === 'content_block_delta') {
      const delta = isRecord(data.delta) ? data.delta : undefined;
      if (delta?.type === 'text_delta' && typeof delta.text === 'string' && delta.text.length > 0) {
        yield chunk({ content: delta.text }, null);
      }
      if (delta?.type === 'thinking_delta' && typeof delta.thinking === 'string' && delta.thinking.length > 0) {
        yield chunk({ reasoning_content: delta.thinking }, null);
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
    // ping / content_block_start / content_block_stop / unknown → no chunk.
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
