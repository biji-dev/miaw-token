import { ProviderCredentialMissingError } from './errors.js';
import type {
  ProviderAdapter,
  ProviderChatCompletionRequest,
  ProviderCredential,
  ProviderStreamEvent,
  ProviderTextResult,
  QwenBaxiaTokenSource
} from './types.js';

export const QWENCLOUD_WEB_PROVIDER_ID = 'qwencloud-web';
export const QWENCLOUD_WEB_DEFAULT_BASE_URL = 'https://www.qwencloud.com';

const USER_INFO_URL = 'https://home.qwencloud.com/tool/user/info.json';
const TOKEN_API_URL = 'https://cs-data.qwencloud.com/data/api.json';
const CHAT_STREAM_BASE_URL = 'https://cs-stream.qwencloud.com/sse/console4Json';
const GENERATE_ACCESS_TOKEN_API =
  'zeldaEasy.cornerstoneStreamGateway.streamGatewayConsoleService.generateAccessToken';
const PREDICT_API = 'zeldaEasy.bmp.agentPredictRpcService.predict';
/** The console gateway issues access tokens valid well beyond one chat turn. */
const ACCESS_TOKEN_TTL_MS = 25 * 60 * 1000;
const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36';

export interface QwencloudWebProviderOptions {
  baseUrl?: string;
  /** fetch replacement (e.g. a resident-browser in-page fetch) for TLS-fingerprinted transports. */
  fetch?: typeof fetch;
  baxiaTokenSource?: QwenBaxiaTokenSource;
  now?: () => number;
  /** Disable thinking (reasoning) for faster responses; defaults to on, like /try-ai. */
  thinkingEnabled?: boolean;
}

/** Captured login state for qwencloud.com: the console session cookie plus Baxia clearance. */
export interface QwencloudWebSession {
  /** Full Cookie header value (must contain login_qwencloud_ticket). */
  cookie: string;
  userAgent?: string;
  /** Baxia clearance captured at login time; fallback when live harvesting fails. */
  bxUa?: string;
  bxUmidToken?: string;
  /**
   * Tenant id of the account's current workspace ("business space") — sent as
   * `switchAgent` in every console RPC. Account-specific; the login capture
   * reads it from the /try-ai page's localStorage.
   */
  switchAgent?: number;
  email?: string;
}

/**
 * Parses a QwenCloud web session from a JSON blob (`{"cookie":…}` as written
 * by the login capture) or a raw pasted string: a bare cookie, a `cookie=…`
 * prefixed value, or ExtremeRouter-style `cookie=…; bx-ua=…; bx-umidtoken=…`.
 */
export function parseQwencloudWebSession(raw: string): QwencloudWebSession {
  const str = String(raw ?? '').trim();

  if (str.startsWith('{')) {
    try {
      const parsed = JSON.parse(str) as Record<string, unknown>;
      const cookie = firstString(parsed.cookie, parsed.session, parsed.sessionCookie, parsed.token);
      if (cookie) {
        return {
          cookie,
          userAgent: firstString(parsed.userAgent, parsed['user-agent']),
          bxUa: firstString(parsed.bxUa, parsed['bx-ua']),
          bxUmidToken: firstString(parsed.bxUmidToken, parsed['bx-umidtoken']),
          switchAgent: firstSwitchAgent(parsed.switchAgent, parsed.tenantId),
          email: firstString(parsed.email)
        };
      }
    } catch {
      // Fall through to raw-string parsing.
    }
  }

  let cookie = str;
  let bxUa = '';
  let bxUmidToken = '';

  const uaMatch = str.match(/bx-ua=([^\s;]+)/);
  if (uaMatch) {
    bxUa = uaMatch[1];
    cookie = cookie.replace(/bx-ua=[^\s;]+;?\s*/g, '');
  }
  const umidMatch = str.match(/bx-umidtoken=([^\s;]+)/);
  if (umidMatch) {
    bxUmidToken = umidMatch[1];
    cookie = cookie.replace(/bx-umidtoken=[^\s;]+;?\s*/g, '');
  }

  if (cookie.toLowerCase().startsWith('cookie:')) {
    cookie = cookie.slice(7).trim();
  }
  cookie = cookie.replace(/^cookie=/i, '').trim();

  return { cookie, ...(bxUa ? { bxUa } : {}), ...(bxUmidToken ? { bxUmidToken } : {}) };
}

