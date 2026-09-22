import { ProviderCredentialMissingError } from './errors.js';
import type {
  ProviderAdapter,
  ProviderChatCompletionRequest,
  ProviderCredential,
  ProviderModelListRequest,
  ProviderStreamEvent,
  ProviderTextResult,
  QwenBaxiaTokenSource
} from './types.js';

export const QWEN_WEB_PROVIDER_ID = 'qwen-web';
export const QWEN_WEB_DEFAULT_BASE_URL = 'https://chat.qwen.ai';

/** Mirrors the web client's self-reported version header (frontend 0.2.91). */
const QWEN_WEB_VERSION = '0.2.91';
/** Baxia anti-bot SDK version shipped by the current site build. */
const QWEN_BX_V = '2.5.37';
/** acw_tc is issued with Max-Age 1800; refresh comfortably inside that. */
const ACW_TC_TTL_MS = 25 * 60 * 1000;

export interface QwenWebProviderOptions {
  baseUrl?: string;
  fetch?: typeof fetch;
  baxiaTokenSource?: QwenBaxiaTokenSource;
  now?: () => number;
  /** Disable thinking (reasoning) for faster responses; defaults to on, like the web UI. */
  thinkingEnabled?: boolean;
}

/** chat.qwen.ai's anti-bot layer rejected the request (rgv587 punish / captcha). */
export class QwenWebRiskControlError extends Error {
  constructor(detail: string) {
    super(
      `chat.qwen.ai risk control (Baxia WAF) blocked the request${detail ? `: ${detail}` : ''}. ` +
        'The gateway refreshes anti-bot tokens and retries once; if this persists, ' +
        're-harvest via the qwen-web provider or wait a few minutes.'
    );
    this.name = 'QwenWebRiskControlError';
  }
}

type QwenSseUsage = {
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
};

interface QwenCompletionsContext {
  credential: ProviderCredential;
  chatId: string;
  requestId: string;
}

export class QwenWebProvider implements ProviderAdapter {
  readonly id = QWEN_WEB_PROVIDER_ID;
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly baxiaTokenSource?: QwenBaxiaTokenSource;
  private readonly now: () => number;
  private readonly thinkingEnabled: boolean;
  private acwTc?: { value: string; fetchedAt: number };

  constructor(options: QwenWebProviderOptions = {}) {
    this.baseUrl = (options.baseUrl ?? QWEN_WEB_DEFAULT_BASE_URL).replace(/\/$/, '');
    this.fetchFn = options.fetch ?? fetch;
    this.baxiaTokenSource = options.baxiaTokenSource;
    this.now = options.now ?? Date.now;
    this.thinkingEnabled = options.thinkingEnabled ?? true;
  }

