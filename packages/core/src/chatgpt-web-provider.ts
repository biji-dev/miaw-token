import { createHash, randomUUID } from 'node:crypto';
import { ProviderCredentialMissingError } from './errors.js';
import { flattenChatMessagesForTextProviders } from './chat-content-parts.js';
import type {
  ChatMessage,
  ProviderAdapter,
  ProviderChatCompletionRequest,
  ProviderCredential,
  ProviderModelListRequest,
  ProviderStreamEvent,
  ProviderTextResult
} from './types.js';

export const CHATGPT_WEB_PROVIDER_ID = 'chatgpt-web';
export const CHATGPT_WEB_DEFAULT_BASE_URL = 'https://chatgpt.com';

/**
 * A logged-in chatgpt.com browser session, as harvested by the login capture
 * flow. The session cookie is the durable secret; everything else rides along
 * because Cloudflare and the sentinel checks bind cookies to a user agent.
 */
export interface ChatgptWebSession {
  /** `__Secure-next-auth.session-token` cookie value (~30-day rotation). */
  sessionToken: string;
  /** The user agent of the browser that earned the cookies. */
  userAgent: string;
  /** `oai-did` device cookie; derived from the session token when absent. */
  deviceId?: string;
  /** `_puid` cookie, present on paid accounts. */
  puid?: string;
  /** `cf_clearance` Cloudflare cookie, when the login browser carried one. */
  cfClearance?: string;
  /** ChatGPT workspace account id (team plans send `chatgpt-account-id`). */
  accountId?: string;
  email?: string;
  /**
   * Companion cookie jar (chatgpt.com binds the session-token to cookies like
   * __Secure-oai-is — the token alone authenticates as anonymous). Keys are
   * original cookie names, including any chunked session-token.0/.1 forms.
   */
  cookies?: Record<string, string>;
}

export interface ChatgptWebProviderOptions {
  baseUrl?: string;
  fetch?: typeof fetch;
  now?: () => number;
  /** Injectable randomness so proof-of-work tests run deterministically. */
  random?: () => number;
  /**
   * Route every request through the gateway's resident browser (the injected
   * `fetch` executes inside a logged-in chatgpt.com page). The page supplies
   * cookies, user agent, and Cloudflare clearance — chatgpt.com's Cloudflare
   * challenges any client whose TLS fingerprint is not a real Chrome's, so
   * this is the default transport; the cookie header and CHATGPT_WEB_SESSION
   * credential become optional because the page jar authenticates.
   */
  browserTransport?: boolean;
  /** See GeminiWebProviderOptions.browserReady — same lazy-launch contract. */
  browserReady?: () => boolean;
  /** User agent of the resident browser, used in the proof-of-work config. */
  userAgent?: string;
  /** oai-did of the resident browser's profile, sent as oai-device-id. */
  deviceId?: string;
}

/** The chatgpt.com session cookie no longer authenticates; sign in again. */
export class ChatgptWebSessionExpiredError extends Error {
  constructor(detail = '') {
    super(
      `The chatgpt.com web session has expired${detail ? `: ${detail}` : ''}. ` +
        'Run npm run setup chatgpt-web to sign in again (see docs/CHATGPT-WEB-GUIDE.md).'
    );
    this.name = 'ChatgptWebSessionExpiredError';
  }
}

/** Cloudflare or OpenAI's abuse layer refused the request outright. */
export class ChatgptWebBlockedError extends Error {
  constructor(detail = '') {
    super(
      `chatgpt.com refused the request${detail ? `: ${detail}` : ''}. ` +
        'This is usually a stale cf_clearance cookie or an IP the abuse layer ' +
        'dislikes; re-run the chatgpt-web login capture, and if it persists, ' +
        'switch network or wait a few minutes.'
    );
    this.name = 'ChatgptWebBlockedError';
  }
}

/** The subscription account hit its web message cap for the model/window. */
export class ChatgptWebRateLimitError extends Error {
  constructor(detail = '') {
    super(
      `ChatGPT web usage limit reached${detail ? `: ${detail}` : ''}. ` +
        'The subscription message cap applies; wait for the window to reset ' +
        'or use a different model.'
    );
    this.name = 'ChatgptWebRateLimitError';
  }
}

/**
 * chat-requirements demanded an interactive Cloudflare Turnstile solve.
 * Authenticated accounts rarely hit this; the honest fix is a fresh login
 * capture rather than a silent failure.
 */
