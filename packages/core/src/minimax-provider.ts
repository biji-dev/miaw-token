import { InvalidRequestError, ProviderCredentialMissingError } from './errors.js';
import {
  createVendorAnthropicHeaders,
  deriveAnthropicBaseUrl,
  parseAnthropicSseStream,
  toProviderTextResult,
  VendorAnthropicMessageResponse
} from './anthropic-sse.js';
import { normalizeChatFinishReason, toProviderToolCalls } from './openai-chat-sse.js';
import type {
  OpenAIImagesResponse,
  ProviderAdapter,
  ProviderAnthropicMessageRequest,
  ProviderChatCompletionRequest,
  ProviderCredential,
  ProviderId,
  ProviderImageEditRequest,
  ProviderImageGenerationRequest,
  ProviderModelListRequest,
  ProviderSpeechRequest,
  ProviderSpeechResult,
  ProviderStreamEvent,
  ProviderTextResult
} from './types.js';

export const MINIMAX_PROVIDER_ID = 'minimax';
// International PAYG gateway (platform.minimax.io keys; CN accounts use the
// minimaxi.com family and stay out of scope for this connector). MiniMax also
// publishes a Responses endpoint on this base — documented as a follow-up
// surface in docs/MINIMAX-GUIDE.md, not wired here.
export const MINIMAX_DEFAULT_BASE_URL = 'https://api.minimax.io/v1';
// Anthropic-compatible surface (live-verified 2026-10-05): full surface
// incl. prompt caching (on by default) and its own /v1/models list.
// Capitalized native ids pass through (MiniMax-M3 / MiniMax-M2.7 echoed
// verbatim); claude-* names map upstream to MiniMax-M3 (echoed as the
// native id) — documented, not used by the gateway. Thinking arrives as
// proper Anthropic thinking blocks (no inline <think> on this surface).
export const MINIMAX_ANTHROPIC_BASE_URL = 'https://api.minimax.io/anthropic';
// Curated to MiniMax's current M-series chat ids — live /models verified
// 2026-10-02: the catalog carries 8 CAPITALIZED ids (MiniMax-M2, M2.1,
// M2.1-highspeed, M2.5, M2.5-highspeed, M2.7, M2.7-highspeed, M3). The
// chat endpoint accepts ids case-insensitively but echoes canonical casing,
// so the allowlist must match exactly or the dynamic sync filters everything
// out. M2.5 and below stay un-curated (legacy generations); the highspeed
// variants stay out too (the curated pair is the task scope — widen the
// allowlist to serve them).
export const MINIMAX_CURATED_MODELS = ['MiniMax-M3', 'MiniMax-M2.7'];

type FetchLike = typeof fetch;

export interface MinimaxProviderOptions {
  /** OpenAI-compatible base URL override (defaults to https://api.minimax.io/v1). */
  baseUrl?: string;
  /** Anthropic-compatible base URL override (defaults to <baseUrl>/anthropic). */
  anthropicBaseUrl?: string;
  fetch?: FetchLike;
  now?: () => number;
  /**
   * Credential-missing message override. The Token Plan twin connector
   * restyles this; the default text stays byte-identical to the PAYG surface.
   */
  credentialHint?: string;
}

type MinimaxSseUsage = {
  prompt_tokens?: number;
  completion_tokens?: number;
};

interface MinimaxChunk {
  id?: string;
  model?: string;
  choices?: Array<{
    delta?: { content?: unknown; reasoning_content?: unknown; tool_calls?: unknown };
    finish_reason?: string | null;
  }>;
  usage?: MinimaxSseUsage | null;
}

export class MinimaxProvider implements ProviderAdapter {
  // Widened to ProviderId so the minimax-token-plan subclass can re-declare
  // its own id (both connectors share this protocol implementation).
  readonly id: ProviderId = MINIMAX_PROVIDER_ID;
  // Tools ride both surfaces: /anthropic passes Anthropic tools/tool_choice
  // through verbatim; the chat body forwards OpenAI-shaped tools.
  readonly supportsTools = true;
  private readonly baseUrl: string;
  private readonly anthropicBaseUrl: string;
  private readonly fetchFn: FetchLike;
  private readonly now: () => number;
  private readonly credentialHint: string;

