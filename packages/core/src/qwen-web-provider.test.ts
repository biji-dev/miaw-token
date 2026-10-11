import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  QWEN_WEB_IMAGE_MODEL,
  QwenWebProvider,
  QwenWebRiskControlError,
  createQwenT2iChatBody,
  createQwenT2iCompletionsBody,
  flattenQwenMessages,
  parseQwenT2iStream
} from './qwen-web-provider.js';
import { InvalidRequestError } from './errors.js';
import type {
  ProviderImageGenerationRequest,
  QwenBaxiaTokenSource
} from './types.js';
import type { QwenT2iResultEvent } from './qwen-web-provider.js';

const qwenCredential = {
  provider: 'qwen-web',
  type: 'api-key' as const,
  value: 'qwen-session-jwt'
};

/** SSE fixture recorded from a live chat.qwen.ai stream (thinking + answer). */
const QWEN_SSE_FIXTURE = [
  'data: {"response.created":{"chat_id":"chat-1","parent_id":"m0","response_id":"resp-1","response_index":"0"}}',
  '',
  'data: {"choices": [{"delta": {"role": "assistant", "content": "", "phase": "thinking_summary", "extra": {"summary_title": {"content": ["Acknowledge"]}, "summary_thought": {"content": ["Thinking part one."]}}, "status": "typing"}}], "response_id": "resp-1", "usage": {"input_tokens": 10, "output_tokens": 5, "total_tokens": 15}, "timestamp": 1}',
  '',
  'data: {"choices": [{"delta": {"role": "assistant", "content": "", "phase": "thinking_summary", "extra": {"summary_title": {"content": ["Acknowledge"]}, "summary_thought": {"content": ["Thinking part one. And more."]}}, "status": "typing"}}], "response_id": "resp-1", "usage": {"input_tokens": 10, "output_tokens": 9, "total_tokens": 19}, "timestamp": 2}',
  '',
  'data: {"choices": [{"delta": {"role": "assistant", "content": "", "phase": "thinking_summary", "status": "finished"}}], "response_id": "resp-1"}',
  '',
  'data: {"choices": [{"delta": {"role": "assistant", "content": "Hello", "phase": "answer", "status": "typing"}}], "response_id": "resp-1", "usage": {"input_tokens": 10, "output_tokens": 11, "total_tokens": 21}, "timestamp": 3}',
  '',
  'data: {"choices": [{"delta": {"role": "assistant", "content": " world", "phase": "answer", "status": "typing"}}], "response_id": "resp-1", "usage": {"input_tokens": 10, "output_tokens": 13, "total_tokens": 23}, "timestamp": 4}',
  '',
  'data: {"choices": [{"delta": {"content": "", "role": "assistant", "status": "finished", "phase": "answer"}}], "response_id": "resp-1"}',
  '',
  ''
].join('\n');

const PUNISH_BODY = JSON.stringify({
  ret: ['FAIL_SYS_USER_VALIDATE', 'RGV587_ERROR::SM::blocked'],
  data: { url: 'https://chat.qwen.ai/api/v2/chat/completions/_____tmd_____/punish?x5step=2' }
});

function createBaxiaSource(): QwenBaxiaTokenSource & {
  calls: Array<{ force?: boolean }>;
} {
  const calls: Array<{ force?: boolean }> = [];
  return {
    calls,
    getTokens: async (options: { force?: boolean } = {}) => {
      calls.push(options);
      return { bxUa: '234!fixture-ua', bxUmidToken: 'T2gAfixtureumidtoken0000000000' };
    }
  };
}

interface FetchCall {
  url: string;
  init: RequestInit;
}

