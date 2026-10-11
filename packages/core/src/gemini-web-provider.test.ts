import { describe, expect, it, vi } from 'vitest';
import { InvalidRequestError, ProviderCredentialMissingError } from './errors.js';
import {
  GEMINI_WEB_DEFAULT_BASE_URL,
  GeminiWebBlockedError,
  GeminiWebImageAssetError,
  GeminiWebProvider,
  GeminiWebRateLimitError,
  GeminiWebSessionExpiredError,
  buildGeminiImageRenditionUrl,
  buildGeminiInnerRequest,
  buildModelHeader,
  extractGeminiImageEntries,
  extractGeminiModelEntries,
  flattenGeminiMessages,
  generationPayloads,
  parseGeminiBootstrapPage,
  parseGeminiWebSession,
  resolveGeminiImageBytes,
  scanGeminiFrames
} from './gemini-web-provider.js';
import type { GeminiWebModelEntry } from './gemini-web-provider.js';
import type {
  ProviderChatCompletionRequest,
  ProviderImageGenerationRequest,
  ProviderStreamEvent
} from './types.js';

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

// ---------------------------------------------------------------------------
// Image generation (roadmap spec #9, capture 2026-10-11): hermetic tier for
// the StreamGenerate image path and its 3-hop byte lane — mocked fetch only,
// no live calls, no browser spawn, no credential store. The payload nesting
// below is the live-pinned shape; fixture values stay innocuous.
// ---------------------------------------------------------------------------

const CONTRIBUTION_URL = 'https://contribution.usercontent.google.com/download?c=fixture';

/** Byte-lane fixtures: a 3-hop text-manifest walk ending in JPEG bytes. */
const GG_URL = 'https://lh3.googleusercontent.com/gg-dl/fixture-gg';
const MANIFEST_HOP2 =
  'https://work.fife.usercontent.google.com/rd-gg-dl/fixture-hop2=s1024-rj?alr=yes';
const MANIFEST_HOP3 = 'https://lh3.googleusercontent.com/rd-gg-dl/fixture-hop3=s1024-rj?alr=yes';
const MANIFEST_HOP4 =
  'https://work.fife.usercontent.google.com/rd-gg-dl/fixture-hop4=s1024-rj?alr=yes';
const MANIFEST_HOP5 = 'https://lh3.googleusercontent.com/rd-gg-dl/fixture-hop5=s1024-rj?alr=yes';
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 1, 2, 3, 4]);
const JPEG_BYTES_ALT = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 9, 9, 9, 9]);
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 8, 8, 8, 8]);

function textResponse(body: string): Response {
  return new Response(body, { status: 200, headers: { 'content-type': 'text/plain' } });
}

function bytesResponse(bytes: Uint8Array, contentType: string): Response {
  return new Response(bytes as unknown as BodyInit, {
    status: 200,
    headers: { 'content-type': contentType }
  });
}

/**
 * One image entry at the live-pinned offsets (capture 2026-10-11): media
 * filename at [0][3][2], hosted gg-dl URL at [0][3][3], internal id at
 * [1][0], and a [3][22][7][1] thought-signature download URL the byte walk
 * must ignore.
 */
function imageEntry(ggUrl: string): unknown[] {
  const signatureBlock: unknown[] = new Array(23).fill(null);
  signatureBlock[1] = 3;
  signatureBlock[2] = 'thought_signature_1.pb';
  signatureBlock[5] = 'sig';
  signatureBlock[22] = [null, null, null, null, null, null, null, ['', CONTRIBUTION_URL]];

  return [
    [null, null, null, [null, 1, 'watermarked_img_3177237466814134971.jpg', ggUrl]],
    ['http://googleusercontent.com/image_generation_content/0_752'],
    null,
    signatureBlock
  ];
}

