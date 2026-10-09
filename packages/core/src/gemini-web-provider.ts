import { randomUUID } from 'node:crypto';
import { ProviderCredentialMissingError } from './errors.js';
import type {
  ChatMessage,
  ProviderAdapter,
  ProviderChatCompletionRequest,
  ProviderCredential,
  ProviderModelListRequest,
  ProviderStreamEvent,
  ProviderTextResult
} from './types.js';

export const GEMINI_WEB_PROVIDER_ID = 'gemini-web';
export const GEMINI_WEB_DEFAULT_BASE_URL = 'https://gemini.google.com';

/**
 * A logged-in gemini.google.com browser session, as harvested by the login
 * capture flow. Google's session rides on the `__Secure-1PSID` family of
 * cookies; the PSIDTS companion rotates every few minutes via
 * accounts.google.com/RotateCookies, which this provider calls on a timer in
 * node transport (the resident browser rotates its own cookies).
 */
export interface GeminiWebSession {
  /** Raw `Cookie:` header string captured from a logged-in tab (preferred). */
  cookie?: string;
  /** Cookie map form; keys are original cookie names. */
  cookies?: Record<string, string>;
  /** `__Secure-1PSID` value when only the durable SID was captured. */
  psid?: string;
  /** `__Secure-1PSIDTS` value; rotates frequently, may be empty. */
  psidts?: string;
  /** The user agent of the browser that earned the cookies. */
  userAgent?: string;
  /** Google account slot when signed into multiple accounts (`/u/N/`). */
  authUser?: number;
  email?: string;
}

export interface GeminiWebProviderOptions {
  baseUrl?: string;
  fetch?: typeof fetch;
  now?: () => number;
  /**
   * Route every request through the gateway's resident browser (the injected
   * `fetch` executes inside a logged-in gemini.google.com page). The page
   * supplies cookies, user agent, and Google's bot clearance — Google can
   * fingerprint-wall non-Chrome clients and keeps rotating its internal
   * endpoints, so this is the default transport; the cookie header and
   * GEMINI_WEB_SESSION credential become optional because the page jar
   * authenticates, and PSIDTS rotation happens in the browser itself.
   */
  browserTransport?: boolean;
  /**
   * Reports whether the resident browser is already running. When it is not,
   * listModels returns nothing instead of launching the browser just to
   * count models — a real generation launches it on demand.
   */
  browserReady?: () => boolean;
  /** User agent of the resident browser (used for node-transport headers). */
  userAgent?: string;
}

/** The session cookies no longer authenticate; sign in again. */
export class GeminiWebSessionExpiredError extends Error {
  constructor(detail = '') {
    super(
      `The gemini.google.com web session has expired${detail ? `: ${detail}` : ''}. ` +
        'Run npm run setup gemini-web to sign in again (see docs/GEMINI-WEB-GUIDE.md).'
    );
    this.name = 'GeminiWebSessionExpiredError';
  }
}

/** Google's abuse layer refused the request (IP block / unusual traffic). */
export class GeminiWebBlockedError extends Error {
  constructor(detail = '') {
    super(
      `gemini.google.com refused the request${detail ? `: ${detail}` : ''}. ` +
        'This is usually an IP the abuse layer dislikes or a CAPTCHA wall; ' +
        'switch network or wait a few minutes, then re-run the gemini-web login capture.'
    );
    this.name = 'GeminiWebBlockedError';
  }
}

/** The account hit its Gemini web quota for the model/window. */
export class GeminiWebRateLimitError extends Error {
  constructor(detail = '') {
    super(
      `Gemini web usage limit reached${detail ? `: ${detail}` : ''}. ` +
        'The account quota applies; wait for the window to reset or use a different model.'
    );
    this.name = 'GeminiWebRateLimitError';
  }
}

/**
 * Tokens scraped from the gemini.google.com/app page (`WIZ_global_data`):
 * `SNlM0e` is the `at` access token, `cfb2h` the frontend build label (`bl`
 * query param), and `FdrFJe` the session id (`f.sid` query param).
 */
export interface GeminiWebBootstrap {
  at: string;
  bl: string;
  fsid: string;
}

/** One model from the account's Gemini web model registry (rpcid `otAQ7b`). */
export interface GeminiWebModelEntry {
  /** Public, human-facing name (`gemini-3-pro` style); the provider model id. */
  name: string;
  /** Opaque internal model id, sent in the x-goog-ext-525001261-jspb header. */
  modelId: string;
  /** Numeric model selector sent at f.req inner index 79. */
  modelNumber: number;
  displayName?: string;
  /** Tier/capacity pair from the account status flags; drives the header shape. */
  capacity?: number;
  capacityField?: number;
}

