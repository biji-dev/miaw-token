import { ProviderCredentialMissingError } from './errors.js';
import type {
  ProviderAdapter,
  ProviderChatCompletionRequest,
  ProviderCredential,
  ProviderModelListRequest,
  ProviderStreamEvent,
  ProviderTextResult
} from './types.js';

export const MINIMAX_PROVIDER_ID = 'minimax';
// International PAYG gateway (platform.minimax.io keys; CN accounts use the
// minimaxi.com family and stay out of scope for this connector). MiniMax also
// publishes an official Anthropic-compatible surface at
// https://api.minimax.io/anthropic and a Responses endpoint — both documented
// as follow-up surfaces in docs/MINIMAX-GUIDE.md, not wired here.
export const MINIMAX_DEFAULT_BASE_URL = 'https://api.minimax.io/v1';
// Curated to MiniMax's current M-series chat ids per platform.minimax.io
// pricing/quickstart docs; confirmed against the live /models listing during
// integration (2026-10-02). M2.5 is legacy and M3.1-Flash-Preview is
// Token-Plan-only — neither routes through this connector.
export const MINIMAX_CURATED_MODELS = ['minimax-m3', 'minimax-m2.7'];

type FetchLike = typeof fetch;

export interface MinimaxProviderOptions {
  /** OpenAI-compatible base URL override (defaults to https://api.minimax.io/v1). */
  baseUrl?: string;
  fetch?: FetchLike;
  now?: () => number;
}

type MinimaxSseUsage = {
  prompt_tokens?: number;
  completion_tokens?: number;
};

interface MinimaxChunk {
  id?: string;
  model?: string;
  choices?: Array<{
    delta?: { content?: unknown; reasoning_content?: unknown };
    finish_reason?: string | null;
  }>;
  usage?: MinimaxSseUsage | null;
}

export class MinimaxProvider implements ProviderAdapter {
  readonly id = MINIMAX_PROVIDER_ID;
  private readonly baseUrl: string;
  private readonly fetchFn: FetchLike;
  private readonly now: () => number;

  constructor(options: MinimaxProviderOptions = {}) {
    this.baseUrl = (options.baseUrl ?? MINIMAX_DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.fetchFn = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
  }

  async chatCompletion(request: ProviderChatCompletionRequest): Promise<ProviderTextResult> {
    const credential = assertMinimaxCredential(request.credential);
    const response = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: createMinimaxHeaders(credential),
      body: JSON.stringify(createMinimaxChatBody(request, false))
    });

    if (!response.ok) {
      throw new Error(`Minimax request failed (${response.status}): ${await response.text()}`);
    }

    const data = (await response.json()) as {
      id?: string;
      model?: string;
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };

    return {
      id: data.id ?? `chatcmpl_${crypto.randomUUID()}`,
      model: data.model ?? request.providerModel,
      content: data.choices?.[0]?.message?.content ?? '',
      usage: {
        inputTokens: data.usage?.prompt_tokens,
        outputTokens: data.usage?.completion_tokens
      }
    };
  }

  async *streamChatCompletion(
    request: ProviderChatCompletionRequest
  ): AsyncIterable<ProviderStreamEvent> {
    const credential = assertMinimaxCredential(request.credential);
    const response = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: createMinimaxHeaders(credential),
      body: JSON.stringify(createMinimaxChatBody(request, true))
    });

    const contentType = response.headers.get('content-type') ?? '';

    if (!response.ok) {
      throw new Error(`Minimax request failed (${response.status}): ${await response.text()}`);
    }

    if (!contentType.includes('text/event-stream')) {
      // Some errors arrive as a 200 JSON body instead of an SSE stream.
      throw new Error(`Minimax stream failed (${response.status}): ${await response.text()}`);
    }

    yield* this.parseMinimaxSse(response, request.providerModel);
  }

  async listModels(request: ProviderModelListRequest): Promise<string[]> {
    if (!request.credential) {
      return [];
    }

    const response = await this.fetchFn(`${this.baseUrl}/models`, {
      headers: createMinimaxHeaders(request.credential)
    });

    if (!response.ok) {
      throw new Error(`Minimax model list failed (${response.status}): ${await response.text()}`);
    }

    const data = (await response.json()) as { data?: Array<{ id?: unknown }> };
    return (data.data ?? [])
      .map((model) => model.id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
  }

  private async *parseMinimaxSse(
    response: Response,
    model: string
  ): AsyncIterable<ProviderStreamEvent> {
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    const created = Math.floor(this.now() / 1000);
    const responseId = `chatcmpl-${crypto.randomUUID()}`;
    const baseChunk = { id: responseId, object: 'chat.completion.chunk', created, model };

    let buffer = '';
    let lastUsage: MinimaxSseUsage | undefined;
    let sentRole = false;
    // M3 is a thinking model whose stream follows the OpenAI convention: with
    // stream_options.include_usage the usage rides a trailing choices-empty
    // chunk AFTER the finish_reason chunk (just before [DONE]), and some
    // surfaces also copy usage inline on earlier chunks — the last value seen
    // wins, and the closing chunk is deferred until [DONE] / end of stream.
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

        let event: MinimaxChunk;
        try {
          event = JSON.parse(payload) as MinimaxChunk;
        } catch {
          continue;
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

        // M3 streams its reasoning separately from the answer content;
        // forward the deltas when MiniMax exposes them.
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
}

export function createMinimaxHeaders(credential: ProviderCredential): Record<string, string> {
  return {
    authorization: `Bearer ${credential.value}`,
    'content-type': 'application/json'
  };
}

function createMinimaxChatBody(
  request: ProviderChatCompletionRequest,
  stream: boolean
): Record<string, unknown> {
  return {
    model: request.providerModel,
    messages: request.messages,
    temperature: request.temperature,
    max_tokens: request.maxTokens,
    stream,
    // MiniMax's OpenAI-compatible surface follows OpenAI's convention:
    // streams omit usage unless asked explicitly; when requested it rides a
    // trailing choices-empty chunk (kimi precedent: some surfaces copy it
    // inline too — last value wins).
    ...(stream ? { stream_options: { include_usage: true } } : {})
  };
}

function assertMinimaxCredential(credential: ProviderCredential | undefined): ProviderCredential {
  if (credential?.type === 'api-key' && credential.value) {
    return credential;
  }

  throw new ProviderCredentialMissingError(
    'Minimax credentials are missing. Set MINIMAX_API_KEY to a pay-as-you-go API key from ' +
      'platform.minimax.io (the user center API Key, not the Token Plan Subscription ' +
      'Key) before using this provider (see docs/MINIMAX-GUIDE.md).'
  );
}
