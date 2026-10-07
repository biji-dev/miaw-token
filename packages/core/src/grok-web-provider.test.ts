import { describe, expect, it } from 'vitest';
import { ReadableStream } from 'node:stream/web';
import {
  GROK_WEB_GATEWAY_PATH,
  GROK_WEB_PROVIDER_ID,
  GrokWebBlockedError,
  GrokWebEmptyTurnError,
  GrokWebProvider,
  GrokWebRateLimitError,
  GrokWebSessionExpiredError,
  GrokWebTierError,
  createResponseCreateEvent,
  createSessionCreateEvent,
  flattenGrokMessages,
  parseGrokWebStream,
  splitGrokWebModel
} from './grok-web-provider.js';
import type { ProviderChatCompletionRequest, ProviderCredential } from './types.js';

const CREDENTIAL: ProviderCredential = {
  provider: 'grok-web',
  type: 'api-key',
  value: '{"ssoToken":"unit-sso","userId":"00000000-0000-4000-8000-000000000000"}'
};

/**
 * The first turn of the 2026-10-04 live capture ("Say \"miaw\" and nothing
 * else." on the free-tier fast mode), replayed verbatim with ids swapped for
 * fixture-safe constants. Channels, phase markers, the empty .done events,
 * the interleaved conversation.live.updated housekeeping frame, and the
 * trailing notetaker note AFTER response.done are all exactly as the wire
 * sent them.
 */
const SESSION_ID = '11111111-1111-4111-8111-111111111111';
const RESPONSE_ID = '22222222-2222-4222-8222-222222222222';
const USER_ITEM_ID = '33333333-3333-4333-8333-333333333333';

function frame(event: Record<string, unknown>): string {
  return `${JSON.stringify({ session_id: SESSION_ID, event })}\n`;
}

function chunkFrame(text: string, channel: string, seq: number): string {
  return frame({
    type: 'response.chunk',
    event_id: `evt_fixture_${seq}`,
    response_id: RESPONSE_ID,
    item_id: RESPONSE_ID,
    chunk: {
      metadata: { step_id: 0, phase_index: channel === 'CHANNEL_ASSISTANT_RESPONSE' ? 2 : 0 },
      text: { text, channel }
    }
  });
}

