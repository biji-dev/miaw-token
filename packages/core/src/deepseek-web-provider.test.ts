import { describe, expect, it, vi } from 'vitest';
import { ReadableStream } from 'node:stream/web';
import {
  DEEPSEEK_WEB_PROVIDER_ID,
  DeepseekWebProvider,
  DeepseekWebRiskControlError,
  DeepseekWebSessionExpiredError,
  flattenDeepseekMessages,
  parseDeepseekWebSse,
  splitDeepseekWebModel
} from './deepseek-web-provider.js';
import {
  createKeccakDeepseekPowSolver,
  deepseekHashV1,
  decodeDeepseekPowResponse
} from './deepseek-web-pow.js';
import type { ProviderChatCompletionRequest, ProviderCredential } from './types.js';

const CREDENTIAL: ProviderCredential = { provider: 'deepseek-web', type: 'api-key', value: 'unit-token' };

function sseResponse(frames: string[]): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      for (const frame of frames) {
        controller.enqueue(encoder.encode(frame));
      }
      controller.close();
    }
  });
  return new Response(stream, { headers: { 'content-type': 'text/event-stream; charset=utf-8' } });
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' }
  });
}

function buildChallengeFixture(nonce: number, difficulty: number) {
  const salt = 'unit-salt';
  const expireAt = 1791081226056;
  return {
    algorithm: 'DeepSeekHashV1',
    challenge: deepseekHashV1(`${salt}_${expireAt}_${nonce}`),
    salt,
    difficulty,
    expire_at: expireAt,
    signature: 'unit-signature',
    target_path: '/api/v0/chat/completion'
  };
}

function powResponse(challenge: ReturnType<typeof buildChallengeFixture>): Response {
  return jsonResponse({
    code: 0,
    msg: '',
    data: { biz_code: 0, biz_msg: '', biz_data: { challenge } }
  });
}

/** Frames recorded live 2026-10-04 (thinking off), trimmed to the essentials. */
const THINKING_OFF_FRAMES = [
  'event: ready\ndata: {"request_message_id":1,"response_message_id":2,"model_type":"default"}\n\n',
  'event: update_session\ndata: {"updated_at":1791080926.926069}\n\n',
  'data: {"v":{"response":{"message_id":2,"parent_id":1,"role":"ASSISTANT","thinking_enabled":false,"status":"WIP","fragments":[{"id":2,"type":"RESPONSE","content":"p","references":[],"stage_id":1}]}}}\n\n',
  'data: {"p":"response/fragments/-1/content","o":"APPEND","v":"ong"}\n\n',
  'data: {"v":"!"}\n\n',
  'data: {"p":"response","o":"BATCH","v":[{"p":"accumulated_token_usage","v":42},{"p":"quasi_status","v":"FINISHED"}]}\n\n',
  'data: {"p":"response/status","o":"SET","v":"FINISHED"}\n\n',
  'event: close\ndata: {"click_behavior":"none","auto_resume":false}\n\n'
];

/** Frames recorded live 2026-10-04 with DeepThink on: THINK hands over to RESPONSE. */
const THINKING_ON_FRAMES = [
  'event: ready\ndata: {"request_message_id":1,"response_message_id":2,"model_type":"default"}\n\n',
  'data: {"v":{"response":{"message_id":2,"role":"ASSISTANT","thinking_enabled":true,"status":"WIP","fragments":[{"id":2,"type":"THINK","content":"We","references":[],"stage_id":1}]}}}\n\n',
  'data: {"p":"response/fragments/-1/content","o":"APPEND","v":" need"}\n\n',
  'data: {"v":" reply"}\n\n',
  'data: {"p":"response/fragments/-1/elapsed_secs","o":"SET","v":1.14}\n\n',
  'data: {"p":"response/fragments","o":"APPEND","v":[{"id":3,"type":"RESPONSE","content":"M","references":[],"stage_id":1}]}\n\n',
  'data: {"p":"response/fragments/-1/content","v":"ia"}\n\n',
  'data: {"v":"w!"}\n\n',
  'data: {"p":"response","o":"BATCH","v":[{"p":"accumulated_token_usage","v":72},{"p":"quasi_status","v":"FINISHED"}]}\n\n',
  'data: {"p":"response/status","o":"SET","v":"FINISHED"}\n\n',
  'event: close\ndata: {"click_behavior":"none","auto_resume":false}\n\n'
];

async function collect(stream: AsyncIterable<{ type: string; data: unknown }>) {
  const events = [];
  for await (const event of stream) {
    events.push(event);
  }
  return events;
}

