import { InvalidRequestError, ProviderCredentialMissingError } from './errors.js';
import type {
  OpenAIImageData,
  OpenAIImagesResponse,
  OpenAITranscriptionResponse,
  ProviderAdapter,
  ProviderCredential,
  ProviderImageGenerationRequest,
  ProviderTranscriptionRequest
} from './types.js';

export const ZAI_PROVIDER_ID = 'zai';
export const ZAI_DEFAULT_BASE_URL = 'https://api.z.ai';
export const ZAI_IMAGE_GENERATION_PATH = '/api/paas/v4/images/generations';
/**
 * ASR surface (audio Phase 2, roadmap spec #9): multipart `{model, stream,
 * file}` — the same api.z.ai base + PAYG key as the image lane. glm-asr-2512
 * is the only model (not in upstream /models — the statics are the catalog,
 * the image-lane precedent).
 */
export const ZAI_TRANSCRIPTION_PATH = '/api/paas/v4/audio/transcriptions';
// Per-model preset tables (docs-sourced, live spot-verified 2026-10-11; both
// honored EXACTLY upstream). The gateway snaps every WxH here even though the
// upstream validator accepts custom sizes (512–2880/side, multiple of 32,
// ≤2^22 px — live 1214 message; presets are the curated catalog).
export const ZAI_GLM_IMAGE_SIZES = [
  '1280x1280', '1568x1056', '1056x1568', '1472x1088', '1088x1472', '1728x960', '960x1728'
] as const;
export const ZAI_COGVIEW_IMAGE_SIZES = [
  '1024x1024', '768x1344', '864x1152', '1344x768', '1152x864', '1440x720', '720x1440'
] as const;
// glm-image is the FIRST provider where the gateway quality parameter is REAL:
// 'hd' | 'standard' forward verbatim (upstream validates; anything else 400s
// with code 1214). cogview-4-250304 has NO quality knob (upstream silently
// accepts anything — the adapter rejects quality there itself).
export const ZAI_IMAGE_QUALITY_VALUES = ['hd', 'standard'] as const;
export const ZAI_IMAGE_MAX_N = 4; // server-side sequential loop cap (decision #5)
export const ZAI_COGVIEW_IMAGE_MODEL = 'cogview-4-250304';
// mfile.z.ai is EVENTUALLY CONSISTENT (live-found 2026-10-11): the URL is
// issued before the bytes land on the store — a t+0 download 404s with
// {"RetCode":-148654,"ErrMsg":"file not exist"} and settles by ~4s. The
// b64 lane retries that 404 on a short backoff; other statuses fail at
// once (worst case ~4.5s, well under the fastest ~7.5s generation).
export const ZAI_IMAGE_DOWNLOAD_ATTEMPTS = 4;
export const ZAI_IMAGE_DOWNLOAD_RETRY_DELAY_MS = 1500;

type FetchLike = typeof fetch;

export interface ZaiProviderOptions {
  /** Z.AI open-platform base URL override (defaults to https://api.z.ai). */
  baseUrl?: string;
  fetch?: FetchLike;
  now?: () => number;
}

// Happy-path response (live-probed 2026-10-11): `created` is an epoch NUMBER
// (passthrough), data[] observed length 1. `id`/`request_id` ride along as
// identical strings and are ignored; `content_filter` MAY appear (docs) and
// is tolerated, not surfaced. NO usage/pricing fields.
interface ZaiImageGenerationResponse {
  created?: unknown;
  data?: Array<{ url?: unknown }>;
}

/**
 * Surface-scoped connector (roadmap spec #8; audio Phase 2 spec #9 adds
 * speechTranscription — the connector's FIRST non-image capability):
 * imageGeneration + speechTranscription, NO chat methods and NO listModels
 * — glm chat already lives on zai-subscription/zai-web and the
 * ProviderAdapter interface makes every method optional (gemini's
 * image+speech precedent). Auth is `Authorization: Bearer` carrying the
 * PAYG open-platform key (ZAI_API_KEY from the Z.AI console) — a DIFFERENT
 * key from the Coding-Plan key (ZAI_SUBSCRIPTION_API_KEY) and the sidecar
 * password (ZAI_WEB_API_KEY).
 *
 * No listModels: live, GET /api/paas/v4/models lists ONLY the chat fleet
 * (glm-4.5…glm-5.3, zero image ids), so a dynamic sync has nothing to fetch —
 * the statics in models.ts are the catalog, and `zai` stays OUT of
 * dynamicModelProviders.
 */