const FAST_MODE_FRAMES: string[] = [
  frame({
    type: 'conversation.live.updated',
    event_id: 'evt_live_1',
    conversation_id: SESSION_ID,
    cursor: 2,
    streaming: true,
    queue_depth: 0,
    hitl_waiting: false,
    holder_gone: false
  }),
  frame({
    type: 'conversation.item.added',
    event_id: 'evt_fixture_6',
    item: {
      id: USER_ITEM_ID,
      type: 'message',
      role: 'user',
      content: [{ type: 'input_text', text: '' }],
      x_grok: {
        client_message_id: '44444444-4444-4444-8444-444444444444',
        input_chunks: [{ text: { text: 'miaw' } }]
      }
    }
  }),
  frame({
    type: 'response.created',
    event_id: 'evt_fixture_7',
    client_event_id: 'evt_resp_1791087872922',
    response: {
      id: RESPONSE_ID,
      status: 'in_progress',
      output_modalities: ['text'],
      x_grok: { created_at: 1791087873620, model: 'fast' }
    }
  }),
  frame({
    type: 'response.output_item.added',
    event_id: 'evt_fixture_8',
    response_id: RESPONSE_ID,
    output_index: 0,
    item: {
      id: RESPONSE_ID,
      type: 'message',
      role: 'assistant',
      content: [{ type: 'output_text', text: '' }],
      status: 'in_progress',
      x_grok: { parent_response_id: USER_ITEM_ID }
    }
  }),
  frame({
    type: 'response.content_part.added',
    event_id: 'evt_fixture_9',
    response_id: RESPONSE_ID,
    item_id: RESPONSE_ID,
    output_index: 0,
    content_index: 0,
    part: { type: 'output_text', text: '' }
  }),
  frame({
    type: 'response.chunk',
    event_id: 'evt_fixture_10',
    response_id: RESPONSE_ID,
    item_id: RESPONSE_ID,
    chunk: { metadata: { phase_index: 0 }, ui_layout: { reasoning_ui_layout: 'UNIFIED' } }
  }),
  chunkFrame('Thinking about your request', 'CHANNEL_ASSISTANT_NOTETAKER_HEADER', 11),
  frame({
    type: 'response.chunk',
    event_id: 'evt_fixture_12',
    response_id: RESPONSE_ID,
    item_id: RESPONSE_ID,
    chunk: {
      metadata: { step_id: 0, phase_index: 1 },
      phase_marker: { kind: 'KIND_THINKING_START', phase_index: 1 }
    }
  }),
  frame({
    type: 'response.chunk',
    event_id: 'evt_fixture_13',
    response_id: RESPONSE_ID,
    item_id: RESPONSE_ID,
    chunk: {
      metadata: { step_id: 0, phase_index: 2 },
      phase_marker: { kind: 'KIND_RESPONSE_START', phase_index: 2 }
    }
  }),
  chunkFrame('Mia', 'CHANNEL_ASSISTANT_RESPONSE', 14),
  chunkFrame('w', 'CHANNEL_ASSISTANT_RESPONSE', 15),
  chunkFrame('!', 'CHANNEL_ASSISTANT_RESPONSE', 16),
  chunkFrame(' ', 'CHANNEL_ASSISTANT_RESPONSE', 17),
  chunkFrame('🐱', 'CHANNEL_ASSISTANT_RESPONSE', 18),
  chunkFrame('\n\n', 'CHANNEL_ASSISTANT_RESPONSE', 19),
  chunkFrame('What', 'CHANNEL_ASSISTANT_RESPONSE', 20),
  chunkFrame("'s", 'CHANNEL_ASSISTANT_RESPONSE', 21),
  chunkFrame(' up', 'CHANNEL_ASSISTANT_RESPONSE', 22),
  chunkFrame('?', 'CHANNEL_ASSISTANT_RESPONSE', 23),
  frame({
    type: 'response.output_text.done',
    event_id: 'evt_fixture_24',
    response_id: RESPONSE_ID,
    item_id: RESPONSE_ID,
    output_index: 0,
    content_index: 0,
    text: ''
  }),
  frame({
    type: 'response.content_part.done',
    event_id: 'evt_fixture_25',
    response_id: RESPONSE_ID,
    item_id: RESPONSE_ID,
    output_index: 0,
    content_index: 0,
    part: { type: 'output_text', text: '' }
  }),
  frame({
    type: 'response.output_item.done',
    event_id: 'evt_fixture_26',
    response_id: RESPONSE_ID,
    output_index: 0,
    item: {
      id: RESPONSE_ID,
      type: 'message',
      role: 'assistant',
      content: [{ type: 'output_text', text: '' }],
      status: 'completed'
    }
  }),
  frame({
    type: 'response.done',
    event_id: 'evt_fixture_27',
    response: { id: RESPONSE_ID, status: 'completed', output_modalities: ['text'] }
  }),
  // The live wire keeps talking after response.done (a trailing notetaker
  // note and persistence housekeeping); the parser must stop at done.
  chunkFrame('Responding to the playful message', 'CHANNEL_ASSISTANT_NOTETAKER_HEADER', 28),
  frame({ type: 'response.persisted', event_id: 'evt_fixture_29', response_id: RESPONSE_ID, status: 'ok' })
];

function ndjsonResponse(frames: string[], status = 200): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      for (const line of frames) {
        controller.enqueue(encoder.encode(line));
      }
      controller.close();
    }
  });
  return new Response(stream, { status, headers: { 'content-type': 'application/x-ndjson' } });
}

async function collect(events: AsyncIterable<{ type: string; data: unknown }>) {
  const collected: Array<{ type: string; data: unknown }> = [];
  for await (const event of events) {
    collected.push(event);
  }
  return collected;
}

function chunkData(event: { data: unknown }) {
  return event.data as {
    choices: Array<{ delta: Record<string, unknown>; finish_reason: string | null }>;
  };
}

