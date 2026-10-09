import { normalizeChatFinishReason, toProviderToolCalls } from './openai-chat-sse.js';
import { InvalidRequestError, ProviderCredentialMissingError } from './errors.js';
import type {
  OpenAIImagesResponse,
  ProviderAdapter,
  ProviderChatCompletionRequest,
  ProviderCredential,
  ProviderImageGenerationRequest,
  ProviderKeyStatus,
  ProviderModelListRequest,
  ProviderStreamEvent,
  ProviderTextResult
} from './types.js';

export const OPENROUTER_PROVIDER_ID = 'openrouter';
export const OPENROUTER_DEFAULT_BASE_URL = 'https://openrouter.ai/api/v1';

/** Attribution sent with every request so OpenRouter attributes usage to the app. */
export const OPENROUTER_HTTP_REFERER = 'https://github.com/mdedirudianto/miaw-token';
export const OPENROUTER_X_TITLE = 'miaw-token';

type FetchLike = typeof fetch;

export interface OpenrouterProviderOptions {
  /** OpenAI-compatible base URL override (defaults to https://openrouter.ai/api/v1). */
  baseUrl?: string;
  fetch?: FetchLike;
  now?: () => number;
}

type OpenrouterSseUsage = {
  prompt_tokens?: number;
  completion_tokens?: number;
};

type OpenrouterSseError = {
  code?: string | number;
  message?: unknown;
};

interface OpenrouterChunk {
  id?: string;
  model?: string;
  error?: OpenrouterSseError;
  choices?: Array<{
    delta?: { content?: unknown; reasoning_content?: unknown; tool_calls?: unknown };
    finish_reason?: string | null;
  }>;
  usage?: OpenrouterSseUsage | null;
}

export class OpenrouterProvider implements ProviderAdapter {
  readonly id = OPENROUTER_PROVIDER_ID;
  readonly supportsTools = true;
  private readonly baseUrl: string;
  private readonly fetchFn: FetchLike;
  private readonly now: () => number;

  constructor(options: OpenrouterProviderOptions = {}) {
    this.baseUrl = (options.baseUrl ?? OPENROUTER_DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.fetchFn = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
  }

  async chatCompletion(request: ProviderChatCompletionRequest): Promise<ProviderTextResult> {
    const credential = assertOpenrouterCredential(request.credential);
    const response = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: createOpenrouterHeaders(credential),
      body: JSON.stringify(createOpenrouterChatBody(request, false))
    });

