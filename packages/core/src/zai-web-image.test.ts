import { afterEach, describe, expect, it, vi } from 'vitest';
import { InvalidRequestError } from './errors.js';
import { createZaiWebImageGeneration } from './zai-web-image.js';

// Hermetic suite for the image.z.ai OAuth bridge: every fetch rides the injected
// mock, the bearer comes from a stub tokenSource, and the clock is fixed — no
// live network, no sidecar, no .zai-web-token.env, no tokens.sqlite. An unknown
// fetch makes the mock throw, so a stray real-network attempt fails loudly.

// Fixture shapes live-probed 2026-10-10; values shortened to innocuous fakes.
const CHAT_AUTHORIZE_URL =
  'https://chat.z.ai/api/oauth/authorize?client_id=cid123&redirect_uri=https%3A%2F%2Fimage.z.ai%2Fapi%2Fv1%2Fz-image%2Fauth%2F&state=st456&response_type=code';
const AUTH_CODE = 'abc123def456ghi89';
const REDIRECT_URL = `https://image.z.ai/api/v1/z-image/auth/?code=${AUTH_CODE}`;
const BEARER_TOKEN = 'tok-bearer';
const SESSION_TOKEN_A = 'sess-token-aaa';
const SESSION_TOKEN_B = 'sess-token-bbb';
// OSS V4-signed URL — 403s for external callers, so the bridge only ever
// surfaces the image.z.ai `_next/image` proxy wrap of it.
const OSS_IMAGE_URL =
  'https://z-ai-audio.oss-cn-hongkong.aliyuncs.com/z_image/abc.png?x-oss-credential=LTAI5t7kHQ&x-oss-expires=604800&x-oss-signature=sig';
const PROXY_IMAGE_URL = `https://image.z.ai/_next/image?url=${encodeURIComponent(OSS_IMAGE_URL)}&w=2048&q=75`;
const IMAGE_BYTES = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01
]);
const IMAGE_B64 = IMAGE_BYTES.toString('base64');
const NOW_MS = 1_700_000_000_000;

// Fetch-mock router keys — `METHOD url`, with proxy downloads normalized to one
// key (their URL embeds the per-image OSS url).
const ROUTE = {
  authGet: 'GET https://image.z.ai/api/v1/z-image/auth/',
  authorizePost: 'POST https://chat.z.ai/api/oauth/authorize',
  exchangePost: 'POST https://image.z.ai/api/v1/z-image/auth/',
  generatePost: 'POST https://image.z.ai/api/proxy/images/generate',
  proxyDownload: 'GET https://image.z.ai/_next/image'
} as const;

type RouteKey = (typeof ROUTE)[keyof typeof ROUTE];
type RouteHandler = (init: RequestInit, nth: number) => Response;
type ZaiFetchMock = ReturnType<typeof createZaiFetch>['fetchMock'];

function routeKeyOf(target: string, init?: RequestInit): string {
  if (target.startsWith('https://image.z.ai/_next/image')) return ROUTE.proxyDownload;
  return `${(init?.method ?? 'GET').toUpperCase()} ${target}`;
}

// Fetch-mock router keyed on `method + url` so each test lists only the calls
// it cares about; handlers receive the per-route call index for sequencing.
function createZaiFetch(routes: Partial<Record<RouteKey, RouteHandler>>) {
  const counts = new Map<string, number>();
  const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const key = routeKeyOf(String(url), init);
    const nth = counts.get(key) ?? 0;
    counts.set(key, nth + 1);
    const handler = routes[key as RouteKey];
    if (!handler) throw new Error(`unexpected fetch in test: ${key}`);
    return handler(init ?? {}, nth);
  });
  return { fetchMock, countOf: (key: RouteKey) => counts.get(key) ?? 0 };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  });
}

// Docs-shaped success fixture for POST /api/proxy/images/generate.
function generateSuccessBody(): Record<string, unknown> {
  return {
    code: 200,
    data: {
      image: {
        image_id: '2108775602382180352',
        prompt: 'p',
        size: '1280x1280',
        ratio: '1:1',
        resolution: '1K',
        image_url: OSS_IMAGE_URL,
        status: 'SUCCESS',
        created_at: 1,
        updated_at: 1,
        width: 1280,
        height: 1280
      }
    }
  };
}

