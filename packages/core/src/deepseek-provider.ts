import { ProviderCredentialMissingError } from './errors.js';
import {
  createVendorAnthropicHeaders,
  deriveAnthropicBaseUrl,
  parseAnthropicSseStream,
  toProviderTextResult,
  VendorAnthropicMessageResponse
} from './anthropic-sse.js';
import { normalizeChatFinishReason, toProviderToolCalls } from './openai-chat-sse.js';
import type {
  ProviderAdapter,
  ProviderAnthropicMessageRequest,
  ProviderChatCompletionRequest,
  ProviderCredential,
  ProviderModelListRequest,
  ProviderStreamEvent,
  ProviderTextResult,
  ReasoningEffort
} from './types.js';

export const DEEPSEEK_PROVIDER_ID = 'deepseek';
export const DEEPSEEK_DEFAULT_BASE_URL = 'https://api.deepseek.com';
// Anthropic-compatible surface (live-verified 2026-10-05): native ids pass
// through (deepseek-flash / deepseek-v4-pro echoed verbatim), and claude-*
// names map upstream (claude-opus* → deepseek-v4-pro, claude-sonnet* /
// claude-haiku* → deepseek-flash) — the gateway always sends native ids.
export const DEEPSEEK_ANTHROPIC_BASE_URL = 'https://api.deepseek.com/anthropic';

/**
 * DeepSeek's native `effort` body field accepts low|high|max (documented
 * upstream default: high). One shared truth mapping the gateway's five-level
 * ladder; an absent reasoningEffort sends no `effort` field at all so the
 * upstream default stands.
 */
const DEEPSEEK_EFFORT_BY_REASONING_EFFORT: Record<ReasoningEffort, 'low' | 'high' | 'max'> = {
  minimal: 'low',
  low: 'low',
  medium: 'high',
  high: 'high',
  max: 'max'
};

type FetchLike = typeof fetch;

export interface DeepseekProviderOptions {
  /** OpenAI-compatible base URL override (defaults to https://api.deepseek.com). */
  baseUrl?: string;
  /** Anthropic-compatible base URL override (defaults to <baseUrl>/anthropic). */
  anthropicBaseUrl?: string;
  fetch?: FetchLike;
  now?: () => number;
}

type DeepseekSseUsage = {
  prompt_tokens?: number;
  completion_tokens?: number;
};

interface DeepseekChunk {
  id?: string;
  model?: string;
  choices?: Array<{
    delta?: { content?: unknown; reasoning_content?: unknown; tool_calls?: unknown };
    finish_reason?: string | null;
  }>;
  usage?: DeepseekSseUsage;
}

export class DeepseekProvider implements ProviderAdapter {
  readonly id = DEEPSEEK_PROVIDER_ID;
  // Tools ride both surfaces: /anthropic passes Anthropic tools/tool_choice
  // through verbatim; the chat body forwards OpenAI-shaped tools.
  readonly supportsTools = true;
  private readonly baseUrl: string;
  private readonly anthropicBaseUrl: string;
  private readonly fetchFn: FetchLike;
  private readonly now: () => number;

  constructor(options: DeepseekProviderOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEEPSEEK_DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.anthropicBaseUrl = (options.anthropicBaseUrl ?? deriveAnthropicBaseUrl(this.baseUrl)).replace(
      /\/+$/,
      ''
    );
    this.fetchFn = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
  }

