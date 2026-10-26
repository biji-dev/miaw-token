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

export const COHERE_PROVIDER_ID = 'cohere';
export const COHERE_DEFAULT_BASE_URL = 'https://api.cohere.com/compatibility/v1';
// Curated to the post-2025-09-wave Command A family (the classic Generate
// API and every pre-Command-A model died in that deprecation wave):
// command-a-plus-05-2026 is the May 2026 MoE flagship (218B-total/25B-active,
// 128k ctx / 64k out), command-a-03-2025 the 256k generalist, and
// command-a-reasoning-08-2025 the think-first variant. Ids are
// docs.cohere.com-derived (checked 2026-10-26) — the authed /models listing
// could not be probed this round (no COHERE_API_KEY at curation time), so
// re-pin against the live listing when a key lands. Specialist siblings
// (vision/translate), the r7b small, the r/r-plus pair and every
// embed/rerank/parse/transcribe entry stay un-curated (chat connector only).
export const COHERE_CURATED_MODELS = [
  'command-a-plus-05-2026',
  'command-a-03-2025',
  'command-a-reasoning-08-2025'
];

type FetchLike = typeof fetch;

export interface CohereProviderOptions {
  /** OpenAI-compatible base URL override (defaults to https://api.cohere.com/compatibility/v1). */
  baseUrl?: string;
  fetch?: FetchLike;
  now?: () => number;
}

type CohereSseUsage = {
  prompt_tokens?: number;
  completion_tokens?: number;
};

interface CohereChunk {
  id?: string;
  model?: string;
  choices?: Array<{
    delta?: { content?: unknown; reasoning_content?: unknown; tool_calls?: unknown };
    finish_reason?: string | null;
  }>;
  usage?: CohereSseUsage | null;
}

export class CohereProvider implements ProviderAdapter {
  readonly id = COHERE_PROVIDER_ID;
  // Command A/A+ are agentic models and the Compatibility API documents
  // OpenAI-style tools (docs-derived 2026-10-26; tool round-trips still
  // need a live pass once a key lands).
  readonly supportsTools = true;
  private readonly baseUrl: string;
  private readonly fetchFn: FetchLike;
  private readonly now: () => number;

  constructor(options: CohereProviderOptions = {}) {
    this.baseUrl = (options.baseUrl ?? COHERE_DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.fetchFn = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
  }

  async chatCompletion(request: ProviderChatCompletionRequest): Promise<ProviderTextResult> {
    const credential = assertCohereCredential(request.credential);
    const response = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: createCohereHeaders(credential),
      body: JSON.stringify(createCohereChatBody(request, false))
    });

    if (!response.ok) {
      // Bad keys answer 401 with Cohere's {id, message} envelope — e.g.
      // {"id":"fe840fb4-…","message":"Incorrect API key provided:
      // ***********robe. You can find your API key at
      // https://dashboard.cohere.com/api-keys."} (live-pinned 2026-10-26,
      // identical on /models and /chat/completions) — surfaced verbatim, no
      // fallback.
      throw new Error(`Cohere request failed (${response.status}): ${await response.text()}`);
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
      // command-a-reasoning may answer with block-array content like
      // mistral's thinking models; normalized to the joined text parts so
      // string-typed consumers downstream never see a raw array.
      content: cohereContentToString(data.choices?.[0]?.message?.content),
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
    const credential = assertCohereCredential(request.credential);
    const response = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: createCohereHeaders(credential),
      body: JSON.stringify(createCohereChatBody(request, true))
    });

    const contentType = response.headers.get('content-type') ?? '';

    if (!response.ok) {
      throw new Error(`Cohere request failed (${response.status}): ${await response.text()}`);
    }

    if (!contentType.includes('text/event-stream')) {
      // Some errors arrive as a 200 JSON body instead of an SSE stream.
      throw new Error(`Cohere stream failed (${response.status}): ${await response.text()}`);
    }

    yield* this.parseCohereSse(response, request.providerModel);
  }

  async listModels(request: ProviderModelListRequest): Promise<string[]> {
    if (!request.credential) {
      return [];
    }

    const response = await this.fetchFn(`${this.baseUrl}/models`, {
      headers: createCohereHeaders(request.credential)
    });

    if (!response.ok) {
      throw new Error(`Cohere model list failed (${response.status}): ${await response.text()}`);
    }

    const data = (await response.json()) as { data?: Array<{ id?: unknown }> };
    return (data.data ?? [])
      .map((model) => model.id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
  }

  private async *parseCohereSse(
    response: Response,
    model: string
  ): AsyncIterable<ProviderStreamEvent> {
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    const created = Math.floor(this.now() / 1000);
    const responseId = `chatcmpl-${crypto.randomUUID()}`;
    const baseChunk = { id: responseId, object: 'chat.completion.chunk', created, model };

    let buffer = '';
    let lastUsage: CohereSseUsage | undefined;
    let sentRole = false;
    // Stream shape follows the OpenAI-compat SSE family (mistral/minimax
    // precedents): role frame → content deltas → usage on or before the
    // terminator → `data: [DONE]`. The exact chunk usage rides on is
    // unpinned until a live key pass; usage is captured wherever it appears
    // and the closing chunk is deferred to [DONE] / end of stream so it
    // lands either way, and a missing terminator still closes cleanly.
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

        let event: CohereChunk;
        try {
          event = JSON.parse(payload) as CohereChunk;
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

        // command-a-reasoning is the one curated id that may stream
        // reasoning; forwarded only when the surface exposes it.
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

export function createCohereHeaders(credential: ProviderCredential): Record<string, string> {
  return {
    authorization: `Bearer ${credential.value}`,
    'content-type': 'application/json'
  };
}

/**
 * Defensive normalization for block-array `message.content` (the mistral
 * thinking-model defect shape; command-a-reasoning is a plausible source on
 * this surface too). Joins the text parts — non-text blocks are dropped —
 * and passes plain strings through untouched.
 */
function cohereContentToString(content: unknown): string {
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

function createCohereChatBody(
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
    // OpenAI-compat convention: streams omit usage unless asked explicitly.
    ...(stream ? { stream_options: { include_usage: true } } : {})
  };
}

function assertCohereCredential(credential: ProviderCredential | undefined): ProviderCredential {
  if (credential?.type === 'api-key' && credential.value) {
    return credential;
  }

  throw new ProviderCredentialMissingError(
    'Cohere credentials are missing. Set COHERE_API_KEY to an API key from ' +
      'dashboard.cohere.com before using this provider ' +
      '(see docs/COHERE-GUIDE.md).'
  );
}
