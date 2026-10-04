import { describe, expect, it, vi } from 'vitest';
import { ReadableStream } from 'node:stream/web';
import {
  MIMO_WEB_MODEL_SPECS,
  MimoWebProvider,
  MimoWebRateLimitError,
  MimoWebSessionExpiredError,
  MimoWebTierError,
  buildMimoCookieHeader,
  classifyMimoErrorEvent,
  createMimoChatRequestBody,
  createMimoThinkSplitter,
  flattenMimoMessages,
  mimoPhParamValue,
  parseCookieHeader,
  parseMimoWebCredentialValue,
  parseMimoWebStream,
  parseRetryAfterSeconds
} from './mimo-web-provider.js';
import type { ProviderChatCompletionRequest, ProviderCredential } from './types.js';

/** The app-domain cookie trio exactly as Chrome stores it (ph DQUOTE-wrapped). */
const CAPTURED_COOKIES: Record<string, string> = {
  xiaomichatbot_serviceToken: 'v2:Gl0Lc EXAMPLE-token-0123456789',
  userId: '6460505312',
  xiaomichatbot_ph: '"oEASGvTv6HSkFELqjLMLuw=="'
};

const CAPTURED_SESSION_BLOB = JSON.stringify({
  serviceToken: CAPTURED_COOKIES['xiaomichatbot_serviceToken'],
  userId: CAPTURED_COOKIES.userId,
  xiaomichatbotPh: CAPTURED_COOKIES['xiaomichatbot_ph'],
  cookies: CAPTURED_COOKIES,
  passportCookies: { passToken: 'passport-example-passToken-0123456789', cUserId: 'cuser-1' },
  cookieHeader: buildMimoCookieHeader(CAPTURED_COOKIES),
  userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/154.0.0.0 Safari/537.36',
  capturedAt: '2026-10-04T11:38:39.282Z'
});

const CREDENTIAL: ProviderCredential = { type: 'api-key', value: CAPTURED_SESSION_BLOB };

function chatRequest(overrides: Partial<ProviderChatCompletionRequest> = {}): ProviderChatCompletionRequest {
  return {
    model: 'mimo-web/mimo-v2.6-flash',
    providerModel: 'mimo-v2.6-flash',
    messages: [{ role: 'user', content: 'Reply with exactly: ok' }],
    credential: CREDENTIAL,
    ...overrides
  };
}

/**
 * SSE response with named events, exactly as the live surface frames
 * them (2026-10-04 capture; innocuous transcription).
 */
function sseResponse(events: Array<{ event: string; data: unknown }>): Response {
  const text = events.map((e) => `event:${e.event}\ndata:${JSON.stringify(e.data)}\n\n`).join('');
  const bytes = new TextEncoder().encode(text);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    }
  });
  return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
}

/** The live think-framed completion for "Reply with exactly: ok" on flash. */
const HAPPY_EVENTS: Array<{ event: string; data: unknown }> = [
  { event: 'dialogId', data: { content: '15101925' } },
  { event: 'message', data: { type: 'text', content: '' } },
  { event: 'message', data: { type: 'text', content: '<think>\u0000The user wants exactly' } },
  { event: 'message', data: { type: 'text', content: ' "ok".' } },
  { event: 'message', data: { type: 'text', content: '</think>\u0000ok' } },
  {
    event: 'usage',
    data: {
      promptTokens: 2234,
      completionTokens: 11,
      totalTokens: 2245,
      nativeUsage: {
        completion_tokens: 11,
        prompt_tokens: 2234,
        total_tokens: 2245,
        prompt_tokens_details: { cached_tokens: 2176 },
        completion_tokens_details: { reasoning_tokens: 170 }
      }
    }
  },
  { event: 'finish', data: { content: '[DONE]' } }
];

interface RouterState {
  deletedConversations: string[];
  savedConversations: string[];
  chatRequests: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }>;
  minted: boolean;
}

/**
 * A fetch router covering the full turn lifecycle: save → chat (SSE) →
 * delete, plus the mint chain (user probe 401 → serviceLogin 302 → /sts
 * 307 with the fresh trio) once, for the 401-retry tests.
 */