    if (!response.ok) {
      throw new Error(`OpenRouter request failed (${response.status}): ${await response.text()}`);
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
    const credential = assertOpenrouterCredential(request.credential);
    const response = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: createOpenrouterHeaders(credential),
      body: JSON.stringify(createOpenrouterChatBody(request, true))
    });

    const contentType = response.headers.get('content-type') ?? '';

    if (!response.ok) {
      throw new Error(`OpenRouter request failed (${response.status}): ${await response.text()}`);
    }

    if (!contentType.includes('text/event-stream')) {
      // Some errors arrive as a 200 JSON body instead of an SSE stream.
      throw new Error(`OpenRouter stream failed (${response.status}): ${await response.text()}`);
    }

    yield* this.parseOpenrouterSse(response, request.providerModel);
  }

  async listModels(request: ProviderModelListRequest): Promise<string[]> {
    if (!request.credential) {
      return [];
    }

    const response = await this.fetchFn(`${this.baseUrl}/models`, {
      headers: createOpenrouterHeaders(request.credential)
    });

    if (!response.ok) {
      throw new Error(`OpenRouter model list failed (${response.status}): ${await response.text()}`);
    }

    const data = (await response.json()) as { data?: Array<{ id?: unknown }> };
    return (data.data ?? [])
      .map((model) => model.id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
  }

  async keyStatus(request: ProviderModelListRequest): Promise<ProviderKeyStatus> {
    const credential = assertOpenrouterCredential(request.credential);
    const response = await this.fetchFn(`${this.baseUrl}/key`, {
      headers: createOpenrouterHeaders(credential)
    });

    if (!response.ok) {
      throw new Error(`OpenRouter key status failed (${response.status}): ${await response.text()}`);
    }

    const data = (await response.json()) as {
      data?: {
        label?: string;
        usage?: number;
        limit?: number | null;
        is_free_tier?: boolean;
      };
    };

    return {
      label: data.data?.label,
      usage: data.data?.usage ?? 0,
      limit: data.data?.limit ?? undefined,
      isFreeTier: data.data?.is_free_tier
    };
  }

  async imageGeneration(request: ProviderImageGenerationRequest): Promise<OpenAIImagesResponse> {
    const credential = assertOpenrouterCredential(request.credential);

    if (request.responseFormat === 'url') {
      throw new InvalidRequestError(
        'OpenRouter image generation returns b64_json only — response_format "url" is not supported (see docs/OPENROUTER-GUIDE.md).'
      );
    }

    const response = await this.fetchFn(`${this.baseUrl}/images`, {
      method: 'POST',
      headers: createOpenrouterHeaders(credential),
      body: JSON.stringify({
        model: request.providerModel,
        prompt: request.prompt,
        ...(request.n ? { n: request.n } : {}),
        ...(request.size ? { size: request.size } : {}),
        ...(request.quality ? { quality: request.quality } : {}),
        ...(request.outputFormat ? { output_format: request.outputFormat } : {}),
        // Privacy default, same as chat (live-verified tolerated on /images).
        provider: { data_collection: 'deny' }
      })
    });

    if (!response.ok) {
      throw new Error(`OpenRouter image generation failed (${response.status}): ${await response.text()}`);
    }

    const data = (await response.json()) as {
      data?: Array<{ b64_json?: string; revised_prompt?: string }>;
    };

    return {
      created: Math.floor(this.now() / 1000),
      data: (data.data ?? []).map((image) => ({
        b64_json: image.b64_json,
        ...(image.revised_prompt !== undefined ? { revised_prompt: image.revised_prompt } : {})
      }))
    };
  }

  private async *parseOpenrouterSse(
    response: Response,
    model: string
  ): AsyncIterable<ProviderStreamEvent> {
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    const created = Math.floor(this.now() / 1000);
    const responseId = `chatcmpl-${crypto.randomUUID()}`;
    const baseChunk = { id: responseId, object: 'chat.completion.chunk', created, model };

    let buffer = '';
    let lastUsage: OpenrouterSseUsage | undefined;
    let sentRole = false;
    // OpenRouter sends usage on a trailing content-free chunk AFTER the
    // finish_reason chunk (just before [DONE]), so the closing chunk is
    // deferred until [DONE] / end of stream.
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

    const streamError = (error: OpenrouterSseError | undefined): Error => {
      const message =
        typeof error?.message === 'string' && error.message.length > 0
          ? error.message
          : error?.code !== undefined
            ? `upstream error code ${error.code}`
            : 'upstream failed mid-stream (finish_reason: error)';
      return new Error(`OpenRouter stream error: ${message}`);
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
        const trimmed = line.trim();
        // Keep-alive comments (": OPENROUTER PROCESSING") are not SSE data.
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

        let event: OpenrouterChunk;
        try {
          event = JSON.parse(payload) as OpenrouterChunk;
        } catch {
          continue;
        }

        // Mid-stream upstream failures arrive as an SSE chunk with a
        // top-level error object and finish_reason "error" — it can be the
        // first and only event. Surface it instead of hanging or emitting it.
        if (event.error) {
          throw streamError(event.error);
        }

        if (event.usage) {
          lastUsage = event.usage;
        }

        const choice = event.choices?.[0];
        const delta = choice?.delta;
        if (!delta && !choice?.finish_reason) {
          continue;
        }

        if (choice?.finish_reason === 'error') {
          throw streamError(undefined);
        }

        if (!sentRole) {
          sentRole = true;
          yield chunk({ role: 'assistant', content: '' });
        }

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

export function createOpenrouterHeaders(credential: ProviderCredential): Record<string, string> {
  return {
    authorization: `Bearer ${credential.value}`,
    'content-type': 'application/json',
    'http-referer': OPENROUTER_HTTP_REFERER,
    'x-title': OPENROUTER_X_TITLE
  };
}

function createOpenrouterChatBody(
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
    // Privacy default is IMMUTABLE: client routing prefs merge in, but the
    // deny literal stays last so a request-level data_collection can never win.
    provider: { ...(request.providerOptions ?? {}), data_collection: 'deny' }
  };
}

function assertOpenrouterCredential(credential: ProviderCredential | undefined): ProviderCredential {
  if (credential?.type === 'api-key' && credential.value) {
    return credential;
  }

  throw new ProviderCredentialMissingError(
    'OpenRouter credentials are missing. Set OPENROUTER_API_KEY to an API key from ' +
      'openrouter.ai/keys before using this provider (see docs/OPENROUTER-GUIDE.md).'
  );
}
