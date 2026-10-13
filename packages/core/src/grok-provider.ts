import { normalizeChatFinishReason, toProviderToolCalls } from './openai-chat-sse.js';
import { InvalidRequestError, ProviderCredentialMissingError } from './errors.js';
import type {
  OpenAIImagesResponse,
  ProviderAdapter,
  ProviderChatCompletionRequest,
  ProviderCredential,
  ProviderImageEditRequest,
  ProviderImageGenerationRequest,
  ProviderModelListRequest,
  ProviderStreamEvent,
  ProviderTextResult
} from './types.js';

export const GROK_PROVIDER_ID = 'grok';
export const GROK_DEFAULT_BASE_URL = 'https://api.x.ai/v1';

type FetchLike = typeof fetch;

export interface GrokProviderOptions {
  /** OpenAI-compatible base URL override (defaults to https://api.x.ai/v1). */
  baseUrl?: string;
  fetch?: FetchLike;
  now?: () => number;
}

type GrokSseUsage = {
  prompt_tokens?: number;
  completion_tokens?: number;
};

interface GrokChunk {
  id?: string;
  model?: string;
  choices?: Array<{
    delta?: { content?: unknown; reasoning_content?: unknown; tool_calls?: unknown };
    finish_reason?: string | null;
  }>;
  usage?: GrokSseUsage | null;
}

export class GrokProvider implements ProviderAdapter {
  readonly id = GROK_PROVIDER_ID;
  readonly supportsTools = true;
  private readonly baseUrl: string;
  private readonly fetchFn: FetchLike;
  private readonly now: () => number;

  constructor(options: GrokProviderOptions = {}) {
    this.baseUrl = (options.baseUrl ?? GROK_DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.fetchFn = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
  }

  async chatCompletion(request: ProviderChatCompletionRequest): Promise<ProviderTextResult> {
    const credential = assertGrokCredential(request.credential);
    const response = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: createGrokHeaders(credential),
      body: JSON.stringify(createGrokChatBody(request, false))
    });

