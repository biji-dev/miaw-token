import { normalizeChatFinishReason, toProviderToolCalls } from './openai-chat-sse.js';
import { InvalidRequestError, ProviderCredentialMissingError } from './errors.js';
import type {
  OpenAIImageData,
  OpenAIImagesResponse,
  ProviderAdapter,
  ProviderChatCompletionRequest,
  ProviderCredential,
  ProviderImageGenerationRequest,
  ProviderModelListRequest,
  ProviderStreamEvent,
  ProviderTextResult
} from './types.js';

export const HUNYUAN_PROVIDER_ID = 'hunyuan';
// International TokenHub gateway (tencentcloud.com accounts) — the surface
// this connector targets by default. CN-account surfaces exist too: the CN
// Hunyuan console (https://api.hunyuan.cloud.tencent.com/v1) and the CN
// TokenHub gateway (https://tokenhub.tencentmaas.com/v1), both reachable
// via HUNYUAN_BASE_URL.
export const HUNYUAN_DEFAULT_BASE_URL = 'https://tokenhub-intl.tencentcloudmaas.com/v1';
// Curated to Tencent's current Hunyuan chat ids per the TokenHub 混元调用指南
// (cloud.tencent.com/document/product/1823/132252); the dynamic /models sync
// is allowlisted to these so translation-only (hy-mt2-*) and roleplay
// (hy-role / hunyuan-role-*) ids never route as chat models.
export const HUNYUAN_CURATED_MODELS = ['hy4-preview', 'hy3', 'hy3-preview'];

// hy-image-v3's documented size rules (intl docs product 1300/83708, fetched
// 2026-10-10): each side 512–2048, total pixels capped at a 1024×1024 area.
// The 37-pixel-preset menu is the MODEL's choice when no size is sent — the
// gateway passes explicit legal sizes through verbatim (no snapping).
export const HUNYUAN_IMAGE_SIZE_MIN = 512;
export const HUNYUAN_IMAGE_SIZE_MAX = 2048;
export const HUNYUAN_IMAGE_MAX_PIXELS = 1024 * 1024;
// The /wand/ image path rides the same TokenHub base as chat (…/v1) — CN
// HUNYUAN_BASE_URL overrides move both surfaces together.
export const HUNYUAN_IMAGE_GENERATION_PATH = '/wand/hunyuan-image/v3-generation';

type FetchLike = typeof fetch;

export interface HunyuanProviderOptions {
  /** OpenAI-compatible base URL override (defaults to the international TokenHub gateway, https://tokenhub-intl.tencentcloudmaas.com/v1). */
  baseUrl?: string;
  fetch?: FetchLike;
  now?: () => number;
}

type HunyuanSseUsage = {
  prompt_tokens?: number;
  completion_tokens?: number;
};

interface HunyuanChunk {
  id?: string;
  model?: string;
  choices?: Array<{
    delta?: { content?: unknown; reasoning_content?: unknown; tool_calls?: unknown };
    finish_reason?: string | null;
  }>;
  usage?: HunyuanSseUsage | null;
}

export class HunyuanProvider implements ProviderAdapter {
  readonly id = HUNYUAN_PROVIDER_ID;
  readonly supportsTools = true;
  private readonly baseUrl: string;
  private readonly fetchFn: FetchLike;
  private readonly now: () => number;

  constructor(options: HunyuanProviderOptions = {}) {
    this.baseUrl = (options.baseUrl ?? HUNYUAN_DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.fetchFn = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
  }

  async chatCompletion(request: ProviderChatCompletionRequest): Promise<ProviderTextResult> {
    const credential = assertHunyuanCredential(request.credential);
    const response = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: createHunyuanHeaders(credential),
      body: JSON.stringify(createHunyuanChatBody(request, false))
    });

