import { ProviderCredentialMissingError } from './errors.js';
import {
  generateMinimaxWebDeviceId,
  generateMinimaxWebUuid,
  signMinimaxWebRequest
} from './minimax-web-signature.js';
import type {
  ProviderAdapter,
  ProviderChatCompletionRequest,
  ProviderCredential,
  ProviderModelListRequest,
  ProviderStreamEvent,
  ProviderTextResult
} from './types.js';

export const MINIMAX_WEB_PROVIDER_ID = 'minimax-web';
export const MINIMAX_WEB_DEFAULT_BASE_URL = 'https://agent.minimax.io';
export const MINIMAX_WEB_DEFAULT_STREAM_BASE_URL = 'https://agent-stream.minimax.io';
export const MINIMAX_WEB_AGENTS_PATH = '/minimax-cloud/api/v1/agent';
export const MINIMAX_WEB_SESSION_CREATE_PREFIX = '/minimax-cloud/api/v1/agent/';
export const MINIMAX_WEB_SESSION_CREATE_SUFFIX = '/session';
export const MINIMAX_WEB_SESSION_PREFIX = '/minimax-cloud/api/v1/session/';
export const MINIMAX_WEB_MESSAGE_SUFFIX = '/message';
export const MINIMAX_WEB_RENEWAL_PATH = '/v1/api/user/renewal';
export const MINIMAX_WEB_USER_INFO_PATH = '/v1/api/user/info';
export const MINIMAX_WEB_THINKING_SUFFIX = ':thinking';

const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36';

/**
 * MiniMax Agent (agent.minimax.io — the consumer chat, a SEPARATE login
 * from the platform.minimax.io PAYG API) speaks a signed-fingerprint HTTP
 * dialect, clean-room derived from live-captured traffic + the site's own
 * JS bundle and live-verified 2026-10-05 (record:
 * docs/MINIMAX-WEB-RESEARCH.md). Every request carries TWO different
 * rotating JWTs (header = localStorage._token, query =
 * user_detail_agent.token), an 18-digit `user_id` (realUserID — a string
 * everywhere, float64 would silently target another account), and an MD5
 * signature pair (`x-signature`, `yy`) over the ordered query string and
 * body (see minimax-web-signature.ts). Chat = create-session POST on the
 * agent host, then an SSE message POST on agent-stream; reasoning models
 * stream `thinking_content` chunks; usage rides the final assistant
 * restatement frame; the role:user echo frame repeats our prompt and must
 * be dropped; upstream errors arrive in-stream as `[Error] …` assistant
 * messages. Sessions are deleted after every turn (best-effort, covering
 * pre-stream exits).
 */

export interface MinimaxWebModelSpec {
  displayName: string;
  /** context_limit forwarded in the model object (from the live config). */
  contextLimit: number;
  /** The model object's `reasoning` flag (M3 is switchable; M2.7 pair is bare). */
  reasoning?: boolean;
  /** Only MiniMax-M3.1-Flash-Preview accepts thinking:{effort}. */
  effort?: boolean;
  /** M2.7 models work with a minimal {provider_id, model_id} object. */
  bareModel?: boolean;
  /** Whether live completions emit thinking_content chunks. */
  streamsThinking: boolean;
}

/**
 * The wire models the free (Go) tier actually completes, pinned from the
 * live /minimax-cloud/api/v1/config listing + live completions
 * (2026-10-05 — all five verified end to end). The `:thinking` suffix is
 * the kimi-web convention for the switchable reasoning variant. Never
 * fall back to un-curated ids.
 */
export const MINIMAX_WEB_MODEL_SPECS: Record<string, MinimaxWebModelSpec> = {
  'minimax-m3.1-flash-preview': {
    displayName: 'MiniMax M3.1 Flash Preview',
    contextLimit: 512000,
    reasoning: true,
    effort: true,
    streamsThinking: false
  },
  'minimax-m3': {
    displayName: 'MiniMax M3',
    contextLimit: 450000,
    reasoning: false,
    streamsThinking: false
  },
  'minimax-m3:thinking': {
    displayName: 'MiniMax M3 (thinking)',
    contextLimit: 450000,
    reasoning: true,
    streamsThinking: true
  },
  'minimax-m2.7': {
    displayName: 'MiniMax M2.7',
    contextLimit: 200000,
    bareModel: true,
    streamsThinking: true
  },
  'minimax-m2.7-highspeed': {
    displayName: 'MiniMax M2.7 HighSpeed',
    contextLimit: 200000,
    bareModel: true,
    streamsThinking: true
  }
};

