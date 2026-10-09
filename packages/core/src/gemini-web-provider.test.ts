import { describe, expect, it, vi } from 'vitest';
import { ProviderCredentialMissingError } from './errors.js';
import {
  GEMINI_WEB_DEFAULT_BASE_URL,
  GeminiWebBlockedError,
  GeminiWebProvider,
  GeminiWebRateLimitError,
  GeminiWebSessionExpiredError,
  buildGeminiInnerRequest,
  buildModelHeader,
  extractGeminiModelEntries,
  flattenGeminiMessages,
  generationPayloads,
  parseGeminiBootstrapPage,
  parseGeminiWebSession,
  scanGeminiFrames
} from './gemini-web-provider.js';
import type { GeminiWebModelEntry } from './gemini-web-provider.js';
import type { ProviderChatCompletionRequest, ProviderStreamEvent } from './types.js';

const INIT_HTML =
  '<html><body><script>var WIZ_global_data = {"SNlM0e":"AT_TOKEN",' +
  '"cfb2h":"boq_assistant-bard-web-server.20260101.00.00","FdrFJe":"FSID_TOKEN",' +
  '"qKIAYe":"push","TuX5cc":"en"};</script></body></html>';

const SESSION_JSON = JSON.stringify({
  cookie: '__Secure-1PSID=psid-value; __Secure-1PSIDTS=psidts-value',
  userAgent: 'TestAgent/1.0'
});

const CREDENTIAL = { provider: 'gemini-web' as const, type: 'api-key' as const, value: SESSION_JSON };

function createMockFetch(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>
) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fn = (async (url: string | URL, init?: RequestInit) => {
    const resolved = String(url);
    calls.push({ url: resolved, init });
    return handler(resolved, init);
  }) as unknown as typeof fetch;
  return { fn, calls };
}

function streamResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    }
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/plain' } });
}

function jsonPage(html: string): Response {
  return new Response(html, { status: 200, headers: { 'content-type': 'text/html' } });
}

/** A batchexecute envelope: payload JSON-string at record index 2. */
function genFrame(payload: unknown[]): string {
  return JSON.stringify([['wrb.fr', 'MaZiqc', JSON.stringify(payload), null, null, null, 'generic']]);
}

function genPayload(text: string, thoughts: string | null, done: boolean): unknown[] {
  const candidate: unknown[] = new Array(38).fill(null);
  candidate[0] = 'rc_1';
  candidate[1] = text ? [text] : [];
  if (thoughts !== null) {
    candidate[37] = [[thoughts]];
  }

  const payload: unknown[] = new Array(9).fill(null);
  payload[1] = 'cid-1';
  payload[2] = 'rid-1';
  payload[4] = [candidate];
  payload[8] = done ? [2] : null;
  return payload;
}

async function collect(stream: AsyncIterable<ProviderStreamEvent>) {
  const events: ProviderStreamEvent[] = [];
  for await (const event of stream) {
    events.push(event);
  }
  return events;
}

function deltaOf(event: ProviderStreamEvent): Record<string, unknown> {
  expect(event.type).toBe('chat.completion.chunk');
  const data = event.data as { choices?: Array<{ delta?: Record<string, unknown> }> };
  return data.choices?.[0]?.delta ?? {};
}

function baseRequest(model = 'auto'): ProviderChatCompletionRequest {
  return {
    model: `gemini-web/${model}`,
    providerModel: model,
    credential: CREDENTIAL,
    messages: [{ role: 'user', content: 'Hello Gemini' }]
  };
}

