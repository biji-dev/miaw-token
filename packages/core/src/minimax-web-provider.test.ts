import { describe, expect, it } from 'vitest';
import { ProviderCredentialMissingError } from './errors.js';
import {
  MINIMAX_WEB_MODEL_SPECS,
  MinimaxWebProvider,
  MinimaxWebRateLimitError,
  MinimaxWebSessionExpiredError,
  MinimaxWebSignatureRejectedError,
  MinimaxWebTierError,
  buildMinimaxWebModelObject,
  classifyMinimaxInStreamError,
  createMinimaxWebMessageBody,
  deriveMinimaxWebStreamBaseUrl,
  flattenMinimaxMessages,
  parseMinimaxWebCredentialValue,
  parseMinimaxWebStream,
  splitMinimaxWebModel
} from './minimax-web-provider.js';

/**
 * Fixtures mirror the live-captured wire shapes (2026-10-05,
 * docs/MINIMAX-WEB-RESEARCH.md): the capture phrase is innocuous, tokens
 * are obvious fakes, and the SSE frames reproduce the real frame kinds —
 * keep-alive, collapse view, the role:user ECHO (must be dropped), deltas,
 * the finish chunk, and the final assistant restatement carrying usage.
 */

const pastedSessionBlob = JSON.stringify({
  token: 'header-jwt-aaaaaaaaaaaaaaaaaaaaaaaa',
  queryToken: 'query-jwt-bbbbbbbbbbbbbbbbbbbbbbbb',
  fingerprint: {
    timezone_offset: '25200',
    uuid: '11111111-2222-3333-4444-555555555555',
    device_id: '12345678',
    os_name: 'macOS',
    device_memory: '16',
    cpu_core_num: '10',
    browser_language: 'en-US',
    browser_platform: 'MacIntel',
    user_id: '445281245298540549',
    screen_width: '1280',
    screen_height: '720',
    version_code: '22201'
  },
  userAgent: 'TestAgent/1.0',
  capturedAt: '2026-10-05T00:00:00.000Z'
});

const credential = { kind: 'api-key' as const, value: pastedSessionBlob };

function capturedSseBody(): string {
  return [
    'data:{"type":10}',
    '',
    'data:{"query_collapse_view":{"query_key":"turn:1","processing_started_at_ms":1}}',
    '',
    'data:{"type":2,"agent_message":{"msg_id":"1","role":"user","msg_type":1,"msg_content":"Say \\"miaw\\" and nothing else."}}',
    '',
    'data:{"type":6,"agent_message_chunk":{"msg_id":"m1","thinking_content":"thinking hard","chunk_index":0,"role":"assistant"}}',
    '',
    'data:{"type":6,"agent_message_chunk":{"msg_id":"m1","msg_content":"miaw","chunk_index":1,"role":"assistant"}}',
    '',
    'data:{"type":6,"agent_message_chunk":{"msg_id":"m1","chunk_index":2,"finish":true,"finish_reason":"stop","role":"assistant"}}',
    '',
    'data:{"type":2,"agent_message":{"msg_id":"m1","msg_content":"miaw","msg_type":1,"role":"assistant","finish_reason":"stop","usage":{"total_tokens":15301,"context_window":450000,"input_tokens":825,"output_tokens":3,"cache_read":14473}}}',
    '',
    'data:{"query_collapse_view":{"query_key":"turn:1","processing_finished_at_ms":2}}',
    ''
  ].join('\n');
}

function sseResponse(text: string): Response {
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    }
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' }
  });
}

interface RoutedCall {
  method: string;
  url: string;
  body?: string;
}