/** Splits a catalog id into base id + thinking flag (`minimax-m3:thinking`). */
export function splitMinimaxWebModel(model: string): { base: string; thinking: boolean } {
  if (model.endsWith(MINIMAX_WEB_THINKING_SUFFIX)) {
    return { base: model.slice(0, -MINIMAX_WEB_THINKING_SUFFIX.length), thinking: true };
  }
  return { base: model, thinking: false };
}

/** Catalog base id → upstream model_id (from the live config listing). */
const UPSTREAM_MODEL_IDS: Record<string, string> = {
  'minimax-m3.1-flash-preview': 'MiniMax-M3.1-Flash-Preview',
  'minimax-m3': 'MiniMax-M3',
  'minimax-m2.7': 'MiniMax-M2.7',
  'minimax-m2.7-highspeed': 'MiniMax-M2.7-highspeed'
};

/** Builds the upstream model object for a curated id (shapes live-verified). */
export function buildMinimaxWebModelObject(model: string): Record<string, unknown> {
  const spec = MINIMAX_WEB_MODEL_SPECS[model];
  if (!spec) {
    throw new Error(
      `Unknown MiniMax Agent web model "${model}". The connector serves ` +
        `(${Object.keys(MINIMAX_WEB_MODEL_SPECS).join(', ')}), pinned from the live config.`
    );
  }
  const { base } = splitMinimaxWebModel(model);
  const object: Record<string, unknown> = {
    provider_id: 'minimax',
    model_id: UPSTREAM_MODEL_IDS[base] ?? base
  };
  if (spec.bareModel) {
    return object;
  }
  object.reasoning = spec.reasoning === true;
  if (spec.effort) {
    // MiniMax-M3.1-Flash-Preview accepts the effort ladder; M3 REJECTS a
    // thinking key outright (live-probed: in-stream invalid reasoning_effort).
    object.thinking = { effort: 'default' };
  }
  object.context_limit = spec.contextLimit;
  return object;
}

/** The durable credential blob written by npm run auth:minimax-web. */
export interface MinimaxWebSession {
  /** The header JWT (localStorage._token). */
  token: string;
  /**
   * The query-string JWT (user_detail_agent.token) — a DIFFERENT rotating
   * token; the two can lag each other by one renewal. Renewal responses
   * refresh both.
   */
  queryToken?: string;
  /**
   * Identity params lifted verbatim from a captured business request
   * (user_id/realUserID as a string, uuid, device_id, screen, timezone,
   * version_code, …). Missing entries fall back to the signature module's
   * bundle defaults.
   */
  fingerprint?: Record<string, string>;
  userAgent?: string;
  capturedAt?: string;
}

export interface MinimaxWebProviderOptions {
  baseUrl?: string;
  streamBaseUrl?: string;
  fetch?: typeof fetch;
  now?: () => number;
  /** Notified whenever a renewal mints a fresh token pair (token-file write-back). */
  onTokenRefreshed?: (session: MinimaxWebSession) => void;
}

/** The consumer sign-in must be redone by hand when both JWTs are stale. */
export class MinimaxWebSessionExpiredError extends Error {
  constructor(detail?: string) {
    super(
      `The MiniMax Agent session is no longer valid${detail ? `: ${detail}` : ''}. ` +
        'An empty-body 401 means the token is spent (or the egress IP is region-gated). ' +
        'Run npm run auth:minimax-web to sign in again (see docs/MINIMAX-WEB-GUIDE.md).'
    );
    this.name = 'MinimaxWebSessionExpiredError';
  }
}

/** The account is rate-limited or cooling down. */
export class MinimaxWebRateLimitError extends Error {
  readonly retryAfterSeconds: number | undefined;
  readonly retryAt: string | undefined;

  constructor(retryAfterSeconds?: number, now: () => number = Date.now) {
    super(
      retryAfterSeconds !== undefined
        ? `MiniMax Agent rate-limited this account; retry at ${new Date(
            now() + retryAfterSeconds * 1000
          ).toISOString()}.`
        : 'MiniMax Agent rate-limited this account; retry after a short cooldown.'
    );
    this.name = 'MinimaxWebRateLimitError';
    this.retryAfterSeconds = retryAfterSeconds;
    this.retryAt =
      retryAfterSeconds !== undefined
        ? new Date(now() + retryAfterSeconds * 1000).toISOString()
        : undefined;
  }
}

