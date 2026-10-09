import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PERPLEXITY_DEFAULT_BASE_URL,
  PerplexityProvider,
  chatMessagesToResponsesInput,
  createPerplexityHeaders
} from './perplexity-provider.js';

// Fixture values stay innocuous — inline real-looking key prefixes trip the
// commit-checker even though every value here is an obvious fake.
const fixtureCredential = {
  provider: 'perplexity',
  type: 'api-key' as const,
  value: 'perplexity-fixture-key'
};

// Live-verified 2026-10-08: tool defs are FLAT on the Responses surface
// (not the nested chat shape).
const fixtureTool = {
  type: 'function' as const,
  function: {
    name: 'get_weather',
    description: 'Current weather for a city',
    parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] }
  }
};

// The native Responses surface takes flat defs verbatim — no nesting step.
const flatResponsesTool = {
  type: 'function' as const,
  name: 'get_weather',
  description: 'Current weather for a city',
  parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] }
};

// Captured live 2026-10-08 on perplexity/glm-5.3-flash (verbatim shape:
// message output item, cost/details extras, incomplete_details:null).
function createResponsesPayload(): Response {
  return new Response(
    JSON.stringify({
      id: 'resp_1c9e2f60-6f2b-4a35-9f0e-3a2b7d51c8aa',
      object: 'response',
      model: 'perplexity/glm-5.3-flash',
      status: 'completed',
      output: [
        {
          type: 'message',
          id: 'msg_8b7d4c2a-1f3e-4c6b-a2d9-0e5f7a9b3c11',
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'output_text', text: 'OK', annotations: [] }]
        }
      ],
      incomplete_details: null,
      usage: {
        input_tokens: 37,
        output_tokens: 36,
        total_tokens: 73,
        cost: { currency: 'USD', input_cost: 0.00001, output_cost: 0.00002, total_cost: 0.00003 },
        input_tokens_details: { cached_tokens: 0 },
        output_tokens_details: { reasoning_tokens: 0 }
      }
    }),
    { status: 200, headers: { 'content-type': 'application/json' } }
  );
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

async function collectStream(
  provider: PerplexityProvider,
  request: Parameters<PerplexityProvider['streamChatCompletion']>[0]
) {
  const events = [];
  for await (const event of provider.streamChatCompletion(request)) {
    events.push(event);
  }
  return events;
}

async function collectResponsesStream(
  provider: PerplexityProvider,
  request: Parameters<PerplexityProvider['streamResponses']>[0]
) {
  const events = [];
  for await (const event of provider.streamResponses(request)) {
    events.push(event);
  }
  return events;
}