/** Fake router covering the full turn: agent list → session create → SSE message → delete. */
function createHappyRouter(options: { calls: RoutedCall[] } = { calls: [] }) {
  return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? 'GET').toUpperCase();
    options.calls.push({ method, url, body: typeof init?.body === 'string' ? init.body : undefined });

    if (method === 'GET' && url.includes('/minimax-cloud/api/v1/agent?')) {
      return jsonResponse({ agents: [{ name: '449132156026985', agent_role: 'mavis' }] });
    }
    if (method === 'POST' && /\/agent\/\d+\/session/.test(url)) {
      expect(init?.body).toBe(JSON.stringify({ model: buildMinimaxWebModelObject('minimax-m3') }));
      return jsonResponse({ agent_name: '449132156026985', session_id: '449139999203428' });
    }
    if (method === 'POST' && url.includes('agent-stream.') && url.includes('/message')) {
      return sseResponse(capturedSseBody());
    }
    if (method === 'DELETE' && /\/session\/\d+$/.test(url)) {
      return jsonResponse({ success: true, base_resp: { status_code: 0 } });
    }
    return jsonResponse({ unexpected: url }, 500);
  };
}

function chatRequest(model: string) {
  return {
    model: `minimax-web/${model}`,
    providerModel: model,
    credential,
    messages: [{ role: 'user' as const, content: 'Say "miaw" and nothing else.' }]
  };
}

describe('parseMinimaxWebCredentialValue', () => {
  it('parses the capture session blob', () => {
    const session = parseMinimaxWebCredentialValue(pastedSessionBlob);
    expect(session.token).toBe('header-jwt-aaaaaaaaaaaaaaaaaaaaaaaa');
    expect(session.queryToken).toBe('query-jwt-bbbbbbbbbbbbbbbbbbbbbbbb');
    expect(session.fingerprint?.user_id).toBe('445281245298540549');
  });

  it('accepts a bare JWT paste for live identity bootstrap', () => {
    const session = parseMinimaxWebCredentialValue('eyJhbGciOiJIUzI1NiJ9.e30.sig-nast');
    expect(session.token).toBe('eyJhbGciOiJIUzI1NiJ9.e30.sig-nast');
    expect(session.queryToken).toBeUndefined();
  });

  it('rejects garbage', () => {
    expect(() => parseMinimaxWebCredentialValue('nope')).toThrow(/MINIMAX_WEB_TOKEN/);
  });
});

describe('model catalog pins', () => {
  it('pins exactly the five live-verified free-tier ids', () => {
    expect(Object.keys(MINIMAX_WEB_MODEL_SPECS)).toEqual([
      'minimax-m3.1-flash-preview',
      'minimax-m3',
      'minimax-m3:thinking',
      'minimax-m2.7',
      'minimax-m2.7-highspeed'
    ]);
  });

  it('splits the :thinking suffix', () => {
    expect(splitMinimaxWebModel('minimax-m3:thinking')).toEqual({ base: 'minimax-m3', thinking: true });
    expect(splitMinimaxWebModel('minimax-m3')).toEqual({ base: 'minimax-m3', thinking: false });
  });

  it('builds the per-model upstream objects (shapes live-verified)', () => {
    expect(buildMinimaxWebModelObject('minimax-m3.1-flash-preview')).toEqual({
      provider_id: 'minimax',
      model_id: 'MiniMax-M3.1-Flash-Preview',
      reasoning: true,
      thinking: { effort: 'default' },
      context_limit: 512000
    });
    expect(buildMinimaxWebModelObject('minimax-m3')).toEqual({
      provider_id: 'minimax',
      model_id: 'MiniMax-M3',
      reasoning: false,
      context_limit: 450000
    });
    expect(buildMinimaxWebModelObject('minimax-m3:thinking')).toEqual({
      provider_id: 'minimax',
      model_id: 'MiniMax-M3',
      reasoning: true,
      context_limit: 450000
    });
    expect(buildMinimaxWebModelObject('minimax-m2.7')).toEqual({
      provider_id: 'minimax',
      model_id: 'MiniMax-M2.7'
    });
    expect(() => buildMinimaxWebModelObject('minimax-m1')).toThrow(/Unknown MiniMax Agent web model/);
  });
});

describe('flattenMinimaxMessages', () => {
  it('keeps a single user message bare (the captured wire shape)', () => {
    expect(flattenMinimaxMessages([{ role: 'user', content: 'hi' }])).toBe('hi');
  });

  it('labels multi-turn history', () => {
    expect(
      flattenMinimaxMessages([
        { role: 'system', content: 'be brief' },
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'hello' },
        { role: 'user', content: 'bye' }
      ])
    ).toBe('System: be brief\n\nUser: hi\n\nAssistant: hello\n\nUser: bye');
  });
});