  async chatCompletion(request: ProviderChatCompletionRequest): Promise<ProviderTextResult> {
    let content = '';
    let reasoning = '';
    let id = `chatcmpl_${crypto.randomUUID()}`;
    let usage: { inputTokens?: number; outputTokens?: number } | undefined;

    for await (const event of this.streamChatCompletion(request)) {
      if (event.type !== 'chat.completion.chunk') {
        continue;
      }

      const chunk = event.data as {
        id?: string;
        choices?: Array<{ delta?: { content?: string; reasoning_content?: string }; finish_reason?: string | null }>;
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
      model: request.providerModel,
      content,
      ...(usage ? { usage } : {})
    };
  }

  async *streamChatCompletion(
    request: ProviderChatCompletionRequest
  ): AsyncIterable<ProviderStreamEvent> {
    const credential = assertQwenWebCredential(request.credential);

    yield* this.runCompletionsWithRetry(request, credential);
  }

  async listModels(request: ProviderModelListRequest): Promise<string[]> {
    if (!request.credential) {
      return [];
    }

    const response = await this.fetchFn(`${this.baseUrl}/api/models`, {
      headers: this.createBaseHeaders(request.credential)
    });

    if (!response.ok) {
      throw new Error(`Qwen web model list failed (${response.status}): ${await response.text()}`);
    }

    const data = (await response.json()) as { data?: Array<{ id?: unknown }> };
    return (data.data ?? [])
      .map((model) => model.id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
  }

  private async *runCompletionsWithRetry(
    request: ProviderChatCompletionRequest,
    credential: ProviderCredential
  ): AsyncIterable<ProviderStreamEvent> {
    if (!this.baxiaTokenSource) {
      throw new Error(
        'Qwen web provider has no anti-bot token source configured; ' +
          'the gateway must wire a Baxia harvester (see docs/QWEN-WEB-GUIDE.md).'
      );
    }

    // One honest retry: a punish usually means stale anti-bot clearance, and a
    // forced re-harvest plus a fresh acw_tc recovers without user action.
    for (let attempt = 0; ; attempt++) {
      const force = attempt > 0;
      const context = await this.prepareChat(request, credential, force);
      const iterator = this.consumeCompletions(request, context, force);

      try {
        let punished = false;
        for await (const event of iterator) {
          if (event === 'punished') {
            punished = true;
            break;
          }
          yield event;
        }
        if (!punished) {
          void this.deleteChat(context.credential, context.chatId);
          return;
        }
      } catch (error) {
        if (error instanceof QwenWebRiskControlError) {
          if (attempt === 0) {
            continue;
          }
        }
        void this.deleteChat(context.credential, context.chatId).catch(() => {});
        throw error;
      }

      if (attempt >= 1) {
        void this.deleteChat(context.credential, context.chatId).catch(() => {});
        throw new QwenWebRiskControlError('retry after token refresh did not clear the block');
      }
    }
  }

  private async prepareChat(
    request: ProviderChatCompletionRequest,
    credential: ProviderCredential,
    forceRefresh: boolean
  ): Promise<QwenCompletionsContext> {
    const requestId = crypto.randomUUID();
    const newChat = await this.fetchFn(`${this.baseUrl}/api/v2/chats/new`, {
      method: 'POST',
      headers: {
        ...this.createBaseHeaders(credential, requestId),
        referer: `${this.baseUrl}/c/new-chat`
      },
      body: JSON.stringify({
        chatId: '',
        models: [request.providerModel],
        project_id: '',
        timestamp: this.now(),
        chat_type: 't2t',
        chat_mode: 'normal'
      })
    });

    if (!newChat.ok) {
      throw new Error(`Qwen web chat creation failed (${newChat.status}): ${await newChat.text()}`);
    }

    const chatData = (await newChat.json()) as { data?: { id?: string } };
    const chatId = chatData.data?.id;

    if (!chatId) {
      throw new Error('Qwen web chat creation returned no chat id');
    }

    if (forceRefresh) {
      this.acwTc = undefined;
    }
    await this.ensureAcwTc(credential, forceRefresh);

    return { credential, chatId, requestId: crypto.randomUUID() };
  }

  private async *consumeCompletions(
    request: ProviderChatCompletionRequest,
    context: QwenCompletionsContext,
    forceRefresh: boolean
  ): AsyncIterable<ProviderStreamEvent | 'punished'> {
    const baxia = await this.baxiaTokenSource!.getTokens({ force: forceRefresh });
    const acwTc = this.acwTc?.value ?? '';
    const response = await this.fetchFn(
      `${this.baseUrl}/api/v2/chat/completions?chat_id=${context.chatId}`,
      {
        method: 'POST',
        headers: {
          ...this.createBaseHeaders(context.credential, context.requestId),
          accept: 'application/json',
          'x-accel-buffering': 'no',
          referer: `${this.baseUrl}/c/${context.chatId}`,
          'bx-v': QWEN_BX_V,
          'bx-umidtoken': baxia.bxUmidToken,
          'bx-ua': baxia.bxUa,
          ...(acwTc
            ? { cookie: `acw_tc=${acwTc}; x-ap=ap-southeast-5; token=${context.credential.value}` }
            : { cookie: `token=${context.credential.value}` })
        },
        body: JSON.stringify(
          this.createCompletionsBody(context.chatId, request)
        )
      }
    );

    const contentType = response.headers.get('content-type') ?? '';

    if (!contentType.includes('text/event-stream')) {
      const text = await response.text();
      if (isQwenPunishBody(text)) {
        yield 'punished';
        return;
      }
      throw new Error(`Qwen web completions failed (${response.status}): ${text.slice(0, 300)}`);
    }

    yield* this.parseQwenSse(response, context, request.providerModel);
  }

  private createCompletionsBody(
    chatId: string,
    request: ProviderChatCompletionRequest
  ): Record<string, unknown> {
    const timestamp = Math.floor(this.now() / 1000);

    return {
      stream: true,
      version: '2.1',
      incremental_output: true,
      chatId,
      parentId: '',
      chat_id: chatId,
      chat_mode: 'normal',
      model: request.providerModel,
      parent_id: null,
      messages: [
        {
          id: null,
          fid: crypto.randomUUID(),
          parentId: null,
          childrenIds: [],
          role: 'user',
          content: flattenQwenMessages(request.messages),
          user_action: 'chat',
          files: [],
          timestamp,
          models: [request.providerModel],
          model: '',
          chat_type: 't2t',
          feature_config: {
            thinking_enabled: this.thinkingEnabled,
            output_schema: 'phase',
            research_mode: 'normal',
            auto_thinking: this.thinkingEnabled,
            thinking_mode: this.thinkingEnabled ? 'Auto' : 'off',
            thinking_format: 'summary',
            auto_search: false
          },
          extra: { meta: { subChatType: 't2t' } },
          sub_chat_type: 't2t',
          parent_id: null
        }
      ],
      timestamp
    };
  }

  private async *parseQwenSse(
    response: Response,
    context: QwenCompletionsContext,
    model: string
  ): AsyncIterable<ProviderStreamEvent> {
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    const created = Math.floor(this.now() / 1000);
    const responseId = `chatcmpl-${context.requestId}`;
    const baseChunk = { id: responseId, object: 'chat.completion.chunk', created, model };

    let buffer = '';
    let lastThought = '';
    let lastUsage: QwenSseUsage | undefined;
    let sentRole = false;
    let finished = false;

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

        let event: Record<string, unknown>;
        try {
          event = JSON.parse(payload) as Record<string, unknown>;
        } catch {
          continue;
        }

        if (isQwenPunishObject(event)) {
          throw new QwenWebRiskControlError(describePunish(event));
        }

        if (!('choices' in event)) {
          // response.created and any other control events carry no deltas.
          continue;
        }

        const choices = event.choices as Array<{ delta?: Record<string, unknown> }> | undefined;
        const delta = choices?.[0]?.delta;
        if (!delta) {
          continue;
        }

        if (!sentRole) {
          sentRole = true;
          yield chunk({ role: 'assistant', content: '' });
        }

        const usageRaw = event.usage as QwenSseUsage | undefined;
        if (usageRaw) {
          lastUsage = usageRaw;
        }

        const phase = delta.phase;
        const status = delta.status;

        if (phase === 'thinking_summary') {
          // summary_thought arrives cumulatively; only the growth is a delta.
          // The summary_title heading is skipped to keep reasoning readable.
          const extra = delta.extra as { summary_thought?: { content?: unknown[] } } | undefined;
          const thought = (extra?.summary_thought?.content ?? [])
            .filter((part): part is string => typeof part === 'string')
            .join('');
          if (thought.length > lastThought.length) {
            yield chunk({ reasoning_content: thought.slice(lastThought.length) });
            lastThought = thought;
          }
          continue;
        }

        const content = delta.content;
        if (typeof content === 'string' && content.length > 0) {
          yield chunk({ content });
        }

        if (status === 'finished') {
          finished = true;
          yield chunk(
            {},
            'stop',
            lastUsage
              ? {
                  prompt_tokens: lastUsage.input_tokens,
                  completion_tokens: lastUsage.output_tokens
                }
              : undefined
          );
        }
      }
    }

    if (!finished) {
      // Stream ended without a finished delta; close politely with what we have.
      yield chunk(
        {},
        'stop',
        lastUsage
          ? {
              prompt_tokens: lastUsage.input_tokens,
              completion_tokens: lastUsage.output_tokens
            }
          : undefined
      );
    }
  }

