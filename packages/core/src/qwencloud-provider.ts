import { ProviderCredentialMissingError } from './errors.js';
import {
  anthropicMessagesToChatMessages,
  anthropicToolChoiceToOpenAi,
  anthropicToolsToOpenAiTools
} from './anthropic-chat-bridge.js';
import {
  parseAnthropicSseStream,
  toProviderTextResult,
  VendorAnthropicMessageResponse
} from './anthropic-sse.js';
import { normalizeChatFinishReason, toProviderToolCalls } from './openai-chat-sse.js';
import { openaiChunksToAnthropicEvents } from './openai-to-anthropic-stream.js';
import type {
  ChatMessage,
  ProviderAdapter,
  ProviderAnthropicMessageRequest,
  ProviderChatCompletionRequest,
  ProviderCredential,
  ProviderModelListRequest,
  ProviderStreamEvent,
  ProviderTextResult
} from './types.js';

export const QWENCLOUD_PROVIDER_ID = 'qwencloud';
export const QWENCLOUD_PAYG_BASE_URL = 'https://maas.qwencloudapi.com/compatible-mode/v1';
export const QWENCLOUD_TOKEN_PLAN_BASE_URL = 'https://token-plan.maas.qwencloudapi.com/compatible-mode/v1';
export const QWENCLOUD_ANTHROPIC_BASE_URL = 'https://maas.qwencloudapi.com/apps/anthropic';
const ANTHROPIC_VERSION = '2023-06-01';
/** Token Plan subscription keys are bound to their own serving host. */
const TOKEN_PLAN_KEY_PREFIX = 'sk-sp-';

type FetchLike = typeof fetch;

export interface QwencloudProviderOptions {
  /**
   * OpenAI-compatible base URL override. When unset, the base is picked per
   * key: sk-sp-… (Token Plan) hits token-plan.maas.qwencloudapi.com, other
   * keys hit maas.qwencloudapi.com — the two key types are not interchangeable.
   */
  openaiBaseUrl?: string;
  anthropicBaseUrl?: string;
  fetch?: FetchLike;
  now?: () => number;
}

type QwencloudSseUsage = {
  prompt_tokens?: number;
  completion_tokens?: number;
};

interface QwencloudChunk {
  id?: string;
  model?: string;
  choices?: Array<{
    delta?: { content?: unknown; reasoning_content?: unknown; tool_calls?: unknown };
    finish_reason?: string | null;
  }>;
  usage?: QwencloudSseUsage;
}

export class QwencloudProvider implements ProviderAdapter {
  readonly id = QWENCLOUD_PROVIDER_ID;
  // Tools ride both surfaces: /anthropic passes Anthropic tools/tool_choice
  // through verbatim; the chat body forwards OpenAI-shaped tools (the Token
  // Plan branches translate the full Anthropic tools request locally).
  readonly supportsTools = true;
  private readonly openaiBaseUrl: string | undefined;
  private readonly anthropicBaseUrl: string;
  private readonly anthropicBaseUrlExplicit: boolean;
  private readonly fetchFn: FetchLike;
  private readonly now: () => number;

  constructor(options: QwencloudProviderOptions = {}) {
    this.openaiBaseUrl = options.openaiBaseUrl?.replace(/\/+$/, '');
    this.anthropicBaseUrlExplicit = options.anthropicBaseUrl !== undefined;
    this.anthropicBaseUrl = (options.anthropicBaseUrl ?? QWENCLOUD_ANTHROPIC_BASE_URL).replace(/\/+$/, '');
    this.fetchFn = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
  }