  async chatCompletion(request: ProviderChatCompletionRequest): Promise<ProviderTextResult> {
    const credential = assertDeepseekCredential(request.credential);
    const response = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: createDeepseekHeaders(credential),
      body: JSON.stringify(createDeepseekChatBody(request, false))
    });

    if (!response.ok) {
      throw new Error(`DeepSeek request failed (${response.status}): ${await response.text()}`);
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
      toolCalls: toProviderToolCalls(data.choices?.[0]?.message?.tool_calls),
      finishReason: normalizeChatFinishReason(data.choices?.[0]?.finish_reason)
    };
  }

  /**
   * Native Anthropic path (zai-subscription pattern): POSTs to DeepSeek's
   * /anthropic surface, so /v1/messages requests skip the generic
   * messages→chatCompletion translation. The upstream also maps claude-*
   * names onto its models, but the gateway always sends native ids.
   */
  async messages(request: ProviderAnthropicMessageRequest): Promise<ProviderTextResult> {
    const credential = assertDeepseekCredential(request.credential);
    const response = await this.fetchFn(`${this.anthropicBaseUrl}/v1/messages`, {
      method: 'POST',
      headers: createVendorAnthropicHeaders(credential),
      body: JSON.stringify({
        model: request.providerModel,
        max_tokens: request.maxTokens,
        system: request.system,
        messages: request.messages,
        ...(request.tools ? { tools: request.tools } : {}),
        ...(request.toolChoice ? { tool_choice: request.toolChoice } : {})
      })
    });

    if (!response.ok) {
      throw new Error(`DeepSeek messages request failed (${response.status}): ${await response.text()}`);
    }

    return toProviderTextResult(
      (await response.json()) as VendorAnthropicMessageResponse,
      request.providerModel
    );
  }

  /**
   * Native streaming Anthropic path: passes DeepSeek's own SSE lifecycle
   * (message_start → thinking/text content blocks → message_stop) through
   * verbatim instead of synthesizing a buffered pseudo-stream.
   */
  async *streamMessages(
    request: ProviderAnthropicMessageRequest
  ): AsyncIterable<ProviderStreamEvent> {
    const credential = assertDeepseekCredential(request.credential);
    const response = await this.fetchFn(`${this.anthropicBaseUrl}/v1/messages`, {
      method: 'POST',
      headers: createVendorAnthropicHeaders(credential),
      body: JSON.stringify({
        model: request.providerModel,
        max_tokens: request.maxTokens,
        system: request.system,
        messages: request.messages,
        ...(request.tools ? { tools: request.tools } : {}),
        ...(request.toolChoice ? { tool_choice: request.toolChoice } : {}),
        stream: true
      })
    });

    const contentType = response.headers.get('content-type') ?? '';

    if (!response.ok) {
      throw new Error(`DeepSeek messages request failed (${response.status}): ${await response.text()}`);
    }

    if (!contentType.includes('text/event-stream')) {
      // Some errors arrive as a 200 JSON body instead of an SSE stream.
      throw new Error(`DeepSeek message stream failed (${response.status}): ${await response.text()}`);
    }

    yield* parseAnthropicSseStream(response);
  }

  async *streamChatCompletion(
    request: ProviderChatCompletionRequest
  ): AsyncIterable<ProviderStreamEvent> {
    const credential = assertDeepseekCredential(request.credential);
    const response = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: createDeepseekHeaders(credential),
      body: JSON.stringify(createDeepseekChatBody(request, true))
    });

    const contentType = response.headers.get('content-type') ?? '';

    if (!response.ok) {
      throw new Error(`DeepSeek request failed (${response.status}): ${await response.text()}`);
    }

    if (!contentType.includes('text/event-stream')) {
      // Some errors arrive as a 200 JSON body instead of an SSE stream.
      throw new Error(`DeepSeek stream failed (${response.status}): ${await response.text()}`);
    }

    yield* this.parseDeepseekSse(response, request.providerModel);
  }

  async listModels(request: ProviderModelListRequest): Promise<string[]> {
    if (!request.credential) {
      return [];
    }

    const response = await this.fetchFn(`${this.baseUrl}/models`, {
      headers: createDeepseekHeaders(request.credential)
    });

    if (!response.ok) {
      throw new Error(`DeepSeek model list failed (${response.status}): ${await response.text()}`);
    }

    const data = (await response.json()) as { data?: Array<{ id?: unknown }> };
    return (data.data ?? [])
      .map((model) => model.id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
  }

  private async *parseDeepseekSse(response: Response, model: string): AsyncIterable<ProviderStreamEvent> {
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    const created = Math.floor(this.now() / 1000);
    const responseId = `chatcmpl-${crypto.randomUUID()}`;
    const baseChunk = { id: responseId, object: 'chat.completion.chunk', created, model };

    let buffer = '';
    let lastUsage: DeepseekSseUsage | undefined;
    let sentRole = false;
    let finished = false;

    const chunk = (delta: Record<string, unknown>, finishReason: string | null = null, usage?: unknown) => ({
      type: 'chat.completion.chunk' as const,
      data: {
        ...baseChunk,
        choices: [{ index: 0, delta, finish_reason: finishReason }],
        ...(usage !== undefined ? { usage } : {})
      }
    });

    while (!finished) {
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
        if (!payload || payload === '[DONE]') {
          continue;
        }

        let event: DeepseekChunk;
        try {
          event = JSON.parse(payload) as DeepseekChunk;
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

        // Thinking models (deepseek-flash thinks by default) stream their
        // reasoning separately from the answer content.
        if (typeof delta?.reasoning_content === 'string' && delta.reasoning_content.length > 0) {
          yield chunk({ reasoning_content: delta.reasoning_content });
        }
        if (typeof delta?.content === 'string' && delta.content.length > 0) {
          yield chunk({ content: delta.content });
        }

        // Tool-call fragments pass through VERBATIM — no accumulating, no
        // reshaping; the /v1/messages translator upstream accumulates.
        if (delta?.tool_calls !== undefined) {
          yield chunk({ tool_calls: delta.tool_calls });
        }

        const normalizedFinish = normalizeChatFinishReason(choice?.finish_reason);
        if (normalizedFinish !== undefined) {
          finished = true;
          yield chunk(
            {},
            normalizedFinish,
            lastUsage
              ? {
                  prompt_tokens: lastUsage.prompt_tokens,
                  completion_tokens: lastUsage.completion_tokens
                }
              : undefined
          );
        }
      }
    }

    if (!finished) {
      // Stream ended without a finish_reason; close politely with what we have.
      yield chunk(
        {},
        'stop',
        lastUsage
          ? {
              prompt_tokens: lastUsage.prompt_tokens,
              completion_tokens: lastUsage.completion_tokens
            }
          : undefined
      );
    }
  }
}

