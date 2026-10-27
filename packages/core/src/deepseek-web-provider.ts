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
import {
  createKeccakDeepseekPowSolver,
  encodeDeepseekPowResponse,
  type DeepseekPowAnswer,
  type DeepseekPowChallenge,
  type DeepseekPowSolver
} from './deepseek-web-pow.js';

export const DEEPSEEK_WEB_PROVIDER_ID = 'deepseek-web';
export const DEEPSEEK_WEB_DEFAULT_BASE_URL = 'https://chat.deepseek.com';

/** Mirrors the web client headers observed live (2026-10-04 capture). */
const DEEPSEEK_WEB_CLIENT_VERSION = '2.5.0';
const DEEPSEEK_WEB_BUNDLE_ID = 'com.deepseek.chat';
const DEEPSEEK_WEB_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36';
const COMPLETION_TARGET_PATH = '/api/v0/chat/completion';

/**
 * The web surface exposes a single `model_type` ("default") where thinking
 * is a request flag, so the two curated public models differ only by this
 * providerModel suffix; it is stripped before the request is sent.
 */
export const DEEPSEEK_WEB_THINKING_SUFFIX = ':thinking';

export interface DeepseekWebProviderOptions {
  baseUrl?: string;
  fetch?: typeof fetch;
  /** Defaults to the DeepSeekHashV1 port; swappable when the scheme rotates. */
  powSolver?: DeepseekPowSolver;
  now?: () => number;
  userAgent?: string;
  /** Stable per-install device id; a random UUID by default. */
  deviceId?: string;
}

/** The captured userToken was rejected — it must be re-captured by hand. */
export class DeepseekWebSessionExpiredError extends Error {
  constructor(detail?: string) {
    super(
      `The chat.deepseek.com web session has expired${detail ? `: ${detail}` : ''}. ` +
        'Run npm run auth:deepseek-web to sign in again (see docs/DEEPSEEK-WEB-GUIDE.md).'
    );
    this.name = 'DeepseekWebSessionExpiredError';
  }
}

/** The anti-bot layer (Baxia PoW / captcha / WAF) refused the request. */
export class DeepseekWebRiskControlError extends Error {
  constructor(detail?: string) {
    super(
      `chat.deepseek.com risk control blocked the request${detail ? `: ${detail}` : ''}. ` +
        'The gateway refreshes the proof-of-work and retries once; if this persists, ' +
        're-run npm run auth:deepseek-web or wait a few minutes (see docs/DEEPSEEK-WEB-GUIDE.md).'
    );
    this.name = 'DeepseekWebRiskControlError';
  }
}

interface DeepseekEnvelope {
  code?: number;
  msg?: string;
  data?: {
    biz_code?: number;
    biz_msg?: string;
    biz_data?: unknown;
  };
}

interface DeepseekFragment {
  type?: string;
  content?: string;
}

export class DeepseekWebProvider implements ProviderAdapter {
  readonly id = DEEPSEEK_WEB_PROVIDER_ID;
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly powSolver: DeepseekPowSolver;
  private readonly now: () => number;
  private readonly userAgent: string;
  private readonly deviceId: string;

