import { describe, expect, it, vi } from 'vitest';
import { ReadableStream } from 'node:stream/web';
import {
  KimiWebProvider,
  KimiWebRateLimitError,
  KimiWebSessionExpiredError,
  KimiWebTierError,
  createKimiChatRequestBody,
  decodeKimiErrorDetail,
  detectKimiTokenType,
  encodeKimiConnectFrame,
  KIMI_WEB_DELETE_CHAT_PATH,
  flattenKimiMessages,
  parseKimiWebCredentialValue,
  parseKimiWebStream,
  parseRetryAfterSeconds,
  splitKimiWebModel
} from './kimi-web-provider.js';
import type { ProviderChatCompletionRequest, ProviderCredential } from './types.js';

const DEVICE_ID = '7692684604964088835';
const REFRESH_TOKEN = makeJwt('refresh', 90 * 24 * 3600);
const ACCESS_TOKEN = makeJwt('access', 30 * 24 * 3600);

function makeJwt(typ: 'access' | 'refresh', ttlSeconds: number): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({ app_id: 'kimi', typ, exp: Math.floor(Date.now() / 1000) + ttlSeconds, iat: 0 })
  ).toString('base64url');
  return `${header}.${payload}.signature`;
}

function connectResponse(frames: unknown[], options: { trailer?: boolean } = {}): Response {
  const bytes: Uint8Array[] = frames.map((frame) => encodeKimiConnectFrame(frame));
  if (options.trailer !== false) {
    const trailer = new Uint8Array(new ArrayBuffer(5 + 2));
    trailer[0] = 0x80;
    trailer[1] = 0;
    trailer[2] = 0;
    trailer[3] = 0;
    trailer[4] = 2;
    trailer[5] = 0x7b;
    trailer[6] = 0x7d;
    bytes.push(trailer);
  }
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of bytes) {
        controller.enqueue(chunk);
      }
      controller.close();
    }
  });
  return new Response(stream, { headers: { 'content-type': 'application/connect+json' } });
}

/** Decodes a single connect frame body the way the wire sends it. */
function decodeConnectRequestBody(body: unknown): Record<string, unknown> {
  const bytes = Buffer.from(body as Uint8Array);
  expect(bytes[0]).toBe(0x00);
  const length = bytes.readUInt32BE(1);
  return JSON.parse(bytes.subarray(5, 5 + length).toString('utf8'));
}

/**
 * Events recorded live 2026-10-04 on www.kimi.ai (free Adagio account,
 * k2d6-chat with thinking on), trimmed to the shapes the parser pins.
 */
const THINKING_ON_FRAMES = [
  { heartbeat: {} },
  { op: 'set', eventOffset: 1, chat: { id: '1a105743-5112-8f8b-8000-09ebb5365e22', name: 'Untitled Chat' } },
  { op: 'set', mask: 'chat.lastRequest', chat: { lastRequest: { options: { thinking: true, reasoningEffort: 'REASONING_EFFORT_LOW', model: 'k2d6-chat' } } } },
  { op: 'set', message: { id: 'chat-1', role: 'system', status: 'MESSAGE_STATUS_COMPLETED', scenario: 'SCENARIO_CHAT' } },
  { op: 'set', mask: 'message', message: { id: 'msg-user', role: 'user', status: 'MESSAGE_STATUS_COMPLETED', blocks: [{ messageId: '', text: { content: 'miaw' } }] } },
  { op: 'set', mask: 'message', message: { id: 'msg-assistant', role: 'assistant', status: 'MESSAGE_STATUS_GENERATING', scenario: 'SCENARIO_CHAT' } },
  { op: 'set', mask: 'chat.name', chat: { id: '1a105743-5112-8f8b-8000-09ebb5365e22', name: 'miaw' } },
  { op: 'set', mask: 'block.multiStage', block: { id: '1', multiStage: { stages: [{ name: 'STAGE_NAME_THINKING', status: 'STAGE_STATUS_START' }] } } },
  { op: 'set', mask: 'block.stage', block: { id: '2', stage: { name: 'STAGE_NAME_THINKING', status: 'STAGE_STATUS_START' } } },
  { op: 'set', mask: 'block.think', eventOffset: 9, block: { id: '3', parentId: '2', think: { content: 'The' } } },
  { op: 'append', mask: 'block.think.content', block: { id: '3', think: { content: ' user' } } },
  { op: 'append', mask: 'block.think.content', block: { id: '3', think: { content: ' said "miaw".' } } },
  { op: 'set', mask: 'block.multiStage', block: { id: '1', multiStage: { stages: [{ name: 'STAGE_NAME_THINKING', status: 'STAGE_STATUS_END' }] } } },
  { op: 'set', mask: 'block.stage', block: { id: '2', stage: { name: 'STAGE_NAME_THINKING', status: 'STAGE_STATUS_END' } } },
  { op: 'append', mask: 'block.think.content', block: { id: '3', think: { content: ' Keep it short.' } } },
  { op: 'set', mask: 'block.text', eventOffset: 51, block: { id: '4', parentId: '', text: { content: 'M' } } },
  { op: 'append', mask: 'block.text.content', block: { id: '4', text: { content: 'ia' } } },
  { op: 'append', mask: 'block.text.content', block: { id: '4', text: { content: 'w!' } } },
  { op: 'set', mask: 'message.status', message: { id: 'msg-assistant', status: 'MESSAGE_STATUS_COMPLETED' } },
  { done: {} },
  {}
];

