import { ProviderCredentialMissingError } from './errors.js';
import type {
  ProviderAdapter,
  ProviderChatCompletionRequest,
  ProviderCredential,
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
            flattenGrokMessages(request.messages),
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