  constructor(options: DeepseekWebProviderOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEEPSEEK_WEB_DEFAULT_BASE_URL).replace(/\/$/, '');
    this.fetchFn = options.fetch ?? fetch;
    this.powSolver = options.powSolver ?? createKeccakDeepseekPowSolver();
    this.now = options.now ?? Date.now;
    this.userAgent = options.userAgent ?? DEEPSEEK_WEB_USER_AGENT;
    this.deviceId = options.deviceId ?? crypto.randomUUID();
  }

  async chatCompletion(request: ProviderChatCompletionRequest): Promise<ProviderTextResult> {
    let content = '';
    let reasoning = '';
    let id = `chatcmpl-${crypto.randomUUID()}`;
    let usage: { inputTokens?: number; outputTokens?: number } | undefined;

    for await (const event of this.streamChatCompletion(request)) {
      if (event.type !== 'chat.completion.chunk') {
        continue;
      }

      const chunk = event.data as {
        id?: string;
        choices?: Array<{ delta?: { content?: string; reasoning_content?: string } }>;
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
      if (delta?.reasoning_content) {
        reasoning += delta.reasoning_content;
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
    const credential = assertDeepseekWebCredential(request.credential);

    // One honest retry: a PoW rejection usually means the challenge was
    // consumed or expired mid-flight; a fresh challenge recovers.
    for (let attempt = 0; ; attempt += 1) {
      const sessionId = await this.createChatSession(credential);
      try {
        const powAnswer = await this.fetchPowAnswer(credential);
        yield* this.consumeCompletion(request, credential, sessionId, powAnswer);
        void this.deleteChatSession(credential, sessionId);
        return;
      } catch (error) {
        void this.deleteChatSession(credential, sessionId).catch(() => {});
        if (error instanceof InvalidPowMarkerError && attempt === 0) {
          continue;
        }
        throw error;
      }
    }
  }

  async listModels(request: ProviderModelListRequest): Promise<string[]> {
    if (!request.credential) {
      return [];
    }
    // The web surface has no public model catalog; these are the two
    // request shapes the curated registry exposes (plain + thinking).
    return ['default', `default${DEEPSEEK_WEB_THINKING_SUFFIX}`];
  }

  private async createChatSession(credential: ProviderCredential): Promise<string> {
    const response = await this.fetchFn(`${this.baseUrl}/api/v0/chat_session/create`, {
      method: 'POST',
      headers: this.createHeaders(credential),
      body: '{}'
    });

    const payload = (await response.json().catch(() => undefined)) as
      | DeepseekEnvelope
      | undefined;
    classifyEnvelope(response.status, payload, 'chat session creation');

    const chatSession = (payload?.data?.biz_data as
      | { chat_session?: { id?: unknown } }
      | undefined)?.chat_session;
    const sessionId = chatSession?.id;
    if (typeof sessionId !== 'string' || sessionId.length === 0) {
      throw new Error('DeepSeek web chat session creation returned no session id');
    }
    return sessionId;
  }

  private async fetchPowAnswer(credential: ProviderCredential): Promise<DeepseekPowAnswer> {
    const response = await this.fetchFn(
      `${this.baseUrl}/api/v0/chat/create_pow_challenge`,
      {
        method: 'POST',
        headers: this.createHeaders(credential),
        body: JSON.stringify({ target_path: COMPLETION_TARGET_PATH })
      }
    );

    const payload = (await response.json().catch(() => undefined)) as
      | DeepseekEnvelope
      | undefined;
    classifyEnvelope(response.status, payload, 'PoW challenge');

    const challenge = (payload?.data?.biz_data as
      | { challenge?: DeepseekPowChallenge }
      | undefined)?.challenge;
    if (!challenge) {
      throw new DeepseekWebRiskControlError('no PoW challenge was issued');
    }
    return this.powSolver.solve(challenge, COMPLETION_TARGET_PATH);
  }

  private async *consumeCompletion(
    request: ProviderChatCompletionRequest,
    credential: ProviderCredential,
    sessionId: string,
    powAnswer: DeepseekPowAnswer
  ): AsyncIterable<ProviderStreamEvent> {
    const { modelType, thinkingEnabled } = splitDeepseekWebModel(request.providerModel);

    const response = await this.fetchFn(`${this.baseUrl}${COMPLETION_TARGET_PATH}`, {
      method: 'POST',
      headers: {
        ...this.createHeaders(credential),
        'x-ds-pow-response': encodeDeepseekPowResponse(powAnswer)
      },
      body: JSON.stringify({
        chat_session_id: sessionId,
        parent_message_id: null,
        model_type: modelType,
        prompt: flattenDeepseekMessages(flattenChatMessagesForTextProviders(request.messages)),
        ref_file_ids: [],
        thinking_enabled: thinkingEnabled,
        search_enabled: false,
        action: null,
        preempt: false
      })
    });

    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType.includes('text/event-stream')) {
      const text = await response.text();
      classifyErrorBody(response.status, text, 'completion');
    }

    yield* parseDeepseekWebSse(response.body as ReadableStream<Uint8Array>, {
      model: request.model,
      now: this.now
    });
  }

  private async deleteChatSession(credential: ProviderCredential, sessionId: string): Promise<void> {
    try {
      await this.fetchFn(`${this.baseUrl}/api/v0/chat_session/delete`, {
        method: 'POST',
        headers: this.createHeaders(credential),
        body: JSON.stringify({ chat_session_id: sessionId })
      });
    } catch {
      // Best-effort cleanup: orphaned sessions age out server-side (ttl ~3 days).
    }
  }

  private createHeaders(credential: ProviderCredential): Record<string, string> {
    // The API reports failures as HTTP 200 with an error code envelope, so
    // the classification below always inspects the JSON, never just status.
    const timezoneOffset = -new Date(this.now()).getTimezoneOffset() * 60;
    return {
      authorization: `Bearer ${credential.value}`,
      'content-type': 'application/json',
      accept: '*/*',
      'accept-language': 'en-US,en;q=0.9',
      origin: this.baseUrl,
      referer: `${this.baseUrl}/`,
      'user-agent': this.userAgent,
      'x-client-bundle-id': DEEPSEEK_WEB_BUNDLE_ID,
      'x-client-locale': 'en_US',
      'x-client-platform': 'web',
      'x-client-timezone-offset': String(timezoneOffset),
      'x-client-version': DEEPSEEK_WEB_CLIENT_VERSION,
      'x-device-id': this.deviceId
    };
  }
}

/** Internal marker so the retry loop can recognize a consumed/stale PoW. */
class InvalidPowMarkerError extends Error {}

function classifyEnvelope(
  status: number,
  payload: DeepseekEnvelope | undefined,
  what: string
): void {
  const code = payload?.code;
  const bizCode = payload?.data?.biz_code;
  const msg = payload?.msg ?? payload?.data?.biz_msg ?? '';

  if (code === 0 && bizCode === 0) {
    return;
  }
  if (code === 40002 || code === 40003 || bizCode === 40002 || bizCode === 40003) {
    throw new DeepseekWebSessionExpiredError(msg || 'authorization rejected');
  }
  throw new Error(`DeepSeek web ${what} failed (${status}): ${JSON.stringify(payload).slice(0, 300)}`);
}

function classifyErrorBody(status: number, text: string, what: string): never {
  if (/\bINVALID_POW_RESPONSE\b/i.test(text)) {
    throw new InvalidPowMarkerError('the server rejected the proof-of-work answer');
  }
  if (/\b(40002|40003)\b/.test(text) || /authorization failed/i.test(text)) {
    throw new DeepseekWebSessionExpiredError('authorization rejected');
  }
  if (status === 403 || /captcha|slider|cloudfront|risk/i.test(text)) {
    throw new DeepseekWebRiskControlError(text.slice(0, 160));
  }
  throw new Error(`DeepSeek web ${what} failed (${status}): ${text.slice(0, 300)}`);
}

export function splitDeepseekWebModel(
  providerModel: string
): { modelType: string; thinkingEnabled: boolean } {
  if (providerModel.endsWith(DEEPSEEK_WEB_THINKING_SUFFIX)) {
    return {
      modelType: providerModel.slice(0, -DEEPSEEK_WEB_THINKING_SUFFIX.length),
      thinkingEnabled: true
    };
  }
  return { modelType: providerModel, thinkingEnabled: false };
}

/**
 * The completion endpoint takes the whole conversation as one flattened
 * prompt string with uppercase role prefixes (the TQZHR/deepseek2api
 * template, verified live 2026-10-04).
 */
export function flattenDeepseekMessages(
  messages: Array<{ role: string; content: string }>
): string {
  return messages
    .filter((message) => message.content.trim().length > 0)
    .map((message) => `${message.role.toUpperCase()}: ${message.content.trim()}`)
    .join('\n\n');
}

/**
 * Parses chat.deepseek.com's JSON-patch-style SSE stream into OpenAI
 * chunks with a thinking/content split. Frames observed live:
 *
 * - `data: {"v":{"response":{...,"fragments":[{"type":"THINK"|"RESPONSE","content":...}]}}}`
 *   full-message snapshot (the first fragment arrives with its opening text)
 * - `data: {"v":"text"}` — append to the current (last) fragment
 * - `data: {"p":"response/fragments/-1/content","v":"text"}` — append (the
 *   live stream omits `o` on this path; SET/REPLACE carry a full snapshot)
 * - `data: {"p":"response/fragments","o":"APPEND","v":[{"type":...,"content":...}]}`
 *   a new fragment starts (THINK hands over to RESPONSE)
 * - `data: {"p":"response","o":"BATCH","v":[{"p":"accumulated_token_usage","v":N},...]}`
 * - `data: {"p":"response/status","o":"SET","v":"FINISHED"}` then `event: close`
 *
 * `accumulated_token_usage` is the turn total (prompt + completion); it is
 * reported as completion_tokens with a zero prompt because the surface
 * provides no split.
 */
export async function* parseDeepseekWebSse(
  body: ReadableStream<Uint8Array>,
  options: { model: string; now?: () => number }
): AsyncIterable<ProviderStreamEvent> {
  const now = options.now ?? Date.now;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const created = Math.floor(now() / 1000);
  const responseId = `chatcmpl-${crypto.randomUUID()}`;
  const baseChunk = { id: responseId, object: 'chat.completion.chunk', created, model: options.model };

  let buffer = '';
  let eventName = '';
  let sentRole = false;
  let finishReason: string | null = null;
  let totalTokens: number | undefined;
  /** Fragment contents by index, for snapshot diffing. */
  const fragments: Array<{ thinking: boolean; content: string }> = [];

  const chunk = (delta: Record<string, unknown>, finish: string | null = null) => ({
    type: 'chat.completion.chunk' as const,
    data: {
      ...baseChunk,
      choices: [{ index: 0, delta, finish_reason: finish }],
      ...(finish !== null && totalTokens !== undefined
        ? { usage: { prompt_tokens: 0, completion_tokens: totalTokens, total_tokens: totalTokens } }
        : {})
    }
  });

  const emit = function* (thinking: boolean, text: string): Generator<ProviderStreamEvent> {
    if (text.length === 0) {
      return;
    }
    if (!sentRole) {
      sentRole = true;
      yield chunk({ role: 'assistant', content: '' });
    }
    yield chunk(thinking ? { reasoning_content: text } : { content: text });
  };

  const noteStatus = (status: unknown): void => {
    if (finishReason !== null) {
      return;
    }
    if (status === 'FINISHED') {
      finishReason = 'stop';
    } else if (status === 'CONTENT_FILTER') {
      finishReason = 'content_filter';
    } else if (status === 'INCOMPLETE' || status === 'CONTEXT_LENGTH_EXCEEDED') {
      finishReason = 'length';
    }
  };

  const handleFrame = function* (payload: unknown): Generator<ProviderStreamEvent> {
    if (payload === null || typeof payload !== 'object') {
      return;
    }
    const frame = payload as {
      v?: unknown;
      p?: unknown;
      o?: unknown;
      code?: unknown;
      msg?: unknown;
      data?: unknown;
    };

    const envelopeCode = frame.code;
    if (typeof envelopeCode === 'number' && envelopeCode !== 0) {
      const msg = typeof frame.msg === 'string' ? frame.msg : 'unknown error';
      if (envelopeCode === 40002 || envelopeCode === 40003) {
        throw new DeepseekWebSessionExpiredError(msg);
      }
      throw new Error(`DeepSeek web stream failed (${envelopeCode}): ${msg}`);
    }

    if (typeof frame.p === 'string') {
      yield* handlePatch(frame.p, frame.o, frame.v);
      return;
    }

    if (frame.v !== undefined) {
      yield* handleValue(frame.v);
    }
  };

  const handlePatch = function* (
    path: string,
    op: unknown,
    value: unknown
  ): Generator<ProviderStreamEvent> {
    if (path === 'response/status') {
      noteStatus(value);
      return;
    }
    if (path === 'response/fragments' && Array.isArray(value)) {
      for (const fragment of value as DeepseekFragment[]) {
        const thinking = isThinkingFragment(fragment);
        fragments.push({ thinking, content: fragment.content ?? '' });
        yield* emit(thinking, fragment.content ?? '');
      }
      return;
    }
    if (path === 'response/fragments/-1/content') {
      const last = fragments[fragments.length - 1];
      if (!last) {
        return;
      }
      if (typeof value === 'string') {
        if (op === 'SET' || op === 'REPLACE') {
          // Snapshot replacement: only the growth is a delta.
          if (value.length > last.content.length && value.startsWith(last.content)) {
            yield* emit(last.thinking, value.slice(last.content.length));
            last.content = value;
          }
        } else {
          // The live stream appends with no explicit `o` on this path.
          last.content += value;
          yield* emit(last.thinking, value);
        }
      }
      return;
    }
    if (path === 'response' && op === 'BATCH' && Array.isArray(value)) {
      for (const sub of value as Array<{ p?: unknown; v?: unknown }>) {
        if (sub?.p === 'accumulated_token_usage' && typeof sub.v === 'number') {
          totalTokens = sub.v;
        } else if (sub?.p === 'quasi_status' && typeof sub.v === 'string') {
          noteStatus(sub.v);
        }
      }
      return;
    }
    // elapsed_secs, feedback, pinned and other housekeeping paths are ignored.
  };

  const handleValue = function* (value: unknown): Generator<ProviderStreamEvent> {
    const response = (value as { response?: { fragments?: DeepseekFragment[] } } | undefined)
      ?.response;
    if (response && Array.isArray(response.fragments)) {
      // Full-message snapshot; diff each known fragment, append new ones.
      const incoming = response.fragments;
      for (let index = 0; index < incoming.length; index += 1) {
        const fragment = incoming[index];
        const content = fragment.content ?? '';
        const thinking = isThinkingFragment(fragment);
        const known = fragments[index];
        if (!known) {
          fragments.push({ thinking, content });
          yield* emit(thinking, content);
        } else if (content.length > known.content.length && content.startsWith(known.content)) {
          yield* emit(thinking, content.slice(known.content.length));
          known.content = content;
        }
      }
      return;
    }
    if (typeof value === 'string') {
      const last = fragments[fragments.length - 1];
      const thinking = last?.thinking ?? false;
      if (last) {
        last.content += value;
      } else {
        fragments.push({ thinking, content: value });
      }
      yield* emit(thinking, value);
    }
  };

  let closed = false;
  while (!closed) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed.startsWith('event:')) {
        eventName = trimmed.slice(6).trim();
        if (eventName === 'close') {
          closed = true;
        }
        continue;
      }
      if (!trimmed.startsWith('data:')) {
        continue;
      }

      const payloadText = trimmed.slice(5).trim();
      if (!payloadText || payloadText === '[DONE]') {
        continue;
      }

      let payload: unknown;
      try {
        payload = JSON.parse(payloadText);
      } catch {
        continue;
      }

      if (eventName === 'hint' || eventName === 'toast') {
        const detail = JSON.stringify(payload).slice(0, 160);
        if (/rate.?limit|frequen|too many|繁忙|限流/i.test(detail)) {
          throw new DeepseekWebRiskControlError(detail);
        }
        continue;
      }

      yield* handleFrame(payload);
    }
  }

  // The stream always ends politely, with whatever finish signal arrived.
  if (!sentRole) {
    yield chunk({ role: 'assistant', content: '' });
  }
  yield chunk({}, finishReason ?? 'stop');
}

function isThinkingFragment(fragment: DeepseekFragment): boolean {
  const type = (fragment.type ?? '').toUpperCase();
  return type === 'THINK' || type === 'THINKING';
}

function assertDeepseekWebCredential(credential: ProviderCredential | undefined): ProviderCredential {
  if (credential?.type === 'api-key' && credential.value) {
    return credential;
  }

  throw new ProviderCredentialMissingError(
    'DeepSeek web credentials are missing. Set DEEPSEEK_WEB_TOKEN to the chat.deepseek.com ' +
      'userToken captured by npm run auth:deepseek-web (see docs/DEEPSEEK-WEB-GUIDE.md) ' +
      'before using this provider.'
  );
}