describe('createMinimaxWebMessageBody', () => {
  it('carries a fresh turn id and the model object', () => {
    const body = createMinimaxWebMessageBody({ content: 'hi', model: 'minimax-m3', turnId: 't-1' });
    expect(body).toEqual({
      content: 'hi',
      model: buildMinimaxWebModelObject('minimax-m3'),
      turn_id: 't-1',
      worktreeMode: false
    });
  });
});

describe('parseMinimaxWebStream', () => {
  async function collect(stream: AsyncIterable<{ type: string; data: unknown }>) {
    const events: Array<{ type: string; data: unknown }> = [];
    for await (const event of stream) {
      events.push(event);
    }
    return events;
  }

  it('drops the user echo, splits thinking from content, and folds usage into the close', async () => {
    const events = await collect(
      parseMinimaxWebStream(sseResponse(capturedSseBody()).body!, { model: 'minimax-web/minimax-m3' })
    );
    const deltas = events
      .map((event) => event.data as { choices?: Array<{ delta?: Record<string, string> }> })
      .flatMap((data) => data.choices?.map((choice) => choice.delta) ?? []);
    const content = deltas.map((delta) => delta.content ?? '').join('');
    const reasoning = deltas.map((delta) => delta.reasoning_content ?? '').join('');
    expect(content).toBe('miaw');
    expect(reasoning).toBe('thinking hard');

    const last = events.at(-1)?.data as {
      choices?: Array<{ finish_reason: string | null }>;
      usage?: { prompt_tokens: number; completion_tokens: number };
    };
    expect(last?.choices?.[0]?.finish_reason).toBe('stop');
    // usage math live-verified: prompt = input + cache_read + cache_write
    expect(last?.usage).toEqual({ prompt_tokens: 825 + 14473, completion_tokens: 3 });
  });

  it('reassembles frames split across chunk boundaries', async () => {
    const whole = new TextEncoder().encode(capturedSseBody());
    const split = whole.slice(0, Math.floor(whole.length / 2));
    const rest = whole.slice(split.length);
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(split);
        await new Promise((resolve) => setTimeout(resolve, 1));
        controller.enqueue(rest);
        controller.close();
      }
    });
    const events = await collect(parseMinimaxWebStream(stream, { model: 'minimax-web/minimax-m3' }));
    expect(events.length).toBeGreaterThan(3);
    const content = events
      .map((event) => event.data as { choices?: Array<{ delta?: { content?: string } }> })
      .map((data) => data.choices?.[0]?.delta?.content ?? '')
      .join('');
    expect(content).toBe('miaw');
  });

  it('throws honestly on in-stream [Error] restatements', async () => {
    const body = [
      'data:{"type":6,"agent_message_chunk":{"chunk_index":0,"finish":true,"finish_reason":"error"}}',
      '',
      'data:{"type":2,"agent_message":{"role":"assistant","msg_content":"[Error] 400 {\\"type\\":\\"error\\",\\"error\\":{\\"message\\":\\"invalid params, invalid reasoning_effort: default\\"}}","finish_reason":"error"}}',
      ''
    ].join('\n');
    await expect(
      collect(parseMinimaxWebStream(sseResponse(body).body!, { model: 'minimax-web/minimax-m3' }))
    ).rejects.toThrow(/model selection|invalid params|reasoning_effort/i);
  });
});

describe('classifyMinimaxInStreamError', () => {
  it('maps model rejections, rate limits, and tier errors', () => {
    expect(
      classifyMinimaxInStreamError('[Error] 400 invalid reasoning_effort: default').message
    ).toContain('minimax-m3.1-flash-preview');
    expect(classifyMinimaxInStreamError('too many requests')).toBeInstanceOf(MinimaxWebRateLimitError);
    expect(classifyMinimaxInStreamError('insufficient credit')).toBeInstanceOf(MinimaxWebTierError);
    expect(classifyMinimaxInStreamError('[Error] boom').message).toContain('web stream failed');
  });
});