  private async deleteChat(credential: ProviderCredential, chatId: string): Promise<void> {
    try {
      await this.fetchFn(`${this.baseUrl}/api/v2/chats/${chatId}`, {
        method: 'DELETE',
        headers: this.createBaseHeaders(credential)
      });
    } catch {
      // Best-effort cleanup: leaving a chat behind never affects responses.
    }
  }

  /**
   * The completions endpoint requires the WAF session cookie acw_tc alongside
   * the auth token. It is issued by any plain GET (30-minute Max-Age), so it
   * is bootstrapped here instead of persisting browser state.
   */
  private async ensureAcwTc(credential: ProviderCredential, force: boolean): Promise<string> {
    if (!force && this.acwTc && this.now() - this.acwTc.fetchedAt < ACW_TC_TTL_MS) {
      return this.acwTc.value;
    }

    const response = await this.fetchFn(`${this.baseUrl}/api/models`, {
      headers: this.createBaseHeaders(credential)
    });

    const setCookies =
      typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
    const acwTc = setCookies
      .map((cookie) => /^acw_tc=([^;]+)/.exec(cookie)?.[1])
      .filter((value): value is string => !!value)
      .pop();

    if (!acwTc) {
      // Requests still succeed without acw_tc in some regions; keep going.
      return this.acwTc?.value ?? '';
    }

    this.acwTc = { value: acwTc, fetchedAt: this.now() };
    return acwTc;
  }

