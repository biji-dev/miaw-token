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

export const KIMI_PROVIDER_ID = 'kimi';
export const KIMI_DEFAULT_BASE_URL = 'https://api.moonshot.ai/v1';
// Anthropic-compatible surface (live-verified 2026-10-05): native ids pass
// through (kimi-k2.7-code / kimi-k3 echoed verbatim); the CN twin derives
// from the OpenAI-style base (api.moonshot.cn/v1 → api.moonshot.cn/anthropic).
// Upstream also accepts SOME claude-* names (dated claude-3-5-* and
// claude-opus-4 echo the requested name; claude-sonnet-4 answers 404) — the
// community-verified mapping is documented, not used by the gateway.
export const KIMI_ANTHROPIC_BASE_URL = 'https://api.moonshot.ai/anthropic';
// Curated to Moonshot's current kimi chat ids; the dynamic /models sync is
// allowlisted to these because the live catalog also lists the previous-gen
// kimi-k2.6 (verified 2026-10-01), and legacy/un-curated ids stay out.
// 2026-11-04 (M4 sweep): kimi-k3.1-pro joined the 5-id catalog and is
// curated beside kimi-k3 (chat pin green; thinking model — see the models.ts
// static note).
export const KIMI_CURATED_MODELS = [
  'kimi-k3',
  'kimi-k3.1-pro',
  'kimi-k2.7-code',
  'kimi-k2.7-code-highspeed'
];

// Kimi's effort ladder (documented low|high|max on kimi-k3) collapses the
// gateway's five-level reasoningEffort. kimi-k3 is thinking-only with an
// upstream default of max, so `effort` is sent ONLY on kimi-k3* ids; the
// kimi-k2.7 line does not think and must not receive the field, and requests
// without a reasoningEffort keep the upstream default by omitting it entirely.
// The kimi-k3* prefix match also covers kimi-k3.1-pro (live 2026-11-04:
// effort:low accepted, 200 exact reply).
const KIMI_EFFORT_BY_REASONING_EFFORT: Record<ReasoningEffort, 'low' | 'high' | 'max'> = {
  minimal: 'low',
  low: 'low',
  medium: 'high',
  high: 'high',
  max: 'max'
};

type FetchLike = typeof fetch;

export interface KimiProviderOptions {
  /** OpenAI-compatible base URL override (defaults to https://api.moonshot.ai/v1). */
  baseUrl?: string;
  /** Anthropic-compatible base URL override (defaults to <baseUrl>/anthropic). */
  anthropicBaseUrl?: string;
  fetch?: FetchLike;
  now?: () => number;
}

type KimiSseUsage = {
  prompt_tokens?: number;
  completion_tokens?: number;
};

interface KimiChunk {
  id?: string;
  model?: string;
  choices?: Array<{
    delta?: { content?: unknown; reasoning_content?: unknown; tool_calls?: unknown };
    finish_reason?: string | null;
  }>;
  usage?: KimiSseUsage | null;
}

export class KimiProvider implements ProviderAdapter {
  readonly id = KIMI_PROVIDER_ID;
  // Tools ride both surfaces: /anthropic passes Anthropic tools/tool_choice
  // through verbatim; the chat body forwards OpenAI-shaped tools.
  readonly supportsTools = true;
  private readonly baseUrl: string;
  private readonly anthropicBaseUrl: string;
  private readonly fetchFn: FetchLike;
  private readonly now: () => number;

  constructor(options: KimiProviderOptions = {}) {
    this.baseUrl = (options.baseUrl ?? KIMI_DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.anthropicBaseUrl = (options.anthropicBaseUrl ?? deriveAnthropicBaseUrl(this.baseUrl)).replace(
      /\/+$/,
      ''
    );
    this.fetchFn = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
  }

  async chatCompletion(request: ProviderChatCompletionRequest): Promise<ProviderTextResult> {
    const credential = assertKimiCredential(request.credential);
    const response = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: createKimiHeaders(credential),
      body: JSON.stringify(createKimiChatBody(request, false))
    });

    if (!response.ok) {
      throw new Error(`Kimi request failed (${response.status}): ${await response.text()}`);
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
   * Native Anthropic path (zai-subscription pattern): POSTs to Moonshot's
   * /anthropic surface, so /v1/messages requests skip the generic
   * messages→chatCompletion translation. Native ids pass through; some
   * claude-* names are also accepted upstream (documented, not sent).
   */
  async messages(request: ProviderAnthropicMessageRequest): Promise<ProviderTextResult> {
    const credential = assertKimiCredential(request.credential);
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
      throw new Error(`Kimi messages request failed (${response.status}): ${await response.text()}`);
    }

    return toProviderTextResult(
      (await response.json()) as VendorAnthropicMessageResponse,
      request.providerModel
    );
  }