/**
 * The signature stack rejected a request we believe we signed correctly —
 * the bundle rotated its recipe. Dedicated churn-surface error: it points
 * maintainers at the isolated signature module, not at re-login.
 */
export class MinimaxWebSignatureRejectedError extends Error {
  constructor(detail?: string) {
    super(
      `MiniMax Agent rejected the request signature${detail ? `: ${detail}` : ''}. ` +
        'This means the web bundle rotated its signing recipe — the swap surface is ' +
        'packages/core/src/minimax-web-signature.ts; see docs/MINIMAX-WEB-RESEARCH.md ' +
        'for the derivation record and how to re-capture.'
    );
    this.name = 'MinimaxWebSignatureRejectedError';
  }
}

/** The account tier cannot use the requested model. */
export class MinimaxWebTierError extends Error {
  constructor(detail?: string) {
    super(
      `MiniMax Agent refused this model for the current account tier${detail ? `: ${detail}` : ''}. ` +
        'See docs/MINIMAX-WEB-GUIDE.md for what the free tier reaches.'
    );
    this.name = 'MinimaxWebTierError';
  }
}

/**
 * Parses MINIMAX_WEB_TOKEN: the JSON session blob from the login capture,
 * or a bare JWT paste (identity is then bootstrapped live from
 * /v1/api/user/info; the fingerprint falls back to the bundle's own
 * synthetic defaults).
 */
export function parseMinimaxWebCredentialValue(value: string): MinimaxWebSession {
  const trimmed = value.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as MinimaxWebSession;
      if (typeof parsed.token === 'string' && parsed.token.length > 20) {
        return parsed;
      }
    } catch {
      // Fall through to the bare-token path.
    }
  }
  if (trimmed.length > 20) {
    return { token: trimmed };
  }
  throw new Error(
    'MINIMAX_WEB_TOKEN is neither the session blob from npm run auth:minimax-web nor a JWT paste.'
  );
}

/**
 * Flattens a chat into the single `content` string the Agent API expects
 * (stateless — every gateway turn is a fresh upstream session, so the
 * whole conversation rides one prompt). Same shape as the other web
 * bridges: bare content for a single user message, `Role: text` blocks
 * otherwise.
 */
export function flattenMinimaxMessages(
  messages: Array<{ role: string; content: string }>
): string {
  if (messages.length === 1 && messages[0].role === 'user') {
    return messages[0].content;
  }
  return messages
    .map((message) => {
      const label =
        message.role === 'assistant' ? 'Assistant' : message.role === 'system' ? 'System' : 'User';
      return `${label}: ${message.content}`;
    })
    .join('\n\n');
}

/** Builds the message POST body (fresh turn UUID per turn, like the site). */
export function createMinimaxWebMessageBody(options: {
  content: string;
  model: string;
  turnId: string;
}): Record<string, unknown> {
  return {
    content: options.content,
    model: buildMinimaxWebModelObject(options.model),
    turn_id: options.turnId,
    worktreeMode: false
  };
}

interface MinimaxStreamFrame {
  agent_message?: {
    role?: string;
    msg_content?: string;
    finish_reason?: string;
    usage?: {
      total_tokens?: number;
      input_tokens?: number;
      output_tokens?: number;
      cache_read?: number;
      cache_write?: number;
    };
  };
  agent_message_chunk?: {
    msg_content?: string;
    thinking_content?: string;
    finish?: boolean;
    finish_reason?: string;
    role?: string;
  };
  [key: string]: unknown;
}

/**
 * Decodes the Agent SSE stream: `data:{...}` JSON frames dispatched by
 * payload KEYS (the numeric `type` renumbers across builds). Emits
 * role/content/reasoning chunks and a closing chunk with finish + usage.
 * Throws honestly on in-stream errors: upstream failures arrive as a
 * `finish_reason:"error"` chunk plus an assistant restatement whose
 * msg_content starts with `[Error] …`.
 */
