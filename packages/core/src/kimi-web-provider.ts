import { ProviderCredentialMissingError } from './errors.js';
import { flattenChatMessagesForTextProviders } from './chat-content-parts.js';
import type {
  ProviderAdapter,
  ProviderChatCompletionRequest,
  ProviderCredential,
  ProviderModelListRequest,
  ProviderStreamEvent,
  ProviderTextResult
} from './types.js';

export const KIMI_WEB_PROVIDER_ID = 'kimi-web';
export const KIMI_WEB_DEFAULT_BASE_URL = 'https://www.kimi.ai';
export const KIMI_WEB_CHAT_PATH = '/apiv2/kimi.gateway.chat.v1.ChatService/Chat';
export const KIMI_WEB_DELETE_CHAT_PATH = '/apiv2/kimi.gateway.chat.v1.ChatService/DeleteChat';
export const KIMI_WEB_REFRESH_PATH = '/api/auth/token/refresh';

/**
 * kimi.com's chat surface speaks the Connect protocol (gRPC-JSON over
 * HTTP), verified live 2026-10-04 against www.kimi.ai. The request body
 * is one connect frame; the response is a framed event stream where
 * reasoning rides `block.think.content` frames and answers ride
 * `block.text.content` frames (live record: docs/KIMI-WEB-RESEARCH.md).
 */

/**
 * Thinking is a request flag on the same wire model, so curated public
 * models differ by this providerModel suffix; it is stripped before the
 * request is sent (k3-agent is thinking-only regardless — the suffix only
 * picks its reasoning effort).
 */
export const KIMI_WEB_THINKING_SUFFIX = ':thinking';

export interface KimiWebModelSpec {
  scenario: string;
  kimiPlusId?: string;
  /** The wire model ignores `thinking: false` (no NONE effort exists). */
  thinkingOnly: boolean;
  /** reasoning_effort sent for the plain and :thinking curated variants. */
  efforts: { plain: string; thinking: string };
}

/**
 * The wire models the free (Adagio) tier actually completes, pinned from
 * the live GetAvailableModels listing 2026-10-04. `k28-agent-preview`
 * also appears there but answers `resource_exhausted` on the free tier,
 * so it stays un-curated.
 */
export const KIMI_WEB_MODEL_SPECS: Record<string, KimiWebModelSpec> = {
  'k2d6-chat': {
    scenario: 'SCENARIO_CHAT',
    thinkingOnly: false,
    efforts: { plain: 'REASONING_EFFORT_NONE', thinking: 'REASONING_EFFORT_LOW' }
  },
  'k3-agent': {
    scenario: 'SCENARIO_OK_COMPUTER',
    kimiPlusId: 'ok-computer',
    thinkingOnly: true,
    efforts: { plain: 'REASONING_EFFORT_LOW', thinking: 'REASONING_EFFORT_HIGH' }
  }
};

/** The durable credential blob written by npm run auth:kimi-web. */
export interface KimiWebSession {
  /** Long-lived JWT (typ "refresh"); exchanged for access JWTs at runtime. */
  refreshToken?: string;
  /** A live access JWT (typ "access"), if one was captured or minted. */
  accessToken?: string;
  /** The browser's real X-Msh-Device-Id, replayed per request. */
  deviceId?: string;
  userAgent?: string;
  capturedAt?: string;
}

export interface KimiWebProviderOptions {
  baseUrl?: string;
  fetch?: typeof fetch;
  now?: () => number;
  /** Stable per-install device id; a browser-shaped 19-digit id by default. */
  deviceId?: string;
  /** Notified whenever a refresh exchange mints a new access token. */
  onTokenRefreshed?: (accessToken: string) => void;
}

/** The refresh exchange failed — the sign-in itself must be redone by hand. */
export class KimiWebSessionExpiredError extends Error {
  constructor(detail?: string) {
    super(
      `The kimi.com web session is no longer valid${detail ? `: ${detail}` : ''}. ` +
        'Run npm run auth:kimi-web to sign in again (see docs/KIMI-WEB-GUIDE.md).'
    );
    this.name = 'KimiWebSessionExpiredError';
  }
}