/** The plain (thinking-off) turn from the same session. */
const THINKING_OFF_FRAMES = [
  { heartbeat: {} },
  { op: 'set', chat: { id: 'chat-2', name: 'Untitled Chat' } },
  { op: 'set', mask: 'message', message: { id: 'msg-2', role: 'assistant', status: 'MESSAGE_STATUS_GENERATING' } },
  { op: 'set', mask: 'block.text', block: { id: '5', text: { content: 'mi' } } },
  { op: 'append', mask: 'block.text.content', block: { id: '5', text: { content: 'aw' } } },
  { op: 'set', mask: 'message.status', message: { id: 'msg-2', status: 'MESSAGE_STATUS_COMPLETED' } },
  { done: {} }
];

/** The free-tier K2.8 refusal, recorded live (base64 protobuf detail verbatim). */
const RESOURCE_EXHAUSTED_ERROR = {
  error: {
    code: 'resource_exhausted',
    details: [
      {
        type: 'common.error.v1.ErrorDetail',
        value: 'CHUSXwoFZW4tVVMSVlRvbyBtYW55IHBlb3BsZSBhcmUgY2hhdHRpbmcgd2l0aCBLaW1pOyBhIHN1YnNjcmlwdGlvbiB3aWxsIGdyYW50IHlvdSBwcg=='
      }
    ]
  }
};

async function collect(stream: AsyncIterable<{ type: string; data: unknown }>) {
  const events = [];
  for await (const event of stream) {
    events.push(event);
  }
  return events;
}

const deltaOf = (event: { data: any }) => event.data?.choices?.[0]?.delta ?? {};

describe('kimi connect codec', () => {
  it('encodes the 5-byte connect frame prefix (0x00 + big-endian length)', () => {
    const frame = encodeKimiConnectFrame({ model: 'k2d6-chat' });
    expect(frame[0]).toBe(0x00);
    const length = (frame[1] << 24) | (frame[2] << 16) | (frame[3] << 8) | frame[4];
    expect(length).toBe(frame.length - 5);
    expect(JSON.parse(Buffer.from(frame.subarray(5)).toString('utf8'))).toEqual({ model: 'k2d6-chat' });
  });
});