export class ZaiProvider implements ProviderAdapter {
  readonly id = ZAI_PROVIDER_ID;
  private readonly baseUrl: string;
  private readonly fetchFn: FetchLike;
  private readonly now: () => number;

  constructor(options: ZaiProviderOptions = {}) {
    this.baseUrl = (options.baseUrl ?? ZAI_DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.fetchFn = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
  }

  /**
   * Image generation on Z.AI's PAYG open platform (POST
   * /api/paas/v4/images/generations). The request body is exactly
   * {model, prompt, size?, quality?} — `n` and `response_format` are
   * silently IGNORED upstream (live-pinned: n:2 → ONE image, n:0 → one
   * BILLED image; response_format b64_json → URL anyway) and never
   * forwarded. One image per call (~8–90s; data[] length 1 live-pinned): n
   * is served by sequential calls capped at 4, partial results never padded.
   *
   * quality is the FIRST real gateway quality: glm-image forwards
   * 'hd'/'standard' verbatim (upstream validates — anything else 400s with
   * code 1214; omitted = upstream default, docs say hd) while cogview-4 has
   * no knob at all (upstream silently accepts anything — live-pinned — so
   * the adapter rejects it honestly). size "WxH" snaps log-space to the
   * model's preset table (glm-image's 7-value / cogview-4-250304's 7-value
   * set — the upstream validator would honor custom legal sizes, 512–2880
   * per side / multiple of 32 / ≤2^22 px, but the presets are the curated
   * catalog); an absent size omits the key (upstream default 1280x1280 glm /
   * 1024x1024 cogview).
   *
   * The response URL is a PUBLIC 30-day mfile.z.ai link (docs' 30-day claim,
   * disclosed only) whose .png extension and image/png content-type LIE —
   * the bytes are ALWAYS JPEG (live-pinned) and carry Z.AI's watermark
   * (_watermark filenames). responseFormat 'url' passes the URL through
   * honored; the default b64_json downloads server-side with a plain
   * unauthenticated fetch. Every error tier shares the
   * {"error":{code,message}} envelope — the message surfaces verbatim
   * (401 "token expired or incorrect" bad key / 429 code 1113 unfunded /
   * 400 1214 size-quality validation / 400 1211 unknown model), validation
   * runs before the balance gate.
   */
  async imageGeneration(request: ProviderImageGenerationRequest): Promise<OpenAIImagesResponse> {
    const credential = assertZaiCredential(request.credential);

    // quality: glm-image lane forwards 'hd'/'standard' verbatim (the FIRST
    // provider that forwards quality — upstream validates, 400 code 1214
    // otherwise); cogview-4 has NO knob (upstream silently accepts anything —
    // live-pinned — so this connector rejects it honestly instead).
    if (request.providerModel.startsWith('cogview')) {
      if (request.quality !== undefined) {
        throw new InvalidRequestError(
          `Invalid quality "${request.quality}" for ${ZAI_COGVIEW_IMAGE_MODEL} — cogview-4 has no quality knob ` +
            '(the upstream silently accepts any value — live-pinned — so this connector rejects it honestly); ' +
            'only glm-image takes quality — see docs/ZAI-API-GUIDE.md.'
        );
      }
    } else if (
      request.quality !== undefined &&
      !(ZAI_IMAGE_QUALITY_VALUES as readonly string[]).includes(request.quality)
    ) {
      throw new InvalidRequestError(
        `Invalid quality "${request.quality}" for Z.AI image generation — glm-image accepts exactly ` +
          '"hd" and "standard" (anything else 400s upstream with code 1214); omit it for the upstream ' +
          'default — see docs/ZAI-API-GUIDE.md.'
      );
    }

    if (request.outputFormat !== undefined && request.outputFormat !== 'jpeg') {
      throw new InvalidRequestError(
        `Invalid output_format "${request.outputFormat}" for Z.AI image generation — the images API exposes ` +
          'no output_format parameter and the bytes are ALWAYS JPEG (live-pinned: every model/size returns ' +
          'JPEG behind a .png-looking URL with content-type image/png) — see docs/ZAI-API-GUIDE.md.'
      );
    }

    const count = request.n ?? 1;
    if (!Number.isInteger(count) || count < 1 || count > ZAI_IMAGE_MAX_N) {
      throw new InvalidRequestError(
        `Invalid n ${request.n} for Z.AI image generation — upstream IGNORES n entirely (live: n:2 → one ` +
          'image, n:0 → one BILLED image); n is served by sequential calls capped at 4, ~8–90s each — ' +
          'see docs/ZAI-API-GUIDE.md.'
      );
    }

    // size absent → the body omits `size` (upstream default 1280x1280
    // glm-image / 1024x1024 cogview-4-250304). Present → snapped to the
    // model's preset table.
    const size = request.size ? translateZaiImageSize(request.size, request.providerModel) : undefined;
    const quality = request.quality;

    // Upstream IGNORES `n` and `response_format` silently (live-pinned) —
    // this shape is exact, never forward either.
    const body = {
      model: request.providerModel,
      prompt: request.prompt,
      ...(size ? { size } : {}),
      ...(quality ? { quality } : {})
    };

    const images: OpenAIImageData[] = [];
    let lastError: Error | undefined;
    let created: number | undefined;

    for (let i = 0; i < count; i++) {
      let response: Response;
      try {
        response = await this.fetchFn(`${this.baseUrl}${ZAI_IMAGE_GENERATION_PATH}`, {
          method: 'POST',
          headers: createZaiHeaders(credential),
          body: JSON.stringify(body)
        });
      } catch (error) {
        // gemini/nim's undici-cause unwrap: node's fetch surfaces a bare
        // "fetch failed" with the real reason (e.g. HeadersTimeoutError) on
        // error.cause — name the surface and unwrap the cause.
        const cause = error instanceof Error && error.cause instanceof Error ? ` (${error.cause.message})` : '';
        const detail = error instanceof Error ? error.message : String(error);
        lastError = new Error(`Zai image generation request failed: ${detail}${cause}`);
        continue;
      }

      if (!response.ok) {
        // One live envelope shape across ALL tiers:
        // {"error":{"code":"<string>","message":"<human text>"}} — the code
        // ("401" bad key / "1113" unfunded / "1214" size-quality / "1211"
        // unknown model) never surfaces separately; the message rides
        // verbatim.
        const text = await response.text();
        let message = text.slice(0, 200);
        try {
          const data = JSON.parse(text) as { error?: { message?: unknown } };
          if (typeof data.error?.message === 'string') {
            message = data.error.message;
          }
        } catch {
          // non-JSON error body — keep the raw-text slice
        }
        lastError = new Error(`Zai image generation failed (${response.status}): ${message}`);
        continue;
      }

      const text = await response.text();
      let data: ZaiImageGenerationResponse;
      try {
        data = JSON.parse(text) as ZaiImageGenerationResponse;
      } catch {
        lastError = new Error(`Zai image generation returned a non-JSON body: ${text.slice(0, 200)}`);
        continue;
      }

      // The FIRST successful response's numeric epoch `created` wins
      // (passthrough); non-numeric or absent falls back to local time at
      // return (gemini's synthesized-created precedent).
      if (created === undefined && typeof data.created === 'number') {
        created = data.created;
      }

      // Upstream returns exactly one image per call (live-pinned data[]
      // length 1) — every data[] entry with a non-empty string url is
      // scanned anyway.
      const items = (Array.isArray(data.data) ? data.data : []).filter(
        (item): item is { url: string } => typeof item.url === 'string' && item.url.length > 0
      );
      if (items.length === 0) {
        lastError = new Error(`Zai image generation returned no image: ${JSON.stringify(data).slice(0, 200)}`);
        continue;
      }

      for (const item of items) {
        if (request.responseFormat === 'url') {
          // 30-day PUBLIC mfile.z.ai URL — honored, live-fetchable, no auth.
          images.push({ url: item.url });
          continue;
        }
        // Default b64_json: server-side download with a PLAIN fetch — NO
        // auth headers (live-pinned public). The bytes are ALWAYS JPEG
        // regardless of the .png-looking URL and its content-type image/png
        // (live-pinned; no output_format knob), and every image carries
        // Z.AI's watermark (_watermark filenames). The mfile store is
        // eventually consistent — the URL is issued before the bytes land
        // (live t+0 404 "file not exist", settled by ~4s) — so a 404 is
        // retried on a short backoff before it is treated as a failure.
        let download: Response;
        for (let attempt = 0; ; attempt++) {
          download = await this.fetchFn(item.url);
          if (
            download.ok ||
            download.status !== 404 ||
            attempt >= ZAI_IMAGE_DOWNLOAD_ATTEMPTS - 1
          ) {
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, ZAI_IMAGE_DOWNLOAD_RETRY_DELAY_MS));
        }
        if (!download.ok) {
          lastError = new Error(
            `Zai image download failed (${download.status}): ${(await download.text()).slice(0, 200)}`
          );
          continue;
        }
        images.push({ b64_json: Buffer.from(await download.arrayBuffer()).toString('base64') });
      }
    }

    // Partial-result precedent: keep earlier successes, never pad; nothing
    // succeeded → surface the LAST recorded error.
    if (images.length === 0 && lastError) {
      throw lastError;
    }

    return { created: created ?? Math.floor(this.now() / 1000), data: images };
  }