    if (!response.ok) {
      throw new Error(`Hunyuan request failed (${response.status}): ${await response.text()}`);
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
    const credential = assertHunyuanCredential(request.credential);
    const response = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: createHunyuanHeaders(credential),
      body: JSON.stringify(createHunyuanChatBody(request, true))
    });

    const contentType = response.headers.get('content-type') ?? '';

    if (!response.ok) {
      throw new Error(`Hunyuan request failed (${response.status}): ${await response.text()}`);
    }

    if (!contentType.includes('text/event-stream')) {
      // Some errors arrive as a 200 JSON body instead of an SSE stream.
      throw new Error(`Hunyuan stream failed (${response.status}): ${await response.text()}`);
    }

    yield* this.parseHunyuanSse(response, request.providerModel);
  }

  async listModels(request: ProviderModelListRequest): Promise<string[]> {
    if (!request.credential) {
      return [];
    }

    const response = await this.fetchFn(`${this.baseUrl}/models`, {
      headers: createHunyuanHeaders(request.credential)
    });

    if (!response.ok) {
      throw new Error(`Hunyuan model list failed (${response.status}): ${await response.text()}`);
    }

    const data = (await response.json()) as { data?: Array<{ id?: unknown }> };
    return (data.data ?? [])
      .map((model) => model.id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
  }

  /**
   * Image generation on TokenHub's /wand/hunyuan-image/v3-generation endpoint
   * (model hy-image-v3) — same Bearer key/base as chat. size WxH is validated
   * against hy-image-v3's rules (512–2048 per side, ≤1024×1024 total pixels)
   * and passed through verbatim; the response's 12-hour signed COS URLs are
   * downloaded server-side (node fetch, no auth — the signature is
   * self-contained) and inlined as b64, because the links are not reliably
   * client-fetchable (no CORS headers; vendor docs warn browser access is
   * rejected).
   */
  async imageGeneration(request: ProviderImageGenerationRequest): Promise<OpenAIImagesResponse> {
    const credential = assertHunyuanCredential(request.credential);

    if (request.quality !== undefined) {
      throw new InvalidRequestError(
        'Hunyuan image generation does not support the "quality" parameter — hy-image-v3 has no quality knob. ' +
          'Express size as "WxH" with each side 512–2048 and total pixels at most 1048576 — see docs/HUNYUAN-GUIDE.md.'
      );
    }

    if (request.n !== undefined && request.n !== 1) {
      throw new InvalidRequestError(
        'Hunyuan image generation does not support "n" — hy-image-v3 generates one image per call ' +
          '(n is not an upstream parameter; a server-side loop is a possible follow-up) — see docs/HUNYUAN-GUIDE.md.'
      );
    }

    if (request.responseFormat === 'url') {
      throw new InvalidRequestError(
        'Hunyuan image generation does not support response_format "url" — the upstream returns a 12-hour signed ' +
          'Tencent COS URL that is not reliably client-fetchable (no Access-Control-Allow-Origin; the vendor docs ' +
          'warn browser access is rejected). The gateway default b64_json downloads server-side — see docs/HUNYUAN-GUIDE.md.'
      );
    }

    const size = request.size ? validateHunyuanImageSize(request.size) : undefined;

    const response = await this.fetchFn(`${this.baseUrl}${HUNYUAN_IMAGE_GENERATION_PATH}`, {
      method: 'POST',
      headers: createHunyuanHeaders(credential),
      body: JSON.stringify({
        model: request.providerModel,
        prompt: request.prompt,
        ...(size ? { size } : {}),
        ...(request.outputFormat ? { output_format: request.outputFormat } : {})
      })
    });

    if (!response.ok) {
      throw new Error(`Hunyuan image generation failed (${response.status}): ${await response.text()}`);
    }

    const text = await response.text();

    let data: {
      created?: number;
      data?: Array<{ url?: unknown; revised_prompt?: unknown }>;
      error?: unknown;
    };
    try {
      data = JSON.parse(text) as typeof data;
    } catch {
      throw new Error(`Hunyuan image generation returned a non-JSON body: ${text.slice(0, 200)}`);
    }

    // In-band failure channel (live-found 2026-10-10): content-moderation
    // rejections arrive as HTTP 200 with an error envelope and NO data[] —
    // {"RequestId":…,"error":{"message":"type:business, code:1002, msg:Input
    // Prompt violates policy",…}} — rejected in ~1s, unbilled. Surfaced
    // verbatim so the policy message and trace id ride along.
    if (data.error !== undefined) {
      throw new Error(`Hunyuan image generation failed (200): ${text}`);
    }

    const items = Array.isArray(data.data) ? data.data : [];
    if (items.length === 0) {
      throw new Error('Hunyuan image generation response contained no images');
    }

    const images: OpenAIImageData[] = [];
    for (const [index, item] of items.entries()) {
      if (typeof item.url !== 'string' || item.url.length === 0) {
        throw new Error(
          `Hunyuan image generation response missing data[${index}].url: ${JSON.stringify(item).slice(0, 200)}`
        );
      }
      // No auth headers on the download — the COS signature is self-contained
      // in the query string (live-probed 2026-10-10: bare node fetch → 200).
      const download = await this.fetchFn(item.url);
      if (!download.ok) {
        throw new Error(
          `Hunyuan image download failed (${download.status}): ${(await download.text()).slice(0, 200)}`
        );
      }
      images.push({
        b64_json: Buffer.from(await download.arrayBuffer()).toString('base64'),
        ...(typeof item.revised_prompt === 'string' ? { revised_prompt: item.revised_prompt } : {})
      });
    }

    return {
      created: typeof data.created === 'number' ? data.created : Math.floor(this.now() / 1000),
      data: images
    };
  }

  private async *parseHunyuanSse(
    response: Response,
    model: string
  ): AsyncIterable<ProviderStreamEvent> {
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    const created = Math.floor(this.now() / 1000);
    const responseId = `chatcmpl-${crypto.randomUUID()}`;
    const baseChunk = { id: responseId, object: 'chat.completion.chunk', created, model };

    let buffer = '';
    let lastUsage: HunyuanSseUsage | undefined;
    let sentRole = false;
    // TokenHub's OpenAI-compatible stream sends usage on a trailing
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

        let event: HunyuanChunk;
        try {
          event = JSON.parse(payload) as HunyuanChunk;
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

        // Thinking models (hy4-preview, hy3*) stream their reasoning separately
        // from the answer content; forward the deltas when TokenHub exposes them.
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

export function createHunyuanHeaders(credential: ProviderCredential): Record<string, string> {
  return {
    authorization: `Bearer ${credential.value}`,
    'content-type': 'application/json'
  };
}

function createHunyuanChatBody(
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
    // TokenHub follows OpenAI's convention: streams omit usage unless asked
    // explicitly; when requested it rides a trailing choices-empty chunk.
    ...(stream ? { stream_options: { include_usage: true } } : {})
  };
}

function validateHunyuanImageSize(size: string): string {
  const match = /^(\d+)x(\d+)$/.exec(size.trim());
  if (!match) {
    throw invalidHunyuanImageSize(size);
  }
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (
    width < HUNYUAN_IMAGE_SIZE_MIN ||
    width > HUNYUAN_IMAGE_SIZE_MAX ||
    height < HUNYUAN_IMAGE_SIZE_MIN ||
    height > HUNYUAN_IMAGE_SIZE_MAX ||
    width * height > HUNYUAN_IMAGE_MAX_PIXELS
  ) {
    throw invalidHunyuanImageSize(size);
  }
  return `${width}x${height}`;
}

function invalidHunyuanImageSize(size: string): InvalidRequestError {
  return new InvalidRequestError(
    `Invalid size "${size}" for Hunyuan image generation — expected "WxH" (e.g. "1024x1024") ` +
      'with each side 512–2048 and total pixels at most 1048576 (the 1024×1024 area cap — ' +
      '2048x512 is legal, 2048x1024 is not) — see docs/HUNYUAN-GUIDE.md.'
  );
}

function assertHunyuanCredential(credential: ProviderCredential | undefined): ProviderCredential {
  if (credential?.type === 'api-key' && credential.value) {
    return credential;
  }

  throw new ProviderCredentialMissingError(
    'Hunyuan credentials are missing. Set HUNYUAN_API_KEY to an API key from ' +
      'the TokenHub console (console.tencentcloud.com/tokenhub/apikey; CN ' +
      'accounts: console.cloud.tencent.com/hunyuan/api-key) before using ' +
      'this provider (see docs/HUNYUAN-GUIDE.md).'
  );
}