    if (!response.ok) {
      throw new Error(`Grok request failed (${response.status}): ${await response.text()}`);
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
      // Live shape (2026-10-08): grok tool_calls items carry id/function/type
      // with NO index; the shared helper tolerates that (and mistral's extra
      // index) and returns undefined when the array is absent/incomplete.
      toolCalls: toProviderToolCalls(data.choices?.[0]?.message?.tool_calls),
      finishReason: normalizeChatFinishReason(data.choices?.[0]?.finish_reason)
    };
  }

  async *streamChatCompletion(
    request: ProviderChatCompletionRequest
  ): AsyncIterable<ProviderStreamEvent> {
    const credential = assertGrokCredential(request.credential);
    const response = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: createGrokHeaders(credential),
      body: JSON.stringify(createGrokChatBody(request, true))
    });

    const contentType = response.headers.get('content-type') ?? '';

    if (!response.ok) {
      throw new Error(`Grok request failed (${response.status}): ${await response.text()}`);
    }

    if (!contentType.includes('text/event-stream')) {
      // Some errors arrive as a 200 JSON body instead of an SSE stream.
      throw new Error(`Grok stream failed (${response.status}): ${await response.text()}`);
    }

    yield* this.parseGrokSse(response, request.providerModel);
  }

  async listModels(request: ProviderModelListRequest): Promise<string[]> {
    if (!request.credential) {
      return [];
    }

    const response = await this.fetchFn(`${this.baseUrl}/models`, {
      headers: createGrokHeaders(request.credential)
    });

    if (!response.ok) {
      throw new Error(`Grok model list failed (${response.status}): ${await response.text()}`);
    }

    const data = (await response.json()) as { data?: Array<{ id?: unknown }> };
    return (data.data ?? [])
      .map((model) => model.id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
  }

  async imageGeneration(request: ProviderImageGenerationRequest): Promise<OpenAIImagesResponse> {
    const credential = assertGrokCredential(request.credential);

    if (request.quality !== undefined) {
      throw new InvalidRequestError(
        'Grok image generation does not support the "quality" parameter — xAI has no quality knob. ' +
          'Express size as "WxH": the gateway translates it to aspect_ratio (1:1, 3:4, 4:3, 9:16, 16:9, 2:3, 3:2, ' +
          '9:19.5, 19.5:9, 9:20, 20:9, 1:2, 2:1, 21:9, 5:2) and resolution (1k/1.5k/2k from the long edge) — ' +
          'see docs/GROK-GUIDE.md.'
      );
    }

    const { aspectRatio, resolution } = request.size
      ? translateGrokImageSize(request.size)
      : { aspectRatio: undefined, resolution: undefined };

    const response = await this.fetchFn(`${this.baseUrl}/images/generations`, {
      method: 'POST',
      headers: createGrokHeaders(credential),
      body: JSON.stringify({
        model: request.providerModel,
        prompt: request.prompt,
        ...(request.n ? { n: request.n } : {}),
        ...(request.responseFormat ? { response_format: request.responseFormat } : {}),
        ...(aspectRatio ? { aspect_ratio: aspectRatio } : {}),
        ...(resolution ? { resolution } : {}),
        ...(request.outputFormat ? { output_format: request.outputFormat } : {})
      })
    });

    if (!response.ok) {
      throw new Error(`Grok image generation failed (${response.status}): ${await response.text()}`);
    }

    const data = (await response.json()) as GrokImagesPayload;

    return mapGrokImagesResponse(data, this.now);
  }

  async imageEdit(request: ProviderImageEditRequest): Promise<OpenAIImagesResponse> {
    const credential = assertGrokCredential(request.credential);

    if (request.quality !== undefined) {
      throw new InvalidRequestError(
        'Grok image editing does not support the "quality" parameter — xAI has no quality knob. ' +
          'Express size as "WxH": the gateway translates it to aspect_ratio (1:1, 3:4, 4:3, 9:16, 16:9, 2:3, 3:2, ' +
          '9:19.5, 19.5:9, 9:20, 20:9, 1:2, 2:1, 21:9, 5:2) and resolution (1k/1.5k/2k from the long edge) — ' +
          'see docs/GROK-GUIDE.md.'
      );
    }

    if (request.mask !== undefined) {
      throw new InvalidRequestError(
        'Grok image editing does not support the "mask" parameter — xAI edits are prompt-driven: every ' +
          'provided image is a reference the prompt addresses as <IMAGE_0>, <IMAGE_1>, … (the gateway does ' +
          'not rewrite prompts). See docs/GROK-GUIDE.md.'
      );
    }

    const { aspectRatio, resolution } = request.size
      ? translateGrokImageSize(request.size, 'editing')
      : { aspectRatio: undefined, resolution: undefined };

    if (Array.isArray(request.image)) {
      if (request.image.length === 0) {
        throw new InvalidRequestError(
          'Grok image editing needs at least one image reference — "image" was an empty array. Pass base64 ' +
            'image data (or a "data:"/"http(s)://" URL) per reference and address each in the prompt as ' +
            '<IMAGE_0>, <IMAGE_1>, … — see docs/GROK-GUIDE.md.'
        );
      }
      if (request.image.length > GROK_IMAGE_EDIT_MAX_REFERENCES) {
        throw new InvalidRequestError(
          `Too many image references for Grok image editing — ${request.image.length} provided, at most ` +
            `${GROK_IMAGE_EDIT_MAX_REFERENCES} accepted. Address each in the prompt as <IMAGE_0>, <IMAGE_1>, … ` +
            '— see docs/GROK-GUIDE.md.'
        );
      }
    }

    const response = await this.fetchFn(`${this.baseUrl}/images/edits`, {
      method: 'POST',
      headers: createGrokHeaders(credential),
      body: JSON.stringify({
        model: request.providerModel,
        prompt: request.prompt,
        ...(typeof request.image === 'string'
          ? { image: normalizeGrokEditReference(request.image, 0) }
          : { images: request.image.map((reference, index) => normalizeGrokEditReference(reference, index)) }),
        ...(request.n ? { n: request.n } : {}),
        ...(request.responseFormat ? { response_format: request.responseFormat } : {}),
        ...(aspectRatio ? { aspect_ratio: aspectRatio } : {}),
        ...(resolution ? { resolution } : {}),
        ...(request.outputFormat ? { output_format: request.outputFormat } : {})
      })
    });

    if (!response.ok) {
      throw new Error(`Grok image edit failed (${response.status}): ${await response.text()}`);
    }

    return mapGrokImagesResponse((await response.json()) as GrokImagesPayload, this.now);
  }

  private async *parseGrokSse(response: Response, model: string): AsyncIterable<ProviderStreamEvent> {
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    const created = Math.floor(this.now() / 1000);
    const responseId = `chatcmpl-${crypto.randomUUID()}`;
    const baseChunk = { id: responseId, object: 'chat.completion.chunk', created, model };

    let buffer = '';
    let lastUsage: GrokSseUsage | undefined;
    let sentRole = false;
    // With stream_options.include_usage requested, xAI sends usage on a
    // trailing choices-empty chunk AFTER the finish_reason chunk (just before
    // [DONE]) — live-verified 2026-10-01 — so the closing chunk is deferred
    // until [DONE] / end of stream.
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

        let event: GrokChunk;
        try {
          event = JSON.parse(payload) as GrokChunk;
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
        // content; forward the deltas when xAI exposes them.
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

export function createGrokHeaders(credential: ProviderCredential): Record<string, string> {
  return {
    authorization: `Bearer ${credential.value}`,
    'content-type': 'application/json'
  };
}

function createGrokChatBody(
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
    // xAI omits usage from streams unless asked explicitly (OpenAI's
    // convention); when requested it rides a trailing choices-empty chunk.
    ...(stream ? { stream_options: { include_usage: true } } : {})
  };
}

// xAI's documented aspect_ratio set (minus 'auto' — only exact WxH input snaps
// here; 'auto' is what xAI itself defaults to when no aspect_ratio is sent).
const GROK_IMAGE_ASPECT_RATIOS = [
  '1:1', '3:4', '4:3', '9:16', '16:9', '2:3', '3:2',
  '9:19.5', '19.5:9', '9:20', '20:9', '1:2', '2:1', '21:9', '5:2'
] as const;

function translateGrokImageSize(
  size: string,
  surface: 'generation' | 'editing' = 'generation'
): { aspectRatio: string; resolution: '1k' | '1.5k' | '2k' } {
  const match = /^(\d+)x(\d+)$/.exec(size.trim());
  if (!match || Number(match[1]) === 0 || Number(match[2]) === 0) {
    throw new InvalidRequestError(
      `Invalid size "${size}" for Grok image ${surface} — expected "WxH" (e.g. "1024x1024"); ` +
        'the gateway translates it to the nearest xAI aspect_ratio (1:1, 3:4, 4:3, 9:16, 16:9, 2:3, 3:2, ' +
        '9:19.5, 19.5:9, 9:20, 20:9, 1:2, 2:1, 21:9, 5:2) and resolution (1k/1.5k/2k) — see docs/GROK-GUIDE.md.'
    );
  }

  const width = Number(match[1]);
  const height = Number(match[2]);
  const logRatio = Math.log(width / height);
  const aspectRatio = GROK_IMAGE_ASPECT_RATIOS
    .map((ratio) => {
      const [a, b] = ratio.split(':').map(Number);
      return { ratio, distance: Math.abs(Math.log(a / b) - logRatio) };
    })
    .reduce((best, candidate) => (candidate.distance < best.distance ? candidate : best)).ratio;

  const longEdge = Math.max(width, height);
  const resolution = longEdge >= 2048 ? '2k' : longEdge >= 1500 ? '1.5k' : '1k';
  return { aspectRatio, resolution };
}

// xAI's edit references are prompt-addressed (<IMAGE_0>, <IMAGE_1>, …) and
// ride as ImageUrl objects ({url, type}) — live-pinned 2026-10-13: a plain
// string (even a data-URL) is a 422 "expected struct ImageUrl". The
// gateway's `image` field carries bare base64, so the adapter wraps it —
// sniffing the format from the leading base64 magic rather than trusting a
// fixed mime. Upstream caps edits at 5 references ("This model supports at
// most 5 input image(s)" on the 6th — live 2026-10-13).
const GROK_IMAGE_EDIT_MAX_REFERENCES = 5;

function sniffGrokImageMime(base64: string): string {
  if (base64.startsWith('iVBOR')) return 'image/png';
  if (base64.startsWith('/9j/')) return 'image/jpeg';
  if (base64.startsWith('R0lGO')) return 'image/gif';
  if (base64.startsWith('UklGR')) return 'image/webp';
  return 'image/png';
}

function normalizeGrokEditReference(reference: string, index: number): { url: string; type: 'image_url' } {
  const trimmed = reference.trim();
  if (!trimmed) {
    throw new InvalidRequestError(
      `Invalid image reference at index ${index} for Grok image editing — expected base64 image data, ` +
        'a "data:" URL, or an "http(s)://" URL. See docs/GROK-GUIDE.md.'
    );
  }
  if (trimmed.startsWith('file-')) {
    throw new InvalidRequestError(
      `Grok image editing does not accept a Files API file_id (reference ${index}) — this gateway wires ` +
        'base64 image data, "data:" URLs, and public "http(s)://" URLs only. See docs/GROK-GUIDE.md.'
    );
  }
  if (trimmed.startsWith('data:') || trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    return { url: trimmed, type: 'image_url' };
  }
  return { url: `data:${sniffGrokImageMime(trimmed)};base64,${trimmed}`, type: 'image_url' };
}

type GrokImagesPayload = {
  created?: number;
  data?: Array<{ url?: string; b64_json?: string; mime_type?: string; revised_prompt?: string }>;
};

function mapGrokImagesResponse(payload: GrokImagesPayload, now: () => number): OpenAIImagesResponse {
  return {
    created: typeof payload.created === 'number' ? payload.created : Math.floor(now() / 1000),
    data: (payload.data ?? []).map((image) => ({
      ...(typeof image.url === 'string' ? { url: image.url } : {}),
      ...(typeof image.b64_json === 'string' ? { b64_json: image.b64_json } : {}),
      ...(image.revised_prompt !== undefined ? { revised_prompt: image.revised_prompt } : {})
    }))
  };
}

function assertGrokCredential(credential: ProviderCredential | undefined): ProviderCredential {
  if (credential?.type === 'api-key' && credential.value) {
    return credential;
  }

  throw new ProviderCredentialMissingError(
    'Grok credentials are missing. Set XAI_API_KEY to an API key from ' +
      'console.x.ai before using this provider (see docs/GROK-GUIDE.md).'
  );
}
