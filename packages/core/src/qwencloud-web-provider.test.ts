import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  QwencloudWebProvider,
  QwencloudWebRiskControlError,
  QwencloudWebUpstreamError,
  QwencloudWebWorkspaceError,
  extractQwencloudAccumulated,
  flattenQwencloudMessages,
  parseQwencloudWebSession
} from './qwencloud-web-provider.js';

const sessionCredential = {
  provider: 'qwencloud-web',
  type: 'api-key' as const,
  value: JSON.stringify({
    cookie: 'login_qwencloud_ticket=ticket-123; other=v',
    userAgent: 'TestAgent/1.0',
    bxUa: 'captured-ua',
    bxUmidToken: 'captured-umid',
    switchAgent: 1288460
  })
};

const baxiaSource = () => ({
  getTokens: vi.fn(async (request: { force?: boolean } = {}) => ({
    bxUa: request.force ? 'harvested-ua-fresh' : 'harvested-ua',
    bxUmidToken: 'harvested-umid'
  }))
});

const userInfoResponse = () =>
  new Response(JSON.stringify({ data: { secToken: 'sec-token-1' } }), {
    status: 200,
    headers: { 'content-type': 'application/json' }
  });

const accessTokenResponse = () =>
  new Response(JSON.stringify({ data: { DataV2: { data: { data: { accessToken: 'access-1' } } } } }), {
    status: 200,
    headers: { 'content-type': 'application/json' }
  });

function zeldaEvent(payload: unknown): string {
  return `data: ${JSON.stringify({ data: [{ type: 'JSON_TEXT', value: JSON.stringify(payload) }] })}\n\n`;
}

/**
 * Mirrors the live stream: reasoning accumulates at contentList index 0
 * (type DeepThink), the answer at index 1 (type Text), and the message's own
 * status flips to FINISHED on the last event.
 */
function thinkingEvent(text: string): string {
  return zeldaEvent({
    data: {
      messageList: [
        {
          status: 'RUNNING',
          usage: { input_tokens: 21, output_tokens: 5, total_tokens: 26 },
          contentList: [
            { jsonPath: '/contentList/0/type', content: 'DeepThink', type: 'text', empty: false },
            { jsonPath: '/contentList/0/content', content: text, type: 'text', empty: false },
            { jsonPath: '/contentList/0/status', content: 'RUNNING', type: 'text', empty: false }
          ]
        }
      ]
    }
  });
}

function answerEvent(text: string, status = 'RUNNING'): string {
  return zeldaEvent({
    data: {
      messageList: [
        {
          status,
          usage: { input_tokens: 21, output_tokens: 164, total_tokens: 185 },
          contentList: [
            { jsonPath: '/contentList/0/type', content: 'DeepThink', type: 'text', empty: false },
            { jsonPath: '/contentList/0/content', content: 'Let me think', type: 'text', empty: false },
            { jsonPath: '/contentList/0/status', content: 'FINISHED', type: 'text', empty: false },
            { jsonPath: '/contentList/1/type', content: 'Text', type: 'text', empty: false },
            { jsonPath: '/contentList/1/content', content: text, type: 'text', empty: false }
          ]
        }
      ]
    }
  });
}

function sseResponse(events: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) {
        controller.enqueue(encoder.encode(event));
      }
      controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));
      controller.close();
    }
  });
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

const happyChatResponse = () =>
  sseResponse([
    thinkingEvent('Let me'),
    thinkingEvent('Let me think'),
    answerEvent('Hello'),
    answerEvent('Hello world', 'FINISHED')
  ]);

interface FetchCall {
  url: string;
  init?: RequestInit;
}

/** Routes requests by URL; each route pops one queued Response (or a factory). */
function routingFetch(routes: Array<{ url: string; responses: Array<Response | (() => Response)> }>) {
  const calls: FetchCall[] = [];
  const queues = new Map(routes.map((route) => [route.url, [...route.responses]]));

  const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit): Promise<Response> => {
    const key = String(url);
    calls.push({ url: key, init });
    const queue = queues.get(key.replace(/[?].*$/, '')) ?? queues.get(key);
    if (!queue || queue.length === 0) {
      return new Response(JSON.stringify({ error: 'unexpected fetch', url: key }), { status: 500 });
    }
    const next = queue.shift()!;
    return typeof next === 'function' ? next() : next;
  });

  return { fetchMock, calls };
}

