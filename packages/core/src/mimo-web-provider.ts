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

export const MIMO_WEB_PROVIDER_ID = 'mimo-web';
export const MIMO_WEB_DEFAULT_BASE_URL = 'https://aistudio.xiaomimimo.com';
export const MIMO_WEB_CHAT_PATH = '/open-apis/bot/chat';
export const MIMO_WEB_SAVE_PATH = '/open-apis/chat/conversation/save';
export const MIMO_WEB_DELETE_PATH = '/open-apis/chat/conversation/delete';
export const MIMO_WEB_USER_PATH = '/open-apis/user/mi/get';

/**
 * MiMo AI Studio (aistudio.xiaomimimo.com) speaks plain JSON + named SSE
 * events, verified live 2026-10-04 against the signed-in free tier (live
 * record: docs/MIMO-WEB-RESEARCH.md). Auth is the Xiaomi SSO cookie trio
 * (`xiaomichatbot_serviceToken`, `userId`, `xiaomichatbot_ph`) and EVERY
 * POST must repeat the ph cookie's value — DQUOTE-stripped — as a
 * `xiaomichatbot_ph` query parameter (Chrome stores the ph quoted; the
 * param carries it bare). Reasoning rides the text stream inline as
 * `<think>\u0000…</think>\u0000` regardless of the request's
 * `enableThinking` flag, usage arrives as a named `usage` event, and
 * in-stream failures arrive as `event:error` frames on HTTP 200.
 */

export interface MimoWebModelSpec {
  /** Display name from GET /open-apis/bot/config, for tests and docs. */
  displayName: string;
}

/**
 * The wire models the free tier actually completes, pinned from the live
 * bot/config listing + live completions (2026-10-04). Old model versions
 * risk account bans (per the reference README) — bump this block when the
 * live config rotates; never fall back to stale or un-curated ids.
 * `mimo-v2.6-pro-ultraspeed-studio` is listed by bot/config but the chat
 * endpoint answers in-stream `模型名称错误`, so it stays un-curated.
 */
export const MIMO_WEB_MODEL_SPECS: Record<string, MimoWebModelSpec> = {
  'mimo-v2.6-flash': { displayName: 'MiMo-V2.6-Flash' },
  'mimo-v2.6-pro': { displayName: 'MiMo-V2.6-Pro' }
};

/** The durable credential blob written by npm run auth:mimo-web. */
export interface MimoWebSession {
  serviceToken?: string;
  userId?: string;
  xiaomichatbotPh?: string;
  /** Every cookie the capture saw for the xiaomimimo.com domain. */
  cookies?: Record<string, string>;
  /**
   * Xiaomi passport cookies (account.xiaomi.com / .xiaomi.com) — the
   * mint source: a 401's loginUrl walks serviceLogin → /sts and mints a
   * fresh serviceToken from these. Every mint rotates the passToken, so
   * consumers write the rotated passport back.
   */
  passportCookies?: Record<string, string>;
  /** The exact Cookie header observed on a live /open-apis/ request. */
  cookieHeader?: string;
  userAgent?: string;
  capturedAt?: string;
}

export interface MimoWebProviderOptions {
  baseUrl?: string;
  fetch?: typeof fetch;
  now?: () => number;
  /** Notified whenever a mint produces fresh cookies (token-file write-back). */
  onSessionMinted?: (session: MimoWebSession) => void;
}

/** The Xiaomi sign-in must be redone by hand (the mint path failed). */
export class MimoWebSessionExpiredError extends Error {
  constructor(detail?: string) {
    super(
      `The MiMo AI Studio session is no longer valid${detail ? `: ${detail}` : ''}. ` +
        'Run npm run auth:mimo-web to sign in again (see docs/MIMO-WEB-GUIDE.md).'
    );
    this.name = 'MimoWebSessionExpiredError';
  }
}

/** The account is rate-limited or over the surface's concurrency cap. */
export class MimoWebRateLimitError extends Error {
  readonly retryAfterSeconds: number | undefined;
  readonly retryAt: string | undefined;