/** Wraps image entries into a generation payload at candidate[12][7][0]. */
function payloadWithImageList(entries: unknown[], done = true): unknown[] {
  const candidate: unknown[] = new Array(38).fill(null);
  candidate[12] = [null, null, null, null, null, null, null, [entries]];

  const payload: unknown[] = new Array(9).fill(null);
  payload[4] = [candidate];
  payload[8] = done ? [2] : null;
  return payload;
}

function imagePayload(ggUrl: string, done = true): unknown[] {
  return payloadWithImageList([imageEntry(ggUrl)], done);
}

// StreamGenerate bodies for image turns, serialized like the chat fixtures
// (XSSI prefix + newline-delimited batchexecute envelope). The quota and
// code-7 payloads reuse the chat failure offsets at payload[5].
const imageTurnBody = `)]}'\n${genFrame(imagePayload(GG_URL))}\n`;
const textTurnBody = `)]}'\n${genFrame(genPayload('I can answer with text only', null, true))}\n`;
const quotaImagePayload: unknown[] = new Array(9).fill(null);
quotaImagePayload[5] = [null, null, [[null, ['USAGE_LIMIT_EXCEEDED']]]];
const quotaTurnBody = `)]}'\n${genFrame(quotaImagePayload)}\n`;
const code7ImagePayload: unknown[] = new Array(9).fill(null);
code7ImagePayload[5] = [7];
const code7TurnBody = `)]}'\n${genFrame(code7ImagePayload)}\n`;

const baseImageRequest: ProviderImageGenerationRequest = {
  model: 'nano-banana',
  providerModel: 'nano-banana',
  credential: CREDENTIAL,
  prompt: 'a red cube on a white table'
};

/**
 * Provider-level fetch router for image turns: node-transport cookie
 * rotation, the /app bootstrap page, one StreamGenerate response per turn,
 * then the 3-hop byte lane (rendition suffix on hop 1 only).
 */
function createImageFetchRouter(options: {
  turnBodies: string[];
  bytes?: Uint8Array;
  codec?: 'rj' | 'rp';
  hop1Status?: number;
}) {
  let turn = 0;
  const bytes = options.bytes ?? JPEG_BYTES;
  const codec = options.codec ?? 'rj';
  const { fn, calls } = createMockFetch((url) => {
    if (url.startsWith('https://accounts.google.com/RotateCookies')) {
      return new Response('[]', { status: 200 });
    }
    if (url.includes('/app?hl=en')) {
      return jsonPage(INIT_HTML);
    }
    if (url.includes('StreamGenerate')) {
      const body = options.turnBodies[turn];
      turn++;
      if (!body) {
        throw new Error(`unexpected extra StreamGenerate call (#${turn})`);
      }
      return streamResponse([body]);
    }
    if (url === `${GG_URL}=s1024-${codec}?alr=yes`) {
      return options.hop1Status
        ? new Response('image hosts refuse non-Chrome fetches', { status: options.hop1Status })
        : textResponse(MANIFEST_HOP2);
    }
    if (url === MANIFEST_HOP2) {
      return textResponse(MANIFEST_HOP3);
    }
    if (url === MANIFEST_HOP3) {
      return bytesResponse(bytes, 'image/jpeg');
    }
    throw new Error(`unexpected fetch: ${url}`);
  });
  return { fn, calls };
}