function defaultRoutes(overrides: Partial<Record<RouteKey, RouteHandler>> = {}) {
  return {
    [ROUTE.authGet]: () => jsonResponse({ code: 200, message: 'Success', data: { url: CHAT_AUTHORIZE_URL } }),
    [ROUTE.authorizePost]: () => jsonResponse({ redirect_url: REDIRECT_URL }),
    [ROUTE.exchangePost]: () =>
      jsonResponse({
        code: 200,
        data: { user_id: 'u1', auth_token: SESSION_TOKEN_A, name: 'Test User', profile_image_url: '' }
      }),
    [ROUTE.generatePost]: () => jsonResponse(generateSuccessBody()),
    [ROUTE.proxyDownload]: () => new Response(IMAGE_BYTES, { status: 200 }),
    ...overrides
  };
}

function createBridge(
  fetchMock: ZaiFetchMock,
  tokenSource: () => Promise<string | undefined> = async () => BEARER_TOKEN
) {
  return createZaiWebImageGeneration({
    tokenSource,
    fetchImpl: fetchMock as unknown as typeof fetch,
    now: () => NOW_MS
  });
}

// Casing- and instance-tolerant header lookup — the wire value is what matters,
// not whether the implementation built a Headers instance or a plain record.
function headerOf(init: RequestInit, name: string): string | undefined {
  const headers = init.headers;
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  if (Array.isArray(headers)) return headers.find(([key]) => key.toLowerCase() === name)?.[1];
  const record = (headers ?? {}) as Record<string, string>;
  const match = Object.keys(record).find((key) => key.toLowerCase() === name);
  return match ? record[match] : undefined;
}

// The approve POST body may be a serialized form string or a URLSearchParams
// instance — both normalize to the same wire format.
function formBodyOf(init: RequestInit): URLSearchParams {
  const body = init.body;
  if (body instanceof URLSearchParams) return body;
  return new URLSearchParams(String(body));
}

function initsFor(fetchMock: ZaiFetchMock, key: RouteKey): RequestInit[] {
  return fetchMock.mock.calls
    .map((call) => call as [string, RequestInit])
    .filter(([url, init]) => routeKeyOf(String(url), init) === key)
    .map(([, init]) => init);
}

const baseRequest = {
  model: 'zai-web/z-image',
  providerModel: 'z-image',
  prompt: 'a watercolor cat astronaut'
};

