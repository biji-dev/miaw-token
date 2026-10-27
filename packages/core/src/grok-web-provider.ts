import { InvalidRequestError, ProviderCredentialMissingError } from './errors.js';
import { flattenChatMessagesForTextProviders } from './chat-content-parts.js';
import type {
  OpenAIImagesResponse,
  ProviderAdapter,
  ProviderChatCompletionRequest,
  ProviderCredential,
  ProviderImageGenerationRequest,
  ProviderModelListRequest,
  ProviderStreamEvent,
  ProviderTextResult
} from './types.js';

export const GROK_WEB_PROVIDER_ID = 'grok-web';
export const GROK_WEB_DEFAULT_BASE_URL = 'https://grok.com';

/** The live web chat speaks the WebSocket gateway at this path (verified 2026-10-04). */
export const GROK_WEB_GATEWAY_PATH = '/ws/mgw/';

/**
 * The web surface selects models by MODE, not by model id. Live-verified
 * 2026-10-04 on a free account: `fast` AND `auto` complete with content
 * (the roadmap's "free = fast only" was outdated), while `expert` and
 * `heavy` come back status "incomplete" — subscription-gated, not honestly
 * servable. The map records each mode's minimum tier so gating errors stay
 * honest even when a gated id is requested directly.
 */
export const GROK_WEB_MODE_TIERS: Record<string, 'basic' | 'super' | 'heavy'> = {
  fast: 'basic',
  auto: 'basic',
  expert: 'super',
  heavy: 'heavy'
};

/**
 * The free tier always streams a live thinking summary on the notetaker
 * channel; the `:thinking` providerModel suffix surfaces it as
 * reasoning_content. The suffix is stripped before the mode reaches the wire.
 */
export const GROK_WEB_THINKING_SUFFIX = ':thinking';

/** Dedicated imagine listener — image turns do NOT ride the chat mgw socket
 *  (live-pinned 2026-10-11: the mgw lane returns 1 prompt-oriented image with
 *  no aspect/n controls; the listener gives both). */
export const GROK_WEB_IMAGINE_GATEWAY_PATH = '/ws/imagine/listen';
/** The single image static's providerModel (upstream model_name imagine-x-1). */
export const GROK_WEB_IMAGE_MODEL = 'grok-imagine-image';
/** num_generations cap — 2 verified live; 4 keeps the campaign's sequential-cap
 *  convention (grok2api allows 10, unverified by us). */
export const GROK_WEB_IMAGE_MAX_N = 4;
/** OpenAI size → listener aspect_ratio (snap, live-verified for 1:1 → 960×960).
 *  Resolution is upstream-fixed; only the ratio is requestable. */
export const GROK_WEB_IMAGE_ASPECTS: Record<string, string> = {
  '1024x1024': '1:1',
  '1536x1024': '3:2',
  '1792x1024': '3:2',
  '1024x1536': '2:3',
  '1024x1792': '2:3',
  '1280x720': '16:9',
  '720x1280': '9:16'
};

/** Channels observed on response.chunk text frames (live 2026-10-04). */
const CHANNEL_RESPONSE = 'CHANNEL_ASSISTANT_RESPONSE';
const CHANNEL_NOTETAKER = 'CHANNEL_ASSISTANT_NOTETAKER_HEADER';

export interface GrokWebProviderOptions {
  baseUrl?: string;
  /**
   * Fetch replacement that bridges the WebSocket gateway dance (the injected
   * fetch executes inside the resident grok.com page: opens the mgw socket,
   * runs session.create → response.create, and streams every received frame
   * back as NDJSON). Plain node fetch cannot speak this protocol — the
   * gateway's resident browser supplies it.
   */
  fetch?: typeof fetch;
  now?: () => number;
  /**
   * Route every request through the gateway's resident browser. The parked
   * page's cookie jar (sso/sso-rw/cf_clearance) IS the session, so the
   * GROK_WEB_SESSION credential becomes optional.
   */
  browserTransport?: boolean;
  /** See GeminiWebProviderOptions.browserReady — same lazy-launch contract. */
  browserReady?: () => boolean;
}

