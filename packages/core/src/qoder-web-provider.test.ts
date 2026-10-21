import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  QoderWebProvider,
  QoderWebSessionExpiredError,
  QODER_WEB_DEFAULT_BASE_URL,
  QODER_WEB_DEFAULT_OPENAPI_BASE_URL,
  buildQoderWebCosyHeaders,
  isQoderWebAuthExpired,
  qoderWebEncodeBody
} from './qoder-web-provider.js';
import { createHash } from 'node:crypto';

const fixtureCredential = {
  provider: 'qoder-web',
  type: 'api-key' as const,
  value: 'pt-fixture-pat'
};

const FIXED_NOW = () => Date.parse('2026-10-21T12:00:00Z');

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  });
}

function exchangeResponse(token = 'jt-fixture-job'): Response {
  return jsonResponse({
    token,
    refresh_token: 'jrt-fixture-refresh',
    expires_at: '2026-10-22T12:00:00Z',
    refresh_token_expires_at: '2026-10-23T12:00:00Z'
  });
}

function sseResponse(frames: Array<{ statusCodeValue?: number; body?: string }>): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(frame)}\n\n`));
      }
      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      controller.close();
    }
  });
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

function chunkFrame(chunk: unknown): { statusCodeValue: number; body: string } {
  return { statusCodeValue: 200, body: JSON.stringify(chunk) };
}

/** Mocks the exchange → userinfo → chat ladder once; returns the fetch mock. */
function createLadderMock(chatResponse: () => Response, modelListResponse?: () => Response) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const urlStr = String(url);
    calls.push({ url: urlStr, init });
    if (urlStr.endsWith('/api/v1/jobToken/exchange')) {
      return exchangeResponse();
    }
    if (urlStr.endsWith('/api/v1/jobToken/refresh')) {
      return exchangeResponse('jt-fixture-refreshed');
    }
    if (urlStr.endsWith('/api/v1/userinfo')) {
      return jsonResponse({ id: 'user-42', name: 'Fixture User', email: 'fixture@qoder.com' });
    }
    if (urlStr.includes('/algo/api/v2/model/list')) {
      return modelListResponse?.() ?? jsonResponse({});
    }
    if (urlStr.includes('/algo/api/v2/service/pro/sse/agent_chat_generation')) {
      return chatResponse();
    }
    return jsonResponse({ unexpected: urlStr }, 404);
  });
  return { fetchMock, calls };
}

function defaultChatStream(): Response {
  return sseResponse([
    chunkFrame({ choices: [{ delta: { role: 'assistant', content: '' } }] }),
    chunkFrame({ choices: [{ delta: { content: 'Hel' } }] }),
    chunkFrame({ choices: [{ delta: { content: 'lo' } }] }),
    chunkFrame({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
    chunkFrame({ choices: [], usage: { prompt_tokens: 7, completion_tokens: 2, total_tokens: 9 } })
  ]);
}

async function collectStream(
  provider: QoderWebProvider,
  request: Parameters<QoderWebProvider['streamChatCompletion']>[0]
) {
  const events = [];
  for await (const event of provider.streamChatCompletion(request)) {
    events.push(event);
  }
  return events;
}

describe('qoderWebEncodeBody', () => {
  it('produces the rotated custom-alphabet form of the base64 body', () => {
    const plain = JSON.stringify({ hello: 'qoder', n: 12345 });
    const std = Buffer.from(plain).toString('base64');
    const n = std.length;
    const a = Math.floor(n / 3);
    const rearranged = std.slice(n - a) + std.slice(a, n - a) + std.slice(0, a);
    const custom = '_doRTgHZBKcGVjlvpC,@aFSx#DPuNJme&i*MzLOEn)sUrthbf%Y^w.(kIQyXqWA!';
    let expected = '';
    for (const c of rearranged) {
      if (c === '=') expected += '$';
      else {
        const idx = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'.indexOf(c);
        expected += idx >= 0 ? custom[idx] : c;
      }
    }
    expect(qoderWebEncodeBody(plain)).toBe(expected);
  });

  it('never contains raw base64 padding or plus/slash characters', () => {
    const encoded = qoderWebEncodeBody(JSON.stringify({ padding: 'x'.repeat(31) }));
    expect(encoded).not.toMatch(/[=+/]/);
  });
});

describe('isQoderWebAuthExpired', () => {
  it('classifies 401 as auth-expired', () => {
    expect(isQoderWebAuthExpired(401, '')).toBe(true);
  });

  it('classifies the in-band 403 code-105 Login expired envelope', () => {
    expect(isQoderWebAuthExpired(403, JSON.stringify({ code: '105', message: 'Login expired' }))).toBe(true);
    expect(isQoderWebAuthExpired(400, JSON.stringify({ code: 105, message: 'Login expired' }))).toBe(true);
  });

  it('leaves other errors alone', () => {
    expect(isQoderWebAuthExpired(403, JSON.stringify({ code: '999', message: 'quota' }))).toBe(false);
    expect(isQoderWebAuthExpired(500, 'InternalError')).toBe(false);
  });
});

describe('buildQoderWebCosyHeaders', () => {
  it('builds the COSY suite with the Bearer COSY signature and matching body hash', () => {
    const body = qoderWebEncodeBody(JSON.stringify({ a: 1 }));
    const url = `${QODER_WEB_DEFAULT_BASE_URL}/algo/api/v2/model/list?Encode=1`;
    const headers = buildQoderWebCosyHeaders(body, url, 'jt-token', {
      userID: 'user-42',
      name: 'Fixture',
      email: 'fixture@qoder.com',
      machineId: 'machine-1'
    }, FIXED_NOW);

    const auth = headers.Authorization ?? '';
    expect(auth).toMatch(/^Bearer COSY\.[A-Za-z0-9+/=]+\.[a-f0-9]{32}$/);
    expect(headers['Cosy-User']).toBe('user-42');
    expect(headers['Cosy-Date']).toBe(Math.floor(Date.parse('2026-10-21T12:00:00Z') / 1000).toString());
    expect(headers['Cosy-Machineid']).toBe('machine-1');
    expect(headers['Cosy-Machinetoken']).toBe('machine-1');
    expect(headers['Cosy-Machinetype']).toBe('5');
    expect(headers['Cosy-Machineos']).toBe('x86_64_windows');
    expect(headers['Cosy-Clienttype']).toBe('5');
    expect(headers['Cosy-Data-Policy']).toBe('disagree');
    expect(headers['Login-Version']).toBe('v2');
    // The /algo prefix is stripped from the signature path.
    expect(headers['Cosy-Sigpath']).toBe('/api/v2/model/list');
    expect(headers['Cosy-Bodyhash']).toBe(createHash('md5').update(body).digest('hex'));
    expect(headers['Cosy-Bodylength']).toBe(Buffer.byteLength(body).toString());
    // The RSA-transported AES key is 218-228 base64 chars for a 1024-bit key.
    expect((headers['Cosy-Key'] ?? '').length).toBeGreaterThan(128);
    expect(headers['X-Request-Id']).toMatch(/[0-9a-f-]{36}/);
  });
});

describe('QoderWebProvider', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('throws a helpful error naming QODER_WEB_PAT when the PAT is missing', async () => {
    const provider = new QoderWebProvider({ fetch: vi.fn() });

    await expect(
      provider.chatCompletion({
        model: 'qoder-web/ultimate',
        providerModel: 'ultimate',
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('QODER_WEB_PAT');
  });

  it('exchanges the PAT, resolves identity, and chats through the COSY-signed gateway', async () => {
    const { fetchMock, calls } = createLadderMock(() => defaultChatStream());
    const provider = new QoderWebProvider({ fetch: fetchMock, now: FIXED_NOW });

    const result = await provider.chatCompletion({
      model: 'qoder-web/ultimate',
      providerModel: 'ultimate',
      credential: fixtureCredential,
      messages: [
        { role: 'system', content: 'You are terse.' },
        { role: 'user', content: 'Say hello.' }
      ],
      maxTokens: 512
    });

    expect(result.content).toBe('Hello');
    expect(result.usage).toEqual({ inputTokens: 7, outputTokens: 2 });
    expect(result.finishReason).toBeUndefined();

    const exchange = calls[0];
    expect(exchange.url).toBe(`${QODER_WEB_DEFAULT_OPENAPI_BASE_URL}/api/v1/jobToken/exchange`);
    expect(JSON.parse(String(exchange.init?.body))).toEqual({ personal_token: 'pt-fixture-pat' });

    const chat = calls.find((call) => call.url.includes('agent_chat_generation'))!;
    expect(chat.url).toBe(
      `${QODER_WEB_DEFAULT_BASE_URL}/algo/api/v2/service/pro/sse/agent_chat_generation?FetchKeys=llm_model_result&AgentId=agent_common&Encode=1`
    );
    const chatHeaders = chat.init?.headers as Record<string, string>;
    expect(chatHeaders['X-Model-Key']).toBe('ultimate');
    expect(chatHeaders.Authorization).toMatch(/^Bearer COSY\./);
    expect(chatHeaders['Cosy-User']).toBe('user-42');
    // The request body is Encode=1 obfuscated, never raw JSON.
    expect(String(chat.init?.body)).not.toContain('Say hello.');
  });

  it('caches the job session across calls', async () => {
    const { fetchMock, calls } = createLadderMock(() => defaultChatStream());
    const provider = new QoderWebProvider({ fetch: fetchMock, now: FIXED_NOW });
    const request = {
      model: 'qoder-web/ultimate',
      providerModel: 'ultimate',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hi' }]
    };

    await provider.chatCompletion(request);
    await provider.chatCompletion(request);

    expect(calls.filter((call) => call.url.endsWith('/jobToken/exchange'))).toHaveLength(1);
    expect(calls.filter((call) => call.url.endsWith('/userinfo'))).toHaveLength(1);
  });

  it('refreshes an expired session through the JRT before re-exchanging', async () => {
    let nowMs = Date.parse('2026-10-21T12:00:00Z');
    const { fetchMock, calls } = createLadderMock(() => defaultChatStream());
    const provider = new QoderWebProvider({ fetch: fetchMock, now: () => nowMs });
    const request = {
      model: 'qoder-web/ultimate',
      providerModel: 'ultimate',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hi' }]
    };

    await provider.chatCompletion(request);
    // Advance past the exchanged token's expiry (2026-10-22T12:00:00Z).
    nowMs = Date.parse('2026-10-22T12:30:00Z');
    await provider.chatCompletion(request);

    const refresh = calls.find((call) => call.url.endsWith('/jobToken/refresh'));
    expect(refresh).toBeDefined();
    expect(JSON.parse(String(refresh!.init?.body))).toEqual({ refresh_token: 'jrt-fixture-refresh' });
  });

  it('renews once when the gateway answers an in-band 403 code-105 inside HTTP 200', async () => {
    let chatAttempts = 0;
    const { fetchMock } = createLadderMock(() => {
      chatAttempts += 1;
      if (chatAttempts === 1) {
        return sseResponse([{ statusCodeValue: 403, body: JSON.stringify({ code: '105', message: 'Login expired' }) }]);
      }
      return defaultChatStream();
    });
    const provider = new QoderWebProvider({ fetch: fetchMock, now: FIXED_NOW });

    const result = await provider.chatCompletion({
      model: 'qoder-web/ultimate',
      providerModel: 'ultimate',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hi' }]
    });

    expect(result.content).toBe('Hello');
    expect(chatAttempts).toBe(2);
  });

  it('surfaces a persistent in-band auth failure as QoderWebSessionExpiredError', async () => {
    const { fetchMock } = createLadderMock(() =>
      sseResponse([{ statusCodeValue: 403, body: JSON.stringify({ code: '105', message: 'Login expired' }) }])
    );
    const provider = new QoderWebProvider({ fetch: fetchMock, now: FIXED_NOW });

    await expect(
      provider.chatCompletion({
        model: 'qoder-web/ultimate',
        providerModel: 'ultimate',
        credential: fixtureCredential,
        messages: [{ role: 'user', content: 'hi' }]
      })
    ).rejects.toBeInstanceOf(QoderWebSessionExpiredError);
  });

  it('streams double-enveloped chunks with reasoning deltas and deferred usage', async () => {
    const { fetchMock } = createLadderMock(() =>
      sseResponse([
        chunkFrame({ choices: [{ delta: { role: 'assistant', content: '' } }] }),
        chunkFrame({ choices: [{ delta: { reasoning_content: 'thinking…' } }] }),
        chunkFrame({ choices: [{ delta: { content: 'ok' } }] }),
        chunkFrame({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
        chunkFrame({ choices: [], usage: { prompt_tokens: 4, completion_tokens: 1 } })
      ])
    );
    const provider = new QoderWebProvider({ fetch: fetchMock, now: FIXED_NOW });

    const events = await collectStream(provider, {
      model: 'qoder-web/ultimate',
      providerModel: 'ultimate',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hi' }]
    });

    expect(events).toEqual([
      {
        type: 'chat.completion.chunk',
        data: expect.objectContaining({
          choices: [expect.objectContaining({ delta: { role: 'assistant', content: '' } })]
        })
      },
      {
        type: 'chat.completion.chunk',
        data: expect.objectContaining({
          choices: [expect.objectContaining({ delta: { reasoning_content: 'thinking…' } })]
        })
      },
      {
        type: 'chat.completion.chunk',
        data: expect.objectContaining({
          choices: [expect.objectContaining({ delta: { content: 'ok' } })]
        })
      },
      {
        type: 'chat.completion.chunk',
        data: expect.objectContaining({
          choices: [
            expect.objectContaining({
              delta: {},
              finish_reason: 'stop'
            })
          ],
          usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: undefined }
        })
      }
    ]);
  });

  it('forwards tool-call fragments verbatim on the stream', async () => {
    const { fetchMock } = createLadderMock(() =>
      sseResponse([
        chunkFrame({
          choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'get_weather', arguments: '{"ci' } }] } }]
        }),
        chunkFrame({
          choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'ty":"tokyo"}' } }] } }]
        }),
        chunkFrame({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })
      ])
    );
    const provider = new QoderWebProvider({ fetch: fetchMock, now: FIXED_NOW });

    const result = await provider.chatCompletion({
      model: 'qoder-web/ultimate',
      providerModel: 'ultimate',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'weather?' }],
      tools: [{ type: 'function', function: { name: 'get_weather', parameters: { type: 'object' } } }]
    });

    expect(result.toolCalls).toEqual([
      {
        id: 'call_1',
        type: 'function',
        function: { name: 'get_weather', arguments: '{"city":"tokyo"}' }
      }
    ]);
    expect(result.finishReason).toBe('tool_calls');
  });

  it('rejects a 200 JSON body that is not an SSE stream', async () => {
    const { fetchMock } = createLadderMock(() => jsonResponse({ code: 'Blocked', message: 'waf' }));
    const provider = new QoderWebProvider({ fetch: fetchMock, now: FIXED_NOW });

    await expect(
      collectStream(provider, {
        model: 'qoder-web/ultimate',
        providerModel: 'ultimate',
        credential: fixtureCredential,
        messages: [{ role: 'user', content: 'hi' }]
      })
    ).rejects.toThrow('Qoder web stream failed (200)');
  });

  it('lists enabled models from the COSY-signed catalog and skips unauthenticated calls', async () => {
    const { fetchMock, calls } = createLadderMock(
      () => defaultChatStream(),
      () =>
        jsonResponse({
          chat: [
            { key: 'qmodel_38max', enable: true },
            { key: 'legacy_hidden', enable: false },
            { key: 'ultimate', enable: true }
          ]
        })
    );
    const provider = new QoderWebProvider({ fetch: fetchMock, now: FIXED_NOW });

    const models = await provider.listModels({ credential: fixtureCredential });
    expect(models).toEqual(['qmodel_38max', 'ultimate']);
    const listCall = calls.find((call) => call.url.includes('/algo/api/v2/model/list'))!;
    expect(listCall.url).toContain('Encode=1');
    expect((listCall.init?.headers as Record<string, string>).Authorization).toMatch(/^Bearer COSY\./);

    expect(await provider.listModels({})).toEqual([]);
  });
});