const GENERATE_PATH = '/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate';
const BATCH_EXECUTE_PATH = '/_/BardChatUi/data/batchexecute';
const INIT_PATH = '/app';
const ROTATE_COOKIES_URL = 'https://accounts.google.com/RotateCookies';
/** rpcid of the user-status batchexecute call that carries the model registry. */
const USER_STATUS_RPCID = 'otAQ7b';
/** Model-routing JSPB header (also carries the generation id for discovery). */
const MODEL_HEADER_KEY = 'x-goog-ext-525001261-jspb';
const TRACE_HEADER_KEY = 'x-goog-ext-525005358-jspb';
const COMPANION_HEADER_KEYS: Record<string, string> = {
  'x-goog-ext-73010989-jspb': '[0]',
  'x-goog-ext-73010990-jspb': '[0,0,0]'
};
const FALLBACK_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36';
/** Fresh sparse-array slots for the StreamGenerate f.req inner payload. */
const INNER_LENGTH = 81;
const DEFAULT_METADATA = ['', '', '', null, null, null, null, null, null, ''];
/** Temporary chats keep the account's Gemini history clean (verify live). */
const TEMPORARY_CHAT_FLAG_INDEX = 45;
/** PSIDTS rotation cadence; the web app rotates roughly every 30 minutes. */
const PSIDTS_ROTATE_INTERVAL_MS = 25 * 60 * 1000;
/**
 * Bootstrap re-scrape cadence: `at`/`bl`/`f.sid` rotate on Google's build
 * schedule, so a long-running gateway must not hold them forever.
 */
const BOOTSTRAP_TTL_MS = 30 * 60 * 1000;

/** Header names a page-context fetch silently drops; the browser owns them. */
const IN_PAGE_FORBIDDEN_HEADERS = [
  'user-agent',
  'cookie',
  'referer',
  'origin',
  'accept-language',
  'host'
];

const UUID_UPPER = (): string => randomUUID().toUpperCase();

export class GeminiWebProvider implements ProviderAdapter {
  readonly id = GEMINI_WEB_PROVIDER_ID;
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly browserTransport: boolean;
  private readonly browserReady?: () => boolean;
  private readonly transportUserAgent?: string;
  private bootstrap?: { value: GeminiWebBootstrap; fetchedAt: number };
  /** Newest PSIDTS earned via RotateCookies (node transport only). */
  private rotatedPsidts?: string;
  private lastRotationAt = 0;
  private rotationInFlight?: Promise<void>;
  /** Per-client generation id, echoed inside the model-routing header. */
  private readonly generationId = UUID_UPPER();
  /** Model registry as last seen by listModels, keyed by public name. */
  private readonly modelEntries = new Map<string, GeminiWebModelEntry>();

  constructor(options: GeminiWebProviderOptions = {}) {
    this.baseUrl = (options.baseUrl ?? GEMINI_WEB_DEFAULT_BASE_URL).replace(/\/$/, '');
    this.fetchFn = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
    this.browserTransport = options.browserTransport ?? false;
    this.browserReady = options.browserReady;
    this.transportUserAgent = options.userAgent;
  }

  async chatCompletion(request: ProviderChatCompletionRequest): Promise<ProviderTextResult> {
    let content = '';
    let reasoning = '';
    const id = `chatcmpl_${crypto.randomUUID()}`;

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

    return { id, model: request.providerModel, content };
  }

  async *streamChatCompletion(
    request: ProviderChatCompletionRequest
  ): AsyncIterable<ProviderStreamEvent> {
    const session = this.resolveSession(request.credential);
    const modelEntry = await this.resolveModelEntry(request.providerModel, request.credential);

    // One honest retry: a mid-stream auth failure usually means the at token
    // or PSIDTS rotated server-side; a forced re-bootstrap recovers.
    for (let attempt = 0; ; attempt++) {
      try {
        yield* this.runGeneration(request, session, modelEntry, attempt > 0);
        return;
      } catch (error) {
        if (error instanceof GeminiWebSessionExpiredError && attempt === 0) {
          this.bootstrap = undefined;
          continue;
        }
        throw error;
      }
    }
  }

  async listModels(request: ProviderModelListRequest): Promise<string[]> {
    if (!request.credential && !this.browserTransport) {
      return [];
    }
    // Never spawn the resident browser just to count models — curated static
    // entries remain available until a real generation launches it.
    if (this.browserTransport && this.browserReady && !this.browserReady()) {
      return [];
    }

    return this.discoverModels(request.credential);
  }

