import { InvalidRequestError, ProviderCredentialMissingError } from './errors.js';
import { flattenChatMessagesForTextProviders } from './chat-content-parts.js';
import type {
  OpenAIImageData,
  OpenAIImagesResponse,
  ProviderAdapter,
  ProviderChatCompletionRequest,
  ProviderCredential,
  ProviderImageGenerationRequest,
  ProviderModelListRequest,
  ProviderStreamEvent,
  ProviderTextResult,
  QwenBaxiaTokenSource
} from './types.js';

export const QWEN_WEB_PROVIDER_ID = 'qwen-web';
export const QWEN_WEB_DEFAULT_BASE_URL = 'https://chat.qwen.ai';

/** The single qwen-web image static's providerModel (the t2i mode's extra.meta.model). */
export const QWEN_WEB_IMAGE_MODEL = 'qwen-image-2.0-pro';
/** Chat model that drives the t2i turn (capture-pinned; the image model never rides `models`). */
export const QWEN_WEB_IMAGE_CHAT_MODEL = 'qwen3.7-plus';
/** Sequential cap — the mode has NO native count control (usage.image_count is always 1). */
export const QWEN_WEB_IMAGE_MAX_N = 4;
/** OpenAI size → t2i ratio (the mode's only size control; resolution is upstream-chosen). */
export const QWEN_WEB_IMAGE_ASPECTS: Record<string, string> = {
  '1024x1024': '1:1',
  '2048x2048': '1:1',
  '1536x1024': '3:2',
  '1024x1536': '2:3',
  '1792x1024': '16:9',
  '1024x1792': '9:16',
  '1280x720': '16:9',
  '720x1280': '9:16',
  '2688x1536': '16:9',
  '1536x2688': '9:16',
  '2368x1728': '4:3',
  '1728x2368': '3:4'
};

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

  /**
   * Image generation on the t2i mode of the existing /api/v2 chat bridge
   * (captured live 2026-10-11, roadmap spec #11): the "Create Image" mode
   * rides the SAME chats/new + chat/completions SSE endpoints as chat — with
   * `chat_type`/`sub_chat_type` "t2i", the image model in
   * messages[0].extra.meta.model (the chat model qwen3.7-plus drives the
   * turn), and the aspect ratio in BOTH messages[0].extra.meta.size and the
   * top-level `size`. The image lands as ONE delta frame
   * (phase:"image_gen") whose content IS the cdn.qwenlm.ai URL; usage on that
   * frame carries width/height/image_count (always 1 — no native count
   * control). The CDN URL is PUBLIC (plain fetch, no auth, ~4-5 MB PNG), so
   * BOTH response formats are real — b64 from the download, url passthrough.
   * One chat per image (fresh chats/new per turn, deleted best-effort after);
   * n is served by sequential turns capped at QWEN_WEB_IMAGE_MAX_N and any
   * failed turn throws — partials are never padded. size snaps to the mode's
   * seven aspect ratios (resolution is upstream-chosen); quality and
   * output_format have no upstream knob and are refused honestly.
   */
  async imageGeneration(request: ProviderImageGenerationRequest): Promise<OpenAIImagesResponse> {
    // Guard 1: same credential + anti-bot-source requirements as chat.
    const credential = assertQwenWebCredential(request.credential);
    if (!this.baxiaTokenSource) {
      throw new Error(
        'Qwen web provider has no anti-bot token source configured; ' +
          'the gateway must wire a Baxia harvester (see docs/QWEN-WEB-GUIDE.md).'
      );
    }

    // The aggregator's prefix fallback resolves any qwen-web/<id> to this
    // provider, so an un-curated id must die here — silently generating on a
    // bogus id would alias the model (the gemini-web precedent).
    if (request.providerModel !== QWEN_WEB_IMAGE_MODEL) {
      throw new InvalidRequestError(
        `Unknown model "${request.providerModel}" for Qwen web image generation — the only image ` +
          'model is qwen-web/qwen-image (the t2i mode\'s upstream image model is ' +
          'qwen-image-2.0-pro; it rides messages[0].extra.meta.model while the chat model ' +
          'qwen3.7-plus drives the turn) — see docs/QWEN-WEB-GUIDE.md.'
      );
    }

    // quality: ANY value is refused — the t2i composer exposes no quality knob.
    if (request.quality !== undefined) {
      throw new InvalidRequestError(
        `Invalid quality "${request.quality}" for Qwen web image generation — upstream has no ` +
          'quality knob — see docs/QWEN-WEB-GUIDE.md.'
      );
    }

    // size: snaps to the t2i mode's aspect ratio (its only size control);
    // resolution is upstream-chosen, so only the ratio is requestable.
    // Omitted → '1:1' (the mode has no auto; the deterministic default is
    // documented in the guide).
    let aspect = '1:1';
    if (request.size !== undefined) {
      const mapped = QWEN_WEB_IMAGE_ASPECTS[request.size];
      if (typeof mapped !== 'string') {
        throw new InvalidRequestError(
          `Invalid size "${request.size}" for Qwen web image generation — mappable sizes are ` +
            `${Object.keys(QWEN_WEB_IMAGE_ASPECTS).join(', ')} (each snaps to a t2i aspect ` +
            'ratio; resolution is upstream-chosen, so only the ratio is requestable) — see ' +
            'docs/QWEN-WEB-GUIDE.md.'
        );
      }
      aspect = mapped;
    }

    // n is served by sequential t2i turns (~25-30 s each) — the mode has no
    // native count control (usage.image_count is always 1).
    const count = request.n ?? 1;
    if (!Number.isInteger(count) || count < 1 || count > QWEN_WEB_IMAGE_MAX_N) {
      throw new InvalidRequestError(
        `Invalid n ${request.n} for Qwen web image generation — n is served by sequential ` +
          `t2i turns, ~25-30 s each (the mode has no native count control, usage.image_count ` +
          `is always 1), 1-${QWEN_WEB_IMAGE_MAX_N} — see docs/QWEN-WEB-GUIDE.md.`
      );
    }

    // response_format "url" is REAL here (cdn.qwenlm.ai is publicly fetchable
    // — plain node fetch 200). output_format is refused: upstream always
    // serves PNG and there is no re-encode lane.
    if (request.outputFormat !== undefined) {
      throw new InvalidRequestError(
        `Invalid output_format "${request.outputFormat}" for Qwen web image generation — upstream ` +
          'always serves PNG and there is no re-encode lane — see docs/QWEN-WEB-GUIDE.md.'
      );
    }

    const urls: string[] = [];
    for (let turn = 0; turn < count; turn++) {
      urls.push(await this.generateT2iImage(request.prompt, aspect, credential));
    }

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
   * One image = one fresh t2i chat turn, with ONE punish retry mirroring
   * runCompletionsWithRetry: a punish usually means stale anti-bot clearance,
   * and a forced re-harvest plus a fresh acw_tc and a NEW chat recovers
   * without user action. Any turn that still fails throws — partials are
   * never padded. The chat is deleted best-effort after every turn, also on
   * failure.
   */
  private async generateT2iImage(
    prompt: string,
    aspect: string,
    credential: ProviderCredential
  ): Promise<string> {
    for (let attempt = 0; ; attempt++) {
      const force = attempt > 0;
      const context = await this.prepareT2iTurn(credential, force);
      try {
        const url = await this.consumeT2iTurn(context, prompt, aspect, force);
        void this.deleteChat(context.credential, context.chatId);
        return url;
      } catch (error) {
        void this.deleteChat(context.credential, context.chatId);
        if (error instanceof QwenWebRiskControlError && attempt === 0) {
          continue;
        }
        throw error;
      }
    }
  }

  /** chats/new for one t2i turn + the acw_tc bootstrap, exactly as prepareChat does. */
  private async prepareT2iTurn(
    credential: ProviderCredential,
    forceRefresh: boolean
  ): Promise<QwenCompletionsContext> {
    const newChat = await this.fetchFn(`${this.baseUrl}/api/v2/chats/new`, {
      method: 'POST',
      headers: {
        ...this.createBaseHeaders(credential, crypto.randomUUID()),
        referer: `${this.baseUrl}/c/new-chat`
      },
      body: JSON.stringify(createQwenT2iChatBody(this.now()))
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

  /** The completions POST of one t2i turn + the SSE image-frame walk. */
  private async consumeT2iTurn(
    context: QwenCompletionsContext,
    prompt: string,
    aspect: string,
    forceRefresh: boolean
  ): Promise<string> {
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
          createQwenT2iCompletionsBody(context.chatId, prompt, aspect, this.now())
        )
      }
    );

    const contentType = response.headers.get('content-type') ?? '';

    if (!contentType.includes('text/event-stream')) {
      const text = await response.text();
      if (isQwenPunishBody(text)) {
        // Same verdict as the chat lane's 'punished' sentinel: retry once
        // with forced-fresh clearance.
        throw new QwenWebRiskControlError('the completions endpoint returned a challenge instead of SSE');
      }
      throw new Error(`Qwen web completions failed (${response.status}): ${text.slice(0, 300)}`);
    }

    let result: QwenT2iResultEvent | undefined;
    for await (const event of parseQwenT2iStream(response.body as ReadableStream<Uint8Array>)) {
      result = event;
    }

    if (!result) {
      throw new Error('Qwen web t2i stream ended without an image');
    }
    return result.url;
  }

  /**
   * The cdn.qwenlm.ai URL is PUBLIC (the signed JWT rides in the query) — a
   * plain fetch with NO auth headers and NO cookies downloads the PNG.
   */
  private async downloadImageBase64(url: string): Promise<string> {
    const response = await this.fetchFn(url);
    if (!response.ok) {
      throw new Error(
        `qwen web image download failed (${response.status}): ${(await response.text()).slice(0, 200)}`
      );
    }
    return Buffer.from(await response.arrayBuffer()).toString('base64');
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
          content: flattenQwenMessages(flattenChatMessagesForTextProviders(request.messages)),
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

/**
 * The t2i chats/new body (capture-pinned 2026-10-11): the driver chat model
 * qwen3.7-plus rides `models` — the image model never does — and the t2i diff
 * vs chat is `chat_type: "t2i"` (chat_mode stays "normal" on the logged-in
 * lane the provider uses).
 */
export function createQwenT2iChatBody(now: number): Record<string, unknown> {
  return {
    chatId: '',
    models: [QWEN_WEB_IMAGE_CHAT_MODEL],
    project_id: '',
    timestamp: now,
    chat_type: 't2i',
    chat_mode: 'normal'
  };
}

/**
 * The t2i chat/completions body (capture-pinned 2026-10-11). Four places say
 * t2i (messages[0].chat_type, extra.meta.subChatType, sub_chat_type, plus the
 * chats/new's chat_type), the image model rides extra.meta.model, and the
 * aspect ratio rides BOTH messages[0].extra.meta.size and the top-level
 * `size`. The t2i feature_config is the web client's image-mode shape
 * (thinking off, Fast mode, auto_search on).
 */
export function createQwenT2iCompletionsBody(
  chatId: string,
  prompt: string,
  aspect: string,
  now: number
): Record<string, unknown> {
  const timestamp = Math.floor(now / 1000);

  return {
    stream: true,
    version: '2.1',
    incremental_output: true,
    chatId,
    parentId: '',
    chat_id: chatId,
    chat_mode: 'normal',
    model: QWEN_WEB_IMAGE_CHAT_MODEL,
    parent_id: null,
    messages: [
      {
        id: null,
        fid: crypto.randomUUID(),
        parentId: null,
        childrenIds: [crypto.randomUUID()],
        role: 'user',
        content: prompt,
        user_action: 'chat',
        files: [],
        timestamp,
        models: [QWEN_WEB_IMAGE_CHAT_MODEL],
        model: '',
        chat_type: 't2i',
        feature_config: {
          thinking_enabled: false,
          output_schema: 'phase',
          research_mode: 'normal',
          auto_thinking: false,
          thinking_mode: 'Fast',
          auto_search: true
        },
        extra: { meta: { subChatType: 't2i', size: aspect, model: QWEN_WEB_IMAGE_MODEL } },
        sub_chat_type: 't2i',
        parent_id: null
      }
    ],
    timestamp,
    size: aspect
  };
}

/** The single image event a t2i stream carries (usage.image_count is always 1). */
export interface QwenT2iResultEvent {
  /** The PUBLIC cdn.qwenlm.ai URL (signed JWT in the query — fetchable bare). */
  url: string;
  /** Upstream-chosen pixel width (usage.width on the image frame). */
  width?: number;
  /** Upstream-chosen pixel height (usage.height on the image frame). */
  height?: number;
}

/**
 * Walks the t2i SSE stream (same `data:`-line framing as parseQwenSse):
 * `response.created` → zero or more `response.info` keep-alives (~10 s apart,
 * ignored) → THE image frame — `choices[0].delta` with `phase:"image_gen"`
 * and `content` = the image URL directly, `usage` carrying width/height —
 * → the `status:"finished"` delta, after which the stream is done. Yields
 * exactly one event per stream; a punish object throws
 * QwenWebRiskControlError. A stream that ends without the finished delta
 * still yields the image if its frame landed (the URL is real and signed).
 */
export async function* parseQwenT2iStream(
  body: ReadableStream<Uint8Array>
): AsyncIterable<QwenT2iResultEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();

  let buffer = '';
  let pending: QwenT2iResultEvent | undefined;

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

      const choices = event.choices as Array<{ delta?: Record<string, unknown> }> | undefined;
      const delta = choices?.[0]?.delta;
      if (!delta) {
        // response.created / response.info keep-alives carry no deltas.
        continue;
      }

      if (
        delta.phase === 'image_gen' &&
        typeof delta.content === 'string' &&
        delta.content.startsWith('http')
      ) {
        const usage = event.usage as { width?: unknown; height?: unknown } | undefined;
        pending = {
          url: delta.content,
          ...(typeof usage?.width === 'number' ? { width: usage.width } : {}),
          ...(typeof usage?.height === 'number' ? { height: usage.height } : {})
        };
        continue;
      }

      if (delta.status === 'finished') {
        if (pending) {
          yield pending;
        }
        return;
      }
    }
  }

  // Stream ended without a finished delta; surface the image if it landed.
  if (pending) {
    yield pending;
  }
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