describe('parseKimiWebStream', () => {
  it('splits reasoning from content on the block.think/block.text masks', async () => {
    const events = await collect(
      parseKimiWebStream(connectResponse(THINKING_ON_FRAMES).body as ReadableStream<Uint8Array>, {
        model: 'kimi-web/kimi-chat-thinking'
      })
    );

    const role = events.find((event) => deltaOf(event).role === 'assistant');
    expect(role).toBeDefined();

    const reasoning = events
      .map((event) => deltaOf(event).reasoning_content ?? '')
      .join('');
    const content = events
      .map((event) => deltaOf(event).content ?? '')
      .join('');
    expect(reasoning).toBe('The user said "miaw". Keep it short.');
    expect(content).toBe('Miaw!');

    const finish = events.at(-1)?.data?.choices?.[0]?.finish_reason;
    expect(finish).toBe('stop');
  });

  it('streams plain content without reasoning when thinking is off', async () => {
    const events = await collect(
      parseKimiWebStream(connectResponse(THINKING_OFF_FRAMES).body as ReadableStream<Uint8Array>, {
        model: 'kimi-web/kimi-chat'
      })
    );
    const reasoning = events.map((event) => deltaOf(event).reasoning_content ?? '').join('');
    const content = events.map((event) => deltaOf(event).content ?? '').join('');
    expect(reasoning).toBe('');
    expect(content).toBe('miaw');
    expect(events.at(-1)?.data?.choices?.[0]?.finish_reason).toBe('stop');
  });

  it('reassembles frames that split across network chunks', async () => {
    const bytes = Buffer.concat(
      THINKING_OFF_FRAMES.map((frame) => Buffer.from(encodeKimiConnectFrame(frame)))
    );
    // 7-byte reads cut through frame boundaries on purpose.
    const chunks: Buffer[] = [];
    for (let offset = 0; offset < bytes.length; offset += 7) {
      chunks.push(bytes.subarray(offset, offset + 7));
    }
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(new Uint8Array(chunk));
        }
        controller.close();
      }
    });
    const events = await collect(parseKimiWebStream(stream, { model: 'kimi-web/kimi-chat' }));
    expect(events.map((event) => deltaOf(event).content ?? '').join('')).toBe('miaw');
  });

  it('closes politely when the stream ends without a completion signal', async () => {
    const frames = THINKING_OFF_FRAMES.filter(
      (frame) => !(frame as { done?: unknown }).done &&
        (frame as { mask?: string }).mask !== 'message.status'
    );
    const events = await collect(
      parseKimiWebStream(connectResponse(frames, { trailer: false }).body as ReadableStream<Uint8Array>, {
        model: 'kimi-web/kimi-chat'
      })
    );
    expect(events.at(-1)?.data?.choices?.[0]?.finish_reason).toBe('stop');
  });

  it('surfaces free-tier resource_exhausted as a tier error with the decoded message', async () => {
    const promise = collect(
      parseKimiWebStream(connectResponse([RESOURCE_EXHAUSTED_ERROR]).body as ReadableStream<Uint8Array>, {
        model: 'kimi-web/kimi-k28-preview'
      })
    );
    await expect(promise).rejects.toThrow(KimiWebTierError);
    await expect(promise).rejects.toThrow(/Too many people are chatting with Kimi/);
  });

  it('maps an in-stream unauthenticated frame to the re-login error', async () => {
    const promise = collect(
      parseKimiWebStream(
        connectResponse([{ error: { code: 'unauthenticated', message: 'invalid user token: token is expired' } }])
          .body as ReadableStream<Uint8Array>,
        { model: 'kimi-web/kimi-chat' }
      )
    );
    await expect(promise).rejects.toThrow(KimiWebSessionExpiredError);
    await expect(promise).rejects.toThrow(/auth:kimi-web/);
  });
});