describe('PerplexityProvider', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('delegates chat completions to POST /responses with a translated body', async () => {
    const fetchMock = vi.fn(async () => createResponsesPayload());
    const provider = new PerplexityProvider({ fetch: fetchMock });

    const response = await provider.chatCompletion({
      model: 'perplexity/glm-5.3-flash',
      providerModel: 'perplexity/glm-5.3-flash',
      credential: fixtureCredential,
      messages: [
        { role: 'system', content: 'You are helpful.' },
        { role: 'user', content: 'Say hello.' }
      ],
      temperature: 0.2,
      maxTokens: 50
    });

    expect(response).toEqual({
      id: 'resp_1c9e2f60-6f2b-4a35-9f0e-3a2b7d51c8aa',
      model: 'perplexity/glm-5.3-flash',
      content: 'OK',
      usage: { inputTokens: 37, outputTokens: 36 },
      finishReason: 'stop'
    });
    expect(fetchMock).toHaveBeenCalledWith(
      `${PERPLEXITY_DEFAULT_BASE_URL}/responses`,
      expect.objectContaining({
        method: 'POST',
        headers: {
          authorization: 'Bearer perplexity-fixture-key',
          'content-type': 'application/json'
        }
      })
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'perplexity/glm-5.3-flash',
      input: [
        { role: 'system', content: 'You are helpful.' },
        { role: 'user', content: 'Say hello.' }
      ],
      temperature: 0.2,
      max_output_tokens: 50,
      store: false,
      stream: false
    });
  });

  it('maps function_call output items onto toolCalls correlated by call_id', async () => {
    // Live shape 2026-10-08 (get_weather round-trip): the function_call rides
    // as an extra output item next to the message item.
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            id: 'resp_4d2e8a10-93c1-4f6b-b5a7-2c8e1d9f0b33',
            object: 'response',
            model: 'perplexity/kimi-k3',
            status: 'completed',
            output: [
              {
                type: 'message',
                id: 'msg_7a1c5e90-2b4d-4f8a-9c3e-6d0b2f7a5c44',
                role: 'assistant',
                status: 'completed',
                content: [
                  { type: 'output_text', text: 'Checking the weather.', annotations: [] }
                ]
              },
              {
                type: 'function_call',
                id: 'fc_5e9f1b20-7c3a-4d8e-b6f2-1a4c8e0d9b55',
                call_id: 'fc-call-6b2d8c31-8e4f-4a9c-a7d3-2b5f9e1c0a66',
                name: 'get_weather',
                arguments: '{"city":"Paris"}',
                status: 'completed'
              }
            ],
            incomplete_details: null,
            usage: { input_tokens: 41, output_tokens: 19, total_tokens: 60 }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    );
    const provider = new PerplexityProvider({ fetch: fetchMock });

    const response = await provider.chatCompletion({
      model: 'perplexity/kimi-k3',
      providerModel: 'perplexity/kimi-k3',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'What is the weather in Paris?' }],
      tools: [fixtureTool],
      toolChoice: 'auto'
    });

    expect(response.toolCalls).toEqual([
      {
        id: 'fc-call-6b2d8c31-8e4f-4a9c-a7d3-2b5f9e1c0a66',
        type: 'function',
        function: { name: 'get_weather', arguments: '{"city":"Paris"}' }
      }
    ]);
    expect(response.finishReason).toBe('tool_calls');
  });

  it('maps an incomplete response (reasoning burned the budget) onto finishReason length', async () => {
    // Live trap 2026-10-08 (glm-5.3 family): max_output_tokens:50 can be
    // spent entirely on hidden reasoning — status "incomplete", empty output.
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            id: 'resp_0a3f6d92-4b8c-4e1a-8f5d-9c2e6b0a3d77',
            object: 'response',
            model: 'perplexity/glm-5.3',
            status: 'incomplete',
            output: [],
            incomplete_details: { reason: 'max_output_tokens' },
            usage: {
              input_tokens: 12,
              output_tokens: 50,
              total_tokens: 62,
              output_tokens_details: { reasoning_tokens: 50 }
            }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    );
    const provider = new PerplexityProvider({ fetch: fetchMock });

    const response = await provider.chatCompletion({
      model: 'perplexity/glm-5.3',
      providerModel: 'perplexity/glm-5.3',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'Reply with the single word: ok' }],
      maxTokens: 50
    });

    expect(response.content).toBe('');
    expect(response.finishReason).toBe('length');
    expect(response.usage).toEqual({ inputTokens: 12, outputTokens: 50 });
  });

  it.each([
    ['minimal', 'low'],
    ['low', 'low'],
    ['medium', 'medium'],
    ['high', 'high'],
    ['max', 'high']
  ] as const)('maps reasoningEffort %s onto reasoning.effort %j', async (effort, expected) => {
    const fetchMock = vi.fn(async () => createResponsesPayload());
    const provider = new PerplexityProvider({ fetch: fetchMock });

    await provider.chatCompletion({
      model: 'perplexity/kimi-k3',
      providerModel: 'perplexity/kimi-k3',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }],
      reasoningEffort: effort
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).reasoning).toEqual({ effort: expected });
  });

  it('omits the reasoning field entirely when reasoningEffort is absent', async () => {
    const fetchMock = vi.fn(async () => createResponsesPayload());
    const provider = new PerplexityProvider({ fetch: fetchMock });

    await provider.chatCompletion({
      model: 'perplexity/kimi-k3',
      providerModel: 'perplexity/kimi-k3',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect('reasoning' in body).toBe(false);
  });

  it('flattens tools and tool_choice onto the Responses shape, suppressing both on none', async () => {
    const fetchMock = vi.fn(async () => createResponsesPayload());
    const provider = new PerplexityProvider({ fetch: fetchMock });

    await provider.chatCompletion({
      model: 'perplexity/kimi-k3',
      providerModel: 'perplexity/kimi-k3',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'What is the weather in Paris?' }],
      tools: [fixtureTool],
      toolChoice: 'auto'
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body.tools).toEqual([
      {
        type: 'function',
        name: 'get_weather',
        description: 'Current weather for a city',
        parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] }
      }
    ]);
    expect(body.tool_choice).toBe('auto');

    // toolChoice 'none' means "do not call tools" — both keys stay off.
    await provider.chatCompletion({
      model: 'perplexity/kimi-k3',
      providerModel: 'perplexity/kimi-k3',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'What is the weather in Paris?' }],
      tools: [fixtureTool],
      toolChoice: 'none'
    });

    const [, noneInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    const noneBody = JSON.parse(String(noneInit.body)) as Record<string, unknown>;
    expect('tools' in noneBody).toBe(false);
    expect('tool_choice' in noneBody).toBe(false);

    // The nested chat function choice collapses to the flat {type:'function', name}.
    await provider.chatCompletion({
      model: 'perplexity/kimi-k3',
      providerModel: 'perplexity/kimi-k3',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'What is the weather in Paris?' }],
      tools: [fixtureTool],
      toolChoice: { type: 'function', function: { name: 'get_weather' } }
    });

    const [, namedInit] = fetchMock.mock.calls[2] as [string, RequestInit];
    const namedBody = JSON.parse(String(namedInit.body)) as Record<string, unknown>;
    expect(namedBody.tool_choice).toEqual({ type: 'function', name: 'get_weather' });
  });

  it('passes required tool_choice verbatim', async () => {
    const fetchMock = vi.fn(async () => createResponsesPayload());
    const provider = new PerplexityProvider({ fetch: fetchMock });

    await provider.chatCompletion({
      model: 'perplexity/kimi-k3',
      providerModel: 'perplexity/kimi-k3',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'Weather?' }],
      tools: [fixtureTool],
      toolChoice: 'required'
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).tool_choice).toBe('required');
  });

  it('lets an explicit base URL override the default', async () => {
    const fetchMock = vi.fn(async () => createResponsesPayload());
    const provider = new PerplexityProvider({
      fetch: fetchMock,
      baseUrl: 'https://perplexity.test/api/v1/'
    });

    await provider.chatCompletion({
      model: 'perplexity/glm-5.3-flash',
      providerModel: 'perplexity/glm-5.3-flash',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(fetchMock.mock.calls[0][0]).toBe('https://perplexity.test/api/v1/responses');
  });

  it('throws a helpful error when the API key is missing', async () => {
    const provider = new PerplexityProvider({ fetch: vi.fn() });

    await expect(
      provider.chatCompletion({
        model: 'perplexity/glm-5.3-flash',
        providerModel: 'perplexity/glm-5.3-flash',
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('PERPLEXITY_API_KEY');
  });

  it('surfaces the bad-key 401 envelope verbatim', async () => {
    // Live-verified 2026-10-08: a wrong key answers 401 with this envelope.
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            error: {
              message:
                'Invalid API key provided. You can find your API key at https://console.perplexity.ai.',
              type: 'invalid_api_key',
              code: 401
            }
          }),
          { status: 401 }
        )
    );
    const provider = new PerplexityProvider({ fetch: fetchMock });

    await expect(
      provider.chatCompletion({
        model: 'perplexity/glm-5.3-flash',
        providerModel: 'perplexity/glm-5.3-flash',
        credential: fixtureCredential,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow(
      'Perplexity request failed (401): {"error":{"message":"Invalid API key provided. ' +
        'You can find your API key at https://console.perplexity.ai.","type":"invalid_api_key","code":401}}'
    );
  });

  it('surfaces the bogus-slug 400 envelope with status and body', async () => {
    // Live-verified 2026-10-08: an unsupported model id answers 400.
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            error: {
              message: 'validation failed: model "perplexity/nope" is not supported',
              type: 'invalid_request',
              code: 400
            }
          }),
          { status: 400 }
        )
    );
    const provider = new PerplexityProvider({ fetch: fetchMock });

    await expect(
      provider.chatCompletion({
        model: 'perplexity/nope',
        providerModel: 'perplexity/nope',
        credential: fixtureCredential,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow(
      'Perplexity request failed (400): {"error":{"message":"validation failed: model ' +
        '\\"perplexity/nope\\" is not supported","type":"invalid_request","code":400}}'
    );
  });

  it('streams content deltas as chat chunks and closes with usage on response.completed', async () => {
    // Recorded live shape: event:+data: pairs, sequence_number noise, no
    // [DONE] sentinel — the stream ends after response.completed.
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'event: response.created\ndata: {"type":"response.created","sequence_number":0,"response":{"id":"resp_1c9e2f60","model":"perplexity/glm-5.3-flash","status":"in_progress"}}\n\n',
        'event: response.in_progress\ndata: {"type":"response.in_progress","sequence_number":1,"response":{"id":"resp_1c9e2f60"}}\n\n',
        'event: response.output_item.added\ndata: {"type":"response.output_item.added","sequence_number":2,"output_index":0,"item":{"type":"message","id":"msg_8b7d4c2a","role":"assistant","status":"in_progress","content":[]}}\n\n',
        'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","sequence_number":3,"item_id":"msg_8b7d4c2a","output_index":0,"content_index":0,"delta":"Hello "}\n\n',
        'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","sequence_number":4,"item_id":"msg_8b7d4c2a","output_index":0,"content_index":0,"delta":"from "}\n\n',
        'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","sequence_number":5,"item_id":"msg_8b7d4c2a","output_index":0,"content_index":0,"delta":"Perplexity"}\n\n',
        'event: response.output_text.done\ndata: {"type":"response.output_text.done","sequence_number":6,"item_id":"msg_8b7d4c2a","output_index":0,"content_index":0,"text":"Hello from Perplexity"}\n\n',
        'event: response.output_item.done\ndata: {"type":"response.output_item.done","sequence_number":7,"output_index":0,"item":{"type":"message","id":"msg_8b7d4c2a","role":"assistant","status":"completed","content":[{"type":"output_text","text":"Hello from Perplexity","annotations":[]}]}}\n\n',
        'event: response.completed\ndata: {"type":"response.completed","sequence_number":8,"response":{"id":"resp_1c9e2f60","model":"perplexity/glm-5.3-flash","status":"completed","usage":{"input_tokens":37,"output_tokens":36,"total_tokens":73}}}\n\n'
      ])
    );
    const provider = new PerplexityProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'perplexity/glm-5.3-flash',
      providerModel: 'perplexity/glm-5.3-flash',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    const chunks = events.map((event) => event.data as Record<string, unknown>);
    expect(chunks).toHaveLength(5);

    expect(chunks[0].choices).toEqual([
      { index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }
    ]);
    expect(chunks[1].choices).toEqual([
      { index: 0, delta: { content: 'Hello ' }, finish_reason: null }
    ]);
    expect(chunks[2].choices).toEqual([{ index: 0, delta: { content: 'from ' }, finish_reason: null }]);
    expect(chunks[3].choices).toEqual([
      { index: 0, delta: { content: 'Perplexity' }, finish_reason: null }
    ]);
    expect(chunks[4].choices).toEqual([{ index: 0, delta: {}, finish_reason: 'stop' }]);
    expect(chunks[4].usage).toEqual({ prompt_tokens: 37, completion_tokens: 36 });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body.stream).toBe(true);
    expect(body.store).toBe(false);
  });

  it('emits one whole tool-call chunk per function_call item and closes with tool_calls', async () => {
    // Live shape 2026-10-08: function-call items arrive WHOLE in
    // output_item.added — there are NO argument-delta events on this backend.
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'event: response.created\ndata: {"type":"response.created","sequence_number":0,"response":{"id":"resp_4d2e8a10","model":"perplexity/kimi-k3","status":"in_progress"}}\n\n',
        'event: response.output_item.added\ndata: {"type":"response.output_item.added","sequence_number":1,"output_index":0,"item":{"type":"function_call","id":"fc_5e9f1b20","call_id":"fc-call-6b2d8c31","name":"get_weather","arguments":"{\\"city\\":\\"Paris\\"}","status":"completed"}}\n\n',
        'event: response.completed\ndata: {"type":"response.completed","sequence_number":2,"response":{"id":"resp_4d2e8a10","model":"perplexity/kimi-k3","status":"completed","usage":{"input_tokens":41,"output_tokens":19,"total_tokens":60}}}\n\n'
      ])
    );
    const provider = new PerplexityProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'perplexity/kimi-k3',
      providerModel: 'perplexity/kimi-k3',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'What is the weather in Paris?' }],
      tools: [fixtureTool],
      toolChoice: 'auto'
    });

    const chunks = events.map((event) => event.data as Record<string, unknown>);
    expect(chunks).toHaveLength(2);
    expect(chunks[0].choices).toEqual([
      {
        index: 0,
        delta: {
          tool_calls: [
            {
              index: 0,
              id: 'fc-call-6b2d8c31',
              type: 'function',
              function: { name: 'get_weather', arguments: '{"city":"Paris"}' }
            }
          ]
        },
        finish_reason: null
      }
    ]);
    expect(chunks[1].choices).toEqual([{ index: 0, delta: {}, finish_reason: 'tool_calls' }]);
    expect(chunks[1].usage).toEqual({ prompt_tokens: 41, completion_tokens: 19 });
  });

  it('maps an incomplete stream onto finish_reason length', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'event: response.output_item.added\ndata: {"type":"response.output_item.added","sequence_number":0,"output_index":0,"item":{"type":"message","id":"msg_0a3f6d92","role":"assistant","status":"in_progress","content":[]}}\n\n',
        'event: response.completed\ndata: {"type":"response.completed","sequence_number":1,"response":{"id":"resp_0a3f6d92","model":"perplexity/glm-5.3","status":"incomplete","incomplete_details":{"reason":"max_output_tokens"},"usage":{"input_tokens":12,"output_tokens":50,"total_tokens":62}}}\n\n'
      ])
    );
    const provider = new PerplexityProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'perplexity/glm-5.3',
      providerModel: 'perplexity/glm-5.3',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'Reply with the single word: ok' }],
      maxTokens: 50
    });

    const chunks = events.map((event) => event.data as Record<string, unknown>);
    expect(chunks.at(-1)?.choices).toEqual([{ index: 0, delta: {}, finish_reason: 'length' }]);
  });

  it('closes a stream that ends without response.completed', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'event: response.output_item.added\ndata: {"type":"response.output_item.added","sequence_number":0,"output_index":0,"item":{"type":"message","id":"msg_partial","role":"assistant","status":"in_progress","content":[]}}\n\n',
        'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","sequence_number":1,"item_id":"msg_partial","output_index":0,"content_index":0,"delta":"partial"}\n\n'
      ])
    );
    const provider = new PerplexityProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'perplexity/glm-5.3-flash',
      providerModel: 'perplexity/glm-5.3-flash',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    const chunks = events.map(
      (event) => event.data as { choices?: Array<{ finish_reason?: string | null }> }
    );
    expect(chunks.at(-1)?.choices?.[0]?.finish_reason).toBe('stop');
  });

  it('parses events by the JSON type when the event: name is absent', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"type":"response.output_item.added","output_index":0,"item":{"type":"message","id":"msg_plain","role":"assistant","status":"in_progress","content":[]}}\n\n',
        'data: {"type":"response.output_text.delta","item_id":"msg_plain","output_index":0,"content_index":0,"delta":"plain"}\n\n',
        'data: {"type":"response.completed","response":{"id":"resp_plain","status":"completed","usage":{"input_tokens":1,"output_tokens":1}}}\n\n'
      ])
    );
    const provider = new PerplexityProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'perplexity/glm-5.3-flash',
      providerModel: 'perplexity/glm-5.3-flash',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    const chunks = events.map((event) => event.data as Record<string, unknown>);
    expect(chunks[0].choices).toEqual([
      { index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }
    ]);
    expect(chunks[1].choices).toEqual([{ index: 0, delta: { content: 'plain' }, finish_reason: null }]);
    expect(chunks[2].choices).toEqual([{ index: 0, delta: {}, finish_reason: 'stop' }]);
  });

  it('rejects a 200 response that is not an event stream', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { message: 'bad model' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
    );
    const provider = new PerplexityProvider({ fetch: fetchMock });

    await expect(
      collectStream(provider, {
        model: 'perplexity/glm-5.3-flash',
        providerModel: 'perplexity/glm-5.3-flash',
        credential: fixtureCredential,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('Perplexity stream failed (200)');
  });

  it('lists all model ids unfiltered from GET /models', async () => {
    // Live shape 2026-10-08 (subset): the aggregator — not the provider —
    // applies the curated allowlist, so every string id comes back.
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          object: 'list',
          data: [
            {
              id: 'perplexity/sonar',
              object: 'model',
              created: 0,
              owned_by: 'perplexity',
              pricing: {
                input: 0.25,
                output: 2.5,
                cache_write: 0.1875,
                cache_read: 0.05,
                unit: 'usd_per_1m_tokens'
              }
            },
            { id: 'perplexity/glm-5.3-flash', object: 'model', created: 0, owned_by: 'perplexity' },
            { id: 'openai/gpt-5.2', object: 'model', created: 0, owned_by: 'openai' },
            { id: '', object: 'model' }
          ]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    const provider = new PerplexityProvider({ fetch: fetchMock });

    const models = await provider.listModels({ credential: fixtureCredential });

    expect(models).toEqual([
      'perplexity/sonar',
      'perplexity/glm-5.3-flash',
      'openai/gpt-5.2'
    ]);
    expect(fetchMock.mock.calls[0][0]).toBe(`${PERPLEXITY_DEFAULT_BASE_URL}/models`);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)['authorization']).toBe(
      'Bearer perplexity-fixture-key'
    );
  });

  it('returns an empty model list without a credential', async () => {
    const fetchMock = vi.fn();
    const provider = new PerplexityProvider({ fetch: fetchMock });

    expect(await provider.listModels({})).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('surfaces model-list failures with status and body', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            error: {
              message: 'Invalid API key provided. You can find your API key at https://console.perplexity.ai.',
              type: 'invalid_api_key',
              code: 401
            }
          }),
          { status: 401 }
        )
    );
    const provider = new PerplexityProvider({ fetch: fetchMock });

    await expect(provider.listModels({ credential: fixtureCredential })).rejects.toThrow(
      'Perplexity model list failed (401)'
    );
  });

  it('builds bearer headers from the credential', () => {
    expect(createPerplexityHeaders(fixtureCredential)).toEqual({
      authorization: 'Bearer perplexity-fixture-key',
      'content-type': 'application/json'
    });
  });

  it('declares chat-surface tool support', () => {
    expect(new PerplexityProvider({ fetch: vi.fn() }).supportsTools).toBe(true);
  });
});

