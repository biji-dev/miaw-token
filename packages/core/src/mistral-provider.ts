import { normalizeChatFinishReason, toProviderToolCalls } from './openai-chat-sse.js';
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
    delta?: { content?: unknown; reasoning_content?: unknown; tool_calls?: unknown };
    finish_reason?: string | null;
  }>;
  usage?: MistralSseUsage | null;
}

export class MistralProvider implements ProviderAdapter {
  readonly id = MISTRAL_PROVIDER_ID;
  readonly supportsTools = true;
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
      choices?: Array<{
        message?: { content?: unknown; tool_calls?: unknown };
        finish_reason?: string | null;
      }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };

    return {
      id: data.id ?? `chatcmpl_${crypto.randomUUID()}`,
      model: data.model ?? request.providerModel,
      // Thinking models answer with content as an ARRAY of blocks (live
      // 2026-10-08: thinking blocks, sometimes followed by a text block) —
      // normalized to the joined text parts, because a raw array would break
      // every string-typed consumer downstream (clients round-tripping the
      // gateway's own response hit Fastify's content:string validation, and
      // the /v1/messages translation stringifies it to "[object Object]").
      content: mistralContentToString(data.choices?.[0]?.message?.content),
      usage: {
        inputTokens: data.usage?.prompt_tokens,
        outputTokens: data.usage?.completion_tokens
      },
      // Live shape (2026-10-08): mistral tool_calls items carry an extra
      // `index` field; the shared helper tolerates that (and grok's missing
      // one) and returns undefined when the array is absent/incomplete.
      toolCalls: toProviderToolCalls(data.choices?.[0]?.message?.tool_calls),
      finishReason: normalizeChatFinishReason(data.choices?.[0]?.finish_reason)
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
    let finishReason: 'stop' | 'length' | 'tool_calls' | 'content_filter' | null = null;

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

        // Tool-call fragments pass through VERBATIM — no accumulating, no
        // reshaping; translation happens upstream (the shared bridge/aggregator).
        if (delta?.tool_calls !== undefined) {
          yield chunk({ tool_calls: delta.tool_calls });
        }

        const normalizedFinish = normalizeChatFinishReason(choice?.finish_reason);
        if (normalizedFinish !== undefined) {
          finishReason = normalizedFinish;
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

/**
 * Non-stream thinking models answer with `message.content` as an array of
 * blocks (`thinking`, sometimes a trailing `text`) instead of a plain string
 * (live-verified 2026-10-08 on mistral-large-4/-medium-3.5). Joins the text
 * parts — thinking is dropped (no reasoning field on this surface) — and
 * passes plain strings through untouched.
 */
function mistralContentToString(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (!Array.isArray(content)) {
    return '';
  }
  return content
    .map((item) => {
      if (typeof item === 'string') {
        return item;
      }
      if (item !== null && typeof item === 'object' && (item as { type?: unknown }).type === 'text') {
        return typeof (item as { text?: unknown }).text === 'string' ? (item as { text: string }).text : '';
      }
      return '';
    })
    .join('');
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
    // Assistant tool_calls / role:'tool' messages ride `messages` verbatim —
    // no message transformation. toolChoice 'none' means "do not call tools",
    // so both keys stay off (a tools array without a usable choice is noise).
    ...(request.tools && request.toolChoice !== 'none' ? { tools: request.tools } : {}),
    ...(request.toolChoice !== undefined && request.toolChoice !== 'none'
      ? { tool_choice: request.toolChoice }
      : {}),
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