describe('parseGeminiWebSession', () => {
  it('parses the captured JSON blob with a raw cookie header', () => {
    const session = parseGeminiWebSession(SESSION_JSON);
    expect(session.cookie).toBe('__Secure-1PSID=psid-value; __Secure-1PSIDTS=psidts-value');
    expect(session.userAgent).toBe('TestAgent/1.0');
  });

  it('parses a pasted raw Cookie header', () => {
    const session = parseGeminiWebSession(
      '__Secure-1PSID=abc; NID=123; __Secure-1PSIDTS=def'
    );
    expect(session.cookies).toEqual({
      '__Secure-1PSID': 'abc',
      NID: '123',
      '__Secure-1PSIDTS': 'def'
    });
  });

  it('parses individual cookie fields and authUser', () => {
    const session = parseGeminiWebSession(
      JSON.stringify({ psid: 'p', psidts: 't', authUser: 2, email: 'a@b.c' })
    );
    expect(session.psid).toBe('p');
    expect(session.psidts).toBe('t');
    expect(session.authUser).toBe(2);
    expect(session.email).toBe('a@b.c');
  });

  it('accepts a bare PSID value', () => {
    const session = parseGeminiWebSession('just-a-psid');
    expect(session.psid).toBe('just-a-psid');
  });

  it('rejects empty, invalid JSON, and PSID-less blobs', () => {
    expect(() => parseGeminiWebSession('')).toThrow(ProviderCredentialMissingError);
    expect(() => parseGeminiWebSession('{nope')).toThrow(ProviderCredentialMissingError);
    expect(() => parseGeminiWebSession(JSON.stringify({ email: 'a@b.c' }))).toThrow(
      ProviderCredentialMissingError
    );
  });
});

describe('flattenGeminiMessages', () => {
  it('flattens the conversation into a prefixed transcript', () => {
    expect(
      flattenGeminiMessages([
        { role: 'system', content: 'Be terse.' },
        { role: 'user', content: 'Hi' },
        { role: 'assistant', content: 'Hello' },
        { role: 'user', content: 'Bye' }
      ])
    ).toBe('[System]: Be terse.\n\n[User]: Hi\n\n[Assistant]: Hello\n\n[User]: Bye');
  });

  it('drops empty messages', () => {
    expect(
      flattenGeminiMessages([
        { role: 'user', content: '  ' },
        { role: 'user', content: 'real' }
      ])
    ).toBe('[User]: real');
  });
});

describe('parseGeminiBootstrapPage', () => {
  it('scrapes SNlM0e, cfb2h, and FdrFJe out of WIZ_global_data', () => {
    const bootstrap = parseGeminiBootstrapPage(INIT_HTML);
    expect(bootstrap).toEqual({
      at: 'AT_TOKEN',
      bl: 'boq_assistant-bard-web-server.20260101.00.00',
      fsid: 'FSID_TOKEN'
    });
  });

  it('throws SessionExpired for a signed-out page', () => {
    expect(() => parseGeminiBootstrapPage('<html>Sign in to continue</html>')).toThrow(
      GeminiWebSessionExpiredError
    );
    expect(() => parseGeminiBootstrapPage('<html>empty</html>')).toThrow(
      GeminiWebSessionExpiredError
    );
  });
});

describe('buildGeminiInnerRequest', () => {
  it('builds the 81-slot sparse payload', () => {
    const inner = buildGeminiInnerRequest({
      prompt: '[User]: hi',
      requestId: 'REQ-UUID'
    });

    expect(inner).toHaveLength(81);
    expect(inner[0]).toEqual(['[User]: hi', 0, null, null, null, null, 0]);
    expect(inner[1]).toEqual(['en']);
    expect(inner[2]).toEqual(['', '', '', null, null, null, null, null, null, '']);
    expect(inner[7]).toBe(1);
    expect(inner[45]).toBe(1);
    expect(inner[59]).toBe('REQ-UUID');
    expect(inner[79]).toBe(1);
    expect(inner[80]).toBe(1);
  });

  it('carries the model number', () => {
    const inner = buildGeminiInnerRequest({
      prompt: 'x',
      requestId: 'R',
      modelNumber: 3
    });
    expect(inner[79]).toBe(3);
  });
});