  constructor(retryAfterSeconds?: number, now: () => number = Date.now) {
    super(
      retryAfterSeconds !== undefined
        ? `MiMo AI Studio rate-limited this account; retry at ${new Date(
            now() + retryAfterSeconds * 1000
          ).toISOString()}.`
        : 'MiMo AI Studio rate-limited this account; retry after a short cooldown.'
    );
    this.name = 'MimoWebRateLimitError';
    this.retryAfterSeconds = retryAfterSeconds;
    this.retryAt =
      retryAfterSeconds !== undefined
        ? new Date(now() + retryAfterSeconds * 1000).toISOString()
        : undefined;
  }
}

/** The account tier cannot use the requested model. */
export class MimoWebTierError extends Error {
  constructor(detail?: string) {
    super(
      `MiMo AI Studio refused this model for the current account tier${detail ? `: ${detail}` : ''}. ` +
        'See docs/MIMO-WEB-GUIDE.md for what the free tier reaches.'
    );
    this.name = 'MimoWebTierError';
  }
}

const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36';

const MIMO_WEB_THINK_OPEN = '<think>';
const MIMO_WEB_THINK_CLOSE = '</think>';

/** Parses the credential value: the captured JSON blob, or a raw cookie-header paste. */
export function parseMimoWebCredentialValue(value: string): MimoWebSession {
  const trimmed = value.trim();
  if (trimmed.startsWith('{')) {
    try {
      const blob = JSON.parse(trimmed) as MimoWebSession;
      if (typeof blob === 'object' && blob !== null) {
        const session: MimoWebSession = {};
        for (const field of ['serviceToken', 'userId', 'xiaomichatbotPh', 'userAgent', 'capturedAt'] as const) {
          const v = blob[field];
          if (typeof v === 'string' && v.length > 0) {
            session[field] = v;
          }
        }
        if (blob.cookies && typeof blob.cookies === 'object') {
          session.cookies = filterStringMap(blob.cookies);
        }
        if (blob.passportCookies && typeof blob.passportCookies === 'object') {
          session.passportCookies = filterStringMap(blob.passportCookies);
        }
        if (typeof blob.cookieHeader === 'string' && blob.cookieHeader.length > 0) {
          session.cookieHeader = blob.cookieHeader;
        }
        return session;
      }
    } catch {
      // Fall through to the raw-paste reading.
    }
  }
  // A raw "name=value; name2=value2" paste (MIMO_WEB_SESSION).
  if (trimmed.includes('=')) {
    return { cookies: parseCookieHeader(trimmed) };
  }
  return {};
}

function filterStringMap(source: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (typeof value === 'string' && value.length > 0) {
      out[key] = value;
    }
  }
  return out;
}