describe('PerplexityProvider native Responses surface', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('passes a string input through verbatim and maps the result', async () => {
    const fetchMock = vi.fn(async () => createResponsesPayload());
    const provider = new PerplexityProvider({ fetch: fetchMock });

    const response = await provider.responses({
      model: 'perplexity/glm-5.3-flash',
      providerModel: 'perplexity/glm-5.3-flash',
      credential: fixtureCredential,
      input: 'Reply with the single word: ok',
      maxOutputTokens: 128
    });

    expect(response).toEqual({
      id: 'resp_1c9e2f60-6f2b-4a35-9f0e-3a2b7d51c8aa',
      model: 'perplexity/glm-5.3-flash',
      content: 'OK',
      usage: { inputTokens: 37, outputTokens: 36 },
      finishReason: 'stop'
    });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'perplexity/glm-5.3-flash',
      input: 'Reply with the single word: ok',
      max_output_tokens: 128,
      store: false
    });
  });

  it('passes an array input through verbatim', async () => {
    const fetchMock = vi.fn(async () => createResponsesPayload());
    const provider = new PerplexityProvider({ fetch: fetchMock });
    const input = [
      { role: 'system' as const, content: 'You are helpful.' },
      { role: 'user' as const, content: 'Say hello.' }
    ];

    await provider.responses({
      model: 'perplexity/glm-5.3-flash',
      providerModel: 'perplexity/glm-5.3-flash',
      credential: fixtureCredential,
      input
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).input).toEqual(input);
  });

  it('forwards flat tools, tool_choice and reasoning effort on the native surface', async () => {
    const fetchMock = vi.fn(async () => createResponsesPayload());
    const provider = new PerplexityProvider({ fetch: fetchMock });

    await provider.responses({
      model: 'perplexity/kimi-k3',
      providerModel: 'perplexity/kimi-k3',
      credential: fixtureCredential,
      input: 'What is the weather in Tokyo?',
      maxOutputTokens: 256,
      tools: [flatResponsesTool],
      toolChoice: 'auto',
      reasoningEffort: 'high'
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body.tools).toEqual([flatResponsesTool]);
    expect(body.tool_choice).toBe('auto');
    expect(body.reasoning).toEqual({ effort: 'high' });
    expect(body.store).toBe(false);
    expect('stream' in body).toBe(false);
  });

  it('maps function_call output and usage onto the native text result', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            id: 'resp_7c2f1a40-8b3d-4e6a-9c5f-1d0e2a4b6c88',
            object: 'response',
            model: 'perplexity/kimi-k3',
            status: 'completed',
            output: [
              {
                type: 'function_call',
                call_id: '01a1c2e3-4d5f-4a6b-8c9d-0e1f2a3b4c5d',
                name: 'get_weather',
                arguments: '{"city":"Tokyo"}',
                status: 'completed'
              }
            ],
            usage: { input_tokens: 204, output_tokens: 101 }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    );
    const provider = new PerplexityProvider({ fetch: fetchMock });

    const response = await provider.responses({
      model: 'perplexity/kimi-k3',
      providerModel: 'perplexity/kimi-k3',
      credential: fixtureCredential,
      input: 'What is the weather in Tokyo?'
    });

    expect(response.toolCalls).toEqual([
      {
        id: '01a1c2e3-4d5f-4a6b-8c9d-0e1f2a3b4c5d',
        type: 'function',
        function: { name: 'get_weather', arguments: '{"city":"Tokyo"}' }
      }
    ]);
    expect(response.usage).toEqual({ inputTokens: 204, outputTokens: 101 });
    expect(response.finishReason).toBe('tool_calls');
  });

  it('streams native Responses SSE through verbatim, ending after response.completed', async () => {
    // Pinned live shape 2026-10-09 (tool-call round on kimi-k3): the message
    // placeholder carries content:null, the function_call arrives WHOLE in
    // output_item.added, there is a single output_item.done (the empty message
    // placeholder is dropped from the final output), there is NO [DONE], and
    // usage (with Perplexity's cost block) rides response.completed's
    // .response.usage. streamResponses must reshape NOTHING.
    const recordedEvents: Array<{ type: string; data: Record<string, unknown> }> = [
      {
        type: 'response.created',
        data: {
          type: 'response.created',
          sequence_number: 0,
          response: {
            id: 'resp_2f8a4c60-9d1e-4b7a-8e3f-6c0d5a9b1e22',
            object: 'response',
            model: 'perplexity/kimi-k3',
            status: 'in_progress'
          }
        }
      },
      {
        type: 'response.in_progress',
        data: {
          type: 'response.in_progress',
          sequence_number: 1,
          response: { id: 'resp_2f8a4c60-9d1e-4b7a-8e3f-6c0d5a9b1e22' }
        }
      },
      {
        type: 'response.output_item.added',
        data: {
          type: 'response.output_item.added',
          sequence_number: 2,
          output_index: 0,
          item: {
            type: 'message',
            id: 'msg_1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5e',
            role: 'assistant',
            status: 'in_progress',
            content: null
          }
        }
      },
      {
        type: 'response.output_text.delta',
        data: {
          type: 'response.output_text.delta',
          sequence_number: 3,
          item_id: 'msg_1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5e',
          output_index: 0,
          content_index: 0,
          delta: 'Checking '
        }
      },
      {
        type: 'response.output_text.delta',
        data: {
          type: 'response.output_text.delta',
          sequence_number: 4,
          item_id: 'msg_1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5e',
          output_index: 0,
          content_index: 0,
          delta: 'Tokyo weather.'
        }
      },
      {
        type: 'response.output_item.added',
        data: {
          type: 'response.output_item.added',
          sequence_number: 5,
          output_index: 1,
          item: {
            arguments: '{"city":"Tokyo"}',
            call_id: 'call_9f8e7d6c-5a4b-4c3d-8e2f-1b0a9c8d7e6f',
            id: 'fc_3e4d5c6b-7a89-4c0d-9e1f-2a3b4c5d6e7f',
            name: 'get_weather',
            status: 'completed',
            type: 'function_call'
          }
        }
      },
      {
        type: 'response.output_item.done',
        data: {
          type: 'response.output_item.done',
          sequence_number: 6,
          output_index: 1,
          item: {
            arguments: '{"city":"Tokyo"}',
            call_id: 'call_9f8e7d6c-5a4b-4c3d-8e2f-1b0a9c8d7e6f',
            id: 'fc_3e4d5c6b-7a89-4c0d-9e1f-2a3b4c5d6e7f',
            name: 'get_weather',
            status: 'completed',
            type: 'function_call'
          }
        }
      },
      {
        type: 'response.completed',
        data: {
          type: 'response.completed',
          sequence_number: 7,
          response: {
            id: 'resp_2f8a4c60-9d1e-4b7a-8e3f-6c0d5a9b1e22',
            object: 'response',
            model: 'perplexity/kimi-k3',
            status: 'completed',
            output: [
              {
                arguments: '{"city":"Tokyo"}',
                call_id: 'call_9f8e7d6c-5a4b-4c3d-8e2f-1b0a9c8d7e6f',
                id: 'fc_3e4d5c6b-7a89-4c0d-9e1f-2a3b4c5d6e7f',
                name: 'get_weather',
                status: 'completed',
                type: 'function_call'
              }
            ],
            usage: {
              input_tokens: 204,
              output_tokens: 101,
              total_tokens: 305,
              cost: {
                currency: 'USD',
                input_cost: 0.0004,
                output_cost: 0.0006,
                total_cost: 0.001
              }
            }
          }
        }
      }
    ];
    const fetchMock = vi.fn(async () =>
      sseResponse(
        recordedEvents.map(
          (event) => `event: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`
        )
      )
    );
    const provider = new PerplexityProvider({ fetch: fetchMock });

    const events = await collectResponsesStream(provider, {
      model: 'perplexity/kimi-k3',
      providerModel: 'perplexity/kimi-k3',
      credential: fixtureCredential,
      input: 'What is the weather in Tokyo?',
      tools: [flatResponsesTool],
      toolChoice: 'auto'
    });

    // One-for-one verbatim: same event count, same types, full data payloads
    // untouched — nothing synthesized, nothing dropped.
    expect(events).toEqual(recordedEvents);
    expect(events.at(-1)?.type).toBe('response.completed');
  });

  it('forwards the tools body fields with stream:true and store:false', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'event: response.completed\ndata: {"type":"response.completed","sequence_number":0,"response":{"id":"resp_done","status":"completed","output":[],"usage":{"input_tokens":1,"output_tokens":1,"cost":{"currency":"USD","input_cost":0.0001,"output_cost":0.0001,"total_cost":0.0002}}}}\n\n'
      ])
    );
    const provider = new PerplexityProvider({ fetch: fetchMock });

    await collectResponsesStream(provider, {
      model: 'perplexity/kimi-k3',
      providerModel: 'perplexity/kimi-k3',
      credential: fixtureCredential,
      input: 'What is the weather in Tokyo?',
      maxOutputTokens: 256,
      tools: [flatResponsesTool],
      toolChoice: 'auto',
      reasoningEffort: 'medium'
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body.stream).toBe(true);
    expect(body.store).toBe(false);
    expect(body.tools).toEqual([flatResponsesTool]);
    expect(body.tool_choice).toBe('auto');
    expect(body.reasoning).toEqual({ effort: 'medium' });
  });

  it('surfaces the bogus-slug 400 envelope from streamResponses', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            error: {
              message: 'validation failed: model "perplexity/nope-999" is not supported',
              type: 'invalid_request',
              code: 400
            }
          }),
          { status: 400 }
        )
    );
    const provider = new PerplexityProvider({ fetch: fetchMock });

    await expect(
      collectResponsesStream(provider, {
        model: 'perplexity/nope-999',
        providerModel: 'perplexity/nope-999',
        credential: fixtureCredential,
        input: 'hello'
      })
    ).rejects.toThrow(
      'Perplexity request failed (400): {"error":{"message":"validation failed: model ' +
        '\\"perplexity/nope-999\\" is not supported","type":"invalid_request","code":400}}'
    );
  });
});

