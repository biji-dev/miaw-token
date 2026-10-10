import { InvalidRequestError, ProviderCredentialMissingError } from './errors.js';
import type {
  OpenAIImageData,
  OpenAIImagesResponse,
  ProviderAdapter,
  ProviderCredential,
  ProviderImageGenerationRequest,
  ProviderModelListRequest
} from './types.js';

export const GEMINI_PROVIDER_ID = 'gemini';
export const GEMINI_DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com';
// Curated image trio (live on /v1beta/models 2026-10-11). The dynamic sync
// filters listModels to EXACTLY these ids — the other 5 upstream image ids
// (gemini-2.5-flash-image, gemini-3-pro-image-preview, nano-banana-pro-preview,
// gemini-3.1-flash-image(-preview)) stay un-curated: nano-banana-pro-preview
// carries no "image" substring and would misclassify under the playground's
// id-pattern fallback (roadmap decision #6/#7 — statics, not filter loosening).
export const GEMINI_CURATED_IMAGE_MODELS = [
  'gemini-nano-banana-2.1',
  'gemini-3-pro-image',
  'gemini-3.1-flash-lite-image'
] as const;
// The upstream 400 message enumerates all 14 supported aspect ratios verbatim.
export const GEMINI_IMAGE_ASPECT_RATIOS = [
  '1:8', '1:4', '9:16', '2:3', '3:4', '4:5', '1:1',
  '5:4', '4:3', '3:2', '16:9', '21:9', '4:1', '8:1'
] as const; // ascending by W:H value — snap ties go to the LATER (larger) entry
export const GEMINI_IMAGE_MAX_N = 4; // server-side sequential loop cap (decision #5)
// 1K-only model — 2K/4K upstream answers a misleading 404 not_found.
export const GEMINI_IMAGE_1K_ONLY_MODEL = 'gemini-3.1-flash-lite-image';

type FetchLike = typeof fetch;

export interface GeminiProviderOptions {
  /** Generative Language base URL override (defaults to https://generativelanguage.googleapis.com). */
  baseUrl?: string;
  fetch?: FetchLike;
  now?: () => number;
}

// Interactions response (live-probed 2026-10-11): steps[] items are
// {type:'thought', signature} or {type:'model_output', content:[…]}; image
// bytes ride content[] blocks {type:'image', data:<base64>, mime_type}.
interface GeminiInteractionContentBlock {
  type?: unknown;
  data?: unknown;
}

interface GeminiInteractionStep {
  type?: unknown;
  content?: GeminiInteractionContentBlock[];
}

interface GeminiInteractionResponse {
  status?: unknown;
  steps?: GeminiInteractionStep[];
}

/**
 * Surface-scoped connector (roadmap spec #7): imageGeneration + listModels
 * only, NO chat methods — the ProviderAdapter interface makes every method
 * optional (openai-subscription's image-alias is the surface-scoped
 * precedent). Auth is the x-goog-api-key header, never Bearer.
 */
export class GeminiProvider implements ProviderAdapter {
  readonly id = GEMINI_PROVIDER_ID;
  private readonly baseUrl: string;
  private readonly fetchFn: FetchLike;
  private readonly now: () => number;

