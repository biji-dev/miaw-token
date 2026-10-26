import { afterEach, describe, expect, it, vi } from 'vitest';
import { InvalidRequestError, ProviderCredentialMissingError } from './errors.js';
import {
  GEMINI_CURATED_IMAGE_MODELS,
  GEMINI_DEFAULT_BASE_URL,
  GEMINI_IMAGE_ASPECT_RATIOS,
  GEMINI_PROVIDER_ID,
  GeminiProvider,
  createGeminiHeaders,
  snapGeminiImageAspectRatio
} from './gemini-provider.js';

// Hermetic tier for the Gemini direct connector (roadmap decision #8):
// payload shape, param mapping/snap tables, envelope parsing, honest-400
// gates, error-envelope mapping, n-loop semantics — mocked fetch only, no
// live calls, no credential store. The interactions envelope fixture is
// pinned to the live probe of 2026-10-11 (structure verbatim, base64
// shortened).

// Fixture values stay innocuous — inline real-looking key prefixes trip the
// commit-checker even though every value here is an obvious fake (the nim
// suite's fixture precedent).
const fixtureCredential = {
  provider: 'gemini',
  type: 'api-key' as const,
  value: 'test-key'
};

type FixtureContentBlock = { type: string; data?: string; mime_type?: string; text?: string };

const imageBlock = (b64: string): FixtureContentBlock => ({
  type: 'image',
  data: b64,
  mime_type: 'image/jpeg'
});

const textBlock = (text: string): FixtureContentBlock => ({ type: 'text', text });

// Live interactions envelope (pinned 2026-10-11): MULTIPLE steps — thought
// (signature-only), model_output (text), thought, model_output (image). The
// fixture pairs one thought + one model_output per content entry. Signature
// strings are huge live; a short dummy is fine (the provider never reads
// them).
const interaction = (contents: FixtureContentBlock[][]) => ({
  id: 'v1_ChdCWWpLYXJuU0pQZXpqdU1QX0xPb3VBNBIXQllqS2FyblNKUGV6anVNUF9MT291QTQ',
  object: 'interaction',
  created: '2026-10-10T18:46:39Z',
  updated: '2026-10-10T18:46:39Z',
  status: 'completed',
  service_tier: 'standard',
  model: 'gemini-nano-banana-2.1',
  usage: { total_tokens: 1628, total_thought_tokens: 284 },
  steps: contents.flatMap((content, i) => [
    { type: 'thought', signature: `sig-${i}` },
    { type: 'model_output', content }
  ])
});

const okResponse = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

const fixtureB64 = Buffer.from('fixture-jpeg-bytes').toString('base64');
const fixtureB64Alt = Buffer.from('fixture-jpeg-bytes-two').toString('base64');