describe('chatMessagesToResponsesInput', () => {
  // Live 2026-10-08 through the gateway: a tool-loop round 2 with an
  // empty-content assistant turn drew 400 "input[1]: content cannot be
  // empty" — such turns must ride as the bare function_call items alone.
  it('drops the assistant item when a tool-call turn has empty content (round-2 shape)', () => {
    const input = chatMessagesToResponsesInput([
      { role: 'system', content: 'Be terse.' },
      { role: 'user', content: 'What is the weather in Paris?' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: 'fc-call-6b2d8c31',
            type: 'function',
            function: { name: 'get_weather', arguments: '{"city":"Paris"}' }
          }
        ]
      },
      { role: 'tool', tool_call_id: 'fc-call-6b2d8c31', content: '18°C, clear' }
    ]);

    expect(input).toEqual([
      { role: 'system', content: 'Be terse.' },
      { role: 'user', content: 'What is the weather in Paris?' },
      {
        type: 'function_call',
        call_id: 'fc-call-6b2d8c31',
        name: 'get_weather',
        arguments: '{"city":"Paris"}'
      },
      { type: 'function_call_output', call_id: 'fc-call-6b2d8c31', output: '18°C, clear' }
    ]);
  });

  it('keeps the assistant item when a tool-call turn carries visible text', () => {
    const input = chatMessagesToResponsesInput([
      {
        role: 'assistant',
        content: 'Let me check the weather.',
        tool_calls: [
          {
            id: 'fc-call-9c1a',
            type: 'function',
            function: { name: 'get_weather', arguments: '{"city":"Paris"}' }
          }
        ]
      }
    ]);

    expect(input).toEqual([
      { role: 'assistant', content: 'Let me check the weather.' },
      {
        type: 'function_call',
        call_id: 'fc-call-9c1a',
        name: 'get_weather',
        arguments: '{"city":"Paris"}'
      }
    ]);
  });
});
