import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MINIMAX_TOKEN_PLAN_ONLY_MODEL,
  MINIMAX_TOKEN_PLAN_PROVIDER_ID,
  MINIMAX_TOKEN_PLAN_REMAINS_URL,
  MinimaxTokenPlanProvider
} from './minimax-token-plan-provider.js';
import { MINIMAX_DEFAULT_BASE_URL } from './minimax-provider.js';

// Fixture values stay innocuous — inline real-looking key prefixes trip the
// commit-checker even though every value here is an obvious fake.
const fixtureCredential = {
  provider: 'minimax-token-plan',
  type: 'api-key' as const,
  value: 'token-plan-fixture-key'
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  });
}

function sseResponse(events: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) {
        controller.enqueue(encoder.encode(event));
      }
      controller.close();
    }
  });
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

const remainsPayload = {
  model_remains: [
    {
      start_time: 1_791_261_720_404,
      end_time: 1_791_279_720_404,
      remains_time: 2_310_282,
      current_interval_total_count: 0,
      current_interval_usage_count: 0,
      model_name: 'general',
      current_weekly_total_count: 0,
      current_weekly_usage_count: 0,
      weekly_start_time: 1_791_207_543_682,
      weekly_end_time: 1_791_812_343_682,
      weekly_remains_time: 534_933_560,
      current_interval_status: 1,
      current_interval_remaining_percent: 99,
      current_weekly_status: 1,
      current_weekly_remaining_percent: 99
    }
  ],
  base_resp: { status_code: 0, status_msg: 'success' }
};