describe('GeminiProvider imageGeneration', () => {
  afterEach(() => {
    vi.resetAllMocks();
  });

  const baseImageRequest = {
    model: 'gemini/gemini-nano-banana-2.1',
    providerModel: 'gemini-nano-banana-2.1',
    credential: fixtureCredential,
    prompt: 'a red cube on white background'
  };

  it('posts the strict interactions body to the overridden baseUrl with the x-goog-api-key header — never Bearer', async () => {
    const fetchSpy = vi.fn(async () => okResponse(interaction([[imageBlock(fixtureB64)]])));
    const provider = new GeminiProvider({
      fetch: fetchSpy,
      now: () => 1_700_000_000_000,
      baseUrl: 'https://gemini.test'
    });

    await provider.imageGeneration(baseImageRequest);

    // The override proves images route through the configured base URL.
    expect(fetchSpy.mock.calls[0][0]).toBe('https://gemini.test/v1beta/interactions');
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://gemini.test/v1beta/interactions',
      expect.objectContaining({
        method: 'POST',
        headers: { 'x-goog-api-key': 'test-key', 'content-type': 'application/json' }
      })
    );
    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(init.headers as Record<string, string>).not.toHaveProperty('authorization');
    // Strict-schema upstream (any unknown field → 400 "Unknown parameter"):
    // n omitted + size omitted — exactly this shape, no extra keys.
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'gemini-nano-banana-2.1',
      input: [{ type: 'text', text: 'a red cube on white background' }],
      response_format: { type: 'image', mime_type: 'image/jpeg' }
    });
  });

  it('parses the live interactions envelope: the image rides the second model_output step, created synthesized', async () => {
    // Live shape: thought → text-only output, thought → image output.
    const fetchSpy = vi.fn(async () =>
      okResponse(interaction([[textBlock('Here is a red cube:')], [imageBlock(fixtureB64)]]))
    );
    const provider = new GeminiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    const response = await provider.imageGeneration(baseImageRequest);

    // Upstream `created` is an ISO string — the OpenAI shape wants epoch
    // seconds, synthesized from the injected clock.
    expect(response).toEqual({ created: 1_700_000_000, data: [{ b64_json: fixtureB64 }] });
  });

  it('collects every image block across steps, skipping interleaved text', async () => {
    const fetchSpy = vi.fn(async () =>
      okResponse(
        interaction([
          [imageBlock(fixtureB64)],
          [textBlock('interleaved caption'), imageBlock(fixtureB64Alt)]
        ])
      )
    );
    const provider = new GeminiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    const response = await provider.imageGeneration(baseImageRequest);

    expect(response.data).toEqual([{ b64_json: fixtureB64 }, { b64_json: fixtureB64Alt }]);
  });

  it.each([
    { size: '1024x1024', aspect_ratio: '1:1', image_size: '1K' },
    { size: '1376x768', aspect_ratio: '16:9', image_size: '1K' },
    { size: '2752x1536', aspect_ratio: '16:9', image_size: '2K' },
    { size: '5504x3072', aspect_ratio: '16:9', image_size: '4K' },
    { size: '768x1376', aspect_ratio: '9:16', image_size: '1K' },
    { size: '1584x672', aspect_ratio: '21:9', image_size: '1K' },
    { size: '640x960', aspect_ratio: '2:3', image_size: '1K' },
    { size: '2000x500', aspect_ratio: '4:1', image_size: '1K' },
    // The tier comes from the long edge alone (≥4096 → 4K, ≥2048 → 2K, else
    // 1K) — long edge 2000 → 1K, mirroring the 2000x500 row above.
    { size: '500x2000', aspect_ratio: '1:4', image_size: '1K' },
    // Long edge 4000 sits under the 4096 4K threshold → 2K.
    { size: '4000x4000', aspect_ratio: '1:1', image_size: '2K' }
  ])(
    'translates size $size to aspect_ratio $aspect_ratio and image_size $image_size',
    async ({ size, aspect_ratio, image_size }) => {
      const fetchSpy = vi.fn(async () => okResponse(interaction([[imageBlock(fixtureB64)]])));
      const provider = new GeminiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

      await provider.imageGeneration({ ...baseImageRequest, size });

      const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
      expect(JSON.parse(String(init.body)).response_format).toEqual({
        type: 'image',
        mime_type: 'image/jpeg',
        aspect_ratio,
        image_size
      });
    }
  );

  it('always requests image/jpeg explicitly — mime_type present even with size omitted', async () => {
    const fetchSpy = vi.fn(async () => okResponse(interaction([[imageBlock(fixtureB64)]])));
    const provider = new GeminiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    await provider.imageGeneration(baseImageRequest);

    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).response_format.mime_type).toBe('image/jpeg');
  });

  it.each(['big', '0x1024'])('rejects malformed size %s before any fetch', async (size) => {
    const fetchSpy = vi.fn();
    const provider = new GeminiProvider({ fetch: fetchSpy });

    const error = await provider
      .imageGeneration({ ...baseImageRequest, size })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toBe(
      `Invalid size "${size}" for Gemini image generation — expected "WxH" (e.g. "1024x1024"); ` +
        'the aspect snaps log-space over the 14-value ratio set and the size tier comes from the long edge ' +
        '(≥4096 → "4K", ≥2048 → "2K", else "1K") — see docs/GEMINI-GUIDE.md.'
    );
    expect(requestError.statusCode).toBe(400);
    expect(requestError.code).toBe('invalid_request');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects quality before any fetch — the Interactions API exposes no quality knob', async () => {
    const fetchSpy = vi.fn();
    const provider = new GeminiProvider({ fetch: fetchSpy });

    const error = await provider
      .imageGeneration({ ...baseImageRequest, quality: 'hd' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toBe(
      'Gemini image generation does not support the "quality" parameter — the Interactions API exposes ' +
        'no quality knob (thinking_level is a provider constant, billed by default per the roadmap pin). ' +
        'Express size as "WxH" — the aspect snaps log-space over the 14-value ratio set and the size tier ' +
        'comes from the long edge (1K/2K/4K) — see docs/GEMINI-GUIDE.md.'
    );
    expect(requestError.statusCode).toBe(400);
    expect(requestError.code).toBe('invalid_request');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects response_format url before any fetch — the envelope returns inline base64 only', async () => {
    const fetchSpy = vi.fn();
    const provider = new GeminiProvider({ fetch: fetchSpy });

    const error = await provider
      .imageGeneration({ ...baseImageRequest, responseFormat: 'url' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toBe(
      'Gemini image generation does not support response_format "url" — the Interactions envelope returns ' +
        'inline base64 only (no URL is ever produced). The gateway default b64_json passes the bytes ' +
        'through — see docs/GEMINI-GUIDE.md.'
    );
    expect(requestError.statusCode).toBe(400);
    expect(requestError.code).toBe('invalid_request');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects output_format png before any fetch — image/jpeg is the only accepted mime; output_format jpeg passes', async () => {
    const fetchSpy = vi.fn();
    const provider = new GeminiProvider({ fetch: fetchSpy });

    const error = await provider
      .imageGeneration({ ...baseImageRequest, outputFormat: 'png' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toBe(
      `Invalid output_format "png" for Gemini image generation — the upstream validates ` +
        'response_format.mime_type and accepts exactly "image/jpeg" (a png request 400s upstream with ' +
        '"Supported values: \'image/jpeg\'"); the body always requests image/jpeg explicitly — ' +
        'see docs/GEMINI-GUIDE.md.'
    );
    expect(requestError.statusCode).toBe(400);
    expect(requestError.code).toBe('invalid_request');
    expect(fetchSpy).not.toHaveBeenCalled();

    // 'jpeg' is the one accepted value — the body still requests image/jpeg
    // explicitly and the call succeeds.
    const okSpy = vi.fn(async () => okResponse(interaction([[imageBlock(fixtureB64)]])));
    const okProvider = new GeminiProvider({ fetch: okSpy, now: () => 1_700_000_000_000 });

    const response = await okProvider.imageGeneration({ ...baseImageRequest, outputFormat: 'jpeg' });

    const [, init] = okSpy.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).response_format.mime_type).toBe('image/jpeg');
    expect(response.data).toEqual([{ b64_json: fixtureB64 }]);
  });

  it('caps gemini-3.1-flash-lite-image at 1K before any fetch — its 2K/4K lane 404s upstream; 1K sizes pass', async () => {
    const fetchSpy = vi.fn();
    const provider = new GeminiProvider({ fetch: fetchSpy });

    const error = await provider
      .imageGeneration({
        ...baseImageRequest,
        providerModel: 'gemini-3.1-flash-lite-image',
        size: '2752x1536'
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toBe(
      `Invalid size "2752x1536" for gemini-3.1-flash-lite-image — this model generates at 1K only ` +
        '(its 2K/4K lane 404s upstream with a misleading "Requested entity was not found"); cap the long ' +
        'edge under 2048 (1K tier) — see docs/GEMINI-GUIDE.md.'
    );
    expect(requestError.statusCode).toBe(400);
    expect(requestError.code).toBe('invalid_request');
    expect(fetchSpy).not.toHaveBeenCalled();

    const okSpy = vi.fn(async () => okResponse(interaction([[imageBlock(fixtureB64)]])));
    const okProvider = new GeminiProvider({ fetch: okSpy, now: () => 1_700_000_000_000 });

    const response = await okProvider.imageGeneration({
      ...baseImageRequest,
      providerModel: 'gemini-3.1-flash-lite-image',
      size: '1024x1024'
    });

    const [, init] = okSpy.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).response_format.image_size).toBe('1K');
    expect(response.data).toEqual([{ b64_json: fixtureB64 }]);
  });

  it('issues exactly one upstream call for n 1 and for n omitted', async () => {
    const singleSpy = vi.fn(async () => okResponse(interaction([[imageBlock(fixtureB64)]])));
    const singleProvider = new GeminiProvider({ fetch: singleSpy, now: () => 1_700_000_000_000 });

    const single = await singleProvider.imageGeneration({ ...baseImageRequest, n: 1 });

    expect(singleSpy).toHaveBeenCalledTimes(1);
    expect(single.data).toEqual([{ b64_json: fixtureB64 }]);

    const omittedSpy = vi.fn(async () => okResponse(interaction([[imageBlock(fixtureB64)]])));
    const omittedProvider = new GeminiProvider({ fetch: omittedSpy, now: () => 1_700_000_000_000 });

    const omitted = await omittedProvider.imageGeneration(baseImageRequest);

    expect(omittedSpy).toHaveBeenCalledTimes(1);
    expect(omitted.data).toEqual([{ b64_json: fixtureB64 }]);
  });

  it('serves n 2 with two sequential calls carrying identical bodies', async () => {
    const fetchSpy = vi.fn(async () => okResponse(interaction([[imageBlock(fixtureB64)]])));
    const provider = new GeminiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    const response = await provider.imageGeneration({ ...baseImageRequest, n: 2 });

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    const [, firstInit] = fetchSpy.mock.calls[0] as [string, RequestInit];
    const [, secondInit] = fetchSpy.mock.calls[1] as [string, RequestInit];
    // The strict body is constant across the loop — each item gets an
    // independent image from its own interaction.
    expect(JSON.parse(String(secondInit.body))).toEqual(JSON.parse(String(firstInit.body)));
    expect(response.data).toEqual([{ b64_json: fixtureB64 }, { b64_json: fixtureB64 }]);
  });

  it.each([5, 0, 1.5])('rejects n %s before any fetch — sequential calls capped at 4', async (n) => {
    const fetchSpy = vi.fn();
    const provider = new GeminiProvider({ fetch: fetchSpy });

    const error = await provider
      .imageGeneration({ ...baseImageRequest, n })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toBe(
      `Invalid n ${n} for Gemini image generation — one image per interaction (~10–40s each); ` +
        'n is served by sequential calls capped at 4 — see docs/GEMINI-GUIDE.md.'
    );
    expect(requestError.statusCode).toBe(400);
    expect(requestError.code).toBe('invalid_request');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('breaks the n loop early when one interaction already carries enough images', async () => {
    // One interaction may interleave multiple image blocks — paid bytes are
    // never dropped, so n 2 is satisfied by a single call.
    const fetchSpy = vi.fn(async () =>
      okResponse(interaction([[imageBlock(fixtureB64), imageBlock(fixtureB64Alt)]]))
    );
    const provider = new GeminiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    const response = await provider.imageGeneration({ ...baseImageRequest, n: 2 });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(response.data).toEqual([{ b64_json: fixtureB64 }, { b64_json: fixtureB64Alt }]);
  });

  it('keeps the first success when a later n-loop call fails — never padded', async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(okResponse(interaction([[imageBlock(fixtureB64)]])))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: 'boom', code: 'internal' } }), { status: 500 })
      );
    const provider = new GeminiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    const response = await provider.imageGeneration({ ...baseImageRequest, n: 2 });

    // Partial-result contract: earlier successes are kept, data is NEVER
    // padded to n.
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(response.data).toEqual([{ b64_json: fixtureB64 }]);
  });

  it('throws the recorded upstream error when every n-loop call fails — the LAST one wins', async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: 'boom one', code: 'internal' } }), {
          status: 500
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: 'boom two', code: 'internal' } }), {
          status: 500
        })
      );
    const provider = new GeminiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    const error = await provider
      .imageGeneration({ ...baseImageRequest, n: 2 })
      .catch((caught: unknown) => caught);

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect((error as Error).message).toBe('Gemini image generation failed (500): boom two');
  });

  it('surfaces the interactions error envelope with the message verbatim', async () => {
    // Live envelope shape: {"error":{"message":…,"code":"invalid_request"}}
    // with a STRING code; the 400 enumerates the 14 supported ratios.
    const supportedList = GEMINI_IMAGE_ASPECT_RATIOS.map((ratio) => `'${ratio}'`).join(', ');
    const aspect400 = JSON.stringify({
      error: {
        message:
          "The value '7:3' is not supported for 'response_format.aspect_ratio'. " +
          `Supported values: ${supportedList}.`,
        code: 'invalid_request'
      }
    });
    const fetchSpy = vi.fn(async () => new Response(aspect400, { status: 400 }));
    const provider = new GeminiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    const error = await provider
      .imageGeneration({ ...baseImageRequest, size: '1024x1024' })
      .catch((caught: unknown) => caught);

    expect((error as Error).message).toBe(
      `Gemini image generation failed (400): The value '7:3' is not supported for ` +
        `'response_format.aspect_ratio'. Supported values: ${supportedList}.`
    );
  });

  it('surfaces the classic googleapis bad-key envelope with the message verbatim', async () => {
    // Classic envelope shape: numeric code + status, no string code — same
    // prefix, message verbatim.
    const fetchSpy = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            error: {
              code: 400,
              message: 'API key not valid. Please pass a valid API key.',
              status: 'INVALID_ARGUMENT'
            }
          }),
          { status: 400 }
        )
    );
    const provider = new GeminiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    const error = await provider.imageGeneration(baseImageRequest).catch((caught: unknown) => caught);

    expect((error as Error).message).toBe(
      'Gemini image generation failed (400): API key not valid. Please pass a valid API key.'
    );
  });

  it('surfaces the 404 not_found message verbatim — the "Did you mean" hint survives', async () => {
    const notFoundMessage =
      "Model 'gemini-nano-banana-99' not found. Did you mean 'gemini-nano-banana-2.1'? " +
      'Browse the curated image trio with GET /v1beta/models.';
    const fetchSpy = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { message: notFoundMessage, code: 'not_found' } }), {
          status: 404
        })
    );
    const provider = new GeminiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    const error = await provider.imageGeneration(baseImageRequest).catch((caught: unknown) => caught);

    expect((error as Error).message).toBe(`Gemini image generation failed (404): ${notFoundMessage}`);
    expect((error as Error).message).toContain("Did you mean 'gemini-nano-banana-2.1'?");
  });

  it('falls back to the raw-text slice for a non-JSON error body', async () => {
    const fetchSpy = vi.fn(async () => new Response('upstream exploded', { status: 500 }));
    const provider = new GeminiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    const error = await provider.imageGeneration(baseImageRequest).catch((caught: unknown) => caught);

    expect((error as Error).message).toBe('Gemini image generation failed (500): upstream exploded');
  });

  it('names the surface and the undici cause when the fetch itself rejects', async () => {
    // node's fetch surfaces a bare "fetch failed" with the real reason (e.g.
    // HeadersTimeoutError) on error.cause — unwrap the cause and name the
    // surface instead of surfacing it raw.
    const fetchSpy = vi.fn(async () => {
      throw new Error('fetch failed', { cause: new Error('HeadersTimeoutError') });
    });
    const provider = new GeminiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    const error = await provider.imageGeneration(baseImageRequest).catch((caught: unknown) => caught);

    expect((error as Error).message).toBe(
      'Gemini image generation request failed: fetch failed (HeadersTimeoutError)'
    );
  });

  it('rejects a 200 interaction with zero image blocks, citing the status and the body slice', async () => {
    const refusal = interaction([[textBlock('I cannot create that')]]);
    const fetchSpy = vi.fn(async () => okResponse(refusal));
    const provider = new GeminiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    const error = await provider.imageGeneration(baseImageRequest).catch((caught: unknown) => caught);

    expect((error as Error).message).toBe(
      `Gemini image generation returned no image (interaction status completed): ${JSON.stringify(refusal).slice(0, 200)}`
    );
  });

  it('throws the missing-credential error before any fetch for image generation', async () => {
    const fetchSpy = vi.fn();
    const provider = new GeminiProvider({ fetch: fetchSpy });

    const error = await provider
      .imageGeneration({ ...baseImageRequest, credential: undefined })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProviderCredentialMissingError);
    expect((error as Error).message).toContain('GEMINI_API_KEY');
    expect((error as Error).message).toContain('aistudio.google.com');
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('GeminiProvider imageEdit', () => {
  afterEach(() => {
    vi.resetAllMocks();
  });

  type ImageEditRequest = Parameters<GeminiProvider['imageEdit']>[0];

  // Edit-reference fixtures — leading base64 magic bytes, not real images.
  const jpegB64 = '/9j/4AAQSkZJRg';
  const pngB64 = 'iVBORw0KGgo=';

  const createEditRequest = (
    image: ImageEditRequest['image'],
    extra: Partial<Omit<ImageEditRequest, 'image'>> = {}
  ): ImageEditRequest => ({
    model: 'gemini/gemini-nano-banana-2.1',
    providerModel: 'gemini-nano-banana-2.1',
    credential: fixtureCredential,
    prompt: 'a red cube on white background',
    image,
    ...extra
  });

  it('posts the strict edit body — text block first, inline image block, translated response_format — to /v1beta/interactions', async () => {
    const fetchSpy = vi.fn(async () => okResponse(interaction([[imageBlock(fixtureB64)]])));
    const provider = new GeminiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    const response = await provider.imageEdit(createEditRequest(jpegB64, { size: '1920x1080' }));

    // Same endpoint and auth as generation — the Interactions API carries
    // edits on POST /v1beta/interactions with the x-goog-api-key header.
    expect(fetchSpy.mock.calls[0][0]).toBe(`${GEMINI_DEFAULT_BASE_URL}/v1beta/interactions`);
    expect(fetchSpy).toHaveBeenCalledWith(
      `${GEMINI_DEFAULT_BASE_URL}/v1beta/interactions`,
      expect.objectContaining({
        method: 'POST',
        headers: { 'x-goog-api-key': 'test-key', 'content-type': 'application/json' }
      })
    );
    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    // Strict-schema upstream — exactly this shape: input is [text, image],
    // 1920x1080 snaps to 16:9 @ 1K, mime is always image/jpeg.
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'gemini-nano-banana-2.1',
      input: [
        { type: 'text', text: 'a red cube on white background' },
        { type: 'image', mime_type: 'image/jpeg', data: jpegB64 }
      ],
      response_format: {
        type: 'image',
        mime_type: 'image/jpeg',
        aspect_ratio: '16:9',
        image_size: '1K'
      }
    });
    expect(response).toEqual({ created: 1_700_000_000, data: [{ b64_json: fixtureB64 }] });
  });

  it('unwraps a data: URL reference into mime + payload — the declared mime wins over sniffing', async () => {
    const fetchSpy = vi.fn(async () => okResponse(interaction([[imageBlock(fixtureB64)]])));
    const provider = new GeminiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    await provider.imageEdit(createEditRequest('data:image/png;base64,iVBORw0KGgo='));

    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).input[1]).toEqual({
      type: 'image',
      mime_type: 'image/png',
      data: 'iVBORw0KGgo='
    });
  });

  it('keeps array order and sniffs each bare base64 reference — the text block stays first', async () => {
    const fetchSpy = vi.fn(async () => okResponse(interaction([[imageBlock(fixtureB64)]])));
    const provider = new GeminiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    await provider.imageEdit(createEditRequest([jpegB64, pngB64]));

    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    const input = JSON.parse(String(init.body)).input;
    expect(input[0]).toEqual({ type: 'text', text: 'a red cube on white background' });
    expect(input[1]).toEqual({ type: 'image', mime_type: 'image/jpeg', data: jpegB64 });
    expect(input[2]).toEqual({ type: 'image', mime_type: 'image/png', data: pngB64 });
  });

  it.each([
    { reference: '/9j/4AAQ', mime_type: 'image/jpeg' },
    { reference: 'iVBORw0KGgoAAA', mime_type: 'image/png' },
    { reference: 'R0lGODlh', mime_type: 'image/gif' },
    { reference: 'UklGRhoAAA', mime_type: 'image/webp' },
    // No recognizable magic → png default.
    { reference: 'ZZnotmagic', mime_type: 'image/png' }
  ])(
    'sniffs $mime_type off a bare base64 reference from its leading magic bytes',
    async ({ reference, mime_type }) => {
      const fetchSpy = vi.fn(async () => okResponse(interaction([[imageBlock(fixtureB64)]])));
      const provider = new GeminiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

      await provider.imageEdit(createEditRequest(reference));

      const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
      expect(JSON.parse(String(init.body)).input[1]).toEqual({
        type: 'image',
        mime_type,
        data: reference
      });
    }
  );

  it('rejects a blank reference before any fetch — 1-based index in the message', async () => {
    const fetchSpy = vi.fn();
    const provider = new GeminiProvider({ fetch: fetchSpy });

    const error = await provider
      .imageEdit(createEditRequest([jpegB64, '   ']))
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toBe(
      'Gemini image editing reference 2 is empty — pass base64 image data or a ' +
        '"data:image/…;base64,…" URL per reference — see docs/GEMINI-GUIDE.md.'
    );
    expect(requestError.statusCode).toBe(400);
    expect(requestError.code).toBe('invalid_request');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects an empty reference array before any fetch', async () => {
    const fetchSpy = vi.fn();
    const provider = new GeminiProvider({ fetch: fetchSpy });

    const error = await provider.imageEdit(createEditRequest([])).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(
      requestError.message.startsWith(
        'Gemini image editing needs at least one image reference — "image" was empty.'
      )
    ).toBe(true);
    expect(requestError.statusCode).toBe(400);
    expect(requestError.code).toBe('invalid_request');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects an http(s) URL reference before any fetch — the Interactions blocks are inline-only', async () => {
    const fetchSpy = vi.fn();
    const provider = new GeminiProvider({ fetch: fetchSpy });

    const error = await provider
      .imageEdit(createEditRequest('https://example.com/cat.jpg'))
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(
      requestError.message.startsWith(
        'Gemini image editing reference 1 is an http(s) URL — the Interactions input blocks are inline-only'
      )
    ).toBe(true);
    expect(requestError.statusCode).toBe(400);
    expect(requestError.code).toBe('invalid_request');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects a file: reference before any fetch', async () => {
    const fetchSpy = vi.fn();
    const provider = new GeminiProvider({ fetch: fetchSpy });

    const error = await provider
      .imageEdit(createEditRequest('file:///tmp/cat.jpg'))
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message.startsWith('Gemini image editing reference 1 is a file path')).toBe(
      true
    );
    expect(requestError.statusCode).toBe(400);
    expect(requestError.code).toBe('invalid_request');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects a malformed data URL (no ;base64,) before any fetch', async () => {
    const fetchSpy = vi.fn();
    const provider = new GeminiProvider({ fetch: fetchSpy });

    const error = await provider
      .imageEdit(createEditRequest('data:image/png,rawbytes'))
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(
      requestError.message.startsWith('Gemini image editing reference 1 is a malformed data URL')
    ).toBe(true);
    expect(requestError.statusCode).toBe(400);
    expect(requestError.code).toBe('invalid_request');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('enforces NO local reference-count cap — 11 references go through as 12 input blocks', async () => {
    // Live-pin guard (2026-10-13): 30 refs returned 200 upstream on
    // nano-banana-2.1 AND flash-lite — no invented cap where the API
    // enforces none (grok caps at 5, minimax at 1; gemini diverges on
    // purpose).
    const fetchSpy = vi.fn(async () => okResponse(interaction([[imageBlock(fixtureB64)]])));
    const provider = new GeminiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    const response = await provider.imageEdit(
      createEditRequest(Array.from({ length: 11 }, () => jpegB64))
    );

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    const input = JSON.parse(String(init.body)).input;
    expect(input).toHaveLength(12);
    expect(input[0]).toEqual({ type: 'text', text: 'a red cube on white background' });
    for (const block of input.slice(1)) {
      expect(block).toEqual({ type: 'image', mime_type: 'image/jpeg', data: jpegB64 });
    }
    expect(response.data).toEqual([{ b64_json: fixtureB64 }]);
  });

  it('rejects mask before any fetch — edits are prompt-driven over inline references', async () => {
    const fetchSpy = vi.fn();
    const provider = new GeminiProvider({ fetch: fetchSpy });

    const error = await provider
      .imageEdit(createEditRequest(jpegB64, { mask: pngB64 }))
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toBe(
      'Gemini image editing does not support the "mask" parameter — edits are prompt-driven over ' +
        'inline reference images: every provided image conditions the output and the prompt addresses ' +
        'them directly (upstream has no region mask). See docs/GEMINI-GUIDE.md.'
    );
    expect(requestError.statusCode).toBe(400);
    expect(requestError.code).toBe('invalid_request');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects quality before any fetch — the Interactions API exposes no quality knob', async () => {
    const fetchSpy = vi.fn();
    const provider = new GeminiProvider({ fetch: fetchSpy });

    const error = await provider
      .imageEdit(createEditRequest(jpegB64, { quality: 'hd' }))
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toBe(
      'Gemini image editing does not support the "quality" parameter — the Interactions API exposes ' +
        'no quality knob (thinking_level is a provider constant, billed by default per the roadmap pin). ' +
        'Express size as "WxH" — the aspect snaps log-space over the 14-value ratio set and the size tier ' +
        'comes from the long edge (1K/2K/4K) — see docs/GEMINI-GUIDE.md.'
    );
    expect(requestError.statusCode).toBe(400);
    expect(requestError.code).toBe('invalid_request');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects response_format url before any fetch — the envelope returns inline base64 only', async () => {
    const fetchSpy = vi.fn();
    const provider = new GeminiProvider({ fetch: fetchSpy });

    const error = await provider
      .imageEdit(createEditRequest(jpegB64, { responseFormat: 'url' }))
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toBe(
      'Gemini image editing does not support response_format "url" — the Interactions envelope returns ' +
        'inline base64 only (no URL is ever produced). The gateway default b64_json passes the bytes ' +
        'through — see docs/GEMINI-GUIDE.md.'
    );
    expect(requestError.statusCode).toBe(400);
    expect(requestError.code).toBe('invalid_request');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects output_format png before any fetch — image/jpeg is the only accepted mime', async () => {
    const fetchSpy = vi.fn();
    const provider = new GeminiProvider({ fetch: fetchSpy });

    const error = await provider
      .imageEdit(createEditRequest(jpegB64, { outputFormat: 'png' }))
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toBe(
      `Invalid output_format "png" for Gemini image editing — the upstream validates ` +
        'response_format.mime_type and accepts exactly "image/jpeg" (a png request 400s upstream with ' +
        '"Supported values: \'image/jpeg\'"); the body always requests image/jpeg explicitly — ' +
        'see docs/GEMINI-GUIDE.md.'
    );
    expect(requestError.statusCode).toBe(400);
    expect(requestError.code).toBe('invalid_request');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each([5, 0, 1.5])('rejects n %s before any fetch — sequential calls capped at 4', async (n) => {
    const fetchSpy = vi.fn();
    const provider = new GeminiProvider({ fetch: fetchSpy });

    const error = await provider
      .imageEdit(createEditRequest(jpegB64, { n }))
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toBe(
      `Invalid n ${n} for Gemini image editing — one image per interaction (~10–40s each); ` +
        'n is served by sequential calls capped at 4 — see docs/GEMINI-GUIDE.md.'
    );
    expect(requestError.statusCode).toBe(400);
    expect(requestError.code).toBe('invalid_request');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each(['big', '0x1024'])(
    'rejects malformed size %s before any fetch — the message carries the editing surface wording',
    async (size) => {
      const fetchSpy = vi.fn();
      const provider = new GeminiProvider({ fetch: fetchSpy });

      const error = await provider
        .imageEdit(createEditRequest(jpegB64, { size }))
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(InvalidRequestError);
      const requestError = error as InvalidRequestError;
      // "for Gemini image editing" (not "generation") — proves the surface
      // parameter reached translateGeminiImageSize.
      expect(requestError.message).toBe(
        `Invalid size "${size}" for Gemini image editing — expected "WxH" (e.g. "1024x1024"); ` +
          'the aspect snaps log-space over the 14-value ratio set and the size tier comes from the long edge ' +
          '(≥4096 → "4K", ≥2048 → "2K", else "1K") — see docs/GEMINI-GUIDE.md.'
      );
      expect(requestError.statusCode).toBe(400);
      expect(requestError.code).toBe('invalid_request');
      expect(fetchSpy).not.toHaveBeenCalled();
    }
  );

  it('omits BOTH size keys from response_format when size is absent', async () => {
    const fetchSpy = vi.fn(async () => okResponse(interaction([[imageBlock(fixtureB64)]])));
    const provider = new GeminiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    await provider.imageEdit(createEditRequest(jpegB64));

    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).response_format).toEqual({
      type: 'image',
      mime_type: 'image/jpeg'
    });
  });

  it('pre-empts the flash-lite 2K/4K lane before any fetch — the same 1K-only message as generation', async () => {
    const fetchSpy = vi.fn();
    const provider = new GeminiProvider({ fetch: fetchSpy });

    const error = await provider
      .imageEdit(
        createEditRequest(jpegB64, {
          providerModel: 'gemini-3.1-flash-lite-image',
          size: '2752x1536'
        })
      )
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRequestError);
    const requestError = error as InvalidRequestError;
    expect(requestError.message).toBe(
      `Invalid size "2752x1536" for gemini-3.1-flash-lite-image — this model generates at 1K only ` +
        '(its 2K/4K lane 404s upstream with a misleading "Requested entity was not found"); cap the long ' +
        'edge under 2048 (1K tier) — see docs/GEMINI-GUIDE.md.'
    );
    expect(requestError.statusCode).toBe(400);
    expect(requestError.code).toBe('invalid_request');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('serves n 2 with two sequential calls carrying identical bodies', async () => {
    const fetchSpy = vi.fn(async () => okResponse(interaction([[imageBlock(fixtureB64)]])));
    const provider = new GeminiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    const response = await provider.imageEdit(createEditRequest(jpegB64, { n: 2 }));

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    const [, firstInit] = fetchSpy.mock.calls[0] as [string, RequestInit];
    const [, secondInit] = fetchSpy.mock.calls[1] as [string, RequestInit];
    // The strict body is constant across the loop — each item gets an
    // independent edit from its own interaction.
    expect(JSON.parse(String(secondInit.body))).toEqual(JSON.parse(String(firstInit.body)));
    expect(response.data).toEqual([{ b64_json: fixtureB64 }, { b64_json: fixtureB64 }]);
  });

  it('keeps the first success when a later n-loop call fails — never padded', async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(okResponse(interaction([[imageBlock(fixtureB64)]])))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: 'boom', code: 'internal' } }), { status: 500 })
      );
    const provider = new GeminiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    const response = await provider.imageEdit(createEditRequest(jpegB64, { n: 2 }));

    // Partial-result contract: earlier successes are kept, data is NEVER
    // padded to n.
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(response.data).toEqual([{ b64_json: fixtureB64 }]);
  });

  it('throws the recorded upstream error when every n-loop call fails — the LAST one wins', async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: 'boom one', code: 'internal' } }), {
          status: 500
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: 'boom two', code: 'internal' } }), {
          status: 500
        })
      );
    const provider = new GeminiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    const error = await provider
      .imageEdit(createEditRequest(jpegB64, { n: 2 }))
      .catch((caught: unknown) => caught);

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    // The editing wording rides through the shared exchange.
    expect((error as Error).message).toBe('Gemini image editing failed (500): boom two');
  });

  it('surfaces the recitation-lane 400 envelope with the message verbatim', async () => {
    // Live-pinned 2026-10-13: degenerate references (even a 1×1 PNG) trip a
    // content-recitation 400 with a misleading copyright message (NOT
    // count-related) — the interactions error envelope maps the message
    // through verbatim, exactly like generation.
    const fetchSpy = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            error: {
              message:
                'Image generation blocked due to copyright/recitation. Please modify your input and retry.',
              code: 'Unable to show the generated image. The model could not generate the image based on the prompt provided. You will not be charged for this request. Try rephrasing the prompt.'
            }
          }),
          { status: 400 }
        )
    );
    const provider = new GeminiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    const error = await provider
      .imageEdit(createEditRequest(jpegB64))
      .catch((caught: unknown) => caught);

    expect((error as Error).message).toBe(
      'Gemini image editing failed (400): Image generation blocked due to copyright/recitation. Please modify your input and retry.'
    );
  });

  it('names the editing surface and the undici cause when the fetch itself rejects', async () => {
    const fetchSpy = vi.fn(async () => {
      throw new Error('fetch failed', { cause: new Error('HeadersTimeoutError') });
    });
    const provider = new GeminiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    const error = await provider
      .imageEdit(createEditRequest(jpegB64))
      .catch((caught: unknown) => caught);

    expect((error as Error).message).toBe(
      'Gemini image editing request failed: fetch failed (HeadersTimeoutError)'
    );
  });

  it('rejects a 200 interaction with zero image blocks, citing the status and the body slice', async () => {
    const refusal = interaction([[textBlock('I cannot edit that')]]);
    const fetchSpy = vi.fn(async () => okResponse(refusal));
    const provider = new GeminiProvider({ fetch: fetchSpy, now: () => 1_700_000_000_000 });

    const error = await provider
      .imageEdit(createEditRequest(jpegB64))
      .catch((caught: unknown) => caught);

    expect((error as Error).message).toBe(
      `Gemini image editing returned no image (interaction status completed): ${JSON.stringify(refusal).slice(0, 200)}`
    );
  });

  it('throws the missing-credential error before any fetch for image editing', async () => {
    const fetchSpy = vi.fn();
    const provider = new GeminiProvider({ fetch: fetchSpy });

    const error = await provider
      .imageEdit(createEditRequest(jpegB64, { credential: undefined }))
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProviderCredentialMissingError);
    expect((error as Error).message).toContain('GEMINI_API_KEY');
    expect((error as Error).message).toContain('aistudio.google.com');
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('GeminiProvider listModels', () => {
  afterEach(() => {
    vi.resetAllMocks();
  });

  it('filters /v1beta/models to exactly the curated image trio — un-curated ids stay out', async () => {
    // Misclassification guard: nano-banana-pro-preview carries no "image"
    // substring and would fall through the playground's id-pattern fallback —
    // the dynamic sync keeps EXACTLY the curated ids, nothing looser.
    const fetchSpy = vi.fn(async () =>
      okResponse({
        models: [
          { name: 'models/gemini-nano-banana-2.1' },
          { name: 'models/gemini-3.1-flash-lite-image' },
          { name: 'models/gemini-3-pro-image' },
          { name: 'models/gemini-2.5-flash-image' },
          { name: 'models/nano-banana-pro-preview' },
          { name: 'models/gemini-3-pro-preview' }
        ]
      })
    );
    const provider = new GeminiProvider({ fetch: fetchSpy });

    const models = await provider.listModels({ credential: fixtureCredential });

    expect(models).toEqual([
      'gemini-nano-banana-2.1',
      'gemini-3.1-flash-lite-image',
      'gemini-3-pro-image'
    ]);
    expect(models).not.toContain('nano-banana-pro-preview');
    expect(models).not.toContain('gemini-2.5-flash-image');
    expect(fetchSpy.mock.calls[0][0]).toBe(`${GEMINI_DEFAULT_BASE_URL}/v1beta/models?pageSize=1000`);
    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('test-key');
  });

  it('returns an empty model list without a credential', async () => {
    const fetchSpy = vi.fn();
    const provider = new GeminiProvider({ fetch: fetchSpy });

    expect(await provider.listModels({})).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('surfaces model-list failures with status and body', async () => {
    const fetchSpy = vi.fn(
      async () =>
        new Response(JSON.stringify({ status: 403, detail: 'Authorization failed' }), { status: 403 })
    );
    const provider = new GeminiProvider({ fetch: fetchSpy });

    await expect(provider.listModels({ credential: fixtureCredential })).rejects.toThrow(
      'Gemini model list failed (403): {"status":403,"detail":"Authorization failed"}'
    );
  });
});

describe('snapGeminiImageAspectRatio', () => {
  it.each([
    { width: 1024, height: 1024, expected: '1:1' },
    { width: 1376, height: 768, expected: '16:9' },
    { width: 2752, height: 1536, expected: '16:9' },
    { width: 5504, height: 3072, expected: '16:9' },
    { width: 768, height: 1376, expected: '9:16' },
    { width: 1584, height: 672, expected: '21:9' },
    { width: 640, height: 960, expected: '2:3' },
    { width: 2000, height: 500, expected: '4:1' },
    { width: 500, height: 2000, expected: '1:4' },
    { width: 4000, height: 4000, expected: '1:1' },
    { width: 1920, height: 1080, expected: '16:9' },
    { width: 8192, height: 1024, expected: '8:1' },
    { width: 1024, height: 8192, expected: '1:8' },
    { width: 1440, height: 960, expected: '3:2' },
    { width: 1620, height: 1080, expected: '3:2' }
  ])('snaps $width x $height to $expected', ({ width, height, expected }) => {
    // Exact-value spot table over the 14-value set (log-space nearest; the
    // ascending-<= scan keeps exact hits stable). Exact ratios only — no
    // synthetic ties.
    expect(snapGeminiImageAspectRatio(width, height)).toBe(expected);
  });
});

describe('GeminiProvider speechGeneration', () => {
  // A real RIFF header on the fixture payload so the b64 unwrap is exercised.
  const WAV_B64 = Buffer.from(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00])).toString(
    'base64'
  );

  const speechResponse = (blocks: FixtureContentBlock[]) =>
    okResponse({
      id: 'v1_ChdZOVBmYW9QZE1KNkQ2OTRQMHB5aG1BWg',
      status: 'completed',
      usage: { total_tokens: 87 },
      steps: [{ type: 'model_output', content: blocks }]
    });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('posts the structured_speech_config dialect and unwraps the audio block to wav bytes', async () => {
    const fetchMock = vi.fn(async () =>
      speechResponse([{ type: 'audio', data: WAV_B64, mime_type: 'audio/wav' }])
    );
    const provider = new GeminiProvider({ fetch: fetchMock });

    const response = await provider.speechGeneration({
      model: 'gemini/gemini-3.8-flash-tts',
      providerModel: 'gemini-3.8-flash-tts',
      credential: fixtureCredential,
      input: 'Have a wonderful day!',
      voice: 'Puck',
      responseFormat: 'wav'
    });

    expect(response.contentType).toBe('audio/wav');
    expect(Array.from(response.audio)).toEqual([0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00]);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${GEMINI_DEFAULT_BASE_URL}/v1beta/interactions`);
    expect(init.headers).toEqual(createGeminiHeaders(fixtureCredential));
    // The live-pinned dialect (2026-10-27): speakers[0].voice is a plain
    // STRING — the nested prebuilt_voice_config form 400s upstream.
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'gemini-3.8-flash-tts',
      input: [{ type: 'text', text: 'Have a wonderful day!' }],
      response_format: { type: 'audio' },
      generation_config: {
        structured_speech_config: { speakers: [{ voice: 'Puck' }] }
      }
    });
  });

  it('maps the gateway default voice "alloy" to Kore and lets an omitted format serve wav', async () => {
    const fetchMock = vi.fn(async () =>
      speechResponse([{ type: 'audio', data: WAV_B64, mime_type: 'audio/wav' }])
    );
    const provider = new GeminiProvider({ fetch: fetchMock });

    await provider.speechGeneration({
      model: 'gemini/gemini-3.8-flash-tts',
      providerModel: 'gemini-3.8-flash-tts',
      credential: fixtureCredential,
      input: 'hello',
      voice: 'alloy'
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toMatchObject({
      generation_config: { structured_speech_config: { speakers: [{ voice: 'Kore' }] } }
    });
  });

  it('honest-400s every non-wav response_format (incl. the route-injected mp3 default), speed, and instructions', async () => {
    const fetchMock = vi.fn();
    const provider = new GeminiProvider({ fetch: fetchMock });

    for (const extra of [{ responseFormat: 'mp3' }, { responseFormat: 'pcm' }, { speed: 1.5 }, { instructions: 'cheerful' }]) {
      const error = await provider
        .speechGeneration({
          model: 'gemini/gemini-3.8-flash-tts',
          providerModel: 'gemini-3.8-flash-tts',
          credential: fixtureCredential,
          input: 'hi',
          voice: 'Kore',
          ...extra
        })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(InvalidRequestError);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('surfaces upstream voice failures verbatim (interactions string-code envelope)', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            error: { message: "Voice 'NotAVoice' not found.", code: 'invalid_request' }
          }),
          { status: 400 }
        )
    );
    const provider = new GeminiProvider({ fetch: fetchMock });

    const error = await provider
      .speechGeneration({
        model: 'gemini/gemini-3.8-flash-tts',
        providerModel: 'gemini-3.8-flash-tts',
        credential: fixtureCredential,
        input: 'hi',
        voice: 'NotAVoice',
        responseFormat: 'wav'
      })
      .catch((caught: unknown) => caught);

    expect((error as Error).message).toContain('Gemini speech failed (400)');
    expect((error as Error).message).toContain("Voice 'NotAVoice' not found.");
  });

  it('concatenates audio blocks across model_output steps and throws on a text-only reply', async () => {
    const fetchMock = vi.fn(async () =>
      speechResponse([
        { type: 'audio', data: WAV_B64, mime_type: 'audio/wav' },
        textBlock('done')
      ])
    );
    const provider = new GeminiProvider({ fetch: fetchMock });

    const response = await provider.speechGeneration({
      model: 'gemini/gemini-3.8-flash-tts',
      providerModel: 'gemini-3.8-flash-tts',
      credential: fixtureCredential,
      input: 'hi',
      voice: 'Kore',
      responseFormat: 'wav'
    });
    expect(response.audio.length).toBe(8);

    const empty = vi.fn(async () =>
      okResponse({
        status: 'completed',
        steps: [{ type: 'model_output', content: [textBlock('refused')] }]
      })
    );
    const providerEmpty = new GeminiProvider({ fetch: empty });
    const error = await providerEmpty
      .speechGeneration({
        model: 'gemini/gemini-3.8-flash-tts',
        providerModel: 'gemini-3.8-flash-tts',
        credential: fixtureCredential,
        input: 'hi',
        voice: 'Kore',
        responseFormat: 'wav'
      })
      .catch((caught: unknown) => caught);

    expect((error as Error).message).toContain('Gemini speech returned no audio');
  });

  it('throws the missing-credential error before any fetch for speech', async () => {
    const fetchMock = vi.fn();
    const provider = new GeminiProvider({ fetch: fetchMock });

    const error = await provider
      .speechGeneration({
        model: 'gemini/gemini-3.8-flash-tts',
        providerModel: 'gemini-3.8-flash-tts',
        input: 'hi',
        voice: 'Kore',
        responseFormat: 'wav'
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProviderCredentialMissingError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

it('exports the gemini provider id and the x-goog-api-key header helper', () => {
  expect(GEMINI_PROVIDER_ID).toBe('gemini');
  // Curated trio, verbatim — the listModels filter keys off exactly these.
  expect([...GEMINI_CURATED_IMAGE_MODELS]).toEqual([
    'gemini-nano-banana-2.1',
    'gemini-3-pro-image',
    'gemini-3.1-flash-lite-image'
  ]);
  expect(GEMINI_IMAGE_ASPECT_RATIOS).toHaveLength(14);
  expect(createGeminiHeaders(fixtureCredential)).toEqual({
    'x-goog-api-key': 'test-key',
    'content-type': 'application/json'
  });
});
