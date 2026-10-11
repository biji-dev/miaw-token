import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  QWENCLOUD_WEB_IMAGE_MODEL,
  QWENCLOUD_WEB_IMAGE_POLL_INTERVAL_MS,
  QwencloudWebProvider,
  QwencloudWebRiskControlError,
  QwencloudWebSessionExpiredError,
  QwencloudWebUpstreamError,
  QwencloudWebWorkspaceError,
  createQwencloudImagePredictRequest,
  extractQwencloudAccumulated,
  extractQwencloudImageUrls,
  flattenQwencloudMessages,
  parseQwencloudWebSession
} from './qwencloud-web-provider.js';
import { InvalidRequestError } from './errors.js';
import type { OpenAIImagesResponse, ProviderImageGenerationRequest } from './types.js';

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

/* ==========================================================================
 * Image generation — the /try-ai "Image Generation" scene (live capture
 * 2026-10-11, roadmap spec #11): a zelda async task + poll on the SAME
 * form-encoded console gateway as the chat handshake, NO cs-stream token.
 * Hermetic: every POST rides the injected mock, routed by the `api=` query
 * param; the PUBLIC dashscope byte lane is stubbed; the poll cadence is
 * driven on vitest fake timers — no live network, no browser, no
 * .qwencloud-web-token.env.
 * ========================================================================== */

const IMAGE_URL_0 =
  'https://dashscope-463f.oss-accelerate.aliyuncs.com/1d/d6/x/qwen_image3_serving_output_0.png?Expires=1&Signature=s';
const IMAGE_URL_1 =
  'https://dashscope-463f.oss-accelerate.aliyuncs.com/1d/d6/x/qwen_image3_serving_output_1.png?Expires=1&Signature=s';

/**
 * Verbatim 2026-10-11 SUCCEEDED responseCard: debugInfo.response holds the
 * upstream DashScope envelope as a JSON STRING (double-parsed) with one
 * {type:"image"} entry per image (n=2 here) plus output width/height.
 */
const QWENCLOUD_T2I_FINAL_CARD = {
  requestTime: 2,
  sentenceList: [] as unknown[],
  streamEnd: true,
  assetIds: ['a1'],
  taskId: 't1',
  status: 'SUCCEEDED',
  debugInfo: {
    request: '{"input":{}}',
    response: JSON.stringify({
      output: {
        choices: [
          {
            message: {
              content: [
                { type: 'image', image: IMAGE_URL_0 },
                { type: 'image', image: IMAGE_URL_1 }
              ],
              role: 'assistant'
            },
            finish_reason: 'stop'
          }
        ],
        rewrite_status: 'success'
      },
      usage: { output_image_count: 2, output_width: 2048, output_height: 2048 },
      request_id: 'r1'
    })
  }
};

const QWENCLOUD_T2I_RUNNING_PAYLOAD = {
  responseCard: { taskId: 't1', status: 'RUNNING' },
  msgId: 't1'
};

/** PNG magic (+1 ordinal byte) — distinct bytes make download order observable. */
function qwencloudImageBytes(nth: number) {
  const bytes = new Uint8Array(9);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, nth]);
  return bytes;
}

function qwencloudImageB64(nth: number): string {
  return Buffer.from(qwencloudImageBytes(nth)).toString('base64');
}

/** The zelda console-gateway success envelope — the payload lands at
 * data.DataV2.data.data, as the wire answers every image-scene RPC. */
function zeldaEnvelope(api: string, payload: unknown): string {
  return JSON.stringify({
    code: '200',
    data: {
      DataV2: {
        ret: ['SUCCESS::ok'],
        data: {
          code: '200',
          data: payload,
          success: true,
          httpStatus: 200,
          errorCode: '',
          api,
          errorMsg: ''
        },
        success: true
      },
      success: true
    },
    httpStatusCode: '200',
    successResponse: true
  });
}

const IMAGE_SESSION_API = 'zeldaEasy.bmp.agentSessionRpcService.createApi';
const IMAGE_SESSION_TAB_API = 'zeldaEasy.bmp.agentSessionTabRpcService.create';
const IMAGE_CREATE_TASK_API = 'zeldaEasy.bmp.modelPredictRpcService.createAsyncPredictTask';
const IMAGE_GET_TASK_API = 'zeldaEasy.bmp.modelPredictRpcService.getAsyncPredictTask';

/** The happy-path console-gateway plan: createApi → tab create → the async
 * task, then poll 1 RUNNING and poll 2 the SUCCEEDED card. */