export function parseCookieHeader(header: string): Record<string, string> {
  const jar: Record<string, string> = {};
  for (const pair of header.split(';')) {
    const eq = pair.indexOf('=');
    if (eq <= 0) {
      continue;
    }
    jar[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
  }
  return jar;
}

/** The ph query-param value: the cookie's value with RFC 6265 DQUOTEs stripped. */
export function mimoPhParamValue(session: MimoWebSession): string {
  const ph = session.xiaomichatbotPh ?? session.cookies?.['xiaomichatbot_ph'] ?? '';
  return ph.replace(/^"|"$/g, '');
}

/** The app-domain cookie header for API requests (the verified trio or whatever the blob carries). */
export function buildMimoCookieHeader(jar: Record<string, string>): string {
  return Object.entries(jar)
    .map(([name, value]) => `${name}=${value}`)
    .join('; ');
}

/**
 * The Chat call takes the whole conversation as one flattened prompt
 * string with uppercase role prefixes — the deepseek/grok/kimi-web
 * template; every gateway turn is a fresh AI Studio conversation that is
 * deleted best-effort afterwards.
 */
export function flattenMimoMessages(messages: Array<{ role: string; content: string }>): string {
  return messages
    .filter((message) => message.content.trim().length > 0)
    .map((message) => `${message.role.toUpperCase()}: ${message.content.trim()}`)
    .join('\n\n');
}

export function createMimoChatRequestBody(wireModel: string, prompt: string): Record<string, unknown> {
  if (!MIMO_WEB_MODEL_SPECS[wireModel]) {
    throw new Error(
      `Unknown MiMo AI Studio web model "${wireModel}". The connector serves ` +
        `(${Object.keys(MIMO_WEB_MODEL_SPECS).join(', ')}), pinned from the live bot/config catalog; ` +
        'requesting old model versions risks account bans, so stale ids are never used.'
    );
  }
  return {
    msgId: randomMimoHex(),
    conversationId: randomMimoHex(),
    query: prompt,
    isEditedQuery: false,
    modelConfig: {
      // The surface thinks by default and the flag is advisory (verified
      // live: identical <think> traces with the flag either way) — the
      // parser splits reasoning from the content stream regardless.
      enableThinking: false,
      webSearchStatus: 'disabled',
      model: wireModel
    },
    multiMedias: []
  };
}

export function randomMimoHex(): string {
  return crypto.randomUUID().replace(/-/g, '');
}

interface MimoSseEvent {
  event?: string;
  data?: string;
}

interface MimoStreamPayload {
  type?: string;
  content?: string;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

/**
 * Splits a `message` delta into reasoning/answer text against the inline
 * `<think>\u0000 … </think>\u0000` framing. The opening/closing tags
 * always arrive inside a single delta (live-verified), but a partial tag
 * at a delta boundary is carried over and re-examined with the next
 * delta so a different chunking cannot leak tag fragments.
 */
export function createMimoThinkSplitter(): (delta: string) => {
  reasoning: string;
  content: string;
} {
  let insideThink = false;
  let carry = '';

  const split = (rawDelta: string): { reasoning: string; content: string } => {
    let text = carry + rawDelta.replace(/\u0000/g, '');
    carry = '';
    // Hold back a trailing partial tag so it cannot leak as content.
    for (const tag of [MIMO_WEB_THINK_OPEN, MIMO_WEB_THINK_CLOSE]) {
      for (let keep = Math.min(tag.length - 1, text.length); keep > 0; keep -= 1) {
        if (text.endsWith(tag.slice(0, keep))) {
          carry = text.slice(text.length - keep);
          text = text.slice(0, text.length - keep);
          break;
        }
      }
    }

    let reasoning = '';
    let content = '';
    let rest = text;
    while (rest.length > 0) {
      if (!insideThink) {
        const open = rest.indexOf(MIMO_WEB_THINK_OPEN);
        if (open === -1) {
          content += rest;
          break;
        }
        content += rest.slice(0, open);
        rest = rest.slice(open + MIMO_WEB_THINK_OPEN.length);
        insideThink = true;
        continue;
      }
      const close = rest.indexOf(MIMO_WEB_THINK_CLOSE);
      if (close === -1) {
        reasoning += rest;
        break;
      }
      reasoning += rest.slice(0, close);
      rest = rest.slice(close + MIMO_WEB_THINK_CLOSE.length);
      insideThink = false;
    }
    return { reasoning, content };
  };

  return split;
}

/**
 * Parses the named-event SSE stream into OpenAI chunks with a
 * thinking/content split and usage on the closing chunk. Events observed
 * live (2026-10-04): `dialogId` (message id), `message` (text deltas),
 * `usage` (token counts + nativeUsage), `finish` ([DONE]), `error`
 * (in-stream failure on HTTP 200). No finish_reason exists on the wire.
 */
export async function* parseMimoWebStream(
  body: ReadableStream<Uint8Array>,
  options: { model: string; now?: () => number }
): AsyncIterable<ProviderStreamEvent> {
  const now = options.now ?? Date.now;
  const created = Math.floor(now() / 1000);
  const responseId = `chatcmpl-${crypto.randomUUID()}`;
  const baseChunk = { id: responseId, object: 'chat.completion.chunk', created, model: options.model };

  let sentRole = false;
  let finishReason: string | null = null;
  let lastUsage: { promptTokens?: number; completionTokens?: number } | undefined;
  const splitThink = createMimoThinkSplitter();

  const chunk = (delta: Record<string, unknown>, finish: string | null = null, usage?: unknown) => ({
    type: 'chat.completion.chunk' as const,
    data: {
      ...baseChunk,
      choices: [{ index: 0, delta, finish_reason: finish }],
      ...(usage !== undefined ? { usage } : {})
    }
  });

  const emitText = function* (thinking: boolean, text: string): Generator<ProviderStreamEvent> {
    if (text.length === 0) {
      return;
    }
    if (!sentRole) {
      sentRole = true;
      yield chunk({ role: 'assistant', content: '' });
    }
    yield chunk(thinking ? { reasoning_content: text } : { content: text });
  };

  const handleEvent = function* (event: MimoSseEvent): Generator<ProviderStreamEvent> {
    const name = event.event ?? '';
    let payload: MimoStreamPayload | undefined;
    try {
      payload = JSON.parse(event.data ?? '') as MimoStreamPayload;
    } catch {
      payload = undefined;
    }

    if (name === 'error') {
      throw classifyMimoErrorEvent(typeof payload?.content === 'string' ? payload.content : event.data ?? '');
    }
    if (name === 'message' && payload?.type === 'text' && typeof payload.content === 'string') {
      const { reasoning, content } = splitThink(payload.content);
      yield* emitText(true, reasoning);
      yield* emitText(false, content);
      return;
    }
    if (name === 'usage' && payload) {
      lastUsage = {
        promptTokens: typeof payload.promptTokens === 'number' ? payload.promptTokens : undefined,
        completionTokens: typeof payload.completionTokens === 'number' ? payload.completionTokens : undefined
      };
      return;
    }
    if (name === 'finish') {
      finishReason = 'stop';
      return;
    }
    // dialogId and unknown events are ignored.
  };

  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let block = '';

  const flushBlock = function* (): Generator<ProviderStreamEvent> {
    if (block.trim().length === 0) {
      return;
    }
    const parsed: MimoSseEvent = {};
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) {
        parsed.event = line.slice('event:'.length).trim();
      } else if (line.startsWith('data:')) {
        parsed.data = (parsed.data ?? '').length > 0
          ? `${parsed.data}\n${line.slice('data:'.length).replace(/^ /, '')}`
          : line.slice('data:'.length).replace(/^ /, '');
      }
    }
    block = '';
    if (parsed.event !== undefined || parsed.data !== undefined) {
      yield* handleEvent(parsed);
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
      if (line.trim() === '') {
        yield* flushBlock();
        continue;
      }
      block = block.length === 0 ? line : `${block}\n${line}`;
    }
  }
  buffer += decoder.decode();
  if (buffer.length > 0) {
    for (const line of buffer.split('\n')) {
      if (line.trim() === '') {
        yield* flushBlock();
      } else {
        block = block.length === 0 ? line : `${block}\n${line}`;
      }
    }
  }
  yield* flushBlock();

  // The stream always ends politely, with whatever finish signal arrived.
  if (!sentRole) {
    yield chunk({ role: 'assistant', content: '' });
  }
  yield chunk(
    {},
    finishReason ?? 'stop',
    lastUsage
      ? { prompt_tokens: lastUsage.promptTokens, completion_tokens: lastUsage.completionTokens }
      : undefined
  );
}

