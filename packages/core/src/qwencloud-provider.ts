import { InvalidRequestError, ProviderCredentialMissingError } from './errors.js';
import { chatMessagesToQwencloudAudioDialect } from './chat-content-parts.js';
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
  OpenAIImageData,
  OpenAIImagesResponse,
  OpenAITranscriptionResponse,
  ProviderAdapter,
  ProviderAnthropicMessageRequest,
  ProviderChatCompletionRequest,
  ProviderCredential,
  ProviderImageEditRequest,
  ProviderImageGenerationRequest,
  ProviderModelListRequest,
  ProviderSpeechRequest,
  ProviderSpeechResult,
  ProviderStreamEvent,
  ProviderTextResult,
  ProviderTranscriptionRequest
} from './types.js';

export const QWENCLOUD_PROVIDER_ID = 'qwencloud';
export const QWENCLOUD_PAYG_BASE_URL = 'https://maas.qwencloudapi.com/compatible-mode/v1';
export const QWENCLOUD_TOKEN_PLAN_BASE_URL = 'https://token-plan.maas.qwencloudapi.com/compatible-mode/v1';
export const QWENCLOUD_ANTHROPIC_BASE_URL = 'https://maas.qwencloudapi.com/apps/anthropic';
/**
 * DashScope-native image surface (NOT the OpenAI-compatible one): rides the
 * same per-key-type host as chat (2026-10-24 image round, roadmap spec #13).
 */
export const QWENCLOUD_IMAGE_GENERATION_PATH = '/api/v1/services/aigc/multimodal-generation/generation';
/**
 * DashScope-native TTS surface (audio Phase 2, roadmap spec #8): the SAME
 * multimodal-generation path family as images — non-streaming answers a
 * signed OSS `output.audio.url` (complete WAV, ~24h) which the provider
 * downloads server-side; `output.audio.data` fills only in the SSE streaming
 * mode (non-goal).
 */