describe('buildModelHeader', () => {
  const entry: GeminiWebModelEntry = {
    name: 'gemini-3-pro',
    modelId: 'opaque-id',
    modelNumber: 3,
    capacity: 2,
    capacityField: 12
  };

  it('places modelId, capacity, modelNumber, and generationId', () => {
    const header = buildModelHeader({ entry, generationId: 'GEN' });
    expect(header[0]).toBe(1);
    expect(header[4]).toBe('opaque-id');
    expect(header[8]).toEqual([4, 5, 6, 8]);
    expect(header[11]).toBe(2);
    expect(header[14]).toBe(3);
    expect(header[15]).toBe(1);
    expect(header[16]).toBe('GEN');
  });

  it('carries only the generationId without an entry', () => {
    const header = buildModelHeader({ generationId: 'GEN' });
    expect(header[4]).toBeNull();
    expect(header[16]).toBe('GEN');
  });
});

describe('scanGeminiFrames', () => {
  it('parses newline-delimited XSSI-prefixed frames', () => {
    const one = genFrame(genPayload('Hello', null, false));
    const two = genFrame(genPayload('Hello world', null, true));
    const { frames, remainder } = scanGeminiFrames(`)]}'\n\n${one}\n${two}\n`);
    expect(frames).toHaveLength(2);
    expect(remainder.trim()).toBe('');
  });

  it('skips the leading byte-length table of the streamed form', () => {
    const frame = genFrame(genPayload('Hi', null, true));
    const { frames } = scanGeminiFrames(`)]}'\n[${frame.length}]\n${frame}`);
    expect(frames).toHaveLength(1);
  });

  it('keeps a partial frame as the remainder and completes it on the next scan', () => {
    const frame = genFrame(genPayload('Hi', null, true));
    const cut = frame.slice(0, Math.floor(frame.length / 2));
    const first = scanGeminiFrames(`)]}'\n${cut}`);
    expect(first.frames).toHaveLength(0);
    expect(first.remainder).toContain(cut.slice(4));

    const second = scanGeminiFrames(first.remainder + frame.slice(cut.length));
    expect(second.frames).toHaveLength(1);
    expect(second.remainder).toBe('');
  });

  it('is not confused by brackets inside strings', () => {
    const payload = genPayload('array [not] a "frame ] marker', null, true);
    const { frames } = scanGeminiFrames(`)]}'\n${genFrame(payload)}`);
    expect(frames).toHaveLength(1);
  });
});

describe('generationPayloads', () => {
  it('decodes wrb.fr envelopes with JSON-string payloads', () => {
    const payload = genPayload('x', null, false);
    const frames = scanGeminiFrames(`)]}'\n${genFrame(payload)}`).frames;
    const payloads = generationPayloads(frames[0]);
    expect(payloads[0][1]).toBe('cid-1');
  });

  it('ignores non-wrb.fr records', () => {
    expect(generationPayloads([['er', 7, null]])).toHaveLength(0);
  });
});

describe('extractGeminiModelEntries', () => {
  function statusFrame(entries: unknown[][]): unknown[] {
    const payload: unknown[] = new Array(18).fill(null);
    payload[14] = 1000;
    payload[15] = entries;
    payload[16] = [21];
    return [['wrb.fr', 'otAQ7b', JSON.stringify(payload), null, null, null, 'generic']];
  }

  it('extracts names, ids, and model numbers', () => {
    const frames = [
      statusFrame([
        ['opaque-1', 'gemini-3-pro', null, null, null, null, null, null, null, 3, 'gemini-3-pro', 'Gemini 3 Pro'],
        ['opaque-2', 'gemini-3-flash', null, null, null, null, null, null, null, 2, 'gemini-3-flash', 'Gemini 3 Flash']
      ])
    ];
    const entries = extractGeminiModelEntries(frames);
    expect(entries.map((entry) => entry.name)).toEqual(['gemini-3-pro', 'gemini-3-flash']);
    expect(entries[0].modelId).toBe('opaque-1');
    expect(entries[0].modelNumber).toBe(3);
    expect(entries[0].capacity).toBe(1);
    expect(entries[0].capacityField).toBe(13);
  });

  it('refuses accounts that cannot select models', () => {
    const payload: unknown[] = new Array(18).fill(null);
    payload[14] = 2000;
    expect(() =>
      extractGeminiModelEntries([[['wrb.fr', 'otAQ7b', JSON.stringify(payload)]]])
    ).toThrow(GeminiWebBlockedError);
  });
});

