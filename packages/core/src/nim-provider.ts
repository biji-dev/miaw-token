import { normalizeChatFinishReason, toProviderToolCalls } from './openai-chat-sse.js';
import { chatMessagesToNimAudioDialect } from './chat-content-parts.js';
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

export const NIM_PROVIDER_ID = 'nim';
export const NIM_DEFAULT_BASE_URL = 'https://integrate.api.nvidia.com/v1';
// Curated to NVIDIA's Nemotron chat pair — LIVE /models verified 2026-10-04:
// the roadmap's `nvidia/nemotron-3-ultra` does not exist verbatim; the live
// flagship is `nvidia/nemotron-3-ultra-550b-a55b` (the 550B-A55B MoE with the
// size suffix, same id as OpenRouter's gateway). Second id is the newer-gen
// fast companion `nvidia/nemotron-3.5-lightning-30b-a3b`, chat-verified the
// same day. Chat echoes the requested id exactly, so the curated spellings
// are stable. The other ~78 catalog ids (guard models, embedders, legacy
// llama-nemotron generations) stay un-curated. Audio Part C C-2 (2026-10-28):
// the omni reasoning nano joins as the audio-input chat id —
// `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning`, the ONE audio-ish id in
// the live /models, serving the audio_url dialect (OpenAI input_audio is
// SILENTLY DROPPED upstream — spec #12; speech-fixture re-verified
// 2026-10-27).
export const NVIDIA_CURATED_MODELS = [
  'nvidia/nemotron-3-ultra-550b-a55b',
  'nvidia/nemotron-3.5-lightning-30b-a3b',
  'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning'
];