/** Classifies in-stream `event:error` content (arrives on HTTP 200). */
export function classifyMimoErrorEvent(content: string): Error {
  if (/模型名称错误|model name/i.test(content)) {
    return new Error(
      `MiMo AI Studio rejected the model id (${content.trim()}). The connector serves ` +
        `(${Object.keys(MIMO_WEB_MODEL_SPECS).join(', ')}), pinned from the live catalog; ` +
        'old model versions risk account bans, so stale ids are never requested.'
    );
  }
  if (/rate.?limit|too many|频繁|稍后再试/i.test(content)) {
    return new MimoWebRateLimitError();
  }
  if (/权限|会员|订阅|升级|tier|subscription|permission/i.test(content)) {
    return new MimoWebTierError(content.trim());
  }
  return new Error(`MiMo AI Studio web stream failed: ${content.trim().slice(0, 200)}`);
}

/** Retry-After arrives as delay seconds or an HTTP-date. */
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

export class MimoWebProvider implements ProviderAdapter {
  readonly id = MIMO_WEB_PROVIDER_ID;
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly onSessionMinted: ((session: MimoWebSession) => void) | undefined;
  private readonly timezone: string;

  /** The last minted cookie set (mint-on-401; kept for write-back). */
  private mintedApp: Record<string, string> | undefined;
  private mintedPassport: Record<string, string> | undefined;

