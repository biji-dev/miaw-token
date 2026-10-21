import { createCipheriv, createHash, publicEncrypt, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ProviderCredentialMissingError } from './errors.js';
import { normalizeChatFinishReason, toProviderToolCalls } from './openai-chat-sse.js';
import type {
  ProviderAdapter,
  ProviderChatCompletionRequest,
  ProviderCredential,
  ProviderModelListRequest,
  ProviderStreamEvent,
  ProviderTextResult
} from './types.js';

export const QODER_WEB_PROVIDER_ID = 'qoder-web';
/**
 * The client-protocol gateway the Qoder IDE/CLI speak (COSY-signed, plan
 * credits) — the surface every qoder2api bridges. Global host per the
 * pi-provider-qoder reference; China would ride QODER_WEB_BASE_URL
 * (gateway.qoder.com.cn). Live-verified 2026-10-21: api3 serves the full
 * ladder (chat, model list) for a PAT-exchanged jobToken.
 */
export const QODER_WEB_DEFAULT_BASE_URL = 'https://api3.qoder.sh';
/** PAT → jobToken exchange host (Bearer, no COSY signing on this family). */
export const QODER_WEB_DEFAULT_OPENAPI_BASE_URL = 'https://openapi.qoder.sh';
export const QODER_WEB_CHAT_PATH =
  '/algo/api/v2/service/pro/sse/agent_chat_generation?FetchKeys=llm_model_result&AgentId=agent_common&Encode=1';
export const QODER_WEB_MODEL_LIST_PATH = '/algo/api/v2/model/list';
export const QODER_WEB_EXCHANGE_PATH = '/api/v1/jobToken/exchange';
export const QODER_WEB_REFRESH_PATH = '/api/v1/jobToken/refresh';
export const QODER_WEB_USERINFO_PATH = '/api/v1/userinfo';

/**
 * Curated wire keys (friendly ids live in models.ts; the dynamic /model/list
 * sync is allowlisted to these families). Live-verified 2026-10-21 against
 * api3.qoder.sh /model/list: `performance` and `qmodel_latest` are NOT in the
 * chat list (performance survives only under `inline`), `mmodel` is
 * MiniMax-M3.1-Flash, and is_reasoning matches each entry's live flag.
 */
export const QODER_WEB_CURATED_MODELS: Record<string, { displayName: string; reasoning: boolean }> = {
  auto: { displayName: 'Auto', reasoning: false },
  ultimate: { displayName: 'Ultimate', reasoning: true },
  efficient: { displayName: 'Efficient', reasoning: false },
  qmodel_38max: { displayName: 'Qwen3.8-Max', reasoning: true },
  qfmodel: { displayName: 'Qwen3.8-Flash', reasoning: true },
  qmodel: { displayName: 'Qwen3.7-Plus', reasoning: false },
  kmodel_latest: { displayName: 'Kimi-K3', reasoning: false },
  kmodel: { displayName: 'Kimi-K2.8-Preview', reasoning: false },
  gmodel: { displayName: 'GLM-5.3', reasoning: true },
  gfmodel: { displayName: 'GLM-5.3-Flash', reasoning: true },
  dmodel: { displayName: 'DeepSeek-V4-Pro', reasoning: true },
  dfmodel: { displayName: 'DeepSeek-Flash', reasoning: true },
  mmodel: { displayName: 'MiniMax-M3.1-Flash', reasoning: false }
};

/** Wire keys the dynamic model-list sync may surface — exactly the live chat list (2026-10-21). */
export const QODER_WEB_DYNAMIC_KEY_PATTERN =
  /^(auto|ultimate|efficient|qmodel_38max|qfmodel|qmodel|kmodel_latest|kmodel|gmodel|gfmodel|dmodel|dfmodel|mmodel)$/;