function createFetchRouter(responses: {
  models?: Response;
  completions?: Response[];
}) {
  const calls: FetchCall[] = [];
  let modelsServed = false;
  let completionsIndex = 0;

  const fetchMock = vi.fn(async (url: string | URL, init: RequestInit = {}) => {
    const href = String(url);
    calls.push({ url: href, init });

    if (href.endsWith('/api/models')) {
      if (!modelsServed || responses.models) {
        modelsServed = true;
        return (
          responses.models ??
          new Response(JSON.stringify({ data: [{ id: 'qwen3.8-max' }, { id: 'qwen3.7-plus' }] }), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          })
        );
      }
    }

    if (href.includes('/api/v2/chats/new')) {
      return new Response(JSON.stringify({ success: true, data: { id: 'chat-1' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }

    if (href.includes('/api/v2/chat/completions')) {
      const list = responses.completions ?? [];
      const response = list[Math.min(completionsIndex, list.length - 1)];
      completionsIndex += 1;
      return response;
    }

    if (href.includes('/api/v2/chats/chat-1')) {
      return new Response(JSON.stringify({ success: true, data: { status: true } }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }

    throw new Error(`unexpected fetch: ${href}`);
  });

  return { fetchMock, calls };
}

function createSseResponse(body: string): Response {
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' }
  });
}

function createPunishResponse(): Response {
  return new Response(PUNISH_BODY, {
    status: 200,
    headers: { 'content-type': 'application/json' }
  });
}

function createModelsResponseWithAcwTc(): Response {
  const headers = new Headers({ 'content-type': 'application/json' });
  headers.append('set-cookie', 'acw_tc=ac11e02efixture;path=/;HttpOnly;Max-Age=1800');
  headers.append('set-cookie', 'x-ap=ap-southeast-5; Path=/; SameSite=lax');
  return new Response(JSON.stringify({ data: [{ id: 'qwen3.8-max' }] }), { status: 200, headers });
}

function findCall(calls: FetchCall[], fragment: string): FetchCall | undefined {
  return calls.find((call) => call.url.includes(fragment));
}

function headerValue(call: FetchCall | undefined, name: string): string {
  const headers = call?.init.headers as Record<string, string> | undefined;
  return headers?.[name] ?? '';
}

describe('flattenQwenMessages', () => {
  it('renders the conversation as a single prefixed transcript', () => {
    expect(
      flattenQwenMessages([
        { role: 'system', content: 'Be terse.' },
        { role: 'user', content: 'My favorite number is 42.' },
        { role: 'assistant', content: 'Noted.' },
        { role: 'user', content: 'What is it plus 1?' }
      ])
    ).toBe(
      '[System]: Be terse.\n[User]: My favorite number is 42.\n[Assistant]: Noted.\n[User]: What is it plus 1?'
    );
  });

  it('drops empty messages', () => {
    expect(flattenQwenMessages([{ role: 'user', content: '  ' }])).toBe('');
  });
});

describe('QwenWebProvider', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('requires a session credential', async () => {
    const provider = new QwenWebProvider({ baxiaTokenSource: createBaxiaSource() });
    await expect(
      provider.chatCompletion({ model: 'qwen3.7-plus', providerModel: 'qwen3.7-plus', messages: [] })
    ).rejects.toThrow(/QWEN_WEB_TOKEN/);
  });

  it('requires a baxia token source for completions', async () => {
    const { fetchMock } = createFetchRouter({});
    const provider = new QwenWebProvider({ fetch: fetchMock as unknown as typeof fetch });
    await expect(
      provider.chatCompletion({
        model: 'qwen3.7-plus',
        providerModel: 'qwen3.7-plus',
        credential: qwenCredential,
        messages: [{ role: 'user', content: 'hi' }]
      })
    ).rejects.toThrow(/anti-bot token source/);
  });

  it('lists models from /api/models with bearer auth', async () => {
    const { fetchMock, calls } = createFetchRouter({});
    const provider = new QwenWebProvider({ fetch: fetchMock as unknown as typeof fetch });

    const models = await provider.listModels({ credential: qwenCredential });

    expect(models).toEqual(['qwen3.8-max', 'qwen3.7-plus']);
    expect(headerValue(findCall(calls, '/api/models'), 'authorization')).toBe(
      'Bearer qwen-session-jwt'
    );
  });

  it('collects a buffered completion from the SSE stream and cleans up the chat', async () => {
    const baxia = createBaxiaSource();
    const { fetchMock, calls } = createFetchRouter({
      models: createModelsResponseWithAcwTc(),
      completions: [createSseResponse(QWEN_SSE_FIXTURE)]
    });
    const provider = new QwenWebProvider({
      fetch: fetchMock as unknown as typeof fetch,
      baxiaTokenSource: baxia
    });

    const result = await provider.chatCompletion({
      model: 'qwen3.7-plus',
      providerModel: 'qwen3.7-plus',
      credential: qwenCredential,
      messages: [{ role: 'user', content: 'hi' }]
    });

    expect(result.content).toBe('Hello world');
    expect(result.usage).toEqual({ inputTokens: 10, outputTokens: 13 });

    const completions = findCall(calls, '/api/v2/chat/completions');
    expect(headerValue(completions, 'bx-ua')).toBe('234!fixture-ua');
    expect(headerValue(completions, 'bx-umidtoken')).toBe('T2gAfixtureumidtoken0000000000');
    expect(headerValue(completions, 'source')).toBe('web');
    expect(headerValue(completions, 'cookie')).toContain('token=qwen-session-jwt');
    expect(headerValue(completions, 'cookie')).toContain('acw_tc=ac11e02efixture');

    const body = JSON.parse(String(completions?.init.body)) as {
      messages: Array<{ content: string; role: string }>;
      model: string;
    };
    expect(body.model).toBe('qwen3.7-plus');
    expect(body.messages).toHaveLength(1);
    expect(body.messages[0].content).toBe('[User]: hi');

    expect(findCall(calls, '/api/v2/chats/chat-1')?.init.method).toBe('DELETE');
  });

  it('streams role, reasoning deltas, content deltas, and a final stop chunk', async () => {
    const { fetchMock } = createFetchRouter({
      models: createModelsResponseWithAcwTc(),
      completions: [createSseResponse(QWEN_SSE_FIXTURE)]
    });
    const provider = new QwenWebProvider({
      fetch: fetchMock as unknown as typeof fetch,
      baxiaTokenSource: createBaxiaSource()
    });

    const events: Array<Record<string, unknown>> = [];
    for await (const event of provider.streamChatCompletion({
      model: 'qwen3.7-plus',
      providerModel: 'qwen3.7-plus',
      credential: qwenCredential,
      messages: [{ role: 'user', content: 'hi' }]
    })) {
      events.push(event.data as Record<string, unknown>);
    }

    const deltas = events.map((data) => data.choices[0].delta as Record<string, unknown>);
    const finishReasons = events.map((data) => data.choices[0].finish_reason);

    expect(deltas[0]).toEqual({ role: 'assistant', content: '' });
    // Cumulative summary_thought text is diffed into incremental reasoning.
    expect(deltas[1]).toEqual({ reasoning_content: 'Thinking part one.' });
    expect(deltas[2]).toEqual({ reasoning_content: ' And more.' });
    expect(deltas[3]).toEqual({ content: 'Hello' });
    expect(deltas[4]).toEqual({ content: ' world' });
    expect(deltas[5]).toEqual({});
    expect(finishReasons[5]).toBe('stop');
    expect(events[5].usage).toEqual({ prompt_tokens: 10, completion_tokens: 13 });
  });

  it('retries once with forced-fresh anti-bot clearance after a punish', async () => {
    const baxia = createBaxiaSource();
    const { fetchMock, calls } = createFetchRouter({
      models: createModelsResponseWithAcwTc(),
      completions: [createPunishResponse(), createSseResponse(QWEN_SSE_FIXTURE)]
    });
    const provider = new QwenWebProvider({
      fetch: fetchMock as unknown as typeof fetch,
      baxiaTokenSource: baxia
    });

    const result = await provider.chatCompletion({
      model: 'qwen3.7-plus',
      providerModel: 'qwen3.7-plus',
      credential: qwenCredential,
      messages: [{ role: 'user', content: 'hi' }]
    });

    expect(result.content).toBe('Hello world');
    expect(baxia.calls).toEqual([{ force: false }, { force: true }]);
    expect(calls.filter((call) => call.url.includes('/api/v2/chat/completions'))).toHaveLength(2);
  });

  it('surfaces an honest error when the punish persists after the retry', async () => {
    const { fetchMock } = createFetchRouter({
      models: createModelsResponseWithAcwTc(),
      completions: [createPunishResponse(), createPunishResponse()]
    });
    const provider = new QwenWebProvider({
      fetch: fetchMock as unknown as typeof fetch,
      baxiaTokenSource: createBaxiaSource()
    });

    await expect(
      provider.chatCompletion({
        model: 'qwen3.7-plus',
        providerModel: 'qwen3.7-plus',
        credential: qwenCredential,
        messages: [{ role: 'user', content: 'hi' }]
      })
    ).rejects.toThrow(QwenWebRiskControlError);
  });

  it('rejects mid-stream punish events with the risk-control error', async () => {
    const midStreamPunish = [
      'data: {"response.created":{"chat_id":"chat-1","response_id":"resp-1"}}',
      '',
      `data: ${PUNISH_BODY}`,
      '',
      ''
    ].join('\n');

    const { fetchMock } = createFetchRouter({
      models: createModelsResponseWithAcwTc(),
      completions: [createSseResponse(midStreamPunish), createSseResponse(QWEN_SSE_FIXTURE)]
    });
    const provider = new QwenWebProvider({
      fetch: fetchMock as unknown as typeof fetch,
      baxiaTokenSource: createBaxiaSource()
    });

    const result = await provider.chatCompletion({
      model: 'qwen3.7-plus',
      providerModel: 'qwen3.7-plus',
      credential: qwenCredential,
      messages: [{ role: 'user', content: 'hi' }]
    });

    // The mid-stream punish triggers the forced-refresh retry, which succeeds.
    expect(result.content).toBe('Hello world');
  });
});

/* ==========================================================================
 * Image generation — the t2i mode of the existing /api/v2 chat bridge
 * (captured live 2026-10-11, roadmap spec #11). Hermetic: every fetch rides
 * the injected mock (including the PUBLIC cdn.qwenlm.ai byte lane) and
 * anti-bot clearance comes from the stub Baxia source — no live network, no
 * browser, no .qwen-web-token.env.
 * ========================================================================== */

/**
 * Verbatim 2026-10-11 t2i SSE capture shape (ids swapped for c1/r1):
 * response.created → response.info keep-alive → THE image frame (delta
 * content IS the cdn URL, phase "image_gen", usage carrying width/height) →
 * the status:"finished" delta.
 */
function t2iSseBody(imageUrl: string): string {
  return [
    'data: {"response.created":{"chat_id":"c1","parent_id":"p1","response_id":"r1","response_index":"0"}}',
    '',
    'data: {"response.info":{"action":"keep_alive","chat_id":"c1","response_id":"r1","timestamp":1}}',
    '',
    `data: {"choices":[{"delta":{"role":"assistant","content":"${imageUrl}","phase":"image_gen","extra":{"output_image_hw":[[1536,2688]]},"status":"typing"}}],"response_id":"r1","usage":{"input_tokens":0,"output_tokens":0,"characters":0,"width":2688,"image_count":1,"height":1536},"timestamp":2}`,
    '',
    'data: {"choices":[{"delta":{"content":"","role":"assistant","status":"finished","phase":"image_gen"}}],"response_id":"r1"}',
    ''
  ].join('\n');
}

const T2I_URL_A = 'https://cdn.qwenlm.ai/output/u1/t2i/r1/1.png?key=k';
const T2I_URL_B = 'https://cdn.qwenlm.ai/output/u1/t2i/r1/2.png?key=k';
const QWEN_T2I_SSE_FIXTURE = t2iSseBody(T2I_URL_A);

/** The file's existing punish body, framed mid-t2i-stream. */
const T2I_PUNISH_SSE = [
  'data: {"response.created":{"chat_id":"c1","response_id":"r1"}}',
  '',
  `data: ${PUNISH_BODY}`,
  '',
  ''
].join('\n');

/** PNG magic (+ an ordinal byte) — distinct bytes make download order observable. */
const T2I_IMAGE_BYTES = Buffer.from('89504e470d0a1a0a', 'hex');
const T2I_IMAGE_BYTES_A = Buffer.from('89504e470d0a1a0a01', 'hex');
const T2I_IMAGE_BYTES_B = Buffer.from('89504e470d0a1a0a02', 'hex');

function streamFrom(body: string): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(body));
      controller.close();
    }
  });
}