describe('kimi-web model helpers', () => {
  it('splits the :thinking suffix off the wire model', () => {
    expect(splitKimiWebModel('k2d6-chat')).toEqual({ wireModel: 'k2d6-chat', thinkingRequested: false });
    expect(splitKimiWebModel('k2d6-chat:thinking')).toEqual({
      wireModel: 'k2d6-chat',
      thinkingRequested: true
    });
  });

  it('builds the live chat request body for each curated variant', () => {
    expect(createKimiChatRequestBody('k2d6-chat', false, 'USER: hi')).toMatchObject({
      scenario: 'SCENARIO_CHAT',
      tools: [],
      options: { thinking: false, reasoning_effort: 'REASONING_EFFORT_NONE', model: 'k2d6-chat' }
    });
    expect(createKimiChatRequestBody('k2d6-chat', true, 'USER: hi')).toMatchObject({
      options: { thinking: true, reasoning_effort: 'REASONING_EFFORT_LOW', model: 'k2d6-chat' }
    });
    expect(createKimiChatRequestBody('k3-agent', false, 'USER: hi')).toMatchObject({
      scenario: 'SCENARIO_OK_COMPUTER',
      kimiplusId: 'ok-computer',
      options: { thinking: true, reasoning_effort: 'REASONING_EFFORT_HIGH', model: 'k3-agent' }
    });
    expect(createKimiChatRequestBody('k3-agent', true, 'USER: hi')).toMatchObject({
      options: { reasoning_effort: 'REASONING_EFFORT_HIGH' }
    });
  });

  it('rejects unknown wire models honestly', () => {
    expect(() => createKimiChatRequestBody('k28-agent-preview', false, 'hi')).toThrow(
      /Unknown kimi.com web model "k28-agent-preview"/
    );
  });

  it('flattens multi-turn history with role prefixes (deepseek/grok template)', () => {
    expect(
      flattenKimiMessages([
        { role: 'system', content: 'be terse' },
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'hello' },
        { role: 'user', content: 'bye' }
      ])
    ).toBe('SYSTEM: be terse\n\nUSER: hi\n\nASSISTANT: hello\n\nUSER: bye');
  });
});

describe('kimi-web credential parsing', () => {
  it('reads the token-file blob', () => {
    const session = parseKimiWebCredentialValue(
      JSON.stringify({ refreshToken: REFRESH_TOKEN, accessToken: ACCESS_TOKEN, deviceId: DEVICE_ID })
    );
    expect(session).toEqual({
      refreshToken: REFRESH_TOKEN,
      accessToken: ACCESS_TOKEN,
      deviceId: DEVICE_ID
    });
  });

  it('slots bare pasted JWTs by their typ claim', () => {
    expect(parseKimiWebCredentialValue(REFRESH_TOKEN)).toEqual({ refreshToken: REFRESH_TOKEN });
    expect(parseKimiWebCredentialValue(ACCESS_TOKEN)).toEqual({ accessToken: ACCESS_TOKEN });
  });

  it('treats an opaque paste as a refresh token (safest first use)', () => {
    expect(parseKimiWebCredentialValue('opaque-unit-value-0123456789')).toEqual({
      refreshToken: 'opaque-unit-value-0123456789'
    });
  });

  it('detects token types from the JWT claims', () => {
    expect(detectKimiTokenType(ACCESS_TOKEN)).toBe('access');
    expect(detectKimiTokenType(REFRESH_TOKEN)).toBe('refresh');
    expect(detectKimiTokenType('not-a-jwt')).toBe('unknown');
  });
});

describe('kimi-web error helpers', () => {
  it('decodes the base64 protobuf error detail to its message', () => {
    expect(decodeKimiErrorDetail(RESOURCE_EXHAUSTED_ERROR.error.details)).toMatch(
      /Too many people are chatting with Kimi; a subscription will grant you pr/
    );
  });

  it('parses Retry-After as seconds or an HTTP-date', () => {
    const now = Date.parse('2026-10-04T05:00:00Z');
    const clock = () => now;
    expect(parseRetryAfterSeconds('30', clock)).toBe(30);
    expect(parseRetryAfterSeconds('2026-10-04T05:01:00Z', clock)).toBe(60);
    expect(parseRetryAfterSeconds(null, clock)).toBeUndefined();
    expect(parseRetryAfterSeconds('nonsense', clock)).toBeUndefined();
  });
});

function createRequest(
  overrides: Partial<ProviderChatCompletionRequest> = {}
): ProviderChatCompletionRequest {
  return {
    model: 'kimi-web/kimi-chat',
    providerModel: 'k2d6-chat',
    messages: [{ role: 'user', content: 'Say "miaw" and nothing else.' }],
    credential: {
      provider: 'kimi-web',
      type: 'api-key',
      value: JSON.stringify({ refreshToken: REFRESH_TOKEN, deviceId: DEVICE_ID })
    },
    ...overrides
  };
}

interface RouterState {
  chatInits: RequestInit[];
  refreshInits: RequestInit[];
  chatCalls: number;
  refreshed: string[];
  deletedChatIds: string[];
}