/** The account is rate-limited; the surface's Retry-After names the cooldown. */
export class KimiWebRateLimitError extends Error {
  readonly retryAfterSeconds: number | undefined;
  readonly retryAt: string | undefined;

  constructor(retryAfterSeconds?: number, now: () => number = Date.now) {
    super(
      retryAfterSeconds !== undefined
        ? `kimi.com rate-limited this account; retry at ${new Date(
            now() + retryAfterSeconds * 1000
          ).toISOString()}.`
        : 'kimi.com rate-limited this account; retry after a short cooldown.'
    );
    this.name = 'KimiWebRateLimitError';
    this.retryAfterSeconds = retryAfterSeconds;
    this.retryAt =
      retryAfterSeconds !== undefined
        ? new Date(now() + retryAfterSeconds * 1000).toISOString()
        : undefined;
  }
}

/** The account tier cannot use the requested model (free-tier capacity gates). */
export class KimiWebTierError extends Error {
  constructor(detail?: string) {
    super(
      `kimi.com refused this model for the current account tier${detail ? `: ${detail}` : ''}. ` +
        'Free (Adagio) accounts reach the curated chat and K3 models; the gated model ' +
        'needs a membership (see docs/KIMI-WEB-GUIDE.md).'
    );
    this.name = 'KimiWebTierError';
  }
}

interface KimiJwtClaims {
  typ?: string;
  app_id?: string;
  exp?: number;
  iat?: number;
}

/** Decodes a kimi JWT's claims without validating the signature. */
export function parseKimiJwtClaims(token: string): KimiJwtClaims | undefined {
  const parts = token.split('.');
  if (parts.length !== 3) {
    return undefined;
  }
  try {
    const payload = Buffer.from(parts[1], 'base64url').toString('utf8');
    const claims = JSON.parse(payload) as KimiJwtClaims;
    return typeof claims === 'object' && claims !== null ? claims : undefined;
  } catch {
    return undefined;
  }
}

/** Both kimi token kinds are JWTs distinguished by the `typ` claim. */
export function detectKimiTokenType(token: string): 'access' | 'refresh' | 'unknown' {
  const claims = parseKimiJwtClaims(token);
  if (claims?.app_id === 'kimi' && (claims.typ === 'access' || claims.typ === 'refresh')) {
    return claims.typ;
  }
  return 'unknown';
}

/**
 * Accepts the token-file blob (JSON) or a bare token pasted by hand; a
 * bare JWT is slotted into whichever role its `typ` claim names.
 */
export function parseKimiWebCredentialValue(value: string): KimiWebSession {
  const trimmed = value.trim();
  if (trimmed.startsWith('{')) {
    try {
      const blob = JSON.parse(trimmed) as KimiWebSession;
      if (typeof blob === 'object' && blob !== null) {
        const session: KimiWebSession = {};
        if (typeof blob.refreshToken === 'string' && blob.refreshToken.length > 0) {
          session.refreshToken = blob.refreshToken;
        }
        if (typeof blob.accessToken === 'string' && blob.accessToken.length > 0) {
          session.accessToken = blob.accessToken;
        }
        if (typeof blob.deviceId === 'string' && blob.deviceId.length > 0) {
          session.deviceId = blob.deviceId;
        }
        if (typeof blob.userAgent === 'string') {
          session.userAgent = blob.userAgent;
        }
        if (typeof blob.capturedAt === 'string') {
          session.capturedAt = blob.capturedAt;
        }
        return session;
      }
    } catch {
      // Fall through to the bare-token reading.
    }
  }
  const kind = detectKimiTokenType(trimmed);
  if (kind === 'refresh') {
    return { refreshToken: trimmed };
  }
  if (kind === 'access') {
    return { accessToken: trimmed };
  }
  // An opaque paste with no recognizable shape: treat it as a refresh
  // token — the exchange is the safest first use, and a rejection maps to
  // the honest re-login error.
  return { refreshToken: trimmed };
}