describe('MinimaxTokenPlanProvider', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('carries its own provider id over the shared MiniMax protocol', () => {
    const provider = new MinimaxTokenPlanProvider({ fetch: vi.fn() });
    expect(provider.id).toBe(MINIMAX_TOKEN_PLAN_PROVIDER_ID);
    expect(MINIMAX_TOKEN_PLAN_PROVIDER_ID).toBe('minimax-token-plan');
  });

  it('inherits tool support from the shared MiniMax protocol', () => {
    const provider = new MinimaxTokenPlanProvider({ fetch: vi.fn() });
    expect(provider.supportsTools).toBe(true);
  });

  it('posts chat completions against the same MiniMax base with bearer auth', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        id: 'chatcmpl_tokenplan_123',
        model: 'MiniMax-M3.1-Flash-Preview',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: 'pong' },
            finish_reason: 'stop'
          }
        ],
        usage: { prompt_tokens: 209, completion_tokens: 3 }
      })
    );
    const provider = new MinimaxTokenPlanProvider({ fetch: fetchMock });

    const response = await provider.chatCompletion({
      model: 'minimax-token-plan/MiniMax-M3.1-Flash-Preview',
      providerModel: 'MiniMax-M3.1-Flash-Preview',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'Reply with exactly: pong' }],
      maxTokens: 4096
    });

    // Live 2026-10-06: the Token-Plan-only model answers without an inline
    // reasoning block and echoes the canonical capitalized id verbatim.
    expect(response).toEqual({
      id: 'chatcmpl_tokenplan_123',
      model: 'MiniMax-M3.1-Flash-Preview',
      content: 'pong',
      usage: { inputTokens: 209, outputTokens: 3 }
    });
    expect(fetchMock.mock.calls[0][0]).toBe(`${MINIMAX_DEFAULT_BASE_URL}/chat/completions`);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>).authorization).toBe(
      'Bearer token-plan-fixture-key'
    );
    expect(JSON.parse(String(init.body)).model).toBe('MiniMax-M3.1-Flash-Preview');
  });

  it('forwards service_tier through the inherited chat body builder', async () => {
    // Phase 0 (2026-10-09): the Token-Plan upstream accepts service_tier the
    // same as PAYG, and the subclass inherits createMinimaxChatBody unchanged.
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        id: 'chatcmpl_tokenplan_tier',
        model: 'MiniMax-M3',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: 'pong' },
            finish_reason: 'stop'
          }
        ]
      })
    );
    const provider = new MinimaxTokenPlanProvider({ fetch: fetchMock });

    await provider.chatCompletion({
      model: 'minimax-token-plan/MiniMax-M3',
      providerModel: 'MiniMax-M3',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }],
      serviceTier: 'priority'
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).service_tier).toBe('priority');
  });

  it('streams through the inherited MiniMax SSE parser unchanged', async () => {
    // Live 2026-10-06: byte-identical SSE shape to the PAYG surface (inline
    // think-tag reasoning on M3, usage on the trailing choices-empty chunk,
    // no [DONE]).
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl_tp_s","choices":[{"index":0,"delta":{"role":"assistant","content":"pong"},"finish_reason":"stop"}]}\n\n',
        'data: {"id":"chatcmpl_tp_s","choices":[],"usage":{"prompt_tokens":181,"completion_tokens":20,"completion_tokens_details":{"reasoning_tokens":19}}}\n\n'
      ])
    );
    const provider = new MinimaxTokenPlanProvider({ fetch: fetchMock });

    const events = [];
    for await (const event of provider.streamChatCompletion({
      model: 'minimax-token-plan/MiniMax-M3',
      providerModel: 'MiniMax-M3',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }]
    })) {
      events.push(event);
    }

    const chunks = events.map((event) => event.data as Record<string, unknown>);
    // The parser opens with a role frame, then content, and the finish +
    // usage ride the deferred closing chunk (no [DONE] upstream).
    expect(chunks[0].choices).toEqual([
      { index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }
    ]);
    expect(chunks[1].choices).toEqual([
      { index: 0, delta: { content: 'pong' }, finish_reason: null }
    ]);
    expect(chunks.at(-1)?.choices).toEqual([{ index: 0, delta: {}, finish_reason: 'stop' }]);
    // The closing chunk carries the flat usage pair only (details are not
    // forwarded by the shared parser — same as the PAYG surface).
    expect(chunks.at(-1)?.usage).toEqual({ prompt_tokens: 181, completion_tokens: 20 });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.stream).toBe(true);
    expect(body.stream_options).toEqual({ include_usage: true });
  });

  it('posts native Anthropic messages to the shared /anthropic surface', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        id: 'msg_tokenplan_123',
        type: 'message',
        role: 'assistant',
        model: 'MiniMax-M3.1-Flash-Preview',
        content: [
          { type: 'thinking', thinking: 'We need answer exactly pong.', signature: 'sig-fixture' },
          { type: 'text', text: 'pong' }
        ],
        stop_reason: 'end_turn',
        usage: { input_tokens: 1, output_tokens: 10 }
      })
    );
    const provider = new MinimaxTokenPlanProvider({ fetch: fetchMock });

    const response = await provider.messages({
      model: 'minimax-token-plan/MiniMax-M3.1-Flash-Preview',
      providerModel: 'MiniMax-M3.1-Flash-Preview',
      credential: fixtureCredential,
      maxTokens: 4096,
      messages: [{ role: 'user', content: 'Reply with exactly: pong' }]
    });

    // Live 2026-10-06: on /anthropic the Token-Plan-only model emits proper
    // thinking blocks; toProviderTextResult keeps the answer text.
    expect(response.content).toBe('pong');
    expect(fetchMock.mock.calls[0][0]).toBe(
      `${MINIMAX_DEFAULT_BASE_URL.replace(/\/v1$/, '')}/anthropic/v1/messages`
    );
  });

  it('throws the Token Plan credential hint when the Subscription Key is missing', async () => {
    const provider = new MinimaxTokenPlanProvider({ fetch: vi.fn() });

    await expect(
      provider.chatCompletion({
        model: 'minimax-token-plan/MiniMax-M3',
        providerModel: 'MiniMax-M3',
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('MINIMAX_TOKEN_PLAN_API_KEY');

    await expect(
      provider.messages({
        model: 'minimax-token-plan/MiniMax-M3',
        providerModel: 'MiniMax-M3',
        maxTokens: 128,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('Subscription Key');
  });

  it('appends the Token-Plan-only model to the upstream /models catalog', async () => {
    // Live 2026-10-06: /models answers with the PAYG catalog even under the
    // Subscription Key — the Token-Plan-only id is never listed.
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        object: 'list',
        data: [{ id: 'MiniMax-M3' }, { id: 'MiniMax-M2.7' }, { id: 'MiniMax-M2.5' }]
      })
    );
    const provider = new MinimaxTokenPlanProvider({ fetch: fetchMock });

    const models = await provider.listModels({ credential: fixtureCredential });

    expect(models).toEqual(['MiniMax-M3', 'MiniMax-M2.7', 'MiniMax-M2.5', MINIMAX_TOKEN_PLAN_ONLY_MODEL]);
    expect(fetchMock.mock.calls[0][0]).toBe(`${MINIMAX_DEFAULT_BASE_URL}/models`);
  });

  it('keeps listModels idempotent when upstream already lists the only-model', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        object: 'list',
        data: [{ id: 'MiniMax-M3' }, { id: MINIMAX_TOKEN_PLAN_ONLY_MODEL }]
      })
    );
    const provider = new MinimaxTokenPlanProvider({ fetch: fetchMock });

    expect(await provider.listModels({ credential: fixtureCredential })).toEqual([
      'MiniMax-M3',
      MINIMAX_TOKEN_PLAN_ONLY_MODEL
    ]);
  });

  it('does not append the only-model when no credential keeps the dynamic catalog empty', async () => {
    const provider = new MinimaxTokenPlanProvider({ fetch: vi.fn() });

    expect(await provider.listModels({})).toEqual([]);
  });

  it('maps the quota remains endpoint onto a key status with window detail', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(remainsPayload));
    const provider = new MinimaxTokenPlanProvider({ fetch: fetchMock });

    const status = await provider.keyStatus({ credential: fixtureCredential });

    expect(fetchMock.mock.calls[0][0]).toBe(MINIMAX_TOKEN_PLAN_REMAINS_URL);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>).authorization).toBe(
      'Bearer token-plan-fixture-key'
    );

    expect(status.usage).toBe(1);
    expect(status.limit).toBe(100);
    expect(status.detail).toContain('5h window 99% left');
    expect(status.detail).toContain('weekly 99% left');
    expect(status.detail).toContain('resets');
  });

  it('tolerates an empty model_remains array in the key status', async () => {
    const provider = new MinimaxTokenPlanProvider({
      fetch: vi.fn(async () => jsonResponse({ model_remains: [] }))
    });

    const status = await provider.keyStatus({ credential: fixtureCredential });

    expect(status.usage).toBe(0);
    expect(status.detail).toBeUndefined();
  });

  it('surfaces key-status failures with status and body', async () => {
    const provider = new MinimaxTokenPlanProvider({
      fetch: vi.fn(async () => jsonResponse({ error: 'expired' }, 401))
    });

    await expect(provider.keyStatus({ credential: fixtureCredential })).rejects.toThrow(
      'Minimax token plan key status failed (401)'
    );
  });

  it('throws the Token Plan credential hint from keyStatus without a credential', async () => {
    const provider = new MinimaxTokenPlanProvider({ fetch: vi.fn() });

    await expect(provider.keyStatus({})).rejects.toThrow('MINIMAX_TOKEN_PLAN_API_KEY');
  });

  it('lets a custom remains URL override the documented endpoint', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(remainsPayload));
    const provider = new MinimaxTokenPlanProvider({
      fetch: fetchMock,
      remainsUrl: 'https://minimax-quotas.test/v1/token_plan/remains/'
    });

    await provider.keyStatus({ credential: fixtureCredential });

    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://minimax-quotas.test/v1/token_plan/remains'
    );
  });
});

