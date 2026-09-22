import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  QwenWebProvider,
  QwenWebRiskControlError,
  flattenQwenMessages
} from './qwen-web-provider.js';
import type { QwenBaxiaTokenSource } from './types.js';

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