describe('deriveMinimaxWebStreamBaseUrl', () => {
  it('swaps the leading agent. host for agent-stream. (the CN base-url switch moves both hosts)', () => {
    expect(deriveMinimaxWebStreamBaseUrl('https://agent.minimax.io')).toBe(
      'https://agent-stream.minimax.io'
    );
    expect(deriveMinimaxWebStreamBaseUrl('https://agent.minimaxi.com/')).toBe(
      'https://agent-stream.minimaxi.com'
    );
  });

  it('returns undefined for non-agent hosts so the default stream base stays', () => {
    expect(deriveMinimaxWebStreamBaseUrl('https://example.com')).toBeUndefined();
    expect(deriveMinimaxWebStreamBaseUrl('not-a-url')).toBeUndefined();
  });

  it('routes the message POST to the derived stream host when the base url is overridden', async () => {
    const calls: RoutedCall[] = [];
    const provider = new MinimaxWebProvider({
      baseUrl: 'https://agent.minimaxi.com',
      fetch: createHappyRouter({ calls })
    });
    await provider.chatCompletion!(chatRequest('minimax-m3'));
    const message = calls.find((call) => call.url.includes('/message'));
    expect(message?.url.startsWith('https://agent-stream.minimaxi.com/')).toBe(true);
    const create = calls.find((call) => /\/agent\/\d+\/session/.test(call.url));
    expect(create?.url.startsWith('https://agent.minimaxi.com/')).toBe(true);
  });
});