const firstDelta = (events: Array<{ data: any }>) =>
  events.find((event) => event.data?.choices?.[0]?.delta?.content !== undefined ||
    event.data?.choices?.[0]?.delta?.reasoning_content !== undefined);

describe('parseDeepseekWebSse', () => {
  it('splits a thinking-off stream into content deltas and reports usage on the stop chunk', async () => {
    const events = await collect(parseDeepseekWebSse(sseResponse(THINKING_OFF_FRAMES).body as ReadableStream<Uint8Array>, { model: 'deepseek-web/deepseek-chat' }));

    const role = events.find((event) => event.data?.choices?.[0]?.delta?.role === 'assistant');
    expect(role).toBeDefined();

    const content = events
      .map((event) => event.data?.choices?.[0]?.delta?.content ?? '')
      .join('');
    expect(content).toBe('pong!');

    const stop = events.find((event) => event.data?.choices?.[0]?.finish_reason === 'stop');
    expect(stop).toBeDefined();
    // accumulated_token_usage is the turn total; the surface has no split.
    expect(stop?.data?.usage).toEqual({ prompt_tokens: 0, completion_tokens: 42, total_tokens: 42 });
  });

  it('routes THINK fragments to reasoning_content and RESPONSE fragments to content', async () => {
    const events = await collect(parseDeepseekWebSse(sseResponse(THINKING_ON_FRAMES).body as ReadableStream<Uint8Array>, { model: 'deepseek-web/deepseek-reasoner' }));

    const reasoning = events
      .map((event) => event.data?.choices?.[0]?.delta?.reasoning_content ?? '')
      .join('');
    const content = events
      .map((event) => event.data?.choices?.[0]?.delta?.content ?? '')
      .join('');
    expect(reasoning).toBe('We need reply');
    expect(content).toBe('Miaw!');
    expect(events.at(-1)?.data?.choices?.[0]?.finish_reason).toBe('stop');
    expect(events.at(-1)?.data?.usage?.completion_tokens).toBe(72);
  });

  it('diffs repeated full-message snapshots instead of replaying content', async () => {
    const frames = [
      'data: {"v":{"response":{"fragments":[{"type":"RESPONSE","content":"ab"}]}}}\n\n',
      'data: {"v":{"response":{"fragments":[{"type":"RESPONSE","content":"abcd"}]}}}\n\n'
    ];
    const events = await collect(parseDeepseekWebSse(sseResponse(frames).body as ReadableStream<Uint8Array>, { model: 'm' }));
    const content = events.map((event) => event.data?.choices?.[0]?.delta?.content ?? '').join('');
    expect(content).toBe('abcd');
  });

  it('maps CONTENT_FILTER and INCOMPLETE statuses to their finish reasons', async () => {
    const filterFrames = [
      'data: {"p":"response/status","o":"SET","v":"CONTENT_FILTER"}\n\n',
      'event: close\ndata: {}\n\n'
    ];
    const events = await collect(parseDeepseekWebSse(sseResponse(filterFrames).body as ReadableStream<Uint8Array>, { model: 'm' }));
    expect(events.at(-1)?.data?.choices?.[0]?.finish_reason).toBe('content_filter');

    const incompleteFrames = ['data: {"p":"response/status","o":"SET","v":"INCOMPLETE"}\n\n'];
    const events2 = await collect(parseDeepseekWebSse(sseResponse(incompleteFrames).body as ReadableStream<Uint8Array>, { model: 'm' }));
    expect(events2.at(-1)?.data?.choices?.[0]?.finish_reason).toBe('length');
  });

  it('closes politely when the stream ends without a status', async () => {
    const events = await collect(parseDeepseekWebSse(sseResponse(['data: {"v":"hi"}\n\n']).body as ReadableStream<Uint8Array>, { model: 'm' }));
    expect(events.at(-1)?.data?.choices?.[0]?.finish_reason).toBe('stop');
  });

  it('surfaces the honest session-expired error for in-stream auth rejections', async () => {
    const frames = ['data: {"code":40003,"msg":"Authorization Failed (invalid token)","data":null}\n\n'];
    await expect(
      collect(parseDeepseekWebSse(sseResponse(frames).body as ReadableStream<Uint8Array>, { model: 'm' }))
    ).rejects.toThrow(DeepseekWebSessionExpiredError);
  });

  it('surfaces the honest risk-control error for rate-limit hints', async () => {
    const frames = ['event: hint\ndata: {"type":"error","message":"too many requests, please slow down"}\n\n'];
    await expect(
      collect(parseDeepseekWebSse(sseResponse(frames).body as ReadableStream<Uint8Array>, { model: 'm' }))
    ).rejects.toThrow(DeepseekWebRiskControlError);
  });
});

