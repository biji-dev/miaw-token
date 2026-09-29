import { ProviderCredentialMissingError } from './errors.js';
import type {
  ProviderAdapter,
  ProviderChatCompletionRequest,
  ProviderCredential,
  ProviderModelListRequest,
  ProviderStreamEvent,
  ProviderTextResult
} from './types.js';

export const MIMO_PROVIDER_ID = 'mimo';
export const MIMO_DEFAULT_BASE_URL = 'https://api.xiaomimimo.com/v1';

type FetchLike = typeof fetch;

export interface MimoProviderOptions {
  /** OpenAI-compatible base URL override (defaults to https://api.xiaomimimo.com/v1). */
  baseUrl?: string;
  fetch?: FetchLike;
  now?: () => number;
}

type MimoSseUsage = {
  prompt_tokens?: number;
  completion_tokens?: number;
};

interface MimoChunk {
  id?: string;
  model?: string;
  choices?: Array<{
    delta?: { content?: unknown; reasoning_content?: unknown };
    finish_reason?: string | null;
  }>;
  usage?: MimoSseUsage | null;
}

export class MimoProvider implements ProviderAdapter {
  readonly id = MIMO_PROVIDER_ID;
  private readonly baseUrl: string;
  private readonly fetchFn: FetchLike;
  private readonly now: () => number;

  constructor(options: MimoProviderOptions = {}) {
    this.baseUrl = (options.baseUrl ?? MIMO_DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.fetchFn = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
  }

  async chatCompletion(request: ProviderChatCompletionRequest): Promise<ProviderTextResult> {
    const credential = assertMimoCredential(request.credential);
    const response = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: createMimoHeaders(credential),
      body: JSON.stringify(createMimoChatBody(request, false))
    });

    if (!response.ok) {
      throw new Error(`MiMo request failed (${response.status}): ${await response.text()}`);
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
    const credential = assertMimoCredential(request.credential);
    const response = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: createMimoHeaders(credential),
      body: JSON.stringify(createMimoChatBody(request, true))
    });

    const contentType = response.headers.get('content-type') ?? '';

    if (!response.ok) {
      throw new Error(`MiMo request failed (${response.status}): ${await response.text()}`);
    }

    if (!contentType.includes('text/event-stream')) {
      // Some errors arrive as a 200 JSON body instead of an SSE stream.
      throw new Error(`MiMo stream failed (${response.status}): ${await response.text()}`);
    }

    yield* this.parseMimoSse(response, request.providerModel);
  }

  async listModels(request: ProviderModelListRequest): Promise<string[]> {
    if (!request.credential) {
      return [];
    }

    const response = await this.fetchFn(`${this.baseUrl}/models`, {
      headers: createMimoHeaders(request.credential)
    });

    if (!response.ok) {
      throw new Error(`MiMo model list failed (${response.status}): ${await response.text()}`);
    }

    const data = (await response.json()) as { data?: Array<{ id?: unknown }> };
    return (data.data ?? [])
      .map((model) => model.id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
  }

  private async *parseMimoSse(response: Response, model: string): AsyncIterable<ProviderStreamEvent> {
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    const created = Math.floor(this.now() / 1000);
    const responseId = `chatcmpl-${crypto.randomUUID()}`;
    const baseChunk = { id: responseId, object: 'chat.completion.chunk', created, model };

    let buffer = '';
    let lastUsage: MimoSseUsage | undefined;
    let sentRole = false;
    // MiMo sends usage on a trailing choices-empty chunk AFTER the
    // finish_reason chunk (usage is null on the finish chunk itself), so the
    // closing chunk is deferred until [DONE] / end of stream.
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

        let event: MimoChunk;
        try {
          event = JSON.parse(payload) as MimoChunk;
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

        // Thinking models (mimo-v2.6-* think by default) stream their
        // reasoning separately from the answer content.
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

export function createMimoHeaders(credential: ProviderCredential): Record<string, string> {
  return {
    authorization: `Bearer ${credential.value}`,
    'content-type': 'application/json'
  };
}

function createMimoChatBody(
  request: ProviderChatCompletionRequest,
  stream: boolean
): Record<string, unknown> {
  return {
    model: request.providerModel,
    messages: request.messages,
    temperature: request.temperature,
    max_tokens: request.maxTokens,
    stream
  };
}

function assertMimoCredential(credential: ProviderCredential | undefined): ProviderCredential {
  if (credential?.type === 'api-key' && credential.value) {
    return credential;
  }

  throw new ProviderCredentialMissingError(
    'MiMo credentials are missing. Set MIMO_API_KEY to an API key from ' +
      'platform.xiaomimimo.com before using this provider (see docs/MIMO-GUIDE.md).'
  );
}