describe('parseGrokWebStream', () => {
  it('replays the live fast-mode turn as content deltas with a polite close', async () => {
    const events = await collect(
      parseGrokWebStream(streamFrom(FAST_MODE_FRAMES), {
        model: 'grok-web/grok-chat-fast',
        includeThinking: false
      })
    );

    const deltas = events.flatMap((event) => chunkData(event).choices[0].delta);
    expect(deltas[0]).toEqual({ role: 'assistant', content: '' });
    const content = deltas
      .map((delta) => (typeof delta.content === 'string' ? delta.content : ''))
      .join('');
    expect(content).toBe("Miaw! 🐱\n\nWhat's up?");
    // Plain mode drops the notetaker thinking summary entirely.
    expect(deltas.some((delta) => typeof delta.reasoning_content === 'string')).toBe(false);

    const finish = chunkData(events[events.length - 1]).choices[0].finish_reason;
    expect(finish).toBe('stop');
  });

  it('surfaces the notetaker channel as reasoning_content when thinking is requested', async () => {
    const events = await collect(
      parseGrokWebStream(streamFrom(FAST_MODE_FRAMES), {
        model: 'grok-web/grok-chat-fast-thinking',
        includeThinking: true
      })
    );

    const deltas = events.flatMap((event) => chunkData(event).choices[0].delta);
    const reasoning = deltas
      .map((delta) => (typeof delta.reasoning_content === 'string' ? delta.reasoning_content : ''))
      .join('');
    const content = deltas
      .map((delta) => (typeof delta.content === 'string' ? delta.content : ''))
      .join('');
    // Thinking streams before the answer on the live wire, and the trailing
    // post-done notetaker note stays ignored.
    expect(reasoning).toBe('Thinking about your request');
    expect(content).toBe("Miaw! 🐱\n\nWhat's up?");
    expect(events[0].type).toBe('chat.completion.chunk');
  });

  it('maps an incomplete response.done to finish_reason length', async () => {
    const events = await collect(
      parseGrokWebStream(
        streamFrom([
          chunkFrame('partial', 'CHANNEL_ASSISTANT_RESPONSE', 1),
          frame({
            type: 'response.done',
            response: { id: RESPONSE_ID, status: 'incomplete' }
          })
        ]),
        { model: 'm', includeThinking: false }
      )
    );
    expect(chunkData(events[events.length - 1]).choices[0].finish_reason).toBe('length');
  });

  it('classifies gateway error frames honestly', async () => {
    const cases: Array<[Record<string, unknown>, new (...args: never[]) => Error]> = [
      [
        { type: 'error', error: { code: 402, message: 'expert mode requires a SuperGrok subscription' } },
        GrokWebTierError
      ],
      [
        { type: 'error', error: 'unauthorized: sso token rejected (401)' },
        GrokWebSessionExpiredError
      ],
      [{ type: 'error', error: 'rejected by anti-bot rules' }, GrokWebBlockedError],
      [
        { type: 'error', error: { message: 'rate limit exceeded: query window exhausted' } },
        GrokWebRateLimitError
      ],
      [
        { type: 'error', error: { code: 'permission_denied', message: 'mode not entitled on this account' } },
        GrokWebTierError
      ]
    ];
    for (const [errorEvent, expected] of cases) {
      await expect(
        collect(
          parseGrokWebStream(streamFrom([frame(errorEvent)]), {
            model: 'm',
            includeThinking: false
          })
        )
      ).rejects.toBeInstanceOf(expected);
    }
  });

  it('does not misread longer numbers as HTTP status codes', async () => {
    // "14029" contains neither a 402 nor a 429; a request id like
    // "req-401-abc" is not an unauthorized either.
    await expect(
      collect(
        parseGrokWebStream(
          streamFrom([
            frame({
              type: 'error',
              error: { message: 'upstream request 14029 failed (reference req-401-abc)' }
            })
          ]),
          { model: 'm', includeThinking: false }
        )
      )
    ).rejects.toThrow(/grok\.com web gateway error: .*14029/s);
  });

  it('closes politely when the bridge ends without response.done', async () => {
    const events = await collect(
      parseGrokWebStream(streamFrom([chunkFrame('drop', 'CHANNEL_ASSISTANT_RESPONSE', 1)]), {
        model: 'm',
        includeThinking: false
      })
    );
    expect(events[events.length - 1].type).toBe('chat.completion.chunk');
    expect(chunkData(events[events.length - 1]).choices[0].finish_reason).toBe('stop');
  });

  it('refuses a completed turn that never emitted any text (free-tier query window)', async () => {
    // Live shape 2026-10-07: back-to-back turns on the free tier can answer
    // response.done "completed" with zero CHANNEL_ASSISTANT_RESPONSE chunks.
    // Returning an empty 200 silently would masquerade as success.
    await expect(
      collect(
        parseGrokWebStream(
          streamFrom([
            frame({ type: 'conversation.live.updated', event_id: 'evt_fixture_0', streaming: true }),
            frame({ type: 'response.done', response: { id: RESPONSE_ID, status: 'completed' } })
          ]),
          { model: 'm', includeThinking: false }
        )
      )
    ).rejects.toBeInstanceOf(GrokWebEmptyTurnError);
  });

  it('rejects a silent bridge drop (no response.done, no text) instead of empty-closing', async () => {
    await expect(
      collect(
        parseGrokWebStream(streamFrom([frame({ type: 'conversation.live.updated', event_id: 'evt_fixture_0', streaming: true })]), {
          model: 'm',
          includeThinking: false
        })
      )
    ).rejects.toBeInstanceOf(GrokWebEmptyTurnError);
  });

  it('counts suppressed thinking as emitted text, not an empty turn', async () => {
    // Plain (non-thinking) mode drops the notetaker channel entirely; a
    // turn whose only channel was thinking must not raise the empty-turn
    // error — the wire did carry a turn.
    const events = await collect(
      parseGrokWebStream(
        streamFrom([
          chunkFrame('internal scratchpad text', 'CHANNEL_ASSISTANT_NOTETAKER_HEADER', 1),
          frame({ type: 'response.done', response: { id: RESPONSE_ID, status: 'completed' } })
        ]),
        { model: 'm', includeThinking: false }
      )
    );
    expect(chunkData(events[events.length - 1]).choices[0].finish_reason).toBe('stop');
  });
});