  constructor(options: MimoWebProviderOptions = {}) {
    this.baseUrl = (options.baseUrl ?? MIMO_WEB_DEFAULT_BASE_URL).replace(/\/$/, '');
    this.fetchFn = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
    this.onSessionMinted = options.onSessionMinted;
    this.timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  }

  async chatCompletion(request: ProviderChatCompletionRequest): Promise<ProviderTextResult> {
    let content = '';
    let reasoning = '';
    let usage: { inputTokens?: number; outputTokens?: number } | undefined;
    const id = `chatcmpl-${crypto.randomUUID()}`;

    for await (const event of this.streamChatCompletion(request)) {
      if (event.type !== 'chat.completion.chunk') {
        continue;
      }
      const chunk = event.data as {
        choices?: Array<{ delta?: { content?: string; reasoning_content?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const delta = chunk.choices?.[0]?.delta;
      if (delta?.content) {
        content += delta.content;
      }
      if (delta?.reasoning_content) {
        reasoning += delta.reasoning_content;
      }
      if (chunk.usage) {
        usage = {
          inputTokens: chunk.usage.prompt_tokens,
          outputTokens: chunk.usage.completion_tokens
        };
      }
    }

    return {
      id,
      model: request.model,
      content: content.length > 0 ? content : reasoning,
      ...(usage ? { usage } : {})
    };
  }

  async *streamChatCompletion(
    request: ProviderChatCompletionRequest
  ): AsyncIterable<ProviderStreamEvent> {
    const credential = assertMimoWebCredential(request.credential);
    const session = parseMimoWebCredentialValue(credential.value);
    this.sessionUserAgent = session.userAgent;
    if (!MIMO_WEB_MODEL_SPECS[request.providerModel]) {
      throw new Error(
        `Unknown MiMo AI Studio web model "${request.providerModel}". The connector serves ` +
          `(${Object.keys(MIMO_WEB_MODEL_SPECS).join(', ')}), pinned from the live bot/config catalog.`
      );
    }

    const prompt = flattenMimoMessages(flattenChatMessagesForTextProviders(request.messages));

    // One honest retry: the serviceToken is short-lived and the ph/csrf
    // binding is strict; a 401 triggers one node-side mint from the
    // Xiaomi passport before the honest re-login error.
    for (let attempt = 0; ; attempt += 1) {
      const appJar = this.currentAppJar(session);
      const headers = this.createHeaders(appJar);
      const ph = encodeURIComponent(mimoPhParamValue({ ...session, cookies: appJar }));

      const body = createMimoChatRequestBody(request.providerModel, prompt);
      const conversationId = body.conversationId as string;

      const registered = await this.fetchFn(
        `${this.baseUrl}${MIMO_WEB_SAVE_PATH}?xiaomichatbot_ph=${ph}`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            conversationId,
            title: 'New conversation',
            type: 'chat'
          })
        }
      );
      if (registered.status === 401 && attempt === 0) {
        await this.mintSession(session);
        continue;
      }
      if (!registered.ok) {
        throw await classifyHttpFailure(registered, this.now);
      }
      // The save body is not needed beyond the status.

      // Every gateway turn creates a conversation in the account's AI
      // Studio history; delete it best-effort once the turn is over
      // (verified live: POST /open-apis/chat/conversation/delete with a
      // bare JSON array body → 200; kimi-web fd30d1c precedent). The
      // guard covers the WHOLE turn after registration — cleanup fires
      // on success, on mid-stream errors, AND on pre-stream exits
      // (401-mint retry, 429, non-ok, missing body) so a failed turn
      // never orphans a "New conversation" in the history.
      try {
        const chatResponse = await this.fetchFn(
          `${this.baseUrl}${MIMO_WEB_CHAT_PATH}?xiaomichatbot_ph=${ph}`,
          {
            method: 'POST',
            headers: { ...headers, accept: 'text/event-stream' },
            body: JSON.stringify(body)
          }
        );

        if (chatResponse.status === 401 && attempt === 0) {
          await this.mintSession(session);
          continue;
        }
        if (chatResponse.status === 429) {
          const retryAfter = parseRetryAfterSeconds(chatResponse.headers.get('retry-after'), this.now);
          throw new MimoWebRateLimitError(retryAfter, this.now);
        }
        if (!chatResponse.ok) {
          throw await classifyHttpFailure(chatResponse, this.now);
        }

        const stream = chatResponse.body as ReadableStream<Uint8Array> | null;
        if (!stream) {
          throw new Error('MiMo AI Studio returned no stream body');
        }

        yield* parseMimoWebStream(stream, { model: request.model, now: this.now });
        return;
      } finally {
        // Resolved at cleanup time so a 401→mint retry deletes with the
        // fresh cookies, not the rejected ones.
        void this.deleteConversation(this.currentAppJar(session), conversationId);
      }
    }
  }