export class ChatgptWebTurnstileRequiredError extends Error {
  constructor() {
    super(
      'chatgpt.com requested an interactive Cloudflare Turnstile challenge for ' +
        'this session. Run npm run setup chatgpt-web to sign in from a fresh ' +
        'browser context and harvest new clearance.'
    );
    this.name = 'ChatgptWebTurnstileRequiredError';
  }
}

interface ChatRequirementsResponse {
  token?: string;
  /** The current API answers with boolean true; older builds used "yes". */
  proofofwork?: { required?: boolean | string; seed?: string; difficulty?: string };
  turnstile?: { required?: boolean | string; dx?: string };
  force_login?: boolean;
}

interface ChatgptSseUsage {
  input_tokens?: number;
  prompt_tokens?: number;
  output_tokens?: number;
  completion_tokens?: number;
}

/**
 * chatgpt.com's delta protocol: JSON-patch-style operations on a message
 * tree. `add` carries full message snapshots, `append` streams text
 * fragments into /message/content/parts/N, and `patch` batches sub-ops.
 */
interface DeltaOp {
  p?: string;
  o?: string;
  v?: unknown;
  c?: number;
}

interface StreamMessage {
  id?: string;
  author?: { role?: string };
  recipient?: string;
  type?: string;
  content?: { content_type?: string; parts?: unknown[] };
  metadata?: unknown;
}

const PROOF_MAX_ITERATIONS = 500_000;
/** Screen dimensions a real desktop Chrome would report in the proof config. */
const PROOF_SCREENS = ['1920,1080', '2560,1440', '1440,900'];
const PROOF_LOCALE = 'en-US';
const PROOF_FEATURES = ['sidebar', 'module_perf', 'fullStory', 'bobbleHead'];
const PROOF_SCRIPT_ID =
  'wYVeylZsBwQXCFPIfPnLhhYuVcZRfzFXFEbwRJdPPGGiFLxkHJHyODUncNuTyFqzoij' +
  'zhBHwKhScBmPWGpjDywZGFMyBeQauRYbWhtVAUmpHouOmSLwruMprfMUfYYIARuCLxX';
const PROOF_BUILD_ID = 'd476f969e6a8a0c1e0f9a3e1ff0e889b8b9aa99e';
const FALLBACK_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36';
/** Refresh the accessToken comfortably inside its JWT lifetime. */
const ACCESS_TOKEN_SKEW_MS = 5 * 60 * 1000;

export class ChatgptWebProvider implements ProviderAdapter {
  readonly id = CHATGPT_WEB_PROVIDER_ID;
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly browserTransport: boolean;
  private readonly browserReady?: () => boolean;
  private readonly transportUserAgent?: string;
  private readonly transportDeviceId?: string;
  private accessToken?: { value: string; expiresAt: number };

  constructor(options: ChatgptWebProviderOptions = {}) {
    this.baseUrl = (options.baseUrl ?? CHATGPT_WEB_DEFAULT_BASE_URL).replace(/\/$/, '');
    this.fetchFn = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
    this.random = options.random ?? Math.random;
    this.browserTransport = options.browserTransport ?? false;
    this.browserReady = options.browserReady;
    this.transportUserAgent = options.userAgent;
    this.transportDeviceId = options.deviceId;
  }

