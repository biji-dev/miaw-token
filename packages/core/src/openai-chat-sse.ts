import type { ProviderStreamEvent } from './types.js';

type ChatSseUsage = {
  prompt_tokens?: number;
  completion_tokens?: number;
};

interface ChatSseChunk {
  id?: string;
  model?: string;
  choices?: Array<{
    delta?: { content?: unknown; reasoning_content?: unknown };
    finish_reason?: string | null;
  }>;
  usage?: ChatSseUsage | null;
  error?: unknown;
}

export interface ParseOpenAiChatSseOptions {
  now?: () => number;
}

/**
 * Parses an OpenAI-protocol chat-completions SSE body into gateway stream
 * events. Union of the per-provider parsers this codebase grew (deepseek,
 * qwencloud, openai-compatible): role chunk emitted once, then
 * `reasoning_content`/`content` deltas as they arrive. Hosts split usage
 * differently (OpenAI with include_usage: trailing `choices: []` chunk after
 * finish; deepseek/mistral-style: inline on the finish chunk; the zai-web
 * sidecar: never), so the closing chunk is deferred to `[DONE]` / end of
 * stream and carries the LAST usage seen on any chunk. `[DONE]` is tolerated
 * either way, and a stream that ends without a finish_reason closes politely
 * with what it has.
 */
export async function* parseOpenAiChatSse(
  response: Response,
  model: string,
  options: ParseOpenAiChatSseOptions = {}
): AsyncIterable<ProviderStreamEvent> {
  const now = options.now ?? Date.now;
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  const created = Math.floor(now() / 1000);
  const responseId = `chatcmpl-${crypto.randomUUID()}`;
  const baseChunk = { id: responseId, object: 'chat.completion.chunk', created, model };

  let buffer = '';
  let lastUsage: ChatSseUsage | undefined;
  let sentRole = false;
  let finishReason: 'stop' | 'length' | null = null;

  const chunk = (delta: Record<string, unknown>, finish: string | null = null, usage?: unknown) => ({
    type: 'chat.completion.chunk' as const,
    data: {
      ...baseChunk,
      choices: [{ index: 0, delta, finish_reason: finish }],
      ...(usage !== undefined ? { usage } : {})
    }
  });

  const closingChunk = () =>
    chunk(
      {},
      finishReason ?? 'stop',
      lastUsage
        ? {
            prompt_tokens: lastUsage.prompt_tokens,
            completion_tokens: lastUsage.completion_tokens
          }
        : undefined
    );

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) {
        continue;
      }

      const payload = trimmed.slice(5).trim();
      if (!payload) {
        continue;
      }
      if (payload === '[DONE]') {
        yield closingChunk();
        return;
      }

      let event: ChatSseChunk;
      try {
        event = JSON.parse(payload) as ChatSseChunk;
      } catch {
        continue;
      }

      // Some hosts surface failures after the SSE stream is already committed
      // as an in-band error frame (the zai-web sidecar's capacity/captcha
      // errors) instead of a delta. Skipping it would end the stream as a
      // silent empty 200; throwing lets the route's mid-stream handler frame
      // the error honestly (the gateway's own in-band error convention).
      if (event.error) {
        const error = event.error;
        const message =
          typeof error === 'string'
            ? error
            : typeof (error as { message?: unknown }).message === 'string'
              ? (error as { message: string }).message
              : JSON.stringify(error);
        throw new Error(`OpenAI-compatible stream error: ${message}`);
      }

      if (event.usage) {
        lastUsage = event.usage;
      }

      const choice = event.choices?.[0];
      const delta = choice?.delta;
      if (!delta && !choice?.finish_reason) {
        continue;
      }

      if (!sentRole) {
        sentRole = true;
        yield chunk({ role: 'assistant', content: '' });
      }

      // Reasoning models stream their thinking separately from the answer
      // (deepseek/nim `reasoning_content`, the zai-web sidecar's bursts).
      if (typeof delta?.reasoning_content === 'string' && delta.reasoning_content.length > 0) {
        yield chunk({ reasoning_content: delta.reasoning_content });
      }
      if (typeof delta?.content === 'string' && delta.content.length > 0) {
        yield chunk({ content: delta.content });
      }

      if (choice?.finish_reason === 'stop' || choice?.finish_reason === 'length') {
        finishReason = choice.finish_reason === 'length' ? 'length' : 'stop';
      }
    }
  }

  yield closingChunk();
}
