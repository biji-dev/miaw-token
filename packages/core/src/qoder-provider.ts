import { ProviderCredentialMissingError } from './errors.js';
import { normalizeChatFinishReason, parseOpenAiChatSse, toProviderToolCalls } from './openai-chat-sse.js';
import type {
  ProviderAdapter,
  ProviderChatCompletionRequest,
  ProviderCredential,
  ProviderModelListRequest,
  ProviderStreamEvent,
  ProviderTextResult
} from './types.js';

export const QODER_PROVIDER_ID = 'qoder';
/**
 * Qoder's official Forward API — OpenAI-shaped chat completions that take a
 * Personal Access Token (PAT, `pt-…` from qoder.com/account/integrations) as
 * a plain Bearer and draw subscription-plan credits. OmniRoute ≥v3.8.2 ships
 * the same base (community-verified); the China twin would ride
 * QODER_BASE_URL.
 */
export const QODER_DEFAULT_BASE_URL = 'https://api.qoder.com/v1';
/**
 * Qoder's model vocabulary is tier-keyed (the Cloud Agents docs' own example
 * is `model: "ultimate"`; the global tier keys auto/ultimate/performance/
 * efficient are confirmed by the pi-provider reference — the `lite` MODEL
 * tier was removed per Qoder's release notes). These statics ship
 * hermetic-first: the live /models probe widens or corrects the set the
 * moment a PAT lands (roadmap Part B §13).
 */
export const QODER_CURATED_MODELS = ['auto', 'ultimate', 'performance', 'efficient'];

type FetchLike = typeof fetch;

export interface QoderProviderOptions {
  /** OpenAI-compatible base URL override (defaults to https://api.qoder.com/v1). */
  baseUrl?: string;
  fetch?: FetchLike;
  now?: () => number;
}

export class QoderProvider implements ProviderAdapter {
  readonly id = QODER_PROVIDER_ID;
  // The Forward API's tool support is unprobed (live-pending); the gateway
  // answers tools requests with an honest 400 until a verified round flips
  // this — the IDE client protocol (qoder-web, round Q2) is the surface the
  // references show carrying tools.
  readonly supportsTools = false;
  private readonly baseUrl: string;
  private readonly fetchFn: FetchLike;
  private readonly now: () => number;

  constructor(options: QoderProviderOptions = {}) {
    this.baseUrl = (options.baseUrl ?? QODER_DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.fetchFn = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
  }

  async chatCompletion(request: ProviderChatCompletionRequest): Promise<ProviderTextResult> {
    const credential = assertQoderCredential(request.credential);
    const response = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: createQoderHeaders(credential),
      body: JSON.stringify(createQoderChatBody(request, false))
    });

    if (!response.ok) {
      throw new Error(`Qoder request failed (${response.status}): ${await response.text()}`);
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
    const credential = assertQoderCredential(request.credential);
    const response = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: createQoderHeaders(credential),
      body: JSON.stringify(createQoderChatBody(request, true))
    });

    const contentType = response.headers.get('content-type') ?? '';

    if (!response.ok) {
      throw new Error(`Qoder request failed (${response.status}): ${await response.text()}`);
    }

    if (!contentType.includes('text/event-stream')) {
      // Some gateways answer errors as a 200 JSON body instead of a stream.
      throw new Error(`Qoder stream failed (${response.status}): ${await response.text()}`);
    }

    yield* parseOpenAiChatSse(response, request.providerModel, { now: this.now });
  }

  async listModels(request: ProviderModelListRequest): Promise<string[]> {
    if (!request.credential) {
      return [];
    }

    const response = await this.fetchFn(`${this.baseUrl}/models`, {
      headers: createQoderHeaders(request.credential)
    });

    if (!response.ok) {
      throw new Error(`Qoder model list failed (${response.status}): ${await response.text()}`);
    }

    const data = (await response.json()) as { data?: Array<{ id?: unknown }> };
    return (data.data ?? [])
      .map((model) => model.id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
  }
}

export function createQoderHeaders(credential: ProviderCredential): Record<string, string> {
  return {
    authorization: `Bearer ${credential.value}`,
    'content-type': 'application/json'
  };
}

function createQoderChatBody(
  request: ProviderChatCompletionRequest,
  stream: boolean
): Record<string, unknown> {
  return {
    model: request.providerModel,
    messages: request.messages,
    temperature: request.temperature,
    max_tokens: request.maxTokens,
    stream,
    // Streaming usage is requested from the first call (kimi/grok
    // precedent); the shared parser tolerates hosts that ignore it.
    ...(stream ? { stream_options: { include_usage: true } } : {})
  };
}

function assertQoderCredential(credential: ProviderCredential | undefined): ProviderCredential {
  if (credential?.type === 'api-key' && credential.value) {
    return credential;
  }

  throw new ProviderCredentialMissingError(
    'Qoder credentials are missing. Set QODER_API_KEY to a Personal Access Token ' +
      '(pt-…) from qoder.com/account/integrations before using this provider ' +
      '(see docs/QODER-GUIDE.md).'
  );
}