function createHappyRouter(state: RouterState, options: { chatStatusOnce?: number } = {}) {
  let chatStatusConsumed = false;
  return vi.fn(async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const parsed = new URL(url);
    const body = init?.body ? JSON.parse(init.body as string) as Record<string, unknown> : {};

    if (parsed.pathname === '/open-apis/chat/conversation/save') {
      state.savedConversations.push(String(body.conversationId));
      return jsonResponse(200, { code: 0, msg: 'ok', data: { conversationId: body.conversationId } });
    }
    if (parsed.pathname === '/open-apis/bot/chat') {
      state.chatRequests.push({
        url,
        headers: (init?.headers ?? {}) as Record<string, string>,
        body
      });
      if (options.chatStatusOnce !== undefined && !chatStatusConsumed) {
        chatStatusConsumed = true;
        return jsonResponse(options.chatStatusOnce, { code: options.chatStatusOnce, loginUrl: 'https://account.xiaomi.com/pass/serviceLogin?callback=sts' });
      }
      return sseResponse(HAPPY_EVENTS);
    }
    if (parsed.pathname === '/open-apis/chat/conversation/delete') {
      for (const id of Array.isArray(body) ? body : []) {
        state.deletedConversations.push(String(id));
      }
      return jsonResponse(200, { code: 0, msg: 'ok', data: 1 });
    }
    if (parsed.pathname === '/open-apis/user/mi/get') {
      if (state.minted) {
        return jsonResponse(200, { code: 0, msg: 'ok', data: { userId: '6460505312' } });
      }
      state.minted = true;
      return jsonResponse(401, {
        code: 401,
        loginUrl: 'https://account.xiaomi.com/pass/serviceLogin?callback=https%3A%2F%2Faistudio.xiaomimimo.com%2Fsts'
      });
    }
    if (parsed.hostname === 'account.xiaomi.com' && parsed.pathname === '/pass/serviceLogin') {
      const response = jsonResponse(302, {});
      response.headers.append('set-cookie', 'passToken=rotated-passToken-9876543210; Path=/; Domain=account.xiaomi.com');
      response.headers.append('location', 'https://aistudio.xiaomimimo.com/sts?sign=mint');
      return response;
    }
    if (parsed.hostname === 'aistudio.xiaomimimo.com' && parsed.pathname === '/sts') {
      const response = jsonResponse(307, {});
      response.headers.append('set-cookie', 'xiaomichatbot_serviceToken=minted-serviceToken-abc123; Path=/');
      response.headers.append('set-cookie', 'userId=6460505312; Path=/');
      response.headers.append('set-cookie', 'xiaomichatbot_ph=minted-ph-xyz==; Path=/');
      response.headers.append('location', 'https://aistudio.xiaomimimo.com/open-apis/user/mi/get');
      return response;
    }
    return jsonResponse(404, { code: 404, msg: 'unrouted ' + parsed.pathname });
  });
}

function jsonResponse(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' }
  });
}

async function collect(stream: AsyncIterable<{ type: string; data: unknown }>): Promise<unknown[]> {
  const out: unknown[] = [];
  for await (const event of stream) {
    out.push(event);
  }
  return out;
}

describe('mimo-web credential parsing', () => {
  it('parses the captured JSON blob', () => {
    const session = parseMimoWebCredentialValue(CAPTURED_SESSION_BLOB);
    expect(session.cookies).toEqual(CAPTURED_COOKIES);
    expect(session.passportCookies?.passToken).toBe('passport-example-passToken-0123456789');
    expect(session.capturedAt).toBe('2026-10-04T11:38:39.282Z');
  });

  it('parses a raw cookie-header paste (MIMO_WEB_SESSION)', () => {
    const session = parseMimoWebCredentialValue('xiaomichatbot_serviceToken=tok; userId=1; xiaomichatbot_ph="ph=="');
    expect(session.cookies).toEqual({
      xiaomichatbot_serviceToken: 'tok',
      userId: '1',
      xiaomichatbot_ph: '"ph=="'
    });
  });

  it('strips the RFC 6265 DQUOTEs for the ph query param (the live 401 trap)', () => {
    const session = parseMimoWebCredentialValue(CAPTURED_SESSION_BLOB);
    expect(mimoPhParamValue(session)).toBe('oEASGvTv6HSkFELqjLMLuw==');
  });

  it('round-trips a cookie header through the parser', () => {
    expect(parseCookieHeader('a=1; b=2=3')).toEqual({ a: '1', b: '2=3' });
  });
});