export async function* parseMinimaxWebStream(
  body: ReadableStream<Uint8Array>,
  options: { model: string; now?: () => number }
): AsyncIterable<ProviderStreamEvent> {
  const now = options.now ?? Date.now;
  const created = Math.floor(now() / 1000);
  const responseId = `chatcmpl-${crypto.randomUUID()}`;
  const baseChunk = { id: responseId, object: 'chat.completion.chunk', created, model: options.model };

  let sentRole = false;
  let finishReason: string | null = null;
  let lastUsage: { prompt_tokens?: number; completion_tokens?: number } | undefined;

  const chunk = (delta: Record<string, unknown>, finish: string | null = null, usage?: unknown) => ({
    type: 'chat.completion.chunk' as const,
    data: {
      ...baseChunk,
      choices: [{ index: 0, delta, finish_reason: finish }],
      ...(usage !== undefined ? { usage } : {})
    }
  });

  const emitDelta = function* (delta: Record<string, unknown>): Generator<ProviderStreamEvent> {
    if (!sentRole) {
      sentRole = true;
      yield chunk({ role: 'assistant', content: '' });
    }
    yield chunk(delta);
  };

  const handleFrame = function* (frame: MinimaxStreamFrame): Generator<ProviderStreamEvent> {
    const chunkFrame = frame.agent_message_chunk;
    if (chunkFrame) {
      if (typeof chunkFrame.thinking_content === 'string' && chunkFrame.thinking_content.length > 0) {
        yield* emitDelta({ reasoning_content: chunkFrame.thinking_content });
      }
      if (typeof chunkFrame.msg_content === 'string' && chunkFrame.msg_content.length > 0) {
        yield* emitDelta({ content: chunkFrame.msg_content });
      }
      if (chunkFrame.finish === true && typeof chunkFrame.finish_reason === 'string') {
        finishReason = chunkFrame.finish_reason;
      }
      return;
    }
    const message = frame.agent_message;
    if (message?.role === 'assistant') {
      // Final restatement: the only trustworthy usage source, and the
      // carrier of in-stream errors. Chunk text already streamed the
      // content — never re-emit it (that would double the answer).
      if (message.usage) {
        const input = message.usage.input_tokens ?? 0;
        const cached = (message.usage.cache_read ?? 0) + (message.usage.cache_write ?? 0);
        lastUsage = {
          prompt_tokens: input + cached,
          completion_tokens: message.usage.output_tokens ?? 0
        };
      }
      if (typeof message.finish_reason === 'string') {
        finishReason = message.finish_reason;
      }
      const content = message.msg_content;
      if (typeof content === 'string' && /^\[Error\]/i.test(content.trim())) {
        throw classifyMinimaxInStreamError(content.trim());
      }
    }
    // role:"user" frames echo our own prompt — dropped on purpose.
    // type:10 keep-alives, query_collapse_view and unknown frames ignored.
  };

  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let dataLines: string[] = [];

  const flushFrame = function* (): Generator<ProviderStreamEvent> {
    if (dataLines.length === 0) {
      return;
    }
    const joined = dataLines.join('\n');
    dataLines = [];
    let frame: MinimaxStreamFrame;
    try {
      frame = JSON.parse(joined) as MinimaxStreamFrame;
    } catch {
      return; // keep-alive or partial noise — not a JSON frame
    }
    yield* handleFrame(frame);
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
        yield* flushFrame();
        continue;
      }
      if (line.startsWith('data:')) {
        dataLines.push(line.slice('data:'.length).replace(/^ /, ''));
      }
    }
  }
  buffer += decoder.decode();
  for (const line of buffer.split('\n')) {
    if (line.trim() === '') {
      yield* flushFrame();
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice('data:'.length).replace(/^ /, ''));
    }
  }
  yield* flushFrame();

  if (finishReason === 'error') {
    throw new Error(
      'MiniMax Agent ended the turn with an in-stream error before any message text was readable.'
    );
  }
  if (!sentRole) {
    yield chunk({ role: 'assistant', content: '' });
  }
  yield chunk({}, finishReason && finishReason !== 'error' ? finishReason : 'stop', lastUsage);
}

/** Classifies in-stream `[Error] …` assistant restatements (HTTP 200). */
export function classifyMinimaxInStreamError(content: string): Error {
  if (/invalid reasoning_effort|invalid model|model.*not.*(found|support)/i.test(content)) {
    return new Error(
      `MiniMax Agent rejected the model selection (${content.slice(0, 160)}). The connector serves ` +
        `(${Object.keys(MINIMAX_WEB_MODEL_SPECS).join(', ')}), pinned from the live config.`
    );
  }
  if (/rate.?limit|too many|频繁|稍后再试|cooldown/i.test(content)) {
    return new MinimaxWebRateLimitError();
  }
  if (/credit|余额|权限|会员|订阅|升级|tier|subscription|quota/i.test(content)) {
    return new MinimaxWebTierError(content.slice(0, 160));
  }
  return new Error(`MiniMax Agent web stream failed: ${content.slice(0, 200)}`);
}