/** A logged-in grok.com session, as captured by the login flow. */
export interface GrokWebSession {
  /** The `sso` cookie value; `sso-rw` carries the same token. */
  ssoToken: string;
  /** Full grok.com cookie jar at capture time (analytics excluded). */
  cookies?: { name: string; value: string }[];
  userAgent?: string;
  /** xAI user id; the gateway URL carries it as ?uid=… (the agent resolves it from the page when absent). */
  userId?: string;
  capturedAt?: string;
}

/** The captured grok.com session was rejected — sign in again by hand. */
export class GrokWebSessionExpiredError extends Error {
  constructor(detail?: string) {
    super(
      `The grok.com web session has expired${detail ? `: ${detail}` : ''}. ` +
        'Run npm run auth:grok-web to sign in again (see docs/GROK-WEB-GUIDE.md).'
    );
    this.name = 'GrokWebSessionExpiredError';
  }
}

/** Cloudflare or xAI's anti-bot layer refused the request outright. */
export class GrokWebBlockedError extends Error {
  constructor(detail?: string) {
    super(
      `grok.com refused the request${detail ? `: ${detail}` : ''}. ` +
        'This is usually a stale cf_clearance cookie or an automation-flagged ' +
        'browser; re-run npm run auth:grok-web, and if it persists, wait a few ' +
        'minutes before retrying.'
    );
    this.name = 'GrokWebBlockedError';
  }
}

/** The free-tier query window is exhausted for now. */
export class GrokWebRateLimitError extends Error {
  constructor(detail?: string) {
    super(
      `grok.com web query limit reached${detail ? `: ${detail}` : ''}. ` +
        'The free tier caps queries per window; wait for the window to reset ' +
        'or use a subscription-backed connector.'
    );
    this.name = 'GrokWebRateLimitError';
  }
}

/**
 * The turn completed (or the bridge ended) without a single character of
 * answer or thinking text — grok.com does this when the free-tier query
 * window is exhausted by back-to-back chats (live 2026-10-07: an empty
 * completed turn twice in one suite run, healthy again minutes later).
 * Never return a silent empty 200 for it.
 */
export class GrokWebEmptyTurnError extends Error {
  constructor(detail?: string) {
    super(
      `grok.com returned an empty turn${detail ? ` (${detail})` : ''}. ` +
        'This is usually the free-tier query window after back-to-back chats; ' +
        'wait briefly and retry, and re-run the grok-web login capture if it persists.'
    );
    this.name = 'GrokWebEmptyTurnError';
  }
}

/** The requested mode is gated above the account's tier — never pretend it served. */
export class GrokWebTierError extends Error {
  constructor(mode: string, detail?: string) {
    const tier = GROK_WEB_MODE_TIERS[mode];
    const needs =
      tier === 'heavy' ? 'SuperGrok Heavy ($300/mo)' : 'SuperGrok ($30/mo)';    super(
      `The grok.com web tier does not include the "${mode}" mode` +
        `${detail ? ` (${detail})` : ''}: it requires ${needs}. ` +
        'The curated model list only exposes what the account can reach; this ' +
        'error is honest by design rather than degrading to another model.'
    );
    this.name = 'GrokWebTierError';
  }
}

export class GrokWebProvider implements ProviderAdapter {
  readonly id = GROK_WEB_PROVIDER_ID;
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly browserTransport: boolean;
  private readonly browserReady: (() => boolean) | undefined;

  constructor(options: GrokWebProviderOptions = {}) {
    this.baseUrl = (options.baseUrl ?? GROK_WEB_DEFAULT_BASE_URL).replace(/\/$/, '');
    this.fetchFn = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
    this.browserTransport = options.browserTransport ?? false;
    this.browserReady = options.browserReady;
  }

  async chatCompletion(request: ProviderChatCompletionRequest): Promise<ProviderTextResult> {
    let content = '';
    let reasoning = '';
    const id = `chatcmpl-${crypto.randomUUID()}`;

    for await (const event of this.streamChatCompletion(request)) {
      if (event.type !== 'chat.completion.chunk') {
        continue;
      }
      const chunk = event.data as {
        choices?: Array<{ delta?: { content?: string; reasoning_content?: string } }>;
      };
      const delta = chunk.choices?.[0]?.delta;
      if (delta?.content) {
        content += delta.content;
      }
      if (delta?.reasoning_content) {
        reasoning += delta.reasoning_content;
      }
    }

    return {
      id,
      model: request.model,
      content: content.length > 0 ? content : reasoning
    };
  }