const USER_INFO_URL = 'https://home.qwencloud.com/tool/user/info.json';
const TOKEN_URL =
  'https://cs-data.qwencloud.com/data/api.json?product=sfm_bailian&action=IntlBroadScopeAspnGateway&api=zeldaEasy.cornerstoneStreamGateway.streamGatewayConsoleService.generateAccessToken';
const CHAT_URL = 'https://cs-stream.qwencloud.com/sse/console4Json/access-1';

async function collectStream(
  provider: QwencloudWebProvider,
  request: Parameters<QwencloudWebProvider['streamChatCompletion']>[0]
) {
  const events = [];
  for await (const event of provider.streamChatCompletion(request)) {
    events.push(event);
  }
  return events;
}

const baseRequest = {
  model: 'qwencloud-web/qwen3.7-plus',
  providerModel: 'qwen3.7-plus',
  credential: sessionCredential,
  messages: [
    { role: 'system', content: 'You are helpful.' },
    { role: 'user', content: 'Say hello.' }
  ]
};

describe('parseQwencloudWebSession', () => {
  it('parses the login-capture JSON blob', () => {
    const session = parseQwencloudWebSession(sessionCredential.value);
    expect(session.cookie).toBe('login_qwencloud_ticket=ticket-123; other=v');
    expect(session.userAgent).toBe('TestAgent/1.0');
    expect(session.bxUa).toBe('captured-ua');
    expect(session.bxUmidToken).toBe('captured-umid');
    expect(session.switchAgent).toBe(1288460);
  });

  it('accepts tenantId as an alias for switchAgent', () => {
    const session = parseQwencloudWebSession(
      JSON.stringify({ cookie: 'login_qwencloud_ticket=t', tenantId: '4242' })
    );
    expect(session.switchAgent).toBe(4242);
  });

  it('parses an ExtremeRouter-style pasted credential', () => {
    const session = parseQwencloudWebSession(
      'cookie=login_qwencloud_ticket=t; bx-ua=ua-1; bx-umidtoken=umid-1'
    );
    expect(session.cookie).toBe('login_qwencloud_ticket=t;');
    expect(session.bxUa).toBe('ua-1');
    expect(session.bxUmidToken).toBe('umid-1');
  });

  it('parses a bare cookie or a Cookie: header prefix', () => {
    expect(parseQwencloudWebSession('login_qwencloud_ticket=t').cookie).toBe('login_qwencloud_ticket=t');
    expect(parseQwencloudWebSession('Cookie: login_qwencloud_ticket=t').cookie).toBe(
      'login_qwencloud_ticket=t'
    );
  });
});

describe('extractQwencloudAccumulated', () => {
  it('splits reasoning (index 0) from the answer (index 1) and detects FINISHED', () => {
    const thinking = JSON.parse(
      JSON.stringify({
        data: {
          messageList: [
            {
              status: 'RUNNING',
              contentList: [
                { jsonPath: '/contentList/0/type', content: 'DeepThink' },
                { jsonPath: '/contentList/0/content', content: 'thinking hard' },
                { jsonPath: '/contentList/0/status', content: 'RUNNING' }
              ]
            }
          ]
        }
      })
    );
    expect(extractQwencloudAccumulated(thinking)).toEqual({
      content: '',
      reasoning: 'thinking hard',
      isDone: false
    });

    const done = JSON.parse(
      JSON.stringify({
        data: {
          messageList: [
            {
              status: 'COMPLETE',
              usage: { input_tokens: 13, output_tokens: 7, total_tokens: 20 },
              contentList: [
                { jsonPath: '/contentList/0/type', content: 'DeepThink' },
                { jsonPath: '/contentList/0/content', content: 'thinking hard' },
                { jsonPath: '/contentList/0/status', content: 'FINISHED' },
                { jsonPath: '/contentList/1/type', content: 'Text' },
                { jsonPath: '/contentList/1/content', content: 'the answer' }
              ]
            }
          ]
        }
      })
    );
    expect(extractQwencloudAccumulated(done)).toEqual({
      content: 'the answer',
      reasoning: 'thinking hard',
      isDone: true,
      usage: { inputTokens: 13, outputTokens: 7 }
    });
  });
});