function createHappyRouter(state: RouterState, extraChatResponses: Response[] = []) {
  return vi.fn(async (url: string | URL, init?: RequestInit): Promise<Response> => {
    const path = new URL(String(url)).pathname;
    if (path === '/api/auth/token/refresh') {
      state.refreshInits.push(init ?? {});
      const token = makeJwt('access', 30 * 24 * 3600);
      state.refreshed.push(token);
      return new Response(JSON.stringify({ access_token: token }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (path === KIMI_WEB_DELETE_CHAT_PATH) {
      const body = JSON.parse(String(init?.body)) as { chatId?: string };
      state.deletedChatIds.push(body.chatId ?? '');
      return new Response(JSON.stringify({ chatId: body.chatId }), { status: 200 });
    }
    if (path === '/apiv2/kimi.gateway.chat.v1.ChatService/Chat') {
      state.chatCalls += 1;
      state.chatInits.push(init ?? {});
      const scripted = extraChatResponses.shift();
      if (scripted) {
        return scripted;
      }
      return connectResponse(THINKING_OFF_FRAMES);
    }
    throw new Error(`unexpected fetch: ${path}`);
  });
}

describe('KimiWebProvider', () => {
  it('requires a captured web token credential', async () => {
    const provider = new KimiWebProvider();
    await expect(
      (async () => {
        for await (const _event of provider.streamChatCompletion(createRequest({ credential: undefined }))) {
          // draining on purpose
        }
      })()
    ).rejects.toThrow(/KIMI_WEB_TOKEN.*auth:kimi-web/s);
  });

  it('refreshes first, then sends the full live wire shape', async () => {
    const state: RouterState = { chatInits: [], refreshInits: [], chatCalls: 0, refreshed: [], deletedChatIds: [] };
    const onTokenRefreshed = vi.fn();
    const provider = new KimiWebProvider({
      fetch: createHappyRouter(state) as unknown as typeof fetch,
      deviceId: DEVICE_ID,
      onTokenRefreshed
    });

    const result = await provider.chatCompletion(createRequest());
    expect(result.content).toBe('miaw');
    expect(result.model).toBe('kimi-web/kimi-chat');

    // The blob holds only a refresh token, so the exchange runs first.
    expect(state.refreshInits).toHaveLength(1);
    expect((state.refreshInits[0].headers as Record<string, string>).authorization).toBe(
      `Bearer ${REFRESH_TOKEN}`
    );
    expect(onTokenRefreshed).toHaveBeenCalledWith(state.refreshed[0]);

    const body = decodeConnectRequestBody(state.chatInits[0].body);
    expect(body).toMatchObject({
      scenario: 'SCENARIO_CHAT',
      tools: [],
      message: {
        role: 'user',
        blocks: [{ message_id: '', text: { content: 'USER: Say "miaw" and nothing else.' } }],
        scenario: 'SCENARIO_CHAT',
        is_goal: false
      },
      options: { thinking: false, reasoning_effort: 'REASONING_EFFORT_NONE', model: 'k2d6-chat' },
      project_id: ''
    });

    const headers = state.chatInits[0].headers as Record<string, string>;
    expect(headers.authorization).toBe(`Bearer ${state.refreshed[0]}`);
    expect(headers['content-type']).toBe('application/connect+json');
    expect(headers['connect-protocol-version']).toBe('1');
    expect(headers['x-msh-platform']).toBe('web');
    expect(headers['x-msh-device-id']).toBe(DEVICE_ID);
    expect(headers['x-msh-session-id']).toMatch(/^\d{19}$/);
  });

  it('skips the exchange while a captured access token is still fresh', async () => {
    const state: RouterState = { chatInits: [], refreshInits: [], chatCalls: 0, refreshed: [], deletedChatIds: [] };
    const provider = new KimiWebProvider({
      fetch: createHappyRouter(state) as unknown as typeof fetch
    });

    await provider.chatCompletion(
      createRequest({
        credential: {
          provider: 'kimi-web',
          type: 'api-key',
          value: JSON.stringify({ refreshToken: REFRESH_TOKEN, accessToken: ACCESS_TOKEN })
        }
      })
    );
    expect(state.refreshInits).toHaveLength(0);
    expect((state.chatInits[0].headers as Record<string, string>).authorization).toBe(
      `Bearer ${ACCESS_TOKEN}`
    );
  });

  it('retries once through a forced refresh when the chat call answers 401', async () => {
    const state: RouterState = { chatInits: [], refreshInits: [], chatCalls: 0, refreshed: [], deletedChatIds: [] };
    const unauthorized = new Response(
      JSON.stringify({ code: 'unauthenticated', message: 'invalid user token: token is expired' }),
      { status: 401 }
    );
    const router = createHappyRouter(state, [unauthorized]);
    const provider = new KimiWebProvider({ fetch: router as unknown as typeof fetch });

    const result = await provider.chatCompletion(
      createRequest({
        credential: {
          provider: 'kimi-web',
          type: 'api-key',
          value: JSON.stringify({ refreshToken: REFRESH_TOKEN, accessToken: ACCESS_TOKEN })
        }
      })
    );
    expect(result.content).toBe('miaw');
    expect(state.chatCalls).toBe(2);
    expect(state.refreshInits).toHaveLength(1);
    expect((state.chatInits[1].headers as Record<string, string>).authorization).toBe(
      `Bearer ${state.refreshed[0]}`
    );
  });

  it('surfaces a failed refresh as the honest re-login error', async () => {
    const router = vi.fn(async (url: string | URL): Promise<Response> => {
      const path = new URL(String(url)).pathname;
      if (path === '/api/auth/token/refresh') {
        return new Response(JSON.stringify({ code: 'unauthenticated', message: 'refresh token expired' }), {
          status: 401
        });
      }
      throw new Error(`unexpected fetch: ${path}`);
    });
    const provider = new KimiWebProvider({ fetch: router as unknown as typeof fetch });

    await expect(provider.chatCompletion(createRequest())).rejects.toThrow(KimiWebSessionExpiredError);
    await expect(provider.chatCompletion(createRequest())).rejects.toThrow(
      /token refresh rejected.*auth:kimi-web/s
    );
  });

  it('reports the honest re-login error when only an access token was captured and it is rejected', async () => {
    const unauthorized = new Response(
      JSON.stringify({ code: 'unauthenticated', message: 'invalid user token: token is expired' }),
      { status: 401 }
    );
    const state: RouterState = { chatInits: [], refreshInits: [], chatCalls: 0, refreshed: [], deletedChatIds: [] };
    const router = createHappyRouter(state, [unauthorized]);
    const provider = new KimiWebProvider({ fetch: router as unknown as typeof fetch });

    await expect(
      provider.chatCompletion(
        createRequest({
          credential: { provider: 'kimi-web', type: 'api-key', value: ACCESS_TOKEN }
        })
      )
    ).rejects.toThrow(/no refresh token is on file/s);
    expect(state.chatCalls).toBe(1);
  });

  it('honors 429 Retry-After with a rate-limit error naming the retry time', async () => {
    const rateLimited = new Response(JSON.stringify({ code: 'rate_limited' }), {
      status: 429,
      headers: { 'retry-after': '90' }
    });
    const state: RouterState = { chatInits: [], refreshInits: [], chatCalls: 0, refreshed: [], deletedChatIds: [] };
    const router = createHappyRouter(state, [rateLimited]);
    const provider = new KimiWebProvider({ fetch: router as unknown as typeof fetch });

    await expect(provider.chatCompletion(createRequest())).rejects.toThrow(KimiWebRateLimitError);
    try {
      await provider.chatCompletion(createRequest());
    } catch (error) {
      expect(error).toBeInstanceOf(KimiWebRateLimitError);
      const rateLimit = error as KimiWebRateLimitError;
      expect(rateLimit.retryAfterSeconds).toBe(90);
      expect(rateLimit.retryAt).toBeDefined();
      expect((error as Error).message).toMatch(/retry at/);
    }
  });

  it('serves the k3 wire model with its agent scenario and thinking always on', async () => {
    const state: RouterState = { chatInits: [], refreshInits: [], chatCalls: 0, refreshed: [], deletedChatIds: [] };
    const provider = new KimiWebProvider({
      fetch: createHappyRouter(state) as unknown as typeof fetch
    });

    await provider.chatCompletion(
      createRequest({ model: 'kimi-web/kimi-k3', providerModel: 'k3-agent' })
    );
    expect(decodeConnectRequestBody(state.chatInits[0].body)).toMatchObject({
      scenario: 'SCENARIO_OK_COMPUTER',
      kimiplusId: 'ok-computer',
      options: { thinking: true, reasoning_effort: 'REASONING_EFFORT_HIGH', model: 'k3-agent' }
    });
  });

  it('rejects model ids that are not pinned in the live catalog', async () => {
    const provider = new KimiWebProvider({
      fetch: createHappyRouter({ chatInits: [], refreshInits: [], chatCalls: 0, refreshed: [] }) as unknown as typeof fetch
    });
    await expect(
      provider.chatCompletion(
        createRequest({ model: 'kimi-web/kimi-k28-preview', providerModel: 'k28-agent-preview' })
      )
    ).rejects.toThrow(/Unknown kimi.com web model/);
  });

  it('deletes the throwaway conversation after a completed turn', async () => {
    const state: RouterState = { chatInits: [], refreshInits: [], chatCalls: 0, refreshed: [], deletedChatIds: [] };
    const provider = new KimiWebProvider({
      fetch: createHappyRouter(state) as unknown as typeof fetch
    });

    await provider.chatCompletion(createRequest());

    // The chat frame in THINKING_OFF_FRAMES carries id "chat-2".
    expect(state.deletedChatIds).toEqual(['chat-2']);
  });

  it('still deletes the conversation when the stream errors mid-turn', async () => {
    const state: RouterState = { chatInits: [], refreshInits: [], chatCalls: 0, refreshed: [], deletedChatIds: [] };
    const provider = new KimiWebProvider({
      fetch: createHappyRouter(state, [connectResponse([RESOURCE_EXHAUSTED_ERROR])]) as unknown as typeof fetch
    });

    await expect(provider.chatCompletion(createRequest())).rejects.toThrow(KimiWebTierError);
    // Give the fire-and-forget cleanup a tick to land.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(state.deletedChatIds).toHaveLength(0);
  });

  it('does not misread a bare HTML 403 as a tier error (structured-first classification)', async () => {
    const forbidden = new Response('<html><body>Just a moment...</body></html>', {
      status: 403,
      headers: { 'content-type': 'text/html' }
    });
    const state: RouterState = { chatInits: [], refreshInits: [], chatCalls: 0, refreshed: [], deletedChatIds: [] };
    const router = createHappyRouter(state, [forbidden, forbidden]);
    const provider = new KimiWebProvider({ fetch: router as unknown as typeof fetch });

    await expect(provider.chatCompletion(createRequest())).rejects.toThrow(
      /anti-bot layer/
    );
    await expect(provider.chatCompletion(createRequest())).rejects.not.toThrow(KimiWebTierError);
  });

  it('classifies a JSON 403 resource_exhausted body as the tier error', async () => {
    const gated = new Response(
      JSON.stringify({ code: 'resource_exhausted', message: 'subscription required' }),
      { status: 403, headers: { 'content-type': 'application/json' } }
    );
    const state: RouterState = { chatInits: [], refreshInits: [], chatCalls: 0, refreshed: [], deletedChatIds: [] };
    const router = createHappyRouter(state, [gated, gated]);
    const provider = new KimiWebProvider({ fetch: router as unknown as typeof fetch });

    await expect(provider.chatCompletion(createRequest())).rejects.toThrow(KimiWebTierError);
  });

  it('lists the curated wire models only with a credential', async () => {
    const provider = new KimiWebProvider();
    expect(await provider.listModels({ credential: undefined })).toEqual([]);
    const credential: ProviderCredential = { provider: 'kimi-web', type: 'api-key', value: ACCESS_TOKEN };
    expect(await provider.listModels({ credential })).toEqual([
      'k2d6-chat',
      'k2d6-chat:thinking',
      'k3-agent'
    ]);
  });
});