/** Encodes one connect frame: 0x00 flag byte + big-endian length + JSON. */
export function encodeKimiConnectFrame(payload: unknown): Uint8Array<ArrayBuffer> {
  const json = Buffer.from(JSON.stringify(payload), 'utf8');
  const frame = new Uint8Array(new ArrayBuffer(5 + json.length));
  frame[0] = 0x00;
  frame[1] = (json.length >>> 24) & 0xff;
  frame[2] = (json.length >>> 16) & 0xff;
  frame[3] = (json.length >>> 8) & 0xff;
  frame[4] = json.length & 0xff;
  frame.set(json, 5);
  return frame;
}

export function splitKimiWebModel(
  providerModel: string
): { wireModel: string; thinkingRequested: boolean } {
  if (providerModel.endsWith(KIMI_WEB_THINKING_SUFFIX)) {
    return {
      wireModel: providerModel.slice(0, -KIMI_WEB_THINKING_SUFFIX.length),
      thinkingRequested: true
    };
  }
  return { wireModel: providerModel, thinkingRequested: false };
}

/**
 * The Chat call takes the whole conversation as one flattened prompt
 * string with uppercase role prefixes — the deepseek-web/grok-web
 * template; every gateway turn is a fresh kimi.com conversation.
 */
export function flattenKimiMessages(
  messages: Array<{ role: string; content: string }>
): string {
  return messages
    .filter((message) => message.content.trim().length > 0)
    .map((message) => `${message.role.toUpperCase()}: ${message.content.trim()}`)
    .join('\n\n');
}

export function createKimiChatRequestBody(
  wireModel: string,
  thinkingRequested: boolean,
  prompt: string
): Record<string, unknown> {
  const spec = KIMI_WEB_MODEL_SPECS[wireModel];
  if (!spec) {
    throw new Error(
      `Unknown kimi.com web model "${wireModel}". The connector serves ` +
        `(${Object.keys(KIMI_WEB_MODEL_SPECS).join(', ')}), pinned from the live catalog.`
    );
  }
  const thinking = spec.thinkingOnly || thinkingRequested;
  // thinkingOnly models have no plain variant curated — the suffix-less
  // id still runs at the catalog's thinking default effort.
  const reasoningEffort =
    thinkingRequested || spec.thinkingOnly ? spec.efforts.thinking : spec.efforts.plain;
  return {
    scenario: spec.scenario,
    ...(spec.kimiPlusId ? { kimiplusId: spec.kimiPlusId } : {}),
    tools: [],
    message: {
      role: 'user',
      blocks: [{ message_id: '', text: { content: prompt } }],
      scenario: spec.scenario,
      is_goal: false
    },
    options: { thinking, reasoning_effort: reasoningEffort, model: wireModel },
    project_id: ''
  };
}

/**
 * Extracts the human-readable message from a connect error detail — the
 * `value` field is base64 protobuf whose payload holds a locale string
 * plus the message (verified live: "en-US Too many people are chatting
 * with Kimi; a subscription will grant you priority…").
 */
export function decodeKimiErrorDetail(details: unknown): string | undefined {
  if (!Array.isArray(details)) {
    return undefined;
  }
  for (const detail of details) {
    const value = (detail as { value?: unknown })?.value;
    if (typeof value !== 'string' || value.length === 0) {
      continue;
    }
    try {
      const decoded = Buffer.from(value, 'base64').toString('utf8');
      const printable = decoded.replace(/[^\x20-\x7e]+/g, ' ').trim();
      if (printable.length > 0) {
        return printable;
      }
    } catch {
      // Try the next detail.
    }
  }
  return undefined;
}

interface KimiStreamFrame {
  op?: string;
  mask?: string;
  chat?: { id?: unknown };
  block?: { think?: { content?: unknown }; text?: { content?: unknown } };
  message?: { status?: unknown };
  error?: { code?: unknown; message?: unknown; details?: unknown };
  done?: unknown;
  heartbeat?: unknown;
}