  constructor(options: MinimaxProviderOptions = {}) {
    this.baseUrl = (options.baseUrl ?? MINIMAX_DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.anthropicBaseUrl = (options.anthropicBaseUrl ?? deriveAnthropicBaseUrl(this.baseUrl)).replace(
      /\/+$/,
      ''
    );
    this.fetchFn = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
    this.credentialHint = options.credentialHint ?? MINIMAX_CREDENTIAL_HINT;
  }

  async chatCompletion(request: ProviderChatCompletionRequest): Promise<ProviderTextResult> {
    const credential = assertMinimaxCredential(request.credential, this.credentialHint);
    const response = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: createMinimaxHeaders(credential),
      body: JSON.stringify(createMinimaxChatBody(request, false))
    });

    if (!response.ok) {
      throw new Error(`Minimax request failed (${response.status}): ${await response.text()}`);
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
      content: stripThinkBlock(data.choices?.[0]?.message?.content ?? ''),
      usage: {
        inputTokens: data.usage?.prompt_tokens,
        outputTokens: data.usage?.completion_tokens
      },
      toolCalls: toProviderToolCalls(data.choices?.[0]?.message?.tool_calls),
      finishReason: normalizeChatFinishReason(data.choices?.[0]?.finish_reason)
    };
  }

  /**
   * Native Anthropic path (zai-subscription pattern): POSTs to MiniMax's
   * /anthropic surface, so /v1/messages requests skip the generic
   * messages→chatCompletion translation. Capitalized native ids pass
   * through; claude-* names map upstream to MiniMax-M3 (documented, not
   * sent). Thinking arrives as Anthropic thinking blocks — no inline
   * <think> splitting needed on this surface.
   */
  async messages(request: ProviderAnthropicMessageRequest): Promise<ProviderTextResult> {
    const credential = assertMinimaxCredential(request.credential, this.credentialHint);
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
      throw new Error(`Minimax messages request failed (${response.status}): ${await response.text()}`);
    }

    return toProviderTextResult(
      (await response.json()) as VendorAnthropicMessageResponse,
      request.providerModel
    );
  }

  /**
   * Native streaming Anthropic path: passes MiniMax's own SSE lifecycle
   * (message_start → ping → thinking/signature/text blocks → message_stop)
   * through verbatim instead of synthesizing a buffered pseudo-stream.
   */
  async *streamMessages(
    request: ProviderAnthropicMessageRequest
  ): AsyncIterable<ProviderStreamEvent> {
    const credential = assertMinimaxCredential(request.credential, this.credentialHint);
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
      throw new Error(`Minimax messages request failed (${response.status}): ${await response.text()}`);
    }

    if (!contentType.includes('text/event-stream')) {
      // Some errors arrive as a 200 JSON body instead of an SSE stream.
      throw new Error(`Minimax message stream failed (${response.status}): ${await response.text()}`);
    }

    yield* parseAnthropicSseStream(response);
  }

  async *streamChatCompletion(
    request: ProviderChatCompletionRequest
  ): AsyncIterable<ProviderStreamEvent> {
    const credential = assertMinimaxCredential(request.credential, this.credentialHint);
    const response = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: createMinimaxHeaders(credential),
      body: JSON.stringify(createMinimaxChatBody(request, true))
    });

    const contentType = response.headers.get('content-type') ?? '';

    if (!response.ok) {
      throw new Error(`Minimax request failed (${response.status}): ${await response.text()}`);
    }

    if (!contentType.includes('text/event-stream')) {
      // Some errors arrive as a 200 JSON body instead of an SSE stream.
      throw new Error(`Minimax stream failed (${response.status}): ${await response.text()}`);
    }

    yield* this.parseMinimaxSse(response, request.providerModel);
  }

  async listModels(request: ProviderModelListRequest): Promise<string[]> {
    if (!request.credential) {
      return [];
    }

    const response = await this.fetchFn(`${this.baseUrl}/models`, {
      headers: createMinimaxHeaders(request.credential)
    });

    if (!response.ok) {
      throw new Error(`Minimax model list failed (${response.status}): ${await response.text()}`);
    }

    const data = (await response.json()) as { data?: Array<{ id?: unknown }> };
    return (data.data ?? [])
      .map((model) => model.id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
  }

  /**
   * Image generation on MiniMax's own /v1/image_generation endpoint (model
   * image-01) — the OpenAI-images gateway shape translates provider-side:
   * size WxH snaps to MiniMax's 8-value aspect_ratio set, response_format
   * b64_json maps to MiniMax's 'base64' enum. The envelope is MiniMax's own
   * (data.image_base64 / data.image_urls + metadata + base_resp), not
   * OpenAI's.
   */
  async imageGeneration(request: ProviderImageGenerationRequest): Promise<OpenAIImagesResponse> {
    const credential = assertMinimaxCredential(request.credential, this.credentialHint);

    if (request.quality !== undefined) {
      throw new InvalidRequestError(
        'Minimax image generation does not support the "quality" parameter — image-01 has no quality knob. ' +
          'Express size as "WxH": the gateway translates it to aspect_ratio (1:1, 16:9, 4:3, 3:2, 2:3, 3:4, 9:16, 21:9) — ' +
          'see docs/MINIMAX-GUIDE.md.'
      );
    }

    const aspectRatio = request.size ? translateMinimaxImageAspectRatio(request.size) : undefined;

    return this.exchangeMinimaxImage(
      credential,
      {
        model: request.providerModel,
        prompt: request.prompt,
        ...(request.n ? { n: request.n } : {}),
        ...(request.responseFormat
          ? { response_format: request.responseFormat === 'b64_json' ? 'base64' : 'url' }
          : {}),
        ...(aspectRatio ? { aspect_ratio: aspectRatio } : {}),
        ...(request.outputFormat ? { output_format: request.outputFormat } : {})
      },
      'generation'
    );
  }

  /**
   * Identity-preserving image editing on the SAME /v1/image_generation
   * endpoint (edit-campaign E2): one subject_reference [{type: 'character',
   * image_file}] rides the generation body. Live-pinned 2026-10-13:
   * image_file accepts a data-URL or public http(s) URL (raw base64 is
   * rejected upstream as a URL — in-band 1000 "disallowed image url");
   * exactly one reference (in-band 2013 "image_reference must be one");
   * invalid reference bytes → in-band 2013 "the image format is not
   * supported". n / response_format / aspect_ratio / output_format follow
   * generation semantics.
   */
  async imageEdit(request: ProviderImageEditRequest): Promise<OpenAIImagesResponse> {
    const credential = assertMinimaxCredential(request.credential, this.credentialHint);

    if (request.quality !== undefined) {
      throw new InvalidRequestError(
        'Minimax image editing does not support the "quality" parameter — image-01 has no quality knob. ' +
          'Express size as "WxH": the gateway translates it to aspect_ratio (1:1, 16:9, 4:3, 3:2, 2:3, 3:4, 9:16, 21:9) — ' +
          'see docs/MINIMAX-GUIDE.md.'
      );
    }

    if (request.mask !== undefined) {
      throw new InvalidRequestError(
        'Minimax image editing does not support the "mask" parameter — edits are identity-preserving ' +
          'subject_reference i2i: the single reference image keeps its subject while the prompt re-imagines ' +
          'the scene, and upstream has no region mask. See docs/MINIMAX-GUIDE.md.'
      );
    }

    const aspectRatio = request.size
      ? translateMinimaxImageAspectRatio(request.size, 'editing')
      : undefined;

    const references = typeof request.image === 'string' ? [request.image] : request.image;
    if (references.length === 0) {
      throw new InvalidRequestError(
        'Minimax image editing needs exactly one image reference — "image" was empty. Pass base64 image ' +
          'data (or a "data:"/"http(s)://" URL) as the single reference; its subject is preserved while the ' +
          'prompt re-imagines the scene — see docs/MINIMAX-GUIDE.md.'
      );
    }
    if (references.length > 1) {
      throw new InvalidRequestError(
        `Too many image references for Minimax image editing — ${references.length} provided, exactly 1 ` +
          'accepted (upstream: "image_reference must be one"). Edit one reference per request — ' +
          'see docs/MINIMAX-GUIDE.md.'
      );
    }

    return this.exchangeMinimaxImage(
      credential,
      {
        model: request.providerModel,
        prompt: request.prompt,
        subject_reference: [
          { type: 'character', image_file: normalizeMinimaxSubjectReference(references[0]) }
        ],
        ...(request.n ? { n: request.n } : {}),
        ...(request.responseFormat
          ? { response_format: request.responseFormat === 'b64_json' ? 'base64' : 'url' }
          : {}),
        ...(aspectRatio ? { aspect_ratio: aspectRatio } : {}),
        ...(request.outputFormat ? { output_format: request.outputFormat } : {})
      },
      'editing'
    );
  }

  /**
   * Shared /image_generation exchange for generation and subject_reference
   * editing: POST, HTTP-status error, MiniMax's in-band base_resp error
   * channel (failures arrive on HTTP 200 with status_code ≠ 0 — e.g. 1026
   * sensitive content, 2013 invalid params, 1004 auth), then the envelope →
   * OpenAI-images mapping (data.image_base64 / data.image_urls → data[]
   * b64_json/url; created synthesized — MiniMax sends none).
   */
  private async exchangeMinimaxImage(
    credential: ProviderCredential,
    body: Record<string, unknown>,
    operation: 'generation' | 'editing'
  ): Promise<OpenAIImagesResponse> {
    const response = await this.fetchFn(`${this.baseUrl}/image_generation`, {
      method: 'POST',
      headers: createMinimaxHeaders(credential),
      body: JSON.stringify(body)
    });

    if (!response.ok) {
      throw new Error(`Minimax image ${operation} failed (${response.status}): ${await response.text()}`);
    }

    const data = (await response.json()) as {
      created?: number;
      data?: { image_base64?: unknown; image_urls?: unknown };
      base_resp?: { status_code?: unknown; status_msg?: unknown };
    };

    // MiniMax reports some failures in-band: HTTP 200 with a non-zero
    // base_resp.status_code (the chat-envelope convention — e.g. 1026
    // sensitive-content, 2013 invalid params, 1008 balance).
    const statusCode = data.base_resp?.status_code;
    if (typeof statusCode === 'number' && statusCode !== 0) {
      const statusMsg =
        typeof data.base_resp?.status_msg === 'string'
          ? data.base_resp.status_msg
          : JSON.stringify(data.base_resp);
      throw new Error(`Minimax image ${operation} failed (${statusCode}): ${statusMsg}`);
    }

    const base64List = Array.isArray(data.data?.image_base64)
      ? data.data.image_base64.filter((item): item is string => typeof item === 'string')
      : [];
    const urlList = Array.isArray(data.data?.image_urls)
      ? data.data.image_urls.filter((item): item is string => typeof item === 'string')
      : [];

    return {
      created: typeof data.created === 'number' ? data.created : Math.floor(this.now() / 1000),
      data: [
        ...base64List.map((b64) => ({ b64_json: b64 })),
        ...urlList.map((url) => ({ url }))
      ]
    };
  }

  /**
   * TTS (audio Phase 1, roadmap spec #5): POST /v1/t2a_v2 — MiniMax's own
   * speech dialect. Live-pinned 2026-10-26: the model enum accepts the full
   * documented 8-id set (speech-2.8-hd verified live, 2.6-hd/02-hd/02-turbo
   * too); `voice_setting.voice_id` is REQUIRED (model+text alone answers
   * in-band 2013 "invalid params, empty field"); the response carries the
   * audio as **hex** in `data.audio` (hex, NOT base64 — the roadmap's pin)
   * which is decoded provider-side to bytes (roadmap decision #4); errors
   * ride `base_resp` in-band on HTTP 200 (the chat-envelope convention);
   * `extra_info` carries the meter (`usage_characters`, audio_length,
   * sample_rate 32000, bitrate 128000). speed range [0.5, 2.0] per the API
   * reference (upstream clamps out-of-range silently — the service_tier
   * precedent — so the honest 400 fires pre-wire). The gateway's injected
   * default voice `alloy` maps to the verified English system voice.
   */
  async speechGeneration(request: ProviderSpeechRequest): Promise<ProviderSpeechResult> {
    const credential = assertMinimaxCredential(request.credential, this.credentialHint);

    if (request.instructions !== undefined) {
      throw new InvalidRequestError(
        'Minimax TTS does not support the "instructions" parameter — t2a_v2 takes plain text with per-voice ' +
          'delivery baked into the voice_id. See docs/MINIMAX-GUIDE.md.'
      );
    }
    if (
      request.speed !== undefined &&
      (request.speed < MINIMAX_TTS_MIN_SPEED || request.speed > MINIMAX_TTS_MAX_SPEED)
    ) {
      throw new InvalidRequestError(
        `Invalid speed ${request.speed} for Minimax TTS — t2a_v2 accepts ` +
          `${MINIMAX_TTS_MIN_SPEED}–${MINIMAX_TTS_MAX_SPEED} (upstream clamps silently; the gateway refuses ` +
          'instead). See docs/MINIMAX-GUIDE.md.'
      );
    }

    const format = validateMinimaxTtsFormat(request.responseFormat);

    const response = await this.fetchFn(`${this.baseUrl}/t2a_v2`, {
      method: 'POST',
      headers: createMinimaxHeaders(credential),
      body: JSON.stringify({
        model: request.providerModel,
        text: request.input,
        voice_setting: {
          voice_id: request.voice === 'alloy' ? MINIMAX_TTS_DEFAULT_VOICE : request.voice,
          ...(request.speed !== undefined ? { speed: request.speed } : {})
        },
        audio_setting: { format }
      })
    });

    if (!response.ok) {
      throw new Error(`Minimax TTS failed (${response.status}): ${await response.text()}`);
    }

    const data = (await response.json()) as {
      data?: { audio?: unknown };
      base_resp?: { status_code?: unknown; status_msg?: unknown };
    };

    // In-band error channel: HTTP 200 with a non-zero base_resp.status_code
    // (live-proven 2013 param-missing; 1026 sensitive-content et al).
    const statusCode = data.base_resp?.status_code;
    if (typeof statusCode === 'number' && statusCode !== 0) {
      const statusMsg =
        typeof data.base_resp?.status_msg === 'string'
          ? data.base_resp.status_msg
          : JSON.stringify(data.base_resp);
      throw new Error(`Minimax TTS failed (${statusCode}): ${statusMsg}`);
    }

    const audio = data.data?.audio;
    if (typeof audio !== 'string' || audio.length === 0) {
      throw new Error(`Minimax TTS returned no audio: ${JSON.stringify(data).slice(0, 200)}`);
    }

    return {
      audio: decodeHexBytes(audio),
      contentType: minimaxTtsContentType(format)
    };
  }

  /**
   * ASR is a deliberate non-goal for MiniMax (roadmap spec #5: live 404 on
   * /v1/audio/transcriptions, no speech ids in /models) — speechTranscription
   * stays undefined so the aggregator's structural gate honest-400s.
   */

  private async *parseMinimaxSse(
    response: Response,
    model: string
  ): AsyncIterable<ProviderStreamEvent> {
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    const created = Math.floor(this.now() / 1000);
    const responseId = `chatcmpl-${crypto.randomUUID()}`;
    const baseChunk = { id: responseId, object: 'chat.completion.chunk', created, model };

    let buffer = '';
    let lastUsage: MinimaxSseUsage | undefined;
    let sentRole = false;
    // Live-verified 2026-10-02: with stream_options.include_usage the usage
    // rides ONLY a trailing choices-empty chunk AFTER the finish_reason chunk
    // (content chunks carry usage: null), and the stream ENDS without
    // `data: [DONE]` — the post-loop closing chunk below carries the usage.
    // Some content chunks also merge the finish_reason into their last delta.
    let finishReason: 'stop' | 'length' | 'tool_calls' | 'content_filter' | null = null;
    // M3 has no upstream reasoning_content field: reasoning arrives INLINE in
    // the content deltas wrapped in a leading <think>…</think> block. Split it
    // out into reasoning_content deltas the way the kimi/hunyuan surfaces
    // stream it. Tags may split across chunk boundaries, so a holdback tail
    // waits for the next delta before being classified.
    const thinkOpen = '<think>';
    const thinkClose = '</think>';
    let inThink = false;
    let contentStarted = false;
    let pending = '';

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

        let event: MinimaxChunk;
        try {
          event = JSON.parse(payload) as MinimaxChunk;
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

        // M3 sends no upstream reasoning_content field — this only fires if a
        // future surface adds it. The real reasoning rides inline in content
        // wrapped in <think>…</think>, split out below.
        if (typeof delta?.reasoning_content === 'string' && delta.reasoning_content.length > 0) {
          yield chunk({ reasoning_content: delta.reasoning_content });
        }
        if (typeof delta?.content === 'string' && delta.content.length > 0) {
          pending += delta.content;
          while (true) {
            if (!contentStarted && !inThink) {
              if (pending.startsWith(thinkOpen)) {
                pending = pending.slice(thinkOpen.length);
                inThink = true;
                continue;
              }
              if (pending.length < thinkOpen.length && thinkOpen.startsWith(pending)) {
                break; // could still become "<think>" — wait for the next delta
              }
              contentStarted = true; // plain answer from the first char on
              continue;
            }
            if (inThink) {
              const closeAt = pending.indexOf(thinkClose);
              if (closeAt !== -1) {
                if (closeAt > 0) {
                  yield chunk({ reasoning_content: pending.slice(0, closeAt) });
                }
                pending = pending.slice(closeAt + thinkClose.length);
                inThink = false;
                contentStarted = true;
                continue;
              }
              let held = 0;
              for (
                let len = Math.min(thinkClose.length - 1, pending.length);
                len > 0;
                len--
              ) {
                if (thinkClose.startsWith(pending.slice(-len))) {
                  held = len;
                  break;
                }
              }
              const emitLen = pending.length - held;
              if (emitLen > 0) {
                yield chunk({ reasoning_content: pending.slice(0, emitLen) });
                pending = pending.slice(emitLen);
              }
              break;
            }
            // Content mode: everything pending is answer text.
            if (pending.length > 0) {
              yield chunk({ content: pending });
              pending = '';
            }
            break;
          }
        }

        // Tool-call fragments pass through VERBATIM — no accumulating, no
        // reshaping. The <think> splitter above never sees them (they carry
        // no `content`); the /v1/messages translator upstream accumulates.
        if (delta?.tool_calls !== undefined) {
          yield chunk({ tool_calls: delta.tool_calls });
        }

        const normalizedFinish = normalizeChatFinishReason(choice?.finish_reason);
        if (normalizedFinish !== undefined) {
          finishReason = normalizedFinish;
        }
      }
    }

    // Flush whatever the splitter was still holding — a partial closing tag,
    // or an unterminated <think> block when the stream was cut at the
    // max_tokens cap (live: MiniMax force-closes the tag, but a hard cut
    // may not leave one).
    if (pending.length > 0) {
      yield chunk(inThink ? { reasoning_content: pending } : { content: pending });
      pending = '';
    }

    yield closingChunk();
  }
}