async function collectT2i(
  events: AsyncIterable<QwenT2iResultEvent>
): Promise<QwenT2iResultEvent[]> {
  const collected: QwenT2iResultEvent[] = [];
  for await (const event of events) {
    collected.push(event);
  }
  return collected;
}

const baseImageRequest: ProviderImageGenerationRequest = {
  model: 'qwen-web/qwen-image',
  providerModel: QWEN_WEB_IMAGE_MODEL,
  credential: qwenCredential,
  prompt: 'fixture prompt'
};

/**
 * Stub-fetch router for the t2i lane: /api/models (the acw_tc bootstrap, as
 * in the chat harness), chats/new (queued ids), completions (queued
 * responses), the chat DELETE, and the PUBLIC cdn.qwenlm.ai download.
 * Anything else fails loudly.
 */
function createT2iFetchRouter(plan: {
  chatIds?: string[];
  completions: Response[];
  downloadFor?: (url: string, nth: number) => Response;
}) {
  const calls: FetchCall[] = [];
  let chatIndex = 0;
  let completionsIndex = 0;
  let downloadIndex = 0;

  const fetchMock = vi.fn(async (url: string | URL, init: RequestInit = {}) => {
    const href = String(url);
    calls.push({ url: href, init });

    if (href.endsWith('/api/models')) {
      return createModelsResponseWithAcwTc();
    }
    if (href.includes('/api/v2/chats/new')) {
      const id = plan.chatIds?.[chatIndex] ?? 'c1';
      chatIndex += 1;
      return new Response(JSON.stringify({ success: true, data: { id } }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api/v2/chat/completions')) {
      const response = plan.completions[completionsIndex];
      completionsIndex += 1;
      if (!response) {
        throw new Error(`unexpected extra completions call #${completionsIndex}`);
      }
      return response;
    }
    if (/\/api\/v2\/chats\/[^/]+$/.test(href)) {
      return new Response(JSON.stringify({ success: true, data: { status: true } }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.startsWith('https://cdn.qwenlm.ai/')) {
      const nth = downloadIndex;
      downloadIndex += 1;
      return plan.downloadFor
        ? plan.downloadFor(href, nth)
        : new Response(T2I_IMAGE_BYTES, { status: 200 });
    }
    throw new Error(`unexpected fetch: ${href}`);
  });

  return { fetchMock, calls };
}

describe('t2i frame builders', () => {
  it('builds the t2i chats/new body — the chat model on models, chat_type t2i, normal mode', () => {
    expect(createQwenT2iChatBody(1791720542866)).toMatchObject({
      chat_type: 't2i',
      chat_mode: 'normal',
      models: ['qwen3.7-plus'],
      timestamp: 1791720542866
    });
  });

  it('builds the t2i completions body — aspect in BOTH size slots, image model in extra.meta, Fast t2i feature_config', () => {
    const body = createQwenT2iCompletionsBody('c1', 'fixture prompt', '16:9', 1791720543000) as {
      size?: string;
      messages: Array<{
        chat_type: string;
        sub_chat_type: string;
        models: string[];
        content: string;
        feature_config: Record<string, unknown>;
        extra: { meta: Record<string, unknown> };
      }>;
    };

    const message = body.messages[0];
    expect(message.chat_type).toBe('t2i');
    expect(message.sub_chat_type).toBe('t2i');
    expect(message.models).toEqual(['qwen3.7-plus']);
    expect(message.content).toBe('fixture prompt');
    expect(message.extra.meta.model).toBe('qwen-image-2.0-pro');
    expect(message.extra.meta.size).toBe('16:9');
    expect(body.size).toBe('16:9');
    expect(message.feature_config.thinking_mode).toBe('Fast');
    expect(message.feature_config.thinking_enabled).toBe(false);
  });
});

describe('parseQwenT2iStream', () => {
  it('yields exactly one image event — created and keep-alive frames ignored', async () => {
    const events = await collectT2i(parseQwenT2iStream(streamFrom(QWEN_T2I_SSE_FIXTURE)));

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ url: T2I_URL_A, width: 2688, height: 1536 });
  });

  it('throws the risk-control error on an in-stream punish frame', async () => {
    await expect(
      collectT2i(parseQwenT2iStream(streamFrom(T2I_PUNISH_SSE)))
    ).rejects.toBeInstanceOf(QwenWebRiskControlError);
  });
});

describe('QwenWebProvider imageGeneration', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('generates one image end-to-end: t2i turn → cdn download → b64, chat deleted', async () => {
    const { fetchMock, calls } = createT2iFetchRouter({
      chatIds: ['c1'],
      completions: [createSseResponse(QWEN_T2I_SSE_FIXTURE)]
    });
    const provider = new QwenWebProvider({
      fetch: fetchMock as unknown as typeof fetch,
      baxiaTokenSource: createBaxiaSource()
    });

    const response = await provider.imageGeneration(baseImageRequest);

    expect(response.data).toEqual([{ b64_json: T2I_IMAGE_BYTES.toString('base64') }]);
    expect(Number.isInteger(response.created)).toBe(true);
    expect(response.created).toBeGreaterThan(0);

    // The completions body: the default 1:1 size plus the t2i markers.
    const completions = findCall(calls, '/api/v2/chat/completions');
    const body = JSON.parse(String(completions?.init.body)) as {
      size?: string;
      messages: Array<{
        chat_type: string;
        sub_chat_type: string;
        extra: { meta: Record<string, unknown> };
      }>;
    };
    expect(body.size).toBe('1:1');
    expect(body.messages[0].chat_type).toBe('t2i');
    expect(body.messages[0].sub_chat_type).toBe('t2i');
    expect(body.messages[0].extra.meta.model).toBe('qwen-image-2.0-pro');

    // The PUBLIC cdn byte lane was fetched and the t2i chat deleted.
    expect(calls.filter((call) => call.url.startsWith('https://cdn.qwenlm.ai/'))).toHaveLength(1);
    expect(findCall(calls, '/api/v2/chats/c1')?.init.method).toBe('DELETE');
  });

  it.each([
    ['1280x720', '16:9'],
    ['2048x2048', '1:1']
  ])('snaps size %s onto the t2i aspect %s', async (size, aspect) => {
    const { fetchMock, calls } = createT2iFetchRouter({
      completions: [createSseResponse(QWEN_T2I_SSE_FIXTURE)]
    });
    const provider = new QwenWebProvider({
      fetch: fetchMock as unknown as typeof fetch,
      baxiaTokenSource: createBaxiaSource()
    });

    await provider.imageGeneration({ ...baseImageRequest, size });

    const completions = findCall(calls, '/api/v2/chat/completions');
    const body = JSON.parse(String(completions?.init.body)) as {
      size?: string;
      messages: Array<{ extra: { meta: { size?: string } } }>;
    };
    expect(body.size).toBe(aspect);
    expect(body.messages[0].extra.meta.size).toBe(aspect);
  });

  it('refuses an unmappable size, listing the mappable sizes, before any fetch', async () => {
    const fetchSpy = vi.fn();
    const provider = new QwenWebProvider({
      fetch: fetchSpy as unknown as typeof fetch,
      baxiaTokenSource: createBaxiaSource()
    });

    const error = await provider
      .imageGeneration({ ...baseImageRequest, size: '999x999' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    // Names mappable sizes (both proven above).
    expect((error as Error).message).toMatch(/1280x720/);
    expect((error as Error).message).toMatch(/2048x2048/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('refuses quality before any fetch — the t2i composer has no quality knob', async () => {
    const fetchSpy = vi.fn();
    const provider = new QwenWebProvider({
      fetch: fetchSpy as unknown as typeof fetch,
      baxiaTokenSource: createBaxiaSource()
    });

    const error = await provider
      .imageGeneration({ ...baseImageRequest, quality: 'hd' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    expect((error as Error).message).toMatch(/quality/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each([0, 5, 1.5])(
    'rejects n %s before any fetch — n is served by sequential turns capped at 4',
    async (n) => {
      const fetchSpy = vi.fn();
      const provider = new QwenWebProvider({
        fetch: fetchSpy as unknown as typeof fetch,
        baxiaTokenSource: createBaxiaSource()
      });

      const error = await provider
        .imageGeneration({ ...baseImageRequest, n })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(InvalidRequestError);
      expect(fetchSpy).not.toHaveBeenCalled();
    }
  );

  it('refuses output_format before any fetch — upstream always serves PNG', async () => {
    const fetchSpy = vi.fn();
    const provider = new QwenWebProvider({
      fetch: fetchSpy as unknown as typeof fetch,
      baxiaTokenSource: createBaxiaSource()
    });

    const error = await provider
      .imageGeneration({ ...baseImageRequest, outputFormat: 'jpeg' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    expect((error as Error).message).toMatch(/format/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('refuses a providerModel other than qwen-image-2.0-pro before any fetch', async () => {
    const fetchSpy = vi.fn();
    const provider = new QwenWebProvider({
      fetch: fetchSpy as unknown as typeof fetch,
      baxiaTokenSource: createBaxiaSource()
    });

    const error = await provider
      .imageGeneration({
        ...baseImageRequest,
        model: 'qwen-web/qwen-image-3.0-pro',
        providerModel: 'qwen-image-3.0-pro'
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    // Names the only image model (NOT the requested 3.0-pro id).
    expect((error as Error).message).toMatch(/qwen-web\/qwen-image(?![\w-])/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('serves n=2 as two sequential t2i turns — order preserved, each chat deleted', async () => {
    const { fetchMock, calls } = createT2iFetchRouter({
      chatIds: ['c1', 'c2'],
      completions: [createSseResponse(t2iSseBody(T2I_URL_A)), createSseResponse(t2iSseBody(T2I_URL_B))],
      downloadFor: (_url, nth) =>
        new Response(nth === 0 ? T2I_IMAGE_BYTES_A : T2I_IMAGE_BYTES_B, { status: 200 })
    });
    const provider = new QwenWebProvider({
      fetch: fetchMock as unknown as typeof fetch,
      baxiaTokenSource: createBaxiaSource()
    });

    const response = await provider.imageGeneration({ ...baseImageRequest, n: 2 });

    expect(response.data).toEqual([
      { b64_json: T2I_IMAGE_BYTES_A.toString('base64') },
      { b64_json: T2I_IMAGE_BYTES_B.toString('base64') }
    ]);
    expect(calls.filter((call) => call.url.includes('/api/v2/chats/new'))).toHaveLength(2);
    expect(findCall(calls, '/api/v2/chats/c1')?.init.method).toBe('DELETE');
    expect(findCall(calls, '/api/v2/chats/c2')?.init.method).toBe('DELETE');
  });

  it('serves response_format url with the cdn URL and never touches the byte lane', async () => {
    const { fetchMock, calls } = createT2iFetchRouter({
      completions: [createSseResponse(QWEN_T2I_SSE_FIXTURE)]
    });
    const provider = new QwenWebProvider({
      fetch: fetchMock as unknown as typeof fetch,
      baxiaTokenSource: createBaxiaSource()
    });

    const response = await provider.imageGeneration({ ...baseImageRequest, responseFormat: 'url' });

    expect(response.data).toEqual([{ url: T2I_URL_A }]);
    expect(calls.filter((call) => call.url.startsWith('https://cdn.qwenlm.ai/'))).toHaveLength(0);
  });

  it('retries a punished turn once with forced-fresh clearance, then succeeds', async () => {
    const baxia = createBaxiaSource();
    const { fetchMock, calls } = createT2iFetchRouter({
      chatIds: ['c1', 'c2'],
      completions: [createPunishResponse(), createSseResponse(QWEN_T2I_SSE_FIXTURE)]
    });
    const provider = new QwenWebProvider({
      fetch: fetchMock as unknown as typeof fetch,
      baxiaTokenSource: baxia
    });

    const response = await provider.imageGeneration(baseImageRequest);

    expect(response.data).toEqual([{ b64_json: T2I_IMAGE_BYTES.toString('base64') }]);
    // One forced re-harvest after the punish, then the retry lands.
    expect(baxia.calls).toEqual([{ force: false }, { force: true }]);
    expect(calls.filter((call) => call.url.includes('/api/v2/chat/completions'))).toHaveLength(2);
  });

  it('rejects with the credential error before any model check or fetch', async () => {
    const fetchSpy = vi.fn();
    const provider = new QwenWebProvider({ fetch: fetchSpy as unknown as typeof fetch });

    await expect(
      provider.imageGeneration({
        ...baseImageRequest,
        credential: undefined,
        model: 'qwen-web/qwen-image-3.0-pro',
        providerModel: 'qwen-image-3.0-pro'
      })
    ).rejects.toThrow(/QWEN_WEB_TOKEN/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