describe('deepseek-web model helpers', () => {
  it('splits the thinking suffix off the provider model', () => {
    expect(splitDeepseekWebModel('default')).toEqual({ modelType: 'default', thinkingEnabled: false });
    expect(splitDeepseekWebModel('default:thinking')).toEqual({
      modelType: 'default',
      thinkingEnabled: true
    });
  });

  it('flattens the conversation with uppercase role prefixes', () => {
    expect(
      flattenDeepseekMessages([
        { role: 'system', content: 'be brief' },
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'hello' },
        { role: 'user', content: 'bye' }
      ])
    ).toBe('SYSTEM: be brief\n\nUSER: hi\n\nASSISTANT: hello\n\nUSER: bye');
  });

  it('drops empty messages', () => {
    expect(flattenDeepseekMessages([{ role: 'user', content: '  ' }, { role: 'user', content: 'a' }])).toBe(
      'USER: a'
    );
  });
});

function createRequest(overrides: Partial<ProviderChatCompletionRequest> = {}): ProviderChatCompletionRequest {
  return {
    model: 'deepseek-web/deepseek-chat',
    providerModel: 'default',
    messages: [{ role: 'user', content: 'Reply with exactly: pong' }],
    credential: CREDENTIAL,
    ...overrides
  };
}

interface RouterState {
  completionCalls: number;
  powChallenges: number;
  lastCompletionInit?: RequestInit;
  lastCompletionBodies: Array<Record<string, unknown>>;
}

function createHappyRouter(state: RouterState, completionResponseFactories: Array<() => Response>) {
  return vi.fn(async (url: string | URL, init?: RequestInit): Promise<Response> => {
    const path = new URL(String(url)).pathname;
    if (path === '/api/v0/chat_session/create') {
      return jsonResponse({
        code: 0,
        msg: '',
        data: {
          biz_code: 0,
          biz_msg: '',
          biz_data: { chat_session: { id: 'session-unit-1' }, ttl_seconds: 259200 }
        }
      });
    }
    if (path === '/api/v0/chat/create_pow_challenge') {
      state.powChallenges += 1;
      return powResponse(buildChallengeFixture(7, 5000));
    }
    if (path === '/api/v0/chat/completion') {
      state.completionCalls += 1;
      state.lastCompletionInit = init;
      state.lastCompletionBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      const index = state.completionCalls - 1;
      const factory =
        index < completionResponseFactories.length
          ? completionResponseFactories[index]
          : () => sseResponse(THINKING_OFF_FRAMES);
      return factory();
    }
    if (path === '/api/v0/chat_session/delete') {
      return jsonResponse({ code: 0, msg: '', data: { biz_code: 0, biz_msg: '', biz_data: null } });
    }
    throw new Error(`unexpected fetch: ${path}`);
  });
}

