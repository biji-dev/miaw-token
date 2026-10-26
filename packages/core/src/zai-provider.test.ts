import { afterEach, describe, expect, it, vi } from 'vitest';
import { InvalidRequestError, ProviderCredentialMissingError } from './errors.js';
import {
  ZAI_COGVIEW_IMAGE_SIZES,
  ZAI_GLM_IMAGE_SIZES,
  ZAI_IMAGE_DOWNLOAD_ATTEMPTS,
  ZAI_IMAGE_DOWNLOAD_RETRY_DELAY_MS,
  ZAI_IMAGE_MAX_N,
  ZAI_IMAGE_QUALITY_VALUES,
  ZAI_PROVIDER_ID,
  ZaiProvider,
  createZaiHeaders,
  snapZaiImageSize
} from './zai-provider.js';

// Hermetic tier for the Z.AI PAYG connector (roadmap decision #8): payload
// shape, param mapping/snap tables, quality passthrough + honest 400s,
// URL/b64 dual mode, error-envelope mapping, n-loop semantics — mocked fetch
// only, no live calls, no credential store. The envelope fixture is pinned
// to the live probe of 2026-10-11 (structure verbatim).

// Fixture values stay innocuous — inline real-looking key prefixes trip the
// commit-checker even though every value here is an obvious fake (the nim
// suite's fixture precedent).
const fixtureCredential = {
  provider: 'zai',
  type: 'api-key' as const,
  value: 'test-key'
};

// Live happy-path envelope (pinned 2026-10-11): `created` is an epoch NUMBER,
// data[] carries exactly one PUBLIC mfile.z.ai URL, id/request_id ride along
// as identical strings (the adapter ignores both).
const okBody = (url: string, created = 1791685342) => ({
  created,
  data: [{ url }],
  id: '20261011102222f19b9cb3bb3145c1',
  request_id: '20261011102222f19b9cb3bb3145c1'
});
const okResponse = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const imageUrl =
  'https://mfile.z.ai/1791685431161-c85dc1931a584953b09bbccd6c530530.png?ufileattname=x_watermark.png';
const imageBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]); // fake JPEG magic
// The LYING content-type is deliberate (live-pinned: the bytes are ALWAYS
// JPEG behind .png URLs and image/png headers) — the adapter must not care.
const imageResponse = () =>
  new Response(imageBytes, { status: 200, headers: { 'content-type': 'image/png' } });