describe('MinimaxTokenPlanProvider imageGeneration', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // The image method is INHERITED from the PAYG twin (the 2026-10-12 round
  // only made it reachable: static + capability — the Subscription Key is
  // accepted on /v1/image_generation, live 200 + real image). These tests
  // pin the twin wiring: same base URL, Subscription-Key bearer, and the
  // in-band base_resp error channel — the full param matrix lives in the
  // MinimaxProvider image suite.
  const imageRequest = {
    model: 'minimax-token-plan/image-01',
    providerModel: 'image-01',
    credential: fixtureCredential,
    prompt: 'a watercolor cat astronaut',
    responseFormat: 'b64_json' as const
  };

  it('generates via the shared /image_generation endpoint under the Subscription Key', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        data: { image_base64: ['aGVsbG8='] },
        metadata: { success_count: '1', failed_count: '0' },
        base_resp: { status_code: 0, status_msg: 'success' }
      })
    );
    const provider = new MinimaxTokenPlanProvider({ fetch: fetchMock });

    const response = await provider.imageGeneration(imageRequest);

    expect(response.data).toEqual([{ b64_json: 'aGVsbG8=' }]);
    expect(fetchMock.mock.calls[0][0]).toBe(`${MINIMAX_DEFAULT_BASE_URL}/image_generation`);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>).authorization).toBe(
      'Bearer token-plan-fixture-key'
    );
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'image-01',
      prompt: 'a watercolor cat astronaut',
      response_format: 'base64'
    });
  });

  it('throws the in-band base_resp error verbatim on a status-200 failure', async () => {
    const provider = new MinimaxTokenPlanProvider({
      fetch: vi.fn(async () =>
        jsonResponse({
          data: {},
          base_resp: { status_code: 2056, status_msg: 'window exhausted' }
        })
      )
    });

    await expect(provider.imageGeneration(imageRequest)).rejects.toThrow(
      'Minimax image generation failed (2056): window exhausted'
    );
  });

  it('throws the Token Plan credential hint without a credential', async () => {
    const provider = new MinimaxTokenPlanProvider({ fetch: vi.fn() });

    await expect(provider.imageGeneration({ ...imageRequest, credential: undefined })).rejects.toThrow(
      'MINIMAX_TOKEN_PLAN_API_KEY'
    );
  });
});