describe('mimo-web model catalog', () => {
  it('pins exactly the two free-tier-completing V2.6 ids', () => {
    expect(Object.keys(MIMO_WEB_MODEL_SPECS)).toEqual(['mimo-v2.6-flash', 'mimo-v2.6-pro']);
  });

  it('rejects un-pinned ids without fallback (old versions risk bans)', () => {
    expect(() => createMimoChatRequestBody('mimo-v2.5', 'hi')).toThrow(/Unknown MiMo AI Studio web model "mimo-v2.5"/);
    expect(() => createMimoChatRequestBody('mimo-v2.6-pro-ultraspeed-studio', 'hi')).toThrow(/Unknown MiMo AI Studio web model/);
  });

  it('builds the live request body shape', () => {
    const body = createMimoChatRequestBody('mimo-v2.6-flash', 'USER: hi');
    expect(body).toMatchObject({
      query: 'USER: hi',
      isEditedQuery: false,
      modelConfig: { enableThinking: false, webSearchStatus: 'disabled', model: 'mimo-v2.6-flash' },
      multiMedias: []
    });
    expect(String(body.msgId)).toMatch(/^[0-9a-f]{32}$/);
    expect(String(body.conversationId)).toMatch(/^[0-9a-f]{32}$/);
  });
});

describe('mimo-web think splitter', () => {
  it('splits think and answer inside one delta (live framing)', () => {
    const split = createMimoThinkSplitter();
    expect(split('<think>\u0000The user wants exactly')).toEqual({
      reasoning: 'The user wants exactly',
      content: ''
    });
    expect(split(' "ok".')).toEqual({ reasoning: ' "ok".', content: '' });
    expect(split('</think>\u0000ok')).toEqual({ reasoning: '', content: 'ok' });
  });

  it('carries a partial tag across deltas instead of leaking it', () => {
    const split = createMimoThinkSplitter();
    expect(split('answer <thi')).toEqual({ reasoning: '', content: 'answer ' });
    expect(split('nk>\u0000hidden')).toEqual({ reasoning: 'hidden', content: '' });
  });

  it('passes tag-free text straight through', () => {
    const split = createMimoThinkSplitter();
    expect(split('plain answer')).toEqual({ reasoning: '', content: 'plain answer' });
  });
});