describe('createZaiWebImageGeneration imageGeneration', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // Mint chain ─────────────────────────────────────────────────────────────

  it('mints a session then serves url mode through the image.z.ai proxy URL', async () => {
    const { fetchMock } = createZaiFetch(defaultRoutes());
    const generate = createBridge(fetchMock);

    const response = await generate({ ...baseRequest, size: '1024x1024', responseFormat: 'url' });

    expect(response).toEqual({ created: 1_700_000_000, data: [{ url: PROXY_IMAGE_URL }] });

    // Full chain in order: auth-URL GET → approve POST → code-exchange POST →
    // generate POST. Nothing else (url mode downloads nothing).
    expect(fetchMock.mock.calls.map((call) => String(call[0]))).toEqual([
      'https://image.z.ai/api/v1/z-image/auth/',
      'https://chat.z.ai/api/oauth/authorize',
      'https://image.z.ai/api/v1/z-image/auth/',
      'https://image.z.ai/api/proxy/images/generate'
    ]);

    const [, authorizeInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(headerOf(authorizeInit, 'authorization')).toBe(`Bearer ${BEARER_TOKEN}`);
    expect(headerOf(authorizeInit, 'content-type')).toBe('application/x-www-form-urlencoded');
    expect(Object.fromEntries(formBodyOf(authorizeInit))).toEqual({
      client_id: 'cid123',
      // redirect_uri arrives percent-encoded in the auth URL — the approve form
      // carries it decoded.
      redirect_uri: 'https://image.z.ai/api/v1/z-image/auth/',
      state: 'st456',
      response_type: 'code',
      action: 'approve'
    });

    // Trailing slash on the exchange POST — the slashless path now 307-redirects.
    const [exchangeUrl, exchangeInit] = fetchMock.mock.calls[2] as [string, RequestInit];
    expect(String(exchangeUrl)).toBe('https://image.z.ai/api/v1/z-image/auth/');
    expect(JSON.parse(String(exchangeInit.body))).toEqual({ code: AUTH_CODE });

    // No `model` field upstream — the body keys are exactly these four.
    const [, generateInit] = fetchMock.mock.calls[3] as [string, RequestInit];
    expect(headerOf(generateInit, 'content-type')).toBe('application/json');
    expect(headerOf(generateInit, 'cookie')).toBe(`session=${SESSION_TOKEN_A}`);
    expect(JSON.parse(String(generateInit.body))).toEqual({
      prompt: 'a watercolor cat astronaut',
      ratio: '1:1',
      resolution: '1K',
      rm_label_watermark: true
    });
  });

  it('accepts the authorization URL at the top level when data.url is absent', async () => {
    const { fetchMock, countOf } = createZaiFetch(
      defaultRoutes({
        [ROUTE.authGet]: () => jsonResponse({ code: 200, message: 'Success', url: CHAT_AUTHORIZE_URL })
      })
    );
    const generate = createBridge(fetchMock);

    const response = await generate({ ...baseRequest, responseFormat: 'url' });

    expect(countOf(ROUTE.authorizePost)).toBe(1);
    expect(countOf(ROUTE.exchangePost)).toBe(1);
    expect(response.data).toEqual([{ url: PROXY_IMAGE_URL }]);
  });

  it('caches the minted session — two calls fire the auth-URL GET exactly once', async () => {
    const { fetchMock, countOf } = createZaiFetch(defaultRoutes());
    const generate = createBridge(fetchMock);

    await generate({ ...baseRequest, responseFormat: 'url' });
    await generate({ ...baseRequest, responseFormat: 'url' });

    expect(countOf(ROUTE.authGet)).toBe(1);
    expect(countOf(ROUTE.generatePost)).toBe(2);
  });

  it('rejects honestly when the approve POST answers HTTP 401 — no generate call', async () => {
    const { fetchMock, countOf } = createZaiFetch(
      defaultRoutes({
        [ROUTE.authorizePost]: () => jsonResponse({ error: 'unauthorized' }, 401)
      })
    );
    const generate = createBridge(fetchMock);

    const error = await generate({ ...baseRequest, responseFormat: 'url' }).catch(
      (caught: unknown) => caught
    );

    expect((error as Error).message).toContain('ZAI_TOKEN was rejected by chat.z.ai');
    expect(countOf(ROUTE.generatePost)).toBe(0);
  });

  it('also rejects when the approve POST answers 200 with an in-band error and no redirect_url', async () => {
    const { fetchMock, countOf } = createZaiFetch(
      defaultRoutes({
        [ROUTE.authorizePost]: () => jsonResponse({ error: 'invalid', message: 'token expired' })
      })
    );
    const generate = createBridge(fetchMock);

    const error = await generate({ ...baseRequest }).catch((caught: unknown) => caught);

    expect((error as Error).message).toContain('ZAI_TOKEN was rejected by chat.z.ai');
    expect(countOf(ROUTE.generatePost)).toBe(0);
  });

  // Refresh-retry ──────────────────────────────────────────────────────────

  it('re-mints once and retries when generate answers HTTP 401, with the fresh cookie', async () => {
    const { fetchMock, countOf } = createZaiFetch(
      defaultRoutes({
        [ROUTE.exchangePost]: (_init, nth) =>
          jsonResponse({
            code: 200,
            data: {
              user_id: 'u1',
              auth_token: nth === 0 ? SESSION_TOKEN_A : SESSION_TOKEN_B,
              name: 'Test User',
              profile_image_url: ''
            }
          }),
        [ROUTE.generatePost]: (_init, nth) =>
          nth === 0 ? jsonResponse({ code: 401, message: 'unauthorized' }, 401) : jsonResponse(generateSuccessBody())
      })
    );
    const generate = createBridge(fetchMock);

    const response = await generate({ ...baseRequest, responseFormat: 'url' });

    expect(response.data).toEqual([{ url: PROXY_IMAGE_URL }]);
    // Two full mint chains, two generate POSTs total — no third attempt.
    expect(countOf(ROUTE.authGet)).toBe(2);
    expect(countOf(ROUTE.authorizePost)).toBe(2);
    expect(countOf(ROUTE.exchangePost)).toBe(2);
    expect(countOf(ROUTE.generatePost)).toBe(2);

    const generateInits = initsFor(fetchMock, ROUTE.generatePost);
    expect(headerOf(generateInits[0], 'cookie')).toBe(`session=${SESSION_TOKEN_A}`);
    expect(headerOf(generateInits[1], 'cookie')).toBe(`session=${SESSION_TOKEN_B}`);
  });

  it('refresh-retries the same way on an in-band 401 (HTTP 200 + code 401)', async () => {
    const { fetchMock, countOf } = createZaiFetch(
      defaultRoutes({
        [ROUTE.exchangePost]: (_init, nth) =>
          jsonResponse({
            code: 200,
            data: {
              user_id: 'u1',
              auth_token: nth === 0 ? SESSION_TOKEN_A : SESSION_TOKEN_B,
              name: 'Test User',
              profile_image_url: ''
            }
          }),
        [ROUTE.generatePost]: (_init, nth) =>
          nth === 0 ? jsonResponse({ code: 401, message: 'unauthorized' }) : jsonResponse(generateSuccessBody())
      })
    );
    const generate = createBridge(fetchMock);

    const response = await generate({ ...baseRequest, responseFormat: 'url' });

    expect(response.data).toEqual([{ url: PROXY_IMAGE_URL }]);
    expect(countOf(ROUTE.authGet)).toBe(2);
    expect(countOf(ROUTE.authorizePost)).toBe(2);
    expect(countOf(ROUTE.exchangePost)).toBe(2);
    expect(countOf(ROUTE.generatePost)).toBe(2);

    const generateInits = initsFor(fetchMock, ROUTE.generatePost);
    expect(headerOf(generateInits[0], 'cookie')).toBe(`session=${SESSION_TOKEN_A}`);
    expect(headerOf(generateInits[1], 'cookie')).toBe(`session=${SESSION_TOKEN_B}`);
  });

  it('rejects honestly when generate is still 401 after one refresh', async () => {
    const { fetchMock, countOf } = createZaiFetch(
      defaultRoutes({
        [ROUTE.generatePost]: () => jsonResponse({ code: 401, message: 'unauthorized' }, 401)
      })
    );
    const generate = createBridge(fetchMock);

    const error = await generate({ ...baseRequest }).catch((caught: unknown) => caught);

    expect((error as Error).message).toContain('401');
    expect((error as Error).message).toContain('still rejected after refresh');
    // Exactly one re-mint + one retry — the retry is never retried again.
    expect(countOf(ROUTE.generatePost)).toBe(2);
    expect(countOf(ROUTE.authGet)).toBe(2);
  });

  // Param translation ──────────────────────────────────────────────────────

  // size WxH snaps to the nearest upstream ratio in log space; resolution
  // follows the long edge (>= 2048 → 2K, else 1K).
  it.each([
    ['1024x1024', '1:1', '1K'],
    ['1920x1080', '16:9', '1K'],
    ['1080x1920', '9:16', '1K'],
    ['800x1200', '3:4', '1K'],
    ['2048x2048', '1:1', '2K'],
    ['3840x2160', '16:9', '2K'],
    ['1200x500', '21:9', '1K']
  ])('translates size %s to ratio %s and resolution %s', async (size, ratio, resolution) => {
    const { fetchMock } = createZaiFetch(defaultRoutes());
    const generate = createBridge(fetchMock);

    await generate({ ...baseRequest, size, responseFormat: 'url' });

    const [generateInit] = initsFor(fetchMock, ROUTE.generatePost);
    expect(JSON.parse(String(generateInit.body))).toEqual({
      prompt: 'a watercolor cat astronaut',
      ratio,
      resolution,
      rm_label_watermark: true
    });
  });

  it('sends neither ratio nor resolution when size is omitted (upstream default 1:1 @ 1K)', async () => {
    const { fetchMock } = createZaiFetch(defaultRoutes());
    const generate = createBridge(fetchMock);

    await generate({ ...baseRequest, responseFormat: 'url' });

    const [generateInit] = initsFor(fetchMock, ROUTE.generatePost);
    const body = JSON.parse(String(generateInit.body));
    expect(body).toEqual({ prompt: 'a watercolor cat astronaut', rm_label_watermark: true });
    expect(body).not.toHaveProperty('ratio');
    expect(body).not.toHaveProperty('resolution');
  });

  it.each(['1024', 'axb'])('rejects malformed size %s before any fetch', async (size) => {
    const { fetchMock } = createZaiFetch(defaultRoutes());
    const generate = createBridge(fetchMock);

    const error = await generate({ ...baseRequest, size }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.statusCode).toBe(400);
    expect(requestError.code).toBe('invalid_request');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects quality before any fetch, pointing at the guide', async () => {
    const { fetchMock } = createZaiFetch(defaultRoutes());
    const generate = createBridge(fetchMock);

    const error = await generate({ ...baseRequest, quality: 'high' }).catch(
      (caught: unknown) => caught
    );

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toContain('quality');
    expect(requestError.message).toContain('docs/ZAI-WEB-GUIDE.md');
    expect(requestError.statusCode).toBe(400);
    expect(requestError.code).toBe('invalid_request');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([0, 5])('rejects n=%i naming the sequential cap of 4, before any fetch', async (n) => {
    const { fetchMock } = createZaiFetch(defaultRoutes());
    const generate = createBridge(fetchMock);

    const error = await generate({ ...baseRequest, n }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toContain('4');
    expect(requestError.statusCode).toBe(400);
    expect(requestError.code).toBe('invalid_request');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('serves n:2 as exactly two sequential generate POSTs under one mint', async () => {
    const { fetchMock, countOf } = createZaiFetch(defaultRoutes());
    const generate = createBridge(fetchMock);

    const response = await generate({ ...baseRequest, n: 2 });

    expect(countOf(ROUTE.generatePost)).toBe(2);
    expect(countOf(ROUTE.authGet)).toBe(1);
    expect(response.data).toEqual([{ b64_json: IMAGE_B64 }, { b64_json: IMAGE_B64 }]);
  });

  // Envelope + errors ──────────────────────────────────────────────────────

  async function expectB64ThroughProxy(responseFormat?: 'b64_json'): Promise<void> {
    const { fetchMock, countOf } = createZaiFetch(defaultRoutes());
    const generate = createBridge(fetchMock);

    const response = await generate(
      responseFormat ? { ...baseRequest, responseFormat } : { ...baseRequest }
    );

    // Upstream carries no created epoch — synthesized from the injected clock;
    // image_id/size/width/… are all dropped.
    expect(response).toEqual({ created: 1_700_000_000, data: [{ b64_json: IMAGE_B64 }] });
    expect(countOf(ROUTE.proxyDownload)).toBe(1);

    const downloadCall = fetchMock.mock.calls.find((call) =>
      String(call[0]).startsWith('https://image.z.ai/_next/image')
    );
    expect(downloadCall).toBeDefined();
    expect(String(downloadCall?.[0])).toBe(PROXY_IMAGE_URL);
  }

  it('maps the proxy download onto b64_json when responseFormat is b64_json', async () => {
    await expectB64ThroughProxy('b64_json');
  });

  it('defaults to the same server-side b64 download when responseFormat is undefined', async () => {
    await expectB64ThroughProxy();
  });

  it('surfaces an in-band generate failure carried in a 200 envelope', async () => {
    const { fetchMock, countOf } = createZaiFetch(
      defaultRoutes({
        [ROUTE.generatePost]: () => jsonResponse({ code: 500 })
      })
    );
    const generate = createBridge(fetchMock);

    const error = await generate({ ...baseRequest, responseFormat: 'url' }).catch(
      (caught: unknown) => caught
    );

    expect((error as Error).message).toContain('500');
    // Not a 401 — no refresh-retry burned on it.
    expect(countOf(ROUTE.generatePost)).toBe(1);
    expect(countOf(ROUTE.authGet)).toBe(1);
  });

  it('passes a non-OK generate failure through with status and body excerpt', async () => {
    const { fetchMock, countOf } = createZaiFetch(
      defaultRoutes({
        [ROUTE.generatePost]: () =>
          new Response('{"error":"upstream exploded"}', {
            status: 500,
            headers: { 'content-type': 'application/json' }
          })
      })
    );
    const generate = createBridge(fetchMock);

    const error = await generate({ ...baseRequest }).catch((caught: unknown) => caught);

    expect((error as Error).message).toContain('500');
    expect((error as Error).message).toContain('upstream exploded');
    expect(countOf(ROUTE.generatePost)).toBe(1);
    expect(countOf(ROUTE.authGet)).toBe(1);
  });

  it('fails the item when a 200 envelope is missing data.image.image_url', async () => {
    const { fetchMock, countOf } = createZaiFetch(
      defaultRoutes({
        [ROUTE.generatePost]: () =>
          jsonResponse({ code: 200, data: { image: { image_id: '2108775602382180352', status: 'SUCCESS' } } })
      })
    );
    const generate = createBridge(fetchMock);

    const error = await generate({ ...baseRequest, responseFormat: 'url' }).catch(
      (caught: unknown) => caught
    );

    expect((error as Error).message).toContain('data.image.image_url');
    expect(countOf(ROUTE.generatePost)).toBe(1);
  });

  it('keeps the successful first image when a later item fails — never padded', async () => {
    const { fetchMock, countOf } = createZaiFetch(
      defaultRoutes({
        [ROUTE.generatePost]: (_init, nth) =>
          nth === 0 ? jsonResponse(generateSuccessBody()) : jsonResponse({ code: 500 })
      })
    );
    const generate = createBridge(fetchMock);

    const response = await generate({ ...baseRequest, n: 2 });

    expect(response.data).toHaveLength(1);
    expect(response.data[0]).toEqual({ b64_json: IMAGE_B64 });
    expect(countOf(ROUTE.generatePost)).toBe(2);
  });

  it('rejects with the LAST error when every item fails', async () => {
    const { fetchMock, countOf } = createZaiFetch(
      defaultRoutes({
        [ROUTE.generatePost]: (_init, nth) =>
          jsonResponse(nth === 0 ? { code: 500, message: 'boom-one' } : { code: 500, message: 'boom-two' })
      })
    );
    const generate = createBridge(fetchMock);

    const error = await generate({ ...baseRequest, n: 2, responseFormat: 'url' }).catch(
      (caught: unknown) => caught
    );

    expect((error as Error).message).toContain('500');
    expect((error as Error).message).toContain('boom-two');
    expect((error as Error).message).not.toContain('boom-one');
    expect(countOf(ROUTE.generatePost)).toBe(2);
  });

  it('keeps the other image when one proxy download fails in b64 mode', async () => {
    const { fetchMock, countOf } = createZaiFetch(
      defaultRoutes({
        [ROUTE.proxyDownload]: (_init, nth) =>
          nth === 0
            ? new Response(IMAGE_BYTES, { status: 200 })
            : new Response('proxy exploded', { status: 500 })
      })
    );
    const generate = createBridge(fetchMock);

    const response = await generate({ ...baseRequest, n: 2 });

    expect(response.data).toHaveLength(1);
    expect(response.data[0]).toEqual({ b64_json: IMAGE_B64 });
    expect(countOf(ROUTE.generatePost)).toBe(2);
    expect(countOf(ROUTE.proxyDownload)).toBe(2);
  });

  it('rejects with the not-configured message and zero fetches when the token source yields nothing', async () => {
    const fetchMock = vi.fn();
    const generate = createBridge(fetchMock, async () => undefined);

    const error = await generate({ ...baseRequest }).catch((caught: unknown) => caught);

    expect((error as Error).message).toContain('not configured');
    expect((error as Error).message).toContain('ZAI_TOKEN');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