describe('splitGrokWebModel', () => {
  it('strips the :thinking suffix before the mode reaches the wire', () => {
    expect(splitGrokWebModel('fast')).toEqual({ mode: 'fast', thinkingEnabled: false });
    expect(splitGrokWebModel('fast:thinking')).toEqual({
      mode: 'fast',
      thinkingEnabled: true
    });
  });
});

describe('flattenGrokMessages', () => {
  it('flattens the conversation with uppercase role prefixes', () => {
    expect(
      flattenGrokMessages([
        { role: 'system', content: 'You are terse.' },
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'hello' },
        { role: 'user', content: 'bye' },
        { role: 'user', content: '   ' }
      ])
    ).toBe('SYSTEM: You are terse.\n\nUSER: hi\n\nASSISTANT: hello\n\nUSER: bye');
  });
});

describe('gateway frames', () => {
  it('builds the session.create frame in the live shape with temporary-conversation flags', () => {
    const event = createSessionCreateEvent('fast');
    expect(event.event.type).toBe('session.create');
    expect(event.event.session).toMatchObject({
      model: 'fast',
      x_grok: {
        use_chunk: true,
        accept_interleaved_phases: true,
        is_temporary: true,
        disable_memory: true,
        keep_context: false
      }
    });
  });

  it('builds the response.create frame carrying the flattened prompt', () => {
    const event = createResponseCreateEvent('USER: miaw', 1791087872922);
    expect(event.event.type).toBe('response.create');
    expect(event.event.event_id).toBe('evt_resp_1791087872922');
    expect(event.event.item).toEqual({
      type: 'message',
      role: 'user',
      x_grok: {
        client_message_id: expect.any(String),
        input_chunks: [{ text: { text: 'USER: miaw' } }]
      }
    });
  });
});

function streamFrom(frames: string[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      for (const line of frames) {
        controller.enqueue(encoder.encode(line));
      }
      controller.close();
    }
  });
}

function baseRequest(overrides: Partial<ProviderChatCompletionRequest> = {}) {
  return {
    model: 'grok-web/grok-chat-fast',
    providerModel: 'fast',
    credential: CREDENTIAL,
    messages: [{ role: 'user', content: 'miaw' }],
    ...overrides
  } satisfies ProviderChatCompletionRequest;
}

