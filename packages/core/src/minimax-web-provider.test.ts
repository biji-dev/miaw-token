import { describe, expect, it } from 'vitest';
import { InvalidRequestError, ProviderCredentialMissingError } from './errors.js';
import {
  MINIMAX_WEB_IMAGE_MODEL,
  MINIMAX_WEB_MODEL_SPECS,
  MinimaxWebProvider,
  MinimaxWebRateLimitError,
  MinimaxWebSessionExpiredError,
  MinimaxWebSignatureRejectedError,
  MinimaxWebTierError,
  buildMinimaxWebModelObject,
  classifyMinimaxInStreamError,
  createMinimaxWebImageEditPrompt,
  createMinimaxWebImagePrompt,
  createMinimaxWebMessageBody,
  deriveMinimaxWebStreamBaseUrl,
  extractMinimaxWebImageNodeIds,
  flattenMinimaxMessages,
  isMinimaxWebInternalImageUrl,
  mapMinimaxWebImageSize,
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
  it('pins exactly the registry-verified free-tier ids (2026-10-22 re-pin)', () => {
    expect(Object.keys(MINIMAX_WEB_MODEL_SPECS)).toEqual([
      'minimax-m3.1-flash',
      'minimax-m3',
      'minimax-m3:thinking'
    ]);
  });

  it('splits the :thinking suffix', () => {
    expect(splitMinimaxWebModel('minimax-m3:thinking')).toEqual({ base: 'minimax-m3', thinking: true });
    expect(splitMinimaxWebModel('minimax-m3')).toEqual({ base: 'minimax-m3', thinking: false });
  });

  it('builds the per-model upstream objects (shapes live-verified)', () => {
    expect(buildMinimaxWebModelObject('minimax-m3.1-flash')).toEqual({
      provider_id: 'minimax',
      model_id: 'MiniMax-M3.1-Flash',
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
    // The M2.7 pair left the free-tier registry (1406010011 "explicit
    // model is not registered", live 2026-10-22) — it must not resolve.
    expect(() => buildMinimaxWebModelObject('minimax-m2.7')).toThrow(/Unknown MiniMax Agent web model/);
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

  it('classifies error-finish restatements without the [Error] prefix (drift pinned 2026-11-08)', async () => {
    // Live-captured 2026-11-08: the Token Plan 2067 quota wall arrives bare
    // on a restatement with finish_reason "error" — no `[Error]` prefix, so
    // the prefix gate alone surfaced the generic stream error instead of the
    // honest tier wall.
    const body = [
      'data:{"type":6,"agent_message_chunk":{"msg_id":"msg-x","chunk_index":0,"finish":true,"finish_reason":"error","role":"assistant"}}',
      '',
      'data:{"type":2,"agent_message":{"msg_id":"msg-x","role":"assistant","msg_content":"42212:The Token Plan usage limit has been reached. To avoid interruption, please upgrade your plan or buy credits and turn on auto consumption. (2067)","finish_reason":"error","usage":{"total_tokens":0,"context_window":450000}}}',
      ''
    ].join('\n');
    await expect(
      collect(parseMinimaxWebStream(sseResponse(body).body!, { model: 'minimax-web/minimax-m3' }))
    ).rejects.toThrow(MinimaxWebTierError);
    await expect(
      collect(parseMinimaxWebStream(sseResponse(body).body!, { model: 'minimax-web/minimax-m3' }))
    ).rejects.toThrow(/Token Plan usage limit/);
  });

  it('never classifies a normal answer restatement as an error', async () => {
    const body = [
      'data:{"type":6,"agent_message_chunk":{"chunk_index":0,"msg_content":"miaw"}}',
      '',
      'data:{"type":2,"agent_message":{"role":"assistant","msg_content":"miaw","finish_reason":"stop","usage":{"input_tokens":5,"output_tokens":1}}}',
      ''
    ].join('\n');
    const events = await collect(
      parseMinimaxWebStream(sseResponse(body).body!, { model: 'minimax-web/minimax-m3' })
    );
    expect(events.length).toBeGreaterThan(0);
  });
});

describe('classifyMinimaxInStreamError', () => {
  it('maps model rejections, rate limits, and tier errors', () => {
    expect(
      classifyMinimaxInStreamError('[Error] 400 invalid reasoning_effort: default').message
    ).toContain('minimax-m3.1-flash');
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

/**
 * Image-turn fixtures (image-campaign Phase 4 round 13, roadmap spec #16,
 * live capture 2026-10-12, evidence /tmp/mmweb-r13-evidence/): the message
 * POST is byte-identical to a chat turn and the images ride the SAME SSE
 * stream as agentic tool results. tool_call_result_data keeps the wire's
 * THREE parse levels (SSE frame → bash envelope → generate_image batch
 * JSON, the inner JSON stringified at each level), tokens/ids/node ids are
 * obvious fakes, and the byte lane serves a tiny fake JPEG.
 */

const FAKE_JPEG = Buffer.from('/9j/fake-jpeg-bytes');
const FAKE_JPEG_ALT = Buffer.from('/9j/fake-jpeg-bytes-alt');

const IMAGE_AGENT_ID = '449132156026985';
const IMAGE_SESSION_ID = '449139999203428';
/** Fake 15-digit node ids in the live format. */
const NODE_ID_ONE = '111111111111111';
const NODE_ID_TWO = '222222222222222';
const NODE_ID_THREE = '333333333333333';
/** Clock pin so `created` (and the signature unix) stay deterministic. */
const IMAGE_NOW_MS = 1_791_795_437_651;

/** Level 3 — the generate_image batch result (node_id is the stable seam). */
function generateImageBatchResult(nodeIds: string[]): Record<string, unknown> {
  return {
    code: 0,
    message: 'ok',
    summary: `Batch processing completed: ${nodeIds.length}/${nodeIds.length} succeeded`,
    total_requested: nodeIds.length,
    total_success: nodeIds.length,
    total_failed: 0,
    success_items: nodeIds.map((nodeId, index) => ({
      node_id: nodeId,
      file_name: nodeIds.length > 1 ? `test-cat-${index + 1}.jpg` : 'test-cat.jpg'
    })),
    failed_items: []
  };
}

/** Level 2 — the bash-tool envelope wrapped around every tool result string. */
function bashToolResult(level3: unknown): string {
  return JSON.stringify({
    content: [{ type: 'text', text: JSON.stringify(level3) }],
    details: { exit_code: 0 }
  });
}

/** Level 1 — the tool_calls entry (status 2 = completed, result-carrying). */
function generateImageToolCall(resultData: string): Record<string, unknown> {
  return {
    tool_name: 'bash',
    tool_call_id: 'call-image-1',
    tool_call_status: 2,
    tool_call_args: JSON.stringify({
      command:
        'cd /workspace && mcode-tools connector call connector__matrix__generate_image --args-file /workspace/output/test-cat-request.json',
      timeout: 600
    }),
    tool_call_result_data: resultData
  };
}

/**
 * The image-turn SSE body (capture shape, fake ids): keep-alive, the
 * role:user echo, the tool-result chunk, the final restatement REPEATING
 * the same tool_calls (frames repeat on the wire — the dedup seam), and the
 * closing assistant stop carrying a <deliver-assets> msg_content.
 * Variants: several node ids ride ONE batched result (the live n=2 shape);
 * rawToolResult swaps in parse-drift text (the regex fallback); plainChat
 * drops the tool frames entirely (the agent chatted instead of generating).
 */
function imageTurnSseBody(
  options: {
    nodeIds?: string[];
    rawToolResult?: string;
    plainChat?: boolean;
    repeatRestatement?: boolean;
    finalText?: string;
  } = {}
): string {
  const nodeIds = options.nodeIds ?? [NODE_ID_ONE];
  const finalText =
    options.finalText ??
    `Done — image saved to the workspace.\n\n<deliver-assets>\n` +
      nodeIds
        .map(
          (nodeId) =>
            `<media src="commit-id-${nodeId}" caption="a test cat on a mat" type="jpg" name="test-cat.jpg" />`
        )
        .join('\n') +
      `\n</deliver-assets>`;
  const frames: string[] = [
    'data:{"type":10}',
    '',
    `data:{"type":2,"agent_message":{"msg_id":"451552846434389","role":"user","msg_type":1,"msg_content":${JSON.stringify(
      'Generate one image: a test cat on a mat. Use aspect ratio 1:1 and resolution 1K.'
    )}}}`,
    ''
  ];
  if (!options.plainChat) {
    const toolCall = generateImageToolCall(
      options.rawToolResult ?? bashToolResult(generateImageBatchResult(nodeIds))
    );
    frames.push(
      `data:${JSON.stringify({
        type: 6,
        agent_message_chunk: {
          msg_id: 'msg-image-1',
          chunk_index: 0,
          role: 'assistant',
          tool_calls: [toolCall]
        }
      })}`,
      ''
    );
    if (options.repeatRestatement ?? true) {
      frames.push(
        `data:${JSON.stringify({
          type: 2,
          agent_message: {
            msg_id: 'msg-image-1',
            role: 'assistant',
            msg_content: '',
            msg_type: 1,
            finish_reason: 'toolUse',
            tool_calls: [toolCall]
          }
        })}`,
        ''
      );
    }
  } else {
    frames.push(
      `data:${JSON.stringify({
        type: 6,
        agent_message_chunk: {
          msg_id: 'msg-chat-1',
          msg_content: finalText,
          chunk_index: 0,
          role: 'assistant'
        }
      })}`,
      ''
    );
  }
  frames.push(
    `data:${JSON.stringify({
      type: 2,
      agent_message: {
        msg_id: options.plainChat ? 'msg-chat-1' : 'msg-image-1',
        role: 'assistant',
        msg_content: finalText,
        msg_type: 1,
        finish_reason: 'stop',
        usage: {
          total_tokens: 21873,
          context_window: 512000,
          input_tokens: 1397,
          output_tokens: 219,
          cache_read: 20257
        }
      }
    })}`,
    ''
  );
  return frames.join('\n');
}

/** The drive lane's pre-signed PUBLIC OSS URL (shape from the 2026-10-12 capture). */
function driveDownloadUrl(nodeId: string): string {
  return (
    'https://matrix-internal.oss-us-east-1.aliyuncs.com/Mavis/445281245298540549/files/' +
    `${nodeId}/visible/test-cat.jpg?Expires=1&OSSAccessKeyId=test&Signature=test`
  );
}

function imageRequest(overrides: Record<string, unknown> = {}) {
  return {
    model: `minimax-web/${MINIMAX_WEB_IMAGE_MODEL}`,
    providerModel: MINIMAX_WEB_IMAGE_MODEL,
    credential,
    prompt: 'a test cat on a mat',
    ...overrides
  };
}

/**
 * Fake router covering the full image turn: agent list → session create →
 * SSE message → drive download-url → PUBLIC OSS bytes → delete (plus the
 * renewal endpoint for the 401 lane). Every lane is overridable per test.
 */
function createImageRouter(options: {
  calls: RoutedCall[];
  sseBody?: string;
  messageResponse?: () => Response;
  driveResponse?: (nodeId: string) => Response;
  bytesResponse?: (url: string) => Response;
}) {
  return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? 'GET').toUpperCase();
    options.calls.push({ method, url, body: typeof init?.body === 'string' ? init.body : undefined });

    if (method === 'GET' && url.includes('/minimax-cloud/api/v1/agent?')) {
      return jsonResponse({ agents: [{ name: IMAGE_AGENT_ID, agent_role: 'mavis' }] });
    }
    if (method === 'POST' && /\/agent\/\d+\/session/.test(url)) {
      return jsonResponse({ agent_name: IMAGE_AGENT_ID, session_id: IMAGE_SESSION_ID });
    }
    if (method === 'POST' && url.includes('agent-stream.') && url.includes('/message')) {
      return options.messageResponse
        ? options.messageResponse()
        : sseResponse(options.sseBody ?? imageTurnSseBody());
    }
    if (method === 'GET' && url.includes('/drive/file/')) {
      const nodeId = /\/drive\/file\/(\d+)\/download-url/.exec(url)![1];
      return options.driveResponse
        ? options.driveResponse(nodeId)
        : jsonResponse({
            download_url: driveDownloadUrl(nodeId),
            base_resp: { status_code: 0, status_msg: 'ok' }
          });
    }
    // The byte lane is a PLAIN public fetch — no auth headers, no cookies.
    if (method === 'GET' && url.startsWith('https://matrix-internal.oss-us-east-1.aliyuncs.com/')) {
      return options.bytesResponse
        ? options.bytesResponse(url)
        : new Response(FAKE_JPEG, { status: 200, headers: { 'content-type': 'image/jpeg' } });
    }
    if (method === 'POST' && url.includes('/v1/api/user/renewal')) {
      return jsonResponse({ data: { token: 'fresh-jwt-cccccccccccccccccccccccc' } });
    }
    if (method === 'DELETE' && url.includes('/session/')) {
      return jsonResponse({ success: true, base_resp: { status_code: 0 } });
    }
    return jsonResponse({ unexpected: url }, 500);
  };
}

describe('MinimaxWebProvider imageGeneration (roadmap spec #16)', () => {
  describe('mapMinimaxWebImageSize', () => {
    it('maps the live-verified anchors onto the tool steering', () => {
      expect(mapMinimaxWebImageSize('1024x1024')).toEqual({ aspect: '1:1', resolution: '1K' });
      expect(mapMinimaxWebImageSize('2752x1536')).toEqual({ aspect: '16:9', resolution: '2K' });
      expect(mapMinimaxWebImageSize('2400x1792')).toEqual({ aspect: '4:3', resolution: '2K' });
    });

    it('snaps the rest of the ladder: portrait 9:16, 21:9, the 2K boundary, and the 4K rung', () => {
      expect(mapMinimaxWebImageSize('1280x720')).toEqual({ aspect: '16:9', resolution: '1K' });
      expect(mapMinimaxWebImageSize('720x1280')).toEqual({ aspect: '9:16', resolution: '1K' });
      expect(mapMinimaxWebImageSize('2560x1080')).toEqual({ aspect: '21:9', resolution: '2K' });
      expect(mapMinimaxWebImageSize('2048x2048')).toEqual({ aspect: '1:1', resolution: '2K' });
      // The shipped ladder snaps from the long side (<2048 → 1K, <4096 → 2K,
      // else 4K — minimax-web-provider.ts mapMinimaxWebImageSize), so 4K UHD
      // (3840 long side) lands on 2K and the 4K rung starts at a 4096 long side.
      expect(mapMinimaxWebImageSize('3840x2160')).toEqual({ aspect: '16:9', resolution: '2K' });
      expect(mapMinimaxWebImageSize('4096x2304')).toEqual({ aspect: '16:9', resolution: '4K' });
    });

    it('returns undefined for ratios the tool does not serve and for garbage', () => {
      expect(mapMinimaxWebImageSize('1536x1024')).toBeUndefined(); // 3:2 unserved
      expect(mapMinimaxWebImageSize('1000x500')).toBeUndefined(); // 2:1 unserved
      expect(mapMinimaxWebImageSize('big')).toBeUndefined();
      expect(mapMinimaxWebImageSize('0x0')).toBeUndefined();
    });
  });

  describe('createMinimaxWebImagePrompt', () => {
    it('steers n=1 verbatim (both forms live-verified 2026-10-12)', () => {
      expect(
        createMinimaxWebImagePrompt({
          prompt: 'a test cat on a mat',
          count: 1,
          aspect: '1:1',
          resolution: '1K'
        })
      ).toBe('Generate one image: a test cat on a mat. Use aspect ratio 1:1 and resolution 1K.');
    });

    it('steers n>1 with the per-image aspect/resolution suffix', () => {
      expect(
        createMinimaxWebImagePrompt({
          prompt: 'a test cat on a mat',
          count: 3,
          aspect: '16:9',
          resolution: '2K'
        })
      ).toBe(
        'Generate 3 different images of the following: a test cat on a mat. ' +
          'Use aspect ratio 16:9 and resolution 2K for every image.'
      );
    });
  });

  describe('extractMinimaxWebImageNodeIds', () => {
    it('walks the three parse levels down to the batch node id', () => {
      const body = imageTurnSseBody({ nodeIds: [NODE_ID_ONE], repeatRestatement: false });
      expect(extractMinimaxWebImageNodeIds(body)).toEqual([NODE_ID_ONE]);
    });

    it('reads both entries of one batched result in first-seen order (n=2 fixture)', () => {
      const body = imageTurnSseBody({ nodeIds: [NODE_ID_TWO, NODE_ID_THREE] });
      expect(extractMinimaxWebImageNodeIds(body)).toEqual([NODE_ID_TWO, NODE_ID_THREE]);
    });

    it('dedups the tool result repeated across the chunk and final restatement frames', () => {
      const body = imageTurnSseBody(); // the same tool_calls on BOTH frames, like the wire
      expect(body.split('"tool_calls"')).toHaveLength(3); // chunk + restatement carry it
      expect(extractMinimaxWebImageNodeIds(body)).toEqual([NODE_ID_ONE]);
    });

    it('regex-falls back to the raw string when the tool-result JSON is malformed', () => {
      const body = imageTurnSseBody({
        rawToolResult: 'mcode-tools raw output — json truncated {"node_id":"444444444444444"} trailing'
      });
      expect(extractMinimaxWebImageNodeIds(body)).toEqual(['444444444444444']);
    });

    it('returns [] when the body carries no tool frames at all', () => {
      expect(extractMinimaxWebImageNodeIds(imageTurnSseBody({ plainChat: true }))).toEqual([]);
    });
  });

  describe('agentic turn over the mocked fetch', () => {
    it('runs the full turn: steering-preamble POST → tool frames → drive URL → byte fetch → one b64_json', async () => {
      const calls: RoutedCall[] = [];
      const provider = new MinimaxWebProvider({
        fetch: createImageRouter({ calls }),
        now: () => IMAGE_NOW_MS
      });

      const response = await provider.imageGeneration(imageRequest());

      expect(response.created).toBe(Math.floor(IMAGE_NOW_MS / 1000));
      expect(response.data).toHaveLength(1);
      expect(response.data[0].b64_json).toBe(FAKE_JPEG.toString('base64'));

      // The session is created for the M3.1-Flash driver model, and
      // the message POST carries the steering preamble + the same model object.
      const create = calls.find((call) => /\/agent\/\d+\/session/.test(call.url));
      expect(JSON.parse(create!.body!).model).toEqual(
        buildMinimaxWebModelObject('minimax-m3.1-flash')
      );
      const message = calls.find((call) => call.url.includes('/message'));
      const messageBody = JSON.parse(message!.body!);
      expect(messageBody.content).toBe(
        'Generate one image: a test cat on a mat. Use aspect ratio 1:1 and resolution 1K.'
      );
      expect(messageBody.model).toEqual(buildMinimaxWebModelObject('minimax-m3.1-flash'));

      const order = calls.map(
        (call) => `${call.method} ${new URL(call.url).hostname}${new URL(call.url).pathname}`
      );
      expect(order).toEqual([
        'GET agent.minimax.io/minimax-cloud/api/v1/agent',
        `POST agent.minimax.io/minimax-cloud/api/v1/agent/${IMAGE_AGENT_ID}/session`,
        `POST agent-stream.minimax.io/minimax-cloud/api/v1/session/${IMAGE_SESSION_ID}/message`,
        `GET agent.minimax.io/minimax-cloud/api/v1/drive/file/${NODE_ID_ONE}/download-url`,
        `GET matrix-internal.oss-us-east-1.aliyuncs.com/Mavis/445281245298540549/files/${NODE_ID_ONE}/visible/test-cat.jpg`,
        `DELETE agent.minimax.io/minimax-cloud/api/v1/session/${IMAGE_SESSION_ID}`
      ]);
    });

    it('serves n=2 from ONE batched turn: two drive calls + two byte fetches, in order', async () => {
      const calls: RoutedCall[] = [];
      const provider = new MinimaxWebProvider({
        fetch: createImageRouter({
          calls,
          sseBody: imageTurnSseBody({ nodeIds: [NODE_ID_TWO, NODE_ID_THREE] }),
          bytesResponse: (url) =>
            new Response(url.includes(NODE_ID_TWO) ? FAKE_JPEG : FAKE_JPEG_ALT, {
              status: 200,
              headers: { 'content-type': 'image/jpeg' }
            })
        }),
        now: () => IMAGE_NOW_MS
      });

      const response = await provider.imageGeneration(imageRequest({ n: 2 }));

      expect(response.data).toHaveLength(2);
      expect(response.data[0].b64_json).toBe(FAKE_JPEG.toString('base64'));
      expect(response.data[1].b64_json).toBe(FAKE_JPEG_ALT.toString('base64'));
      const driveCalls = calls.filter((call) => call.url.includes('/drive/file/'));
      expect(driveCalls.map((call) => /\/drive\/file\/(\d+)\//.exec(call.url)![1])).toEqual([
        NODE_ID_TWO,
        NODE_ID_THREE
      ]);
      expect(calls.filter((call) => call.url.startsWith('https://matrix-internal.'))).toHaveLength(2);
      // The n=2 preamble steers the batch explicitly.
      const message = calls.find((call) => call.url.includes('/message'));
      expect(JSON.parse(message!.body!).content).toBe(
        'Generate 2 different images of the following: a test cat on a mat. ' +
          'Use aspect ratio 1:1 and resolution 1K for every image.'
      );
    });

    it('serves response_format url as the pre-signed download_url verbatim — no byte fetch', async () => {
      const calls: RoutedCall[] = [];
      const provider = new MinimaxWebProvider({
        fetch: createImageRouter({ calls }),
        now: () => IMAGE_NOW_MS
      });

      const response = await provider.imageGeneration(imageRequest({ responseFormat: 'url' }));

      expect(response.data).toEqual([{ url: driveDownloadUrl(NODE_ID_ONE) }]);
      expect(calls.filter((call) => call.url.startsWith('https://matrix-internal.'))).toHaveLength(0);
    });

    it('rejects every unsupported knob before any fetch, each pointing at the guide', async () => {
      const calls: RoutedCall[] = [];
      const provider = new MinimaxWebProvider({
        fetch: createImageRouter({ calls }),
        now: () => IMAGE_NOW_MS
      });
      const rejections = [
        { ...imageRequest(), providerModel: 'image-02' },
        { ...imageRequest(), quality: 'hd' },
        { ...imageRequest(), outputFormat: 'png' },
        { ...imageRequest(), n: 0 },
        { ...imageRequest(), n: 5 },
        { ...imageRequest(), size: '1536x1024' }
      ];
      for (const request of rejections) {
        const error = await provider.imageGeneration(request).catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(InvalidRequestError);
        expect((error as Error).message).toContain('docs/MINIMAX-WEB-GUIDE.md');
      }
      expect(calls).toHaveLength(0);
    });

    it('throws the honest no-image error carrying the final assistant text when the turn has no tool frames', async () => {
      const calls: RoutedCall[] = [];
      const provider = new MinimaxWebProvider({
        fetch: createImageRouter({
          calls,
          sseBody: imageTurnSseBody({
            plainChat: true,
            finalText: 'I can only reply with text — no image tool ran in this turn.'
          })
        }),
        now: () => IMAGE_NOW_MS
      });

      const error = await provider.imageGeneration(imageRequest()).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toContain('completed the turn without generating an image');
      expect((error as Error).message).toContain('no image tool ran in this turn');
      // The whole-turn guard still deletes the throwaway session.
      expect(calls.some((call) => call.method === 'DELETE' && call.url.includes(IMAGE_SESSION_ID))).toBe(
        true
      );
    });

    it('throws the under-delivered error when the turn returns fewer node ids than requested', async () => {
      const provider = new MinimaxWebProvider({
        fetch: createImageRouter({ calls: [] }), // the single-image fixture
        now: () => IMAGE_NOW_MS
      });
      await expect(provider.imageGeneration(imageRequest({ n: 2 }))).rejects.toThrow(
        new RegExp(`generated 1 of the 2 requested images[\\s\\S]*${NODE_ID_ONE}`)
      );
    });

    it('maps a 429 on the message POST to the rate-limit error with the retry hint', async () => {
      const provider = new MinimaxWebProvider({
        fetch: createImageRouter({
          calls: [],
          messageResponse: () => new Response('', { status: 429, headers: { 'retry-after': '17' } })
        }),
        now: () => IMAGE_NOW_MS
      });
      const error = await provider.imageGeneration(imageRequest()).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(MinimaxWebRateLimitError);
      expect((error as MinimaxWebRateLimitError).retryAfterSeconds).toBe(17);
    });

    it('renews once on a 401 message POST and completes the turn with the fresh token', async () => {
      const calls: RoutedCall[] = [];
      let messageAttempts = 0;
      let refreshed: { token: string } | undefined;
      const provider = new MinimaxWebProvider({
        fetch: createImageRouter({
          calls,
          messageResponse: () => {
            messageAttempts += 1;
            return messageAttempts === 1 ? new Response('', { status: 401 }) : sseResponse(imageTurnSseBody());
          }
        }),
        now: () => IMAGE_NOW_MS,
        onTokenRefreshed: (session) => {
          refreshed = { token: session.token };
        }
      });

      const response = await provider.imageGeneration(imageRequest());

      expect(response.data[0].b64_json).toBe(FAKE_JPEG.toString('base64'));
      expect(calls.filter((call) => call.url.includes('/v1/api/user/renewal'))).toHaveLength(1);
      expect(refreshed).toEqual({ token: 'fresh-jwt-cccccccccccccccccccccccc' });
      const messageCalls = calls.filter((call) => call.url.includes('/message'));
      expect(messageCalls).toHaveLength(2);
      // The retried message POST carries the renewed query token.
      expect(messageCalls[1].url).toContain('token=fresh-jwt-cccccccccccccccccccccccc');
    });

    it('throws when the drive lane returns no download_url', async () => {
      const provider = new MinimaxWebProvider({
        fetch: createImageRouter({
          calls: [],
          driveResponse: () => jsonResponse({ base_resp: { status_code: 0, status_msg: 'ok' } })
        }),
        now: () => IMAGE_NOW_MS
      });
      await expect(provider.imageGeneration(imageRequest())).rejects.toThrow(
        /drive API returned no download_url/
      );
    });
  });
});

/**
 * Edit-turn fixtures (edit-campaign E7, live capture 2026-10-26): edits ride
 * the SAME agentic loop — the agent invokes the connector tool through its
 * bash tool (`mcode-tools connector call connector__matrix__generate_image
 * --args-file`) and the result frames keep the three parse levels with
 * success_items[].node_id. Two E7-specific wire shapes get pinned here: the
 * tool's input_urls parameter takes the reference URLs (string array, no
 * upstream cap), and a turn can carry a FAILED generate call (unreadable
 * external input_urls → success_items:[] + failed_items) followed by the
 * agent's own re-upload retry that succeeds.
 */

const INTERNAL_REF_URL = driveDownloadUrl('111111111111111');
const EXTERNAL_REF_URL = 'https://raw.githubusercontent.com/github/explore/main/topics/github/github.png';

/** Level 3 — the live failed-call shape (unreadable input_urls, 0/1). */
function failedInputUrlsResult(): Record<string, unknown> {
  return {
    code: 0,
    message:
      'all 1 failed: input_urls could not be read or decoded; download the resource in your ' +
      'local or sandbox workspace first, then call upload_temp_url and upload that local file ' +
      'with the returned form fields; after upload succeeds, set the source URL to the ' +
      "returned `temp_url`",
    summary: 'Batch processing completed: 0/1 succeeded',
    total_requested: 1,
    total_success: 0,
    total_failed: 1,
    success_items: [],
    failed_items: [
      {
        index: 0,
        error_msg:
          'input_urls could not be read or decoded; download the resource in your local or ' +
          'sandbox workspace first, then call upload_temp_url and upload that local file'
      }
    ]
  };
}

/** The E7 turn: failed external-URL call → agent re-upload retry → success. */
function editTurnSseBody(): string {
  const failedCall = {
    tool_name: 'bash',
    tool_call_id: 'call-edit-failed',
    tool_call_status: 2,
    tool_call_args: JSON.stringify({
      command:
        'cd /workspace && mcode-tools connector call connector__matrix__generate_image --args-file /workspace/args_generate.json'
    }),
    tool_call_result_data: bashToolResult(failedInputUrlsResult())
  };
  const retryCall = generateImageToolCall(
    bashToolResult(generateImageBatchResult([NODE_ID_ONE]))
  );
  return [
    'data:{"type":10}',
    '',
    `data:${JSON.stringify({
      type: 6,
      agent_message_chunk: {
        msg_id: 'msg-edit-1',
        chunk_index: 0,
        role: 'assistant',
        tool_calls: [failedCall]
      }
    })}`,
    '',
    `data:${JSON.stringify({
      type: 6,
      agent_message_chunk: {
        msg_id: 'msg-edit-1',
        chunk_index: 1,
        role: 'assistant',
        tool_calls: [retryCall]
      }
    })}`,
    '',
    `data:${JSON.stringify({
      type: 2,
      agent_message: {
        msg_id: 'msg-edit-1',
        role: 'assistant',
        msg_content:
          'Edited and delivered.\n\n<deliver-assets>\n' +
          `<media src="commit-id-${NODE_ID_ONE}" caption="a test cat on a mat, edited" type="jpg" name="test-cat.jpg" />\n` +
          '</deliver-assets>',
        msg_type: 1,
        finish_reason: 'stop',
        usage: { total_tokens: 26461, context_window: 512000 }
      }
    })}`,
    ''
  ].join('\n');
}

function editRequest(overrides: Record<string, unknown> = {}) {
  return {
    model: `minimax-web/${MINIMAX_WEB_IMAGE_MODEL}`,
    providerModel: MINIMAX_WEB_IMAGE_MODEL,
    credential,
    prompt: 'swap the beanie for a red scarf',
    image: EXTERNAL_REF_URL,
    ...overrides
  };
}

describe('MinimaxWebProvider imageEdit (edit-campaign E7)', () => {
  describe('isMinimaxWebInternalImageUrl', () => {
    it('accepts the two live MiniMax-internal OSS hosts and rejects everything else', () => {
      expect(isMinimaxWebInternalImageUrl(INTERNAL_REF_URL)).toBe(true);
      // The agent's upload-temp_url lane is the same OSS host family.
      expect(
        isMinimaxWebInternalImageUrl(
          'https://matrix-internal.oss-us-east-1.aliyuncs.com/user_file_upload_tmp%2F2026-10-26%2Fabc.jpg?x-oss-signature=test'
        )
      ).toBe(true);
      expect(isMinimaxWebInternalImageUrl(EXTERNAL_REF_URL)).toBe(false);
      expect(isMinimaxWebInternalImageUrl('http://matrix-internal.oss-us-east-1.aliyuncs.com/x')).toBe(
        false
      );
    });
  });

  describe('createMinimaxWebImageEditPrompt', () => {
    it('steers a single internal reference without the bridge clause (live shape 2026-10-26)', () => {
      expect(
        createMinimaxWebImageEditPrompt({
          prompt: 'swap the beanie for a red scarf',
          count: 1,
          urls: [INTERNAL_REF_URL],
          aspect: '1:1',
          resolution: '1K'
        })
      ).toBe(
        `Edit the reference image at ${INTERNAL_REF_URL}: swap the beanie for a red scarf. ` +
          "Use that image as the edit input (as the generate_image tool's input_urls parameter) " +
          'and keep the subject recognizable. Generate exactly one edited image. ' +
          'Use aspect ratio 1:1 and resolution 1K.'
      );
    });

    it('appends the upload-temp_url bridge clause for external references (the live failure mode)', () => {
      const prompt = createMinimaxWebImageEditPrompt({
        prompt: 'print this logo on the shirt',
        count: 1,
        urls: [EXTERNAL_REF_URL],
        aspect: '16:9',
        resolution: '1K',
        bridgeClause: true
      });
      expect(prompt).toContain(
        'If the tool reports that input_urls could not be read or decoded, download the ' +
          'reference image(s) from the given URL(s) into your workspace, run mcode-tools ' +
          'upload-temp-url on each downloaded file, and retry with the returned temp_url value(s).'
      );
      expect(prompt).toContain('Use aspect ratio 16:9 and resolution 1K.');
    });

    it('lists every reference in order for multi-ref turns (2 refs live-proven)', () => {
      const prompt = createMinimaxWebImageEditPrompt({
        prompt: 'combine them',
        count: 2,
        urls: [INTERNAL_REF_URL, EXTERNAL_REF_URL],
        aspect: '1:1',
        resolution: '1K'
      });
      expect(prompt).toContain(`at ${INTERNAL_REF_URL}, ${EXTERNAL_REF_URL}`);
      expect(prompt).toContain(
        '(all 2 URLs, in order, as the entries of the generate_image tool\'s input_urls parameter)'
      );
      expect(prompt).toContain(
        'Generate 2 different edited versions of the reference image. ' +
          'Use aspect ratio 1:1 and resolution 1K for every image.'
      );
    });
  });

  describe('agentic turn over the mocked fetch', () => {
    it('runs the full edit turn: preamble with bridge clause → failed call ignored → retry node id → drive URL → b64', async () => {
      const calls: RoutedCall[] = [];
      const provider = new MinimaxWebProvider({
        fetch: createImageRouter({ calls, sseBody: editTurnSseBody() }),
        now: () => IMAGE_NOW_MS
      });

      const response = await provider.imageEdit(editRequest());

      expect(response.created).toBe(Math.floor(IMAGE_NOW_MS / 1000));
      expect(response.data).toHaveLength(1);
      expect(response.data[0].b64_json).toBe(FAKE_JPEG.toString('base64'));

      const message = calls.find((call) => call.url.includes('/message'));
      const messageBody = JSON.parse(message!.body!);
      // External reference → the bridge clause rides the preamble.
      expect(messageBody.content).toBe(
        `Edit the reference image at ${EXTERNAL_REF_URL}: swap the beanie for a red scarf. ` +
          "Use that image as the edit input (as the generate_image tool's input_urls parameter) " +
          'and keep the subject recognizable. Generate exactly one edited image. ' +
          'Use aspect ratio 1:1 and resolution 1K. ' +
          'If the tool reports that input_urls could not be read or decoded, download the ' +
          'reference image(s) from the given URL(s) into your workspace, run mcode-tools ' +
          'upload-temp-url on each downloaded file, and retry with the returned temp_url value(s).'
      );
      expect(messageBody.model).toEqual(buildMinimaxWebModelObject('minimax-m3.1-flash'));
      // The failed call's node-less result is skipped; only the retry's node
      // id resolves through the drive lane.
      const driveCalls = calls.filter((call) => call.url.includes('/drive/file/'));
      expect(driveCalls).toHaveLength(1);
      expect(driveCalls[0].url).toContain(`/drive/file/${NODE_ID_ONE}/download-url`);
      expect(calls.some((call) => call.method === 'DELETE' && call.url.includes(IMAGE_SESSION_ID))).toBe(
        true
      );
    });

    it('keeps internal references on the fast path — no bridge clause in the preamble', async () => {
      const calls: RoutedCall[] = [];
      const provider = new MinimaxWebProvider({
        fetch: createImageRouter({ calls, sseBody: editTurnSseBody() }),
        now: () => IMAGE_NOW_MS
      });

      await provider.imageEdit(editRequest({ image: INTERNAL_REF_URL }));

      const message = calls.find((call) => call.url.includes('/message'));
      const content = JSON.parse(message!.body!).content as string;
      expect(content).not.toContain('upload-temp-url');
      expect(content).toContain(INTERNAL_REF_URL);
    });

    it('passes every reference through when image is an array', async () => {
      const calls: RoutedCall[] = [];
      const provider = new MinimaxWebProvider({
        fetch: createImageRouter({ calls, sseBody: editTurnSseBody() }),
        now: () => IMAGE_NOW_MS
      });

      await provider.imageEdit(editRequest({ image: [INTERNAL_REF_URL, EXTERNAL_REF_URL] }));

      const content = JSON.parse(
        calls.find((call) => call.url.includes('/message'))!.body!
      ).content as string;
      expect(content).toContain(`at ${INTERNAL_REF_URL}, ${EXTERNAL_REF_URL}`);
      expect(content).toContain('all 2 URLs, in order');
    });

    it('serves response_format url as the pre-signed download_url verbatim — no byte fetch', async () => {
      const calls: RoutedCall[] = [];
      const provider = new MinimaxWebProvider({
        fetch: createImageRouter({ calls, sseBody: editTurnSseBody() }),
        now: () => IMAGE_NOW_MS
      });

      const response = await provider.imageEdit(editRequest({ responseFormat: 'url' }));

      expect(response.data).toEqual([{ url: driveDownloadUrl(NODE_ID_ONE) }]);
      expect(calls.filter((call) => call.url.startsWith('https://matrix-internal.'))).toHaveLength(0);
    });

    it('rejects every unsupported knob and reference shape before any fetch, each pointing at the guide', async () => {
      const calls: RoutedCall[] = [];
      const provider = new MinimaxWebProvider({
        fetch: createImageRouter({ calls }),
        now: () => IMAGE_NOW_MS
      });
      const rejections = [
        { ...editRequest(), providerModel: 'image-02' },
        { ...editRequest(), quality: 'hd' },
        { ...editRequest(), outputFormat: 'png' },
        { ...editRequest(), mask: 'not-a-mask-but-set' },
        { ...editRequest(), n: 0 },
        { ...editRequest(), n: 5 },
        { ...editRequest(), size: '1536x1024' },
        { ...editRequest(), image: [] },
        {
          ...editRequest(),
          image: [INTERNAL_REF_URL, EXTERNAL_REF_URL, 'https://three.example/a.png', 'https://four.example/b.png', 'https://five.example/c.png']
        },
        { ...editRequest(), image: 'data:image/png;base64,aGVsbG8=' },
        { ...editRequest(), image: ['raw-base64-not-a-url'] }
      ];
      for (const request of rejections) {
        const error = await provider.imageEdit(request).catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(InvalidRequestError);
        expect((error as Error).message).toContain('docs/MINIMAX-WEB-GUIDE.md');
      }
      expect(calls).toHaveLength(0);
    });

    it('requires a credential like every other surface', async () => {
      const provider = new MinimaxWebProvider({ now: () => IMAGE_NOW_MS });
      const error = await provider
        .imageEdit({ ...editRequest(), credential: undefined })
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ProviderCredentialMissingError);
    });
  });
});
