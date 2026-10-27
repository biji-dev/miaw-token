import { InvalidRequestError, ProviderCredentialMissingError } from './errors.js';
import { chatMessagesToOpenAiAudioDialect } from './chat-content-parts.js';
import type {
  OpenAITranscriptionResponse,
  ProviderAdapter,
  ProviderChatCompletionRequest,
  ProviderCredential,
  ProviderModelListRequest,
  ProviderSpeechRequest,
  ProviderSpeechResult,
  ProviderStreamEvent,
  ProviderTextResult,
  ProviderTranscriptionRequest
} from './types.js';

export const MIMO_PROVIDER_ID = 'mimo';
export const MIMO_DEFAULT_BASE_URL = 'https://api.xiaomimimo.com/v1';

type FetchLike = typeof fetch;

export interface MimoProviderOptions {
  /** OpenAI-compatible base URL override (defaults to https://api.xiaomimimo.com/v1). */
  baseUrl?: string;
  fetch?: FetchLike;
  now?: () => number;
}

type MimoSseUsage = {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_tokens_details?: { audio_tokens?: number };
};

interface MimoChunk {
  id?: string;
  model?: string;
  choices?: Array<{
    delta?: { content?: unknown; reasoning_content?: unknown };
    finish_reason?: string | null;
  }>;
  usage?: MimoSseUsage | null;
}

export class MimoProvider implements ProviderAdapter {
  readonly id = MIMO_PROVIDER_ID;
  // Chat-audio-input dialect (audio roadmap Part C, C-2): verbatim OpenAI
  // input_audio b64+format — V2.6 landed NATIVELY for chat (live-pinned
  // 2026-10-27 on mimo-v2.6-flash: audio_tokens 22, transcript verbatim;
  // the no-text-part rule is the V2.5 ASR lane's, not chat's).
  readonly supportsAudioInput = true;
  private readonly baseUrl: string;
  private readonly fetchFn: FetchLike;
  private readonly now: () => number;

  constructor(options: MimoProviderOptions = {}) {
    this.baseUrl = (options.baseUrl ?? MIMO_DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.fetchFn = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
  }

  async chatCompletion(request: ProviderChatCompletionRequest): Promise<ProviderTextResult> {
    const credential = assertMimoCredential(request.credential);
    const response = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: createMimoHeaders(credential),
      body: JSON.stringify(createMimoChatBody(request, false))
    });

    if (!response.ok) {
      throw new Error(`MiMo request failed (${response.status}): ${await response.text()}`);
    }

