import { normalizeChatFinishReason, toProviderToolCalls } from './openai-chat-sse.js';
import { chatMessagesToOpenAiAudioDialect } from './chat-content-parts.js';
import { InvalidRequestError, ProviderCredentialMissingError } from './errors.js';
import type {
  OpenAIImagesResponse,
  OpenAITranscriptionResponse,
  ProviderAdapter,
  ProviderChatCompletionRequest,
  ProviderCredential,
  ProviderImageEditRequest,
  ProviderImageGenerationRequest,
  ProviderKeyStatus,
  ProviderModelListRequest,
  ProviderSpeechRequest,
  ProviderSpeechResult,
  ProviderStreamEvent,
  ProviderTextResult,
  ProviderTranscriptionRequest
} from './types.js';

export const OPENROUTER_PROVIDER_ID = 'openrouter';
export const OPENROUTER_DEFAULT_BASE_URL = 'https://openrouter.ai/api/v1';

/** Attribution sent with every request so OpenRouter attributes usage to the app. */
export const OPENROUTER_HTTP_REFERER = 'https://github.com/mdedirudianto/miaw-token';
export const OPENROUTER_X_TITLE = 'miaw-token';

/**
 * Per-model input_references caps for the curated image statics, from
 * GET /api/v1/images/models → supported_parameters.input_references.max
 * (edit-campaign E6, live-probed 2026-10-13). Un-curated model ids are
 * deliberately absent: no adapter cap — OpenRouter's own routing-funnel
 * 400 names the real limit ("input_references: must have between 0 and N
 * items", failed_routing_step "Filter by Image Capabilities").
 */
export const OPENROUTER_IMAGE_EDIT_MAX_REFERENCES: Record<string, number> = {
  'black-forest-labs/flux.2-klein-4b': 4,
  'google/gemini-nano-banana-2.1': 14,
  'bytedance-seed/seedream-5-0-flash': 14
};

/** Adapter-side cap for a model id, or undefined when un-curated (upstream validates). */
export function openrouterImageEditMaxReferences(providerModel: string): number | undefined {
  return OPENROUTER_IMAGE_EDIT_MAX_REFERENCES[providerModel];
}

/**
 * Audio-lane dialect tables (audio Phase 1, live-pinned 2026-10-26). The
 * announced TTS set DRIFTED since the announcement: only
 * google/gemini-3.1-flash-tts-preview actually serves (pcm-only — upstream
 * 400s mp3 with "Gemini TTS only supports response_format=\"pcm\""), while
 * mistralai/voxtral-mini-tts-2603 routes but provider-404s and
 * openai/gpt-4o-mini-tts-2025-12-15 is a registry miss ("Model … does not
 * exist") — both stay un-curated. The table mirrors upstream's own
 * pcm-restriction pre-wire for the curated model.
 */
// 2026-11-04 (M4 sweep): OpenRouter dropped its whole TTS/ASR lane — zero
// tts/whisper/chirp ids remain in the 453-id public catalog, so the audio
// statics were un-curated and the constants below reference DEAD ids. They
// stay as dialect memory (revive verbatim if OR re-adds the lane); explicit
// calls on the dead ids answer upstream's own model-not-found.
const OPENROUTER_TTS_PCM_ONLY_MODELS = ['google/gemini-3.1-flash-tts-preview'];

/**
 * Per-model mapping of the gateway's injected campaign default voice
 * "alloy" (aggregator DEFAULT_SPEECH_VOICE — an OpenAI voice) onto the model
 * family's standard voice, so voice-less requests work on lanes where alloy
 * is not a valid voice (the grok alloy→eve precedent).
 */
const OPENROUTER_TTS_DEFAULT_VOICE: Record<string, string> = {
  'google/gemini-3.1-flash-tts-preview': 'Kore'
};