describe('parseMimoWebStream', () => {
  it('splits reasoning from content and closes with usage + stop (live fixture)', async () => {
    const events = await collect(parseMimoWebStream(sseResponse(HAPPY_EVENTS).body as ReadableStream<Uint8Array>, { model: 'mimo-web/mimo-v2.6-flash' }));

    const first = events[0] as { data: { choices: Array<{ delta: Record<string, unknown> }> } };
    expect(first.data.choices[0].delta).toEqual({ role: 'assistant', content: '' });

    const deltas = events.flatMap(
      (event) =>
        ((event as { data: { choices?: Array<{ delta?: Record<string, unknown> }> } }).data.choices?.[0]?.delta ?? {})
    );
    expect(deltas).toContainEqual({ reasoning_content: 'The user wants exactly' });
    expect(deltas).toContainEqual({ reasoning_content: ' "ok".' });
    expect(deltas).toContainEqual({ content: 'ok' });

    const last = events.at(-1) as { data: { choices: Array<{ finish_reason: string }>; usage?: unknown } };
    expect(last.data.choices[0].finish_reason).toBe('stop');
    expect(last.data.usage).toEqual({ prompt_tokens: 2234, completion_tokens: 11 });
  });

  it('reassembles events split across arbitrary chunk boundaries', async () => {
    const text = HAPPY_EVENTS.map((e) => `event:${e.event}\ndata:${JSON.stringify(e.data)}\n\n`).join('');
    const bytes = new TextEncoder().encode(text);
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        for (let i = 0; i < bytes.length; i += 7) {
          controller.enqueue(bytes.slice(i, i + 7));
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
        controller.close();
      }
    });
    const events = await collect(parseMimoWebStream(stream, { model: 'm' }));
    expect(events.length).toBeGreaterThan(3);
    const last = events.at(-1) as { data: { usage?: unknown } };
    expect(last.data.usage).toEqual({ prompt_tokens: 2234, completion_tokens: 11 });
  });

  it('classifies in-stream error events (HTTP-200 failures)', async () => {
    const events = [
      { event: 'error', data: { type: 'text', content: '模型名称错误' } }
    ];
    await expect(
      collect(parseMimoWebStream(sseResponse(events).body as ReadableStream<Uint8Array>, { model: 'm' }))
    ).rejects.toThrow(/rejected the model id.*mimo-v2\.6-flash, mimo-v2\.6-pro/s);
  });

  it('ends politely with stop when the stream cuts off before finish', async () => {
    const events = [{ event: 'message', data: { type: 'text', content: 'partial' } }];
    const collected = await collect(
      parseMimoWebStream(sseResponse(events).body as ReadableStream<Uint8Array>, { model: 'm' })
    );
    const last = collected.at(-1) as { data: { choices: Array<{ finish_reason: string }> } };
    expect(last.data.choices[0].finish_reason).toBe('stop');
  });
});

describe('mimo-web error classification', () => {
  it('maps in-stream model-name errors to the unknown-model message', () => {
    expect(classifyMimoErrorEvent('模型名称错误').message).toMatch(/pinned from the live catalog/);
  });

  it('maps in-stream permission refusals to the tier error', () => {
    expect(classifyMimoErrorEvent('当前账号无权限使用该模型')).toBeInstanceOf(MimoWebTierError);
  });

  it('maps in-stream throttle text to the rate-limit error', () => {
    expect(classifyMimoErrorEvent('请求过于频繁，请稍后再试')).toBeInstanceOf(MimoWebRateLimitError);
  });

  it('parses Retry-After seconds and HTTP-dates', () => {
    expect(parseRetryAfterSeconds('30')).toBe(30);
    expect(parseRetryAfterSeconds(new Date(Date.now() + 90_000).toUTCString())).toBeGreaterThan(80);
    expect(parseRetryAfterSeconds(null)).toBeUndefined();
  });
});