describe('MinimaxTokenPlanProvider speechGeneration (audio twin)', () => {
  const HEX_MP3 = Buffer.from(new Uint8Array([0x49, 0x44, 0x33, 0x04])).toString('hex');

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('inherits the t2a_v2 lane from the PAYG twin, on the same endpoint with the Subscription Key', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        data: { audio: HEX_MP3 },
        base_resp: { status_code: 0, status_msg: 'success' }
      })
    );
    const provider = new MinimaxTokenPlanProvider({ fetch: fetchMock });

    const response = await provider.speechGeneration({
      model: 'minimax-token-plan/speech-2.8-hd',
      providerModel: 'speech-2.8-hd',
      credential: fixtureCredential,
      input: 'hello from the token plan twin',
      voice: 'English_expressive_narrator',
      responseFormat: 'mp3'
    });

    expect(Array.from(response.audio)).toEqual([0x49, 0x44, 0x33, 0x04]);
    expect(response.contentType).toBe('audio/mpeg');
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${MINIMAX_DEFAULT_BASE_URL}/t2a_v2`);
    expect((init.headers as Record<string, string>).authorization).toBe(
      'Bearer token-plan-fixture-key'
    );
    expect(JSON.parse(String(init.body))).toMatchObject({
      model: 'speech-2.8-hd',
      voice_setting: { voice_id: 'English_expressive_narrator' }
    });
  });

  it('throws the token-plan credential hint when the key is missing', async () => {
    const fetchMock = vi.fn();
    const provider = new MinimaxTokenPlanProvider({ fetch: fetchMock });

    const error = await provider
      .speechGeneration({
        model: 'minimax-token-plan/speech-2.8-turbo',
        providerModel: 'speech-2.8-turbo',
        input: 'hi',
        voice: 'English_expressive_narrator',
        responseFormat: 'mp3'
      })
      .catch((caught: unknown) => caught);

    expect((error as Error).message).toContain('MINIMAX_TOKEN_PLAN_API_KEY');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