  private async discoverModels(
    credential: ProviderCredential | undefined
  ): Promise<string[]> {
    const session = this.resolveSession(credential);
    const bootstrap = await this.getBootstrap(session, false);
    const response = await this.fetchFn(`${this.geminiUrl(`${BATCH_EXECUTE_PATH}?${new URLSearchParams({
      rpcids: USER_STATUS_RPCID,
      hl: 'en',
      _reqid: String(randomReqId()),
      rt: 'c',
      'source-path': this.geminiPath('/app', session)
    })}`, session)}`, {
      method: 'POST',
      headers: this.createHeaders(session, {
        [MODEL_HEADER_KEY]: JSON.stringify(buildModelHeader({ generationId: this.generationId })),
        'x-goog-ext-73010989-jspb': '[0]'
      }),
      body: new URLSearchParams({
        at: bootstrap.at,
        'f.req': JSON.stringify([[[USER_STATUS_RPCID, '[]', null, 'generic']]])
      }).toString()
    });

    if (!response.ok) {
      throw classifyGeminiHttpFailure(response.status, await response.text());
    }

    const frames = scanGeminiFrames(await response.text()).frames;
    const entries = extractGeminiModelEntries(frames);
    if (entries.length === 0) {
      if (process.env.GEMINI_DEBUG_REGISTRY) {
        console.error(
          '[gemini-debug] frames:', frames.length,
          'dump:', JSON.stringify(frames).slice(0, 3000)
        );
      }
      throw new Error(
        'Gemini web model discovery returned no available models (see docs/GEMINI-WEB-GUIDE.md).'
      );
    }

    this.modelEntries.clear();
    for (const entry of entries) {
      this.modelEntries.set(entry.name, entry);
    }
    return entries.map((entry) => entry.name);
  }

  private async *runGeneration(
    request: ProviderChatCompletionRequest,
    session: GeminiWebSession,
    modelEntry: GeminiWebModelEntry | undefined,
    forceRefresh: boolean
  ): AsyncIterable<ProviderStreamEvent> {
    const bootstrap = await this.getBootstrap(session, forceRefresh);

    const requestId = UUID_UPPER();
    const inner = buildGeminiInnerRequest({
      prompt: flattenGeminiMessages(request.messages),
      requestId,
      modelNumber: modelEntry?.modelNumber
    });

    const response = await this.fetchFn(
      `${this.geminiUrl(GENERATE_PATH, session)}?${new URLSearchParams({
        at: bootstrap.at,
        hl: 'en',
        _reqid: String(randomReqId()),
        rt: 'c',
        bl: bootstrap.bl,
        'f.sid': bootstrap.fsid
      })}`,
      {
        method: 'POST',
        headers: this.createHeaders(session, {
          ...(modelEntry
            ? { [MODEL_HEADER_KEY]: JSON.stringify(buildModelHeader({ entry: modelEntry, generationId: this.generationId })) }
            : {}),
          [TRACE_HEADER_KEY]: JSON.stringify([requestId, 1]),
          ...COMPANION_HEADER_KEYS
        }),
        body: new URLSearchParams({
          at: bootstrap.at,
          'f.req': JSON.stringify([null, JSON.stringify(inner)])
        }).toString()
      }
    );

    if (!response.ok) {
      throw classifyGeminiHttpFailure(response.status, await response.text());
    }
    if (!response.body) {
      throw new Error('Gemini web stream returned no body.');
    }

    yield* this.parseGeminiStream(response, request.providerModel);
  }

  /**
   * Reads the batchexecute chunk stream: `)]}'`-prefixed frames that may be
   * newline-delimited or length-prefixed (both occur in the wild). Each
   * generation frame carries the CUMULATIVE answer text and thoughts, so
   * deltas are the growth over what was already emitted.
   */
  private async *parseGeminiStream(
    response: Response,
    model: string
  ): AsyncIterable<ProviderStreamEvent> {
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    const created = Math.floor(this.now() / 1000);
    const responseId = `chatcmpl-${crypto.randomUUID()}`;
    const baseChunk = { id: responseId, object: 'chat.completion.chunk', created, model };

    let buffer = '';
    let lastText = '';
    let lastThoughts = '';
    let sentRole = false;
    let finished = false;

    const chunk = (delta: Record<string, unknown>, finishReason: string | null = null) => ({
      type: 'chat.completion.chunk' as const,
      data: {
        ...baseChunk,
        choices: [{ index: 0, delta, finish_reason: finishReason }]
      }
    });

    const emit = function* (delta: Record<string, unknown>): Generator<ProviderStreamEvent> {
      if (!sentRole) {
        sentRole = true;
        yield chunk({ role: 'assistant', content: '' });
      }
      yield chunk(delta);
    };

    while (!finished) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }

      buffer += decoder.decode(value, { stream: true });
      const { frames, remainder } = scanGeminiFrames(buffer);
      buffer = remainder;

