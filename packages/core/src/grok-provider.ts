import { normalizeChatFinishReason, toProviderToolCalls } from './openai-chat-sse.js';
import { InvalidRequestError, ProviderCredentialMissingError } from './errors.js';
import type {
  OpenAIImagesResponse,
  OpenAITranscriptionResponse,
  ProviderAdapter,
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

  /**
   * TTS (audio Phase 1, roadmap spec #2): xAI's model-less POST /v1/tts —
   * there is no `model` on the wire (the `grok/grok-tts` static is our named
   * catalog id, the zai-web/z-image precedent), and `language` is REQUIRED
   * upstream, so the provider always sends "auto" (the gateway surface has no
   * language knob). Live-pinned 2026-10-26: response is raw bytes with the
   * upstream content-type (mp3 = audio/mpeg ADTS layer III 128kbps 24kHz
   * mono); errors answer a plain {"error":"…"} envelope; speed outside
   * 0.7–1.5 is rejected upstream verbatim, so the honest 400 fires before
   * the wire (no clamping, roadmap decision #3).
   */
  async speechGeneration(request: ProviderSpeechRequest): Promise<ProviderSpeechResult> {
    const credential = assertGrokCredential(request.credential);

    if (request.instructions !== undefined) {
      throw new InvalidRequestError(
        'Grok TTS does not support the "instructions" parameter — xAI steers delivery through speech ' +
          'tags inside the text itself (see docs.x.ai audio docs). See docs/GROK-GUIDE.md.'
      );
    }

    if (request.speed !== undefined && (request.speed < GROK_TTS_MIN_SPEED || request.speed > GROK_TTS_MAX_SPEED)) {
      throw new InvalidRequestError(
        `Invalid speed ${request.speed} for Grok TTS — xAI accepts ${GROK_TTS_MIN_SPEED}–${GROK_TTS_MAX_SPEED} ` +
          '(no clamping; re-request within the range). See docs/GROK-GUIDE.md.'
      );
    }

    const response = await this.fetchFn(`${this.baseUrl}/tts`, {
      method: 'POST',
      headers: createGrokHeaders(credential),
      body: JSON.stringify({
        text: request.input,
        // The gateway's campaign default voice is OpenAI's "alloy"
        // (aggregator DEFAULT_SPEECH_VOICE) and is not an xAI voice — map
        // exactly that constant to xAI's own default "eve" so voice-less
        // requests work; every other voice passes through and an unknown id
        // 400s upstream ("Voice 'x' not found"), same posture as openai.
        voice_id: request.voice === 'alloy' ? 'eve' : request.voice,
        language: 'auto',
        output_format: {
          codec: translateGrokTtsCodec(request.responseFormat),
          sample_rate: GROK_TTS_SAMPLE_RATE
        },
        ...(request.speed !== undefined ? { speed: request.speed } : {})
      })
    });

    if (!response.ok) {
      throw new Error(`Grok TTS failed (${response.status}): ${await response.text()}`);
    }

    return {
      audio: new Uint8Array(await response.arrayBuffer()),
      contentType: response.headers.get('content-type') ?? 'audio/mpeg'
    };
  }

  /**
   * ASR (audio Phase 1, roadmap spec #2): multipart POST /v1/stt. The file
   * part rides LAST (xAI's documented constraint). Live-pinned 2026-10-26:
   * the envelope is {text, language, duration, words:[{text,start,end}]} —
   * words[] kept on json (roadmap decision #4), verbose_json synthesizes
   * per-word segments, srt/vtt render gateway-side from the words. Upstream
   * has no response_format field; prompt/temperature have no analog
   * (keyterms are the xAI biasing knob — not wired), so both honest-400.
   */
  async speechTranscription(request: ProviderTranscriptionRequest): Promise<OpenAITranscriptionResponse> {
    const credential = assertGrokCredential(request.credential);

    if (request.prompt !== undefined) {
      throw new InvalidRequestError(
        'Grok transcription does not support the "prompt" parameter — xAI biases recognition with the ' +
          'repeatable "keyterm" field instead (not wired on this gateway). See docs/GROK-GUIDE.md.'
      );
    }
    if (request.temperature !== undefined) {
      throw new InvalidRequestError(
        'Grok transcription does not support the "temperature" parameter — the xAI STT API has no ' +
          'sampling knob. See docs/GROK-GUIDE.md.'
      );
    }

    const form = new FormData();
    form.append('model', request.providerModel);
    if (request.language !== undefined) {
      form.append('language', request.language);
    }
    // Copy-wrapped so the Blob part is Uint8Array<ArrayBuffer> (the hub
    // type's buffer is ArrayBufferLike, which Blob rejects).
    form.append(
      'file',
      new Blob([new Uint8Array(request.file.data)], {
        type: request.file.contentType ?? 'application/octet-stream'
      }),
      request.file.filename ?? 'audio'
    );

    const response = await this.fetchFn(`${this.baseUrl}/stt`, {
      method: 'POST',
      headers: { authorization: `Bearer ${credential.value}` },
      body: form
    });

    if (!response.ok) {
      throw new Error(`Grok transcription failed (${response.status}): ${await response.text()}`);
    }

    const data = (await response.json()) as {
      text?: unknown;
      language?: unknown;
      duration?: unknown;
      words?: Array<{ text?: unknown; start?: unknown; end?: unknown }>;
    };
    if (typeof data.text !== 'string') {
      throw new Error(`Grok transcription returned no text: ${JSON.stringify(data)}`);
    }

    const words = normalizeGrokWords(data.words);
    const format = request.responseFormat ?? 'json';
    if (format === 'text') {
      return { text: data.text };
    }
    if (format === 'srt' || format === 'vtt') {
      return { text: renderGrokCueSheet(words, data.text, format) };
    }
    if (format === 'verbose_json') {
      return {
        text: data.text,
        ...(typeof data.language === 'string' ? { language: data.language } : {}),
        ...(typeof data.duration === 'number' ? { duration: data.duration } : {}),
        segments: words.map((word, index) => ({
          id: index,
          start: word.start,
          end: word.end,
          text: word.text
        })),
        words
      };
    }
    return {
      text: data.text,
      ...(typeof data.language === 'string' ? { language: data.language } : {}),
      ...(typeof data.duration === 'number' ? { duration: data.duration } : {}),
      ...(words.length > 0 ? { words } : {})
    };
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

// xAI TTS dialect constants (audio Phase 1; live-pinned 2026-10-26 — the
// /v1/tts caps page documents the codec set and speed range, and upstream
// enforces both: {"error":"speed must be between 0.7 and 1.5"}). The gateway
// surface mirrors the OpenAI format enum, so exactly the three OpenAI-common
// codecs are honored; xAI's native mulaw/alaw (and opus/aac/flac) fall
// outside it and honest-400 naming the set (no server-side transcoding,
// roadmap decision #3) — the route schema rejects them before the provider.
const GROK_TTS_CODECS = ['mp3', 'wav', 'pcm'] as const;
const GROK_TTS_MIN_SPEED = 0.7;
const GROK_TTS_MAX_SPEED = 1.5;
// Matches the OpenAI mp3/wav profile (ADTS layer III 128kbps 24kHz mono) —
// sent explicitly so the output profile is deterministic per request.
const GROK_TTS_SAMPLE_RATE = 24000;

function translateGrokTtsCodec(responseFormat: string | undefined): string {
  const codec = responseFormat ?? 'mp3';
  if ((GROK_TTS_CODECS as readonly string[]).includes(codec)) {
    return codec;
  }
  throw new InvalidRequestError(
    `Invalid response_format "${codec}" for Grok TTS — the gateway speaks mp3, wav and pcm on this route ` +
      '(xAI-native mulaw/alaw and opus/aac/flac are not wired; no server-side transcoding). See docs/GROK-GUIDE.md.'
  );
}

type GrokWord = { text: string; start: number; end: number };

/** words[] entries with all three required fields, in order — junk dropped. */
function normalizeGrokWords(words: Array<{ text?: unknown; start?: unknown; end?: unknown }> | undefined): GrokWord[] {
  return (words ?? []).filter(
    (word): word is { text: string; start: number; end: number } =>
      typeof word.text === 'string' &&
      word.text.length > 0 &&
      typeof word.start === 'number' &&
      typeof word.end === 'number'
  );
}

function formatGrokTimestamp(seconds: number, msSeparator: ',' | '.'): string {
  const whole = Math.floor(seconds);
  const ms = Math.round((seconds - whole) * 1000);
  const hh = String(Math.floor(whole / 3600)).padStart(2, '0');
  const mm = String(Math.floor((whole % 3600) / 60)).padStart(2, '0');
  const ss = String(whole % 60).padStart(2, '0');
  return `${hh}:${mm}:${ss}${msSeparator}${String(ms).padStart(3, '0')}`;
}

/**
 * srt/vtt cue rendering from xAI's per-word timestamps (the only granularity
 * upstream provides — no phrase segmentation is invented). Empty/absent
 * words[] degrade to a single full-text cue when timestamps exist, else the
 * bare text.
 */
function renderGrokCueSheet(words: GrokWord[], text: string, format: 'srt' | 'vtt'): string {
  const cues: Array<{ start: number; end: number; text: string }> =
    words.length > 0 ? words.map((word) => ({ start: word.start, end: word.end, text: word.text })) : [];

  if (cues.length === 0) {
    return text;
  }

  const lines: string[] = [];
  if (format === 'vtt') {
    lines.push('WEBVTT', '');
  }
  const msSeparator = format === 'srt' ? ',' : '.';
  cues.forEach((cue, index) => {
    if (format === 'srt') {
      lines.push(String(index + 1));
    }
    lines.push(
      `${formatGrokTimestamp(cue.start, msSeparator)} --> ${formatGrokTimestamp(cue.end, msSeparator)}`,
      cue.text,
      ''
    );
  });
  return lines.join('\n');
}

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