export function createMinimaxHeaders(credential: ProviderCredential): Record<string, string> {
  return {
    authorization: `Bearer ${credential.value}`,
    'content-type': 'application/json'
  };
}

// M3 wraps its reasoning in a leading <think>…</think> inside the message
// content (live-verified 2026-10-02); return the answer-only text the way the
// kimi/hunyuan non-stream surfaces do. An unclosed block (budget fully eaten
// by reasoning at the max_tokens cap) yields an empty answer.
function stripThinkBlock(content: string): string {
  return content.replace(/^<think>[\s\S]*?(?:<\/think>\s*|$)/, '');
}

function createMinimaxChatBody(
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
    // MiniMax's OpenAI-compatible surface follows OpenAI's convention:
    // streams omit usage unless asked explicitly; when requested it rides a
    // trailing choices-empty chunk (kimi precedent: some surfaces copy it
    // inline too — last value wins).
    ...(stream ? { stream_options: { include_usage: true } } : {}),
    // Phase-0 (2026-10-09): BOTH upstreams (PAYG + Token Plan) accept
    // service_tier — unknown values silently fall back to standard — so the
    // shared body forwards it verbatim whenever the request carries it.
    ...(request.serviceTier ? { service_tier: request.serviceTier } : {}),
    ...(!suppressTools && request.tools ? { tools: request.tools } : {}),
    ...(request.toolChoice && !suppressTools ? { tool_choice: request.toolChoice } : {})
  };
}