      for (const frame of frames) {
        for (const payload of generationPayloads(frame)) {
          const error = classifyGeminiPayloadError(payload);
          if (error) {
            throw error;
          }

          const candidate = Array.isArray(payload[4]) ? payload[4][0] : undefined;
          if (!Array.isArray(candidate)) {
            continue;
          }

          const thoughts = readString(candidate, [37, 0, 0]);
          if (thoughts !== undefined && thoughts.length > lastThoughts.length) {
            yield* emit({ reasoning_content: thoughts.slice(lastThoughts.length) });
            lastThoughts = thoughts;
          }

          const text = readJoinedParts(candidate, [1]);
          if (text.length > lastText.length) {
            yield* emit({ content: text.slice(lastText.length) });
            lastText = text;
          }

          // The completion indicator flips to 2 on the final frame.
          const state = readNumber(payload, [8, 0]);
          if (state === 2) {
            finished = true;
          }
        }
      }
    }

    if (!sentRole) {
      // Empty answer; still open and close the delta protocol politely.
      yield chunk({ role: 'assistant', content: '' });
    }
    yield chunk({}, 'stop');
  }

  /**
   * Scrapes the WIZ_global_data bootstrap tokens from the /app page. Works
   * through both transports: node fetch with cookies, or the in-page fetch of
   * the resident browser (whose jar authenticates).
   */
  private async getBootstrap(
    session: GeminiWebSession,
    forceRefresh: boolean
  ): Promise<GeminiWebBootstrap> {
    if (!this.browserTransport) {
      // PSIDTS expires after ~30 minutes; the /app bootstrap GET with a stale
      // one is answered with the sign-in page, so a fresh rotation must land
      // BEFORE any request that authenticates with the cookie header.
      await this.rotateCookiesIfNeeded(session);
    }

    if (
      !forceRefresh &&
      this.bootstrap &&
      this.now() - this.bootstrap.fetchedAt < BOOTSTRAP_TTL_MS
    ) {
      return this.bootstrap.value;
    }

    const response = await this.fetchFn(
      `${this.geminiUrl(INIT_PATH, session)}?hl=en`,
      { headers: this.createHeaders(session, { accept: 'text/html' }) }
    );

    if (response.status === 401 || response.status === 403) {
      throw classifyGeminiHttpFailure(response.status, await response.text());
    }
    if (!response.ok) {
      throw new Error(`Gemini web init page failed (${response.status}): ${(await response.text()).slice(0, 200)}`);
    }

    const bootstrap = parseGeminiBootstrapPage(await response.text());
    this.bootstrap = { value: bootstrap, fetchedAt: this.now() };
    return bootstrap;
  }

  /** PSIDTS keep-alive for node transport (best-effort, single-flight). */
  private async rotateCookiesIfNeeded(session: GeminiWebSession): Promise<void> {
    if (this.browserTransport || !session.cookie && !session.cookies && !session.psid) {
      return;
    }
    if (this.now() - this.lastRotationAt < PSIDTS_ROTATE_INTERVAL_MS) {
      return;
    }
    if (this.rotationInFlight) {
      return this.rotationInFlight;
    }

    this.lastRotationAt = this.now();
    this.rotationInFlight = (async () => {
      try {
        const response = await this.fetchFn(ROTATE_COOKIES_URL, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: 'https://accounts.google.com',
            ...(session.userAgent || this.transportUserAgent
              ? { 'user-agent': session.userAgent ?? this.transportUserAgent! }
              : {}),
            ...(buildCookieHeader(session) ? { cookie: buildCookieHeader(session) } : {})
          },
          // The body must be exactly this string; Google rejects anything else.
          body: '[000,"-0000000000000000000"]'
        });

        const setCookies =
          typeof response.headers.getSetCookie === 'function'
            ? response.headers.getSetCookie()
            : [];
        const psidts = setCookies
          .map((line) => /^__Secure-1PSIDTS=([^;]+)/.exec(line)?.[1])
          .find((value): value is string => Boolean(value));
        if (psidts) {
          this.rotatedPsidts = psidts;
        }
      } catch {
        // Rotation is a keep-alive; the old PSIDTS stays valid for a while.
      } finally {
        this.rotationInFlight = undefined;
      }
    })();
    return this.rotationInFlight;
  }

  /**
   * The session blob when the caller carries one; in browser-transport mode
   * the resident page's cookie jar IS the session, so a synthetic session
   * (transport user agent for node-transport header parity) is enough.
   */
  private resolveSession(credential: ProviderCredential | undefined): GeminiWebSession {
    if (credential?.type === 'api-key' && credential.value) {
      return parseGeminiWebSession(credential.value);
    }
    if (this.browserTransport) {
      return { userAgent: this.transportUserAgent ?? FALLBACK_USER_AGENT };
    }
    throw new ProviderCredentialMissingError(
      'Gemini web credentials are missing. Set GEMINI_WEB_SESSION to the session JSON ' +
        'captured by npm run setup gemini-web (see docs/GEMINI-WEB-GUIDE.md) before ' +
        'using this provider.'
    );
  }

  /**
   * Named models route through the account's model registry: the opaque
   * modelId and modelNumber only exist there. An unresolvable name is an
   * honest error — silently routing to the account default would alias the
   * model (the same trap chatgpt-web's silent slug aliasing taught us).
   */
  private async resolveModelEntry(
    providerModel: string,
    credential: ProviderCredential | undefined
  ): Promise<GeminiWebModelEntry | undefined> {
    if (providerModel === 'auto' || providerModel === '') {
      return undefined;
    }
    if (!this.modelEntries.has(providerModel)) {
      // A real generation resolving a named model MAY warm the resident
      // browser — only catalog listings are barred from spawning it.
      await this.discoverModels(credential);
    }
    const entry = this.modelEntries.get(providerModel);
    if (!entry) {
      throw new Error(
        `Model "${providerModel}" is not in this account's Gemini web model registry. ` +
          `Available: ${[...this.modelEntries.keys()].join(', ') || '(registry unreachable)'}. ` +
          'Use gemini-web/auto for the account default.'
      );
    }
    return entry;
  }

  private createHeaders(
    session: GeminiWebSession,
    extra: Record<string, string> = {}
  ): Record<string, string> {
    const cookie = buildCookieHeader(session, this.rotatedPsidts);
    const base: Record<string, string> = {
      'user-agent': session.userAgent ?? this.transportUserAgent ?? FALLBACK_USER_AGENT,
      'accept-language': 'en-US,en;q=0.9',
      ...(cookie ? { cookie } : {}),
      origin: this.baseUrl,
      referer: `${this.baseUrl}/`,
      'x-same-domain': '1',
      'content-type': 'application/x-www-form-urlencoded;charset=utf-8',
      ...extra
    };

    if (this.browserTransport) {
      // The fetch runs inside a gemini.google.com page: the browser supplies
      // cookies, user agent, origin, and referer (fetch silently drops those
      // header names in-page anyway), and Google sees a real Chrome.
      return Object.fromEntries(
        Object.entries(base).filter(([name]) => !IN_PAGE_FORBIDDEN_HEADERS.includes(name))
      );
    }

    return base;
  }

  /** gemini.google.com rewrites paths to /u/N/ for secondary accounts. */
  private geminiPath(path: string, session: GeminiWebSession): string {
    const authUser = session.authUser ?? 0;
    return authUser > 0 ? `/u/${authUser}${path}` : path;
  }

  private geminiUrl(path: string, session: GeminiWebSession): string {
    return `${this.baseUrl}${this.geminiPath(path, session)}`;
  }
}