/** Adapter-side response_format check for the audio speech lane. */
export function validateOpenrouterTtsFormat(
  responseFormat: string | undefined,
  providerModel: string
): string {
  const format = responseFormat ?? 'mp3';
  if (format !== 'mp3' && format !== 'pcm') {
    throw new InvalidRequestError(
      `Invalid response_format "${format}" for OpenRouter TTS — the audio speech endpoint speaks mp3 and ` +
        'pcm only (its own schema rejects everything else; no server-side transcoding). ' +
        'See docs/OPENROUTER-GUIDE.md.'
    );
  }
  if (format === 'mp3' && OPENROUTER_TTS_PCM_ONLY_MODELS.includes(providerModel)) {
    throw new InvalidRequestError(
      `Invalid response_format "mp3" for OpenRouter TTS on "${providerModel}" — this model serves pcm only ` +
        '(upstream: "Gemini TTS only supports response_format=\\"pcm\\"."). See docs/OPENROUTER-GUIDE.md.'
    );
  }
  return format;
}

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
  prompt_tokens_details?: { audio_tokens?: number };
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
  // Chat-audio-input dialect (audio roadmap Part C, C-1): verbatim OpenAI
  // input_audio passthrough — live-pinned 2026-10-27 on qwen/qwen3.8-omni-
  // flash AND openai/gpt-audio-mini (the openai/* images-lane 401 trap does
  // NOT extend to audio chat).
  readonly supportsAudioInput = true;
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
      body: JSON.stringify(createOpenrouterImagesBody(request))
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

  /**
   * Reference-image editing on the SAME `POST {base}/images` endpoint as
   * generation (edit-campaign E6 — live-probed 2026-10-13): there is NO
   * `/images/edits` route, edits ride the generation lane with one added
   * body key. `input_references` is an array of
   * `{type: 'image_url', image_url: {url}}` objects; the url accepts base64
   * data-URLs (live-proven on black-forest-labs/flux.2-klein-4b: 1-ref edit
   * 200 in 8.1s $0.015, 2-ref 200 in 4.1s $0.016, both vision-verified) and
   * http(s) URLs (documented). A bare-base64 string in url is REJECTED
   * upstream — 400 "Unsupported image URL scheme. Black Forest Labs
   * requires base64 data URLs or HTTP/HTTPS URLs." — so gateway bare b64 is
   * sniffed + wrapped into a data-URL (grok/gemini/compat edit precedent).
   * Per-model reference caps come from GET /api/v1/images/models →
   * supported_parameters.input_references.max
   * (OPENROUTER_IMAGE_EDIT_MAX_REFERENCES): curated ids pre-400 honestly
   * when over cap; un-curated ids pass through — OpenRouter's own
   * routing-funnel 400 names the real limit ("input_references: must have
   * between 0 and N items", failed_routing_step "Filter by Image
   * Capabilities"), disclosed in the guide. The edit response reuses the
   * generation envelope — `created` arrives as literal 0 (synthesized
   * locally) and media_type/usage are ignored; b64_json + optional
   * revised_prompt map, nothing else.
   */
  async imageEdit(request: ProviderImageEditRequest): Promise<OpenAIImagesResponse> {
    const credential = assertOpenrouterCredential(request.credential);

    if (request.responseFormat === 'url') {
      throw new InvalidRequestError(
        'OpenRouter image editing returns b64_json only — response_format "url" is not supported (see docs/OPENROUTER-GUIDE.md#image-editing).'
      );
    }

    if (request.mask !== undefined) {
      throw new InvalidRequestError(
        'OpenRouter image editing does not support the "mask" parameter — the images API has no region mask; ' +
          'every entry in "image" becomes an input_reference the prompt addresses directly — see ' +
          'docs/OPENROUTER-GUIDE.md#image-editing.'
      );
    }

    const references = typeof request.image === 'string' ? [request.image] : request.image;
    if (references.length === 0) {
      throw new InvalidRequestError(
        'OpenRouter image editing needs at least one reference image — "image" was empty. Pass base64 image ' +
          'data (or a "data:"/"http(s)://" URL) per reference — see docs/OPENROUTER-GUIDE.md#image-editing.'
      );
    }

    const inputReferences = references.map((reference, index) => ({
      type: 'image_url' as const,
      image_url: { url: normalizeOpenrouterEditReference(reference, index) }
    }));

    const cap = openrouterImageEditMaxReferences(request.providerModel);
    if (cap !== undefined && references.length > cap) {
      throw new InvalidRequestError(
        `Too many image references for OpenRouter image editing on "${request.providerModel}" — ` +
          `${references.length} provided, at most ${cap} accepted (the per-model input_references limit from ` +
          `openrouter.ai's images models listing) — see docs/OPENROUTER-GUIDE.md#image-editing.`
      );
    }

    const response = await this.fetchFn(`${this.baseUrl}/images`, {
      method: 'POST',
      headers: createOpenrouterHeaders(credential),
      body: JSON.stringify({
        ...createOpenrouterImagesBody(request),
        input_references: inputReferences
      })
    });

    if (!response.ok) {
      throw new Error(`OpenRouter image edit failed (${response.status}): ${await response.text()}`);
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

  /**
   * TTS (audio Phase 1, roadmap spec #3): OpenRouter's announced Audio APIs —
   * POST {base}/audio/speech, raw byte stream back (verified live 2026-10-26:
   * gemini-3.1-flash-tts-preview answers `audio/pcm;rate=24000;channels=1`,
   * headerless PCM). response_format is mp3|pcm at the endpoint schema and
   * pcm-only on the curated gemini model (pre-wired above); `instructions`
   * and `speed` are accepted upstream (tolerated-and-forwarded on the gemini
   * lane, live-verified). Attribution headers ride the shared
   * createOpenrouterHeaders. 2026-11-04 (M4 sweep): OR dropped its whole
   * TTS/ASR lane — no curated audio statics remain, so this method only
   * serves explicit model ids (dead-lane ids answer upstream 404); native
   * connectors cover TTS now.
   */
  async speechGeneration(request: ProviderSpeechRequest): Promise<ProviderSpeechResult> {
    const credential = assertOpenrouterCredential(request.credential);
    const responseFormat = validateOpenrouterTtsFormat(request.responseFormat, request.providerModel);
    const defaultVoice = OPENROUTER_TTS_DEFAULT_VOICE[request.providerModel];

    const response = await this.fetchFn(`${this.baseUrl}/audio/speech`, {
      method: 'POST',
      headers: createOpenrouterHeaders(credential),
      body: JSON.stringify({
        model: request.providerModel,
        input: request.input,
        voice: request.voice === 'alloy' && defaultVoice !== undefined ? defaultVoice : request.voice,
        response_format: responseFormat,
        ...(request.instructions !== undefined ? { instructions: request.instructions } : {}),
        ...(request.speed !== undefined ? { speed: request.speed } : {})
      })
    });

    if (!response.ok) {
      throw new Error(`OpenRouter TTS failed (${response.status}): ${await response.text()}`);
    }

    return {
      audio: new Uint8Array(await response.arrayBuffer()),
      contentType: response.headers.get('content-type') ?? 'audio/mpeg'
    };
  }

  /**
   * ASR (audio Phase 1, roadmap spec #3): POST {base}/audio/transcriptions,
   * multipart (the JSON input_audio dialect also exists — both live-verified
   * 2026-10-26 on whisper-large-v3; multipart matches the openai provider
   * shape). Live-pinned: the envelope is OpenAI `{text}` + OR's own
   * `usage:{seconds, cost}` block; verbose_json passes through with real
   * Whisper segments (served via Groq); response_format is json|verbose_json
   * ONLY (srt 400s upstream — pre-wired here); prompt + language are
   * accepted and forwarded. 2026-11-04 (M4 sweep): OR dropped its whole
   * TTS/ASR lane — no curated audio statics remain (the 2026-10-26 dialect
   * facts above stand as history); explicit dead-lane ids answer upstream
   * 404, native connectors cover ASR now.
   */
  async speechTranscription(request: ProviderTranscriptionRequest): Promise<OpenAITranscriptionResponse> {
    const credential = assertOpenrouterCredential(request.credential);

    const format = request.responseFormat ?? 'json';
    if (format !== 'json' && format !== 'verbose_json') {
      throw new InvalidRequestError(
        `Invalid response_format "${format}" for OpenRouter transcription — the audio transcriptions endpoint ` +
          'supports json and verbose_json only (upstream: "Only \\"json\\" and \\"verbose_json\\" are supported."). ' +
          'See docs/OPENROUTER-GUIDE.md.'
      );
    }

    const form = new FormData();
    form.append('model', request.providerModel);
    if (request.language !== undefined) {
      form.append('language', request.language);
    }
    if (request.prompt !== undefined) {
      form.append('prompt', request.prompt);
    }
    if (request.temperature !== undefined) {
      form.append('temperature', String(request.temperature));
    }
    form.append('response_format', format);
    form.append(
      'file',
      // Copy-wrapped so the Blob part is Uint8Array<ArrayBuffer> (the hub
      // type's buffer is ArrayBufferLike, which Blob rejects).
      new Blob([new Uint8Array(request.file.data)], {
        type: request.file.contentType ?? 'application/octet-stream'
      }),
      request.file.filename ?? 'audio'
    );

    const response = await this.fetchFn(`${this.baseUrl}/audio/transcriptions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${credential.value}`, ...openrouterAttributionHeaders() },
      body: form
    });

    if (!response.ok) {
      throw new Error(`OpenRouter transcription failed (${response.status}): ${await response.text()}`);
    }

    const data = (await response.json()) as { text?: unknown };
    if (typeof data.text !== 'string') {
      throw new Error(`OpenRouter transcription returned no text: ${JSON.stringify(data)}`);
    }
    return data as OpenAITranscriptionResponse;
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
              completion_tokens: lastUsage.completion_tokens,
              // Audio-input metering rides the closing chunk when upstream
              // sends the detail block (Part C, PC-10).
              ...(lastUsage.prompt_tokens_details !== undefined
                ? { prompt_tokens_details: lastUsage.prompt_tokens_details }
                : {})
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
    ...openrouterAttributionHeaders()
  };
}