// MiniMax's documented aspect_ratio set (image API reference, checked
// 2026-10-09) — 8 values, default 1:1 when no aspect_ratio is sent.
const MINIMAX_IMAGE_ASPECT_RATIOS = [
  '1:1', '16:9', '4:3', '3:2', '2:3', '3:4', '9:16', '21:9'
] as const;

function translateMinimaxImageAspectRatio(
  size: string,
  surface: 'generation' | 'editing' = 'generation'
): string {
  const match = /^(\d+)x(\d+)$/.exec(size.trim());
  if (!match || Number(match[1]) === 0 || Number(match[2]) === 0) {
    throw new InvalidRequestError(
      `Invalid size "${size}" for Minimax image ${surface} — expected "WxH" (e.g. "1024x1024"); ` +
        'the gateway translates it to the nearest MiniMax aspect_ratio (1:1, 16:9, 4:3, 3:2, 2:3, 3:4, 9:16, 21:9) — ' +
        'see docs/MINIMAX-GUIDE.md.'
    );
  }

  const width = Number(match[1]);
  const height = Number(match[2]);
  const logRatio = Math.log(width / height);
  return MINIMAX_IMAGE_ASPECT_RATIOS
    .map((ratio) => {
      const [a, b] = ratio.split(':').map(Number);
      return { ratio, distance: Math.abs(Math.log(a / b) - logRatio) };
    })
    .reduce((best, candidate) => (candidate.distance < best.distance ? candidate : best)).ratio;
}