/**
 * The StreamGenerate endpoint accepts exactly one message per call (the
 * conversation lives server-side), so — like the qwen-web bridge — the whole
 * conversation is flattened into a single prompt with role prefixes, as the
 * web transcript would read.
 */
export function flattenGeminiMessages(
  messages: Array<{ role: string; content: string }>
): string {
  const roleLabel: Record<string, string> = {
    system: 'System',
    user: 'User',
    assistant: 'Assistant',
    tool: 'Tool'
  };

  return messages
    .filter((message) => message.content.trim().length > 0)
    .map((message) => `[${roleLabel[message.role] ?? 'User'}]: ${message.content.trim()}`)
    .join('\n\n');
}

/**
 * Builds the 81-slot sparse f.req inner array the StreamGenerate endpoint
 * expects. The shape is a port of what the browser sends (see
 * docs/GEMINI-WEB-RESEARCH.md); unknown slots stay null.
 */
export function buildGeminiInnerRequest(options: {
  prompt: string;
  requestId: string;
  modelNumber?: number;
  temporary?: boolean;
}): unknown[] {
  const inner: unknown[] = new Array(INNER_LENGTH).fill(null);
  inner[0] = [options.prompt, 0, null, null, null, null, 0];
  inner[1] = ['en'];
  inner[2] = [...DEFAULT_METADATA];
  inner[6] = [1];
  inner[7] = 1; // streaming flag
  inner[10] = 1;
  inner[11] = 0;
  inner[17] = [[0]];
  inner[18] = 0;
  inner[27] = 1;
  inner[30] = [4];
  inner[41] = [1];
  if (options.temporary !== false) {
    inner[TEMPORARY_CHAT_FLAG_INDEX] = 1;
  }
  inner[53] = 0;
  inner[59] = options.requestId;
  inner[61] = [];
  inner[68] = 1;
  inner[79] = options.modelNumber ?? 1;
  inner[80] = 1;
  return inner;
}

/**
 * The model-routing JSPB header value. With a registry entry it names the
 * model; without one (discovery calls, the `auto` default) it only carries
 * the client generation id.
 */
export function buildModelHeader(options: {
  entry?: GeminiWebModelEntry;
  generationId: string;
}): unknown[] {
  const capacityField = options.entry?.capacityField ?? 12;
  const header: unknown[] = new Array(capacityField + 5).fill(null);
  header[0] = 1;
  if (options.entry) {
    header[4] = options.entry.modelId;
  }
  header[8] = [4, 5, 6, 8];
  if (options.entry?.capacity !== undefined) {
    header[capacityField - 1] = options.entry.capacity;
  }
  if (options.entry) {
    header[capacityField + 2] = options.entry.modelNumber;
    header[capacityField + 3] = 1;
  }
  header[capacityField + 4] = options.generationId;
  return header;
}