    const data = (await response.json()) as {
      id?: string;
      model?: string;
      choices?: Array<{ message?: { content?: string } }>;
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
        // V2.6 chat meters audio input tokens (live 2026-10-27: 22 on the
        // marigold fixture) — surfaced for the Part C battery (PC-10).
        ...(data.usage?.prompt_tokens_details?.audio_tokens !== undefined
          ? { audioInputTokens: data.usage.prompt_tokens_details.audio_tokens }
          : {})
      }
    };
  }

  async *streamChatCompletion(
    request: ProviderChatCompletionRequest
  ): AsyncIterable<ProviderStreamEvent> {
    const credential = assertMimoCredential(request.credential);
    const response = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: createMimoHeaders(credential),
      body: JSON.stringify(createMimoChatBody(request, true))
    });

    const contentType = response.headers.get('content-type') ?? '';

    if (!response.ok) {
      throw new Error(`MiMo request failed (${response.status}): ${await response.text()}`);
    }

    if (!contentType.includes('text/event-stream')) {
      // Some errors arrive as a 200 JSON body instead of an SSE stream.
      throw new Error(`MiMo stream failed (${response.status}): ${await response.text()}`);
    }

    yield* this.parseMimoSse(response, request.providerModel);
  }

  async listModels(request: ProviderModelListRequest): Promise<string[]> {
    if (!request.credential) {
      return [];
    }

    const response = await this.fetchFn(`${this.baseUrl}/models`, {
      headers: createMimoHeaders(request.credential)
    });

    if (!response.ok) {
      throw new Error(`MiMo model list failed (${response.status}): ${await response.text()}`);
    }

    const data = (await response.json()) as { data?: Array<{ id?: unknown }> };
    return (data.data ?? [])
      .map((model) => model.id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
  }

  /**
   * TTS on the chat-completions dialect (audio Phase 2, roadmap spec #7;
   * live-pinned on our key 2026-10-27): the synthesis text rides an
   * **assistant**-role message (the trap — user-role text 400s), an optional
   * user message carries the style instruction (the gateway `instructions`
   * maps there), and the request-level `audio:{voice, format}` selects the
   * voice + container. The reply's `choices[0].message.audio.data` (b64,
   * RIFF PCM16 mono 24kHz WAV when format "wav") unwraps to raw bytes with
   * the text `content` empty. response_format: "wav" only — pcm16 is the
   * headerless streaming container (honest 400, no transcoding); the
   * route-injected mp3 default 400s the same way. Voice set: the 8 built-ins
   * (冰糖/茉莉/苏打/白桦 zh, Mia/Chloe/Milo/Dean en) + `mimo_default`, to
   * which the gateway's injected `alloy` maps. speed has no knob.
   *
   * ⚠ RETIREMENT FLAG: the whole audio family rides the V2.5 series (the
   * V2.5 *text* models were retired 2026-10-21); the four audio ids still
   * served at wiring — re-verify on every probe round, park the lane the
   * day the ids die.
   */
  async speechGeneration(request: ProviderSpeechRequest): Promise<ProviderSpeechResult> {
    const credential = assertMimoCredential(request.credential);

    if (request.responseFormat !== undefined && request.responseFormat !== 'wav') {
      throw new InvalidRequestError(
        `Invalid response_format "${request.responseFormat}" for MiMo speech — the chat dialect's audio ` +
          'container is "wav" (RIFF PCM16 mono 24kHz); "pcm16" is the headerless streaming lane (a non-goal) ' +
          'and nothing else is served. Request "wav" explicitly — see docs/MIMO-GUIDE.md.'
      );
    }

    if (request.speed !== undefined) {
      throw new InvalidRequestError(
        'MiMo speech does not support the "speed" parameter — the chat dialect exposes no speed knob ' +
          '(style steering rides "instructions", which becomes the style user message) — see docs/MIMO-GUIDE.md.'
      );
    }

    const body = {
      model: request.providerModel,
      // Style instruction FIRST (user role), synthesis text LAST (assistant
      // role) — the documented message order; both live-probed 2026-10-27.
      messages: [
        ...(request.instructions !== undefined
          ? [{ role: 'user' as const, content: request.instructions }]
          : []),
        { role: 'assistant' as const, content: request.input }
      ],
      audio: {
        voice: request.voice === 'alloy' ? MIMO_TTS_DEFAULT_VOICE : request.voice,
        format: 'wav'
      }
    };

    const response = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: createMimoHeaders(credential),
      body: JSON.stringify(body)
    });

    if (!response.ok) {
      throw new Error(`MiMo TTS failed (${response.status}): ${await response.text()}`);
    }

    const data = (await response.json()) as {
      choices?: Array<{ message?: { audio?: { data?: unknown }; content?: unknown } }>;
    };
    const audioData = data.choices?.[0]?.message?.audio?.data;
    if (typeof audioData !== 'string' || audioData.length === 0) {
      throw new Error(`MiMo TTS returned no audio data: ${JSON.stringify(data).slice(0, 200)}`);
    }

    return {
      audio: new Uint8Array(Buffer.from(audioData, 'base64')),
      contentType: 'audio/wav'
    };
  }

  /**
   * ASR on the SAME chat-completions dialect (spec #7; live-pinned
   * 2026-10-27): a SINGLE user message whose content is one bare
   * `{type:"input_audio", input_audio:{data, format:"mp3"|"wav"}}` part —
   * NO text part (upstream 400s "ASR request must not include text parts;
   * text prompt is injected by the gateway"), so the gateway `prompt` (and
   * language/temperature, which the dialect has no knob for) honest-400.
   * The transcript rides `choices[0].message.content`; the usage block
   * meters audio_tokens + audio `seconds` and passes through on json.
   */
  async speechTranscription(request: ProviderTranscriptionRequest): Promise<OpenAITranscriptionResponse> {
    const credential = assertMimoCredential(request.credential);

    const format = request.responseFormat ?? 'json';
    if (format === 'srt' || format === 'vtt') {
      throw new InvalidRequestError(
        `MiMo transcription cannot produce "${format}" — the chat dialect answers a plain transcript with no ` +
          'timestamps. Use json or text — see docs/MIMO-GUIDE.md.'
      );
    }

    const audioFormat = mimoAsrInputFormat(request.file);
    if (request.language !== undefined || request.prompt !== undefined || request.temperature !== undefined) {
      throw new InvalidRequestError(
        'MiMo transcription does not support "language", "prompt", or "temperature" — the ASR chat dialect ' +
          'takes the audio part alone (upstream 400s any text part with "ASR request must not include text parts") ' +
          '— see docs/MIMO-GUIDE.md.'
      );
    }

    const response = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: createMimoHeaders(credential),
      body: JSON.stringify({
        model: request.providerModel,
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'input_audio',
                input_audio: {
                  data: Buffer.from(new Uint8Array(request.file.data)).toString('base64'),
                  format: audioFormat
                }
              }
            ]
          }
        ]
      })
    });

    if (!response.ok) {
      throw new Error(`MiMo transcription failed (${response.status}): ${await response.text()}`);
    }

    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>;
      usage?: Record<string, unknown>;
    };
    const content = data.choices?.[0]?.message?.content;
    if (typeof content !== 'string') {
      throw new Error(`MiMo transcription returned no text: ${JSON.stringify(data).slice(0, 200)}`);
    }
    if (format === 'text') {
      return { text: content };
    }
    return { text: content, ...(data.usage !== undefined ? { usage: data.usage } : {}) };
  }

  private async *parseMimoSse(response: Response, model: string): AsyncIterable<ProviderStreamEvent> {
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    const created = Math.floor(this.now() / 1000);
    const responseId = `chatcmpl-${crypto.randomUUID()}`;
    const baseChunk = { id: responseId, object: 'chat.completion.chunk', created, model };

    let buffer = '';
    let lastUsage: MimoSseUsage | undefined;
    let sentRole = false;
    // MiMo sends usage on a trailing choices-empty chunk AFTER the
    // finish_reason chunk (usage is null on the finish chunk itself), so the
    // closing chunk is deferred until [DONE] / end of stream.
    let finishReason: 'stop' | 'length' | null = null;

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

        let event: MimoChunk;
        try {
          event = JSON.parse(payload) as MimoChunk;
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

        // Thinking models (mimo-v2.6-* think by default) stream their
        // reasoning separately from the answer content.
        if (typeof delta?.reasoning_content === 'string' && delta.reasoning_content.length > 0) {
          yield chunk({ reasoning_content: delta.reasoning_content });
        }
        if (typeof delta?.content === 'string' && delta.content.length > 0) {
          yield chunk({ content: delta.content });
        }

        if (choice?.finish_reason === 'stop' || choice?.finish_reason === 'length') {
          finishReason = choice.finish_reason === 'length' ? 'length' : 'stop';
        }
      }
    }

    yield closingChunk();
  }
}