describe('extractGeminiImageEntries', () => {
  it('extracts ggUrl, filename, and internalId — ignoring the thought-signature download URL', () => {
    const entries = extractGeminiImageEntries([imagePayload(GG_URL)]);
    expect(entries).toEqual([
      {
        ggUrl: GG_URL,
        filename: 'watermarked_img_3177237466814134971.jpg',
        internalId: 'http://googleusercontent.com/image_generation_content/0_752'
      }
    ]);
    expect(JSON.stringify(entries)).not.toContain('contribution.usercontent.google.com');
  });

  it('is last-payload-wins — a later generation payload replaces earlier entries', () => {
    const first = imagePayload('https://lh3.googleusercontent.com/gg-dl/fixture-first');
    const second = imagePayload('https://lh3.googleusercontent.com/gg-dl/fixture-second');
    const entries = extractGeminiImageEntries([first, second]);
    expect(entries).toHaveLength(1);
    expect(entries[0].ggUrl).toBe('https://lh3.googleusercontent.com/gg-dl/fixture-second');
  });

  it('skips entries whose [0][3][3] is not a string', () => {
    const badEntry: unknown[] = [
      [null, null, null, [null, 1, 'watermarked_img_1.jpg', null]],
      ['http://googleusercontent.com/image_generation_content/0_752'],
      null,
      null
    ];
    const good = 'https://lh3.googleusercontent.com/gg-dl/fixture-good';
    const entries = extractGeminiImageEntries([
      payloadWithImageList([badEntry, imageEntry(good)])
    ]);
    expect(entries.map((entry) => entry.ggUrl)).toEqual([good]);
  });

  it('leaves the accumulator untouched when a candidate carries no image list', () => {
    const entries = extractGeminiImageEntries([
      imagePayload(GG_URL),
      genPayload('text only answer', null, true)
    ]);
    expect(entries.map((entry) => entry.ggUrl)).toEqual([GG_URL]);
  });

  it('returns an empty list for empty input', () => {
    expect(extractGeminiImageEntries([])).toEqual([]);
  });
});

describe('buildGeminiImageRenditionUrl', () => {
  it('appends the mandatory rendition suffix — jpeg default, png and webp re-encodes', () => {
    expect(buildGeminiImageRenditionUrl(GG_URL)).toBe(`${GG_URL}=s1024-rj?alr=yes`);
    expect(buildGeminiImageRenditionUrl(GG_URL, 'jpeg')).toBe(`${GG_URL}=s1024-rj?alr=yes`);
    expect(buildGeminiImageRenditionUrl(GG_URL, 'png')).toBe(`${GG_URL}=s1024-rp?alr=yes`);
    expect(buildGeminiImageRenditionUrl(GG_URL, 'webp')).toBe(`${GG_URL}=s1024-rw?alr=yes`);
  });

  it('rejects non-enum output formats naming the three byte-verified codecs', () => {
    expect(() => buildGeminiImageRenditionUrl(GG_URL, 'gif')).toThrow(InvalidRequestError);
    expect(() => buildGeminiImageRenditionUrl(GG_URL, 'gif')).toThrow(/jpeg/);
    expect(() => buildGeminiImageRenditionUrl(GG_URL, 'gif')).toThrow(/png/);
    expect(() => buildGeminiImageRenditionUrl(GG_URL, 'gif')).toThrow(/webp/);
    expect(() => buildGeminiImageRenditionUrl(GG_URL, 'gif')).toThrow(/GEMINI-WEB-GUIDE\.md/);
    expect(() => buildGeminiImageRenditionUrl(GG_URL, 'avif')).toThrow(InvalidRequestError);
  });
});