  constructor(options: GeminiProviderOptions = {}) {
    this.baseUrl = (options.baseUrl ?? GEMINI_DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.fetchFn = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
  }

  /**
   * Image generation on Google's Generative Language Interactions API
   * (POST /v1beta/interactions). The request body is STRICT-schema upstream
   * (any unknown field → 400 "Unknown parameter …"), so exactly
   * model/input/response_format is sent. One image per interaction
   * (~10–40s each): n>1 loops sequentially (cap 4, partial results never
   * padded) with an early break once enough images are collected — one
   * interaction may interleave multiple image blocks and paid bytes are
   * never dropped. size "WxH" translates to response_format's aspect_ratio
   * (log-space snap over the upstream's 14-value set) + image_size
   * ('1K'|'2K'|'4K' from the long edge); an absent size omits BOTH keys
   * (upstream default 1K, model-default near-16:9 — no latency penalty,
   * unlike nim's slow lane). Output is JPEG-only, always requested
   * explicitly. Responses scan ALL steps for image blocks (live: thought →
   * text-only output, thought → image output — multiple model_output steps
   * per interaction). gemini-3.1-flash-lite-image generates at 1K only —
   * its 2K/4K lane answers a misleading upstream 404 not_found, pre-empted
   * here with an honest local 400. Both upstream error envelope shapes
   * (interactions string-code and classic googleapis code+status) surface
   * their message verbatim.
   */
  async imageGeneration(request: ProviderImageGenerationRequest): Promise<OpenAIImagesResponse> {
    const credential = assertGeminiCredential(request.credential);

    if (request.quality !== undefined) {
      throw new InvalidRequestError(
        'Gemini image generation does not support the "quality" parameter — the Interactions API exposes ' +
          'no quality knob (thinking_level is a provider constant, billed by default per the roadmap pin). ' +
          'Express size as "WxH" — the aspect snaps log-space over the 14-value ratio set and the size tier ' +
          'comes from the long edge (1K/2K/4K) — see docs/GEMINI-GUIDE.md.'
      );
    }

    if (request.responseFormat === 'url') {
      throw new InvalidRequestError(
        'Gemini image generation does not support response_format "url" — the Interactions envelope returns ' +
          'inline base64 only (no URL is ever produced). The gateway default b64_json passes the bytes ' +
          'through — see docs/GEMINI-GUIDE.md.'
      );
    }

    if (request.outputFormat !== undefined && request.outputFormat !== 'jpeg') {
      throw new InvalidRequestError(
        `Invalid output_format "${request.outputFormat}" for Gemini image generation — the upstream validates ` +
          'response_format.mime_type and accepts exactly "image/jpeg" (a png request 400s upstream with ' +
          '"Supported values: \'image/jpeg\'"); the body always requests image/jpeg explicitly — ' +
          'see docs/GEMINI-GUIDE.md.'
      );
    }

    const count = request.n ?? 1;
    if (!Number.isInteger(count) || count < 1 || count > GEMINI_IMAGE_MAX_N) {
      throw new InvalidRequestError(
        `Invalid n ${request.n} for Gemini image generation — one image per interaction (~10–40s each); ` +
          'n is served by sequential calls capped at 4 — see docs/GEMINI-GUIDE.md.'
      );
    }

    // size absent → BOTH response_format keys omitted (upstream default 1K,
    // model-default near-16:9 — no latency penalty observed, unlike nim's
    // slow lane). Present → translated, then flash-lite's 2K/4K lane is
    // pre-empted with an honest local 400 (upstream answers a misleading
    // 404 "Requested entity was not found").
    const translated = request.size ? translateGeminiImageSize(request.size) : undefined;
    if (
      translated &&
      request.providerModel === GEMINI_IMAGE_1K_ONLY_MODEL &&
      translated.longEdge >= 2048
    ) {
      throw new InvalidRequestError(
        `Invalid size "${request.size}" for ${GEMINI_IMAGE_1K_ONLY_MODEL} — this model generates at 1K only ` +
          '(its 2K/4K lane 404s upstream with a misleading "Requested entity was not found"); cap the long ' +
          'edge under 2048 (1K tier) — see docs/GEMINI-GUIDE.md.'
      );
    }

    // Strict-schema upstream: any unknown field is a 400 — this shape is exact.
    const body = {
      model: request.providerModel,
      input: [{ type: 'text', text: request.prompt }],
      response_format: {
        type: 'image',
        mime_type: 'image/jpeg',
        ...(translated
          ? { aspect_ratio: translated.aspectRatio, image_size: translated.imageSize }
          : {})
      }
    };

    const images: OpenAIImageData[] = [];
    let lastError: Error | undefined;

    for (let i = 0; i < count && images.length < count; i++) {
      let response: Response;
      try {
        response = await this.fetchFn(`${this.baseUrl}/v1beta/interactions`, {
          method: 'POST',
          headers: createGeminiHeaders(credential),
          body: JSON.stringify(body)
        });
      } catch (error) {
        // nim's undici-cause unwrap: node's fetch surfaces a bare "fetch
        // failed" with the real reason (e.g. HeadersTimeoutError) on
        // error.cause — name the surface and unwrap the cause.
        const cause = error instanceof Error && error.cause instanceof Error ? ` (${error.cause.message})` : '';
        const detail = error instanceof Error ? error.message : String(error);
        lastError = new Error(`Gemini image generation request failed: ${detail}${cause}`);
        continue;
      }

      if (!response.ok) {
        // Two live envelope shapes, both mapped: interactions errors carry a
        // string code ({"error":{"message":…,"code":"invalid_request"|"not_found"|…}}),
        // classic googleapis errors (bad key) a numeric code + status
        // ({"error":{"code":400,"message":"API key not valid…","status":"INVALID_ARGUMENT"}}).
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
        lastError = new Error(`Gemini image generation failed (${response.status}): ${message}`);
        continue;
      }

      const text = await response.text();
      let data: GeminiInteractionResponse;
      try {
        data = JSON.parse(text) as GeminiInteractionResponse;
      } catch {
        lastError = new Error(`Gemini image generation returned a non-JSON body: ${text.slice(0, 200)}`);
        continue;
      }

      // Multiple model_output steps per interaction (live: thought →
      // text-only output, thought → image output) — scan ALL steps and
      // collect EVERY image block; interleaved text blocks are skipped.
      const before = images.length;
      for (const step of data.steps ?? []) {
        if (step.type !== 'model_output') {
          continue;
        }
        for (const block of step.content ?? []) {
          if (block.type === 'image' && typeof block.data === 'string' && block.data.length > 0) {
            images.push({ b64_json: block.data });
          }
        }
      }

      if (images.length === before) {
        lastError = new Error(
          `Gemini image generation returned no image (interaction status ${String(
            data.status ?? 'unknown'
          )}): ${JSON.stringify(data).slice(0, 200)}`
        );
      }
    }

    // Partial-result precedent: keep earlier successes, never pad; nothing
    // succeeded → surface the LAST recorded error.
    if (images.length === 0 && lastError) {
      throw lastError;
    }

    // Upstream `created` is an ISO string — the OpenAI shape wants epoch
    // seconds, synthesized locally.
    return { created: Math.floor(this.now() / 1000), data: images };
  }

  async listModels(request: ProviderModelListRequest): Promise<string[]> {
    if (!request.credential) {
      return [];
    }

    const response = await this.fetchFn(`${this.baseUrl}/v1beta/models?pageSize=1000`, {
      headers: createGeminiHeaders(request.credential)
    });

    if (!response.ok) {
      throw new Error(`Gemini model list failed (${response.status}): ${(await response.text()).slice(0, 200)}`);
    }

    const data = (await response.json()) as { models?: Array<{ name?: unknown }> };
    // Curated-only filter (see the comment on GEMINI_CURATED_IMAGE_MODELS —
    // the other 5 upstream image ids stay un-curated): the statics in
    // models.ts are the catalog; this keeps /models honest about what routes.
    const curated = GEMINI_CURATED_IMAGE_MODELS as readonly string[];
    return (data.models ?? [])
      .map((model) => (typeof model.name === 'string' ? model.name.replace(/^models\//, '') : undefined))
      .filter((id): id is string => id !== undefined && curated.includes(id));
  }
}

export function snapGeminiImageAspectRatio(width: number, height: number): string {
  // Log-space nearest over the 14-value set — each entry parses to a numeric
  // W/H ratio and the winner minimizes |log(W/H) - log(candidate)|;
  // ascending scan with <= so ties resolve to the LATER (larger) candidate
  // (grok's never-undersize snap precedent, adapted to ratios).
  const logRatio = Math.log(width / height);
  let best: string = GEMINI_IMAGE_ASPECT_RATIOS[0];
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const candidate of GEMINI_IMAGE_ASPECT_RATIOS) {
    const [w, h] = candidate.split(':').map(Number);
    const distance = Math.abs(Math.log(w / h) - logRatio);
    if (distance <= bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}

function translateGeminiImageSize(size: string): {
  aspectRatio: string;
  imageSize: '1K' | '2K' | '4K';
  longEdge: number;
} {
  const match = /^(\d+)x(\d+)$/.exec(size.trim());
  if (!match || Number(match[1]) === 0 || Number(match[2]) === 0) {
    throw new InvalidRequestError(
      `Invalid size "${size}" for Gemini image generation — expected "WxH" (e.g. "1024x1024"); ` +
        'the aspect snaps log-space over the 14-value ratio set and the size tier comes from the long edge ' +
        '(≥4096 → "4K", ≥2048 → "2K", else "1K") — see docs/GEMINI-GUIDE.md.'
    );
  }

  const width = Number(match[1]);
  const height = Number(match[2]);
  const longEdge = Math.max(width, height);
  return {
    aspectRatio: snapGeminiImageAspectRatio(width, height),
    imageSize: longEdge >= 4096 ? '4K' : longEdge >= 2048 ? '2K' : '1K',
    longEdge
  };
}

export function createGeminiHeaders(credential: ProviderCredential): Record<string, string> {
  // The Interactions API takes the key in the x-goog-api-key header —
  // never Bearer.
  return {
    'x-goog-api-key': credential.value,
    'content-type': 'application/json'
  };
}

function assertGeminiCredential(credential: ProviderCredential | undefined): ProviderCredential {
  if (credential?.type === 'api-key' && credential.value) {
    return credential;
  }

  throw new ProviderCredentialMissingError(
    'Gemini credentials are missing. Set GEMINI_API_KEY to an API key from ' +
      'aistudio.google.com (Google AI Studio) before using this provider ' +
      '(see docs/GEMINI-GUIDE.md).'
  );
}
