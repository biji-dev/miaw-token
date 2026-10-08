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

export const NIM_PROVIDER_ID = 'nim';
export const NIM_DEFAULT_BASE_URL = 'https://integrate.api.nvidia.com/v1';
// Curated to NVIDIA's Nemotron chat pair — LIVE /models verified 2026-10-04:
// the roadmap's `nvidia/nemotron-3-ultra` does not exist verbatim; the live
// flagship is `nvidia/nemotron-3-ultra-550b-a55b` (the 550B-A55B MoE with the
// size suffix, same id as OpenRouter's gateway). Second id is the newer-gen
// fast companion `nvidia/nemotron-3.5-lightning-30b-a3b`, chat-verified the
// same day. Chat echoes the requested id exactly, so the curated spellings
// are stable. The other ~78 catalog ids (guard models, embedders, the omni
// reasoning nano, legacy llama-nemotron generations) stay un-curated.
export const NVIDIA_CURATED_MODELS = [
  'nvidia/nemotron-3-ultra-550b-a55b',
  'nvidia/nemotron-3.5-lightning-30b-a3b'
];

type FetchLike = typeof fetch;

export interface NimProviderOptions {
  /** OpenAI-compatible base URL override (defaults to https://integrate.api.nvidia.com/v1). */
  baseUrl?: string;
  fetch?: FetchLike;
  now?: () => number;
}

type NimSseUsage = {
  prompt_tokens?: number;
  completion_tokens?: number;
};

interface NimChunk {
  id?: string;
  model?: string;
  choices?: Array<{
    delta?: { content?: unknown; reasoning_content?: unknown; tool_calls?: unknown };
    finish_reason?: string | null;
  }>;
  usage?: NimSseUsage | null;
}

export class NimProvider implements ProviderAdapter {
  readonly id = NIM_PROVIDER_ID;
  readonly supportsTools = true;
  private readonly baseUrl: string;
  private readonly fetchFn: FetchLike;
  private readonly now: () => number;

  constructor(options: NimProviderOptions = {}) {
    this.baseUrl = (options.baseUrl ?? NIM_DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.fetchFn = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
  }

  async chatCompletion(request: ProviderChatCompletionRequest): Promise<ProviderTextResult> {
    const credential = assertNimCredential(request.credential);
    const response = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: createNimHeaders(credential),
      body: JSON.stringify(createNimChatBody(request, false))
    });

    if (!response.ok) {
      // Bad keys answer 403 {"status":403,"title":"Forbidden","detail":
      // "Authorization failed"} (problem+json envelope, live-verified
      // 2026-10-04); unknown ids answer 404 with a plain-text
      // "404 page not found" — both surfaced verbatim, no fallback.
      throw new Error(`Nim request failed (${response.status}): ${await response.text()}`);
    }

    const data = (await response.json()) as {
      id?: string;
      model?: string;
      choices?: Array<{
        message?: { content?: string; tool_calls?: unknown };
        finish_reason?: string | null;
      }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };

    return {
      id: data.id ?? `chatcmpl_${crypto.randomUUID()}`,
      model: data.model ?? request.providerModel,
      content: data.choices?.[0]?.message?.content ?? '',
      usage: {
        inputTokens: data.usage?.prompt_tokens,
        outputTokens: data.usage?.completion_tokens
      },
      // Not probed this round — treated as documented OpenAI-style
      // (tools / tool_choice / delta.tool_calls / finish_reason:'tool_calls').
      // The shared helper tolerates the known vendor quirks and returns
      // undefined when the array is absent/incomplete.
      toolCalls: toProviderToolCalls(data.choices?.[0]?.message?.tool_calls),
      finishReason: normalizeChatFinishReason(data.choices?.[0]?.finish_reason)
    };
  }

  async *streamChatCompletion(
    request: ProviderChatCompletionRequest
  ): AsyncIterable<ProviderStreamEvent> {
    const credential = assertNimCredential(request.credential);
    const response = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: createNimHeaders(credential),
      body: JSON.stringify(createNimChatBody(request, true))
    });

    const contentType = response.headers.get('content-type') ?? '';

    if (!response.ok) {
      throw new Error(`Nim request failed (${response.status}): ${await response.text()}`);
    }

    if (!contentType.includes('text/event-stream')) {
      // Errors arrive as application/problem+json, never as an SSE stream.
      throw new Error(`Nim stream failed (${response.status}): ${await response.text()}`);
    }

    yield* this.parseNimSse(response, request.providerModel);
  }

  async listModels(request: ProviderModelListRequest): Promise<string[]> {
    if (!request.credential) {
      return [];
    }

    const response = await this.fetchFn(`${this.baseUrl}/models`, {
      headers: createNimHeaders(request.credential)
    });

    if (!response.ok) {
      throw new Error(`Nim model list failed (${response.status}): ${await response.text()}`);
    }

    const data = (await response.json()) as { data?: Array<{ id?: unknown }> };
    return (data.data ?? [])
      .map((model) => model.id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
  }

  private async *parseNimSse(
    response: Response,
    model: string
  ): AsyncIterable<ProviderStreamEvent> {
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    const created = Math.floor(this.now() / 1000);
    const responseId = `chatcmpl-${crypto.randomUUID()}`;
    const baseChunk = { id: responseId, object: 'chat.completion.chunk', created, model };

    let buffer = '';
    let lastUsage: NimSseUsage | undefined;
    let sentRole = false;
    // Live shape (2026-10-04): the role frame rides the first reasoning delta
    // ({"role":"assistant","reasoning_content":"…"}), reasoning streams as
    // reasoning_content deltas, then content deltas → finish chunk with an
    // empty delta → trailing choices-empty usage chunk → `data: [DONE]`.
    // Usage only arrives when stream_options.include_usage is requested.
    // The closing chunk is deferred to [DONE] / end of stream so usage lands
    // either way; an inline copy on the finish chunk (mistral's shape) also
    // works because the last usage seen wins.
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

        let event: NimChunk;
        try {
          event = JSON.parse(payload) as NimChunk;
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

        // Nemotron reasoning is ON by default and streams as
        // reasoning_content deltas; reasoningEffort 'minimal' disables it
        // upstream via chat_template_kwargs {"thinking": false} — see the
        // effort mapping in createNimChatBody.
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

export function createNimHeaders(credential: ProviderCredential): Record<string, string> {
  return {
    authorization: `Bearer ${credential.value}`,
    'content-type': 'application/json'
  };
}

function createNimChatBody(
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
    // Nemotron reasoning is ON by default upstream. `reasoningEffort:
    // 'minimal'` is the only level that maps to the live-verified
    // thinking-off toggle (chat_template_kwargs {"thinking": false}, ~2.5x
    // faster); every other level (low/medium/high/max) — and an absent
    // field — omits the key entirely, preserving default thinking-on.
    ...(request.reasoningEffort === 'minimal'
      ? { chat_template_kwargs: { thinking: false } }
      : {}),
    // Live-verified 2026-10-04: NIM streams omit the usage chunk entirely
    // unless stream_options.include_usage is requested; when requested it
    // rides the trailing choices-empty chunk before [DONE].
    ...(stream ? { stream_options: { include_usage: true } } : {})
  };
}

function assertNimCredential(credential: ProviderCredential | undefined): ProviderCredential {
  if (credential?.type === 'api-key' && credential.value) {
    return credential;
  }

  throw new ProviderCredentialMissingError(
    'Nim credentials are missing. Set NVIDIA_API_KEY to an API key from ' +
      'build.nvidia.com (NIM) before using this provider ' +
      '(see docs/NIM-GUIDE.md).'
  );
}