  /**
   * ASR on Z.AI's PAYG open platform (audio Phase 2, roadmap spec #9;
   * live-pinned on the funded key 2026-10-27): multipart
   * `{model, stream:false, file}` on POST /api/paas/v4/audio/transcriptions
   * — audio ≤30s / ≤25MB (the route's 25MB cap covers the byte ceiling; the
   * 30s length limit is upstream's, surfaced verbatim when tripped). The
   * reply is already OpenAI-shaped — `{text, usage:{completion_tokens,
   * prompt_tokens, prompt_tokens_details}, created, id, request_id}` — and
   * passes through on json/verbose_json (NO words/segments: text extracts
   * `{text}` locally, srt/vtt honest-400 naming the gap). language/prompt/
   * temperature are not in the dialect (honest 400). `stream` is always
   * sent false (the true shape is SSE — non-goal). glm-asr-2512 is the only
   * model; no hosted TTS exists on api.z.ai (GLM-TTS is open-weights only).
   */
  async speechTranscription(request: ProviderTranscriptionRequest): Promise<OpenAITranscriptionResponse> {
    const credential = assertZaiCredential(request.credential);

    const format = request.responseFormat ?? 'json';
    if (format === 'srt' || format === 'vtt') {
      throw new InvalidRequestError(
        `Z.AI transcription cannot produce "${format}" — glm-asr-2512 answers a plain transcript with no ` +
          'timestamps (no words/segments in the envelope). Use json or text — see docs/ZAI-API-GUIDE.md.'
      );
    }

    if (request.language !== undefined || request.prompt !== undefined || request.temperature !== undefined) {
      throw new InvalidRequestError(
        'Z.AI transcription does not support "language", "prompt", or "temperature" — the multipart dialect takes ' +
          'exactly {model, stream, file} (custom dictionaries are a console-side feature) — see docs/ZAI-API-GUIDE.md.'
      );
    }

    const form = new FormData();
    form.append('model', request.providerModel);
    form.append('stream', 'false');
    // Copy-wrapped so the Blob part is Uint8Array<ArrayBuffer> (the hub
    // type's buffer is ArrayBufferLike, which Blob rejects).
    form.append(
      'file',
      new Blob([new Uint8Array(request.file.data)], {
        type: request.file.contentType ?? 'application/octet-stream'
      }),
      request.file.filename ?? 'audio'
    );

    const response = await this.fetchFn(`${this.baseUrl}${ZAI_TRANSCRIPTION_PATH}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${credential.value}` },
      body: form
    });

    if (!response.ok) {
      // Same {"error":{code,message}} envelope as the image lane — the
      // message surfaces verbatim (the image-round mapping).
      const text = await response.text();
      let message = text.slice(0, 200);
      try {
        const data = JSON.parse(text) as { error?: { message?: unknown } };
        if (typeof data.error?.message === 'string') {
          message = data.error.message;
        }
      } catch {
        // non-JSON error body — keep the raw-text slice
      }
      throw new Error(`Zai transcription failed (${response.status}): ${message}`);
    }

    const data = (await response.json()) as { text?: unknown };
    if (typeof data.text !== 'string') {
      throw new Error(`Zai transcription returned no text: ${JSON.stringify(data).slice(0, 200)}`);
    }
    if (format === 'text') {
      return { text: data.text };
    }
    return data as OpenAITranscriptionResponse;
  }
}