/**
 * Parses the framed connect event stream into OpenAI chunks with a
 * thinking/content split. Frames observed live (2026-10-04 capture):
 * `block.think`/`block.text` masks carry new blocks with their opening
 * text, `block.*.content` masks with `op: "append"` carry deltas, the
 * completion signal is `message.status: MESSAGE_STATUS_COMPLETED`
 * followed by `done` — no usage exists on the surface. The chat id from
 * the opening frame is handed to `onChatId` so the caller can delete the
 * throwaway conversation server-side.
 */
export async function* parseKimiWebStream(
  body: ReadableStream<Uint8Array>,
  options: { model: string; now?: () => number; onChatId?: (chatId: string) => void }
): AsyncIterable<ProviderStreamEvent> {
  const now = options.now ?? Date.now;
  const created = Math.floor(now() / 1000);
  const responseId = `chatcmpl-${crypto.randomUUID()}`;
  const baseChunk = { id: responseId, object: 'chat.completion.chunk', created, model: options.model };

  let sentRole = false;
  let finishReason: string | null = null;
  let reportedChatId = false;

  const chunk = (delta: Record<string, unknown>, finish: string | null = null) => ({
    type: 'chat.completion.chunk' as const,
    data: {
      ...baseChunk,
      choices: [{ index: 0, delta, finish_reason: finish }]
    }
  });

  const emit = function* (thinking: boolean, text: string): Generator<ProviderStreamEvent> {
    if (typeof text !== 'string' || text.length === 0) {
      return;
    }
    if (!sentRole) {
      sentRole = true;
      yield chunk({ role: 'assistant', content: '' });
    }
    yield chunk(thinking ? { reasoning_content: text } : { content: text });
  };

  const handleFrame = function* (frame: KimiStreamFrame): Generator<ProviderStreamEvent> {
    if (frame.error) {
      throw classifyKimiErrorFrame(frame.error);
    }
    if (typeof frame.chat?.id === 'string' && frame.chat.id.length > 0 && !reportedChatId) {
      reportedChatId = true;
      options.onChatId?.(frame.chat.id);
    }
    const mask = typeof frame.mask === 'string' ? frame.mask : '';
    if (mask === 'block.think' || mask === 'block.think.content') {
      const text = frame.block?.think?.content;
      if (typeof text === 'string') {
        yield* emit(true, text);
      }
      return;
    }
    if (mask === 'block.text' || mask === 'block.text.content') {
      const text = frame.block?.text?.content;
      if (typeof text === 'string') {
        yield* emit(false, text);
      }
      return;
    }
    if (mask === 'message.status' && frame.message?.status === 'MESSAGE_STATUS_COMPLETED') {
      finishReason = 'stop';
      return;
    }
    if (frame.done) {
      if (finishReason === null) {
        finishReason = 'stop';
      }
      return;
    }
    // Heartbeats, chat metadata, stage markers and message echoes are ignored.
  };

  const reader = body.getReader();
  let buffered = new Uint8Array(0);
  let closed = false;

  const takeFrame = (): KimiStreamFrame | undefined => {
    if (buffered.length < 5) {
      return undefined;
    }
    // view over the pending bytes: [flag(1) | length(4 BE) | payload]
    const flag = buffered[0];
    const length = (buffered[1] << 24) | (buffered[2] << 16) | (buffered[3] << 8) | buffered[4];
    if (length < 0 || buffered.length < 5 + length) {
      return undefined;
    }
    const payload = buffered.subarray(5, 5 + length);
    buffered = buffered.slice(5 + length);
    if ((flag & 0x80) !== 0) {
      // End-of-stream trailer: nothing more will follow.
      closed = true;
      return undefined;
    }
    try {
      return JSON.parse(Buffer.from(payload).toString('utf8')) as KimiStreamFrame;
    } catch {
      return undefined;
    }
  };

  while (!closed) {
    const frame = takeFrame();
    if (frame) {
      yield* handleFrame(frame);
      continue;
    }
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    const merged = new Uint8Array(buffered.length + value.length);
    merged.set(buffered);
    merged.set(value, buffered.length);
    buffered = merged;
  }

  // The stream always ends politely, with whatever finish signal arrived.
  if (!sentRole) {
    yield chunk({ role: 'assistant', content: '' });
  }
  yield chunk({}, finishReason ?? 'stop');
}