export const QWENCLOUD_TTS_PATH = '/api/v1/services/aigc/multimodal-generation/generation';
/** TTS input hard cap (docs; InvalidParameter upstream). */
export const QWENCLOUD_TTS_MAX_CHARS = 600;
/**
 * ASR on the chat-compatible lane (audio Phase 2, spec #8; live-pinned
 * 2026-10-27): qwen3-asr-flash takes a single input_audio part whose `data`
 * must be a **data URL** (`data:audio/mpeg;base64,…`) — bare base64 400s
 * upstream with "The provided URL does not appear to be valid".
 */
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
  prompt_tokens_details?: { audio_tokens?: number };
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
  // Chat-audio-input dialect (audio roadmap Part C, C-2): the qwencloud twist
  // on the OpenAI shape — input_audio with `data` = data-URL (bare b64 400s
  // upstream). Live-pinned 2026-10-27 on qwen3.5-omni-flash (audio_tokens 23,
  // transcript verbatim).
  readonly supportsAudioInput = true;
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
        // Omni chat meters audio input tokens (live 2026-10-27: 23 on the
        // marigold fixture) — surfaced for the Part C battery (PC-10).
        ...(data.usage?.prompt_tokens_details?.audio_tokens !== undefined
          ? { audioInputTokens: data.usage.prompt_tokens_details.audio_tokens }
          : {})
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

  /**
   * DashScope-native image generation (2026-10-24 image round, roadmap spec
   * #13; live-pinned on the PAYG host): output.choices[].message.content[]
   * carries one {image: url} item per image — n>1 returns one choice per
   * image (wan2.7-image n=2 live-capture), and z-image-turbo also mingles a
   * {text} echo in content, so every non-image item is skipped. Per-family
   * facts: arbitrary W*H sizes are honored exactly (2.0-pro 1023*1025
   * verbatim) EXCEPT z-image-turbo which silently snaps to 1024*1024; n caps
   * 1–6 (qwen-image 2.0/3.0), 1–12 (wan2.7-image), 1 (z-image-turbo) — all
   * enforced upstream with precise InvalidParameter messages that surface
   * verbatim, so no local range tables.
   */
  async imageGeneration(request: ProviderImageGenerationRequest): Promise<OpenAIImagesResponse> {
    const credential = assertQwencloudCredential(request.credential);
    assertNoQwencloudImageExtras(request, 'generation');

    return this.exchangeImage(
      credential,
      {
        model: request.providerModel,
        input: { messages: [{ role: 'user', content: [{ text: request.prompt }] }] },
        ...qwencloudImageParameters(request)
      },
      'generation',
      request.responseFormat
    );
  }

  /**
   * Reference-image editing on the SAME multimodal endpoint (live-verified
   * 2026-10-24 with data-URL references on qwen-image-2.0-pro and
   * qwen-image-3.0-pro — identity-preserving, vision-verified): references
   * become {image} items ahead of the prompt text on the user message. Every
   * provided image conditions the render (qwen-image "reference editing");
   * there is no mask lane upstream.
   */
  async imageEdit(request: ProviderImageEditRequest): Promise<OpenAIImagesResponse> {
    const credential = assertQwencloudCredential(request.credential);

    if (request.mask !== undefined) {
      throw new InvalidRequestError(
        'QwenCloud image editing does not support the "mask" parameter — qwen-image edits are reference-conditioned: ' +
          'every provided image conditions the render and the prompt describes the change (no region mask upstream) ' +
          '— see docs/QWENCLOUD-GUIDE.md.'
      );
    }
    assertNoQwencloudImageExtras(request, 'editing');

    const rawReferences = typeof request.image === 'string' ? [request.image] : request.image;
    if (rawReferences.length === 0) {
      throw new InvalidRequestError(
        'QwenCloud image editing needs at least one image reference — "image" was ' +
          (typeof request.image === 'string' && request.image.trim() === '' ? 'an empty string' : 'an empty array') +
          '. Pass base64 image data (or a "data:"/"http(s)://" URL) per reference — see docs/QWENCLOUD-GUIDE.md.'
      );
    }
    const references = rawReferences.map((reference, index) =>
      normalizeQwencloudImageReference(reference, index)
    );

    return this.exchangeImage(
      credential,
      {
        model: request.providerModel,
        input: {
          messages: [
            {
              role: 'user',
              content: [...references.map((image) => ({ image })), { text: request.prompt }]
            }
          ]
        },
        ...qwencloudImageParameters(request)
      },
      'editing',
      request.responseFormat
    );
  }

  /**
   * TTS on the DashScope-native multimodal-generation endpoint (audio
   * Phase 2, roadmap spec #8; live-pinned on the PAYG key 2026-10-27):
   * `{model, input:{text ≤600, voice}}` → non-streaming answers a signed
   * OSS `output.audio.url` holding the COMPLETE WAV (RIFF PCM16 mono 24kHz,
   * ~24h validity) — downloaded server-side to raw bytes (roadmap decision
   * #4). `output.audio.data` fills only in X-DashScope-SSE streaming mode
   * (non-goal v1). `usage.characters` is the meter (tokens always 0) —
   * dropped by the gateway, documented in the guide. response_format wav
   * only (the OSS asset is a WAV; no transcoding — the route's format-less
   * mp3 default honest-400s the same way); speed/instructions have no knob;
   * voice is the 17-system-voice set with the injected gateway default
   * `alloy` mapping to Cherry.
   */
  async speechGeneration(request: ProviderSpeechRequest): Promise<ProviderSpeechResult> {
    const credential = assertQwencloudCredential(request.credential);

    if (request.responseFormat !== undefined && request.responseFormat !== 'wav') {
      throw new InvalidRequestError(
        `Invalid response_format "${request.responseFormat}" for QwenCloud speech — qwen3-tts answers a complete ` +
          'WAV asset (RIFF PCM16 mono 24kHz) on the OSS url and the gateway does not transcode. Request "wav" ' +
          'explicitly — see docs/QWENCLOUD-GUIDE.md.'
      );
    }

    if (request.input.length > QWENCLOUD_TTS_MAX_CHARS) {
      throw new InvalidRequestError(
        `QwenCloud speech input is ${request.input.length} characters — qwen3-tts caps input at ` +
          `${QWENCLOUD_TTS_MAX_CHARS} (upstream InvalidParameter). Split the text or use the async long-TTS ` +
          'guide upstream — see docs/QWENCLOUD-GUIDE.md.'
      );
    }

    if (request.speed !== undefined) {
      throw new InvalidRequestError(
        'QwenCloud speech does not support the "speed" parameter — the multimodal-generation dialect exposes no ' +
          'speed knob — see docs/QWENCLOUD-GUIDE.md.'
      );
    }

    if (request.instructions !== undefined) {
      throw new InvalidRequestError(
        'QwenCloud speech does not support the "instructions" parameter — the dialect has no style-instruction ' +
          'lane (language steering rides input.language_type, which the gateway does not expose) — ' +
          'see docs/QWENCLOUD-GUIDE.md.'
      );
    }

    const nativeBase = this.resolveOpenAIBaseUrl(credential).replace(/\/compatible-mode\/v1$/, '');
    const response = await this.fetchFn(`${nativeBase}${QWENCLOUD_TTS_PATH}`, {
      method: 'POST',
      headers: createQwencloudHeaders(credential),
      body: JSON.stringify({
        model: request.providerModel,
        input: {
          text: request.input,
          voice: request.voice === 'alloy' ? QWENCLOUD_TTS_DEFAULT_VOICE : request.voice
        }
      })
    });

    if (!response.ok) {
      throw new Error(`QwenCloud TTS failed (${response.status}): ${await response.text()}`);
    }

    const text = await response.text();
    let data: { output?: { audio?: { url?: unknown; data?: unknown } }; code?: unknown; message?: unknown };
    try {
      data = JSON.parse(text) as typeof data;
    } catch {
      throw new Error(`QwenCloud TTS returned a non-JSON body: ${text.slice(0, 200)}`);
    }

    const url = data.output?.audio?.url;
    if (typeof url !== 'string' || url.length === 0) {
      throw new Error(`QwenCloud TTS response contained no audio url: ${text.slice(0, 200)}`);
    }

    // No auth headers — the OSS signature in the query string is
    // self-contained (the image-lane downloadImage precedent).
    const download = await this.fetchFn(url);
    if (!download.ok) {
      throw new Error(
        `QwenCloud TTS audio download failed (${download.status}): ${(await download.text()).slice(0, 200)}`
      );
    }

    return {
      audio: new Uint8Array(await download.arrayBuffer()),
      contentType: 'audio/wav'
    };
  }

  /**
   * ASR on the chat-compatible lane (audio Phase 2, roadmap spec #8;
   * live-pinned 2026-10-27): `qwen3-asr-flash` over
   * compatible-mode/v1/chat/completions with a SINGLE user message whose
   * content is one `{type:"input_audio", input_audio:{data}}` part — `data`
   * must be a **data URL** (`data:<mime>;base64,…`; bare base64 400s
   * upstream "The provided URL does not appear to be valid"). The
   * transcript rides `choices[0].message.content` → `{text}`; usage meters
   * audio_tokens + audio `seconds` and passes through on json. The async
   * filetrans surface (X-DashScope-Async + task polling) stays unwired —
   * non-goal v1. 2026-11-04 (M4 sweep): compatible-mode /models stopped
   * listing qwen3-asr-flash (only -realtime + qwen-audio-3.0-asr-flash) —
   * NOT dropped on that evidence: this lane rides the DashScope-native
   * surface /models does not describe, and the re-pin attempt that day was
   * quota-blocked account-side (AllocationQuota.FreeTierOnly), not a
   * model-side rejection. Re-probe on a funded key.
   */
  async speechTranscription(request: ProviderTranscriptionRequest): Promise<OpenAITranscriptionResponse> {
    const credential = assertQwencloudCredential(request.credential);

    const format = request.responseFormat ?? 'json';
    if (format === 'srt' || format === 'vtt') {
      throw new InvalidRequestError(
        `QwenCloud transcription cannot produce "${format}" — qwen3-asr-flash answers a plain transcript with no ` +
          'timestamps. Use json or text — see docs/QWENCLOUD-GUIDE.md.'
      );
    }

    if (request.language !== undefined || request.prompt !== undefined || request.temperature !== undefined) {
      throw new InvalidRequestError(
        'QwenCloud transcription does not support "language", "prompt", or "temperature" — qwen3-asr-flash takes ' +
          'the input_audio part alone on the chat lane (context biasing rides the upstream SDK dialect, not wired) ' +
          '— see docs/QWENCLOUD-GUIDE.md.'
      );
    }

    const dataUrl = `data:${qwencloudAsrMime(request.file)};base64,${Buffer.from(
      new Uint8Array(request.file.data)
    ).toString('base64')}`;

    const response = await this.fetchFn(`${this.resolveOpenAIBaseUrl(credential)}/chat/completions`, {
      method: 'POST',
      headers: createQwencloudHeaders(credential),
      body: JSON.stringify({
        model: request.providerModel,
        messages: [
          {
            role: 'user',
            content: [{ type: 'input_audio', input_audio: { data: dataUrl } }]
          }
        ]
      })
    });

    if (!response.ok) {
      throw new Error(`QwenCloud transcription failed (${response.status}): ${await response.text()}`);
    }

    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>;
      usage?: Record<string, unknown>;
    };
    const content = data.choices?.[0]?.message?.content;
    if (typeof content !== 'string') {
      throw new Error(`QwenCloud transcription returned no text: ${JSON.stringify(data).slice(0, 200)}`);
    }
    if (format === 'text') {
      return { text: content };
    }
    return { text: content, ...(data.usage !== undefined ? { usage: data.usage } : {}) };
  }

  /**
   * Shared multimodal-generation exchange: POST to the per-key-type host,
   * surface HTTP-status failures verbatim (vendor InvalidParameter /
   * Throttling / AccessDenied envelopes ride along), collect every
   * {image} URL across choices, then map to the OpenAI-images shape. The
   * signed dashscope-oss URLs are publicly fetchable and reusable but send
   * no Access-Control-Allow-Origin, so b64 (the gateway default) downloads
   * server-side while url mode passes the signed link through (the
   * qwencloud-web connector's precedent for the same OSS family).
   */
  private async exchangeImage(
    credential: ProviderCredential,
    body: Record<string, unknown>,
    operation: 'generation' | 'editing',
    responseFormat: ProviderImageGenerationRequest['responseFormat']
  ): Promise<OpenAIImagesResponse> {
    const nativeBase = this.resolveOpenAIBaseUrl(credential).replace(/\/compatible-mode\/v1$/, '');
    const response = await this.fetchFn(`${nativeBase}${QWENCLOUD_IMAGE_GENERATION_PATH}`, {
      method: 'POST',
      headers: createQwencloudHeaders(credential),
      body: JSON.stringify(body)
    });

    if (!response.ok) {
      throw new Error(`QwenCloud image ${operation} failed (${response.status}): ${await response.text()}`);
    }

    const text = await response.text();
    let data: { output?: { choices?: Array<{ message?: { content?: unknown } }> } };
    try {
      data = JSON.parse(text) as typeof data;
    } catch {
      throw new Error(`QwenCloud image ${operation} returned a non-JSON body: ${text.slice(0, 200)}`);
    }

    const urls: string[] = [];
    for (const choice of data.output?.choices ?? []) {
      const content = choice.message?.content;
      if (!Array.isArray(content)) {
        continue;
      }
      for (const item of content) {
        if (
          item !== null &&
          typeof item === 'object' &&
          typeof (item as { image?: unknown }).image === 'string' &&
          (item as { image: string }).image.length > 0
        ) {
          urls.push((item as { image: string }).image);
        }
      }
    }
    if (urls.length === 0) {
      throw new Error(
        `QwenCloud image ${operation} response contained no images: ${text.slice(0, 200)}`
      );
    }

    const images: OpenAIImageData[] = [];
    for (const url of urls) {
      images.push(
        responseFormat === 'url' ? { url } : { b64_json: await this.downloadImage(url, operation) }
      );
    }

    return { created: Math.floor(this.now() / 1000), data: images };
  }

  private async downloadImage(
    url: string,
    operation: 'generation' | 'editing'
  ): Promise<string> {
    // No auth headers — the OSS signature in the query string is
    // self-contained (live-probed 2026-10-24: bare node fetch → 200, and the
    // links stay re-fetchable, unlike hunyuan v3.5's single-use links).
    const download = await this.fetchFn(url);
    if (!download.ok) {
      throw new Error(
        `QwenCloud image download failed (${download.status}): ${(await download.text()).slice(0, 200)}`
      );
    }
    return Buffer.from(await download.arrayBuffer()).toString('base64');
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
            lastUsage ? qwencloudSseUsageToWire(lastUsage) : undefined
          );
        }
      }
    }

    if (!finished) {
      // Stream ended without a finish_reason; close politely with what we have.
      yield chunk({}, 'stop', lastUsage ? qwencloudSseUsageToWire(lastUsage) : undefined);
    }
  }
}