  async listModels(request: ProviderModelListRequest): Promise<string[]> {
    if (!request.credential) {
      return [];
    }
    return Object.keys(MIMO_WEB_MODEL_SPECS);
  }

  /** Best-effort conversation cleanup; failures are swallowed on purpose. */
  private async deleteConversation(jar: Record<string, string>, conversationId: string): Promise<void> {
    try {
      const ph = encodeURIComponent(mimoPhParamValue({ cookies: jar }));
      await this.fetchFn(`${this.baseUrl}${MIMO_WEB_DELETE_PATH}?xiaomichatbot_ph=${ph}`, {
        method: 'POST',
        headers: this.createHeaders(jar),
        body: JSON.stringify([conversationId])
      });
    } catch {
      // A leftover conversation is cosmetic; the account history just
      // keeps one extra "New conversation".
    }
  }

  /** UA from the most recent credential (the captured browser's), when present. */
  private sessionUserAgent: string | undefined;

  private currentAppJar(session: MimoWebSession): Record<string, string> {
    if (this.mintedApp && Object.keys(this.mintedApp).length > 0) {
      return this.mintedApp;
    }
    if (session.cookies && Object.keys(session.cookies).length > 0) {
      return session.cookies;
    }
    if (session.cookieHeader) {
      return parseCookieHeader(session.cookieHeader);
    }
    return {};
  }

  private createHeaders(jar: Record<string, string>): Record<string, string> {
    // Minimal header set verified live 2026-10-04: sec-fetch headers,
    // HTTP/2 and browser TLS are NOT required — plain HTTP/1.1 node
    // fetch passes once the ph query parameter is correct.
    return {
      cookie: buildMimoCookieHeader(jar),
      'content-type': 'application/json',
      'user-agent': this.sessionUserAgent ?? DEFAULT_USER_AGENT,
      origin: this.baseUrl,
      referer: `${this.baseUrl}/`,
      'x-timezone': this.timezone
    };
  }