function classifyKimiErrorFrame(error: {
  code?: unknown;
  message?: unknown;
  details?: unknown;
}): Error {
  const code = typeof error.code === 'string' ? error.code : '';
  const message = typeof error.message === 'string' ? error.message : '';
  const detail = decodeKimiErrorDetail(error.details) ?? message;
  if (code === 'unauthenticated' || /unauthenticated|invalid user token/i.test(message)) {
    return new KimiWebSessionExpiredError(detail);
  }
  if (code === 'resource_exhausted' || /resource.?exhausted/i.test(message)) {
    return new KimiWebTierError(detail);
  }
  if (/rate.?limit|too many/i.test(`${code} ${message}`)) {
    return new KimiWebRateLimitError();
  }
  return new Error(`kimi.com web stream failed (${code || 'unknown'}): ${detail.slice(0, 200)}`);
}

export class KimiWebProvider implements ProviderAdapter {
  readonly id = KIMI_WEB_PROVIDER_ID;
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly deviceId: string;
  private readonly sessionId: string;
  private readonly onTokenRefreshed: ((accessToken: string) => void) | undefined;

  /** The minted access JWT plus its expiry, cached for proactive refresh. */
  private accessJwt: string | undefined;
  private accessExpiresAt: number | undefined;

  constructor(options: KimiWebProviderOptions = {}) {
    this.baseUrl = (options.baseUrl ?? KIMI_WEB_DEFAULT_BASE_URL).replace(/\/$/, '');
    this.fetchFn = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
    this.deviceId = options.deviceId ?? generateKimiWebDeviceId();
    this.sessionId = generateKimiWebSessionId();
    this.onTokenRefreshed = options.onTokenRefreshed;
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
    const credential = assertKimiWebCredential(request.credential);
    const session = parseKimiWebCredentialValue(credential.value);
    const { wireModel, thinkingRequested } = splitKimiWebModel(request.providerModel);
    if (!KIMI_WEB_MODEL_SPECS[wireModel]) {
      throw new Error(
        `Unknown kimi.com web model "${wireModel}". The connector serves ` +
          `(${Object.keys(KIMI_WEB_MODEL_SPECS).join(', ')}), pinned from the live catalog.`
      );
    }

    let accessToken = await this.ensureAccessToken(session);

    // One honest retry: an access JWT can expire between the proactive
    // check and the call; the 401 answer triggers one forced refresh.
    for (let attempt = 0; ; attempt += 1) {
      const response = await this.fetchFn(`${this.baseUrl}${KIMI_WEB_CHAT_PATH}`, {
        method: 'POST',
        headers: this.createHeaders(accessToken),
        body: encodeKimiConnectFrame(
          createKimiChatRequestBody(
            wireModel,
            thinkingRequested,
            flattenKimiMessages(flattenChatMessagesForTextProviders(request.messages))
          )
        )
      });

      if (response.status === 401 && attempt === 0) {
        if (!session.refreshToken) {
          throw new KimiWebSessionExpiredError(
            'the captured access token was rejected and no refresh token is on file'
          );
        }
        accessToken = await this.refreshAccessToken(session);
        continue;
      }

      if (response.status === 429) {
        const retryAfter = parseRetryAfterSeconds(response.headers.get('retry-after'), this.now);
        throw new KimiWebRateLimitError(retryAfter, this.now);
      }

      if (!response.ok) {
        const text = await response.text().catch(() => '');
        throw classifyHttpFailure(response.status, text);
      }

      const body = response.body as ReadableStream<Uint8Array> | null;
      if (!body) {
        throw new Error('kimi.com web gateway returned no stream body');
      }

      // Every gateway turn creates a conversation in the account's kimi.ai
      // history; delete it best-effort once the turn is over (verified live:
      // POST ChatService/DeleteChat {chatId} → 200, deepseek-web cleanup
      // precedent). Cleanup also fires when the stream errors mid-turn.
      let chatId: string | undefined;
      try {
        yield* parseKimiWebStream(body, {
          model: request.model,
          now: this.now,
          onChatId: (id) => {
            chatId = id;
          }
        });
      } finally {
        if (chatId) {
          void this.deleteChat(accessToken, chatId);
        }
      }
      return;
    }
  }