describe('ZaiProvider imageGeneration', () => {
  afterEach(() => {
    vi.resetAllMocks();
  });

  const baseImageRequest = {
    model: 'zai/glm-image',
    providerModel: 'glm-image',
    credential: fixtureCredential,
    prompt: 'a red cube on white background'
  };

  const generationUrl = 'https://zai.test/api/paas/v4/images/generations';

  it('posts the strict body to the overridden baseUrl with bearer auth — never n or response_format', async () => {
    const fetchSpy = vi.fn(async () => okResponse(okBody(imageUrl)));
    const provider = new ZaiProvider({
      fetch: fetchSpy,
      now: () => 1_700_000_000_000,
      baseUrl: 'https://zai.test'
    });

    await provider.imageGeneration({ ...baseImageRequest, responseFormat: 'url' });

    // The override proves images route through the configured base URL.
    expect(fetchSpy.mock.calls[0][0]).toBe(generationUrl);
    expect(fetchSpy).toHaveBeenCalledWith(
      generationUrl,
      expect.objectContaining({
        method: 'POST',
        headers: { authorization: 'Bearer test-key', 'content-type': 'application/json' }
      })
    );
    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    // n/size/quality omitted → exactly this shape. Upstream silently IGNORES
    // n and response_format (live-pinned: n:2 → one image, response_format
    // b64_json → URL anyway) — the adapter never forwards either.
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'glm-image',
      prompt: 'a red cube on white background'
    });
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body).not.toHaveProperty('n');
    expect(body).not.toHaveProperty('response_format');
  });

  it('defaults to b64_json and downloads the public mfile url with a plain unauthenticated fetch', async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(okResponse(okBody(imageUrl)))
      .mockResolvedValueOnce(imageResponse());
    const provider = new ZaiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    const response = await provider.imageGeneration(baseImageRequest);

    // Generation POST, then the URL download — exactly two calls.
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(fetchSpy.mock.calls[1][0]).toBe(imageUrl);
    // The download carries NO headers/auth — the mfile URL is public
    // (live-pinned: bare fetch → 200).
    const downloadInit = fetchSpy.mock.calls[1][1];
    const downloadHeaders = (downloadInit?.headers ?? {}) as Record<string, string>;
    expect(downloadHeaders.authorization).toBeUndefined();
    // Upstream `created` is an epoch number — passed through, not clocked.
    expect(response).toEqual({
      created: 1791685342,
      data: [{ b64_json: Buffer.from(imageBytes).toString('base64') }]
    });
  });

  it('honors response_format url — single fetch, the mfile url passes through verbatim, no download', async () => {
    const fetchSpy = vi.fn(async () => okResponse(okBody(imageUrl)));
    const provider = new ZaiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    const response = await provider.imageGeneration({ ...baseImageRequest, responseFormat: 'url' });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(response).toEqual({ created: 1791685342, data: [{ url: imageUrl }] });
  });

  it.each([
    { label: 'absent', body: { data: [{ url: imageUrl }], id: 'fixture-id', request_id: 'fixture-id' } },
    {
      label: 'non-numeric',
      body: { created: '2026-10-11T10:22:22Z', data: [{ url: imageUrl }] }
    }
  ])('falls back to the injected clock when created is $label', async ({ body }) => {
    const fetchSpy = vi.fn(async () => okResponse(body));
    const provider = new ZaiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    const response = await provider.imageGeneration({ ...baseImageRequest, responseFormat: 'url' });

    // The OpenAI shape wants epoch seconds — synthesized from the clock.
    expect(response.created).toBe(1_700_000_000);
    expect(response.data).toEqual([{ url: imageUrl }]);
  });

  it.each([{ quality: 'hd' }, { quality: 'standard' }])(
    'forwards quality "$quality" verbatim on glm-image — the first real gateway quality',
    async ({ quality }) => {
      const fetchSpy = vi.fn(async () => okResponse(okBody(imageUrl)));
      const provider = new ZaiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

      await provider.imageGeneration({ ...baseImageRequest, quality, responseFormat: 'url' });

      const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
      expect(JSON.parse(String(init.body)).quality).toBe(quality);
    }
  );

  it('rejects a bogus quality before any fetch, naming both accepted values', async () => {
    const fetchSpy = vi.fn();
    const provider = new ZaiProvider({ fetch: fetchSpy });

    const error = await provider
      .imageGeneration({ ...baseImageRequest, quality: 'ultra' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toBe(
      'Invalid quality "ultra" for Z.AI image generation — glm-image accepts exactly ' +
        '"hd" and "standard" (anything else 400s upstream with code 1214); omit it for the upstream ' +
        'default — see docs/ZAI-API-GUIDE.md.'
    );
    expect(requestError.statusCode).toBe(400);
    expect(requestError.code).toBe('invalid_request');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects quality on cogview before any fetch — upstream silently accepts, the adapter is the honest layer', async () => {
    const fetchSpy = vi.fn();
    const provider = new ZaiProvider({ fetch: fetchSpy });

    const error = await provider
      .imageGeneration({ ...baseImageRequest, providerModel: 'cogview-4-250304', quality: 'hd' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toBe(
      'Invalid quality "hd" for cogview-4-250304 — cogview-4 has no quality knob ' +
        '(the upstream silently accepts any value — live-pinned — so this connector rejects it honestly); ' +
        'only glm-image takes quality — see docs/ZAI-API-GUIDE.md.'
    );
    expect(requestError.statusCode).toBe(400);
    expect(requestError.code).toBe('invalid_request');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each([
    { size: '1280x1280', snapped: '1280x1280' }, // exact preset
    { size: '1024x1024', snapped: '1280x1280' },
    { size: '1920x1080', snapped: '1728x960' },
    { size: '1080x1920', snapped: '960x1728' },
    { size: '1500x1000', snapped: '1568x1056' },
    { size: '800x1200', snapped: '1056x1568' }
  ])('snaps glm-image size $size to preset $snapped', async ({ size, snapped }) => {
    const fetchSpy = vi.fn(async () => okResponse(okBody(imageUrl)));
    const provider = new ZaiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    await provider.imageGeneration({ ...baseImageRequest, size, responseFormat: 'url' });

    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).size).toBe(snapped);
  });

  it.each([
    { size: '1024x1024', snapped: '1024x1024' }, // exact preset
    { size: '1000x1000', snapped: '1024x1024' },
    // 1.778 is nearer 1.75 (1344x768) than 2.0 (1440x720) in log space.
    { size: '1920x1080', snapped: '1344x768' },
    // 0.556 is nearer 0.571 (768x1344) than 0.5 (720x1440) in log space.
    { size: '1080x1920', snapped: '768x1344' },
    { size: '720x1280', snapped: '768x1344' }
  ])('snaps cogview-4-250304 size $size to preset $snapped', async ({ size, snapped }) => {
    const fetchSpy = vi.fn(async () => okResponse(okBody(imageUrl)));
    const provider = new ZaiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    await provider.imageGeneration({
      ...baseImageRequest,
      providerModel: 'cogview-4-250304',
      size,
      responseFormat: 'url'
    });

    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).size).toBe(snapped);
  });

  it('omits the size key entirely when size is absent — upstream defaults apply per model', async () => {
    const fetchSpy = vi.fn(async () => okResponse(okBody(imageUrl)));
    const provider = new ZaiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    await provider.imageGeneration({ ...baseImageRequest, responseFormat: 'url' });

    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    // Upstream defaults 1280x1280 glm / 1024x1024 cogview — the omission is
    // the contract, not a forwarded default.
    expect(JSON.parse(String(init.body))).not.toHaveProperty('size');
  });

  it.each(['big', '0x1024'])('rejects malformed size %s before any fetch', async (size) => {
    const fetchSpy = vi.fn();
    const provider = new ZaiProvider({ fetch: fetchSpy });

    const error = await provider
      .imageGeneration({ ...baseImageRequest, size })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toBe(
      `Invalid size "${size}" for Z.AI image generation — expected "WxH" (e.g. "1024x1024"); ` +
        "every size snaps log-space to the nearest preset in the model's table — glm-image's 7-value " +
        "preset set or cogview-4-250304's 7-value set — see docs/ZAI-API-GUIDE.md."
    );
    expect(requestError.statusCode).toBe(400);
    expect(requestError.code).toBe('invalid_request');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects output_format png before any fetch — the bytes are ALWAYS JPEG; output_format jpeg passes', async () => {
    const fetchSpy = vi.fn();
    const provider = new ZaiProvider({ fetch: fetchSpy });

    const error = await provider
      .imageGeneration({ ...baseImageRequest, outputFormat: 'png' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toBe(
      'Invalid output_format "png" for Z.AI image generation — the images API exposes ' +
        'no output_format parameter and the bytes are ALWAYS JPEG (live-pinned: every model/size returns ' +
        'JPEG behind a .png-looking URL with content-type image/png) — see docs/ZAI-API-GUIDE.md.'
    );
    expect(requestError.statusCode).toBe(400);
    expect(requestError.code).toBe('invalid_request');
    expect(fetchSpy).not.toHaveBeenCalled();

    // 'jpeg' is the one accepted value — the call succeeds (bytes are JPEG
    // regardless of the png-looking URL, so there is nothing to re-encode).
    const okSpy = vi.fn(async () => okResponse(okBody(imageUrl)));
    const okProvider = new ZaiProvider({ fetch: okSpy, now: () => 1_700_000_000_000 });

    const response = await okProvider.imageGeneration({
      ...baseImageRequest,
      outputFormat: 'jpeg',
      responseFormat: 'url'
    });

    expect(response.data).toEqual([{ url: imageUrl }]);
  });

  it('issues exactly one generation call for n 1 and for n omitted', async () => {
    const singleSpy = vi.fn(async () => okResponse(okBody(imageUrl)));
    const singleProvider = new ZaiProvider({ fetch: singleSpy, now: () => 1_700_000_000_000 });

    const single = await singleProvider.imageGeneration({
      ...baseImageRequest,
      n: 1,
      responseFormat: 'url'
    });

    expect(singleSpy).toHaveBeenCalledTimes(1);
    expect(single.data).toEqual([{ url: imageUrl }]);

    const omittedSpy = vi.fn(async () => okResponse(okBody(imageUrl)));
    const omittedProvider = new ZaiProvider({ fetch: omittedSpy, now: () => 1_700_000_000_000 });

    const omitted = await omittedProvider.imageGeneration({
      ...baseImageRequest,
      responseFormat: 'url'
    });

    expect(omittedSpy).toHaveBeenCalledTimes(1);
    expect(omitted.data).toEqual([{ url: imageUrl }]);
  });

  it('serves n 2 with two sequential calls carrying identical bodies', async () => {
    const fetchSpy = vi.fn(async () => okResponse(okBody(imageUrl)));
    const provider = new ZaiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    const response = await provider.imageGeneration({
      ...baseImageRequest,
      n: 2,
      responseFormat: 'url'
    });

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    const [, firstInit] = fetchSpy.mock.calls[0] as [string, RequestInit];
    const [, secondInit] = fetchSpy.mock.calls[1] as [string, RequestInit];
    // The strict body is constant across the loop — each call buys one image.
    expect(JSON.parse(String(secondInit.body))).toEqual(JSON.parse(String(firstInit.body)));
    expect(response.data).toEqual([{ url: imageUrl }, { url: imageUrl }]);
  });

  it.each([5, 0, 1.5])(
    'rejects n %s before any fetch — upstream ignores n, sequential calls capped at 4',
    async (n) => {
      const fetchSpy = vi.fn();
      const provider = new ZaiProvider({ fetch: fetchSpy });

      const error = await provider
        .imageGeneration({ ...baseImageRequest, n })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(InvalidRequestError);
      const requestError = error as InvalidRequestError;
      expect(requestError.message).toBe(
        `Invalid n ${n} for Z.AI image generation — upstream IGNORES n entirely (live: n:2 → one ` +
          'image, n:0 → one BILLED image); n is served by sequential calls capped at 4, ~8–90s each — ' +
          'see docs/ZAI-API-GUIDE.md.'
      );
      expect(requestError.statusCode).toBe(400);
      expect(requestError.code).toBe('invalid_request');
      expect(fetchSpy).not.toHaveBeenCalled();
    }
  );

  it('keeps the first success when a later n-loop call fails — never padded', async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(okResponse(okBody(imageUrl)))
      .mockResolvedValueOnce(imageResponse())
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: { code: '1113', message: 'Insufficient balance or no resource package. Please recharge.' }
          }),
          { status: 429 }
        )
      );
    const provider = new ZaiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    const response = await provider.imageGeneration({ ...baseImageRequest, n: 2 });

    // Partial-result contract: the paid first image is kept, data is NEVER
    // padded to n — and `created` is call 1's epoch passthrough.
    expect(fetchSpy).toHaveBeenCalledTimes(3); // generation, download, generation
    expect(response.data).toEqual([{ b64_json: Buffer.from(imageBytes).toString('base64') }]);
    expect(response.created).toBe(1791685342);
  });

  it('throws the recorded upstream error when every n-loop call fails — the LAST one wins', async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { code: '500', message: 'boom one' } }), { status: 500 })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { code: '500', message: 'boom two' } }), { status: 500 })
      );
    const provider = new ZaiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    const error = await provider
      .imageGeneration({ ...baseImageRequest, n: 2 })
      .catch((caught: unknown) => caught);

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect((error as Error).message).toBe('Zai image generation failed (500): boom two');
  });

  it.each([
    { status: 401, envelope: { error: { code: '401', message: 'token expired or incorrect' } } },
    {
      status: 400,
      envelope: { error: { code: '1211', message: 'Unknown Model, please check the model code.' } }
    },
    {
      status: 400,
      envelope: { error: { code: '1214', message: 'The current quality value is not supported' } }
    },
    {
      status: 429,
      envelope: {
        error: { code: '1113', message: 'Insufficient balance or no resource package. Please recharge.' }
      }
    }
  ])('surfaces the $status error envelope with the message verbatim', async ({ status, envelope }) => {
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify(envelope), { status }));
    const provider = new ZaiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    const error = await provider
      .imageGeneration({ ...baseImageRequest, responseFormat: 'url' })
      .catch((caught: unknown) => caught);

    // One envelope shape across ALL tiers — the string `code` never surfaces
    // separately, only status + human message.
    expect((error as Error).message).toBe(
      `Zai image generation failed (${status}): ${envelope.error.message}`
    );
    // 401's code coincides with the status; the other codes must not appear.
    if (status !== 401) {
      expect((error as Error).message).not.toContain(String(envelope.error.code));
    }
  });

  it('falls back to the raw-text slice for a non-JSON error body', async () => {
    const fetchSpy = vi.fn(async () => new Response('upstream exploded', { status: 500 }));
    const provider = new ZaiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    const error = await provider.imageGeneration(baseImageRequest).catch((caught: unknown) => caught);

    expect((error as Error).message).toBe('Zai image generation failed (500): upstream exploded');
  });

  it('names the surface and the undici cause when the fetch itself rejects', async () => {
    // node's fetch surfaces a bare "fetch failed" with the real reason (e.g.
    // HeadersTimeoutError) on error.cause — unwrap the cause and name the
    // surface instead of surfacing it raw.
    const fetchSpy = vi.fn(async () => {
      throw new Error('fetch failed', { cause: new Error('HeadersTimeoutError') });
    });
    const provider = new ZaiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    const error = await provider.imageGeneration(baseImageRequest).catch((caught: unknown) => caught);

    expect((error as Error).message).toBe(
      'Zai image generation request failed: fetch failed (HeadersTimeoutError)'
    );
  });

  it('surfaces a failed mfile download with status and body — the recorded error throws at n 1', async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(okResponse(okBody(imageUrl)))
      .mockResolvedValueOnce(new Response('denied by origin', { status: 403 }));
    const provider = new ZaiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    const error = await provider.imageGeneration(baseImageRequest).catch((caught: unknown) => caught);

    expect((error as Error).message).toBe('Zai image download failed (403): denied by origin');
  });

  it('retries a t+0 propagation 404 on the mfile download until the bytes land — then yields the image', async () => {
    // LIVE-FOUND 2026-10-11: mfile.z.ai is eventually consistent — the URL is
    // issued before the bytes reach the store, so an immediate download 404s
    // {"RetCode":-148654,"ErrMsg":"file not exist"} and settles by ~4s
    // (t+0 404 / t+4 200, live-measured). The b64 lane retries that 404 on a
    // short backoff instead of failing the request.
    const notYet = () =>
      new Response('{"RetCode":-148654, "ErrMsg":"file not exist"}', {
        status: 404,
        headers: { 'content-type': 'application/json' }
      });
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(okResponse(okBody(imageUrl)))
      .mockResolvedValueOnce(notYet())
      .mockResolvedValueOnce(notYet())
      .mockResolvedValueOnce(imageResponse());
    const provider = new ZaiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    vi.useFakeTimers();
    try {
      const pending = provider.imageGeneration(baseImageRequest);
      // Advance through both 1.5s backoff waits while flushing the fetch
      // microtasks between them.
      const response = await vi.advanceTimersByTimeAsync(
        ZAI_IMAGE_DOWNLOAD_ATTEMPTS * ZAI_IMAGE_DOWNLOAD_RETRY_DELAY_MS
      ).then(() => pending);

      expect(fetchSpy).toHaveBeenCalledTimes(4); // generation + three download attempts
      expect(response).toEqual({
        created: 1791685342,
        data: [{ b64_json: Buffer.from(imageBytes).toString('base64') }]
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('treats the 404 as a failure only after the retry budget is spent, then names it', async () => {
    const notYet = () => new Response('{"RetCode":-148654, "ErrMsg":"file not exist"}', { status: 404 });
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(okResponse(okBody(imageUrl)))
      .mockResolvedValue(notYet());
    const provider = new ZaiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    vi.useFakeTimers();
    try {
      const pending = provider.imageGeneration(baseImageRequest);
      // Handlers attach SYNCHRONOUSLY: the rejection fires during the timer
      // advancement below, and a promise rejected before its catch chain is
      // attached registers as an unhandled rejection even though it is
      // handled a tick later.
      const settled = pending.then(
        (value) => ({ threw: false as const, value }),
        (error: unknown) => ({ threw: true as const, error })
      );
      await vi.advanceTimersByTimeAsync(
        ZAI_IMAGE_DOWNLOAD_ATTEMPTS * ZAI_IMAGE_DOWNLOAD_RETRY_DELAY_MS
      );
      const outcome = await settled;

      // Generation + exactly ZAI_IMAGE_DOWNLOAD_ATTEMPTS download tries.
      expect(fetchSpy).toHaveBeenCalledTimes(1 + ZAI_IMAGE_DOWNLOAD_ATTEMPTS);
      expect(outcome.threw).toBe(true);
      expect((outcome.error as Error).message).toBe(
        'Zai image download failed (404): {"RetCode":-148654, "ErrMsg":"file not exist"}'
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects a 200 with an empty data array, citing the JSON slice', async () => {
    const emptyBody = { created: 1, data: [] };
    const fetchSpy = vi.fn(async () => okResponse(emptyBody));
    const provider = new ZaiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    const error = await provider.imageGeneration(baseImageRequest).catch((caught: unknown) => caught);

    expect((error as Error).message).toBe(
      `Zai image generation returned no image: ${JSON.stringify(emptyBody)}`
    );
  });

  it('tolerates a content_filter field on the envelope — the image still yields', async () => {
    // Docs: the field MAY appear — tolerated, never surfaced.
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) =>
      String(input).includes('/images/generations')
        ? okResponse({ ...okBody(imageUrl), content_filter: [{ level: 2 }] })
        : imageResponse()
    );
    const provider = new ZaiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    const response = await provider.imageGeneration(baseImageRequest);

    expect(response).toEqual({
      created: 1791685342,
      data: [{ b64_json: Buffer.from(imageBytes).toString('base64') }]
    });
  });

  it('throws the missing-credential error before any fetch for image generation', async () => {
    const fetchSpy = vi.fn();
    const provider = new ZaiProvider({ fetch: fetchSpy });

    const error = await provider
      .imageGeneration({ ...baseImageRequest, credential: undefined })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProviderCredentialMissingError);
    expect((error as Error).message).toContain('ZAI_API_KEY');
    expect((error as Error).message).toContain('Z.AI console');
    // NOT the coding-plan key — the PAYG/console distinction is load-bearing.
    expect((error as Error).message).toContain('ZAI_SUBSCRIPTION_API_KEY');
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('snapZaiImageSize', () => {
  it.each([...ZAI_GLM_IMAGE_SIZES])('glm table passes exact preset %s through untouched', (preset) => {
    const [width, height] = preset.split('x').map(Number);
    expect(snapZaiImageSize(width, height, ZAI_GLM_IMAGE_SIZES)).toBe(preset);
  });

  it.each([...ZAI_COGVIEW_IMAGE_SIZES])(
    'cogview table passes exact preset %s through untouched',
    (preset) => {
      const [width, height] = preset.split('x').map(Number);
      expect(snapZaiImageSize(width, height, ZAI_COGVIEW_IMAGE_SIZES)).toBe(preset);
    }
  );

  it.each([
    // 1:1 snaps to the square preset on the glm table.
    { width: 2048, height: 2048, table: ZAI_GLM_IMAGE_SIZES, expected: '1280x1280' },
    // Landscape/portrait pair beyond the imageGeneration snap set — 5:4
    // (ln ≈ 0.2231) is nearest 1472x1088 (ln(23/17) ≈ 0.3023).
    { width: 1280, height: 1024, table: ZAI_GLM_IMAGE_SIZES, expected: '1472x1088' },
    { width: 1024, height: 1280, table: ZAI_GLM_IMAGE_SIZES, expected: '1088x1472' },
    // 4:3 lands EXACTLY on 1152x864 (distance 0 in log space); its mirror.
    { width: 1600, height: 1200, table: ZAI_COGVIEW_IMAGE_SIZES, expected: '1152x864' },
    { width: 1200, height: 1600, table: ZAI_COGVIEW_IMAGE_SIZES, expected: '864x1152' }
  ])('snaps $width x $height over the model table to $expected', ({ width, height, table, expected }) => {
    expect(snapZaiImageSize(width, height, table)).toBe(expected);
  });

  it('resolves an exactly equidistant tie to the LATER entry — the ascending <= scan', () => {
    // Constructed equidistant case from real cogview-table entries: the
    // mirror pair 1440x720 (ratio exactly 2) and 720x1440 (ratio exactly
    // 1/2) against a ratio-1 input — ln 2 and -ln(1/2) are bitwise-equal
    // doubles, so BOTH distances are identical and the ascending scan's <=
    // keeps the LATER entry. Reversing the list flips the winner, proving
    // position (not identity) decides. Inside a FULL table no integer input
    // decides a tie: the 1:1 preset dominates every ratio-1 input at
    // distance 0, and every non-mirror pair's ratio product carries an odd
    // prime exponent, so (w/h)² = a·b has no integer solution.
    expect(snapZaiImageSize(1000, 1000, ['1440x720', '720x1440'])).toBe('720x1440');
    expect(snapZaiImageSize(1000, 1000, ['720x1440', '1440x720'])).toBe('1440x720');
  });
});

describe('zai provider exports', () => {
  it('exports the zai provider id, bearer header helper, and catalog statics', () => {
    expect(ZAI_PROVIDER_ID).toBe('zai');
    // Bearer carries the PAYG open-platform key — the console key, not the
    // coding-plan or sidecar credential.
    expect(createZaiHeaders({ type: 'api-key', value: 'k' } as never)).toEqual({
      authorization: 'Bearer k',
      'content-type': 'application/json'
    });
    expect(ZAI_IMAGE_MAX_N).toBe(4);
    // Both preset tables, verbatim — 7 entries each.
    expect([...ZAI_GLM_IMAGE_SIZES]).toEqual([
      '1280x1280', '1568x1056', '1056x1568', '1472x1088', '1088x1472', '1728x960', '960x1728'
    ]);
    expect([...ZAI_COGVIEW_IMAGE_SIZES]).toEqual([
      '1024x1024', '768x1344', '864x1152', '1344x768', '1152x864', '1440x720', '720x1440'
    ]);
    expect([...ZAI_IMAGE_QUALITY_VALUES]).toEqual(['hd', 'standard']);
  });
});

describe('ZaiProvider speechTranscription (audio Phase 2, spec #9)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // Live envelope shape (probe 2026-10-27): already OpenAI-shaped with Z.AI's
  // own usage block — no words/segments.
  const ASR_ENVELOPE = {
    created: 1793053602,
    id: '20261027062642667234c57ab7435d',
    request_id: '20261027062642667234c57ab7435d',
    text: 'The quick brown fox jumps over the lazy dog.',
    usage: {
      completion_tokens: 13,
      prompt_tokens: 104,
      prompt_tokens_details: { cached_tokens: 0 },
      total_tokens: 117
    }
  };

  it('posts multipart {model, stream:false, file} and passes the OpenAI-shaped envelope through on json', async () => {
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify(ASR_ENVELOPE), { status: 200, headers: { 'content-type': 'application/json' } })
    );
    const provider = new ZaiProvider({ fetch: fetchMock });

    const response = await provider.speechTranscription({
      model: 'zai/glm-asr-2512',
      providerModel: 'glm-asr-2512',
      credential: fixtureCredential,
      file: { data: new Uint8Array([0x49, 0x44, 0x33]), filename: 'clip.mp3', contentType: 'audio/mpeg' },
      responseFormat: 'json'
    });

    expect(response).toEqual(ASR_ENVELOPE);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.z.ai/api/paas/v4/audio/transcriptions');
    expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${fixtureCredential.value}`);
    const form = init.body as FormData;
    expect(form.get('model')).toBe('glm-asr-2512');
    // stream is always sent false — the true shape is SSE (non-goal).
    expect(form.get('stream')).toBe('false');
    const file = form.get('file') as File;
    expect(file.name).toBe('clip.mp3');
    expect(file.type).toBe('audio/mpeg');
  });

  it('serves text as {text} alone', async () => {
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify(ASR_ENVELOPE), { status: 200, headers: { 'content-type': 'application/json' } })
    );
    const provider = new ZaiProvider({ fetch: fetchMock });

    const response = await provider.speechTranscription({
      model: 'zai/glm-asr-2512',
      providerModel: 'glm-asr-2512',
      credential: fixtureCredential,
      file: { data: new Uint8Array([1]), filename: 'clip.mp3', contentType: 'audio/mpeg' },
      responseFormat: 'text'
    });

    expect(response).toEqual({ text: ASR_ENVELOPE.text });
  });

  it('honest-400s srt/vtt (no timestamps) and the language/prompt/temperature knobs', async () => {
    const fetchMock = vi.fn();
    const provider = new ZaiProvider({ fetch: fetchMock });

    const cases: Array<Parameters<ZaiProvider['speechTranscription']>[0]> = [
      {
        model: 'zai/glm-asr-2512',
        providerModel: 'glm-asr-2512',
        credential: fixtureCredential,
        file: { data: new Uint8Array([1]), filename: 'clip.mp3', contentType: 'audio/mpeg' },
        responseFormat: 'srt'
      },
      {
        model: 'zai/glm-asr-2512',
        providerModel: 'glm-asr-2512',
        credential: fixtureCredential,
        file: { data: new Uint8Array([1]), filename: 'clip.mp3', contentType: 'audio/mpeg' },
        language: 'zh'
      },
      {
        model: 'zai/glm-asr-2512',
        providerModel: 'glm-asr-2512',
        credential: fixtureCredential,
        file: { data: new Uint8Array([1]), filename: 'clip.mp3', contentType: 'audio/mpeg' },
        temperature: 0.2
      }
    ];
    for (const request of cases) {
      const error = await provider.speechTranscription(request).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(InvalidRequestError);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('surfaces the shared error envelope verbatim (balance gate, bogus model)', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ error: { code: '1211', message: 'Model not found' } }),
          { status: 400, headers: { 'content-type': 'application/json' } }
        )
    );
    const provider = new ZaiProvider({ fetch: fetchMock });

    const error = await provider
      .speechTranscription({
        model: 'zai/glm-asr-0000',
        providerModel: 'glm-asr-0000',
        credential: fixtureCredential,
        file: { data: new Uint8Array([1]), filename: 'clip.mp3', contentType: 'audio/mpeg' }
      })
      .catch((caught: unknown) => caught);

    expect((error as Error).message).toContain('Zai transcription failed (400)');
    expect((error as Error).message).toContain('Model not found');
  });

  it('throws the missing-credential error before any fetch for ASR', async () => {
    const fetchMock = vi.fn();
    const provider = new ZaiProvider({ fetch: fetchMock });

    const error = await provider
      .speechTranscription({
        model: 'zai/glm-asr-2512',
        providerModel: 'glm-asr-2512',
        file: { data: new Uint8Array([1]), filename: 'clip.mp3', contentType: 'audio/mpeg' }
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProviderCredentialMissingError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