  async *streamChatCompletion(
    request: ProviderChatCompletionRequest
  ): AsyncIterable<ProviderStreamEvent> {
    if (!this.browserTransport) {
      assertGrokWebCredential(request.credential);
    }
    const { mode, thinkingEnabled } = splitGrokWebModel(request.providerModel);
    if (!GROK_WEB_MODE_TIERS[mode]) {
      throw new Error(
        `Unknown grok.com web mode "${mode}". The web surface serves modes ` +
          `(${Object.keys(GROK_WEB_MODE_TIERS).join(', ')}), not model ids.`
      );
    }

    let response: Response;
    try {
      response = await this.fetchFn(`${this.baseUrl}${GROK_WEB_GATEWAY_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/x-ndjson' },
        body: JSON.stringify({
          session: createSessionCreateEvent(mode),
          response: createResponseCreateEvent(
            flattenGrokMessages(flattenChatMessagesForTextProviders(request.messages)),
            this.now()
          )
        })
      });
    } catch (error) {
      throw classifyTransportError(error);
    }

    if (!response.ok) {
      await classifyHttpFailure(response);
    }

    const body = response.body as ReadableStream<Uint8Array> | null;
    if (!body) {
      throw new Error('grok.com web gateway returned no stream body');
    }

    yield* parseGrokWebStream(body, {
      model: request.model,
      includeThinking: thinkingEnabled,
      now: this.now
    });
  }

  /**
   * Image generation on the DEDICATED imagine listener (captured live
   * 2026-10-11 — roadmap spec #10): the provider POSTs to the gateway with
   * the two flat conversation.item.create frames (reset, then the prompt
   * request), and the resident agent's page script opens
   * wss://grok.com/ws/imagine/listen — NO uid query, NO castle token, NO
   * session.create — relaying every received frame back as NDJSON. n is the
   * listener's NATIVE num_generations; size snaps to aspect_ratio (resolution
   * is upstream-fixed, ~960 long side); imagine-public.x.ai is publicly
   * fetchable, so BOTH response formats are real — b64_json from the in-band
   * pct-100 blob, url from the frame URL. quality and output_format have no
   * upstream lane and are refused honestly. ~25 s per image; partial results
   * are never padded.
   */
  async imageGeneration(request: ProviderImageGenerationRequest): Promise<OpenAIImagesResponse> {
    // Same guard order as GeminiWebProvider.imageGeneration.
    if (!this.browserTransport) {
      assertGrokWebCredential(request.credential);
    }

    // The aggregator's prefix fallback resolves any grok-web/<id> to this
    // provider, so an un-curated id must die here — silently generating on a
    // bogus id would alias the model (the gemini-web precedent).
    if (request.providerModel !== GROK_WEB_IMAGE_MODEL) {
      throw new InvalidRequestError(
        `Unknown model "${request.providerModel}" for Grok web image generation — the only image ` +
          'model is grok-web/grok-imagine-image (the imagine listener\'s upstream model_name is ' +
          'imagine-x-1; the -2.0 product sits above the free tier) — see docs/GROK-WEB-GUIDE.md.'
      );
    }

    // quality: ANY value is refused — the imagine listener exposes no
    // quality knob.
    if (request.quality !== undefined) {
      throw new InvalidRequestError(
        `Invalid quality "${request.quality}" for Grok web image generation — upstream has no ` +
          'quality knob — see docs/GROK-WEB-GUIDE.md.'
      );
    }

    // size: snaps to the listener's aspect_ratio; resolution is upstream-fixed,
    // so only the ratio is requestable. Omitted → 'auto'.
    let aspect = 'auto';
    if (request.size !== undefined) {
      const mapped = GROK_WEB_IMAGE_ASPECTS[request.size];
      if (typeof mapped !== 'string') {
        throw new InvalidRequestError(
          `Invalid size "${request.size}" for Grok web image generation — mappable sizes are ` +
            `${Object.keys(GROK_WEB_IMAGE_ASPECTS).join(', ')} (each snaps to an upstream ` +
            'aspect_ratio; resolution is upstream-fixed, so only the ratio is requestable) — see ' +
            'docs/GROK-WEB-GUIDE.md.'
        );
      }
      aspect = mapped;
    }

    // n is the listener's NATIVE num_generations (2 verified live: distinct
    // order slots, both completing).
    const count = request.n ?? 1;
    if (!Number.isInteger(count) || count < 1 || count > GROK_WEB_IMAGE_MAX_N) {
      throw new InvalidRequestError(
        `Invalid n ${request.n} for Grok web image generation — n is the imagine listener's ` +
          `native num_generations (1-${GROK_WEB_IMAGE_MAX_N}) — see docs/GROK-WEB-GUIDE.md.`
      );
    }

    // response_format "url" is REAL here (imagine-public.x.ai is publicly
    // fetchable — node fetch 200, byte-identical to the pct-100 blob), so no
    // refusal. output_format is validated in ONE place — here: upstream
    // always serves EXIF JPEG, no re-encode lane exists.
    if (request.outputFormat !== undefined) {
      throw new InvalidRequestError(
        `Invalid output_format "${request.outputFormat}" for Grok web image generation — upstream ` +
          'always serves EXIF JPEG and the imagine listener has no re-encode lane — see ' +
          'docs/GROK-WEB-GUIDE.md.'
      );
    }

    let response: Response;
    try {
      response = await this.fetchFn(`${this.baseUrl}${GROK_WEB_IMAGINE_GATEWAY_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/x-ndjson' },
        body: JSON.stringify({
          reset: createImagineResetEvent(this.now()),
          request: createImagineRequestEvent(request.prompt, aspect, count, this.now()),
          // The resident agent reads this to know when the listener turn is done.
          expectedCount: count
        })
      });
    } catch (error) {
      throw classifyTransportError(error);
    }

    if (!response.ok) {
      await classifyHttpFailure(response);
    }

    const body = response.body as ReadableStream<Uint8Array> | null;
    if (!body) {
      throw new Error('grok.com web imagine listener returned no stream body');
    }

    const events: GrokImagineImageEvent[] = [];
    for await (const event of parseGrokImagineStream(body, { expectedCount: count })) {
      events.push(event);
    }
    events.sort((a, b) => a.order - b.order);
    return {
      created: Math.floor(this.now() / 1000),
      data: events.map((event) =>
        request.responseFormat === 'url' ? { url: event.url } : { b64_json: event.blobBase64 }
      )
    };
  }

  async listModels(request: ProviderModelListRequest): Promise<string[]> {
    // Never spawn the resident browser just to count models — curated static
    // entries remain available until a real generation launches it.
    if (this.browserTransport && this.browserReady && !this.browserReady()) {
      return [];
    }
    if (!request.credential && !this.browserTransport) {
      return [];
    }
    // The modes the curated registry exposes; the account tier decides which
    // are honest to serve (captured at login time, recorded in the registry).
    return ['fast', `fast${GROK_WEB_THINKING_SUFFIX}`, 'auto', `auto${GROK_WEB_THINKING_SUFFIX}`];
  }
}

export function splitGrokWebModel(
  providerModel: string
): { mode: string; thinkingEnabled: boolean } {
  if (providerModel.endsWith(GROK_WEB_THINKING_SUFFIX)) {
    return {
      mode: providerModel.slice(0, -GROK_WEB_THINKING_SUFFIX.length),
      thinkingEnabled: true
    };
  }
  return { mode: providerModel, thinkingEnabled: false };
}

/**
 * Every gateway turn is a fresh temporary conversation (the wire keeps no
 * client-visible conversation state), so the whole message history travels as
 * one flattened prompt with uppercase role prefixes — the deepseek-web
 * template, whose honesty is proven there.
 */
export function flattenGrokMessages(
  messages: Array<{ role: string; content: string }>
): string {
  return messages
    .filter((message) => message.content.trim().length > 0)
    .map((message) => `${message.role.toUpperCase()}: ${message.content.trim()}`)
    .join('\n\n');
}

/** The session.create frame, verbatim live shape (2026-10-04 capture). */
export function createSessionCreateEvent(mode: string): {
  event: Record<string, unknown>;
} {
  return {
    event: {
      type: 'session.create',
      event_id: `evt_init_${crypto.randomUUID()}`,
      session: {
        model: mode,
        x_grok: {
          protocol_capabilities: [
            'conversation_attached',
            'custom_methods_v1',
            'workspace_servers_v1'
          ],
          use_chunk: true,
          accept_interleaved_phases: true,
          client_side_toolsets: ['connectors-v3'],
          enable_side_by_side: true,
          force_side_by_side: false,
          enable_image_generation: true,
          image_generation_count: 2,
          disable_text_follow_ups: false,
          disable_artifact: true,
          force_concise: false,
          // Temporary, memory-less conversations (grok2api-proven additions):
          // bridged turns must not pollute the signed-in account's history.
          keep_context: false,
          is_temporary: true,
          disable_memory: true
        }
      }
    }
  };
}

/** The response.create frame carrying the flattened prompt (verbatim live shape). */
export function createResponseCreateEvent(prompt: string, now: number): {
  event: Record<string, unknown>;
} {
  return {
    event: {
      type: 'response.create',
      event_id: `evt_resp_${now}`,
      item: {
        type: 'message',
        role: 'user',
        x_grok: {
          client_message_id: crypto.randomUUID(),
          input_chunks: [{ text: { text: prompt } }]
        }
      }
    }
  };
}

/* ==========================================================================
 * Imagine listener (image generation) — wss://grok.com/ws/imagine/listen
 * Flat, `type`-tagged JSON frames (live capture 2026-10-11, roadmap spec
 * #10). Two flat frames go OUT back-to-back (250 ms cadence, the proven
 * capture's); received frames relay through the existing NDJSON text relay —
 * the pct-100 image bytes ride in-band as raw base64, and the frame's
 * imagine-public.x.ai URL is publicly fetchable, so no byte walk is needed.
 * ========================================================================== */

/** One pct-100 final image from the imagine listener. */
export interface GrokImagineImageEvent {
  /** The image slot (0..n-1) — `order` on the wire. */
  order: number;
  /** pct-100 imagine-public.x.ai URL. */
  url: string;
  /** Raw base64, no data: prefix (pct-100 EXIF JPEG). */
  blobBase64: string;
}

/** The imagine listener's reset frame — flat envelope, verbatim live shape. */
export function createImagineResetEvent(now: number): Record<string, unknown> {
  return {
    type: 'conversation.item.create',
    timestamp: now,
    item: {
      type: 'message',
      content: [{ type: 'reset' }]
    }
  };
}

/**
 * The imagine listener's request frame — same envelope, content[0] carries
 * the prompt and the capture-pinned properties (aspect_ratio and
 * num_generations are the only requestable knobs; enable_pro stays false —
 * that product is above the free tier).
 */
export function createImagineRequestEvent(
  prompt: string,
  aspectRatio: string,
  n: number,
  now: number
): Record<string, unknown> {
  return {
    type: 'conversation.item.create',
    timestamp: now,
    item: {
      type: 'message',
      content: [
        {
          requestId: crypto.randomUUID(),
          text: prompt,
          type: 'input_text',
          properties: {
            section_count: 0,
            is_kids_mode: false,
            enable_nsfw: false,
            skip_upsampler: false,
            enable_side_by_side: true,
            is_initial: false,
            aspect_ratio: aspectRatio,
            enable_pro: false,
            num_generations: n
          }
        }
      ]
    }
  };
}

/**
 * Parses the imagine listener's received-frame stream (relayed by the
 * resident agent as NDJSON — one flat JSON frame per line) into final image
 * events.
 *
 * Frames observed live (2026-10-11):
 *
 * - `{"type":"session","conversation_id":"…"}` — ignored
 * - `{"type":"json","current_status":"start_stage"|"completed",
 *   "percentage_complete":0|100,"job_id":…}` — per-image lifecycle; ONE
 *   `current_status:"completed"` per image is the completion signal, and
 *   once `expectedCount` completions arrived the stream stops being read
 * - `{"type":"image","blob":"<RAW base64, no data: prefix>","url":"https://
 *   imagine-public.x.ai/imagine-public/images/<uuid>.jpg","order":0,
 *   "percentage_complete":50|100,"model_name":"imagine-x-1","moderated":
 *   false,…}` — pct-50 frames are the ~27 KB JFIF previews (ignored);
 *   pct-100 frames are the final ~260-340 KB EXIF JPEGs
 * - `{"event":{"type":"error","error":…}}` — the agent script's in-band
 *   transport-failure envelope, classified through the shared gateway
 *   classifier
 *
 * Body end before `expectedCount` completions: zero unmoderated images with
 * ≥1 moderated final is a content-policy refusal (honest 400); zero images
 * at all is an empty turn; otherwise whatever arrived is returned — partials
 * are never padded.
 */
export async function* parseGrokImagineStream(
  body: ReadableStream<Uint8Array>,
  options: { expectedCount: number; now?: () => number }
): AsyncIterable<GrokImagineImageEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();

  let buffer = '';
  let completions = 0;
  let images = 0;
  let moderatedFinals = 0;
  let finished = false;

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
      if (!trimmed) {
        continue;
      }
      let frame: unknown;
      try {
        frame = JSON.parse(trimmed);
      } catch {
        continue;
      }
      if (frame === null || typeof frame !== 'object') {
        continue;
      }

      const event = (frame as { event?: { type?: unknown } }).event;
      if (event && typeof event === 'object' && (event as { type?: unknown }).type === 'error') {
        throw classifyGatewayError(event as { error?: unknown });
      }

      const type = (frame as { type?: unknown }).type;

      // Flat listener refusals (live 2026-10-11): the imagine listener
      // rejects a turn with {"type":"error","err_code":"rate_limit_exceeded",
      // "err_msg":"Image rate limit exceeded",…} — a different shape from the
      // agent's in-band envelope. Left unhandled the refusal streams past
      // silently and the turn surfaces as a generic 500 after the socket's
      // 60 s close; classified here it fails fast with the honest tier.
      if (type === 'error') {
        const errorFrame = frame as {
          err_code?: unknown;
          err_msg?: unknown;
          code?: unknown;
          message?: unknown;
        };
        const code = [errorFrame.err_code, errorFrame.code].find(
          (value) => typeof value === 'string' && value.length > 0
        );
        const message = [errorFrame.err_msg, errorFrame.message].find(
          (value) => typeof value === 'string' && value.length > 0
        );
        throw classifyGatewayError({
          error: {
            code: code ?? 'imagine_listener_error',
            message: message ?? 'grok.com imagine listener rejected the turn'
          }
        });
      }

      if (type === 'image') {
        const imageFrame = frame as {
          order?: unknown;
          url?: unknown;
          blob?: unknown;
          percentage_complete?: unknown;
          moderated?: unknown;
        };
        // pct-50 frames carry the small JFIF preview — ignored.
        if (imageFrame.percentage_complete !== 100) {
          continue;
        }
        // Moderated finals count toward the refusal verdict, never the data.
        if (imageFrame.moderated === true) {
          moderatedFinals++;
          continue;
        }
        if (
          typeof imageFrame.order !== 'number' ||
          typeof imageFrame.url !== 'string' ||
          typeof imageFrame.blob !== 'string'
        ) {
          // A final without its coordinates is unusable — never fabricate.
          continue;
        }
        images++;
        yield {
          order: imageFrame.order,
          url: imageFrame.url,
          blobBase64: imageFrame.blob
        };
        continue;
      }

      if (type === 'json') {
        // One current_status:"completed" json frame per image.
        if ((frame as { current_status?: unknown }).current_status === 'completed') {
          completions++;
          if (completions >= options.expectedCount) {
            finished = true;
            break;
          }
        }
        continue;
      }
      // session / housekeeping frames — ignored.
    }
  }

  if (images === 0) {
    if (moderatedFinals > 0) {
      throw new InvalidRequestError(
        'The grok.com imagine listener refused the prompt: every generated image was ' +
          `moderated (${moderatedFinals} moderated final${moderatedFinals === 1 ? '' : 's'}, no ` +
          'usable image) — rephrase the prompt; this is the content policy, not a rate limit.'
      );
    }
    throw new GrokWebEmptyTurnError('imagine listener ended without any image');
  }
  // Otherwise return what arrived — partials are never padded.
}

/**
 * Parses the grok.com WebSocket gateway's received-frame stream (relayed by
 * the resident agent as NDJSON — one JSON frame per line) into OpenAI chunks.
 *
 * Frames observed live (2026-10-04):
 *
 * - `{"event":{"type":"response.chunk","chunk":{"text":{"text":…,`channel`}}}}`
 *   token deltas; CHANNEL_ASSISTANT_RESPONSE is the answer text, and
 *   CHANNEL_ASSISTANT_NOTETAKER_HEADER is the live thinking summary the web
 *   UI renders (surfaced as reasoning_content when the model asks for it)
 * - `chunk.phase_marker` `{kind: KIND_THINKING_START|KIND_RESPONSE_START}` —
 *   phase transitions; the channels already disambiguate, so they are ignored
 * - `chunk.ui_layout` / `follow_up_suggestions` — UI-only, ignored
 * - `{"event":{"type":"response.done","response":{"status":"completed"}}}` —
 *   the turn's only completion signal; the surface reports no token usage
 * - `{"event":{"type":"error","error":…}}` — classified honestly below
 * - session.created / conversation.* / presence / pong — ignored
 */
export async function* parseGrokWebStream(
  body: ReadableStream<Uint8Array>,
  options: { model: string; includeThinking: boolean; now?: () => number }
): AsyncIterable<ProviderStreamEvent> {
  const now = options.now ?? Date.now;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const created = Math.floor(now() / 1000);
  const responseId = `chatcmpl-${crypto.randomUUID()}`;
  const baseChunk = {
    id: responseId,
    object: 'chat.completion.chunk' as const,
    created,
    model: options.model
  };

  let buffer = '';
  let sentRole = false;
  let finished = false;
  let emittedText = false;

  const chunk = (delta: Record<string, unknown>, finish: string | null = null) => ({
    type: 'chat.completion.chunk' as const,
    data: {
      ...baseChunk,
      choices: [{ index: 0, delta, finish_reason: finish }]
    }
  });

  const emit = function* (thinking: boolean, text: string): Generator<ProviderStreamEvent> {
    if (text.length === 0) {
      return;
    }
    if (thinking && !options.includeThinking) {
      // Suppressed thinking still proves the turn produced text; only a
      // completely silent turn is an empty one.
      emittedText = true;
      return;
    }
    if (!sentRole) {
      sentRole = true;
      yield chunk({ role: 'assistant', content: '' });
    }
    emittedText = true;
    yield chunk(thinking ? { reasoning_content: text } : { content: text });
  };

  const handleFrame = function* (frame: unknown): Generator<ProviderStreamEvent> {
    if (frame === null || typeof frame !== 'object') {
      return;
    }
    const event = (frame as { event?: { type?: unknown } }).event;
    if (!event || typeof event !== 'object') {
      return;
    }
    const type = (event as { type?: unknown }).type;

    if (type === 'response.chunk') {
      const chunkBody = (event as { chunk?: GrokChunkBody }).chunk;
      const text = chunkBody?.text;
      if (text && typeof text.text === 'string') {
        const channel = typeof text.channel === 'string' ? text.channel : CHANNEL_RESPONSE;
        yield* emit(channel === CHANNEL_NOTETAKER, text.text);
      }
      // phase_marker / ui_layout / follow_up_suggestions carry no answer text.
      return;
    }

    if (type === 'response.done') {
      const status = (event as { response?: { status?: unknown } }).response?.status;
      let finishReason = 'stop';
      if (status === 'incomplete' || status === 'length') {
        finishReason = 'length';
      } else if (typeof status === 'string' && /filter|refus|flag/i.test(status)) {
        finishReason = 'content_filter';
      }
      finished = true;
      if (!emittedText) {
        throw new GrokWebEmptyTurnError(`response.done status "${String(status)}" without any text`);
      }
      if (!sentRole) {
        sentRole = true;
        yield chunk({ role: 'assistant', content: '' });
      }
      yield chunk({}, finishReason);
      return;
    }

    if (type === 'error') {
      throw classifyGatewayError(event as { error?: unknown });
    }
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
      if (!trimmed) {
        continue;
      }
      let frame: unknown;
      try {
        frame = JSON.parse(trimmed);
      } catch {
        continue;
      }
      yield* handleFrame(frame);
      if (finished) {
        break;
      }
    }
    if (finished) {
      break;
    }
  }

  // The agent closes the bridge after response.done; if the stream ended
  // without one (socket dropped mid-turn), end politely for whatever text
  // made it through — but a completely silent drop is a failed turn, not
  // an empty answer.
  if (!finished) {
    if (!emittedText) {
      throw new GrokWebEmptyTurnError('bridge ended before response.done without any text');
    }
    if (!sentRole) {
      yield chunk({ role: 'assistant', content: '' });
    }
    yield chunk({}, 'stop');
  }
}

interface GrokChunkBody {
  text?: { text?: unknown; channel?: unknown };
  phase_marker?: unknown;
  ui_layout?: unknown;
  follow_up_suggestions?: unknown;
}

function classifyGatewayError(event: { error?: unknown }): Error {
  const error = event.error;
  const detail =
    typeof error === 'string'
      ? error
      : error && typeof error === 'object'
        ? String(
            (error as { message?: unknown; code?: unknown; type?: unknown }).message ??
              (error as { code?: unknown }).code ??
              JSON.stringify(error)
          )
        : 'unknown gateway error';
  // Bare status numbers only classify when they ARE the error's structured
  // code — prose like "reference req-401-abc" is not an HTTP status.
  const rawCode =
    error && typeof error === 'object'
      ? ((error as { code?: unknown }).code ?? (error as { status?: unknown }).status)
      : undefined;
  const numericCode = /^\d{3}$/.test(String(rawCode)) ? Number(rawCode) : undefined;
  const text = `${detail} ${JSON.stringify(error ?? {})}`;

  if (
    numericCode === 401 ||
    /unauthorized|\bsso\b|\bexpired\b|sign in|log in/i.test(text)
  ) {
    return new GrokWebSessionExpiredError(detail.slice(0, 160));
  }
  if (
    numericCode === 403 ||
    /anti.?bot|cloudflare|\bblocked\b|\bforbidden\b|captcha|challenge/i.test(text)
  ) {
    return new GrokWebBlockedError(detail.slice(0, 160));
  }
  if (numericCode === 429 || /rate.?limit|quota|too many|window|exhaust/i.test(text)) {
    return new GrokWebRateLimitError(detail.slice(0, 160));
  }
  if (
    numericCode === 402 ||
    /\btier\b|subscri|supergrok|upgrade|permission/i.test(text) ||
    /not (?:available|entitled|allowed)/i.test(text)
  ) {
    const modeMatch = /"(fast|auto|expert|heavy)"/.exec(text);
    return new GrokWebTierError(modeMatch?.[1] ?? 'requested mode', detail.slice(0, 160));
  }
  return new Error(`grok.com web gateway error: ${text.slice(0, 300)}`);
}

/** The resident-agent bridge threw before any HTTP semantics existed. */
function classifyTransportError(error: unknown): Error {
  const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  if (/cloudflare|anti.?bot|challenge|captcha|forbidden/i.test(text)) {
    return new GrokWebBlockedError(text.slice(0, 200));
  }
  if (/sign in|sso|session rejection|unauthor|expired/i.test(text)) {
    return new GrokWebSessionExpiredError(text.slice(0, 200));
  }
  return error instanceof Error ? error : new Error(text);
}

async function classifyHttpFailure(response: Response): Promise<never> {
  const text = await response.text().catch(() => '');
  if (response.status === 401) {
    throw new GrokWebSessionExpiredError(text.slice(0, 160) || 'sso rejected');
  }
  if (response.status === 403) {
    throw new GrokWebBlockedError(text.slice(0, 160) || 'forbidden');
  }
  if (response.status === 429) {
    throw new GrokWebRateLimitError(text.slice(0, 160));
  }
  if (response.status === 402) {
    throw new GrokWebTierError('requested mode', text.slice(0, 160));
  }
  if (response.status === 502 || response.status === 503) {
    // The resident-agent bridge surfaces in-page gateway failures here.
    if (/unauthor|sso|sign in|expired/i.test(text)) {
      throw new GrokWebSessionExpiredError(text.slice(0, 160));
    }
    if (/anti.?bot|cloudflare|blocked|challenge|captcha/i.test(text)) {
      throw new GrokWebBlockedError(text.slice(0, 160));
    }
  }
  throw new Error(
    `grok.com web gateway request failed (${response.status}): ${text.slice(0, 300)}`
  );
}

function assertGrokWebCredential(credential: ProviderCredential | undefined): ProviderCredential {
  if (credential?.type === 'api-key' && credential.value) {
    return credential;
  }

  throw new ProviderCredentialMissingError(
    'Grok web credentials are missing. Set GROK_WEB_SESSION to the grok.com ' +
      'session captured by npm run auth:grok-web (see docs/GROK-WEB-GUIDE.md) ' +
      'before using this provider.'
  );
}