describe('DeepseekWebProvider', () => {
  it('requires a captured web token credential', async () => {
    const provider = new DeepseekWebProvider();
    await expect(
      (async () => {
        for await (const _event of provider.streamChatCompletion(createRequest({ credential: undefined }))) {
          // draining on purpose
        }
      })()
    ).rejects.toThrow(/DEEPSEEK_WEB_TOKEN.*auth:deepseek-web/s);
  });

  it('sends the full live request shape: PoW header, flattened prompt, session flow', async () => {
    const state: RouterState = { completionCalls: 0, powChallenges: 0, lastCompletionBodies: [] };
    const provider = new DeepseekWebProvider({ fetch: createHappyRouter(state, []) as unknown as typeof fetch });

    const result = await provider.chatCompletion(createRequest());
    expect(result.content).toBe('pong!');
    expect(result.model).toBe('deepseek-web/deepseek-chat');
    expect(result.usage).toEqual({ inputTokens: 0, outputTokens: 42 });

    expect(state.lastCompletionBodies[0]).toMatchObject({
      chat_session_id: 'session-unit-1',
      parent_message_id: null,
      model_type: 'default',
      prompt: 'USER: Reply with exactly: pong',
      ref_file_ids: [],
      thinking_enabled: false,
      search_enabled: false,
      action: null,
      preempt: false
    });

    const headers = state.lastCompletionInit?.headers as Record<string, string>;
    expect(headers.authorization).toBe('Bearer unit-token');
    expect(headers['x-client-platform']).toBe('web');
    expect(headers['x-client-version']).toBe('2.5.0');
    const powAnswer = decodeDeepseekPowResponse(headers['x-ds-pow-response']);
    expect(powAnswer?.answer).toBe(7);
    expect(powAnswer?.target_path).toBe('/api/v0/chat/completion');
  });

  it('enables thinking for the :thinking provider model variant', async () => {
    const state: RouterState = { completionCalls: 0, powChallenges: 0, lastCompletionBodies: [] };
    const router = vi.fn(async (url: string | URL, init?: RequestInit): Promise<Response> => {
      const path = new URL(String(url)).pathname;
      if (path === '/api/v0/chat/completion') {
        return sseResponse(THINKING_ON_FRAMES);
      }
      if (path === '/api/v0/chat_session/delete') {
        return jsonResponse({ code: 0, data: { biz_code: 0 } });
      }
      if (path === '/api/v0/chat_session/create') {
        return jsonResponse({ code: 0, data: { biz_code: 0, biz_data: { chat_session: { id: 's1' } } } });
      }
      if (path === '/api/v0/chat/create_pow_challenge') {
        return powResponse(buildChallengeFixture(3, 5000));
      }
      throw new Error(`unexpected fetch: ${path}`);
    });
    const provider = new DeepseekWebProvider({ fetch: router as unknown as typeof fetch });

    let reasoning = '';
    let content = '';
    for await (const event of provider.streamChatCompletion(
      createRequest({ model: 'deepseek-web/deepseek-reasoner', providerModel: 'default:thinking' })
    )) {
      const delta = (event.data as any)?.choices?.[0]?.delta;
      if (delta?.reasoning_content) reasoning += delta.reasoning_content;
      if (delta?.content) content += delta.content;
    }
    expect(reasoning).toBe('We need reply');
    expect(content).toBe('Miaw!');
    // The suffix is stripped: upstream only ever sees the live model_type.
    const completionBody = JSON.parse(String(router.mock.calls.find(([url]) => String(url).includes('completion'))?.[1]?.body)) as { model_type: string; thinking_enabled: boolean };
    expect(completionBody.model_type).toBe('default');
    expect(completionBody.thinking_enabled).toBe(true);
  });

  it('surfaces the honest re-login error when the token is rejected (code 40003)', async () => {
    const router = vi.fn(async (url: string | URL): Promise<Response> => {
      const path = new URL(String(url)).pathname;
      if (path === '/api/v0/chat_session/create') {
        return jsonResponse({ code: 40003, msg: 'Authorization Failed (invalid token)', data: null });
      }
      throw new Error(`unexpected fetch: ${path}`);
    });
    const provider = new DeepseekWebProvider({ fetch: router as unknown as typeof fetch });
    await expect(provider.chatCompletion(createRequest())).rejects.toThrow(
      /npm run auth:deepseek-web/
    );
  });

  it('retries once with a fresh challenge when the PoW answer is rejected', async () => {
    const state: RouterState = { completionCalls: 0, powChallenges: 0, lastCompletionBodies: [] };
    const invalidPow = () => jsonResponse({ code: 40000, msg: 'INVALID_POW_RESPONSE', data: null });
    const router = createHappyRouter(state, [invalidPow]);
    const provider = new DeepseekWebProvider({ fetch: router as unknown as typeof fetch });

    const result = await provider.chatCompletion(createRequest());
    expect(result.content).toBe('pong!');
    expect(state.completionCalls).toBe(2);
    expect(state.powChallenges).toBe(2);
  });

  it('fails honestly when the PoW is rejected twice', async () => {
    const state: RouterState = { completionCalls: 0, powChallenges: 0, lastCompletionBodies: [] };
    const invalidPow = () => jsonResponse({ code: 40000, msg: 'INVALID_POW_RESPONSE', data: null });
    const router = createHappyRouter(state, [invalidPow, invalidPow]);
    const provider = new DeepseekWebProvider({ fetch: router as unknown as typeof fetch });

    await expect(provider.chatCompletion(createRequest())).rejects.toThrow(
      /rejected the proof-of-work answer/
    );
    expect(state.completionCalls).toBe(2);
  });

  it('solves a live-recorded challenge (browser-verified pair, full difficulty)', async () => {
    const solver = createKeccakDeepseekPowSolver();
    const liveChallenge = {
      algorithm: 'DeepSeekHashV1',
      challenge: 'ee733733c509f5fe6121aa9a69ede5ff6936038baba2c7af73bb6a336f7498bd',
      salt: 'cdc5a2c23ac4816edc71',
      difficulty: 144000,
      expire_at: 1791081226056,
      signature: 'unit-signature'
    };
    const answer = solver.solve(liveChallenge, '/api/v0/chat/completion');
    expect(answer.answer).toBe(80895);
  });

  it('lists the curated provider vocabulary with a credential', async () => {
    const provider = new DeepseekWebProvider();
    expect(await provider.listModels({ credential: CREDENTIAL })).toEqual([
      'default',
      'default:thinking'
    ]);
    expect(await provider.listModels({})).toEqual([]);
  });
});