/** Retry-After arrives as delay seconds or an HTTP-date. */
export function parseMinimaxRetryAfterSeconds(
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

/**
 * Derives the SSE host the way the site does: swap the leading `agent.`
 * host prefix for `agent-stream.` on the same domain. Returns undefined
 * for non-agent hosts (the default stream base is used then).
 */
export function deriveMinimaxWebStreamBaseUrl(baseUrl: string): string | undefined {
  try {
    const parsed = new URL(baseUrl);
    if (!parsed.hostname.startsWith('agent.')) {
      return undefined;
    }
    return `${parsed.protocol}//agent-stream.${parsed.hostname.slice('agent.'.length)}`;
  } catch {
    return undefined;
  }
}

export class MinimaxWebProvider implements ProviderAdapter {
  readonly id = MINIMAX_WEB_PROVIDER_ID;
  private readonly baseUrl: string;
  private readonly streamBaseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly onTokenRefreshed: ((session: MinimaxWebSession) => void) | undefined;

  /** Live bootstrap caches, keyed by the credential paste. */
  private readonly sessions = new Map<string, MinimaxWebSession>();
  private agentCache = new Map<string, string>();

  constructor(options: MinimaxWebProviderOptions = {}) {
    this.baseUrl = (options.baseUrl ?? MINIMAX_WEB_DEFAULT_BASE_URL).replace(/\/$/, '');
    // The SSE host is the site's own agent.→agent-stream. host swap on the
    // SAME domain (MINIMAX_WEB_BASE_URL=intl/CN switch moves both hosts).
    const derivedStreamBase = deriveMinimaxWebStreamBaseUrl(this.baseUrl);
    this.streamBaseUrl = (
      options.streamBaseUrl ?? derivedStreamBase ?? MINIMAX_WEB_DEFAULT_STREAM_BASE_URL
    ).replace(/\/$/, '');
    this.fetchFn = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
    this.onTokenRefreshed = options.onTokenRefreshed;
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
    const credential = assertMinimaxWebCredential(request.credential);
    const session = this.resolveSession(credential.value);
    if (!MINIMAX_WEB_MODEL_SPECS[request.providerModel]) {
      throw new Error(
        `Unknown MiniMax Agent web model "${request.providerModel}". The connector serves ` +
          `(${Object.keys(MINIMAX_WEB_MODEL_SPECS).join(', ')}), pinned from the live config.`
      );
    }

    const prompt = flattenMinimaxMessages(request.messages);

    // One honest retry per turn: the JWT pair rotates via
    // /v1/api/user/renewal; a 401 anywhere (agent list, session create,
    // message POST) triggers one renewal + write-back before the honest
    // re-login error.
    for (let attempt = 0; ; attempt += 1) {
      const agentId = await this.withRenewalRetry(session, attempt, () =>
        this.resolveAgentId(session)
      );
      const sessionId = await this.withRenewalRetry(session, attempt, () =>
        this.createSession(session, agentId, request.providerModel)
      );

      // Every gateway turn creates a chat in the account's history;
      // delete it best-effort once the turn is over (live-verified
      // DELETE /minimax-cloud/api/v1/session/{id} → {"success":true}).
      // The guard covers the WHOLE turn — cleanup fires on success, on
      // mid-stream errors, AND on pre-stream exits (401-renewal retry,
      // 429, non-ok, missing body) so a failed turn never orphans a chat.
      try {
        const messageBody = createMinimaxWebMessageBody({
          content: prompt,
          model: request.providerModel,
          turnId: crypto.randomUUID()
        });
        const bodyString = JSON.stringify(messageBody);
        const response = await this.fetchStream(
          session,
          `${MINIMAX_WEB_SESSION_PREFIX}${sessionId}${MINIMAX_WEB_MESSAGE_SUFFIX}`,
          bodyString
        );
        if (response.status === 401 && attempt === 0) {
          await this.renewSession(session);
          continue;
        }
        if (response.status === 429) {
          const retryAfter = parseMinimaxRetryAfterSeconds(
            response.headers.get('retry-after'),
            this.now
          );
          throw new MinimaxWebRateLimitError(retryAfter, this.now);
        }
        if (!response.ok) {
          throw await classifyHttpFailure(response);
        }
        const stream = response.body as ReadableStream<Uint8Array> | null;
        if (!stream) {
          throw new Error('MiniMax Agent returned no stream body');
        }
        yield* parseMinimaxWebStream(stream, { model: request.model, now: this.now });
        return;
      } finally {
        void this.deleteSession(session, sessionId);
      }
    }
  }

  async listModels(request: ProviderModelListRequest): Promise<string[]> {
    if (!request.credential) {
      return [];
    }
    return Object.keys(MINIMAX_WEB_MODEL_SPECS);
  }

  /** Runs a pre-stream call, renewing once on an expired-session 401. */
  private async withRenewalRetry<T>(
    session: MinimaxWebSession,
    attempt: number,
    call: () => Promise<T>
  ): Promise<T> {
    try {
      return await call();
    } catch (error) {
      if (error instanceof MinimaxWebSessionExpiredError && attempt === 0) {
        await this.renewSession(session);
        return await call();
      }
      throw error;
    }
  }

  /** Creates a fresh upstream chat session for one gateway turn. */
  private async createSession(
    session: MinimaxWebSession,
    agentId: string,
    model: string
  ): Promise<string> {
    const payload = await this.fetchJson<{
      session_id?: string;
      base_resp?: { status_code?: number; status_msg?: string };
    }>(
      session,
      'cloud',
      'POST',
      `${MINIMAX_WEB_SESSION_CREATE_PREFIX}${agentId}${MINIMAX_WEB_SESSION_CREATE_SUFFIX}`,
      JSON.stringify({ model: buildMinimaxWebModelObject(model) })
    );
    if (!payload.session_id) {
      throw new Error(
        `MiniMax Agent did not create a chat session (${JSON.stringify(payload).slice(0, 160)}).`
      );
    }
    return payload.session_id;
  }

  /** Best-effort chat cleanup; failures are swallowed on purpose. */
  private async deleteSession(session: MinimaxWebSession, sessionId: string): Promise<void> {
    try {
      await this.fetchJson(
        session,
        'cloud',
        'DELETE',
        `${MINIMAX_WEB_SESSION_PREFIX}${sessionId}`,
        undefined
      );
    } catch {
      // A leftover chat is cosmetic; the account history keeps one extra
      // throwaway conversation.
    }
  }

  /** Parses (and caches) the credential blob for a raw credential value. */
  private resolveSession(raw: string): MinimaxWebSession {
    const cached = this.sessions.get(raw);
    if (cached) {
      return cached;
    }
    const session = parseMinimaxWebCredentialValue(raw);
    this.sessions.set(raw, session);
    return session;
  }

  /**
   * Discovers the account's first agent id (the UI's new-chat default —
   * live-verified: the capture's session create used exactly this one).
   * The id sits in the misleadingly named `name` field of the agent list.
   */
  private async resolveAgentId(session: MinimaxWebSession): Promise<string> {
    const cacheKey = session.queryToken ?? session.token;
    const cached = this.agentCache.get(cacheKey);
    if (cached) {
      return cached;
    }
    await this.ensureIdentity(session);
    const payload = await this.fetchJson<{
      agents?: Array<{ name?: string | number }>;
    }>(session, 'cloud', 'GET', MINIMAX_WEB_AGENTS_PATH, undefined, {
      extraParams: [['limit', '20']]
    });
    const first = payload.agents?.find((agent) => agent.name !== undefined);
    if (!first) {
      throw new Error('MiniMax Agent returned no agent for this account.');
    }
    const agentId = String(first.name);
    this.agentCache.set(cacheKey, agentId);
    return agentId;
  }

  /**
   * Fills missing identity (user_id/queryToken/uuid/device_id) for bare
   * token pastes via the user-info bootstrap endpoint (user_id=0 is the
   * only value that endpoint accepts). Capture blobs skip this entirely.
   */
  private async ensureIdentity(session: MinimaxWebSession): Promise<void> {
    const fingerprint = (session.fingerprint ??= {});
    if (fingerprint.user_id && session.queryToken) {
      return;
    }
    const payload = await this.fetchJson<{
      data?: { userInfo?: { realUserID?: string } };
    }>(session, 'account', 'GET', MINIMAX_WEB_USER_INFO_PATH, undefined);
    const realUserId = payload.data?.userInfo?.realUserID;
    if (typeof realUserId === 'string' && realUserId.length > 0) {
      fingerprint.user_id = realUserId;
    }
    session.queryToken ??= session.token;
    fingerprint.uuid ??= generateMinimaxWebUuid();
    fingerprint.device_id ??= generateMinimaxWebDeviceId();
  }

  /**
   * Refreshes the rotating JWT pair via POST /v1/api/user/renewal and
   * writes the fresh session back through onTokenRefreshed. Both slots
   * converge on the returned token (live-verified the app does the same).
   */
  private async renewSession(session: MinimaxWebSession): Promise<void> {
    const payload = await this.fetchJson<{
      data?: { token?: string };
    }>(session, 'account', 'POST', MINIMAX_WEB_RENEWAL_PATH, undefined);
    const fresh = payload.data?.token;
    if (typeof fresh === 'string' && fresh.length > 20) {
      session.token = fresh;
      session.queryToken = fresh;
      session.capturedAt = new Date(this.now()).toISOString();
      this.onTokenRefreshed?.({ ...session });
    }
  }

  private buildHeaders(session: MinimaxWebSession): Record<string, string> {
    // Minimal header set live-verified 2026-10-05: sec-fetch/sec-ch-ua
    // headers and browser TLS are NOT required — plain node fetch passes
    // once the signature pair is correct.
    return {
      accept: '*/*',
      'content-type': 'application/json',
      'user-agent': session.userAgent ?? DEFAULT_USER_AGENT,
      origin: this.baseUrl,
      referer: `${this.baseUrl}/`
    };
  }

  private async fetchStream(
    session: MinimaxWebSession,
    path: string,
    bodyString: string
  ): Promise<Response> {
    const signed = signMinimaxWebRequest({
      origin: this.streamBaseUrl,
      path,
      method: 'POST',
      bodyString,
      headerToken: session.token,
      queryToken: session.queryToken ?? session.token,
      fingerprint: session.fingerprint,
      family: 'sse',
      now: this.now
    });
    return this.fetchFn(signed.url, {
      method: 'POST',
      headers: { ...this.buildHeaders(session), ...signed.headers },
      body: bodyString
    });
  }

  private async fetchJson<T>(
    session: MinimaxWebSession,
    family: 'cloud' | 'account',
    method: string,
    path: string,
    bodyString: string | undefined,
    options: { extraParams?: [string, string][] } = {}
  ): Promise<T> {
    const signed = signMinimaxWebRequest({
      origin: this.baseUrl,
      path,
      method,
      bodyString,
      headerToken: session.token,
      queryToken: session.queryToken ?? session.token,
      fingerprint: session.fingerprint,
      family,
      extraParams: options.extraParams,
      now: this.now
    });

    const response = await this.fetchFn(signed.url, {
      method,
      headers: { ...this.buildHeaders(session), ...signed.headers },
      ...(bodyString !== undefined ? { body: bodyString } : {})
    });

    if (!response.ok) {
      throw await classifyHttpFailure(response);
    }
    return (await response.json().catch(() => ({}))) as T;
  }
}

async function classifyHttpFailure(response: Response): Promise<Error> {
  const text = await response.text().catch(() => '');
  if (response.status === 400 && /invalid signature/i.test(text)) {
    return new MinimaxWebSignatureRejectedError(text.slice(0, 120));
  }
  if (response.status === 401) {
    // Empty-body 401 = identity (token/user_id) or egress-IP gate.
    return new MinimaxWebSessionExpiredError(text.slice(0, 120) || 'empty 401 body');
  }
  if (response.status === 429) {
    return new MinimaxWebRateLimitError(
      parseMinimaxRetryAfterSeconds(response.headers.get('retry-after'))
    );
  }
  return new Error(
    `MiniMax Agent answered HTTP ${response.status}: ${text.slice(0, 160)}`
  );
}

export function assertMinimaxWebCredential(
  credential: ProviderCredential | undefined
): ProviderCredential {
  if (!credential || !credential.value || credential.value.trim().length === 0) {
    throw new ProviderCredentialMissingError(
      'The minimax-web provider needs a MiniMax Agent session. Set MINIMAX_WEB_TOKEN ' +
        '(or run npm run auth:minimax-web) — see docs/MINIMAX-WEB-GUIDE.md.'
    );
  }
  return credential;
}