export function snapZaiImageSize(width: number, height: number, presets: readonly string[]): string {
  // EXACT string match wins — a requested WxH already on the table passes
  // through untouched.
  const exact = `${width}x${height}`;
  if (presets.includes(exact)) {
    return exact;
  }
  // Log-space nearest over the table parsed as W/H ratios — each preset
  // becomes a numeric candidate and the winner minimizes
  // |log(W/H) - log(candidate)|; ascending scan with <= so ties resolve to
  // the LATER entry (grok/gemini snap precedent).
  const logRatio = Math.log(width / height);
  let best: string = presets[0];
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const preset of presets) {
    const [w, h] = preset.split('x').map(Number);
    const distance = Math.abs(Math.log(w / h) - logRatio);
    if (distance <= bestDistance) {
      best = preset;
      bestDistance = distance;
    }
  }
  return best;
}

function translateZaiImageSize(size: string, providerModel: string): string {
  const match = /^(\d+)x(\d+)$/.exec(size.trim());
  if (!match || Number(match[1]) === 0 || Number(match[2]) === 0) {
    throw new InvalidRequestError(
      `Invalid size "${size}" for Z.AI image generation — expected "WxH" (e.g. "1024x1024"); ` +
        'every size snaps log-space to the nearest preset in the model\'s table — glm-image\'s 7-value ' +
        'preset set or cogview-4-250304\'s 7-value set — see docs/ZAI-API-GUIDE.md.'
    );
  }

  // cogview-4-250304 — or ANY id starting cogview — snaps over the cogview
  // table; everything else (the glm-image lane) over the glm table.
  const presets = providerModel.startsWith('cogview') ? ZAI_COGVIEW_IMAGE_SIZES : ZAI_GLM_IMAGE_SIZES;
  return snapZaiImageSize(Number(match[1]), Number(match[2]), presets);
}

export function createZaiHeaders(credential: ProviderCredential): Record<string, string> {
  // Bearer carries the PAYG open-platform key (Z.AI console) — NOT the
  // Coding-Plan key (ZAI_SUBSCRIPTION_API_KEY) and NOT the sidecar password
  // (ZAI_WEB_API_KEY).
  return {
    authorization: `Bearer ${credential.value}`,
    'content-type': 'application/json'
  };
}

function assertZaiCredential(credential: ProviderCredential | undefined): ProviderCredential {
  if (credential?.type === 'api-key' && credential.value) {
    return credential;
  }

  throw new ProviderCredentialMissingError(
    'Z.AI credentials are missing. Set ZAI_API_KEY to a PAYG API key from the Z.AI console ' +
      '(z.ai manage-apikey) and keep the account balance topped up — this is NOT the ' +
      'ZAI_SUBSCRIPTION_API_KEY coding-plan key — before using this provider ' +
      '(see docs/ZAI-API-GUIDE.md).'
  );
}