// subject_reference image_file accepts a data-URL or a public http(s) URL —
// NOT raw base64 (treated as a URL upstream; live 2026-10-13: in-band 1000
// "disallowed image url: localhost or private address not allowed"). The
// gateway's `image` field carries bare base64, so the adapter wraps it,
// sniffing the format from the leading base64 magic rather than trusting a
// fixed mime.
function sniffMinimaxImageMime(base64: string): string {
  if (base64.startsWith('iVBOR')) return 'image/png';
  if (base64.startsWith('/9j/')) return 'image/jpeg';
  if (base64.startsWith('R0lGO')) return 'image/gif';
  if (base64.startsWith('UklGR')) return 'image/webp';
  return 'image/png';
}

function normalizeMinimaxSubjectReference(reference: string): string {
  const trimmed = reference.trim();
  if (!trimmed) {
    throw new InvalidRequestError(
      'Invalid image reference for Minimax image editing — expected base64 image data, a "data:" URL, ' +
        'or an "http(s)://" URL. See docs/MINIMAX-GUIDE.md.'
    );
  }
  if (trimmed.startsWith('file-')) {
    throw new InvalidRequestError(
      'Minimax image editing does not accept a file id as the reference — this gateway wires base64 ' +
        'image data, "data:" URLs, and public "http(s)://" URLs only. See docs/MINIMAX-GUIDE.md.'
    );
  }
  if (trimmed.startsWith('data:') || trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    return trimmed;
  }
  return `data:${sniffMinimaxImageMime(trimmed)};base64,${trimmed}`;
}