  /**
   * Mints a fresh serviceToken from the Xiaomi passport: provoke a 401
   * (its body carries the loginUrl), then walk serviceLogin → /sts
   * manually, collecting set-cookies per domain. Every mint rotates the
   * passToken, so the rotated passport is kept and handed to the
   * write-back hook.
   */
  private async mintSession(session: MimoWebSession): Promise<Record<string, string>> {
    const passport: Record<string, string> = {
      ...(session.passportCookies ?? {}),
      ...(this.mintedPassport ?? {})
    };
    if (!passport.passToken) {
      throw new MimoWebSessionExpiredError(
        'the serviceToken was rejected and no Xiaomi passport cookies are on file'
      );
    }

    const probeJar = this.currentAppJar(session);
    const probe = await this.fetchFn(`${this.baseUrl}${MIMO_WEB_USER_PATH}`, {
      headers: this.createHeaders(probeJar)
    });
    if (probe.status === 200) {
      // The trio is actually live (the 401 was transient or param-level).
      return probeJar;
    }
    const loginUrl = (await probe.json().catch(() => undefined)) as { loginUrl?: string } | undefined;
    if (typeof loginUrl?.loginUrl !== 'string' || loginUrl.loginUrl.length === 0) {
      throw new MimoWebSessionExpiredError('the session probe returned no re-login URL');
    }

    const app: Record<string, string> = {};
    let url: string | null = loginUrl.loginUrl;
    let hops = 0;
    while (url && hops < 8) {
      hops += 1;
      const current: URL = new URL(url);
      const isPassportHop = current.hostname.includes('account.xiaomi.com');
      const response: Response = await this.fetchFn(url, {
        redirect: 'manual',
        headers: {
          'user-agent': this.sessionUserAgent ?? DEFAULT_USER_AGENT,
          cookie: buildMimoCookieHeader(isPassportHop ? passport : app),
          referer: `${this.baseUrl}/`
        }
      });
      for (const setCookie of response.headers.getSetCookie?.() ?? []) {
        const pair = setCookie.split(';')[0];
        const eq = pair.indexOf('=');
        const name = pair.slice(0, eq).trim();
        const value = pair.slice(eq + 1).trim();
        if (name.length === 0) {
          continue;
        }
        if (current.hostname.includes('xiaomimimo.com')) {
          app[name] = value;
        } else if (current.hostname.includes('xiaomi.com')) {
          passport[name] = value;
        }
      }
      const location = response.headers.get('location');
      if (response.status >= 300 && response.status < 400 && location) {
        url = new URL(location, current).toString();
        continue;
      }
      if (current.hostname.includes('account.xiaomi.com') && response.status === 200) {
        // serviceLogin landed on the interactive login page: the passport
        // itself was rejected.
        throw new MimoWebSessionExpiredError('the Xiaomi passport (passToken) was rejected');
      }
      break;
    }

    if (!app['xiaomichatbot_serviceToken'] || !app['userId'] || !app['xiaomichatbot_ph']) {
      throw new MimoWebSessionExpiredError('the re-login exchange did not mint the app cookie set');
    }

    this.mintedApp = app;
    this.mintedPassport = passport;
    if (this.onSessionMinted) {
      try {
        this.onSessionMinted({
          ...session,
          cookies: app,
          passportCookies: passport,
          serviceToken: app['xiaomichatbot_serviceToken'],
          userId: app['userId'],
          xiaomichatbotPh: app['xiaomichatbot_ph'],
          capturedAt: new Date(this.now()).toISOString()
        });
      } catch {
        // Write-back is best-effort; the in-memory cookies still work.
      }
    }
    return app;
  }
}

/**
 * Classifies HTTP-level failures structured-first (the be82d19 lesson:
 * status codes alone lie when a WAF fronting the site answers with HTML).
 * The surface's own errors are JSON with a numeric `code` and, for auth,
 * a `loginUrl`.
 */
async function classifyHttpFailure(response: Response, now: () => number): Promise<Error> {
  const text = await response.text().catch(() => '');
  const payload = parseMaybeJson(text) as {
    code?: unknown;
    msg?: unknown;
    message?: unknown;
    loginUrl?: unknown;
  } | undefined;
  const code = typeof payload?.code === 'number' ? payload.code : undefined;
  const message =
    (typeof payload?.msg === 'string' && payload.msg) ||
    (typeof payload?.message === 'string' && payload.message) ||
    '';

  if (code === 401 || response.status === 401 || typeof payload?.loginUrl === 'string') {
    return new MimoWebSessionExpiredError(message || text.slice(0, 200));
  }
  if (response.status === 429 || /rate.?limit|too many requests|频繁/i.test(`${code ?? ''} ${message}`)) {
    return new MimoWebRateLimitError(
      parseRetryAfterSeconds(response.headers.get('retry-after'), now),
      now
    );
  }
  if (/权限|会员|订阅|升级|tier|subscription|permission/i.test(`${code ?? ''} ${message} ${text.slice(0, 200)}`)) {
    return new MimoWebTierError(message || text.slice(0, 200));
  }
  if (code !== undefined) {
    return new Error(
      `MiMo AI Studio request failed (${response.status}, code ${code}): ${(message || text).slice(0, 240)}`
    );
  }
  return new Error(
    `MiMo AI Studio request failed (${response.status}): ${text.slice(0, 240)}` +
      (response.status === 403 ? ' — an HTML 403 usually means the anti-bot layer (not the account tier) refused the request' : '')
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

function assertMimoWebCredential(credential: ProviderCredential | undefined): ProviderCredential {
  if (credential?.type === 'api-key' && credential.value) {
    return credential;
  }

  throw new ProviderCredentialMissingError(
    'MiMo web credentials are missing. Set MIMO_WEB_TOKEN (or MIMO_WEB_SESSION) to the ' +
      'MiMo AI Studio session captured by npm run auth:mimo-web (see docs/MIMO-WEB-GUIDE.md) ' +
      'before using this provider.'
  );
}