describe('MimoWebProvider', () => {
  it('runs save → chat → delete with the bare ph param and the cookie trio', async () => {
    const state: RouterState = { deletedConversations: [], savedConversations: [], chatRequests: [], minted: true };
    const router = createHappyRouter(state);
    const provider = new MimoWebProvider({ fetch: router });

    const result = await provider.chatCompletion(chatRequest());
    expect(result.content).toBe('ok');
    expect(result.usage).toEqual({ inputTokens: 2234, outputTokens: 11 });

    expect(state.savedConversations).toHaveLength(1);
    expect(state.deletedConversations).toEqual(state.savedConversations);

    const chat = state.chatRequests[0];
    expect(chat.url).toContain('/open-apis/bot/chat?xiaomichatbot_ph=');
    // The ph param must be the BARE cookie value (no %22 from the stored
    // DQUOTEs) — the verified live 401 trap.
    expect(chat.url).toContain(encodeURIComponent('oEASGvTv6HSkFELqjLMLuw=='));
    expect(chat.url).not.toContain('%22');
    expect(chat.headers.cookie).toContain('xiaomichatbot_serviceToken=');
    expect(chat.headers.cookie).toContain('userId=6460505312');
    expect(chat.headers['content-type']).toBe('application/json');
    expect(chat.body.modelConfig).toMatchObject({ model: 'mimo-v2.6-flash', webSearchStatus: 'disabled' });
    expect(chat.body.query).toBe('USER: Reply with exactly: ok');
  });

  it('streams with reasoning deltas and the closing usage chunk', async () => {
    const state: RouterState = { deletedConversations: [], savedConversations: [], chatRequests: [], minted: true };
    const provider = new MimoWebProvider({ fetch: createHappyRouter(state) });

    const events = await collect(provider.streamChatCompletion(chatRequest({ providerModel: 'mimo-v2.6-pro' })));
    const last = events.at(-1) as { data: { choices: Array<{ finish_reason: string }>; usage?: unknown } };
    expect(last.data.choices[0].finish_reason).toBe('stop');
    expect(last.data.usage).toEqual({ prompt_tokens: 2234, completion_tokens: 11 });
    const deltas = events.flatMap(
      (event) =>
        ((event as { data: { choices?: Array<{ delta?: Record<string, unknown> }> } }).data.choices?.[0]?.delta ?? {})
    );
    expect(deltas).toContainEqual({ reasoning_content: 'The user wants exactly' });
    expect(deltas).toContainEqual({ content: 'ok' });
  });

  it('mints from the Xiaomi passport on 401 and retries the turn once', async () => {
    const state: RouterState = { deletedConversations: [], savedConversations: [], chatRequests: [], minted: false };
    const minted: unknown[] = [];
    const router = createHappyRouter(state, { chatStatusOnce: 401 });
    const provider = new MimoWebProvider({
      fetch: router,
      onSessionMinted: (session) => minted.push(session)
    });

    const result = await provider.chatCompletion(chatRequest());
    expect(result.content).toBe('ok');
    // The 401'd first attempt registered a conversation before failing;
    // it is deleted too (post-mint), not orphaned in the history.
    expect(state.savedConversations).toHaveLength(2);
    expect(state.deletedConversations).toEqual(state.savedConversations);
    expect(minted).toHaveLength(1);
    expect((minted[0] as { cookies: Record<string, string> }).cookies).toMatchObject({
      xiaomichatbot_serviceToken: 'minted-serviceToken-abc123',
      xiaomichatbot_ph: 'minted-ph-xyz=='
    });
    // The rotated passport rides along for the next write-back mint.
    expect((minted[0] as { passportCookies: Record<string, string> }).passportCookies.passToken).toBe(
      'rotated-passToken-9876543210'
    );
    // The first chat attempt 401'd with the captured trio; the retried
    // one carried the minted cookies.
    expect(state.chatRequests).toHaveLength(2);
    expect(state.chatRequests.at(-1)?.headers.cookie).toContain('minted-serviceToken-abc123');
    // The probe that triggered the mint ran before the retry.
    expect(router).toHaveBeenCalled();
  });

  it('surfaces the honest re-login error when the passport is rejected', async () => {
    const state: RouterState = { deletedConversations: [], savedConversations: [], chatRequests: [], minted: false };
    const router = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = typeof input === 'string' ? input : input.toString();
      const parsed = new URL(url);
      if (parsed.pathname === '/open-apis/chat/conversation/save') {
        return jsonResponse(401, { code: 401, loginUrl: 'https://account.xiaomi.com/pass/serviceLogin?cb=x' });
      }
      if (parsed.pathname === '/open-apis/user/mi/get') {
        return jsonResponse(401, { code: 401, loginUrl: 'https://account.xiaomi.com/pass/serviceLogin?cb=x' });
      }
      if (parsed.hostname === 'account.xiaomi.com') {
        // The interactive login page: the passport itself was rejected.
        return jsonResponse(200, {});
      }
      return jsonResponse(404, {});
    };
    const provider = new MimoWebProvider({ fetch: router });
    await expect(provider.chatCompletion(chatRequest())).rejects.toThrow(MimoWebSessionExpiredError);
  });

  it('surfaces the honest re-login error when no passport is on file', async () => {
    const credential: ProviderCredential = {
      type: 'api-key',
      value: JSON.stringify({ cookies: CAPTURED_COOKIES })
    };
    const router = async (input: string | URL | Request): Promise<Response> => {
      const parsed = new URL(typeof input === 'string' ? input : input.toString());
      if (parsed.pathname === '/open-apis/chat/conversation/save') {
        return jsonResponse(401, { code: 401, loginUrl: 'https://account.xiaomi.com/x' });
      }
      if (parsed.pathname === '/open-apis/user/mi/get') {
        return jsonResponse(401, { code: 401, loginUrl: 'https://account.xiaomi.com/x' });
      }
      return jsonResponse(404, {});
    };
    const provider = new MimoWebProvider({ fetch: router });
    await expect(
      provider.chatCompletion(chatRequest({ credential }))
    ).rejects.toThrow(/no Xiaomi passport cookies are on file/);
  });

  it('deletes the registered conversation when the turn fails before streaming (429)', async () => {
    const state: RouterState = { deletedConversations: [], savedConversations: [], chatRequests: [], minted: true };
    const router = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const parsed = new URL(typeof input === 'string' ? input : input.toString());
      if (parsed.pathname === '/open-apis/chat/conversation/save') {
        const body = JSON.parse(init?.body as string) as { conversationId: string };
        state.savedConversations.push(body.conversationId);
        return jsonResponse(200, { code: 0 });
      }
      if (parsed.pathname === '/open-apis/bot/chat') {
        return new Response('{"code":429,"msg":"too many"}', {
          status: 429,
          headers: { 'content-type': 'application/json', 'retry-after': '9' }
        });
      }
      if (parsed.pathname === '/open-apis/chat/conversation/delete') {
        const body = JSON.parse(init?.body as string) as string[];
        state.deletedConversations.push(...body);
        return jsonResponse(200, { code: 0, data: body.length });
      }
      return jsonResponse(404, {});
    };
    const provider = new MimoWebProvider({ fetch: router });
    await expect(provider.chatCompletion(chatRequest())).rejects.toBeInstanceOf(MimoWebRateLimitError);
    // The cleanup is fire-and-forget; let the void promise drain.
    await new Promise((resolve) => setTimeout(resolve, 10));
    // The pre-stream exit must not orphan the registered conversation.
    expect(state.deletedConversations).toEqual(state.savedConversations);
  });

  it('maps HTTP 429 with Retry-After to the named rate-limit error', async () => {
    const router = async (input: string | URL | Request): Promise<Response> => {
      const parsed = new URL(typeof input === 'string' ? input : input.toString());
      if (parsed.pathname === '/open-apis/chat/conversation/save') {
        return new Response('{"code":429,"msg":"too many"}', {
          status: 429,
          headers: { 'content-type': 'application/json', 'retry-after': '17' }
        });
      }
      return jsonResponse(404, {});
    };
    const provider = new MimoWebProvider({ fetch: router });
    const attempt = provider.chatCompletion(chatRequest());
    await expect(attempt).rejects.toBeInstanceOf(MimoWebRateLimitError);
    await expect(attempt).rejects.toMatchObject({ retryAfterSeconds: 17 });
  });

  it('rejects un-curated provider models before any request', async () => {
    const provider = new MimoWebProvider();
    await expect(
      provider.chatCompletion(chatRequest({ providerModel: 'mimo-v2.5-pro' }))
    ).rejects.toThrow(/Unknown MiMo AI Studio web model "mimo-v2\.5-pro"/);
  });

  it('requires the captured credential', async () => {
    const provider = new MimoWebProvider();
    await expect(provider.chatCompletion(chatRequest({ credential: undefined }))).rejects.toThrow(
      /MIMO_WEB_TOKEN/
    );
  });

  it('lists the curated models only when a credential exists', async () => {
    const provider = new MimoWebProvider();
    expect(await provider.listModels({})).toEqual([]);
    expect(await provider.listModels({ credential: CREDENTIAL })).toEqual([
      'mimo-v2.6-flash',
      'mimo-v2.6-pro'
    ]);
  });

  it('flattens multi-turn conversations into one prompt', () => {
    expect(
      flattenMimoMessages([
        { role: 'system', content: ' Be terse. ' },
        { role: 'user', content: 'name a bird' },
        { role: 'assistant', content: 'sparrow' },
        { role: 'user', content: 'another' }
      ])
    ).toBe('SYSTEM: Be terse.\n\nUSER: name a bird\n\nASSISTANT: sparrow\n\nUSER: another');
  });
});