describe('GrokWebProvider', () => {
  it('routes the gateway dance through the injected fetch and streams chunks', async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    const provider = new GrokWebProvider({
      fetch: async (url, init) => {
        seen = { url: String(url), init: init as RequestInit };
        return ndjsonResponse(FAST_MODE_FRAMES);
      }
    });

    const events = await collect(provider.streamChatCompletion(baseRequest()));
    expect(seen?.url).toBe(`https://grok.com${GROK_WEB_GATEWAY_PATH}`);
    expect(seen?.init.method).toBe('POST');
    const body = JSON.parse(String(seen?.init.body)) as {
      session: { event: { session: { model: string } } };
      response: { event: { item: { x_grok: { input_chunks: unknown[] } } } };
    };
    expect(body.session.event.session.model).toBe('fast');
    expect(body.response.event.item.x_grok.input_chunks[0]).toEqual({
      text: { text: 'USER: miaw' }
    });
    expect(events[0].type).toBe('chat.completion.chunk');
    expect(events.length).toBeGreaterThan(3);
  });

  it('strips :thinking upstream and asks the parser to surface reasoning', async () => {
    let body: { session: { event: { session: { model: string } } } } | undefined;
    const provider = new GrokWebProvider({
      fetch: async (_url, init) => {
        body = JSON.parse(String((init as RequestInit).body));
        return ndjsonResponse(FAST_MODE_FRAMES);
      }
    });

    const events = await collect(
      provider.streamChatCompletion(
        baseRequest({
          model: 'grok-web/grok-chat-fast-thinking',
          providerModel: 'fast:thinking'
        })
      )
    );
    expect(body?.session.event.session.model).toBe('fast');
    const deltas = events.flatMap((event) => chunkData(event).choices[0].delta);
    expect(
      deltas.some((delta) => delta.reasoning_content === 'Thinking about your request')
    ).toBe(true);
  });

  it('names the credential and re-auth command when the session is missing (node mode)', async () => {
    const provider = new GrokWebProvider();
    await expect(
      collect(provider.streamChatCompletion(baseRequest({ credential: undefined })))
    ).rejects.toThrow(/GROK_WEB_SESSION.*auth:grok-web/s);
  });

  it('requires the browser transport in practice — plain fetch failures classify honestly', async () => {
    const cases: Array<[number, string, new (...args: never[]) => Error]> = [
      [401, 'sso rejected', GrokWebSessionExpiredError],
      [403, 'rejected by anti-bot rules', GrokWebBlockedError],
      [429, 'query window exhausted', GrokWebRateLimitError],
      [402, 'requires SuperGrok', GrokWebTierError]
    ];
    for (const [status, text, expected] of cases) {
      const provider = new GrokWebProvider({
        fetch: async () => new Response(text, { status })
      });
      await expect(
        collect(provider.streamChatCompletion(baseRequest()))
      ).rejects.toBeInstanceOf(expected);
    }
  });

  it('rejects unknown modes honestly', async () => {
    const provider = new GrokWebProvider({ fetch: async () => ndjsonResponse([]) });
    await expect(
      collect(provider.streamChatCompletion(baseRequest({ providerModel: 'grok-4.7' })))
    ).rejects.toThrow(/Unknown grok.com web mode "grok-4\.7"/);
  });

  it('aggregates a non-stream completion from the chunk stream', async () => {
    const provider = new GrokWebProvider({
      fetch: async () => ndjsonResponse(FAST_MODE_FRAMES)
    });
    const result = await provider.chatCompletion(baseRequest());
    expect(result.content).toBe("Miaw! 🐱\n\nWhat's up?");
    expect(result.model).toBe('grok-web/grok-chat-fast');
  });

  it('lists the curated mode vocabulary once credentialed, nothing otherwise', async () => {
    const provider = new GrokWebProvider();
    expect(await provider.listModels({ credential: CREDENTIAL })).toEqual([
      'fast',
      'fast:thinking',
      'auto',
      'auto:thinking'
    ]);
    expect(await provider.listModels({})).toEqual([]);
    expect(provider.id).toBe(GROK_WEB_PROVIDER_ID);
  });

  it('suppresses model listings while the resident browser is cold', async () => {
    const provider = new GrokWebProvider({
      fetch: async () => ndjsonResponse(FAST_MODE_FRAMES),
      browserTransport: true,
      browserReady: () => false
    });
    expect(await provider.listModels({ credential: CREDENTIAL })).toEqual([]);
  });

  it('serves node-mode requests from the resident browser without a credential blob', async () => {
    const provider = new GrokWebProvider({
      fetch: async () => ndjsonResponse(FAST_MODE_FRAMES),
      browserTransport: true
    });
    const events = await collect(
      provider.streamChatCompletion(baseRequest({ credential: undefined }))
    );
    expect(events.length).toBeGreaterThan(0);
  });
});