  /**
   * Native streaming Anthropic path: passes Moonshot's own SSE lifecycle
   * (message_start → thinking/text content blocks → message_stop) through
   * verbatim instead of synthesizing a buffered pseudo-stream.
   */
  async *streamMessages(
    request: ProviderAnthropicMessageRequest
  ): AsyncIterable<ProviderStreamEvent> {
    const credential = assertKimiCredential(request.credential);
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
      throw new Error(`Kimi messages request failed (${response.status}): ${await response.text()}`);
    }

    if (!contentType.includes('text/event-stream')) {
      // Some errors arrive as a 200 JSON body instead of an SSE stream.
      throw new Error(`Kimi message stream failed (${response.status}): ${await response.text()}`);
    }

    yield* parseAnthropicSseStream(response);
  }

  async *streamChatCompletion(
    request: ProviderChatCompletionRequest
  ): AsyncIterable<ProviderStreamEvent> {
    const credential = assertKimiCredential(request.credential);
    const response = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: createKimiHeaders(credential),
      body: JSON.stringify(createKimiChatBody(request, true))
    });

    const contentType = response.headers.get('content-type') ?? '';

    if (!response.ok) {
      throw new Error(`Kimi request failed (${response.status}): ${await response.text()}`);
    }

    if (!contentType.includes('text/event-stream')) {
      // Some errors arrive as a 200 JSON body instead of an SSE stream.
      throw new Error(`Kimi stream failed (${response.status}): ${await response.text()}`);
    }

    yield* this.parseKimiSse(response, request.providerModel);
  }

  async listModels(request: ProviderModelListRequest): Promise<string[]> {
    if (!request.credential) {
      return [];
    }

    const response = await this.fetchFn(`${this.baseUrl}/models`, {
      headers: createKimiHeaders(request.credential)
    });

    if (!response.ok) {
      throw new Error(`Kimi model list failed (${response.status}): ${await response.text()}`);
    }

    const data = (await response.json()) as { data?: Array<{ id?: unknown }> };
    return (data.data ?? [])
      .map((model) => model.id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
  }

  private async *parseKimiSse(response: Response, model: string): AsyncIterable<ProviderStreamEvent> {
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    const created = Math.floor(this.now() / 1000);
    const responseId = `chatcmpl-${crypto.randomUUID()}`;
    const baseChunk = { id: responseId, object: 'chat.completion.chunk', created, model };

    let buffer = '';
    let lastUsage: KimiSseUsage | undefined;
    let sentRole = false;
    // Moonshot's OpenAI-compatible stream omits usage unless asked explicitly;
    // with stream_options.include_usage requested, usage rides a trailing
    // choices-empty chunk AFTER the finish_reason chunk (just before [DONE]),
    // so the closing chunk is deferred until [DONE] / end of stream.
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

        let event: KimiChunk;
        try {
          event = JSON.parse(payload) as KimiChunk;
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

        // Reasoning models stream their thinking separately from the answer
        // content; forward the deltas when Moonshot exposes them.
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
          finishReason = normalizedFinish;
        }
      }
    }

    yield closingChunk();
  }
}

export function createKimiHeaders(credential: ProviderCredential): Record<string, string> {
  return {
    authorization: `Bearer ${credential.value}`,
    'content-type': 'application/json'
  };
}

function createKimiChatBody(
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
    stream,
    // Moonshot follows OpenAI's convention: streams omit usage unless asked
    // explicitly; when requested it rides a trailing choices-empty chunk.
    ...(stream ? { stream_options: { include_usage: true } } : {}),
    // effort is a kimi-k3 (thinking-only) knob: omitted for non-k3 ids and
    // when the request carries no reasoningEffort (upstream default max).
    ...(request.reasoningEffort && request.providerModel.startsWith('kimi-k3')
      ? { effort: KIMI_EFFORT_BY_REASONING_EFFORT[request.reasoningEffort] }
      : {}),
    ...(!suppressTools && request.tools ? { tools: request.tools } : {}),
    ...(request.toolChoice && !suppressTools ? { tool_choice: request.toolChoice } : {})
  };
}

function assertKimiCredential(credential: ProviderCredential | undefined): ProviderCredential {
  if (credential?.type === 'api-key' && credential.value) {
    return credential;
  }

  throw new ProviderCredentialMissingError(
    'Kimi credentials are missing. Set KIMI_API_KEY to an API key from ' +
      'platform.kimi.ai before using this provider (see docs/KIMI-GUIDE.md).'
  );
}