export function createDeepseekHeaders(credential: ProviderCredential): Record<string, string> {
  return {
    authorization: `Bearer ${credential.value}`,
    'content-type': 'application/json'
  };
}

function createDeepseekChatBody(
  request: ProviderChatCompletionRequest,
  stream: boolean
): Record<string, unknown> {
  // tool_choice 'none' suppresses BOTH fields (the one-true-table: tools
  // omitted entirely; no tool_choice sent).
  const suppressTools = request.toolChoice === 'none';
  return {
    model: request.providerModel,
    messages: request.messages,
    temperature: request.temperature,
    max_tokens: request.maxTokens,
    // Omitted when reasoningEffort is absent — upstream defaults to high.
    ...(request.reasoningEffort
      ? { effort: DEEPSEEK_EFFORT_BY_REASONING_EFFORT[request.reasoningEffort] }
      : {}),
    ...(!suppressTools && request.tools ? { tools: request.tools } : {}),
    ...(request.toolChoice && !suppressTools ? { tool_choice: request.toolChoice } : {}),
    stream
  };
}

function assertDeepseekCredential(credential: ProviderCredential | undefined): ProviderCredential {
  if (credential?.type === 'api-key' && credential.value) {
    return credential;
  }

  throw new ProviderCredentialMissingError(
    'DeepSeek credentials are missing. Set DEEPSEEK_API_KEY to an API key from ' +
      'platform.deepseek.com before using this provider (see docs/DEEPSEEK-GUIDE.md).'
  );
}