/** The gateway's pinned RSA public key (COSY AES-key transport). */
const QODER_RSA_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDA8iMH5c02LilrsERw9t6Pv5Nc
4k6Pz1EaDicBMpdpxKduSZu5OANqUq8er4GM95omAGIOPOh+Nx0spthYA2BqGz+l
6HRkPJ7S236FZz73In/KVuLnwI8JJ2CbuJap8kvheCCZpmAWpb/cPx/3Vr/J6I17
XcW+ML9FoCI6AOvOzwIDAQAB
-----END PUBLIC KEY-----`;

// COSY constants pinned from the reference (mirrors the official qodercli).
const COSY_IDE_VERSION = '1.0.0';
const COSY_CLIENT_TYPE = '5';
const COSY_DATA_POLICY = 'disagree';
const COSY_LOGIN_VERSION = 'v2';
const COSY_MACHINE_OS = 'x86_64_windows';
const COSY_MACHINE_TYPE_MAGIC = '5';
const QODER_CUSTOM_ALPHABET = '_doRTgHZBKcGVjlvpC,@aFSx#DPuNJme&i*MzLOEn)sUrthbf%Y^w.(kIQyXqWA!';
const QODER_STD_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const EXPIRY_SKEW_MS = 5 * 60 * 1000;

export class QoderWebSessionExpiredError extends Error {
  constructor(message = 'Qoder session expired. Re-mint the PAT at qoder.com/account/integrations and update QODER_WEB_PAT (see docs/QODER-WEB-GUIDE.md).') {
    super(message);
    this.name = 'QoderWebSessionExpiredError';
  }
}

type FetchLike = typeof fetch;

export interface QoderWebProviderOptions {
  /** Gateway base override (defaults to https://api3.qoder.sh). */
  baseUrl?: string;
  /** Token-exchange host override (defaults to https://openapi.qoder.sh). */
  openapiBaseUrl?: string;
  fetch?: FetchLike;
  now?: () => number;
  /** Stable machine id; defaults to ~/.qoder/.auth/machine_id when present, else a per-process UUID. */
  machineId?: string;
}

/** PAT→jobToken exchange result plus the identity COSY needs. */
interface QoderWebJobSession {
  jobToken: string;
  jobRefreshToken: string;
  expiresAt: number;
  userID: string;
  name: string;
  email: string;
}

interface QoderUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  [key: string]: unknown;
}

interface QoderSseChunk {
  choices?: Array<{
    delta?: { content?: unknown; reasoning_content?: unknown; tool_calls?: unknown };
    finish_reason?: string | null;
  }>;
  usage?: QoderUsage;
}

/**
 * Encode=1 body obfuscation: base64 → rotate thirds (tail+middle+head) →
 * custom alphabet with `=` rewritten to `$`.
 */
export function qoderWebEncodeBody(plaintext: string): string {
  const std = Buffer.from(plaintext).toString('base64');
  const n = std.length;
  const a = Math.floor(n / 3);
  const rearranged = std.slice(n - a) + std.slice(a, n - a) + std.slice(0, a);
  let out = '';
  for (let i = 0; i < n; i++) {
    const c = rearranged[i];
    if (c === '=') {
      out += '$';
    } else {
      const idx = QODER_STD_ALPHABET.indexOf(c);
      out += idx >= 0 ? QODER_CUSTOM_ALPHABET[idx] : c;
    }
  }
  return out;
}

function aesEncryptCbcBase64(plaintext: string, key: string): string {
  const cipher = createCipheriv('aes-128-cbc', Buffer.from(key), Buffer.from(key));
  return cipher.update(plaintext, 'utf8', 'base64') + cipher.final('base64');
}

function rsaEncryptBase64(data: string): string {
  const encrypted = publicEncrypt(
    { key: QODER_RSA_PUBLIC_KEY, padding: 1 },
    Buffer.from(data)
  );
  return encrypted.toString('base64');
}function computeSigPath(url: string): string {
  const parsed = new URL(url);
  const path = parsed.pathname;
  return path.startsWith('/algo') ? path.slice('/algo'.length) : path;
}

export interface QoderCosyIdentity {
  userID: string;
  name: string;
  email: string;
  machineId: string;
}

/**
 * The COSY header suite: random AES-128 key (self-IV) wraps the user info,
 * RSA transports the key, MD5 signs payload+key+timestamp+body+sigpath.
 */
export function buildQoderWebCosyHeaders(
  body: string | null,
  requestUrl: string,
  jobToken: string,
  identity: QoderCosyIdentity,
  now: () => number = Date.now
): Record<string, string> {
  const aesKey = randomUUID().replace(/-/g, '').slice(0, 16);
  const info = aesEncryptCbcBase64(
    JSON.stringify({
      uid: identity.userID,
      security_oauth_token: jobToken,
      name: identity.name,
      aid: '',
      email: identity.email
    }),
    aesKey
  );
  const cosyKey = rsaEncryptBase64(aesKey);

  const timestamp = Math.floor(now() / 1000).toString();
  const payload = {
    version: 'v1',
    requestId: randomUUID(),
    info,
    cosyVersion: COSY_IDE_VERSION,
    ideVersion: ''
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64');
  const bodyStr = body ?? '';
  const sigPath = computeSigPath(requestUrl);
  const sig = createHash('md5')
    .update(`${payloadB64}\n${cosyKey}\n${timestamp}\n${bodyStr}\n${sigPath}`)
    .digest('hex');
  const bodyHash = createHash('md5').update(bodyStr).digest('hex');

  return {
    Authorization: `Bearer COSY.${payloadB64}.${sig}`,
    'Cosy-Key': cosyKey,
    'Cosy-User': identity.userID,
    'Cosy-Date': timestamp,
    'Cosy-Version': COSY_IDE_VERSION,
    'Cosy-Machineid': identity.machineId,
    'Cosy-Machinetoken': identity.machineId,
    'Cosy-Machinetype': COSY_MACHINE_TYPE_MAGIC,
    'Cosy-Machineos': COSY_MACHINE_OS,
    'Cosy-Clienttype': COSY_CLIENT_TYPE,
    'Cosy-Clientip': '127.0.0.1',
    'Cosy-Bodyhash': bodyHash,
    'Cosy-Bodylength': Buffer.byteLength(bodyStr).toString(),
    'Cosy-Sigpath': sigPath,
    'Cosy-Data-Policy': COSY_DATA_POLICY,
    'Cosy-Organization-Id': '',
    'Cosy-Organization-Tags': '',
    'Login-Version': COSY_LOGIN_VERSION,
    'X-Request-Id': randomUUID()
  };
}

/** Auth-expired classification: 401, or 400/403 with code 105 "Login expired" (also rides inside HTTP 200 SSE). */
export function isQoderWebAuthExpired(status: number, body: string): boolean {
  if (status === 401) {
    return true;
  }
  if (status !== 400 && status !== 403) {
    return false;
  }
  if (/\b(?:ExpiredTokenError|InvalidTokenError|InvalidRefreshTokenError|TOKEN_EXPIRED?)\b/.test(body)) {
    return true;
  }
  try {
    const parsed = JSON.parse(body) as { code?: unknown; message?: unknown };
    return (
      (parsed.code === '105' || parsed.code === 105) &&
      typeof parsed.message === 'string' &&
      /^Login expired$/i.test(parsed.message.trim())
    );
  } catch {
    return false;
  }
}

function readDefaultMachineId(): string | undefined {
  const path = join(homedir(), '.qoder', '.auth', 'machine_id');
  if (!existsSync(path)) {
    return undefined;
  }
  try {
    const value = readFileSync(path, 'utf8').trim();
    return value || undefined;
  } catch {
    return undefined;
  }
}

export class QoderWebProvider implements ProviderAdapter {
  readonly id = QODER_WEB_PROVIDER_ID;
  // The gateway protocol carries OpenAI-shaped tools verbatim (reference
  // transform passes name/description/parameters through).
  readonly supportsTools = true;
  private readonly baseUrl: string;
  private readonly openapiBaseUrl: string;
  private readonly fetchFn: FetchLike;
  private readonly now: () => number;
  private readonly machineId: string;
  private session: QoderWebJobSession | undefined;
  private sessionRefresh: Promise<QoderWebJobSession> | undefined;

  constructor(options: QoderWebProviderOptions = {}) {
    this.baseUrl = (options.baseUrl ?? QODER_WEB_DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.openapiBaseUrl = (options.openapiBaseUrl ?? QODER_WEB_DEFAULT_OPENAPI_BASE_URL).replace(/\/+$/, '');
    this.fetchFn = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
    this.machineId = options.machineId ?? readDefaultMachineId() ?? randomUUID();
  }

  async chatCompletion(request: ProviderChatCompletionRequest): Promise<ProviderTextResult> {
    let content = '';
    let finishReason: ProviderTextResult['finishReason'];
    let usage: { inputTokens?: number; outputTokens?: number } | undefined;
    let model = request.providerModel;
    const toolFragments: unknown[] = [];

    for await (const event of this.streamChatCompletion(request)) {
      if (event.type !== 'chat.completion.chunk') {
        continue;
      }
      const data = event.data as {
        model?: string;
        choices?: Array<{ delta?: Record<string, unknown>; finish_reason?: string | null }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      if (data.model) {
        model = data.model;
      }
      if (data.usage) {
        usage = { inputTokens: data.usage.prompt_tokens, outputTokens: data.usage.completion_tokens };
      }
      const choice = data.choices?.[0];
      if (typeof choice?.delta?.content === 'string') {
        content += choice.delta.content;
      }
      if (Array.isArray(choice?.delta?.tool_calls)) {
        toolFragments.push(...(choice.delta.tool_calls as unknown[]));
      }
      const normalized = normalizeChatFinishReason(choice?.finish_reason);
      if (normalized !== undefined) {
        finishReason = normalized;
      }
    }

    const toolCalls = toProviderToolCalls(mergeToolCallDeltas(toolFragments));

    return {
      id: `chatcmpl-${randomUUID()}`,
      model,
      content,
      usage: usage ?? {},
      ...(toolCalls !== undefined ? { toolCalls } : {}),
      ...(finishReason !== undefined ? { finishReason } : {})
    };
  }

  async *streamChatCompletion(
    request: ProviderChatCompletionRequest
  ): AsyncIterable<ProviderStreamEvent> {
    const pat = assertQoderWebCredential(request.credential);
    yield* this.streamWithReauth(pat, request, false);
  }

  private async *streamWithReauth(
    pat: string,
    request: ProviderChatCompletionRequest,
    retried: boolean
  ): AsyncIterable<ProviderStreamEvent> {
    try {
      yield* this.streamAttempt(pat, request);
    } catch (error) {
      if (!retried && error instanceof QoderWebSessionExpiredError) {
        this.session = undefined;
        yield* this.streamWithReauth(pat, request, true);
        return;
      }
      throw error;
    }
  }

  private async *streamAttempt(
    pat: string,
    request: ProviderChatCompletionRequest
  ): AsyncIterable<ProviderStreamEvent> {
    const session = await this.ensureSession(pat);
    const wireKey = request.providerModel;
    const curated = QODER_WEB_CURATED_MODELS[wireKey];

    const system = typeof request.messages[0]?.content === 'string' &&
      request.messages[0]?.role === 'system'
      ? (request.messages[0].content as string)
      : '';
    const chatMessages = request.messages.filter((message) => message.role !== 'system');
    const lastUser = [...chatMessages].reverse().find((message) => message.role === 'user');
    const lastUserText =
      typeof lastUser?.content === 'string' ? lastUser.content : JSON.stringify(lastUser?.content ?? '');

    const requestId = randomUUID();
    const body = {
      request_id: requestId,
      request_set_id: requestId,
      chat_record_id: requestId,
      session_id: randomUUID(),
      stream: true,
      chat_task: 'FREE_INPUT',
      is_reply: true,
      is_retry: false,
      source: 1,
      version: '3',
      session_type: 'qodercli',
      agent_id: 'agent_common',
      task_id: 'common',
      code_language: '',
      chat_prompt: '',
      image_urls: null,
      aliyun_user_type: '',
      system,
      messages: chatMessages,
      tools: request.tools ?? [],
      parameters: {
        max_tokens: request.maxTokens ?? 32768
      },
      chat_context: {
        chatPrompt: '',
        imageUrls: null,
        extra: {
          context: [],
          modelConfig: { key: wireKey, is_reasoning: curated?.reasoning ?? false },
          originalContent: lastUserText
        },
        features: [],
        text: lastUserText
      },
      model_config: {
        key: wireKey,
        is_reasoning: curated?.reasoning ?? false,
        max_output_tokens: 32768,
        source: 'system'
      },
      business: {
        product: 'cli',
        version: '1.0.0',
        type: 'agent',
        stage: 'start',
        id: randomUUID(),
        name: lastUserText.slice(0, 30),
        begin_at: this.now()
      }
    };

    const encodedBody = qoderWebEncodeBody(JSON.stringify(body));
    const chatUrl = `${this.baseUrl}${QODER_WEB_CHAT_PATH}`;
    const headers = buildQoderWebCosyHeaders(
      encodedBody,
      chatUrl,
      session.jobToken,
      { userID: session.userID, name: session.name, email: session.email, machineId: this.machineId },
      this.now
    );

    const response = await this.fetchFn(chatUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Accept-Encoding': 'identity',
        'X-Model-Key': wireKey,
        'X-Model-Source': 'system',
        ...headers
      },
      body: encodedBody
    });

    if (!response.ok) {
      const text = await response.text();
      if (isQoderWebAuthExpired(response.status, text)) {
        throw new QoderWebSessionExpiredError(
          `Qoder gateway rejected the session (${response.status}): ${text.slice(0, 200)}`
        );
      }
      throw new Error(`Qoder web request failed (${response.status}): ${text}`);
    }

    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType.includes('text/event-stream')) {
      // Some gateway failures land as a 200 JSON body instead of SSE.
      throw new Error(`Qoder web stream failed (${response.status}): ${await response.text()}`);
    }

    yield* parseQoderWebSse(response, request.providerModel);
  }

  async listModels(request: ProviderModelListRequest): Promise<string[]> {
    if (!request.credential) {
      return [];
    }
    const pat = assertQoderWebCredential(request.credential);
    const session = await this.ensureSession(pat);
    const listUrl = `${this.baseUrl}${QODER_WEB_MODEL_LIST_PATH}?Encode=1`;
    const headers = buildQoderWebCosyHeaders(
      null,
      listUrl,
      session.jobToken,
      { userID: session.userID, name: session.name, email: session.email, machineId: this.machineId },
      this.now
    );
    const response = await this.fetchFn(listUrl, {
      method: 'GET',
      headers: { Accept: 'application/json', ...headers }
    });

    if (!response.ok) {
      throw new Error(`Qoder web model list failed (${response.status}): ${await response.text()}`);
    }

    const data = (await response.json()) as {
      chat?: Array<{ key?: unknown; enable?: unknown }>;
    };
    return (data.chat ?? [])
      .filter((entry) => entry.enable !== false)
      .map((entry) => entry.key)
      .filter((key): key is string => typeof key === 'string' && key.length > 0);
  }

  /**
   * PAT → jobToken exchange (+ userinfo for the COSY identity), cached with a
   * 5-minute expiry skew; a rejected JRT re-exchanges from the PAT once.
   */
  private async ensureSession(pat: string): Promise<QoderWebJobSession> {
    if (this.session && this.now() + EXPIRY_SKEW_MS < this.session.expiresAt) {
      return this.session;
    }

    this.sessionRefresh ??= this.refreshSession(pat).finally(() => {
      this.sessionRefresh = undefined;
    });
    return this.sessionRefresh;
  }

  private async refreshSession(pat: string): Promise<QoderWebJobSession> {
    try {
      if (this.session?.jobRefreshToken) {
        const refreshed = await this.postJobToken(
          QODER_WEB_REFRESH_PATH,
          { refresh_token: this.session.jobRefreshToken }
        );
        return await this.attachIdentity(pat, refreshed);
      }
    } catch (error) {
      if (!(error instanceof QoderWebSessionExpiredError)) {
        throw error;
      }
      // JRT rejected → fall through to a fresh PAT exchange.
    }
    const exchanged = await this.postJobToken(QODER_WEB_EXCHANGE_PATH, { personal_token: pat });
    return this.attachIdentity(pat, exchanged);
  }

  private async attachIdentity(
    pat: string,
    tokens: { jobToken: string; jobRefreshToken: string; expiresAt: number }
  ): Promise<QoderWebJobSession> {
    // userinfo (Bearer, no COSY) resolves the userID COSY requires — an
    // invented placeholder gets an opaque gateway 500, so fail honestly.
    const response = await this.fetchFn(`${this.openapiBaseUrl}${QODER_WEB_USERINFO_PATH}`, {
      headers: this.openapiHeaders(tokens.jobToken)
    });
    if (!response.ok) {
      const text = await response.text();
      if (isQoderWebAuthExpired(response.status, text)) {
        throw new QoderWebSessionExpiredError(
          `Qoder userinfo rejected the job token (${response.status}): ${text.slice(0, 200)}`
        );
      }
      throw new Error(`Qoder userinfo failed (${response.status}): ${text}`);
    }
    const info = (await response.json()) as { id?: unknown; name?: unknown; username?: unknown; email?: unknown };
    const userID = typeof info.id === 'string' ? info.id : '';
    if (!userID) {
      throw new Error('Qoder userinfo returned no user id — the PAT cannot sign COSY requests.');
    }

    this.session = {
      ...tokens,
      userID,
      name: typeof info.name === 'string' && info.name ? info.name : typeof info.username === 'string' ? info.username : 'Qoder User',
      email: typeof info.email === 'string' && info.email ? info.email : 'user@qoder.com'
    };
    return this.session;
  }

  private async postJobToken(
    path: string,
    body: Record<string, unknown>
  ): Promise<{ jobToken: string; jobRefreshToken: string; expiresAt: number }> {
    const response = await this.fetchFn(`${this.openapiBaseUrl}${path}`, {
      method: 'POST',
      headers: { ...this.openapiHeaders(''), 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    if (!response.ok) {
      const text = await response.text();
      if (isQoderWebAuthExpired(response.status, text)) {
        throw new QoderWebSessionExpiredError(
          `Qoder job-token ${path === QODER_WEB_EXCHANGE_PATH ? 'exchange' : 'refresh'} failed (${response.status}): ${text.slice(0, 200)}`
        );
      }
      throw new Error(
        `Qoder job-token ${path === QODER_WEB_EXCHANGE_PATH ? 'exchange' : 'refresh'} failed (${response.status}): ${text}`
      );
    }
    const data = (await response.json()) as {
      token?: unknown;
      refresh_token?: unknown;
      expires_at?: unknown;
      expires_in?: unknown;
    };
    if (typeof data.token !== 'string' || !data.token) {
      throw new Error(`Qoder job-token ${path} returned no token`);
    }
    let expiresAt = this.now() + 24 * 60 * 60 * 1000;
    if (typeof data.expires_at === 'string' && !Number.isNaN(Date.parse(data.expires_at))) {
      expiresAt = Date.parse(data.expires_at);
    } else if (typeof data.expires_in === 'number') {
      // expires_in is milliseconds on the observed OpenAPI responses.
      expiresAt = this.now() + data.expires_in;
    }
    return {
      jobToken: data.token,
      jobRefreshToken: typeof data.refresh_token === 'string' ? data.refresh_token : '',
      expiresAt
    };
  }

  private openapiHeaders(token: string): Record<string, string> {
    return {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      Accept: 'application/json',
      'Cosy-Version': '1.0.1',
      'Cosy-ClientType': COSY_CLIENT_TYPE
    };
  }
}

/**
 * Parses the gateway's double-enveloped SSE: each `data:` frame is
 * `{"statusCodeValue":200,"body":"<JSON string>"}` where the inner JSON is an
 * OpenAI-ish chunk (choices[].delta.reasoning_content/content/tool_calls,
 * usage snapshots). Non-200 statusCodeValue frames carry gateway errors
 * (auth-expiry arrives as 403/code 105 inside HTTP 200).
 */
export async function* parseQoderWebSse(
  response: Response,
  model: string
): AsyncIterable<ProviderStreamEvent> {
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  const created = Math.floor(Date.now() / 1000);
  const responseId = `chatcmpl-${randomUUID()}`;
  const baseChunk = { id: responseId, object: 'chat.completion.chunk', created, model };

  let buffer = '';
  let lastUsage: QoderUsage | undefined;
  let sentRole = false;
  let finishReason: 'stop' | 'length' | 'tool_calls' | 'content_filter' | null = null;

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
            completion_tokens: lastUsage.completion_tokens,
            total_tokens: lastUsage.total_tokens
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

      let envelope: { statusCodeValue?: number; body?: string };
      try {
        envelope = JSON.parse(payload) as { statusCodeValue?: number; body?: string };
      } catch {
        continue;
      }
      if (envelope.statusCodeValue !== undefined && envelope.statusCodeValue !== 200) {
        const body = envelope.body ?? '';
        if (isQoderWebAuthExpired(envelope.statusCodeValue, body)) {
          throw new QoderWebSessionExpiredError(
            `Qoder gateway in-band error (${envelope.statusCodeValue}): ${body.slice(0, 200)}`
          );
        }
        throw new Error(`Qoder gateway in-band error (${envelope.statusCodeValue}): ${body}`);
      }
      const innerStr = envelope.body;
      if (innerStr === '[DONE]') {
        yield closingChunk();
        return;
      }
      if (!innerStr) {
        continue;
      }

      let inner: QoderSseChunk;
      try {
        inner = JSON.parse(innerStr) as QoderSseChunk;
      } catch {
        continue;
      }

      if (inner.usage) {
        lastUsage = inner.usage;
      }

      const choice = inner.choices?.[0];
      const delta = choice?.delta;
      if (!delta && !choice?.finish_reason) {
        continue;
      }
      if (!sentRole) {
        sentRole = true;
        yield chunk({ role: 'assistant', content: '' });
      }
      if (typeof delta?.reasoning_content === 'string' && delta.reasoning_content.length > 0) {
        yield chunk({ reasoning_content: delta.reasoning_content });
      }
      if (typeof delta?.content === 'string' && delta.content.length > 0) {
        yield chunk({ content: delta.content });
      }
      // Tool-call fragments pass through VERBATIM like every chat adapter.
      if (delta?.tool_calls !== undefined) {
        yield chunk({ tool_calls: delta.tool_calls });
      }
      const normalized = normalizeChatFinishReason(choice?.finish_reason);
      if (normalized !== undefined) {
        finishReason = normalized;
      }
    }
  }

  yield closingChunk();
}

/** Accumulates streamed tool-call fragments into complete calls for the non-stream surface. */
function mergeToolCallDeltas(raw: unknown): unknown {
  if (!Array.isArray(raw)) {
    return raw;
  }
  const merged = new Map<number, { id?: string; type: 'function'; function: { name?: string; arguments: string } }>();
  for (const fragment of raw) {
    if (typeof fragment !== 'object' || fragment === null) {
      continue;
    }
    const { index, id, function: fn } = fragment as {
      index?: number;
      id?: string;
      function?: { name?: string; arguments?: string };
    };
    const key = typeof index === 'number' ? index : 0;
    const entry = merged.get(key) ?? { type: 'function' as const, function: { arguments: '' } };
    if (id) {
      entry.id = id;
    }
    if (fn?.name) {
      entry.function.name = fn.name;
    }
    if (typeof fn?.arguments === 'string') {
      entry.function.arguments += fn.arguments;
    }
    merged.set(key, entry);
  }
  return [...merged.values()];
}

function assertQoderWebCredential(credential: ProviderCredential | undefined): string {
  if (credential?.type === 'api-key' && credential.value) {
    return credential.value;
  }

  throw new ProviderCredentialMissingError(
    'Qoder web credentials are missing. Set QODER_WEB_PAT to a Personal Access Token ' +
      '(pt-…) from qoder.com/account/integrations before using this provider ' +
      '(see docs/QODER-WEB-GUIDE.md).'
  );
}
