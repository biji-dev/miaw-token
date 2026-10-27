import { InvalidRequestError, ProviderCredentialMissingError } from './errors.js';
import { flattenChatMessagesForTextProviders } from './chat-content-parts.js';
import type {
  OpenAIImageData,
  OpenAIImagesResponse,
  ProviderAdapter,
  ProviderChatCompletionRequest,
  ProviderCredential,
  ProviderImageGenerationRequest,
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

/* ==========================================================================
 * Image generation — the /try-ai "Image Generation" scene (live capture
 * 2026-10-11, roadmap spec #11): a zelda async task + poll on the SAME
 * form-encoded console gateway the provider already uses for its
 * generateAccessToken handshake. NO cs-stream access token is involved.
 * ========================================================================== */

/** The single qwencloud-web image static's providerModel (the /try-ai image scene's default). */
export const QWENCLOUD_WEB_IMAGE_MODEL = 'qwen-image-3.0-pro';
/** createAsyncPredictTask's n is NATIVE 1-6 (capture-pinned buttonRadio). */
export const QWENCLOUD_WEB_IMAGE_MAX_N = 6;
/** OpenAI size → the scene's W*H value strings (asterisk separator, capture-pinned). */
export const QWENCLOUD_WEB_IMAGE_SIZES: Record<string, string> = {
  '2688x1536': '2688*1536',
  '2368x1728': '2368*1728',
  '2048x2048': '2048*2048',
  '1728x2368': '1728*2368',
  '1536x2688': '1536*2688'
};
/** Poll cadence + budget (capture: ~5 s cadence, textToImageMaxWaitTime 120 s). */
export const QWENCLOUD_WEB_IMAGE_POLL_INTERVAL_MS = 5000;
export const QWENCLOUD_WEB_IMAGE_TIMEOUT_MS = 120000;
/** First getAsyncPredictTask poll — the task is never instant live. */
const IMAGE_FIRST_POLL_DELAY_MS = 3000;

const IMAGE_SESSION_API = 'zeldaEasy.bmp.agentSessionRpcService.createApi';
const IMAGE_SESSION_TAB_API = 'zeldaEasy.bmp.agentSessionTabRpcService.create';
const IMAGE_CREATE_ASYNC_TASK_API = 'zeldaEasy.bmp.modelPredictRpcService.createAsyncPredictTask';
const IMAGE_GET_ASYNC_TASK_API = 'zeldaEasy.bmp.modelPredictRpcService.getAsyncPredictTask';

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
   * Image generation on the /try-ai "Image Generation" scene (captured live
   * 2026-10-11, roadmap spec #11): a zelda async task + poll on the SAME
   * form-encoded console gateway the chat path uses for its
   * generateAccessToken handshake (cs-data.qwencloud.com/data/api.json) — NO
   * cs-stream access token is needed. Flow: agentSessionRpcService.createApi
   * → agentSessionTabRpcService.create → modelPredictRpcService.
   * createAsyncPredictTask (chatType stays "t2t" — image-ness rides
   * modelTypeIds:["IG"] + the image model id) → getAsyncPredictTask polled
   * every QWENCLOUD_WEB_IMAGE_POLL_INTERVAL_MS (first poll ~3 s) until
   * SUCCEEDED/FAILED or the 120 s textToImageMaxWaitTime budget. The final
   * responseCard embeds the upstream DashScope envelope in
   * debugInfo.response (a JSON string — double-parsed); every
   * {type:"image"} entry's URL rides the PUBLIC dashscope oss-accelerate
   * host (plain node fetch 200, 24 h signed), so BOTH response formats are
   * real — the console's STS mirror 403s and is never used. n is the
   * scene's NATIVE 1-6; size maps W×H to the exact asterisk grids (or
   * 'auto'); quality and output_format have no upstream knob and are
   * refused honestly.
   */
  async imageGeneration(request: ProviderImageGenerationRequest): Promise<OpenAIImagesResponse> {
    // Session parse exactly like the chat path.
    const credential = assertQwencloudWebCredential(request.credential);
    const session = parseQwencloudWebSession(credential.value);

    if (!session.cookie) {
      throw new QwencloudWebSessionExpiredError('the stored session has no cookie');
    }

    // The aggregator's prefix fallback resolves any qwencloud-web/<id> to
    // this provider, so an un-curated id must die here — silently generating
    // on a bogus id would alias the model (the gemini-web precedent).
    if (request.providerModel !== QWENCLOUD_WEB_IMAGE_MODEL) {
      throw new InvalidRequestError(
        `Unknown model "${request.providerModel}" for QwenCloud web image generation — the only ` +
          'image model is qwencloud-web/qwen-image-3.0-pro (the /try-ai image scene\'s default; ' +
          'the fleet also exposes qwen-image-2.0 / wan2.6-t2i / qwen-image-edit, none curated) — ' +
          'see docs/QWENCLOUD-WEB-GUIDE.md.'
      );
    }

    // quality: ANY value is refused — the scene exposes no quality knob.
    if (request.quality !== undefined) {
      throw new InvalidRequestError(
        `Invalid quality "${request.quality}" for QwenCloud web image generation — upstream has ` +
          'no quality knob — see docs/QWENCLOUD-WEB-GUIDE.md.'
      );
    }

    // size: maps to the scene's exact W*H grids; omitted → 'auto' (the
    // capture-pinned default, upstream-chosen resolution).
    let sizeValue = 'auto';
    if (request.size !== undefined) {
      const mapped = QWENCLOUD_WEB_IMAGE_SIZES[request.size];
      if (typeof mapped !== 'string') {
        throw new InvalidRequestError(
          `Invalid size "${request.size}" for QwenCloud web image generation — mappable sizes are ` +
            `${Object.keys(QWENCLOUD_WEB_IMAGE_SIZES).join(', ')}, or omit size for "auto" ` +
            '(the upstream default; resolution is upstream-chosen) — see docs/QWENCLOUD-WEB-GUIDE.md.'
        );
      }
      sizeValue = mapped;
    }

    // n is the scene's NATIVE 1-6 (capture-pinned buttonRadio).
    const count = request.n ?? 1;
    if (!Number.isInteger(count) || count < 1 || count > QWENCLOUD_WEB_IMAGE_MAX_N) {
      throw new InvalidRequestError(
        `Invalid n ${request.n} for QwenCloud web image generation — n is the async predict ` +
          `task's native count (1-${QWENCLOUD_WEB_IMAGE_MAX_N}) — see docs/QWENCLOUD-WEB-GUIDE.md.`
      );
    }

    // response_format "url" is REAL here (the dashscope oss-accelerate URL
    // is publicly fetchable). output_format is refused: upstream always
    // serves PNG and there is no re-encode lane.
    if (request.outputFormat !== undefined) {
      throw new InvalidRequestError(
        `Invalid output_format "${request.outputFormat}" for QwenCloud web image generation — ` +
          'upstream always serves PNG and there is no re-encode lane — see ' +
          'docs/QWENCLOUD-WEB-GUIDE.md.'
      );
    }

    const secToken = await this.getSecToken(session);
    const baxia = await this.resolveBaxia(session, false);

    // Step 1: the image session.
    const sessionPayload = (await this.consoleRpc(
      IMAGE_SESSION_API,
      { session: { bizId: '', label: request.prompt, bizType: 'TextGeneration' } },
      session,
      secToken,
      baxia
    )) as { sessionId?: unknown } | null;
    const sessionId = sessionPayload?.sessionId;
    if (typeof sessionId !== 'string' || !sessionId) {
      throw new QwencloudWebUpstreamError('the console gateway returned no image session id');
    }

    // Step 2: the session's image tab.
    const tabPayload = (await this.consoleRpc(
      IMAGE_SESSION_TAB_API,
      { sessionTabDTO: { sessionId, modelId: QWENCLOUD_WEB_IMAGE_MODEL } },
      session,
      secToken,
      baxia
    )) as { code?: unknown } | null;
    const tabCode = tabPayload?.code;
    if (typeof tabCode !== 'string' || !tabCode) {
      throw new QwencloudWebUpstreamError('the console gateway returned no image tab code');
    }

    // Step 3: the async predict task (chatType stays "t2t"; image-ness rides
    // modelTypeIds:["IG"] + the image model id).
    const predictRequest = createQwencloudImagePredictRequest({
      prompt: request.prompt,
      sizeValue,
      n: count,
      sessionId,
      tabCode,
      chatLogCode: crypto.randomUUID()
    });

    const createPayload = (await this.consoleRpc(
      IMAGE_CREATE_ASYNC_TASK_API,
      { predictRequest },
      session,
      secToken,
      baxia
    )) as { responseCard?: unknown; msgId?: unknown } | null;
    const createCard = createPayload?.responseCard as
      | { taskId?: unknown; status?: unknown }
      | undefined;
    const msgId = createPayload?.msgId;
    const taskId = createCard?.taskId;
    if (typeof msgId !== 'string' || !msgId || typeof taskId !== 'string' || !taskId) {
      throw new QwencloudWebUpstreamError('the console gateway returned no image task id');
    }

    // Step 4: poll getAsyncPredictTask — first poll after ~3 s, then every
    // POLL_INTERVAL_MS, until SUCCEEDED/FAILED or the timeout budget elapses.
    const deadline = this.now() + QWENCLOUD_WEB_IMAGE_TIMEOUT_MS;
    await delay(IMAGE_FIRST_POLL_DELAY_MS);

    let finalCard: unknown;
    for (;;) {
      if (this.now() >= deadline) {
        throw new Error('qwencloud.com image task did not finish within 120 s');
      }

      const pollPayload = (await this.consoleRpc(
        IMAGE_GET_ASYNC_TASK_API,
        { predictRequest: { ...predictRequest, msgId, taskId } },
        session,
        secToken,
        baxia
      )) as { responseCard?: unknown } | null;
      const card = pollPayload?.responseCard as
        | { status?: unknown; errorMsg?: unknown; message?: unknown; msg?: unknown }
        | undefined;
      const status = typeof card?.status === 'string' ? card.status : undefined;

      if (status === 'SUCCEEDED') {
        finalCard = card;
        break;
      }
      if (status === 'FAILED') {
        const detail = [card?.errorMsg, card?.message, card?.msg].find(
          (value): value is string => typeof value === 'string' && value.length > 0
        );
        throw new QwencloudWebUpstreamError(`image task failed${detail ? `: ${detail}` : ''}`);
      }

      await delay(QWENCLOUD_WEB_IMAGE_POLL_INTERVAL_MS);
    }

    // Step 5: the SUCCEEDED responseCard's debugInfo.response JSON string is
    // the upstream DashScope envelope; every {type:"image"} entry in order.
    const { urls } = extractQwencloudImageUrls(finalCard);

    const data: OpenAIImageData[] = [];
    for (const url of urls) {
      data.push(
        request.responseFormat === 'url'
          ? { url }
          : { b64_json: await this.downloadImageBase64(url) }
      );
    }

    return { created: Math.floor(this.now() / 1000), data };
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

  /**
   * One zelda console-gateway RPC (form-encoded POST, the SAME transport
   * shape as requestAccessToken) — the image scene's createApi / tab create /
   * createAsyncPredictTask / getAsyncPredictTask all ride this. Returns the
   * unwrapped `.data.DataV2.data.data` payload — the RPC's own fields ride it
   * directly (sessionId / code / responseCard+msgId; capture-verified, same
   * flat shape as requestAccessToken's accessToken). Failure classification
   * mirrors requestAccessToken:
   * NotAuthorised is a workspace rejection (never recovers on retry), other
   * success-false envelopes split on login-expiry markers between the typed
   * session error and the generic upstream error.
   */
  private async consoleRpc(
    api: string,
    data: Record<string, unknown>,
    session: QwencloudWebSession,
    secToken: string,
    baxia?: { bxUa: string; bxUmidToken: string }
  ): Promise<unknown> {
    const params = JSON.stringify({
      Api: api,
      Data: {
        ...data,
        cornerstoneParam: createCornerstoneParam(session, new URL(this.baseUrl).host)
      },
      V: '1.0'
    });

    const response = await this.fetchFn(
      `${TOKEN_API_URL}?product=sfm_bailian&action=IntlBroadScopeAspnGateway&api=${api}`,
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
      throw new Error(
        `QwenCloud console gateway failed (${response.status}): ${(await response.text()).slice(0, 200)}`
      );
    }

    const parsed = (await response.json().catch(() => null)) as {
      data?: {
        success?: boolean;
        errorCode?: unknown;
        errorMsg?: unknown;
        DataV2?: { data?: { data?: unknown } };
      };
    } | null;
    const envelope = parsed?.data;

    if (envelope && envelope.success === false) {
      const errorCode = typeof envelope.errorCode === 'string' ? envelope.errorCode : '';
      if (errorCode.includes('NotAuthorised')) {
        // A workspace rejection never recovers on retry — the identity in
        // the request (switchAgent) is wrong for this account.
        throw new QwencloudWebWorkspaceError(errorCode);
      }
      const errorMsg = String(envelope.errorMsg ?? '');
      const detail = `${errorCode || 'success=false'}: ${errorMsg.slice(0, 120)}`;
      if (/login|ticket|unauthor|session|sign.?in/i.test(`${errorCode} ${errorMsg}`)) {
        // Login-expired shapes: the cookie no longer authenticates even
        // though the user-info sec-token call still passed.
        throw new QwencloudWebSessionExpiredError(detail);
      }
      throw new QwencloudWebUpstreamError(detail);
    }

    return envelope?.DataV2?.data?.data;
  }

  /**
   * The dashscope oss-accelerate URL is PUBLIC (24 h signed) — a plain fetch
   * with NO cookie header downloads the original PNG; the console's
   * bailian-bmp-intl-prod STS mirror 403s and is never used.
   */
  private async downloadImageBase64(url: string): Promise<string> {
    const response = await this.fetchFn(url);
    if (!response.ok) {
      throw new Error(
        `qwencloud.com image download failed (${response.status}): ${(await response.text()).slice(0, 200)}`
      );
    }
    return Buffer.from(await response.arrayBuffer()).toString('base64');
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
      contentList: [{ type: 'text', content: flattenQwencloudMessages(flattenChatMessagesForTextProviders(request.messages)) }],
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

/**
 * The capture-verbatim predictRequest for the image scene (2026-10-11):
 * `chatType` stays "t2t" — image-ness rides modelTypeIds:["IG"] plus the
 * image model id — with the scene's W*H size string, the native n, and
 * prompt_extend on (the scene's switch default).
 */
export function createQwencloudImagePredictRequest(input: {
  prompt: string;
  sizeValue: string;
  n: number;
  sessionId: string;
  tabCode: string;
  chatLogCode: string;
}): Record<string, unknown> {
  return {
    modelId: QWENCLOUD_WEB_IMAGE_MODEL,
    sessionId: input.sessionId,
    tabCode: input.tabCode,
    contentList: [{ type: 'text', content: input.prompt }],
    predictConfig: {
      modelParam: {
        size: input.sizeValue,
        n: input.n,
        prompt_extend: true
      },
      chatType: 't2t'
    },
    reGenerate: false,
    chatLogCode: input.chatLogCode,
    modelTypeIds: ['IG'],
    isAiCenterRequest: false,
    source: 'CHAT'
  };
}

/**
 * Walks the SUCCEEDED responseCard's `debugInfo.response` — a JSON STRING
 * (double-parsed) holding the upstream DashScope envelope — and collects
 * every `{type:"image"}` entry's `image` URL in order (n entries for n>1);
 * width/height come from `usage.output_width/output_height`. A missing or
 * unusable debugInfo is an honest failure — never fabricate a URL.
 */
export function extractQwencloudImageUrls(
  finalPollResponseCard: unknown
): { urls: string[]; width?: number; height?: number } {
  const card = finalPollResponseCard as
    | { debugInfo?: { response?: unknown } | undefined }
    | null
    | undefined;
  const rawResponse = card?.debugInfo?.response;

  if (typeof rawResponse !== 'string' || rawResponse.length === 0) {
    throw new Error('qwencloud.com image task finished without an image payload');
  }

  let envelope: {
    output?: {
      choices?: Array<{ message?: { content?: Array<{ type?: unknown; image?: unknown }> } }>;
    };
    usage?: { output_width?: unknown; output_height?: unknown };
  };
  try {
    envelope = JSON.parse(rawResponse);
  } catch {
    throw new Error('qwencloud.com image task finished without an image payload');
  }

  const content = envelope?.output?.choices?.[0]?.message?.content;
  const urls = Array.isArray(content)
    ? content
        .filter(
          (part): part is { type: 'image'; image: string } =>
            part?.type === 'image' && typeof part.image === 'string' && part.image.length > 0
        )
        .map((part) => part.image)
    : [];

  if (urls.length === 0) {
    throw new Error('qwencloud.com image task finished without an image payload');
  }

  const width =
    typeof envelope?.usage?.output_width === 'number' ? envelope.usage.output_width : undefined;
  const height =
    typeof envelope?.usage?.output_height === 'number' ? envelope.usage.output_height : undefined;

  return {
    urls,
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {})
  };
}

/** Poll sleep — deliberately fetch-independent so faked clocks stay in charge. */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