  /** Best-effort conversation cleanup; failures are swallowed on purpose. */
  private async deleteChat(accessToken: string, chatId: string): Promise<void> {
    try {
      await this.fetchFn(`${this.baseUrl}${KIMI_WEB_DELETE_CHAT_PATH}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${accessToken}`,
          'content-type': 'application/json',
          'x-msh-platform': 'web',
          'x-msh-device-id': this.deviceId,
          origin: this.baseUrl,
          referer: `${this.baseUrl}/`
        },
        body: JSON.stringify({ chatId })
      });
    } catch {
      // A leftover conversation is cosmetic; the account history just
      // keeps one extra "Untitled Chat".
    }
  }

  async listModels(request: ProviderModelListRequest): Promise<string[]> {
    if (!request.credential) {
      return [];
    }
    return ['k2d6-chat', `k2d6-chat${KIMI_WEB_THINKING_SUFFIX}`, 'k3-agent'];
  }

  /**
   * Returns a usable access JWT, refreshing first when the cached one is
   * within the safety buffer of its expiry.
   */
  private async ensureAccessToken(session: KimiWebSession): Promise<string> {
    const candidates: Array<[string, number | undefined]> = [];
    if (this.accessJwt) {
      candidates.push([this.accessJwt, this.accessExpiresAt]);
    }
    if (session.accessToken && session.accessToken !== this.accessJwt) {
      candidates.push([session.accessToken, parseKimiJwtClaims(session.accessToken)?.exp]);
    }

    const nowSec = Math.floor(this.now() / 1000);
    for (const [token, exp] of candidates) {
      if (exp === undefined || exp > nowSec + 300) {
        return token;
      }
    }

    if (!session.refreshToken) {
      // No refresh path: fall back to the newest expired token and let
      // the upstream 401 produce the honest error.
      return this.accessJwt ?? session.accessToken ?? '';
    }

    return this.refreshAccessToken(session);
  }

  /**
   * Exchanges the refresh JWT for a fresh access JWT (verified live: GET
   * /api/auth/token/refresh, Bearer refresh → {access_token}, minted
   * tokens live ~30 days) and notifies the write-back hook.
   */
  private async refreshAccessToken(session: KimiWebSession): Promise<string> {
    if (!session.refreshToken) {
      throw new KimiWebSessionExpiredError('no refresh token is on file');
    }
    const response = await this.fetchFn(`${this.baseUrl}${KIMI_WEB_REFRESH_PATH}`, {
      method: 'GET',
      headers: {
        authorization: `Bearer ${session.refreshToken}`,
        accept: 'application/json',
        origin: this.baseUrl,
        referer: `${this.baseUrl}/`
      }
    });

    const payload = (await response.json().catch(() => undefined)) as
      | { access_token?: unknown; token?: unknown; code?: unknown; message?: unknown }
      | undefined;

    if (!response.ok) {
      const detail =
        (typeof payload?.message === 'string' ? payload.message : undefined) ??
        (typeof payload?.code === 'string' ? payload.code : undefined) ??
        `HTTP ${response.status}`;
      throw new KimiWebSessionExpiredError(`token refresh rejected (${detail})`);
    }

    const token = typeof payload?.access_token === 'string' ? payload.access_token
      : typeof payload?.token === 'string' ? payload.token
      : undefined;
    if (!token || token.length === 0) {
      throw new KimiWebSessionExpiredError('token refresh returned no access token');
    }

    this.accessJwt = token;
    this.accessExpiresAt = parseKimiJwtClaims(token)?.exp;
    if (this.onTokenRefreshed) {
      try {
        this.onTokenRefreshed(token);
      } catch {
        // Write-back is best-effort; the in-memory token still works.
      }
    }
    return token;
  }

  private createHeaders(accessToken: string): Record<string, string> {
    // Minimal header set verified live 2026-10-04: cookies, shield data
    // and the browser's other x-headers are NOT required by the gateway.
    return {
      authorization: `Bearer ${accessToken}`,
      'content-type': 'application/connect+json',
      'connect-protocol-version': '1',
      'x-msh-platform': 'web',
      'x-msh-device-id': this.deviceId,
      'x-msh-session-id': this.sessionId,
      origin: this.baseUrl,
      referer: `${this.baseUrl}/`
    };
  }
}