export const MINIMAX_CREDENTIAL_HINT =
  'Minimax credentials are missing. Set MINIMAX_API_KEY to a pay-as-you-go API key from ' +
  'platform.minimax.io (the user center API Key, not the Token Plan Subscription ' +
  'Key) before using this provider (see docs/MINIMAX-GUIDE.md).';

// t2a_v2 dialect constants (audio Phase 1; live-pinned 2026-10-26 on both
// keys). The documented audio_setting.format enum is mp3 (default)/pcm/flac/
// wav/pcmu_raw/pcmu_wav/opus — the gateway honors the OpenAI-common subset
// (aac is absent upstream AND on the gateway route schema); pcmu_* stay
// un-wired miniMax-native curiosities. speed [0.5, 2.0] per the API
// reference. The default-voice mapping target is the verified English
// system voice (the alloy default is not a MiniMax voice id).
const MINIMAX_TTS_FORMATS = ['mp3', 'wav', 'pcm', 'flac', 'opus'] as const;
const MINIMAX_TTS_MIN_SPEED = 0.5;
const MINIMAX_TTS_MAX_SPEED = 2.0;
const MINIMAX_TTS_DEFAULT_VOICE = 'English_expressive_narrator';

function validateMinimaxTtsFormat(responseFormat: string | undefined): string {
  const format = responseFormat ?? 'mp3';
  if ((MINIMAX_TTS_FORMATS as readonly string[]).includes(format)) {
    return format;
  }
  throw new InvalidRequestError(
    `Invalid response_format "${format}" for Minimax TTS — t2a_v2 speaks ${MINIMAX_TTS_FORMATS.join(', ')} ` +
      '(no server-side transcoding). See docs/MINIMAX-GUIDE.md.'
  );
}

function minimaxTtsContentType(format: string): string {
  return format === 'mp3' ? 'audio/mpeg' : `audio/${format}`;
}

function decodeHexBytes(value: string): Uint8Array {
  return new Uint8Array(Buffer.from(value, 'hex'));
}

export function assertMinimaxCredential(
  credential: ProviderCredential | undefined,
  hint: string = MINIMAX_CREDENTIAL_HINT
): ProviderCredential {
  if (credential?.type === 'api-key' && credential.value) {
    return credential;
  }

  throw new ProviderCredentialMissingError(hint);
}