function happyImagePlan() {
  return {
    createApi: { sessionId: 's1' },
    tabCreate: { code: 'tab1' },
    createTask: QWENCLOUD_T2I_RUNNING_PAYLOAD,
    polls: [QWENCLOUD_T2I_RUNNING_PAYLOAD, { responseCard: QWENCLOUD_T2I_FINAL_CARD, msgId: 't1' }]
  };
}

/** Stub-fetch router for the image scene: the user-info sec-token GET, every
 * console RPC routed by the `api=` query param, and the PUBLIC dashscope
 * download. Anything else fails loudly. */
function createImageGatewayFetch(plan: {
  createApi: unknown;
  tabCreate: unknown;
  createTask: unknown;
  polls: unknown[];
}) {
  const calls: FetchCall[] = [];
  const downloads: string[] = [];
  let pollIndex = 0;

  const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit): Promise<Response> => {
    const href = String(url);
    calls.push({ url: href, init });

    if (href.startsWith(USER_INFO_URL)) {
      return userInfoResponse();
    }
    if (href.startsWith('https://cs-data.qwencloud.com/data/api.json')) {
      const api = new URL(href).searchParams.get('api') ?? '';
      let payload: unknown;
      if (api === IMAGE_SESSION_API) {
        payload = plan.createApi;
      } else if (api === IMAGE_SESSION_TAB_API) {
        payload = plan.tabCreate;
      } else if (api === IMAGE_CREATE_TASK_API) {
        payload = plan.createTask;
      } else if (api === IMAGE_GET_TASK_API) {
        payload = plan.polls[Math.min(pollIndex, plan.polls.length - 1)];
        pollIndex += 1;
      } else {
        throw new Error(`unexpected console api: ${api}`);
      }
      return new Response(zeldaEnvelope(api, payload), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.startsWith('https://dashscope-')) {
      downloads.push(href);
      return new Response(qwencloudImageBytes(downloads.length), {
        status: 200,
        headers: { 'content-type': 'image/png' }
      });
    }
    throw new Error(`unexpected fetch: ${href}`);
  });

  return { fetchMock, calls, downloads };
}

/** Runs an imageGeneration call on vitest fake timers, advancing the clock
 * across the provider's poll cadence (first poll ~3 s, then the exported 5 s
 * interval) — the provider's delay() is deliberately fetch-independent so
 * faked clocks stay in charge. Rejections propagate to the caller. */
async function withPollClock(
  run: () => Promise<OpenAIImagesResponse>
): Promise<OpenAIImagesResponse> {
  vi.useFakeTimers();
  try {
    const pending = run();
    // Early rejections (refusals, upstream errors) would surface as unhandled
    // rejections while only clock advances are being awaited below.
    void pending.catch(() => {});
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(3_000); // the provider's private first-poll delay
    await vi.advanceTimersByTimeAsync(QWENCLOUD_WEB_IMAGE_POLL_INTERVAL_MS);
    return await pending;
  } finally {
    vi.useRealTimers();
  }
}

function formBodyOfCall(call: FetchCall | undefined): URLSearchParams {
  return new URLSearchParams(String(call?.init?.body));
}

function consoleCalls(calls: FetchCall[], api: string): FetchCall[] {
  return calls.filter(
    (call) =>
      call.url.startsWith('https://cs-data.qwencloud.com') &&
      new URL(call.url).searchParams.get('api') === api
  );
}

const baseImageRequest: ProviderImageGenerationRequest = {
  model: 'qwencloud-web/qwen-image-3.0-pro',
  providerModel: QWENCLOUD_WEB_IMAGE_MODEL,
  credential: sessionCredential,
  prompt: 'fixture prompt'
};

describe('createQwencloudImagePredictRequest', () => {
  it('builds the async predict task — IG scene markers, t2t chatType, verbatim modelParam', () => {
    const predictRequest = createQwencloudImagePredictRequest({
      prompt: 'fixture prompt',
      sizeValue: '2048*2048',
      n: 2,
      sessionId: 's1',
      tabCode: 'tab1',
      chatLogCode: 'log-1'
    });

    expect(predictRequest).toMatchObject({
      modelId: QWENCLOUD_WEB_IMAGE_MODEL,
      sessionId: 's1',
      tabCode: 'tab1',
      contentList: [{ type: 'text', content: 'fixture prompt' }],
      predictConfig: {
        chatType: 't2t',
        modelParam: { size: '2048*2048', n: 2, prompt_extend: true }
      },
      modelTypeIds: ['IG'],
      source: 'CHAT',
      chatLogCode: 'log-1'
    });
  });
});