/** Attribution headers only — for bodies that set their own content-type (multipart). */
function openrouterAttributionHeaders(): Record<string, string> {
  return {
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
    messages: chatMessagesToOpenAiAudioDialect(request.messages),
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

// The generation body literal, shared by imageGeneration and imageEdit
// (E6: edits ride the same POST {base}/images endpoint and add only the
// input_references key on top of this).
function createOpenrouterImagesBody(request: ProviderImageGenerationRequest): Record<string, unknown> {
  return {
    model: request.providerModel,
    prompt: request.prompt,
    ...(request.n ? { n: request.n } : {}),
    ...(request.size ? { size: request.size } : {}),
    ...(request.quality ? { quality: request.quality } : {}),
    ...(request.outputFormat ? { output_format: request.outputFormat } : {}),
    // Privacy default, same as chat (live-verified tolerated on /images).
    provider: { data_collection: 'deny' }
  };
}

// Magic-byte sniffing from the raw base64 (grok/gemini/compat edit precedent).
function sniffOpenrouterImageMime(base64: string): string {
  if (base64.startsWith('/9j/')) return 'image/jpeg';
  if (base64.startsWith('R0lGO')) return 'image/gif';
  if (base64.startsWith('UklGR')) return 'image/webp';
  return 'image/png'; // PNG magic and everything unrecognized default to png.
}

function normalizeOpenrouterEditReference(reference: string, index: number): string {
  const trimmed = reference.trim();
  if (!trimmed) {
    throw new InvalidRequestError(
      `OpenRouter image editing reference ${index + 1} is empty — pass base64 image data, a "data:" URL, or an ` +
        '"http(s)://" URL — see docs/OPENROUTER-GUIDE.md#image-editing.'
    );
  }
  if (trimmed.startsWith('data:') || trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    return trimmed;
  }
  return `data:${sniffOpenrouterImageMime(trimmed)};base64,${trimmed}`;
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