/** The qwencloud.com login cookie no longer authenticates. */
export class QwencloudWebSessionExpiredError extends Error {
  constructor(detail = '') {
    super(
      `The qwencloud.com web session has expired${detail ? `: ${detail}` : ''}. ` +
        'Run npm run auth:qwencloud-web to sign in again (see docs/QWENCLOUD-WEB-GUIDE.md).'
    );
    this.name = 'QwencloudWebSessionExpiredError';
  }
}

/** qwencloud.com's Baxia WAF rejected the console-gateway handshake. */
export class QwencloudWebRiskControlError extends Error {
  constructor(detail: string) {
    super(
      `qwencloud.com risk control (Baxia WAF) blocked the request${detail ? `: ${detail}` : ''}. ` +
        'The gateway refreshes anti-bot clearance and retries once; if this persists, ' +
        'wait a few minutes or rerun npm run auth:qwencloud-web.'
    );
    this.name = 'QwencloudWebRiskControlError';
  }
}

/** The console gateway rejected our workspace identity (missing or stale switchAgent). */
export class QwencloudWebWorkspaceError extends Error {
  constructor(detail = '') {
    super(
      `qwencloud.com rejected the console handshake: workspace not authorized` +
        `${detail ? ` (${detail})` : ''}. The captured workspace id is missing or stale — ` +
        'rerun npm run auth:qwencloud-web (see docs/QWENCLOUD-WEB-GUIDE.md).'
    );
    this.name = 'QwencloudWebWorkspaceError';
  }
}

/** The stream answered with the platform's error envelope instead of a turn. */
export class QwencloudWebUpstreamError extends Error {
  constructor(detail: string) {
    super(
      `QwenCloud web chat failed upstream${detail ? `: ${detail}` : ''}. ` +
        'The model may be broken or unavailable on the /try-ai playground — try another model ' +
        'or the qwencloud API provider.'
    );
    this.name = 'QwencloudWebUpstreamError';
  }
}

/** The stream endpoint rejected our access token; refresh once before blaming the cookie. */
class QwencloudWebAccessTokenRejectedError extends Error {
  constructor() {
    super('qwencloud.com rejected the console access token');
    this.name = 'QwencloudWebAccessTokenRejectedError';
  }
}

/** The access-token RPC failed (WAF or stale clearance); retried with fresh Baxia tokens. */
class QwencloudWebTokenRequestFailedError extends Error {
  constructor(detail: string) {
    super(detail);
    this.name = 'QwencloudWebTokenRequestFailedError';
  }
}

interface QwencloudAccumulated {
  content: string;
  reasoning: string;
  isDone: boolean;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
  };
}

export class QwencloudWebProvider implements ProviderAdapter {
  readonly id = QWENCLOUD_WEB_PROVIDER_ID;
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly baxiaTokenSource?: QwenBaxiaTokenSource;
  private readonly now: () => number;
  private readonly thinkingEnabled: boolean;
  private accessToken?: { token: string; at: number };