/**
 * Scrapes the bootstrap tokens out of a WIZ_global_data-bearing page. The
 * data appears either as an object literal (`{"SNlM0e":"…"}`) or in the
 * batchexecute-serialized array form (`["SNlM0e","…"]`); both are accepted.
 */export function parseGeminiBootstrapPage(html: string): GeminiWebBootstrap {
  const at = /"SNlM0e"\s*[:,]\s*"([^"]+)"/.exec(html)?.[1];
  const bl = /"cfb2h"\s*[:,]\s*"([^"]+)"/.exec(html)?.[1] ?? '';
  const fsid = /"FdrFJe"\s*[:,]\s*"([^"]+)"/.exec(html)?.[1] ?? '';

  if (!at) {
    // A signed-out /app page answers without the access token.
    if (/sign in|accounts\.google\.com\/ServiceLogin/i.test(html)) {
      throw new GeminiWebSessionExpiredError('the /app page redirected to sign-in');
    }
    throw new GeminiWebSessionExpiredError('the /app page carries no SNlM0e token');
  }

  return { at, bl, fsid };
}

/**
 * Parses the credential value into a session, accepting a pasted raw Cookie
 * header (qwencloud-web style) or individual cookie values too.
 */
export function parseGeminiWebSession(value: string): GeminiWebSession {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new ProviderCredentialMissingError(
      'Gemini web credentials are missing. Set GEMINI_WEB_SESSION to the session JSON ' +
        'captured by npm run setup gemini-web (see docs/GEMINI-WEB-GUIDE.md).'
    );
  }

  if (trimmed.includes('__Secure-1PSID=') && !trimmed.startsWith('{')) {
    const cookies: Record<string, string> = {};
    for (const part of trimmed.split(';')) {
      const eq = part.indexOf('=');
      if (eq > 0) {
        const name = part.slice(0, eq).trim();
        const cookieValue = part.slice(eq + 1).trim();
        if (name && cookieValue) {
          cookies[name] = cookieValue;
        }
      }
    }
    return { cookies, userAgent: FALLBACK_USER_AGENT };
  }

  if (!trimmed.startsWith('{')) {
    // A bare __Secure-1PSID value.
    return { psid: trimmed, userAgent: FALLBACK_USER_AGENT };
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    throw new ProviderCredentialMissingError(
      'GEMINI_WEB_SESSION is not valid JSON. Re-run npm run setup gemini-web to ' +
        'capture a fresh session blob.'
    );
  }

  const pick = (key: string): string | undefined => {
    const raw = parsed[key];
    return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : undefined;
  };

  const cookie = pick('cookie');
  const psid = pick('psid') ?? pick('__Secure-1PSID');
  const psidts = pick('psidts') ?? pick('__Secure-1PSIDTS');
  const cookiesRaw = parsed.cookies;
  const cookies =
    cookiesRaw && typeof cookiesRaw === 'object' && !Array.isArray(cookiesRaw)
      ? Object.fromEntries(
          Object.entries(cookiesRaw as Record<string, unknown>).filter(
            ([, cookieValue]) => typeof cookieValue === 'string' && cookieValue.length > 0
          ) as Array<[string, string]>
        )
      : undefined;

  const authUserRaw = parsed.authUser;
  const authUser =
    typeof authUserRaw === 'number' && Number.isInteger(authUserRaw) && authUserRaw >= 0
      ? authUserRaw
      : undefined;

  if (!cookie && !psid && !(cookies && cookies['__Secure-1PSID'])) {
    throw new ProviderCredentialMissingError(
      'GEMINI_WEB_SESSION is missing its cookies (no __Secure-1PSID). Re-run ' +
        'npm run setup gemini-web to capture a fresh session blob.'
    );
  }

  return {
    ...(cookie ? { cookie } : {}),
    ...(cookies && Object.keys(cookies).length > 0 ? { cookies } : {}),
    ...(psid ? { psid } : {}),
    ...(psidts ? { psidts } : {}),
    userAgent: pick('userAgent') ?? FALLBACK_USER_AGENT,
    ...(authUser !== undefined ? { authUser } : {}),
    email: pick('email')
  };
}

/** Reads nested array slots defensively; undefined when the path breaks. */
function readSlot(value: unknown, path: number[]): unknown {
  let current: unknown = value;
  for (const index of path) {
    if (!Array.isArray(current) || index >= current.length) {
      return undefined;
    }
    current = current[index];
  }
  return current;
}

function readString(value: unknown, path: number[]): string | undefined {
  const slot = readSlot(value, path);
  return typeof slot === 'string' ? slot : undefined;
}

function readNumber(value: unknown, path: number[]): number | undefined {
  const slot = readSlot(value, path);
  return typeof slot === 'number' ? slot : undefined;
}