  async chatCompletion(request: ProviderChatCompletionRequest): Promise<ProviderTextResult> {
    const credential = assertQwencloudCredential(request.credential);
    const response = await this.fetchFn(`${this.resolveOpenAIBaseUrl(credential)}/chat/completions`, {
      method: 'POST',
      headers: createQwencloudHeaders(credential),
      body: JSON.stringify(createQwencloudChatBody(request, false))
    });

    if (!response.ok) {
      throw new Error(`QwenCloud request failed (${response.status}): ${await response.text()}`);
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

  async *streamChatCompletion(
    request: ProviderChatCompletionRequest
  ): AsyncIterable<ProviderStreamEvent> {
    const credential = assertQwencloudCredential(request.credential);
    const response = await this.fetchFn(`${this.resolveOpenAIBaseUrl(credential)}/chat/completions`, {
      method: 'POST',
      headers: createQwencloudHeaders(credential),
      body: JSON.stringify(createQwencloudChatBody(request, true))
    });

    const contentType = response.headers.get('content-type') ?? '';

    if (!response.ok) {
      throw new Error(`QwenCloud request failed (${response.status}): ${await response.text()}`);
    }

    if (!contentType.includes('text/event-stream')) {
      // Some errors arrive as a 200 JSON body instead of an SSE stream.
      throw new Error(`QwenCloud stream failed (${response.status}): ${await response.text()}`);
    }

    yield* this.parseQwencloudSse(response, request.providerModel);
  }

  async messages(request: ProviderAnthropicMessageRequest): Promise<ProviderTextResult> {
    const credential = assertQwencloudCredential(request.credential);

    // The Anthropic-compatible endpoint lives on the PAYG host and rejects
    // Token Plan keys (verified live: 401 InvalidApiKey for sk-sp-…). Route
    // those through the OpenAI-compatible endpoint instead, translating the
    // FULL tools request via the shared helpers (history blocks →
    // role:'tool'/tool_calls, tools/tool_choice → OpenAI shape) — same
    // upstream model, protocol translated locally. An explicit
    // QWENCLOUD_ANTHROPIC_BASE_URL opts back into the native path.
    if (credential.value.startsWith(TOKEN_PLAN_KEY_PREFIX) && !this.anthropicBaseUrlExplicit) {
      const systemMessages: ChatMessage[] = request.system
        ? [{ role: 'system', content: systemPromptText(request.system) }]
        : [];
      return this.chatCompletion({
        model: request.model,
        providerModel: request.providerModel,
        credential,
        messages: [...systemMessages, ...anthropicMessagesToChatMessages(request.messages)],
        maxTokens: request.maxTokens,
        tools: anthropicToolsToOpenAiTools(request.tools),
        toolChoice: anthropicToolChoiceToOpenAi(request.toolChoice)
      });
    }

    const response = await this.fetchFn(`${this.anthropicBaseUrl}/v1/messages`, {
      method: 'POST',
      headers: {
        'x-api-key': credential.value,
        'anthropic-version': ANTHROPIC_VERSION,
        'content-type': 'application/json'
      },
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
      throw new Error(`QwenCloud messages request failed (${response.status}): ${await response.text()}`);
    }

    return toProviderTextResult(
      (await response.json()) as VendorAnthropicMessageResponse,
      request.providerModel
    );
  }

  async *streamMessages(
    request: ProviderAnthropicMessageRequest
  ): AsyncIterable<ProviderStreamEvent> {
    const credential = assertQwencloudCredential(request.credential);

    // Mirror of the messages() Token-Plan branch: the Anthropic-compatible
    // endpoint lives on the PAYG host and rejects sk-sp-… keys, so stream via
    // the OpenAI-compatible endpoint with the full tools request translated
    // by the shared helpers; openaiChunksToAnthropicEvents accumulates the
    // tool_call fragments into the Anthropic tool_use lifecycle locally.
    if (credential.value.startsWith(TOKEN_PLAN_KEY_PREFIX) && !this.anthropicBaseUrlExplicit) {
      const systemMessages: ChatMessage[] = request.system
        ? [{ role: 'system', content: systemPromptText(request.system) }]
        : [];
      yield* openaiChunksToAnthropicEvents(
        this.streamChatCompletion({
          model: request.model,
          providerModel: request.providerModel,
          credential,
          messages: [...systemMessages, ...anthropicMessagesToChatMessages(request.messages)],
          maxTokens: request.maxTokens,
          ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
          tools: anthropicToolsToOpenAiTools(request.tools),
          toolChoice: anthropicToolChoiceToOpenAi(request.toolChoice)
        })
      );
      return;
    }

    const response = await this.fetchFn(`${this.anthropicBaseUrl}/v1/messages`, {
      method: 'POST',
      headers: {
        'x-api-key': credential.value,
        'anthropic-version': ANTHROPIC_VERSION,
        'content-type': 'application/json'
      },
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

    if (!response.ok) {
      throw new Error(`QwenCloud messages request failed (${response.status}): ${await response.text()}`);
    }

    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType.includes('text/event-stream')) {
      // Some errors arrive as a 200 JSON body instead of an SSE stream.
      throw new Error(`QwenCloud message stream failed (${response.status}): ${await response.text()}`);
    }

    yield* parseAnthropicSseStream(response);
  }

  async listModels(request: ProviderModelListRequest): Promise<string[]> {
    if (!request.credential) {
      return [];
    }

    const response = await this.fetchFn(`${this.resolveOpenAIBaseUrl(request.credential)}/models`, {
      headers: createQwencloudHeaders(request.credential)
    });

    if (!response.ok) {
      throw new Error(`QwenCloud model list failed (${response.status}): ${await response.text()}`);
    }

    const data = (await response.json()) as { data?: Array<{ id?: unknown }> };
    return (data.data ?? [])
      .map((model) => model.id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
  }

  private resolveOpenAIBaseUrl(credential: ProviderCredential): string {
    if (this.openaiBaseUrl) {
      return this.openaiBaseUrl;
    }
    return credential.value.startsWith(TOKEN_PLAN_KEY_PREFIX)
      ? QWENCLOUD_TOKEN_PLAN_BASE_URL
      : QWENCLOUD_PAYG_BASE_URL;
  }

  private async *parseQwencloudSse(response: Response, model: string): AsyncIterable<ProviderStreamEvent> {
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    const created = Math.floor(this.now() / 1000);
    const responseId = `chatcmpl-${crypto.randomUUID()}`;
    const baseChunk = { id: responseId, object: 'chat.completion.chunk', created, model };

    let buffer = '';
    let lastUsage: QwencloudSseUsage | undefined;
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

        let event: QwencloudChunk;
        try {
          event = JSON.parse(payload) as QwencloudChunk;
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

export function createQwencloudHeaders(credential: ProviderCredential): Record<string, string> {
  return {
    authorization: `Bearer ${credential.value}`,
    'content-type': 'application/json'
  };
}

function createQwencloudChatBody(
  request: ProviderChatCompletionRequest,
  stream: boolean
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: request.providerModel,
    messages: request.messages,
    temperature: request.temperature,
    max_tokens: request.maxTokens,
    stream
  };

  // OpenAI-shaped tools ride verbatim; tool_choice 'none' suppresses BOTH
  // fields (the one-true-table: tools omitted entirely; no tool_choice sent).
  const suppressTools = request.toolChoice === 'none';
  if (!suppressTools && request.tools) {
    body.tools = request.tools;
  }
  if (request.toolChoice && !suppressTools) {
    body.tool_choice = request.toolChoice;
  }

  // Non-OpenAI parameters ride at the top level of the body. Thinking is a
  // Qwen3-family switch; other vendors on the platform reject the flag, so it
  // is only sent for qwen3 model ids.
  if (isQwenThinkingModel(request.providerModel)) {
    body.enable_thinking = true;
  }

  return body;
}

function isQwenThinkingModel(providerModel: string): boolean {
  return /^qwen3[\d.-]/i.test(providerModel);
}

function systemPromptText(system: NonNullable<ProviderAnthropicMessageRequest['system']>): string {
  if (typeof system === 'string') {
    return system;
  }
  return system
    .map((block) => block.text)
    .filter((text) => text.trim().length > 0)
    .join('\n\n');
}

function assertQwencloudCredential(credential: ProviderCredential | undefined): ProviderCredential {
  if (credential?.type === 'api-key' && credential.value) {
    return credential;
  }

  throw new ProviderCredentialMissingError(
    'QwenCloud credentials are missing. Set QWENCLOUD_API_KEY to an API key from ' +
      'home.qwencloud.com/api-keys before using this provider (see docs/QWENCLOUD-GUIDE.md).'
  );
}