  constructor(options: QwencloudWebProviderOptions = {}) {
    this.baseUrl = (options.baseUrl ?? QWENCLOUD_WEB_DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.fetchFn = options.fetch ?? fetch;
    this.baxiaTokenSource = options.baxiaTokenSource;
    this.now = options.now ?? Date.now;
    this.thinkingEnabled = options.thinkingEnabled ?? true;
  }

  async chatCompletion(request: ProviderChatCompletionRequest): Promise<ProviderTextResult> {
    let content = '';
    let id = `chatcmpl_${crypto.randomUUID()}`;
    let usage: { inputTokens?: number; outputTokens?: number } | undefined;

    for await (const event of this.streamChatCompletion(request)) {
      if (event.type !== 'chat.completion.chunk') {
        continue;
      }

      const chunk = event.data as {
        id?: string;
        choices?: Array<{ delta?: { content?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };

      if (chunk.id) {
        id = chunk.id;
      }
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
    const credential = assertQwencloudWebCredential(request.credential);
    const session = parseQwencloudWebSession(credential.value);

    if (!session.cookie) {
      throw new QwencloudWebSessionExpiredError('the stored session has no cookie');
    }

    yield* this.runPredictWithRetry(request, session);
  }

  /**
   * One honest retry: an access token rejected mid-flight or a stale Baxia
   * clearance usually recovers with a forced refresh. A cookie that the user
   * info endpoint itself rejects is reported immediately — retrying cannot
   * bring a dead login back.
   */
  private async *runPredictWithRetry(
    request: ProviderChatCompletionRequest,
    session: QwencloudWebSession
  ): AsyncIterable<ProviderStreamEvent> {
    let lastError: unknown;

    for (let attempt = 0; attempt < 2; attempt++) {
      const force = attempt > 0;
      try {
        const accessToken = await this.resolveAccessToken(session, force);
        yield* this.consumePredict(request, session, accessToken);
        return;
      } catch (error) {
        lastError = error;
        this.accessToken = undefined;

        if (attempt === 0) {
          const recoverable =
            error instanceof QwencloudWebAccessTokenRejectedError ||
            error instanceof QwencloudWebTokenRequestFailedError;
          if (recoverable) {
            continue;
          }
        } else if (error instanceof QwencloudWebTokenRequestFailedError) {
          // A second token-request failure means the freshly re-harvested
          // Baxia clearance was rejected too: risk control, not a dead login.
          throw new QwencloudWebRiskControlError(error.message);
        } else if (error instanceof QwencloudWebAccessTokenRejectedError) {
          throw new QwencloudWebSessionExpiredError('the stream endpoint rejected a fresh access token');
        }

        throw error;
      }
    }

    throw lastError;
  }

  /** Step 1: the login cookie's per-request sec token from the console user info endpoint. */
  private async getSecToken(session: QwencloudWebSession): Promise<string> {
    const response = await this.fetchFn(USER_INFO_URL, {
      headers: {
        cookie: session.cookie,
        'user-agent': session.userAgent ?? DEFAULT_USER_AGENT
      }
    });

    if (response.status === 401 || response.status === 403) {
      throw new QwencloudWebSessionExpiredError(`user info answered ${response.status}`);
    }

    if (!response.ok) {
      throw new Error(`QwenCloud user info failed (${response.status}): ${await response.text()}`);
    }

    const data = (await response.json().catch(() => null)) as {
      data?: { secToken?: unknown };
      secToken?: unknown;
    } | null;
    const secToken = data?.data?.secToken ?? data?.secToken;

    if (typeof secToken !== 'string' || !secToken) {
      throw new QwencloudWebSessionExpiredError('user info returned no sec token');
    }

    return secToken;
  }

  private async resolveAccessToken(session: QwencloudWebSession, force: boolean): Promise<string> {
    if (!force && this.accessToken && this.now() - this.accessToken.at < ACCESS_TOKEN_TTL_MS) {
      return this.accessToken.token;
    }

    const secToken = await this.getSecToken(session);
    const baxia = await this.resolveBaxia(session, force);
    const token = await this.requestAccessToken(session, secToken, baxia);

    if (!token) {
      throw new QwencloudWebTokenRequestFailedError(
        'the console gateway returned no access token (anti-bot clearance may be missing or stale)'
      );
    }

    this.accessToken = { token, at: this.now() };
    return token;
  }

  private async resolveBaxia(
    session: QwencloudWebSession,
    force: boolean
  ): Promise<{ bxUa: string; bxUmidToken: string } | undefined> {
    if (this.baxiaTokenSource) {
      try {
        return await this.baxiaTokenSource.getTokens({ force });
      } catch {
        // Fall through to the login-captured clearance.
      }
    }

    if (session.bxUa && session.bxUmidToken) {
      return { bxUa: session.bxUa, bxUmidToken: session.bxUmidToken };
    }

    return undefined;
  }

  /** Step 2: the zelda console-gateway handshake that mints the SSE access token. */
  private async requestAccessToken(
    session: QwencloudWebSession,
    secToken: string,
    baxia: { bxUa: string; bxUmidToken: string } | undefined
  ): Promise<string | null> {
    const params = JSON.stringify({
      Api: GENERATE_ACCESS_TOKEN_API,
      Data: {
        accessTokenRequest: {
          source: '',
          scene: 'qianwen_ai'
        },
        cornerstoneParam: createCornerstoneParam(session, new URL(this.baseUrl).host)
      },
      V: '1.0'
    });

    const response = await this.fetchFn(
      `${TOKEN_API_URL}?product=sfm_bailian&action=IntlBroadScopeAspnGateway&api=${GENERATE_ACCESS_TOKEN_API}`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          cookie: session.cookie,
          'user-agent': session.userAgent ?? DEFAULT_USER_AGENT,
          origin: this.baseUrl,
          referer: `${this.baseUrl}/`,
          accept: 'application/json, text/plain, */*',
          ...(baxia ? { 'bx-ua': baxia.bxUa, 'bx-umidtoken': baxia.bxUmidToken } : {})
        },
        body: new URLSearchParams({
          product: 'sfm_bailian',
          action: 'IntlBroadScopeAspnGateway',
          sec_token: secToken,
          region: 'ap-southeast-1',
          params
        }).toString()
      }
    );

    if (!response.ok) {
      throw new QwencloudWebTokenRequestFailedError(
        `token endpoint answered ${response.status}: ${(await response.text()).slice(0, 200)}`
      );
    }

    const data = (await response.json().catch(() => null)) as {
      data?: {
        success?: boolean;
        errorCode?: unknown;
        errorMsg?: unknown;
        DataV2?: { data?: { data?: { accessToken?: unknown } } };
      };
    } | null;
    const envelope = data?.data;

    if (envelope && envelope.success === false) {
      const errorCode = typeof envelope.errorCode === 'string' ? envelope.errorCode : '';
      if (errorCode.includes('NotAuthorised')) {
        // A workspace rejection never recovers on retry — the identity in the
        // request (switchAgent) is wrong for this account.
        throw new QwencloudWebWorkspaceError(errorCode);
      }
      throw new QwencloudWebTokenRequestFailedError(
        `console gateway answered ${errorCode || 'success=false'}: ${String(envelope.errorMsg ?? '').slice(0, 120)}`
      );
    }

    const token = envelope?.DataV2?.data?.data?.accessToken;
    return typeof token === 'string' && token ? token : null;
  }

  /** Step 3: the predict RPC over the SSE gateway, translated to chat.completion.chunk events. */
  private async *consumePredict(
    request: ProviderChatCompletionRequest,
    session: QwencloudWebSession,
    accessToken: string
  ): AsyncIterable<ProviderStreamEvent> {
    const messageId = crypto.randomUUID();
    const predictRequest = {
      modelId: request.providerModel,
      sessionId: crypto.randomUUID().replace(/-/g, ''),
      tabCode: crypto.randomUUID().replace(/-/g, ''),
      contentList: [{ type: 'text', content: flattenQwencloudMessages(request.messages) }],
      predictConfig: {
        chatType: 't2t',
        modelParam: {
          top_p: 0.8,
          enable_thinking: this.thinkingEnabled,
          temperature: request.temperature ?? 0.7,
          result_format: 'message',
          thinking_budget: 4000,
          enable_search: false
        }
      },
      reGenerate: false,
      chatLogCode: messageId,
      modelTypeIds: ['Reasoning', 'TG', 'VU'],
      isAiCenterRequest: false
    };

    const innerJson = JSON.stringify({
      Api: PREDICT_API,
      Data: { predictRequest },
      cornerstoneParam: createCornerstoneParam(session, new URL(this.baseUrl).host),
      V: '1.0'
    });

    const response = await this.fetchFn(`${CHAT_STREAM_BASE_URL}/${encodeURIComponent(accessToken)}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'text/event-stream',
        cookie: session.cookie,
        'user-agent': session.userAgent ?? DEFAULT_USER_AGENT,
        origin: this.baseUrl,
        referer: `${this.baseUrl}/`
      },
      body: JSON.stringify({ messageId, data: [{ type: 'JSON_TEXT', value: innerJson }] })
    });

    if (response.status === 401 || response.status === 403) {
      throw new QwencloudWebAccessTokenRejectedError();
    }

    if (!response.ok) {
      const errorText = await response.text();
      // Expired access tokens also surface as 400 MESSAGE_INVALID (probed
      // live: a bogus token gets the same answer), so treat it as a token
      // rejection — refresh once before blaming the session.
      if (response.status === 400 && errorText.includes('MESSAGE_INVALID')) {
        throw new QwencloudWebAccessTokenRejectedError();
      }
      throw new Error(`QwenCloud web chat failed (${response.status}): ${errorText.slice(0, 300)}`);
    }

    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType.includes('text/event-stream')) {
      const text = await response.text();
      if (isQwencloudPunishBody(text)) {
        throw new QwencloudWebRiskControlError('the stream endpoint returned a challenge instead of SSE');
      }
      throw new Error(`QwenCloud web chat failed (${response.status}): ${text.slice(0, 300)}`);
    }

    yield* this.parseQwencloudWebSse(response, request.providerModel);
  }

  private async *parseQwencloudWebSse(
    response: Response,
    model: string
  ): AsyncIterable<ProviderStreamEvent> {
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    const created = Math.floor(this.now() / 1000);
    const responseId = `chatcmpl-${crypto.randomUUID()}`;
    const baseChunk = { id: responseId, object: 'chat.completion.chunk', created, model };

    let buffer = '';
    let lastContent = '';
    let lastReasoning = '';
    let sentRole = false;
    let finished = false;
    let lastUsage: QwencloudAccumulated['usage'];

    const chunk = (delta: Record<string, unknown>, finishReason: string | null = null, usage?: unknown) => ({
      type: 'chat.completion.chunk' as const,
      data: {
        ...baseChunk,
        choices: [{ index: 0, delta, finish_reason: finishReason }],
        ...(usage !== undefined ? { usage } : {})
      }
    });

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
        if (!payload || payload === '[DONE]') {
          continue;
        }

        let inner: unknown;
        try {
          const outer = JSON.parse(payload) as { data?: Array<{ value?: unknown }> };
          const innerRaw = outer?.data?.[0]?.value;
          if (typeof innerRaw !== 'string' || !innerRaw) {
            continue;
          }
          inner = JSON.parse(innerRaw);
        } catch {
          continue;
        }

        // The platform reports failures inside the stream as a single event
        // with success=false (e.g. a broken model route: "模型调用出错"),
        // which must surface as an error, never as an empty answer.
        const streamError = describeQwencloudStreamError(inner);
        if (streamError) {
          throw new QwencloudWebUpstreamError(streamError);
        }

        const { content, reasoning, isDone, usage } = extractQwencloudAccumulated(inner);
        if (usage) {
          lastUsage = usage;
        }

        if (!sentRole && (reasoning || content)) {
          sentRole = true;
          yield chunk({ role: 'assistant', content: '' });
        }

        if (reasoning.length > lastReasoning.length) {
          yield chunk({ reasoning_content: reasoning.slice(lastReasoning.length) });
          lastReasoning = reasoning;
        }
        if (content.length > lastContent.length) {
          yield chunk({ content: content.slice(lastContent.length) });
          lastContent = content;
        }

        if (isDone && !finished) {
          finished = true;
          yield chunk({}, 'stop', toOpenAiUsage(lastUsage));
        }
      }
    }

    if (!finished) {
      // Stream ended without a FINISHED status; close politely with what we have.
      yield chunk({}, 'stop', toOpenAiUsage(lastUsage));
    }
  }
}

function toOpenAiUsage(usage: QwencloudAccumulated['usage']): { prompt_tokens?: number; completion_tokens?: number } | undefined {
  if (!usage) {
    return undefined;
  }
  return {
    prompt_tokens: usage.inputTokens,
    completion_tokens: usage.outputTokens
  };
}

/**
 * qwencloud.com's SSE events carry the whole answer so far in each payload
 * (accumulated, not delta). The inner JSON's `data.messageList[]` holds one
 * assistant message whose `contentList` is addressed by `{jsonPath, content}`
 * patches: `/contentList/<i>/type` names the segment ("DeepThink" = reasoning,
 * "Text" = answer), `/contentList/<i>/content` carries its accumulated text
 * (reasoning lives at index 0, the answer at index 1 — verified live), and
 * `/contentList/<i>/status` is per-segment. The turn ends when the message's
 * own `status` becomes FINISHED/COMPLETE.
 */
export function extractQwencloudAccumulated(inner: unknown): QwencloudAccumulated {
  const data = (inner as { data?: { messageList?: unknown[] } } | null)?.data;
  const messages = Array.isArray(data?.messageList)
    ? (data.messageList as Array<Record<string, unknown>>)
    : [];

  let content = '';
  let reasoning = '';
  let isDone = false;
  let usage: QwencloudAccumulated['usage'];

  for (const message of messages) {
    if (message?.status === 'FINISHED' || message?.status === 'COMPLETE') {
      isDone = true;
    }

    const messageUsage = message?.usage as { input_tokens?: unknown; output_tokens?: unknown } | undefined;
    if (messageUsage && (typeof messageUsage.input_tokens === 'number' || typeof messageUsage.output_tokens === 'number')) {
      usage = {
        inputTokens: typeof messageUsage.input_tokens === 'number' ? messageUsage.input_tokens : undefined,
        outputTokens: typeof messageUsage.output_tokens === 'number' ? messageUsage.output_tokens : undefined
      };
    }

    const parts = Array.isArray(message?.contentList)
      ? (message.contentList as Array<Record<string, unknown>>)
      : [];

    const types = new Map<number, string>();
    const contents = new Map<number, string>();
    for (const part of parts) {
      const match = /^\/contentList\/(\d+)\/(type|content|status)$/.exec(String(part?.jsonPath ?? ''));
      if (!match) {
        continue;
      }
      const value = typeof part.content === 'string' ? part.content : '';
      if (match[2] === 'type') {
        types.set(Number(match[1]), value);
      } else if (match[2] === 'content') {
        contents.set(Number(match[1]), value);
      }
      // Per-segment status (e.g. thinking finished) never ends the turn.
    }

    for (const [index, text] of contents) {
      if (types.get(index) === 'DeepThink') {
        reasoning = text;
      } else {
        content = text;
      }
    }
  }

  return { content, reasoning, isDone, ...(usage ? { usage } : {}) };
}

/**
 * The predict RPC takes a single text content, like the /try-ai composer; the
 * whole conversation is flattened into it with role prefixes.
 */
export function flattenQwencloudMessages(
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
    .join('\n');
}

function assertQwencloudWebCredential(credential: ProviderCredential | undefined): ProviderCredential {
  if (credential?.type === 'api-key' && credential.value) {
    return credential;
  }

  throw new ProviderCredentialMissingError(
    'QwenCloud web credentials are missing. Set QWENCLOUD_WEB_SESSION to the qwencloud.com session ' +
      'captured by npm run auth:qwencloud-web (see docs/QWENCLOUD-WEB-GUIDE.md) before using this provider.'
  );
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.length > 0) {
      return value;
    }
  }
  return undefined;
}

/**
 * Normal stream events carry success=true with the turn inside data; an error
 * envelope answers success=false with a message instead (observed live:
 * code 10042000 BenchmarkPlatform.AlgoError.InvokeError, "模型调用出错",
 * details holding the underlying model error).
 */
function describeQwencloudStreamError(inner: unknown): string | undefined {
  const envelope = inner as
    | {
        success?: unknown;
        codeEnum?: unknown;
        code?: unknown;
        message?: unknown;
        messageDetails?: unknown;
        data?: { messageList?: unknown[] };
      }
    | null;

  if (!envelope || envelope.success !== false) {
    return undefined;
  }

  const parts = [
    typeof envelope.codeEnum === 'string' ? envelope.codeEnum : String(envelope.code ?? ''),
    typeof envelope.message === 'string' ? envelope.message : undefined
  ].filter((part): part is string => Boolean(part && part.length > 0));

  const details = Array.isArray(envelope.messageDetails)
    ? envelope.messageDetails.find((detail): detail is string => typeof detail === 'string')
    : undefined;
  if (details) {
    try {
      const parsed = JSON.parse(details) as { message?: unknown };
      if (typeof parsed.message === 'string' && parsed.message.length > 0) {
        parts.push(parsed.message);
      }
    } catch {
      parts.push(details.slice(0, 120));
    }
  }

  return parts.length > 0 ? parts.join(' — ') : 'upstream error envelope';
}

function firstSwitchAgent(...values: unknown[]): number | undefined {
  for (const value of values) {
    const parsed = typeof value === 'number' ? value : Number(value);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return undefined;
}

/**
 * Console identity attached to every zelda RPC. `switchAgent` is the account's
 * workspace tenant id; without it the gateway answers
 * BailianGateway.Workspace.NotAuthorised, so it is captured at login.
 */
function createCornerstoneParam(session: QwencloudWebSession, domain: string): Record<string, unknown> {
  return {
    domain,
    consoleSite: 'QWENCLOUD',
    console: 'ONE_CONSOLE',
    xsp_lang: 'en-US',
    protocol: 'V2',
    productCode: 'p_efm',
    ...(session.switchAgent !== undefined ? { switchAgent: session.switchAgent } : {})
  };
}

function isQwencloudPunishBody(text: string): boolean {
  return text.includes('rgv587_flag') || text.includes('RGV587_ERROR') || text.includes('_____tmd_____');
}