describe('extractQwencloudImageUrls', () => {
  it('collects the dashscope image urls in order with the upstream width/height', () => {
    const result = extractQwencloudImageUrls(QWENCLOUD_T2I_FINAL_CARD);

    expect(result.urls).toEqual([IMAGE_URL_0, IMAGE_URL_1]);
    expect(result.width).toBe(2048);
    expect(result.height).toBe(2048);
  });

  it('refuses a card without an image payload instead of fabricating urls', () => {
    expect(() => extractQwencloudImageUrls({ taskId: 't1', status: 'RUNNING' })).toThrow(
      /without an image payload/
    );
  });
});

describe('QwencloudWebProvider imageGeneration', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('generates two images end-to-end: session → tab → async task → poll → dashscope b64 downloads', async () => {
    const { fetchMock, calls, downloads } = createImageGatewayFetch(happyImagePlan());
    const provider = new QwencloudWebProvider({ fetch: fetchMock, baxiaTokenSource: baxiaSource() });

    const response = await withPollClock(() =>
      provider.imageGeneration({ ...baseImageRequest, n: 2 })
    );

    expect(response.data).toEqual([
      { b64_json: qwencloudImageB64(1) },
      { b64_json: qwencloudImageB64(2) }
    ]);
    expect(Number.isInteger(response.created)).toBe(true);
    expect(downloads).toEqual([IMAGE_URL_0, IMAGE_URL_1]);

    // The user-info sec-token GET happened, and the console RPCs carry the
    // sec token + the session's switchAgent in the form body.
    expect(calls.find((call) => call.url.startsWith(USER_INFO_URL))).toBeDefined();
    const form = formBodyOfCall(consoleCalls(calls, IMAGE_SESSION_API)[0]);
    expect(form.get('sec_token')).toBe('sec-token-1');
    const params = JSON.parse(form.get('params')!) as {
      Data: { cornerstoneParam: Record<string, unknown> };
    };
    expect(params.Data.cornerstoneParam.switchAgent).toBe(1288460);

    // The async task carries the native n and the scene markers.
    const taskParams = JSON.parse(
      formBodyOfCall(consoleCalls(calls, IMAGE_CREATE_TASK_API)[0]).get('params')!
    ) as { Data: { predictRequest: Record<string, unknown> } };
    expect(taskParams.Data.predictRequest).toMatchObject({
      modelId: QWENCLOUD_WEB_IMAGE_MODEL,
      contentList: [{ type: 'text', content: 'fixture prompt' }],
      predictConfig: { modelParam: { size: 'auto', n: 2, prompt_extend: true } }
    });

    // The poll rides the same predictRequest + msgId/taskId.
    const pollCalls = consoleCalls(calls, IMAGE_GET_TASK_API);
    expect(pollCalls).toHaveLength(2);
    const pollParams = JSON.parse(formBodyOfCall(pollCalls[0]).get('params')!) as {
      Data: { predictRequest: Record<string, unknown> };
    };
    expect(pollParams.Data.predictRequest).toMatchObject({ msgId: 't1', taskId: 't1' });
  });

  it('maps size 2048x2048 onto the scene asterisk grid', async () => {
    const { fetchMock, calls } = createImageGatewayFetch(happyImagePlan());
    const provider = new QwencloudWebProvider({ fetch: fetchMock, baxiaTokenSource: baxiaSource() });

    await withPollClock(() => provider.imageGeneration({ ...baseImageRequest, size: '2048x2048' }));

    const taskParams = JSON.parse(
      formBodyOfCall(consoleCalls(calls, IMAGE_CREATE_TASK_API)[0]).get('params')!
    ) as { Data: { predictRequest: { predictConfig: { modelParam: Record<string, unknown> } } } };
    expect(taskParams.Data.predictRequest.predictConfig.modelParam.size).toBe('2048*2048');
  });

  it('defaults size to auto when omitted', async () => {
    const { fetchMock, calls } = createImageGatewayFetch(happyImagePlan());
    const provider = new QwencloudWebProvider({ fetch: fetchMock, baxiaTokenSource: baxiaSource() });

    await withPollClock(() => provider.imageGeneration(baseImageRequest));

    const taskParams = JSON.parse(
      formBodyOfCall(consoleCalls(calls, IMAGE_CREATE_TASK_API)[0]).get('params')!
    ) as { Data: { predictRequest: { predictConfig: { modelParam: Record<string, unknown> } } } };
    expect(taskParams.Data.predictRequest.predictConfig.modelParam.size).toBe('auto');
  });

  it('refuses an unmappable size, listing the five grids, before any fetch', async () => {
    const fetchSpy = vi.fn();
    const provider = new QwencloudWebProvider({ fetch: fetchSpy as unknown as typeof fetch });

    const error = await provider
      .imageGeneration({ ...baseImageRequest, size: '1024x1024' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    // Names the mappable grids (key and value notations both tolerated).
    expect((error as Error).message).toMatch(/2688[x*]1536/);
    expect((error as Error).message).toMatch(/2048[x*]2048/);
    expect((error as Error).message).toMatch(/1536[x*]2688/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('refuses quality before any fetch — the scene has no quality knob', async () => {
    const fetchSpy = vi.fn();
    const provider = new QwencloudWebProvider({ fetch: fetchSpy as unknown as typeof fetch });

    const error = await provider
      .imageGeneration({ ...baseImageRequest, quality: 'hd' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    expect((error as Error).message).toMatch(/quality/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each([7, 0])('rejects n %i before any fetch — native 1-6', async (n) => {
    const fetchSpy = vi.fn();
    const provider = new QwencloudWebProvider({ fetch: fetchSpy as unknown as typeof fetch });

    const error = await provider
      .imageGeneration({ ...baseImageRequest, n })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('refuses output_format webp before any fetch — upstream always serves PNG', async () => {
    const fetchSpy = vi.fn();
    const provider = new QwencloudWebProvider({ fetch: fetchSpy as unknown as typeof fetch });

    const error = await provider
      .imageGeneration({ ...baseImageRequest, outputFormat: 'webp' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    expect((error as Error).message).toMatch(/format/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('refuses a providerModel other than qwen-image-3.0-pro before any fetch', async () => {
    const fetchSpy = vi.fn();
    const provider = new QwencloudWebProvider({ fetch: fetchSpy as unknown as typeof fetch });

    const error = await provider
      .imageGeneration({
        ...baseImageRequest,
        model: 'qwencloud-web/qwen-image-2.0',
        providerModel: 'qwen-image-2.0'
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    // Names the only curated image model (NOT the requested 2.0 id).
    expect((error as Error).message).toMatch(/qwencloud-web\/qwen-image-3\.0-pro/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('surfaces a FAILED task as the upstream error', async () => {
    const { fetchMock } = createImageGatewayFetch({
      ...happyImagePlan(),
      polls: [
        QWENCLOUD_T2I_RUNNING_PAYLOAD,
        { responseCard: { taskId: 't1', status: 'FAILED', errorMsg: 'quota exhausted' }, msgId: 't1' }
      ]
    });
    const provider = new QwencloudWebProvider({ fetch: fetchMock, baxiaTokenSource: baxiaSource() });

    // Poll-timeout note: QWENCLOUD_WEB_IMAGE_TIMEOUT_MS is an exported const,
    // NOT constructor-injectable, so per the task spec only the FAILED path is
    // exercised here; a fake-clock timeout case waits on an injectable budget.
    const error = await withPollClock(() => provider.imageGeneration(baseImageRequest)).catch(
      (caught: unknown) => caught
    );

    expect((error as Error).name).toBe('QwencloudWebUpstreamError');
    expect((error as Error).message).toContain('quota exhausted');
  });

  it('serves response_format url with the dashscope URLs and never downloads', async () => {
    const { fetchMock, downloads } = createImageGatewayFetch(happyImagePlan());
    const provider = new QwencloudWebProvider({ fetch: fetchMock, baxiaTokenSource: baxiaSource() });

    const response = await withPollClock(() =>
      provider.imageGeneration({ ...baseImageRequest, responseFormat: 'url', n: 2 })
    );

    expect(response.data).toEqual([{ url: IMAGE_URL_0 }, { url: IMAGE_URL_1 }]);
    expect(downloads).toEqual([]);
  });

  it('reports an expired session immediately when user info rejects the cookie', async () => {
    const { fetchMock } = routingFetch([
      { url: USER_INFO_URL, responses: [() => new Response('unauthorized', { status: 401 })] }
    ]);
    const provider = new QwencloudWebProvider({ fetch: fetchMock, baxiaTokenSource: baxiaSource() });

    await expect(provider.imageGeneration(baseImageRequest)).rejects.toThrow(
      QwencloudWebSessionExpiredError
    );
  });
});