describe('QwencloudWebProvider', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('walks the full handshake and translates accumulated SSE into deltas', async () => {
    const baxia = baxiaSource();
    const { fetchMock, calls } = routingFetch([
      { url: USER_INFO_URL, responses: [userInfoResponse] },
      { url: TOKEN_URL, responses: [accessTokenResponse] },
      { url: CHAT_URL, responses: [happyChatResponse] }
    ]);
    const provider = new QwencloudWebProvider({ fetch: fetchMock, baxiaTokenSource: baxia });

    const events = await collectStream(provider, baseRequest);

    const chunks = events.map((event) => event.data as Record<string, unknown>);
    expect(chunks.map((chunk) => chunk.choices)).toEqual([
      [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }],
      [{ index: 0, delta: { reasoning_content: 'Let me' }, finish_reason: null }],
      [{ index: 0, delta: { reasoning_content: ' think' }, finish_reason: null }],
      [{ index: 0, delta: { content: 'Hello' }, finish_reason: null }],
      [{ index: 0, delta: { content: ' world' }, finish_reason: null }],
      [{ index: 0, delta: {}, finish_reason: 'stop' }]
    ]);
    expect(chunks[5].usage).toEqual({ prompt_tokens: 21, completion_tokens: 164 });

    // Token request carries the cookie, sec token, and harvested Baxia clearance.
    const tokenCall = calls.find((call) => call.url.startsWith('https://cs-data.qwencloud.com'));
    expect(tokenCall?.init?.headers).toMatchObject({
      'bx-ua': 'harvested-ua',
      'bx-umidtoken': 'harvested-umid',
      cookie: 'login_qwencloud_ticket=ticket-123; other=v'
    });
    const tokenBody = new URLSearchParams(String(tokenCall?.init?.body));
    expect(tokenBody.get('product')).toBe('sfm_bailian');
    expect(tokenBody.get('action')).toBe('IntlBroadScopeAspnGateway');
    expect(tokenBody.get('sec_token')).toBe('sec-token-1');
    expect(tokenBody.get('region')).toBe('ap-southeast-1');
    const tokenParams = JSON.parse(tokenBody.get('params')!);
    expect(tokenParams.Data.accessTokenRequest).toEqual({ source: '', scene: 'qianwen_ai' });
    expect(tokenParams.Data.cornerstoneParam).toMatchObject({
      domain: 'www.qwencloud.com',
      consoleSite: 'QWENCLOUD',
      productCode: 'p_efm',
      switchAgent: 1288460
    });

    // Chat request carries the predict RPC with the flattened conversation.
    const chatCall = calls.find((call) => call.url.startsWith('https://cs-stream.qwencloud.com'));
    const chatBody = JSON.parse(String(chatCall?.init?.body)) as {
      data: Array<{ value: string }>;
    };
    const inner = JSON.parse(chatBody.data[0].value);
    expect(inner.Api).toBe('zeldaEasy.bmp.agentPredictRpcService.predict');
    expect(inner.cornerstoneParam.switchAgent).toBe(1288460);
    expect(inner.Data.predictRequest.modelId).toBe('qwen3.7-plus');
    expect(inner.Data.predictRequest.contentList).toEqual([
      { type: 'text', content: flattenQwencloudMessages(baseRequest.messages) }
    ]);
    expect(inner.Data.predictRequest.predictConfig).toEqual({
      chatType: 't2t',
      modelParam: {
        top_p: 0.8,
        enable_thinking: true,
        temperature: 0.7,
        result_format: 'message',
        thinking_budget: 4000,
        enable_search: false
      }
    });
    expect(chatCall?.init?.headers).toMatchObject({ accept: 'text/event-stream' });
  });

  it('flattens the conversation with role prefixes', () => {
    expect(
      flattenQwencloudMessages([
        { role: 'system', content: 'You are helpful.' },
        { role: 'user', content: 'Hi' },
        { role: 'assistant', content: 'Hello' },
        { role: 'user', content: 'Bye' }
      ])
    ).toBe('[System]: You are helpful.\n[User]: Hi\n[Assistant]: Hello\n[User]: Bye');
  });

  it('reuses a cached access token across requests', async () => {
    const baxia = baxiaSource();
    const { fetchMock, calls } = routingFetch([
      { url: USER_INFO_URL, responses: [userInfoResponse, userInfoResponse] },
      { url: TOKEN_URL, responses: [accessTokenResponse] },
      { url: CHAT_URL, responses: [happyChatResponse, happyChatResponse] }
    ]);
    const provider = new QwencloudWebProvider({ fetch: fetchMock, baxiaTokenSource: baxia });

    await collectStream(provider, baseRequest);
    await collectStream(provider, baseRequest);

    expect(calls.filter((call) => call.url.startsWith('https://cs-data.qwencloud.com'))).toHaveLength(1);
    expect(calls.filter((call) => call.url.startsWith('https://cs-stream.qwencloud.com'))).toHaveLength(2);
  });

  it('reports a workspace rejection immediately, without a retry', async () => {
    const { fetchMock, calls } = routingFetch([
      { url: USER_INFO_URL, responses: [userInfoResponse] },
      {
        url: TOKEN_URL,
        responses: [
          () =>
            new Response(
              JSON.stringify({
                code: '200',
                data: { success: false, errorCode: 'BailianGateway.Workspace.NotAuthorised' }
              }),
              { status: 200, headers: { 'content-type': 'application/json' } }
            )
        ]
      }
    ]);
    const provider = new QwencloudWebProvider({ fetch: fetchMock, baxiaTokenSource: baxiaSource() });

    let thrown: unknown;
    await collectStream(provider, baseRequest).catch((error) => {
      thrown = error;
    });
    expect(thrown).toBeInstanceOf(QwencloudWebWorkspaceError);
    expect((thrown as Error).message).toContain('auth:qwencloud-web');
    // user info + one token attempt only: a wrong workspace id never recovers.
    expect(calls).toHaveLength(2);
  });

  it('falls back to login-captured Baxia clearance when no harvester is wired', async () => {
    const { fetchMock, calls } = routingFetch([
      { url: USER_INFO_URL, responses: [userInfoResponse] },
      { url: TOKEN_URL, responses: [accessTokenResponse] },
      { url: CHAT_URL, responses: [happyChatResponse] }
    ]);
    const provider = new QwencloudWebProvider({ fetch: fetchMock });

    await collectStream(provider, baseRequest);

    const tokenCall = calls.find((call) => call.url.startsWith('https://cs-data.qwencloud.com'));
    expect(tokenCall?.init?.headers).toMatchObject({
      'bx-ua': 'captured-ua',
      'bx-umidtoken': 'captured-umid'
    });
  });

  it('reports an expired session immediately when user info rejects the cookie', async () => {
    const { fetchMock, calls } = routingFetch([
      { url: USER_INFO_URL, responses: [() => new Response('unauthorized', { status: 401 })] }
    ]);
    const provider = new QwencloudWebProvider({ fetch: fetchMock, baxiaTokenSource: baxiaSource() });

    await expect(collectStream(provider, baseRequest)).rejects.toThrow('auth:qwencloud-web');
    // No retry: one user-info call, nothing else.
    expect(calls).toHaveLength(1);
  });

  it('retries a rejected stream access token once, then blames the session', async () => {
    const { fetchMock, calls } = routingFetch([
      { url: USER_INFO_URL, responses: [userInfoResponse, userInfoResponse] },
      { url: TOKEN_URL, responses: [accessTokenResponse, accessTokenResponse] },
      {
        url: CHAT_URL,
        responses: [
          () => new Response('forbidden', { status: 403 }),
          () => new Response('forbidden', { status: 403 })
        ]
      }
    ]);
    const provider = new QwencloudWebProvider({ fetch: fetchMock, baxiaTokenSource: baxiaSource() });

    await expect(collectStream(provider, baseRequest)).rejects.toThrow(
      'the stream endpoint rejected a fresh access token'
    );
    expect(calls.filter((call) => call.url.startsWith('https://cs-stream.qwencloud.com'))).toHaveLength(2);
  });

  it('treats a 400 MESSAGE_INVALID stream answer as a rejected access token', async () => {
    const { fetchMock } = routingFetch([
      { url: USER_INFO_URL, responses: [userInfoResponse, userInfoResponse] },
      { url: TOKEN_URL, responses: [accessTokenResponse, accessTokenResponse] },
      {
        url: CHAT_URL,
        responses: [
          () =>
            new Response(JSON.stringify({ success: false, code: 'MESSAGE_INVALID' }), {
              status: 400,
              headers: { 'content-type': 'application/json' }
            }),
          () => happyChatResponse()
        ]
      }
    ]);
    const provider = new QwencloudWebProvider({ fetch: fetchMock, baxiaTokenSource: baxiaSource() });

    // The retry mints a fresh token and the second attempt succeeds.
    const events = await collectStream(provider, baseRequest);
    const chunks = events.map((event) => event.data as { choices?: Array<{ delta?: { content?: string } }> });
    expect(chunks.at(-1)?.choices?.[0]?.finish_reason).toBe('stop');
  });

  it('forces a Baxia re-harvest and classifies persistent token failures as risk control', async () => {
    const baxia = baxiaSource();
    const { fetchMock, calls } = routingFetch([
      { url: USER_INFO_URL, responses: [userInfoResponse, userInfoResponse] },
      {
        url: TOKEN_URL,
        responses: [
          () => new Response(JSON.stringify({ code: 'RGV587_ERROR' }), { status: 403 }),
          () => new Response('blocked again', { status: 403 })
        ]
      }
    ]);
    const provider = new QwencloudWebProvider({ fetch: fetchMock, baxiaTokenSource: baxia });

    let thrown: unknown;
    await collectStream(provider, baseRequest).catch((error) => {
      thrown = error;
    });
    expect(thrown).toBeInstanceOf(QwencloudWebRiskControlError);
    expect((thrown as Error).message).toContain('risk control');
    expect(baxia.getTokens).toHaveBeenCalledWith({ force: true });
  });

  it('buffers a non-streaming completion from the SSE stream', async () => {
    const { fetchMock } = routingFetch([
      { url: USER_INFO_URL, responses: [userInfoResponse] },
      { url: TOKEN_URL, responses: [accessTokenResponse] },
      { url: CHAT_URL, responses: [happyChatResponse] }
    ]);
    const provider = new QwencloudWebProvider({ fetch: fetchMock });

    const result = await provider.chatCompletion(baseRequest);

    expect(result.content).toBe('Hello world');
    expect(result.model).toBe('qwen3.7-plus');
    expect(result.usage).toEqual({ inputTokens: 21, outputTokens: 164 });
  });

  it('closes a stream that ends without a FINISHED status', async () => {
    const { fetchMock } = routingFetch([
      { url: USER_INFO_URL, responses: [userInfoResponse] },
      { url: TOKEN_URL, responses: [accessTokenResponse] },
      { url: CHAT_URL, responses: [() => sseResponse([answerEvent('partial')])] }
    ]);
    const provider = new QwencloudWebProvider({ fetch: fetchMock });

    const events = await collectStream(provider, baseRequest);
    const chunks = events.map((event) => event.data as { choices?: Array<{ finish_reason?: string | null }> });
    expect(chunks.at(-1)?.choices?.[0]?.finish_reason).toBe('stop');
  });

  it('surfaces a WAF challenge body from the stream endpoint as risk control', async () => {
    const punishHtml = '<html>rgv587_flag captcha</html>';
    const { fetchMock } = routingFetch([
      { url: USER_INFO_URL, responses: [userInfoResponse] },
      { url: TOKEN_URL, responses: [accessTokenResponse] },
      {
        url: CHAT_URL,
        responses: [
          () => new Response(punishHtml, { status: 200, headers: { 'content-type': 'text/html' } }),
          () => new Response(punishHtml, { status: 200, headers: { 'content-type': 'text/html' } })
        ]
      }
    ]);
    const provider = new QwencloudWebProvider({ fetch: fetchMock, baxiaTokenSource: baxiaSource() });

    await expect(collectStream(provider, baseRequest)).rejects.toThrow('risk control');
  });

  it('surfaces the platform error envelope instead of an empty answer', async () => {
    const { fetchMock, calls } = routingFetch([
      { url: USER_INFO_URL, responses: [userInfoResponse] },
      { url: TOKEN_URL, responses: [accessTokenResponse] },
      {
        url: CHAT_URL,
        responses: [
          () =>
            sseResponse([
              zeldaEvent({
                code: '10042000',
                codeEnum: 'BenchmarkPlatform.AlgoError.InvokeError',
                message: '模型调用出错',
                messageDetails: [
                  JSON.stringify({ code: 'InvalidParameter', message: 'url error, please check url！' })
                ],
                requestId: 'x',
                success: false
              })
            ])
        ]
      }
    ]);
    const provider = new QwencloudWebProvider({ fetch: fetchMock, baxiaTokenSource: baxiaSource() });

    let thrown: unknown;
    await collectStream(provider, baseRequest).catch((error) => {
      thrown = error;
    });
    expect(thrown).toBeInstanceOf(QwencloudWebUpstreamError);
    expect((thrown as Error).message).toContain('BenchmarkPlatform.AlgoError.InvokeError');
    expect((thrown as Error).message).toContain('url error');
    // Deterministic upstream failure: exactly one attempt, no retry.
    expect(calls.filter((call) => call.url.startsWith('https://cs-stream.qwencloud.com'))).toHaveLength(1);
  });

  it('throws a helpful error when the session credential is missing', async () => {
    const provider = new QwencloudWebProvider({ fetch: vi.fn() });

    await expect(
      collectStream(provider, { ...baseRequest, credential: undefined })
    ).rejects.toThrow('QWENCLOUD_WEB_SESSION');
  });
});