describe('GeminiWebProvider', () => {
  it('streams cumulative frames as OpenAI-style deltas', async () => {
    const { fn, calls } = createMockFetch((url) => {
      if (url.startsWith('https://accounts.google.com/RotateCookies')) {
        return new Response('[]', { status: 200 });
      }
      if (url.includes('/app?hl=en')) {
        return jsonPage(INIT_HTML);
      }
      if (url.includes('StreamGenerate')) {
        return streamResponse([
          `)]}'\n${genFrame(genPayload('', 'Let me think', false))}`,
          `\n${genFrame(genPayload('', 'Let me think more', false))}`,
          `\n${genFrame(genPayload('Hello!', 'Let me think more', false))}`,
          `\n${genFrame(genPayload('Hello! How are you?', 'Let me think more', true))}\n`
        ]);
      }
      throw new Error(`unexpected fetch: ${url}`);
    });

    const provider = new GeminiWebProvider({ fetch: fn });
    const events = await collect(provider.streamChatCompletion(baseRequest()));

    expect(deltaOf(events[0])).toEqual({ role: 'assistant', content: '' });
    expect(deltaOf(events[1])).toEqual({ reasoning_content: 'Let me think' });
    expect(deltaOf(events[2])).toEqual({ reasoning_content: ' more' });
    expect(deltaOf(events[3])).toEqual({ content: 'Hello!' });
    expect(deltaOf(events[4])).toEqual({ content: ' How are you?' });
    expect(deltaOf(events[5])).toEqual({});

    const generateCall = calls.find((call) => call.url.includes('StreamGenerate'))!;
    expect(generateCall.url).toContain('at=AT_TOKEN');
    expect(generateCall.url).toContain('bl=');
    expect(generateCall.url).toContain('f.sid=FSID_TOKEN');

    const body = String(generateCall.init?.body);
    const freq = new URLSearchParams(body).get('f.req')!;
    const inner = JSON.parse((JSON.parse(freq) as [null, string])[1]) as unknown[];
    expect(inner[0]).toEqual(['[User]: Hello Gemini', 0, null, null, null, null, 0]);
    expect(inner[45]).toBe(1);

    const headers = generateCall.init?.headers as Record<string, string>;
    expect(headers.cookie).toContain('__Secure-1PSID=psid-value');
    expect(headers['x-same-domain']).toBe('1');
    expect(headers['content-type']).toContain('application/x-www-form-urlencoded');
  });

  it('buffers the whole stream for chatCompletion', async () => {
    const { fn } = createMockFetch((url) => {
      if (url.includes('/app?hl=en')) {
        return jsonPage(INIT_HTML);
      }
      return streamResponse([
        `)]}'\n${genFrame(genPayload('one two', null, true))}\n`
      ]);
    });

    const provider = new GeminiWebProvider({ fetch: fn });
    const result = await provider.chatCompletion(baseRequest());
    expect(result.content).toBe('one two');
    expect(result.model).toBe('auto');
  });

  it('routes named models through the account registry', async () => {
    const modelPayload: unknown[] = new Array(18).fill(null);
    modelPayload[14] = 1000;
    modelPayload[15] = [['opaque-1', 'gemini-3-pro', null, null, null, null, null, null, null, 3, 'gemini-3-pro', 'Gemini 3 Pro']];
    modelPayload[16] = [];

    const { fn, calls } = createMockFetch((url) => {
      if (url.includes('batchexecute')) {
        return new Response(`)]}'\n${JSON.stringify([['wrb.fr', 'otAQ7b', JSON.stringify(modelPayload), null, null, null, 'generic']])}\n`, {
          status: 200
        });
      }
      if (url.includes('/app?hl=en')) {
        return jsonPage(INIT_HTML);
      }
      return streamResponse([`)]}'\n${genFrame(genPayload('named ok', null, true))}\n`]);
    });

    const provider = new GeminiWebProvider({ fetch: fn });
    const events = await collect(provider.streamChatCompletion(baseRequest('gemini-3-pro')));
    expect(events.length).toBeGreaterThan(0);

    const modelsCall = calls.find((call) => call.url.includes('batchexecute'))!;
    const modelsHeaders = modelsCall.init?.headers as Record<string, string>;
    expect(modelsHeaders['x-goog-ext-525001261-jspb']).toBeDefined();

    const generateCall = calls.find((call) => call.url.includes('StreamGenerate'))!;
    const headers = generateCall.init?.headers as Record<string, string>;
    expect(JSON.parse(headers['x-goog-ext-525001261-jspb'])[4]).toBe('opaque-1');
    expect(headers['x-goog-ext-525005358-jspb']).toBeDefined();

    const inner = JSON.parse(
      (JSON.parse(new URLSearchParams(String(generateCall.init?.body)).get('f.req')!) as [null, string])[1]
    ) as unknown[];
    expect(inner[79]).toBe(3);
  });

  it('lists discovered models', async () => {
    const modelPayload: unknown[] = new Array(18).fill(null);
    modelPayload[14] = 1000;
    modelPayload[15] = [
      ['opaque-1', 'gemini-3-pro', null, null, null, null, null, null, null, 3, 'gemini-3-pro', 'Gemini 3 Pro']
    ];
    const { fn } = createMockFetch((url) => {
      if (url.includes('batchexecute')) {
        return new Response(
          `)]}'\n${JSON.stringify([['wrb.fr', 'otAQ7b', JSON.stringify(modelPayload), null, null, null, 'generic']])}\n`,
          { status: 200 }
        );
      }
      return jsonPage(INIT_HTML);
    });

    const provider = new GeminiWebProvider({ fetch: fn });
    expect(await provider.listModels({ credential: CREDENTIAL })).toEqual(['gemini-3-pro']);
  });

  it('suppresses model listings while the resident browser is cold', async () => {
    const fn = vi.fn();
    const provider = new GeminiWebProvider({
      fetch: fn as unknown as typeof fetch,
      browserTransport: true,
      browserReady: () => false
    });
    expect(await provider.listModels({ credential: CREDENTIAL })).toEqual([]);
    expect(fn).not.toHaveBeenCalled();
  });

  it('still warms the resident browser for named-model generations while listings are suppressed', async () => {
    const modelPayload: unknown[] = new Array(18).fill(null);
    modelPayload[14] = 1000;
    modelPayload[15] = [['opaque-1', 'gemini-3-pro', null, null, null, null, null, null, null, 3, 'gemini-3-pro', 'Gemini 3 Pro']];
    modelPayload[16] = [];

    const { fn } = createMockFetch((url) => {
      if (url.includes('batchexecute')) {
        return new Response(`)]}'\n${JSON.stringify([['wrb.fr', 'otAQ7b', JSON.stringify(modelPayload), null, null, null, 'generic']])}\n`, {
          status: 200
        });
      }
      if (url.includes('/app?hl=en')) {
        return jsonPage(INIT_HTML);
      }
      return streamResponse([`)]}'\n${genFrame(genPayload('named ok', null, true))}\n`]);
    });

    const provider = new GeminiWebProvider({
      fetch: fn,
      browserTransport: true,
      browserReady: () => false
    });
    const events = await collect(provider.streamChatCompletion(baseRequest('gemini-3-pro')));
    expect(events.length).toBeGreaterThan(0);
  });

  it('fails honestly for unknown model names', async () => {
    const modelPayload: unknown[] = new Array(18).fill(null);
    modelPayload[14] = 1000;
    modelPayload[15] = [
      ['opaque-1', 'gemini-3-flash', null, null, null, null, null, null, null, 2, 'gemini-3-flash', 'Gemini 3 Flash']
    ];
    const { fn } = createMockFetch((url) => {
      if (url.includes('batchexecute')) {
        return new Response(
          `)]}'\n${JSON.stringify([['wrb.fr', 'otAQ7b', JSON.stringify(modelPayload)]])}\n`,
          { status: 200 }
        );
      }
      return jsonPage(INIT_HTML);
    });

    const provider = new GeminiWebProvider({ fetch: fn });
    await expect(
      collect(provider.streamChatCompletion(baseRequest('nope')))
    ).rejects.toThrow(/not in this account's Gemini web model registry/);
  });

  it('classifies in-payload failures', async () => {
    // Failure messages sit at payload[5][2][0][1][0].
    const quotaPayload: unknown[] = new Array(9).fill(null);
    quotaPayload[5] = [null, null, [[null, ['USAGE_LIMIT_EXCEEDED']]]];
    const blockedPayload: unknown[] = new Array(9).fill(null);
    blockedPayload[5] = [null, null, [[null, ['IP_TEMPORARILY_BLOCKED']]]];

    for (const [payload, errorClass] of [
      [quotaPayload, GeminiWebRateLimitError],
      [blockedPayload, GeminiWebBlockedError]
    ] as const) {
      const { fn } = createMockFetch((url) => {
        if (url.includes('/app?hl=en')) {
          return jsonPage(INIT_HTML);
        }
        return streamResponse([`)]}'\n${genFrame(payload as unknown[])}\n`]);
      });

      const provider = new GeminiWebProvider({ fetch: fn });
      await expect(collect(provider.streamChatCompletion(baseRequest()))).rejects.toBeInstanceOf(
        errorClass
      );
    }
  });

  it('retries once after an auth failure with a fresh bootstrap', async () => {
    let initCalls = 0;
    const { fn } = createMockFetch((url) => {
      if (url.includes('/app?hl=en')) {
        initCalls++;
        return jsonPage(initCalls === 1 ? '<html>Sign in</html>' : INIT_HTML);
      }
      return streamResponse([`)]}'\n${genFrame(genPayload('recovered', null, true))}\n`]);
    });

    const provider = new GeminiWebProvider({ fetch: fn });
    const result = await provider.chatCompletion(baseRequest());
    expect(result.content).toBe('recovered');
    expect(initCalls).toBe(2);
  });

  it('classifies HTTP failures', async () => {
    const { fn } = createMockFetch((url) => {
      if (url.includes('/app?hl=en')) {
        return new Response('unusual traffic', { status: 403 });
      }
      throw new Error('unreachable');
    });

    const provider = new GeminiWebProvider({ fetch: fn });
    await expect(collect(provider.streamChatCompletion(baseRequest()))).rejects.toBeInstanceOf(
      GeminiWebBlockedError
    );
  });

  it('requires a credential in node transport', async () => {
    const provider = new GeminiWebProvider();
    await expect(
      collect(provider.streamChatCompletion({ ...baseRequest(), credential: undefined }))
    ).rejects.toBeInstanceOf(ProviderCredentialMissingError);
  });

  it('runs credential-less in browser transport and strips page-owned headers', async () => {
    const { fn, calls } = createMockFetch((url) => {
      if (url.includes('/app?hl=en')) {
        return jsonPage(INIT_HTML);
      }
      return streamResponse([`)]}'\n${genFrame(genPayload('from browser', null, true))}\n`]);
    });

    const provider = new GeminiWebProvider({
      fetch: fn,
      browserTransport: true,
      userAgent: 'ResidentChrome/1.0'
    });
    const result = await provider.chatCompletion({
      model: 'gemini-web/auto',
      providerModel: 'auto',
      messages: [{ role: 'user', content: 'hi' }]
    });
    expect(result.content).toBe('from browser');

    const generateCall = calls.find((call) => call.url.includes('StreamGenerate'))!;
    const headers = generateCall.init?.headers as Record<string, string>;
    expect(headers.cookie).toBeUndefined();
    expect(headers['user-agent']).toBeUndefined();
    expect(headers.origin).toBeUndefined();
    expect(headers['x-same-domain']).toBe('1');
  });

  it('rewrites paths for secondary Google accounts', async () => {
    const { fn, calls } = createMockFetch((url) => {
      if (url.includes('/app?hl=en')) {
        return jsonPage(INIT_HTML);
      }
      return streamResponse([`)]}'\n${genFrame(genPayload('ok', null, true))}\n`]);
    });

    const credential = {
      provider: 'gemini-web' as const,
      type: 'api-key' as const,
      value: JSON.stringify({ psid: 'p', authUser: 2 })
    };
    const provider = new GeminiWebProvider({ fetch: fn });
    await provider.chatCompletion({
      model: 'gemini-web/auto',
      providerModel: 'auto',
      credential,
      messages: [{ role: 'user', content: 'hi' }]
    });

    const initCall = calls.find((call) => call.url.includes('/app?hl=en'))!;
    expect(initCall.url).toContain('gemini.google.com/u/2/app');
    const generateCall = calls.find((call) => call.url.includes('StreamGenerate'))!;
    expect(generateCall.url).toContain('gemini.google.com/u/2/_/BardChatUi');
  });

  it('injects a rotated PSIDTS into later requests (node transport)', async () => {
    const { fn, calls } = createMockFetch((url, init) => {
      if (url.startsWith('https://accounts.google.com/RotateCookies')) {
        return new Response('[]', {
          status: 200,
          headers: { 'set-cookie': '__Secure-1PSIDTS=fresh-psidts; Path=/; Secure' }
        });
      }
      if (url.includes('/app?hl=en')) {
        return jsonPage(INIT_HTML);
      }
      return streamResponse([`)]}'\n${genFrame(genPayload('ok', null, true))}\n`]);
    });

    // A captured header that carries no PSIDTS at all — the rotated value
    // must be appended, not dropped.
    const credential = {
      provider: 'gemini-web' as const,
      type: 'api-key' as const,
      value: JSON.stringify({ cookie: '__Secure-1PSID=psid-only' })
    };
    const provider = new GeminiWebProvider({ fetch: fn });
    await provider.chatCompletion({
      model: 'gemini-web/auto',
      providerModel: 'auto',
      credential,
      messages: [{ role: 'user', content: 'hi' }]
    });

    // Rotation is fire-and-forget; wait for it to land before the next call.
    await new Promise((resolve) => setTimeout(resolve, 25));
    await provider.chatCompletion({
      model: 'gemini-web/auto',
      providerModel: 'auto',
      credential,
      messages: [{ role: 'user', content: 'again' }]
    });

    const generateCalls = calls.filter((call) => call.url.includes('StreamGenerate'));
    expect(generateCalls).toHaveLength(2);
    const headers = generateCalls[1].init?.headers as Record<string, string>;
    expect(headers.cookie).toBe('__Secure-1PSID=psid-only; __Secure-1PSIDTS=fresh-psidts');
    expect(calls.some((call) => call.url.startsWith('https://accounts.google.com/RotateCookies'))).toBe(
      true
    );
  });
});

describe('GEMINI_WEB_DEFAULT_BASE_URL', () => {
  it('targets gemini.google.com', () => {
    expect(GEMINI_WEB_DEFAULT_BASE_URL).toBe('https://gemini.google.com');
  });
});
