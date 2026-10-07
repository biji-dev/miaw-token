import { ProviderCredentialMissingError } from './errors.js';
import type {
  ProviderAdapter,
  ProviderChatCompletionRequest,
  ProviderCredential,
  ProviderModelListRequest,
  ProviderStreamEvent,
  ProviderTextResult
} from './types.js';

export const MISTRAL_PROVIDER_ID = 'mistral';
export const MISTRAL_DEFAULT_BASE_URL = 'https://api.mistral.ai/v1';
// Curated to Mistral's current generalist pair — the Large 4 flagship was
// released 2026-10-06; live /models (checked 2026-10-07 on our key) serves
// both `mistral-large-4` and `mistral-large-4-0`, and chat echoes the
// requested id exactly, so the curated spellings are stable.
// `mistral-large-latest` and `mistral-medium-latest`/`-3-5`/`-2604`/`-3`
// are aliases resolving to the same models; Medium 3.5 is listed verbatim
// with the dot. Deprecated Magistral/Devstral/Pixtral families and the
// embed/ocr/voxtral/moderation/codestral/ministral/labs entries stay
// un-curated.
export const MISTRAL_CURATED_MODELS = ['mistral-large-4', 'mistral-medium-3.5'];

type FetchLike = typeof fetch;

export interface MistralProviderOptions {
  /** OpenAI-compatible base URL override (defaults to https://api.mistral.ai/v1). */
  baseUrl?: string;
  fetch?: FetchLike;
  now?: () => number;
}

type MistralSseUsage = {
  prompt_tokens?: number;
  completion_tokens?: number;
};

interface MistralChunk {
  id?: string;
  model?: string;
  choices?: Array<{
    delta?: { content?: unknown; reasoning_content?: unknown };
    finish_reason?: string | null;
  }>;
  usage?: MistralSseUsage | null;
}

export class MistralProvider implements ProviderAdapter {
  readonly id = MISTRAL_PROVIDER_ID;
  private readonly baseUrl: string;
  private readonly fetchFn: FetchLike;
  private readonly now: () => number;

  constructor(options: MistralProviderOptions = {}) {
    this.baseUrl = (options.baseUrl ?? MISTRAL_DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.fetchFn = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
  }

  async chatCompletion(request: ProviderChatCompletionRequest): Promise<ProviderTextResult> {
    const credential = assertMistralCredential(request.credential);
    const response = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: createMistralHeaders(credential),
      body: JSON.stringify(createMistralChatBody(request, false))
    });

    if (!response.ok) {
      // Bad keys answer 401 {"detail":"Invalid API Key"} (FastAPI-style detail
      // envelope, live-verified 2026-10-03) — surfaced verbatim, no fallback.
      throw new Error(`Mistral request failed (${response.status}): ${await response.text()}`);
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
    const credential = assertMistralCredential(request.credential);
    const response = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: createMistralHeaders(credential),
      body: JSON.stringify(createMistralChatBody(request, true))
    });

    const contentType = response.headers.get('content-type') ?? '';

    if (!response.ok) {
      throw new Error(`Mistral request failed (${response.status}): ${await response.text()}`);
    }

    if (!contentType.includes('text/event-stream')) {
      // Some errors arrive as a 200 JSON body instead of an SSE stream.
      throw new Error(`Mistral stream failed (${response.status}): ${await response.text()}`);
    }

    yield* this.parseMistralSse(response, request.providerModel);
  }

  async listModels(request: ProviderModelListRequest): Promise<string[]> {
    if (!request.credential) {
      return [];
    }

    const response = await this.fetchFn(`${this.baseUrl}/models`, {
      headers: createMistralHeaders(request.credential)
    });

    if (!response.ok) {
      throw new Error(`Mistral model list failed (${response.status}): ${await response.text()}`);
    }

    const data = (await response.json()) as { data?: Array<{ id?: unknown }> };
    return (data.data ?? [])
      .map((model) => model.id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
  }

  private async *parseMistralSse(
    response: Response,
    model: string
  ): AsyncIterable<ProviderStreamEvent> {
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    const created = Math.floor(this.now() / 1000);
    const responseId = `chatcmpl-${crypto.randomUUID()}`;
    const baseChunk = { id: responseId, object: 'chat.completion.chunk', created, model };

    let buffer = '';
    let lastUsage: MistralSseUsage | undefined;
    let sentRole = false;
    // Live shape (2026-10-03): role frame → fine-grained content deltas →
    // usage rides INLINE on the finish_reason chunk → `data: [DONE]`. The
    // trailing choices-empty chunk and a missing [DONE] (kimi/minimax
    // shapes) are handled defensively; chunks also carry an undocumented
    // rolling `"p"` field that is ignored. The closing chunk is deferred to
    // [DONE] / end of stream so usage lands either way.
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

        let event: MistralChunk;
        try {
          event = JSON.parse(payload) as MistralChunk;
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

        // Generalist chat ids stream plain content; reasoning_content is
        // forwarded only if a future reasoning surface exposes it.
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

export function createMistralHeaders(credential: ProviderCredential): Record<string, string> {
  return {
    authorization: `Bearer ${credential.value}`,
    'content-type': 'application/json'
  };
}

function createMistralChatBody(
  request: ProviderChatCompletionRequest,
  stream: boolean
): Record<string, unknown> {
  return {
    model: request.providerModel,
    messages: request.messages,
    temperature: request.temperature,
    max_tokens: request.maxTokens,
    stream,
    // La Plateforme follows OpenAI's convention: streams omit usage unless
    // asked explicitly; when requested it rides a trailing choices-empty chunk.
    ...(stream ? { stream_options: { include_usage: true } } : {})
  };
}

function assertMistralCredential(credential: ProviderCredential | undefined): ProviderCredential {
  if (credential?.type === 'api-key' && credential.value) {
    return credential;
  }

  throw new ProviderCredentialMissingError(
    'Mistral credentials are missing. Set MISTRAL_API_KEY to an API key from ' +
      'console.mistral.ai (La Plateforme) before using this provider ' +
      '(see docs/MISTRAL-GUIDE.md).'
  );
}