/** Candidate text parts live at [1] as an array of strings. */
function readJoinedParts(candidate: unknown[], path: number[]): string {
  const parts = readSlot(candidate, path);
  if (!Array.isArray(parts)) {
    return '';
  }
  return parts.filter((part): part is string => typeof part === 'string').join('');
}

function randomReqId(): number {
  return 10_000 + Math.floor(Math.random() * 90_000);
}

/**
 * Scans a batchexecute chunk buffer for complete top-level JSON arrays.
 * Responses come either newline-delimited or as length-prefixed frames with
 * no separators, so the scan tracks bracket depth outside strings; the
 * `)]}'` XSSI prefix and a leading lengths-only array are skipped. Anything
 * after the last complete frame is returned as the remainder for the next
 * read (a partial frame re-scans fine — the prefix and lengths-line
 * detection are idempotent).
 */
export function scanGeminiFrames(input: string): { frames: unknown[][]; remainder: string } {
  let text = input;
  let offset = 0;
  const frames: unknown[][] = [];

  const prefixIndex = text.indexOf(")]}'");
  if (prefixIndex !== -1 && prefixIndex < 8) {
    offset = prefixIndex + 4;
    text = text.slice(offset);
  }

  let lastCompleteEnd = -1;
  let start = -1;
  let depth = 0;
  let inString = false;
  let escaped = false;
  let lengthsLineSeen = false;

  for (let i = 0; i < text.length; i++) {
    const char = text[i];

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (char === '\\') {
        escaped = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }

    if (char === '"') {
      inString = true;
      continue;
    }

    if (char === '[') {
      if (depth === 0) {
        start = i;
      }
      depth++;
      continue;
    }

    if (char === ']') {
      if (depth === 0) {
        continue;
      }
      depth--;
      if (depth === 0 && start >= 0) {
        let frame: unknown;
        try {
          frame = JSON.parse(text.slice(start, i + 1));
        } catch {
          continue;
        }
        lastCompleteEnd = i + 1;
        if (
          !lengthsLineSeen &&
          Array.isArray(frame) &&
          frame.length > 0 &&
          frame.every((item) => typeof item === 'number')
        ) {
          // The streamed form leads with a byte-length table, not a frame.
          lengthsLineSeen = true;
        } else if (Array.isArray(frame)) {
          lengthsLineSeen = true;
          frames.push(frame);
        }
        start = -1;
      }
    }
  }

  const consumed = lastCompleteEnd >= 0 ? offset + lastCompleteEnd : 0;
  return { frames, remainder: input.slice(consumed) };
}

/**
 * Picks the generation payloads out of a parsed frame: batchexecute
 * envelopes tagged `wrb.fr` whose payload (a JSON string or already-decoded
 * array) carries the candidate list at [4].
 */
export function generationPayloads(frame: unknown[]): unknown[][] {
  const payloads: unknown[][] = [];
  for (const record of frame) {
    if (!Array.isArray(record) || record[0] !== 'wrb.fr') {
      continue;
    }
    let payload = record[2];
    if (typeof payload === 'string') {
      try {
        payload = JSON.parse(payload);
      } catch {
        continue;
      }
    }
    if (Array.isArray(payload)) {
      payloads.push(payload);
    }
  }
  return payloads;
}

/** Maps in-payload failure markers to the typed errors. */
function classifyGeminiPayloadError(payload: unknown[]): Error | undefined {
  const rejectCode = readNumber(payload, [5, 0]);
  if (rejectCode === 7) {
    return new GeminiWebSessionExpiredError('batchexecute rejected the request (code 7)');
  }

  const message = readString(payload, [5, 2, 0, 1, 0]);
  if (!message) {
    return undefined;
  }
  return classifyGeminiFailureMessage(message);
}

function classifyGeminiFailureMessage(message: string): Error {
  if (/USAGE_LIMIT_EXCEEDED|usage limit|quota/i.test(message)) {
    return new GeminiWebRateLimitError(message);
  }
  if (/IP_TEMPORARILY_BLOCKED|unusual traffic|blocked/i.test(message)) {
    return new GeminiWebBlockedError(message);
  }
  if (/MODEL_INCONSISTENT|MODEL_HEADER_INVALID/i.test(message)) {
    return new Error(
      `Gemini web rejected the model selection: ${message}. The account's model registry ` +
        'may have rotated; retry or use gemini-web/auto.'
    );
  }
  if (/session|sign in|unauthenticated/i.test(message)) {
    return new GeminiWebSessionExpiredError(message);
  }
  return new Error(`Gemini web stream error: ${message}`);
}