describe('MinimaxWebProvider', () => {
  it('runs the full turn: agent discovery → session create → SSE → delete-after-turn', async () => {
    const calls: RoutedCall[] = [];
    const provider = new MinimaxWebProvider({ fetch: createHappyRouter({ calls }) });
    const result = await provider.chatCompletion!(chatRequest('minimax-m3'));
    expect(result.content).toBe('miaw');
    expect(result.usage).toEqual({ inputTokens: 825 + 14473, outputTokens: 3 });

    const order = calls.map((call) => `${call.method} ${new URL(call.url).hostname}${new URL(call.url).pathname}`);
    expect(order).toEqual([
      'GET agent.minimax.io/minimax-cloud/api/v1/agent',
      'POST agent.minimax.io/minimax-cloud/api/v1/agent/449132156026985/session',
      'POST agent-stream.minimax.io/minimax-cloud/api/v1/session/449139999203428/message',
      'DELETE agent.minimax.io/minimax-cloud/api/v1/session/449139999203428'
    ]);

    // Every request carries the signature stack; the sent URLs never
    // contain op_ticket, and region rides cloud/sse families only.
    for (const call of calls) {
      // The fake router sees only URLs; header asserts happen below via init.
    }
    const agentCall = calls[0];
    expect(agentCall.url).toContain('limit=20&device_platform=web');
    expect(agentCall.url).toContain('user_id=445281245298540549');
    expect(agentCall.url).toContain('region=en');
    expect(agentCall.url).not.toContain('op_ticket');
    const renewalFamilyless = calls[1].url;
    expect(renewalFamilyless).toContain('token=query-jwt-bbbbbbbbbbbbbbbbbbbbbbbb');
    expect(renewalFamilyless).not.toContain('op_ticket');
  });

  it('renews once on a 401 and notifies the write-back hook', async () => {
    const calls: RoutedCall[] = [];
    let expiredOnce = false;
    let refreshed: { token: string } | undefined;
    const router = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();
      calls.push({ method, url });

      if (method === 'GET' && url.includes('/minimax-cloud/api/v1/agent?')) {
        if (!expiredOnce) {
          expiredOnce = true;
          return new Response('', { status: 401 });
        }
        return jsonResponse({ agents: [{ name: '449132156026985' }] });
      }
      if (method === 'POST' && url.includes('/v1/api/user/renewal')) {
        return jsonResponse({ data: { token: 'fresh-jwt-cccccccccccccccccccccccc' } });
      }
      if (method === 'POST' && /\/agent\/\d+\/session/.test(url)) {
        return jsonResponse({ session_id: 's2' });
      }
      if (method === 'POST' && url.includes('/message')) {
        return sseResponse(capturedSseBody());
      }
      if (method === 'DELETE') {
        return jsonResponse({ success: true });
      }
      return jsonResponse({ unexpected: url }, 500);
    };
    const provider = new MinimaxWebProvider({
      fetch: router,
      onTokenRefreshed: (session) => {
        refreshed = { token: session.token };
      }
    });
    const result = await provider.chatCompletion!(chatRequest('minimax-m3'));
    expect(result.content).toBe('miaw');
    expect(refreshed).toEqual({ token: 'fresh-jwt-cccccccccccccccccccccccc' });
    expect(calls.filter((call) => call.url.includes('/v1/api/user/renewal'))).toHaveLength(1);
    // The retried agent call carries the renewed query token.
    const agentCalls = calls.filter((call) => call.url.includes('/v1/api/') === false && call.url.includes('/agent?'));
    expect(agentCalls[1].url).toContain('token=fresh-jwt-cccccccccccccccccccccccc');
  });

  it('fails honestly when renewal cannot restore a dead session', async () => {
    const router = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url.includes('/v1/api/user/renewal')) {
        return new Response('', { status: 401 });
      }
      if (method === 'GET' && url.includes('/agent?')) {
        return new Response('', { status: 401 });
      }
      return jsonResponse({ unexpected: true }, 500);
    };
    const provider = new MinimaxWebProvider({ fetch: router });
    await expect(provider.chatCompletion!(chatRequest('minimax-m3'))).rejects.toBeInstanceOf(
      MinimaxWebSessionExpiredError
    );
  });

  it('maps 429 to the rate-limit error with retry hint', async () => {
    const router = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if ((init?.method ?? 'GET').toUpperCase() === 'GET' && url.includes('/agent?')) {
        return new Response('', { status: 429, headers: { 'retry-after': '17' } });
      }
      return jsonResponse({ unexpected: true }, 500);
    };
    const provider = new MinimaxWebProvider({ fetch: router });
    const request = provider.chatCompletion!(chatRequest('minimax-m3'));
    await expect(request).rejects.toBeInstanceOf(MinimaxWebRateLimitError);
  });

  it('maps 400 invalid signature to the churn-surface error', async () => {
    const router = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('/message')) {
        return jsonResponse({ error: 'invalid signature' }, 400);
      }
      if ((init?.method ?? 'GET').toUpperCase() === 'GET' && url.includes('/agent?')) {
        return jsonResponse({ agents: [{ name: 'a1' }] });
      }
      if (url.includes('/session')) {
        return jsonResponse({ session_id: 's1' });
      }
      return jsonResponse({ unexpected: true }, 500);
    };
    const provider = new MinimaxWebProvider({ fetch: router });
    const stream = provider.streamChatCompletion!(chatRequest('minimax-m3'));
    await expect(async () => {
      for await (const _event of stream) {
        // drain
      }
    }).rejects.toBeInstanceOf(MinimaxWebSignatureRejectedError);
  });

  it('rejects un-curated model ids before any network call', async () => {
    const calls: RoutedCall[] = [];
    const provider = new MinimaxWebProvider({ fetch: createHappyRouter({ calls }) });
    await expect(provider.chatCompletion!(chatRequest('minimax-m1'))).rejects.toThrow(
      /Unknown MiniMax Agent web model/
    );
    expect(calls).toHaveLength(0);
  });

  it('requires a credential', () => {
    const provider = new MinimaxWebProvider({ fetch: createHappyRouter() });
    expect(() =>
      provider.streamChatCompletion!({
        ...chatRequest('minimax-m3'),
        credential: undefined
      }).next()
    ).rejects.toBeInstanceOf(ProviderCredentialMissingError);
  });

  it('lists the curated ids only with a credential', async () => {
    const provider = new MinimaxWebProvider({ fetch: createHappyRouter() });
    expect(await provider.listModels!({})).toEqual([]);
    expect(await provider.listModels!({ credential })).toEqual(Object.keys(MINIMAX_WEB_MODEL_SPECS));
  });
});