  private createBaseHeaders(
    credential: ProviderCredential,
    requestId: string = crypto.randomUUID()
  ): Record<string, string> {
    return {
      authorization: `Bearer ${credential.value}`,
      'content-type': 'application/json',
      'source': 'web',
      'version': QWEN_WEB_VERSION,
      'x-request-id': requestId,
      'timezone': new Date(this.now()).toString()
    };
  }
}

/**
 * The completions endpoint accepts exactly one message per request
 * ("Invalid input too many messages"); the whole conversation is flattened
 * into a single user message with role prefixes, as the web transcript would
 * read. Validated to preserve multi-turn accuracy.
 */
export function flattenQwenMessages(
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

function assertQwenWebCredential(credential: ProviderCredential | undefined): ProviderCredential {
  if (credential?.type === 'api-key' && credential.value) {
    return credential;
  }

  throw new ProviderCredentialMissingError(
    'Qwen web credentials are missing. Set QWEN_WEB_TOKEN to the chat.qwen.ai session token ' +
      '(see docs/QWEN-WEB-GUIDE.md) before using this provider.'
  );
}

function isQwenPunishBody(text: string): boolean {
  return text.includes('rgv587_flag') || text.includes('RGV587_ERROR') || text.includes('_____tmd_____');
}

function isQwenPunishObject(event: Record<string, unknown>): boolean {
  const ret = event.ret;
  if (Array.isArray(ret)) {
    return ret.some((entry) => typeof entry === 'string' && entry.includes('RGV587'));
  }
  return typeof ret === 'string' && ret.includes('RGV587');
}

function describePunish(event: Record<string, unknown>): string {
  const ret = event.ret;
  const detail = Array.isArray(ret) ? ret.find((entry) => typeof entry === 'string') : ret;
  return typeof detail === 'string' ? detail : 'captcha challenge';
}