/** Usage → wire shape, carrying the audio-token detail block when upstream
 *  meters one (Part C, PC-10 — the omni chat lanes). */
function qwencloudSseUsageToWire(usage: QwencloudSseUsage): Record<string, unknown> {
  return {
    prompt_tokens: usage.prompt_tokens,
    completion_tokens: usage.completion_tokens,
    ...(usage.prompt_tokens_details !== undefined
      ? { prompt_tokens_details: usage.prompt_tokens_details }
      : {})
  };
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
    // Part C C-2: audio content parts translate to the data-URL input_audio
    // dialect; plain-string traffic rides untouched (PC-2 back-compat).
    messages: chatMessagesToQwencloudAudioDialect(request.messages),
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
  // is only sent for qwen3 model ids. The omni chat lane is excluded — the
  // live-pinned wire (2026-10-27) carries no enable_thinking on omni ids.
  if (isQwenThinkingModel(request.providerModel) && !isQwenOmniModel(request.providerModel)) {
    body.enable_thinking = true;
  }

  return body;
}

function isQwenThinkingModel(providerModel: string): boolean {
  return /^qwen3[\d.-]/i.test(providerModel);
}

/** The audio-chat omni family (Part C C-2) — thinking rides upstream default. */
function isQwenOmniModel(providerModel: string): boolean {
  return /^qwen3[\d.]*-omni/i.test(providerModel);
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

/** quality/output_format have no upstream knob — honest 400 before any draw. */
function assertNoQwencloudImageExtras(
  request: ProviderImageGenerationRequest,
  operation: 'generation' | 'editing'
): void {
  if (request.quality !== undefined) {
    throw new InvalidRequestError(
      `QwenCloud image ${operation} does not support the "quality" parameter — the multimodal-generation endpoint has no quality knob ` +
        '(higher fidelity rides the per-model resolution tiers, e.g. qwen-image-3.0-pro 2K output, not a flag) — see docs/QWENCLOUD-GUIDE.md.'
    );
  }
  if (request.outputFormat !== undefined) {
    throw new InvalidRequestError(
      `QwenCloud image ${operation} does not support the "output_format" parameter — images always come back as PNG ` +
        '— see docs/QWENCLOUD-GUIDE.md.'
    );
  }
}

function qwencloudImageParameters(
  request: ProviderImageGenerationRequest
): { parameters: Record<string, unknown> } {
  const parameters: Record<string, unknown> = {};
  if (request.size !== undefined) {
    // Both "WxH" (the OpenAI surface) and the native "W*H" are accepted;
    // the vendor's per-family area bounds (512²–2048² … 2560², wan by total
    // pixels) reject out-of-range sizes with precise messages.
    parameters.size = normalizeQwencloudImageSize(request.size);
  }
  if (request.n !== undefined) {
    parameters.n = request.n;
  }
  return { parameters };
}

function normalizeQwencloudImageSize(size: string): string {
  const match = /^(\d+)[x*](\d+)$/.exec(size.trim());
  if (!match) {
    throw new InvalidRequestError(
      `Invalid size "${size}" for QwenCloud image generation — expected "width*height" (or "widthxheight"), e.g. "1024*1024" ` +
        '— see docs/QWENCLOUD-GUIDE.md.'
    );
  }
  return `${match[1]}*${match[2]}`;
}

function normalizeQwencloudImageReference(reference: string, index: number): string {
  const trimmed = reference.trim();
  if (!trimmed) {
    throw new InvalidRequestError(
      `Blank image reference at index ${index} — pass base64 image data (or a "data:"/"http(s)://" URL) ` +
        'per reference — see docs/QWENCLOUD-GUIDE.md.'
    );
  }
  if (trimmed.startsWith('data:') || /^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  // Raw base64 rides as a PNG data URL — the live-verified wire form
  // (2026-10-24: data:image/png;base64 references green on both qwen-image
  // edit lanes).
  return `data:image/png;base64,${trimmed}`;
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

// Audio dialect constants (audio Phase 2, spec #8; live-pinned 2026-10-27).
// The 17 system voices live on the docs' voices page; Cherry is the probe
// voice the injected gateway default `alloy` maps to. The ASR data-URL mime
// comes from the upload's content-type (filename extension fallback) —
// upstream validates the audio format itself.
const QWENCLOUD_TTS_DEFAULT_VOICE = 'Cherry';

function qwencloudAsrMime(file: {
  data: Uint8Array;
  filename?: string;
  contentType?: string;
}): string {
  const mime = (file.contentType ?? '').toLowerCase();
  if (mime.startsWith('audio/') || mime === 'video/mp4') {
    return mime;
  }
  const extensionToMime: Record<string, string> = {
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    m4a: 'audio/mp4',
    mp4: 'video/mp4',
    aac: 'audio/aac',
    opus: 'audio/opus',
    ogg: 'audio/ogg',
    flac: 'audio/flac',
    webm: 'audio/webm',
    amr: 'audio/amr'
  };
  const extension = (file.filename ?? '').toLowerCase().split('.').pop() ?? '';
  const derived = extensionToMime[extension];
  if (derived) {
    return derived;
  }
  throw new InvalidRequestError(
    `QwenCloud transcription could not determine the audio format (content-type "${file.contentType ?? 'none'}", ` +
      `filename "${file.filename ?? 'none'}") — pass a file part with an audio/* content-type or a recognized ` +
      'extension (mp3/wav/m4a/aac/opus/ogg/flac/webm) — see docs/QWENCLOUD-GUIDE.md.'
  );
}