export function createMimoHeaders(credential: ProviderCredential): Record<string, string> {
  return {
    authorization: `Bearer ${credential.value}`,
    'content-type': 'application/json'
  };
}

function createMimoChatBody(
  request: ProviderChatCompletionRequest,
  stream: boolean
): Record<string, unknown> {
  return {
    model: request.providerModel,
    // Part C C-2: audio content parts ride the verbatim OpenAI input_audio
    // dialect (V2.6 chat is natively audio-capable); plain-string traffic
    // stays untouched (PC-2 back-compat).
    messages: chatMessagesToOpenAiAudioDialect(request.messages),
    temperature: request.temperature,
    max_tokens: request.maxTokens,
    stream
  };
}

function assertMimoCredential(credential: ProviderCredential | undefined): ProviderCredential {
  if (credential?.type === 'api-key' && credential.value) {
    return credential;
  }

  throw new ProviderCredentialMissingError(
    'MiMo credentials are missing. Set MIMO_API_KEY to an API key from ' +
      'platform.xiaomimimo.com before using this provider (see docs/MIMO-GUIDE.md).'
  );
}

// Audio dialect constants (audio Phase 2, spec #7; live-pinned 2026-10-27).
// The 8 built-in voices are 冰糖/茉莉/苏打/白桦 (zh) + Mia/Chloe/Milo/Dean
// (en); the injected gateway default `alloy` maps to the upstream's own
// neutral default.
const MIMO_TTS_DEFAULT_VOICE = 'mimo_default';

/** mp3|wav only — the ASR dialect's documented input enum, derived from the upload's content-type (filename extension as the fallback). */
function mimoAsrInputFormat(file: {
  data: Uint8Array;
  filename?: string;
  contentType?: string;
}): 'mp3' | 'wav' {
  const mime = (file.contentType ?? '').toLowerCase();
  if (mime === 'audio/mpeg' || mime === 'audio/mp3') {
    return 'mp3';
  }
  if (mime === 'audio/wav' || mime === 'audio/x-wav' || mime === 'audio/wave') {
    return 'wav';
  }
  const extension = (file.filename ?? '').toLowerCase().split('.').pop() ?? '';
  if (extension === 'mp3' || extension === 'wav') {
    return extension;
  }
  throw new InvalidRequestError(
    `MiMo transcription accepts mp3 and wav uploads only (got content-type "${file.contentType ?? 'none'}", ` +
      `filename "${file.filename ?? 'none'}") — the ASR chat dialect's input_audio format enum is ` +
      '"mp3"|"wav" and the gateway does not transcode — see docs/MIMO-GUIDE.md.'
  );
}