// Hosted-FLUX genai endpoints live on a DIFFERENT host from chat —
// ai.api.nvidia.com (chat: integrate.api.nvidia.com) — behind the same
// NVIDIA_API_KEY Bearer. The per-model map is the routing table; the two
// curated statics ship exactly these endpoints (2026-10-10 image round,
// roadmap spec #5). No env override in v1: this base is a constant, not
// this.baseUrl.
export const NIM_IMAGE_BASE_URL = 'https://ai.api.nvidia.com/v1';
export const NIM_IMAGE_MODEL_ENDPOINTS: Record<string, string> = {
  'flux.1-schnell': '/genai/black-forest-labs/flux.1-schnell',
  'flux.1-dev': '/genai/black-forest-labs/flux.1-dev'
};
// Live-verified 2026-10-10 (the 422 validator message on flux.1-dev): each
// side independently must be one of this 10-value ladder — NOT the 7 fixed
// combos the model page documents (960x960 and 1344x1344 both returned 200).
// The gateway snaps each side to the nearest value; the ladder is the
// upstream validator's own list, verbatim.
export const NIM_IMAGE_DIMENSIONS = [768, 832, 896, 960, 1024, 1088, 1152, 1216, 1280, 1344];
// Provider constants v1 — never client-set: schnell's documented 4-step
// budget (its range is 1–4); dev pinned to 20 (the round's capture value,
// well inside its 1–50 range, ~4s and good quality).
export const NIM_IMAGE_STEPS: Record<string, number> = {
  'flux.1-schnell': 4,
  'flux.1-dev': 20
};
// Server-side n-loop cap (single-image upstream; roadmap decision #5).
export const NIM_IMAGE_MAX_N = 4;
// The upstream's size-omitted default, pinned live 2026-10-10 (two prompts →
// both 1024×1024) — sent EXPLICITLY in place of an absent gateway size so
// requests stay on the fast lane (see the comment in imageGeneration).
export const NIM_IMAGE_DEFAULT_SIZE = 1024;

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
  prompt_tokens_details?: { audio_tokens?: number };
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
  // Chat-audio-input dialect (audio roadmap Part C, C-2): audio_url with a
  // data-URL — OpenAI input_audio is SILENTLY DROPPED upstream (200 + "I
  // cannot hear any audio", spec #12), so the verbatim shape never forwards.
  // Live-pinned 2026-10-27 on nemotron-3-nano-omni (verbatim transcript of
  // the marigold fixture).
  readonly supportsAudioInput = true;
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
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        prompt_tokens_details?: { audio_tokens?: number };
      };
    };

    return {
      id: data.id ?? `chatcmpl_${crypto.randomUUID()}`,
      model: data.model ?? request.providerModel,
      content: data.choices?.[0]?.message?.content ?? '',
      usage: {
        inputTokens: data.usage?.prompt_tokens,
        outputTokens: data.usage?.completion_tokens,
        // The omni lane's audio metering passes through when upstream sends
        // the detail block (Part C, PC-10 — pinned live behavior otherwise).
        ...(data.usage?.prompt_tokens_details?.audio_tokens !== undefined
          ? { audioInputTokens: data.usage.prompt_tokens_details.audio_tokens }
          : {})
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

  /**
   * Image generation on NVIDIA's hosted-FLUX genai endpoints — a DIFFERENT
   * host from chat (ai.api.nvidia.com, same NVIDIA_API_KEY). One image per
   * call: n>1 loops sequentially (cap 4, partial results never padded).
   * size WxH snaps each side to the upstream validator's 10-value ladder;
   * an absent size sends the upstream's own 1024×1024 default explicitly
   * (the size-less upstream lane is 5–60× slower for identical output);
   * seed stays the constant 0 (= server-random, so n-loop items differ);
   * steps is a per-model provider constant. The response's artifacts[0]
   * .base64 (always JPEG) is passed through; finishReason/seed have no
   * gateway fields. Live 2026-10-10: dev green; schnell 504ing upstream.
   */
  async imageGeneration(request: ProviderImageGenerationRequest): Promise<OpenAIImagesResponse> {
    const credential = assertNimCredential(request.credential);
    const endpoint = NIM_IMAGE_MODEL_ENDPOINTS[request.providerModel];

    if (!endpoint) {
      throw new InvalidRequestError(
        `Unknown image model "${request.providerModel}" for Nim image generation — ` +
          'supported: flux.1-schnell, flux.1-dev (hosted FLUX on ai.api.nvidia.com/v1/genai) — see docs/NIM-GUIDE.md.'
      );
    }

    if (request.quality !== undefined) {
      throw new InvalidRequestError(
        'Nim image generation does not support the "quality" parameter — hosted FLUX exposes no quality knob ' +
          '(steps and seed are provider constants). Express size as "WxH" — each side snaps to the nearest of ' +
          '768, 832, 896, 960, 1024, 1088, 1152, 1216, 1280, 1344 — see docs/NIM-GUIDE.md.'
      );
    }

    if (request.responseFormat === 'url') {
      throw new InvalidRequestError(
        'Nim image generation does not support response_format "url" — the upstream returns inline base64 only ' +
          '(no URL is ever produced). The gateway default b64_json passes the bytes through — see docs/NIM-GUIDE.md.'
      );
    }

    const count = request.n ?? 1;
    if (!Number.isInteger(count) || count < 1 || count > NIM_IMAGE_MAX_N) {
      throw new InvalidRequestError(
        `Invalid n ${request.n} for Nim image generation — hosted FLUX returns one image per call ` +
          '(~4s each on flux.1-dev); n is served by sequential calls capped at 4 — see docs/NIM-GUIDE.md.'
      );
    }

    // size omitted → the upstream default 1024×1024 sent EXPLICITLY (live
    // 2026-10-10: the size-less upstream path returns the same 1024×1024 but
    // rides a slow lane — 26s clean, 310s under concurrency, vs ~4s with
    // dimensions present).
    const { width, height } = request.size
      ? translateNimImageSize(request.size)
      : { width: NIM_IMAGE_DEFAULT_SIZE, height: NIM_IMAGE_DEFAULT_SIZE };

    const body = {
      prompt: request.prompt,
      width,
      height,
      seed: 0,
      steps: NIM_IMAGE_STEPS[request.providerModel]
    };

    const images: OpenAIImageData[] = [];
    let lastError: Error | undefined;

    for (let i = 0; i < count; i++) {
      // seed 0 = server-random per call (a fixed seed would repeat the same
      // image n times — determinism live-verified 2026-10-10), so the shared
      // body is issued as-is per item.
      let response: Response;
      try {
        response = await this.fetchFn(`${NIM_IMAGE_BASE_URL}${endpoint}`, {
          method: 'POST',
          headers: { ...createNimHeaders(credential), accept: 'application/json' },
          body: JSON.stringify(body)
        });
      } catch (error) {
        // Live-found on the 504ing schnell endpoint (2026-10-10): node's
        // 300s undici headers timeout aborts just before the upstream's
        // ~302s 504, surfacing a bare "fetch failed" — name the surface and
        // unwrap the undici cause (e.g. HeadersTimeoutError).
        const cause = error instanceof Error && error.cause instanceof Error ? ` (${error.cause.message})` : '';
        const detail = error instanceof Error ? error.message : String(error);
        lastError = new Error(`Nim image generation request failed: ${detail}${cause}`);
        continue;
      }

      if (!response.ok) {
        lastError = new Error(
          `Nim image generation failed (${response.status}): ${(await response.text()).slice(0, 200)}`
        );
        continue;
      }

      const text = await response.text();
      let data: { artifacts?: Array<{ base64?: unknown; finishReason?: unknown }> };
      try {
        data = JSON.parse(text) as typeof data;
      } catch {
        lastError = new Error(`Nim image generation returned a non-JSON body: ${text.slice(0, 200)}`);
        continue;
      }

      const artifact = data.artifacts?.[0];
      if (typeof artifact?.base64 !== 'string' || artifact.base64.length === 0) {
        lastError = new Error(
          `Nim image generation response missing artifacts[0].base64: ${JSON.stringify(data).slice(0, 200)}`
        );
        continue;
      }
      if (artifact.finishReason !== undefined && artifact.finishReason !== 'SUCCESS') {
        // A filtered/error artifact never ships as an image.
        lastError = new Error(
          `Nim image generation artifact did not finish successfully (finishReason ${String(artifact.finishReason)})`
        );
        continue;
      }

      images.push({ b64_json: artifact.base64 });
    }

    // Partial-result precedent: keep earlier successes, never pad; nothing
    // succeeded → surface the LAST recorded error.
    if (images.length === 0 && lastError) {
      throw lastError;
    }

    // Upstream carries no created epoch — synthesized locally.
    return { created: Math.floor(this.now() / 1000), data: images };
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
              completion_tokens: lastUsage.completion_tokens,
              // Audio-input metering rides the closing chunk when upstream
              // sends the detail block (Part C, PC-10).
              ...(lastUsage.prompt_tokens_details !== undefined
                ? { prompt_tokens_details: lastUsage.prompt_tokens_details }
                : {})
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

export function snapNimImageDimension(value: number): number {
  // Nearest ladder value; ascending scan with <= so ties go to the LATER
  // (larger) candidate — a request never undersizes.
  let best = NIM_IMAGE_DIMENSIONS[0];
  for (const candidate of NIM_IMAGE_DIMENSIONS) {
    if (Math.abs(candidate - value) <= Math.abs(best - value)) {
      best = candidate;
    }
  }
  return best;
}

function translateNimImageSize(size: string): { width: number; height: number } {
  const match = /^(\d+)x(\d+)$/.exec(size.trim());
  if (!match || Number(match[1]) === 0 || Number(match[2]) === 0) {
    throw new InvalidRequestError(
      `Invalid size "${size}" for Nim image generation — expected "WxH" (e.g. "1024x1024"); ` +
        'the gateway snaps each side to the nearest of 768, 832, 896, 960, 1024, 1088, 1152, ' +
        '1216, 1280, 1344 (the upstream validator\'s ladder) — see docs/NIM-GUIDE.md.'
    );
  }
  return {
    width: snapNimImageDimension(Number(match[1])),
    height: snapNimImageDimension(Number(match[2]))
  };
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
    // Part C C-2: audio content parts re-type to the audio_url data-URL
    // dialect — input_audio is SILENTLY DROPPED upstream (spec #12), never
    // forwarded. Plain-string traffic stays untouched (PC-2 back-compat).
    messages: chatMessagesToNimAudioDialect(request.messages),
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