describe('resolveGeminiImageBytes', () => {
  it('walks the 3-hop manifest chain and returns the JPEG bytes — every hop requested verbatim', async () => {
    const { fn, calls } = createMockFetch((url) => {
      if (url === `${GG_URL}=s1024-rj?alr=yes`) {
        return textResponse(MANIFEST_HOP2);
      }
      if (url === MANIFEST_HOP2) {
        return textResponse(MANIFEST_HOP3);
      }
      if (url === MANIFEST_HOP3) {
        return bytesResponse(JPEG_BYTES, 'image/jpeg');
      }
      throw new Error(`unexpected fetch: ${url}`);
    });

    const result = await resolveGeminiImageBytes(fn, GG_URL);

    expect(result.contentType).toBe('image/jpeg');
    expect(result.bytes).toEqual(JPEG_BYTES);
    // The rendition suffix rides hop 1 only — hops 2/3 use the manifest
    // bodies as-is.
    expect(calls.map((call) => call.url)).toEqual([
      `${GG_URL}=s1024-rj?alr=yes`,
      MANIFEST_HOP2,
      MANIFEST_HOP3
    ]);
  });

  it('accepts a short chain — a hop-1 image answer needs no manifest walk', async () => {
    const { fn, calls } = createMockFetch((url) => {
      if (url === `${GG_URL}=s1024-rj?alr=yes`) {
        return bytesResponse(PNG_BYTES, 'image/png');
      }
      throw new Error(`unexpected fetch: ${url}`);
    });

    const result = await resolveGeminiImageBytes(fn, GG_URL);

    expect(result.contentType).toBe('image/png');
    expect(result.bytes).toEqual(PNG_BYTES);
    expect(calls).toHaveLength(1);
  });

  it('classifies a non-OK hop with the hop number, the status, and the transport guidance', async () => {
    const { fn } = createMockFetch((url) => {
      if (url === `${GG_URL}=s1024-rj?alr=yes`) {
        return new Response('no bytes for you', { status: 403 });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });

    const error = await resolveGeminiImageBytes(fn, GG_URL).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(GeminiWebImageAssetError);
    expect((error as Error).message).toContain('hop 1');
    expect((error as Error).message).toContain('HTTP 403');
    // The standing guidance: bytes are resident-browser-only; node transport
    // cannot download them.
    expect((error as Error).message).toContain('GEMINI_WEB_TRANSPORT');
    expect((error as Error).message).toContain('resident-browser');
  });

  it('rejects a manifest body that is not a URL', async () => {
    const { fn, calls } = createMockFetch((url) => {
      if (url === `${GG_URL}=s1024-rj?alr=yes`) {
        return textResponse('not-a-url-at-all');
      }
      throw new Error(`unexpected fetch: ${url}`);
    });

    const error = await resolveGeminiImageBytes(fn, GG_URL).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(GeminiWebImageAssetError);
    expect(calls).toHaveLength(1);
  });

  it('gives up after four text hops that never yield bytes', async () => {
    const { fn, calls } = createMockFetch((url) => {
      if (url === `${GG_URL}=s1024-rj?alr=yes`) {
        return textResponse(MANIFEST_HOP2);
      }
      if (url === MANIFEST_HOP2) {
        return textResponse(MANIFEST_HOP3);
      }
      if (url === MANIFEST_HOP3) {
        return textResponse(MANIFEST_HOP4);
      }
      if (url === MANIFEST_HOP4) {
        return textResponse(MANIFEST_HOP5);
      }
      throw new Error(`unexpected fetch: ${url}`);
    });

    const error = await resolveGeminiImageBytes(fn, GG_URL).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(GeminiWebImageAssetError);
    expect(calls).toHaveLength(4);
  });
});

describe('GeminiWebProvider imageGeneration', () => {
  it('generates one image end-to-end: StreamGenerate frame → 3-hop byte lane → b64_json', async () => {
    const { fn, calls } = createImageFetchRouter({ turnBodies: [imageTurnBody] });
    const provider = new GeminiWebProvider({ fetch: fn });

    const response = await provider.imageGeneration({
      ...baseImageRequest,
      responseFormat: 'b64_json'
    });

    expect(response.data).toHaveLength(1);
    expect(response.data[0].b64_json).toBe(Buffer.from(JPEG_BYTES).toString('base64'));
    expect(Number.isInteger(response.created)).toBe(true);
    expect(response.created).toBeGreaterThan(0);
  });

  it('requests the png rendition when output_format is png', async () => {
    const { fn, calls } = createImageFetchRouter({
      turnBodies: [imageTurnBody],
      bytes: PNG_BYTES,
      codec: 'rp'
    });
    const provider = new GeminiWebProvider({ fetch: fn });

    const response = await provider.imageGeneration({ ...baseImageRequest, outputFormat: 'png' });

    expect(response.data[0].b64_json).toBe(Buffer.from(PNG_BYTES).toString('base64'));
    const laneCalls = calls.filter((call) => call.url.includes('gg-dl'));
    expect(laneCalls[0].url).toBe(`${GG_URL}=s1024-rp?alr=yes`);
  });

  it('serves n 2 with two sequential StreamGenerate turns and distinct bytes', async () => {
    let turn = 0;
    const { fn, calls } = createMockFetch((url) => {
      if (url.startsWith('https://accounts.google.com/RotateCookies')) {
        return new Response('[]', { status: 200 });
      }
      if (url.includes('/app?hl=en')) {
        return jsonPage(INIT_HTML);
      }
      if (url.includes('StreamGenerate')) {
        turn++;
        return streamResponse([imageTurnBody]);
      }
      if (url === `${GG_URL}=s1024-rj?alr=yes`) {
        return textResponse(MANIFEST_HOP2);
      }
      if (url === MANIFEST_HOP2) {
        return textResponse(MANIFEST_HOP3);
      }
      // Each turn walks its own chain — the second serves different bytes.
      if (url === MANIFEST_HOP3) {
        return bytesResponse(turn === 1 ? JPEG_BYTES : JPEG_BYTES_ALT, 'image/jpeg');
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    const provider = new GeminiWebProvider({ fetch: fn });

    const response = await provider.imageGeneration({ ...baseImageRequest, n: 2 });

    expect(calls.filter((call) => call.url.includes('StreamGenerate'))).toHaveLength(2);
    expect(response.data).toHaveLength(2);
    expect(response.data[0].b64_json).toBe(Buffer.from(JPEG_BYTES).toString('base64'));
    expect(response.data[1].b64_json).toBe(Buffer.from(JPEG_BYTES_ALT).toString('base64'));
    expect(response.data[0].b64_json).not.toBe(response.data[1].b64_json);
  });

  it('rejects an un-curated model id before any fetch — prefix-resolved aliases never generate', async () => {
    const fetchSpy = vi.fn();
    const provider = new GeminiWebProvider({ fetch: fetchSpy as unknown as typeof fetch });

    const error = await provider
      .imageGeneration({ ...baseImageRequest, model: 'gemini-web/nano-banana-pro', providerModel: 'nano-banana-pro' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    expect((error as Error).message).toMatch(/Unknown model "nano-banana-pro"/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects quality before any fetch — upstream has no quality knob', async () => {
    const fetchSpy = vi.fn();
    const provider = new GeminiWebProvider({ fetch: fetchSpy as unknown as typeof fetch });

    const error = await provider
      .imageGeneration({ ...baseImageRequest, quality: 'hd' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    expect((error as Error).message).toMatch(/quality/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects size before any fetch — the canvas is prompt-driven', async () => {
    const fetchSpy = vi.fn();
    const provider = new GeminiWebProvider({ fetch: fetchSpy as unknown as typeof fetch });

    const error = await provider
      .imageGeneration({ ...baseImageRequest, size: '1024x1024' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    expect((error as Error).message).toMatch(/size/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects response_format url before any fetch — the bytes are browser-only', async () => {
    const fetchSpy = vi.fn();
    const provider = new GeminiWebProvider({ fetch: fetchSpy as unknown as typeof fetch });

    const error = await provider
      .imageGeneration({ ...baseImageRequest, responseFormat: 'url' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    expect((error as Error).message).toMatch(/url/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects unsupported output_format before any fetch', async () => {
    const fetchSpy = vi.fn();
    const provider = new GeminiWebProvider({ fetch: fetchSpy as unknown as typeof fetch });

    const error = await provider
      .imageGeneration({ ...baseImageRequest, outputFormat: 'gif' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    expect((error as Error).message).toContain('jpeg');
    expect((error as Error).message).toContain('png');
    expect((error as Error).message).toContain('webp');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each([5, 0])('rejects n %s before any fetch — sequential turns capped', async (n) => {
    const fetchSpy = vi.fn();
    const provider = new GeminiWebProvider({ fetch: fetchSpy as unknown as typeof fetch });

    const error = await provider
      .imageGeneration({ ...baseImageRequest, n })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    expect((error as Error).message).toMatch(/sequential/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('throws the honest rephrase error when the answer carries no image (n 1)', async () => {
    const { fn, calls } = createImageFetchRouter({ turnBodies: [textTurnBody] });
    const provider = new GeminiWebProvider({ fetch: fn });

    const error = await provider
      .imageGeneration({ ...baseImageRequest, n: 1 })
      .catch((caught: unknown) => caught);

    expect((error as Error).message).toContain('without generating an image');
    expect((error as Error).message).toContain('rephrase');
    expect(calls.filter((call) => call.url.includes('StreamGenerate'))).toHaveLength(1);
  });

  it('keeps turn-1 partials when turn 2 answers without an image — never padded, never thrown', async () => {
    const { fn, calls } = createImageFetchRouter({
      turnBodies: [imageTurnBody, textTurnBody]
    });
    const provider = new GeminiWebProvider({ fetch: fn });

    const response = await provider.imageGeneration({ ...baseImageRequest, n: 2 });

    expect(response.data).toHaveLength(1);
    expect(response.data[0].b64_json).toBe(Buffer.from(JPEG_BYTES).toString('base64'));
    expect(calls.filter((call) => call.url.includes('StreamGenerate'))).toHaveLength(2);
  });

  it('classifies an in-band usage-limit failure on the image turn', async () => {
    const { fn } = createImageFetchRouter({ turnBodies: [quotaTurnBody] });
    const provider = new GeminiWebProvider({ fetch: fn });

    await expect(provider.imageGeneration(baseImageRequest)).rejects.toBeInstanceOf(
      GeminiWebRateLimitError
    );
  });

  it('retries the image turn once after a code-7 rejection with a fresh bootstrap', async () => {
    const { fn, calls } = createImageFetchRouter({
      turnBodies: [code7TurnBody, imageTurnBody]
    });
    const provider = new GeminiWebProvider({ fetch: fn });

    const response = await provider.imageGeneration(baseImageRequest);

    expect(response.data).toHaveLength(1);
    expect(response.data[0].b64_json).toBe(Buffer.from(JPEG_BYTES).toString('base64'));
    // The retry re-bootstraps, exactly like the chat path.
    expect(calls.filter((call) => call.url.includes('/app?hl=en'))).toHaveLength(2);
    expect(calls.filter((call) => call.url.includes('StreamGenerate'))).toHaveLength(2);
  });

  it('sends temporary-mode image turns with the account-default shape — no model header', async () => {
    const { fn, calls } = createImageFetchRouter({ turnBodies: [imageTurnBody] });
    const provider = new GeminiWebProvider({ fetch: fn });

    await provider.imageGeneration(baseImageRequest);

    const generateCall = calls.find((call) => call.url.includes('StreamGenerate'))!;
    const freq = new URLSearchParams(String(generateCall.init?.body)).get('f.req')!;
    const inner = JSON.parse((JSON.parse(freq) as [null, string])[1]) as unknown[];
    expect(inner[45]).toBe(1);
    // nano-banana rides the account default — never the model registry header.
    const headers = generateCall.init?.headers as Record<string, string>;
    expect(headers['x-goog-ext-525001261-jspb']).toBeUndefined();
  });

  it('surfaces the resident-browser guidance when the byte lane 403s on node transport', async () => {
    const { fn } = createImageFetchRouter({ turnBodies: [imageTurnBody], hop1Status: 403 });
    // Node transport + a pasted-session credential — the byte lane must fail.
    const provider = new GeminiWebProvider({ fetch: fn });

    const error = await provider.imageGeneration(baseImageRequest).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(GeminiWebImageAssetError);
    expect((error as Error).message).toContain('hop 1');
    expect((error as Error).message).toContain('HTTP 403');
    expect((error as Error).message).toContain('GEMINI_WEB_TRANSPORT');
    expect((error as Error).message).toContain('resident-browser');
  });
});