function classifyGeminiHttpFailure(status: number, body: string): Error {
  if (status === 401 || status === 403) {
    if (/unusual traffic|captcha/i.test(body)) {
      return new GeminiWebBlockedError(`HTTP ${status}`);
    }
    return new GeminiWebSessionExpiredError(`HTTP ${status}`);
  }
  if (status === 429) {
    return new GeminiWebRateLimitError(`HTTP ${status}`);
  }
  return new Error(`Gemini web request failed (${status}): ${body.slice(0, 300)}`);
}

/**
 * Extracts the account's model registry from user-status frames: entries at
 * status[15], tier flags at [16]/[17], validity gate status[14] === 1000.
 */
export function extractGeminiModelEntries(frames: unknown[][]): GeminiWebModelEntry[] {
  const entries: GeminiWebModelEntry[] = [];

  for (const frame of frames) {
    for (const record of frame) {
      if (!Array.isArray(record) || record[0] !== 'wrb.fr') {
        if (Array.isArray(record) && record[0] === 'er') {
          continue;
        }
        continue;
      }
      let payload = record[2];
      if (typeof payload === 'string') {
        try {
          payload = JSON.parse(payload);
        } catch {
          continue;
        }
      }
      if (!Array.isArray(payload)) {
        continue;
      }

      const gate = readNumber(payload, [14]);
      if (gate !== undefined && gate !== 1000) {
        throw new GeminiWebBlockedError(`account cannot select models (status ${gate})`);
      }
      if (!Array.isArray(payload[15])) {
        continue;
      }

      const status = payload;

      const tiers = Array.isArray(status[16]) ? status[16] : [];
      const capabilities = Array.isArray(status[17]) ? status[17] : [];
      const [capacity, capacityField] = geminiCapacity(tiers, capabilities);

      for (const rawEntry of status[15]) {
        if (!Array.isArray(rawEntry)) {
          continue;
        }
        const entry = rawEntry;
        const modelId = firstString(entry, [0]);
        if (!modelId) {
          continue;
        }
        const modelNumber = readNumber(entry, [17]) ?? readNumber(entry, [9]) ?? 1;
        if (modelNumber <= 0) {
          continue;
        }
        const displayName = firstString(entry, [11, 19, 1]);
        entries.push({
          name: geminiModelName(entry, modelId),
          modelId,
          modelNumber,
          ...(displayName ? { displayName } : {}),
          capacity,
          capacityField
        });
      }
    }
  }

  // De-duplicate names (first registry entry wins) keeping insertion order.
  const seen = new Set<string>();
  return entries.filter((entry) => {
    if (seen.has(entry.name)) {
      return false;
    }
    seen.add(entry.name);
    return true;
  });
}

function firstString(entry: unknown[], paths: number[]): string | undefined {
  for (const path of paths) {
    const value = entry[path];
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim();
    }
  }
  return undefined;
}

/**
 * Public model name: prefer the registry's own public slug, falling back to a
 * slugified display name, then the opaque model id.
 */
function geminiModelName(entry: unknown[], modelId: string): string {
  const publicName = firstString(entry, [10, 1]);
  if (publicName && /^[a-z0-9][a-z0-9.-]*$/i.test(publicName)) {
    return publicName.toLowerCase();
  }
  const displayName = firstString(entry, [11, 19, 1]);
  if (displayName) {
    const slug = displayName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    if (slug) {
      return slug;
    }
  }
  return modelId;
}

/** Tier/capacity matrix ported from the Go reference (see research notes). */
function geminiCapacity(
  tiers: unknown[],
  capabilities: unknown[]
): [number | undefined, number] {
  const has = (list: unknown[], flag: number): boolean => list.includes(flag);
  if (has(tiers, 21)) {
    return [1, 13];
  }
  if (has(tiers, 22)) {
    return [2, 13];
  }
  if (has(capabilities, 115)) {
    return [4, 12];
  }
  if (has(tiers, 16) || has(capabilities, 106)) {
    return [3, 12];
  }
  if (has(tiers, 8) || has(capabilities, 19)) {
    return [2, 12];
  }
  return [1, 12];
}

function buildCookieHeader(session: GeminiWebSession, rotatedPsidts?: string): string {
  if (session.cookie) {
    if (!rotatedPsidts) {
      return session.cookie;
    }
    // Substitute the newest PSIDTS; append it when the captured header
    // carried none (a fresh rotation is valid either way).
    return /__Secure-1PSIDTS=/.test(session.cookie)
      ? session.cookie.replace(/(__Secure-1PSIDTS=)[^;]*/g, `$1${rotatedPsidts}`)
      : `${session.cookie}; __Secure-1PSIDTS=${rotatedPsidts}`;
  }

  const jar: Record<string, string> = { ...(session.cookies ?? {}) };
  if (session.psid) {
    jar['__Secure-1PSID'] = session.psid;
  }
  const psidts = rotatedPsidts ?? session.psidts;
  if (psidts) {
    jar['__Secure-1PSIDTS'] = psidts;
  }

  return Object.entries(jar)
    .map(([name, value]) => `${name}=${value}`)
    .join('; ');
}