  async chatCompletion(request: ProviderChatCompletionRequest): Promise<ProviderTextResult> {
    let content = '';
    let reasoning = '';
    const id = `chatcmpl_${crypto.randomUUID()}`;
    let usage: { inputTokens?: number; outputTokens?: number } | undefined;

    for await (const event of this.streamChatCompletion(request)) {
      if (event.type !== 'chat.completion.chunk') {
        continue;
      }

      const chunk = event.data as {
        choices?: Array<{ delta?: { content?: string; reasoning_content?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      if (chunk.usage) {
        usage = {
          inputTokens: chunk.usage.prompt_tokens,
          outputTokens: chunk.usage.completion_tokens
        };
      }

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
      model: request.providerModel,
      content,
      ...(usage ? { usage } : {})
    };
  }

  async *streamChatCompletion(
    request: ProviderChatCompletionRequest
  ): AsyncIterable<ProviderStreamEvent> {
    const session = this.resolveSession(request.credential);

    // One honest retry: a 401 mid-stream usually means the accessToken was
    // rotated server-side; a forced session refresh recovers without action.
    for (let attempt = 0; ; attempt++) {
      try {
        yield* this.runConversation(request, session, attempt > 0);
        return;
      } catch (error) {
        if (error instanceof ChatgptWebSessionExpiredError && attempt === 0) {
          this.accessToken = undefined;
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

    const session = this.resolveSession(request.credential);
    const accessToken = await this.getAccessToken(session, false);
    const response = await this.fetchFn(
      `${this.baseUrl}/backend-api/models?history_and_training_disabled=false`,
      {
        headers: this.createApiHeaders(session, accessToken, {
          accept: 'application/json',
          referer: `${this.baseUrl}/`
        })
      }
    );

    if (!response.ok) {
      throw new Error(`ChatGPT web model list failed (${response.status}): ${await response.text()}`);
    }

    // The endpoint answers {"title": ..., "models": [{"slug": ...}]} — an
    // object, not the bare array the shape initially suggested.
    const data = (await response.json()) as
      | { models?: Array<{ slug?: unknown; id?: unknown }> }
      | Array<{ slug?: unknown; id?: unknown }>;
    const list = Array.isArray(data) ? data : (data.models ?? []);
    return list
      .map((model) => model.slug ?? model.id)
      .filter((slug): slug is string => typeof slug === 'string' && slug.length > 0);
  }

  private async *runConversation(
    request: ProviderChatCompletionRequest,
    session: ChatgptWebSession,
    forceRefresh: boolean
  ): AsyncIterable<ProviderStreamEvent> {
    const accessToken = await this.getAccessToken(session, forceRefresh);
    const requirements = await this.fetchChatRequirements(session, accessToken);
    const proofToken =
      isRequirementActive(requirements.proofofwork?.required)
        ? 'gAAAAAB' + generateChatgptProofToken({
            seed: requirements.proofofwork?.seed ?? '',
            difficulty: requirements.proofofwork?.difficulty ?? '',
            userAgent: session.userAgent,
            now: this.now(),
            random: this.random
          })
        : this.createWarmUpProofToken(session.userAgent);

    const response = await this.fetchFn(`${this.baseUrl}/backend-api/conversation`, {
      method: 'POST',
      headers: {
        ...this.createApiHeaders(session, accessToken, {
          accept: 'text/event-stream',
          referer: `${this.baseUrl}/`
        }),
        'openai-sentinel-chat-requirements-token': requirements.token ?? '',
        'openai-sentinel-proof-token': proofToken,
        // The browser always sends the header; an empty value is the no-turnstile case.
        'openai-sentinel-turnstile-token': ''
      },
      body: JSON.stringify(
        this.createConversationBody(request.messages, request.providerModel)
      )
    });

    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType.includes('text/event-stream')) {
      const text = await response.text();
      throw classifyChatgptHttpFailure(response.status, text, response.headers.get('cf-mitigated'));
    }

    yield* this.parseChatgptSse(response, request.providerModel);
  }

  private async fetchChatRequirements(
    session: ChatgptWebSession,
    accessToken: string
  ): Promise<ChatRequirementsResponse> {
    const response = await this.fetchFn(
      `${this.baseUrl}/backend-api/sentinel/chat-requirements`,
      {
        method: 'POST',
        headers: this.createApiHeaders(session, accessToken, {
          accept: 'application/json',
          referer: `${this.baseUrl}/`
        }),
        body: JSON.stringify({ p: this.createWarmUpProofToken(session.userAgent) })
      }
    );

    if (!response.ok) {
      throw classifyChatgptHttpFailure(
        response.status,
        await response.text(),
        response.headers.get('cf-mitigated')
      );
    }

    const requirements = (await response.json()) as ChatRequirementsResponse;
    if (requirements.force_login) {
      throw new ChatgptWebSessionExpiredError('chat-requirements reported force_login');
    }
    if (requirements.turnstile?.required === 'yes') {
      // Legacy servers that truly demand an interactive solve.
      throw new ChatgptWebTurnstileRequiredError();
    }
    return requirements;
  }

  private createConversationBody(
    messages: ChatMessage[],
    model: string
  ): Record<string, unknown> {
    const built = buildChatgptConversationMessages(messages);
    const parentMessageId = built.parentMessageId;

    return {
      action: 'next',
      messages: built.messages,
      model,
      parent_message_id: parentMessageId,
      timezone_offset_min: new Date(this.now()).getTimezoneOffset(),
      suggestions: [],
      history_and_training_disabled: true,
      conversation_mode: { kind: 'primary_assistant' },
      force_paragen: false,
      force_paragen_model_slug: '',
      force_nulligen: false,
      force_rate_limit: false,
      reset_rate_limits: false,
      websocket_request_id: crypto.randomUUID(),
      system_hints: [],
      supported_encodings: ['v1'],
      paragen_cot_summary_display_override: 'allow',
      conversation_origin: null,
      plan: null,
      reviews: null,
      forced_use_safety_instance: false
    };
  }

  private async *parseChatgptSse(
    response: Response,
    model: string
  ): AsyncIterable<ProviderStreamEvent> {
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    const created = Math.floor(this.now() / 1000);
    const responseId = `chatcmpl-${crypto.randomUUID()}`;
    const baseChunk = { id: responseId, object: 'chat.completion.chunk', created, model };

    let buffer = '';
    let conversationId = '';
    let lastContent = '';
    let lastThought = '';
    let sentRole = false;
    let finished = false;
    // Fragments always belong to the assistant's in-flight message — the
    // server never announces it with an add for short answers, so the routing
    // signal is only "is the current message the thoughts stream".
    let streamingThoughts = false;

    // GPT-5.x models emit entity references (entity["organization","OpenAI"])
    // that chatgpt.com renders from annotations; decode them to the display
    // name. A reference can be split across append fragments, so a trailing
    // partial reference is held back until the next fragment completes it.
    let pendingEntity = '';
    const COMPLETE_ENTITY = /entity\["[^"]*","([^"]*)"\]/g;
    const PARTIAL_ENTITY = /entity(?:\[[^\]]*)?$/;

    const chunk = (delta: Record<string, unknown>, finishReason: string | null = null, usage?: unknown) => ({
      type: 'chat.completion.chunk' as const,
      data: {
        ...baseChunk,
        choices: [{ index: 0, delta, finish_reason: finishReason }],
        ...(usage !== undefined ? { usage } : {})
      }
    });

    // Raw-text bookkeeping: the add path compares full-message snapshots, so
    // the accumulators track undecoded text (decoding changes lengths).
    const emitFragment = function* (fragment: string): Generator<ProviderStreamEvent> {
      if (!fragment) {
        return;
      }
      if (streamingThoughts) {
        lastThought += fragment;
      } else {
        lastContent += fragment;
      }

      let text = pendingEntity + fragment;
      pendingEntity = '';
      const heldBack = PARTIAL_ENTITY.exec(text)?.[0];
      if (heldBack !== undefined) {
        pendingEntity = heldBack;
        text = text.slice(0, text.length - heldBack.length);
      }
      if (!text) {
        return;
      }
      text = text.replace(COMPLETE_ENTITY, '$1');

      if (!sentRole) {
        sentRole = true;
        yield chunk({ role: 'assistant', content: '' });
      }
      if (streamingThoughts) {
        yield chunk({ reasoning_content: text });
      } else {
        yield chunk({ content: text });
      }
    };

    const flushPendingEntity = function* (): Generator<ProviderStreamEvent> {
      if (!pendingEntity) {
        return;
      }
      const text = pendingEntity;
      pendingEntity = '';
      if (!sentRole) {
        sentRole = true;
        yield chunk({ role: 'assistant', content: '' });
      }
      if (streamingThoughts) {
        yield chunk({ reasoning_content: text });
      } else {
        yield chunk({ content: text });
      }
    };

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
        if (!payload) {
          continue;
        }
        if (payload === '[DONE]') {
          finished = true;
          yield* flushPendingEntity();
          yield chunk({}, 'stop');
          break;
        }

        let event: unknown;
        try {
          event = JSON.parse(payload);
        } catch {
          continue;
        }
        if (!event || typeof event !== 'object' || Array.isArray(event)) {
          // Framing events like delta_encoding carry plain strings.
          continue;
        }

        const record = event as Record<string, unknown>;
        const error = findStreamError(record);
        if (error) {
          throw classifyStreamError(error);
        }

        if (typeof record.conversation_id === 'string' && record.conversation_id) {
          conversationId = record.conversation_id;
        }

        if (record.type === 'message_stream_complete') {
          finished = true;
          yield* flushPendingEntity();
          yield chunk({}, 'stop');
          continue;
        }

        if (typeof record.o === 'string') {
          yield* applyDelta(this, record as DeltaOp);
        } else if (
          record.v &&
          typeof record.v === 'object' &&
          typeof (record.v as { message?: unknown }).message === 'object' &&
          (record.v as { message?: unknown }).message !== null
        ) {
          // The "instant" experience (the auto slug / fast convo turns,
          // live-pinned 2026-10-24) delivers whole assistant messages as
          // bare {"v":{"message":…}} snapshots — no `o` field, no append
          // stream. Treat them as adds; the length-diff emission handles
          // the full-text snapshot.
          yield* applyDelta(this, { o: 'add', v: record.v });
        }
      }
    }

    if (!finished) {
      // Stream ended without completion; close politely with what we have.
      yield* flushPendingEntity();
      yield chunk({}, 'stop');
    }

    if (conversationId) {
      void this.hideConversation(conversationId);
    }

    function* applyDelta(
      self: ChatgptWebProvider,
      op: DeltaOp
    ): Generator<ProviderStreamEvent> {
      if (op.o === 'add' && op.v && typeof op.v === 'object') {
        const message = (op.v as { message?: StreamMessage }).message;
        if (message?.author?.role) {
          const isAssistant = message.author.role === 'assistant';
          const contentType = message.content?.content_type ?? 'text';
          // An assistant add announces which stream the following fragments
          // belong to; anything else (user echo, hidden rebase messages)
          // never receives fragments.
          streamingThoughts = isAssistant && contentType === 'thoughts';
          if (isAssistant && message.recipient === 'all') {
            const parts = (message.content?.parts ?? []).filter(
              (part): part is string => typeof part === 'string'
            );
            const text = parts.join('');
            if (contentType === 'thoughts') {
              if (text.length > lastThought.length) {
                yield* emitFragment(text.slice(lastThought.length));
              }
            } else if (text.length > lastContent.length) {
              yield* emitFragment(text.slice(lastContent.length));
            }
          }
        }
        return;
      }

      if (op.o === 'append' && typeof op.v === 'string' && typeof op.p === 'string') {
        if (op.p.startsWith('/message/content/parts')) {
          yield* emitFragment(op.v);
        }
        return;
      }

      if (op.o === 'patch' && Array.isArray(op.v)) {
        for (const sub of op.v) {
          if (sub && typeof sub === 'object' && typeof (sub as DeltaOp).o === 'string') {
            yield* applyDelta(self, sub as DeltaOp);
          }
        }
      }
    }
  }

  /** Hides the throwaway conversation from the web sidebar (best-effort). */
  private async hideConversation(conversationId: string): Promise<void> {
    try {
      await this.fetchFn(`${this.baseUrl}/backend-api/conversation/${conversationId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ is_visible: false })
      });
    } catch {
      // Cleanup never affects responses.
    }
  }

  /**
   * The session blob when the caller carries one; in browser-transport mode
   * the resident page's cookie jar IS the session, so a synthetic session
   * (transport user agent for the proof config) is enough.
   */
  private resolveSession(credential: ProviderCredential | undefined): ChatgptWebSession {
    if (credential?.type === 'api-key' && credential.value) {
      return parseChatgptWebSession(credential.value);
    }
    if (this.browserTransport) {
      return {
        sessionToken: '',
        userAgent: this.transportUserAgent ?? FALLBACK_USER_AGENT
      };
    }
    throw new ProviderCredentialMissingError(
      'ChatGPT web credentials are missing. Set CHATGPT_WEB_SESSION to the session JSON ' +
        'captured by npm run setup chatgpt-web (see docs/CHATGPT-WEB-GUIDE.md) before ' +
        'using this provider.'
    );
  }

  /**
   * Exchanges the session cookie for the short-lived accessToken JWT the
   * backend-api demands. The token is never persisted; it is cached until
   * five minutes before its exp claim.
   */
  private async getAccessToken(
    session: ChatgptWebSession,
    forceRefresh: boolean
  ): Promise<string> {
    if (!forceRefresh && this.accessToken && this.now() < this.accessToken.expiresAt) {
      return this.accessToken.value;
    }

    const response = await this.fetchFn(`${this.baseUrl}/api/auth/session`, {
      headers: this.createBrowserHeaders(session, { accept: 'application/json' })
    });

    if (response.status === 401 || response.status === 403) {
      throw classifyChatgptHttpFailure(
        response.status,
        await response.text(),
        response.headers.get('cf-mitigated')
      );
    }
    if (!response.ok) {
      throw new Error(`ChatGPT web session lookup failed (${response.status}): ${await response.text()}`);
    }

    const data = (await response.json()) as { accessToken?: string; expires?: string };
    if (!data.accessToken) {
      // next-auth answers 200 with an empty object once the session is gone.
      throw new ChatgptWebSessionExpiredError('empty /api/auth/session response');
    }

    const expiresAt = decodeJwtExpiresAt(data.accessToken)
      ?? (data.expires ? Date.parse(data.expires) : NaN);
    this.accessToken = {
      value: data.accessToken,
      expiresAt: Number.isFinite(expiresAt)
        ? expiresAt - ACCESS_TOKEN_SKEW_MS
        : this.now() + 10 * 60 * 1000
    };
    return data.accessToken;
  }

  private createWarmUpProofToken(userAgent: string): string {
    return 'gAAAAAC' + generateChatgptProofToken({
      seed: `${this.random()}`,
      difficulty: '0',
      userAgent,
      now: this.now(),
      random: this.random
    });
  }

  private createBrowserHeaders(
    session: ChatgptWebSession,
    extra: Record<string, string> = {}
  ): Record<string, string> {
    if (this.browserTransport) {
      // The fetch runs inside a chatgpt.com page: the browser supplies
      // cookies, user agent, origin, and referer (fetch silently drops those
      // header names in-page anyway), and Cloudflare sees a real Chrome.
      const headers: Record<string, string> = {};
      for (const [name, value] of Object.entries(extra)) {
        if (!IN_PAGE_FORBIDDEN_HEADERS.includes(name)) {
          headers[name] = value;
        }
      }
      return headers;
    }

    return {
      'user-agent': session.userAgent,
      'accept-language': 'en-US,en;q=0.9',
      cookie: buildCookieHeader(session),
      origin: this.baseUrl,
      ...extra
    };
  }

  private createApiHeaders(
    session: ChatgptWebSession,
    accessToken: string,
    extra: Record<string, string> = {}
  ): Record<string, string> {
    return {
      ...this.createBrowserHeaders(session, extra),
      authorization: `Bearer ${accessToken}`,
      'content-type': 'application/json',
      'oai-device-id':
        this.transportDeviceId ?? session.deviceId ?? deriveDeviceId(session.sessionToken),
      'oai-language': 'en-US',
      ...(session.accountId ? { 'chatgpt-account-id': session.accountId } : {})
    };
  }
}

/**
 * Web conversations carry only user/assistant turns; system prompts are
 * folded into the first user message, preserving instruction fidelity without
 * inventing a role the backend rejects.
 */
export function buildChatgptConversationMessages(messages: ChatMessage[]): {
  parentMessageId: string;
  messages: Array<Record<string, unknown>>;
} {
  const parentMessageId = randomUUID();
  // Part C (PC-2): web conversations are text-only — part-array content
  // flattens before the transcript build (audio never reaches the web bridge;
  // the aggregator's gate rejects it first).
  const flat = flattenChatMessagesForTextProviders(messages);
  const usable = flat.filter((message) => message.content.trim().length > 0);
  const systemText = usable
    .filter((message) => message.role === 'system')
    .map((message) => message.content.trim())
    .join('\n\n');

  let parentId = parentMessageId;
  const built: Array<Record<string, unknown>> = [];

  for (const message of usable) {
    if (message.role === 'system') {
      continue;
    }

    const id = randomUUID();
    const content =
      systemText && built.length === 0 && message.role === 'user'
        ? `${systemText}\n\n${message.content.trim()}`
        : message.content.trim();

    built.push({
      id,
      author: { role: message.role },
      create_time: Math.floor(Date.now() / 1000),
      content: { content_type: 'text', parts: [content] },
      metadata: {},
      recipient: 'all'
    });
    parentId = id;
  }

  if (built.length === 0 && systemText) {
    // A system-only request still needs one user turn to start a conversation.
    built.push({
      id: randomUUID(),
      author: { role: 'user' },
      create_time: Math.floor(Date.now() / 1000),
      content: { content_type: 'text', parts: [systemText] },
      metadata: {},
      recipient: 'all'
    });
  }

  return { parentMessageId, messages: built };
}

/**
 * Port of the browser proof-of-work: iterate a nonce inside a spoofed config
 * array until sha3-512(seed + base64(config)) hashes below the difficulty
 * prefix. Returns only the base64 payload; callers add the gAAAAAB/gAAAAAC
 * prefix the sentinel expects.
 */
export function generateChatgptProofToken(options: {
  seed: string;
  difficulty: string;
  userAgent: string;
  now: number;
  random: () => number;
}): string {
  const {
    seed,
    difficulty,
    userAgent,
    now,
    random
  } = options;

  const start = now;
  const screen = PROOF_SCREENS[Math.floor(random() * PROOF_SCREENS.length) % PROOF_SCREENS.length];
  const config: unknown[] = [
    screen,
    formatProofDate(now),
    4294705152,
    0,
    userAgent,
    PROOF_SCRIPT_ID,
    PROOF_BUILD_ID,
    PROOF_LOCALE,
    PROOF_FEATURES,
    0,
    proofSessionId(random),
    8,
    start
  ];

  const difficultyLength = Math.min(difficulty.length, 128);
  const seedBuffer = Buffer.from(seed, 'utf8');

  for (let i = 0; i < PROOF_MAX_ITERATIONS; i++) {
    config[3] = i;
    config[9] = now - start + i;
    const base64 = Buffer.from(JSON.stringify(config), 'utf8').toString('base64');
    const digest = createHash('sha3-512')
      .update(seedBuffer)
      .update(Buffer.from(base64, 'ascii'))
      .digest('hex');

    if (digest.slice(0, difficultyLength) <= difficulty) {
      return base64;
    }
  }

  // The browser's own fallback when the loop is exhausted.
  return Buffer.from(
    `"wQ8Lk5FbGpA2NcR9dShT6gYjU7VxZ4D${seed}"`,
    'utf8'
  ).toString('base64');
}

/** Parses the credential value into a session, accepting a bare cookie too. */
export function parseChatgptWebSession(value: string): ChatgptWebSession {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new ProviderCredentialMissingError(
      'ChatGPT web credentials are missing. Set CHATGPT_WEB_SESSION to the session JSON ' +
        'captured by npm run setup chatgpt-web (see docs/CHATGPT-WEB-GUIDE.md).'
    );
  }

  if (!trimmed.startsWith('{')) {
    return { sessionToken: trimmed, userAgent: FALLBACK_USER_AGENT };
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    throw new ProviderCredentialMissingError(
      'CHATGPT_WEB_SESSION is not valid JSON. Re-run npm run setup chatgpt-web to ' +
        'capture a fresh session blob.'
    );
  }

  const sessionToken = typeof parsed.sessionToken === 'string' ? parsed.sessionToken.trim() : '';
  if (!sessionToken) {
    throw new ProviderCredentialMissingError(
      'CHATGPT_WEB_SESSION is missing its sessionToken field. Re-run ' +
        'npm run setup chatgpt-web to capture a fresh session blob.'
    );
  }

  const pick = (key: string): string | undefined => {
    const raw = parsed[key];
    return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : undefined;
  };

  const cookiesRaw = parsed.cookies;
  const cookies =
    cookiesRaw && typeof cookiesRaw === 'object' && !Array.isArray(cookiesRaw)
      ? Object.fromEntries(
          Object.entries(cookiesRaw as Record<string, unknown>).filter(
            ([, value]) => typeof value === 'string' && value.length > 0
          ) as Array<[string, string]>
        )
      : undefined;

  return {
    sessionToken,
    userAgent: pick('userAgent') ?? FALLBACK_USER_AGENT,
    deviceId: pick('deviceId'),
    puid: pick('puid'),
    cfClearance: pick('cfClearance'),
    accountId: pick('accountId'),
    email: pick('email'),
    ...(cookies && Object.keys(cookies).length > 0 ? { cookies } : {})
  };
}

/** Chat-requirements flags arrive as true or the legacy "yes". */
function isRequirementActive(required: boolean | string | undefined): boolean {
  return required === true || required === 'yes';
}

/** Header names a page-context fetch silently drops; the browser owns them. */
const IN_PAGE_FORBIDDEN_HEADERS = [
  'user-agent',
  'cookie',
  'referer',
  'origin',
  'accept-language',
  'host'
];

function assertChatgptWebSession(credential: ProviderCredential | undefined): ChatgptWebSession {
  if (credential?.type === 'api-key' && credential.value) {
    return parseChatgptWebSession(credential.value);
  }

  throw new ProviderCredentialMissingError(
    'ChatGPT web credentials are missing. Set CHATGPT_WEB_SESSION to the session JSON ' +
      'captured by npm run setup chatgpt-web (see docs/CHATGPT-WEB-GUIDE.md) before ' +
      'using this provider.'
  );
}

function buildCookieHeader(session: ChatgptWebSession): string {
  // The full companion jar when the capture/extractor recorded it; the
  // session-token alone authenticates as anonymous on chatgpt.com.
  if (session.cookies && Object.keys(session.cookies).length > 0) {
    const jar = { ...session.cookies };
    if (!jar['__Secure-next-auth.session-token'] && session.sessionToken) {
      jar['__Secure-next-auth.session-token'] = session.sessionToken;
    }
    return Object.entries(jar)
      .map(([name, value]) => `${name}=${value}`)
      .join('; ');
  }

  const cookies = [`__Secure-next-auth.session-token=${session.sessionToken}`];
  if (session.puid) {
    cookies.push(`_puid=${session.puid}`);
  }
  if (session.cfClearance) {
    cookies.push(`cf_clearance=${session.cfClearance}`);
  }
  if (session.deviceId) {
    cookies.push(`oai-did=${session.deviceId}`);
  }
  return cookies.join('; ');
}

/** A stable pseudo device id when the login browser did not provide oai-did. */
function deriveDeviceId(sessionToken: string): string {
  const hash = createHash('sha256').update(sessionToken).digest('hex');
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    hash.slice(12, 16),
    hash.slice(16, 20),
    hash.slice(20, 32)
  ].join('-');
}

function decodeJwtExpiresAt(token: string): number | undefined {
  const part = token.split('.')[1];
  if (!part) {
    return undefined;
  }

  try {
    const payload = JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as {
      exp?: unknown;
    };
    return typeof payload.exp === 'number' ? payload.exp * 1000 : undefined;
  } catch {
    return undefined;
  }
}

/** A pseudo uuid for the proof config, derived from the injected random. */
function proofSessionId(random: () => number): string {
  let hex = '';
  while (hex.length < 32) {
    hex += Math.floor(random() * 0x10000)
      .toString(16)
      .padStart(4, '0');
  }
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32)
  ].join('-');
}

function formatProofDate(ms: number): string {
  const date = new Date(ms);
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const months = [
    'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'
  ];
  const pad = (value: number): string => `${value}`.padStart(2, '0');
  // toTimeString()'s tail is exactly the browser's "GMT+0700 (Zone Name)" form.
  return (
    `${days[date.getDay()]} ${months[date.getMonth()]} ${pad(date.getDate())} ` +
    `${date.getFullYear()} ${date.toTimeString().slice(0, 24)}`
  );
}

function usageSnapshot(usage: ChatgptSseUsage | undefined): unknown {
  if (!usage) {
    return undefined;
  }
  return {
    prompt_tokens: usage.input_tokens ?? usage.prompt_tokens,
    completion_tokens: usage.output_tokens ?? usage.completion_tokens
  };
}

/**
 * Cloudflare's edge marks its refusals with a `cf-mitigated` response header
 * (the resident-browser transport forwards it); the challenge HTML body does
 * not always name Cloudflare, so the header is the authoritative signal.
 */
function classifyChatgptHttpFailure(
  status: number,
  body: string,
  cfMitigated?: string | null
): Error {
  if (status === 401) {
    return new ChatgptWebSessionExpiredError(`HTTP ${status}`);
  }
  if (status === 403) {
    if (cfMitigated || /cf[-_]mitigated|cloudflare/i.test(body)) {
      return new ChatgptWebBlockedError(
        `Cloudflare challenge (cf-mitigated${cfMitigated ? `: ${cfMitigated}` : ''})`
      );
    }
    if (/unusual activity/i.test(body)) {
      return new ChatgptWebBlockedError(
        'sentinel rejected the proof (unusual activity). Re-run the login capture or extractor ' +
          'for fresh cookies and retry; if it persists, the account or IP is throttled.'
      );
    }
    return new ChatgptWebBlockedError(`HTTP ${status}`);
  }
  if (status === 429) {
    return new ChatgptWebRateLimitError(`HTTP ${status}`);
  }
  return new Error(`ChatGPT web request failed (${status}): ${body.slice(0, 300)}`);
}

function findStreamError(event: Record<string, unknown>): string | undefined {
  const direct = event.error;
  if (typeof direct === 'string' && direct) {
    return direct;
  }
  if (direct && typeof direct === 'object') {
    const message = (direct as { message?: unknown }).message;
    if (typeof message === 'string' && message) {
      return message;
    }
  }
  const detail = event.detail;
  if (detail && typeof detail === 'object') {
    const message = (detail as { message?: unknown }).message;
    if (typeof message === 'string' && message) {
      return message;
    }
  }
  return undefined;
}

function classifyStreamError(message: string): Error {
  if (/usage limit|message cap|too many messages|rate limit/i.test(message)) {
    return new ChatgptWebRateLimitError(message);
  }
  if (/unusual activity|blocked|deactivated|cf_mitigated/i.test(message)) {
    return new ChatgptWebBlockedError(message);
  }
  if (/session|log in|unauthorized/i.test(message)) {
    return new ChatgptWebSessionExpiredError(message);
  }
  return new Error(`ChatGPT web stream error: ${message}`);
}