/**
 * Classifies HTTP-level failures structured-first (the be82d19 lesson:
 * status codes alone lie when a WAF fronting the site answers with HTML).
 * kimi.ai's own errors are JSON with a `code` field; everything else is
 * surfaced as a plain honest error quoting the body.
 */
function classifyHttpFailure(status: number, text: string): Error {
  const payload = parseMaybeJson(text) as {
    code?: unknown;
    message?: unknown;
    details?: unknown;
  } | undefined;
  const code = typeof payload?.code === 'string' ? payload.code : '';
  const message = typeof payload?.message === 'string' ? payload.message : '';

  if (code === 'unauthenticated' || status === 401) {
    return new KimiWebSessionExpiredError(message || text.slice(0, 200));
  }
  if (code === 'resource_exhausted' || /resource.?exhausted/.test(text)) {
    return new KimiWebTierError(message || decodeKimiErrorDetail(payload?.details) || text.slice(0, 200));
  }
  if (status === 429 || /rate.?limit|too many requests/i.test(`${code} ${message}`)) {
    return new KimiWebRateLimitError();
  }
  if (code.length > 0) {
    return new Error(`kimi.com web gateway request failed (${status}, ${code}): ${(message || text).slice(0, 240)}`);
  }
  return new Error(
    `kimi.com web gateway request failed (${status}): ${text.slice(0, 240)}` +
      (status === 403 ? ' — an HTML 403 usually means the anti-bot layer (not the account tier) refused the request' : '')
  );
}

function parseMaybeJson(text: string): unknown {
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed !== null && typeof parsed === 'object' ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** Retry-After arrives as delay seconds or an HTTP-date (kimi2api shape). */
export function parseRetryAfterSeconds(
  value: string | null,
  now: () => number = Date.now
): number | undefined {
  if (!value) {
    return undefined;
  }
  const asNumber = Number(value);
  if (Number.isFinite(asNumber) && asNumber >= 0) {
    return asNumber;
  }
  const date = Date.parse(value);
  if (!Number.isNaN(date)) {
    return Math.max(0, (date - now()) / 1000);
  }
  return undefined;
}

/** 19-digit numeric ids in the shapes the browser sends (leading 7 / 17). */
function randomDigits(prefix: string, totalLength: number): string {
  let out = prefix;
  while (out.length < totalLength) {
    out += String(Math.floor(Math.random() * 1_000_000_000)).padStart(9, '0');
  }
  return out.slice(0, totalLength);
}

export function generateKimiWebDeviceId(): string {
  return randomDigits('7', 19);
}

export function generateKimiWebSessionId(): string {
  return randomDigits('17', 19);
}

function assertKimiWebCredential(credential: ProviderCredential | undefined): ProviderCredential {
  if (credential?.type === 'api-key' && credential.value) {
    return credential;
  }

  throw new ProviderCredentialMissingError(
    'Kimi web credentials are missing. Set KIMI_WEB_TOKEN to the kimi.com ' +
      'session captured by npm run auth:kimi-web (see docs/KIMI-WEB-GUIDE.md) ' +
      'before using this provider.'
  );
}
