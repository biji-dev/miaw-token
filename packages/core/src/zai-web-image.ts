import { InvalidRequestError } from './errors.js';
import type {
  OpenAIImageData,
  OpenAIImagesResponse,
  ProviderImageGenerationRequest
} from './types.js';

export interface ZaiWebImageBridgeOptions {
  /** Resolves the chat.z.ai bearer (env ZAI_TOKEN or .zai-web-token.env). */
  tokenSource: () => Promise<string | undefined>;
  /** Test seam; defaults to global fetch. */
  fetchImpl?: typeof fetch;
  /** Epoch-millis clock for `created` synthesis; defaults to Date.now. */
  now?: () => number;
}

// Live-verified 2026-10-10 (see docs/ZAI-WEB-GUIDE.md): the slashless
// /api/v1/z-image/auth path now 307-redirects to the trailing-slash one, and
// plain HTTP clients do not follow — both auth calls pin the slash.
const ZAI_IMAGE_AUTH_START_URL = 'https://image.z.ai/api/v1/z-image/auth/';
const ZAI_IMAGE_AUTH_EXCHANGE_URL = 'https://image.z.ai/api/v1/z-image/auth/';
const ZAI_OAUTH_AUTHORIZE_URL = 'https://chat.z.ai/api/oauth/authorize';
const ZAI_IMAGE_GENERATE_URL = 'https://image.z.ai/api/proxy/images/generate';

/** image.z.ai's exact ratio set (live probes; the reference TUI's VALID_RATIOS). */
const ZAI_WEB_IMAGE_RATIOS = ['9:16', '9:21', '21:9', '16:9', '3:4', '1:1', '4:3'] as const;

/** The upstream generate envelope — errors ride in-band `code` beside HTTP status. */
interface ZaiWebGenerateEnvelope {
  code?: unknown;
  message?: unknown;
  data?: { image?: { image_url?: unknown } };
}

type ZaiWebCallOutcome =
  | { kind: 'ok'; imageUrl: string }
  | { kind: 'unauthorized'; error: Error }
  | { kind: 'failed'; error: Error };

/** The chat.z.ai authorize envelope — rejection rides in-band on HTTP 200. */
interface ZaiWebApproveEnvelope {
  redirect_url?: unknown;
  error?: unknown;
  message?: unknown;
}

/** The image.z.ai token-exchange envelope. */
interface ZaiWebTokenEnvelope {
  code?: unknown;
  data?: { auth_token?: unknown } | null;
}

/**
 * image.z.ai "Z-Image" bridge — OAuth-mints an image.z.ai session from the
 * chat.z.ai bearer (in-memory cache, 401 → re-mint once → retry), then loops
 * sequential single-image generate calls. Attached onto the zai-web
 * OpenAIProvider instance in providers.ts (it overrides the inherited
 * sidecar-path method, which must never receive image traffic).
 */
export function createZaiWebImageGeneration(
  options: ZaiWebImageBridgeOptions
): (request: ProviderImageGenerationRequest) => Promise<OpenAIImagesResponse> {
  const fetchFn = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  // Minted image.z.ai session — in-memory only, never persisted. Exact mint
  // TTL is unknown upstream, so any 401 drops it and re-mints.
  let cachedSession: { token: string } | undefined;

  const mintSession = async (): Promise<string> => {
    const bearer = await options.tokenSource();
    if (!bearer) {
      throw new Error(
        'zai-web image generation is not configured — no chat.z.ai session token ' +
          '(set ZAI_TOKEN or .zai-web-token.env; see docs/ZAI-WEB-GUIDE.md)'
      );
    }
    const token = await authenticateViaOAuth(bearer, fetchFn);
    cachedSession = { token };
    return token;
  };

  return async (request) => {
    if (request.quality !== undefined) {
      throw new InvalidRequestError(
        'Zai-web image generation does not support the "quality" parameter — Z-Image has no quality knob. ' +
          'Express size as "WxH": the gateway translates it to ratio (9:16, 9:21, 21:9, 16:9, 3:4, 1:1, 4:3) ' +
          'and resolution (1K/2K from the long edge) — see docs/ZAI-WEB-GUIDE.md.'
      );
    }

    const count = request.n ?? 1;
    if (!Number.isInteger(count) || count < 1 || count > 4) {
      throw new InvalidRequestError(
        `Invalid n ${request.n} for Zai-web image generation — ` +
          'image.z.ai returns one image per call (~50s each at 1K); n is served by sequential calls capped at 4.'
      );
    }

    const { ratio, resolution } = request.size
      ? translateZaiWebImageSize(request.size)
      : { ratio: undefined, resolution: undefined };

    // No `model` field upstream. Omitting both ratio and resolution is valid —
    // upstream defaults to 1:1 @ 1K (live-proven 2026-10-10). Watermark kept
    // (the reference default; not a gateway param).
    const body = {
      prompt: request.prompt,
      ...(ratio ? { ratio } : {}),
      ...(resolution ? { resolution } : {}),
      rm_label_watermark: true
    };

    const data: OpenAIImageData[] = [];
    let lastError: Error | undefined;

    for (let i = 0; i < count; i++) {
      let session = cachedSession?.token ?? (await mintSession());
      let outcome = await generateOnce(session, body, fetchFn);
      if (outcome.kind === 'unauthorized') {
        // Re-mint ONCE, retry this call once. Still 401 → auth is dead, the
        // remaining items are pointless: abort the whole request with the
        // honest message (the retried call is never retried again).
        session = await mintSession();
        outcome = await generateOnce(session, body, fetchFn);
        if (outcome.kind === 'unauthorized') {
          throw new Error(
            'Zai-web image generation: session token still rejected after refresh (401) — ' +
              'the chat.z.ai bearer may be expired; re-extract ZAI_TOKEN. ' +
              outcome.error.message
          );
        }
      }
      if (outcome.kind === 'failed') {
        // Per-item failure: record it and keep issuing the remaining calls —
        // a later item may succeed (partial-result precedent, OR short-data:
        // never padded). Only the still-401-after-refresh state aborts.
        lastError = outcome.error;
        continue;
      }

      const materialized = await materializeImage(outcome.imageUrl, request.responseFormat, fetchFn);
      if (!materialized.ok) {
        // Download failure = item failure, same record-and-continue semantics.
        lastError = materialized.error;
        continue;
      }
      data.push(materialized.image);
    }

    // Partial-result precedent: keep earlier successes, never pad; nothing
    // succeeded → surface the LAST recorded error.
    if (data.length === 0 && lastError) {
      throw lastError;
    }

    // Upstream carries no created epoch — synthesized locally.
    return { created: Math.floor(now() / 1000), data };
  };
}

/** Proxy URL handed to clients / used for server-side downloads — the raw OSS
 *  `image_url` 403s for external callers (dead signing key, live-verified
 *  2026-10-10); the site's own _next/image passthrough serves the bytes. */
export function buildZaiWebProxyImageUrl(imageUrl: string): string {
  return `https://image.z.ai/_next/image?url=${encodeURIComponent(imageUrl)}&w=2048&q=75`;
}

async function generateOnce(
  sessionToken: string,
  body: Record<string, unknown>,
  fetchFn: typeof fetch
): Promise<ZaiWebCallOutcome> {
  let response: Response;
  try {
    response = await fetchFn(ZAI_IMAGE_GENERATE_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: `session=${sessionToken}` },
      body: JSON.stringify(body)
    });
  } catch (error) {
    return { kind: 'failed', error: toError(error) };
  }

  const text = await response.text();
  let json: ZaiWebGenerateEnvelope | null = null;
  try {
    json = JSON.parse(text) as ZaiWebGenerateEnvelope;
  } catch {
    // Non-JSON body — falls through to the failure paths (excerpt rides along).
  }

  // Unauthorized rides BOTH an HTTP 401 and an in-band code 401 on HTTP 200.
  if (response.status === 401 || json?.code === 401) {
    return {
      kind: 'unauthorized',
      error: new Error(`Zai-web image generation failed (${response.status}): ${text.slice(0, 200)}`)
    };
  }
  if (!response.ok || !json || json.code !== 200) {
    return {
      kind: 'failed',
      error: new Error(`Zai-web image generation failed (${response.status}): ${text.slice(0, 200)}`)
    };
  }

  const imageUrl = json.data?.image?.image_url;
  if (typeof imageUrl !== 'string' || imageUrl.length === 0) {
    // Success envelope with the one field we need absent — name it explicitly.
    return {
      kind: 'failed',
      error: new Error(
        `Zai-web image generation response missing data.image.image_url: ${text.slice(0, 200)}`
      )
    };
  }
  return { kind: 'ok', imageUrl };
}

async function materializeImage(
  imageUrl: string,
  responseFormat: ProviderImageGenerationRequest['responseFormat'],
  fetchFn: typeof fetch
): Promise<{ ok: true; image: OpenAIImageData } | { ok: false; error: Error }> {
  const proxyUrl = buildZaiWebProxyImageUrl(imageUrl);
  // Default/b64_json: the gateway downloads server-side so clients never touch
  // the OSS URL. 'url' mode surfaces the proxy URL — no fetch of our own.
  if (responseFormat === 'url') {
    return { ok: true, image: { url: proxyUrl } };
  }

  try {
    const download = await fetchFn(proxyUrl);
    if (!download.ok) {
      const text = await download.text();
      return {
        ok: false,
        error: new Error(`Zai-web image download failed (${download.status}): ${text.slice(0, 200)}`)
      };
    }
    const bytes = await download.arrayBuffer();
    return { ok: true, image: { b64_json: Buffer.from(bytes).toString('base64') } };
  } catch (error) {
    return { ok: false, error: toError(error) };
  }
}

/**
 * Port of the vendored reference's authenticateViaOAuth (image-gen.js), live
 * re-verified 2026-10-10: same steps, same tolerance for the authorization URL
 * at top level or `data.url`, same raw-state/decoded-redirect_uri split — plus
 * the trailing-slash fix on the exchange call.
 */
async function authenticateViaOAuth(zaiToken: string, fetchFn: typeof fetch): Promise<string> {
  // Step 1: image.z.ai hands out the chat.z.ai authorization URL (no auth).
  const authUrlResponse = await fetchFn(ZAI_IMAGE_AUTH_START_URL, {
    headers: { 'content-type': 'application/json' }
  });
  if (!authUrlResponse.ok) {
    throw new Error(`Could not get authorization URL (HTTP ${authUrlResponse.status})`);
  }
  const authUrlText = await authUrlResponse.text();
  let authUrl: string | null = null;
  try {
    const parsed = JSON.parse(authUrlText) as { url?: unknown; data?: { url?: unknown } | null };
    if (typeof parsed?.url === 'string' && parsed.url) {
      authUrl = parsed.url;
    } else if (typeof parsed?.data?.url === 'string' && parsed.data.url) {
      authUrl = parsed.data.url;
    }
  } catch {
    // Fall back to the reference's regex extraction below.
  }
  if (!authUrl) {
    const match = authUrlText.match(/"url":"([^"]*)"/);
    if (match) {
      authUrl = match[1].replace(/\\u0026/g, '&');
    }
  }
  if (!authUrl) {
    throw new Error(`No authorization URL in response: ${authUrlText.slice(0, 200)}`);
  }

  // Step 2: client_id and state stay raw (percent-encoded); only redirect_uri
  // is decoded — matching the verified reference implementation.
  const pick = (param: string): string | null =>
    authUrl?.match(new RegExp(`${param}=([^&]*)`))?.[1] ?? null;
  const clientId = pick('client_id');
  const state = pick('state');
  let redirectUri = pick('redirect_uri');
  if (redirectUri) {
    try {
      redirectUri = decodeURIComponent(redirectUri);
    } catch {
      // Keep raw when it is not valid percent-encoding.
    }
  }
  if (!clientId || !state || !redirectUri) {
    throw new Error(`Authorization URL is missing required parameters: ${authUrl}`);
  }

  // Step 3: approve on chat.z.ai with the ZAI_TOKEN bearer.
  const formBody = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    state,
    response_type: 'code',
    action: 'approve'
  }).toString();
  const approveResponse = await fetchFn(ZAI_OAUTH_AUTHORIZE_URL, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${zaiToken}`,
      'content-type': 'application/x-www-form-urlencoded'
    },
    body: formBody
  });
  if (approveResponse.status === 401 || approveResponse.status === 403) {
    throw new Error(
      `ZAI_TOKEN was rejected by chat.z.ai (HTTP ${approveResponse.status}) — it may be expired or invalid`
    );
  }
  if (!approveResponse.ok) {
    throw new Error(
      `Authorization failed (HTTP ${approveResponse.status}): ${(await approveResponse.text()).slice(0, 200)}`
    );
  }
  const approveText = await approveResponse.text();
  let approveJson: ZaiWebApproveEnvelope | null = null;
  try {
    approveJson = JSON.parse(approveText) as ZaiWebApproveEnvelope;
  } catch {
    // Handled below.
  }
  const redirectUrl =
    typeof approveJson?.redirect_url === 'string' ? approveJson.redirect_url : null;
  if (!redirectUrl) {
    // chat.z.ai answers HTTP 200 with an in-band error when the bearer is rejected.
    if (approveJson && (approveJson.error || approveJson.message)) {
      const errorText = typeof approveJson.error === 'string' ? approveJson.error : 'error';
      const messageText =
        typeof approveJson.message === 'string' ? ` — ${approveJson.message}` : '';
      throw new Error(
        `ZAI_TOKEN was rejected by chat.z.ai: ${errorText}${messageText} (token may be expired or invalid)`
      );
    }
    throw new Error(`No redirect_url in authorization response: ${approveText.slice(0, 200)}`);
  }

  // Step 4: pull the authorization code out of the redirect URL.
  let code: string | null = null;
  try {
    code = new URL(redirectUrl).searchParams.get('code');
  } catch {
    // Fall back to the reference's regex below.
  }
  if (!code) {
    const match = redirectUrl.match(/code=([^&]+)/);
    if (match) {
      code = match[1];
    }
  }
  if (!code) {
    throw new Error(`No authorization code in redirect URL: ${redirectUrl}`);
  }

  // Step 5: exchange the code for the image.z.ai session token. TRAILING
  // SLASH — the slashless path 307-redirects (the vendored script dies here).
  const tokenResponse = await fetchFn(ZAI_IMAGE_AUTH_EXCHANGE_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code })
  });
  const tokenText = await tokenResponse.text();
  if (!tokenResponse.ok) {
    throw new Error(`Token exchange failed (HTTP ${tokenResponse.status}): ${tokenText.slice(0, 200)}`);
  }
  let tokenJson: ZaiWebTokenEnvelope | null = null;
  try {
    tokenJson = JSON.parse(tokenText) as ZaiWebTokenEnvelope;
  } catch {
    // Handled below.
  }
  const authToken =
    typeof tokenJson?.data?.auth_token === 'string' ? tokenJson.data.auth_token : null;
  if (!authToken || (tokenJson && tokenJson.code !== undefined && tokenJson.code !== 200)) {
    throw new Error(`Token exchange unsuccessful: ${tokenText.slice(0, 200)}`);
  }
  return authToken;
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

// Z-Image's documented WxH translation: log-space nearest-ratio snap against
// the live-verified 7-value set, resolution from the long edge (minimax
// pattern). Zero dimensions are rejected before the log — log(0) would
// silently snap to an arbitrary ratio.
function translateZaiWebImageSize(size: string): { ratio: string; resolution: '1K' | '2K' } {
  const match = /^(\d+)x(\d+)$/.exec(size.trim());
  if (!match || Number(match[1]) === 0 || Number(match[2]) === 0) {
    throw new InvalidRequestError(
      `Invalid size "${size}" for Zai-web image generation — expected "WxH" (e.g. "1024x1024"); ` +
        'the gateway translates it to the nearest Z-Image ratio (9:16, 9:21, 21:9, 16:9, 3:4, 1:1, 4:3) ' +
        'and resolution (1K/2K from the long edge) — see docs/ZAI-WEB-GUIDE.md.'
    );
  }

  const width = Number(match[1]);
  const height = Number(match[2]);
  const logRatio = Math.log(width / height);
  const ratio = ZAI_WEB_IMAGE_RATIOS
    .map((candidate) => {
      const [a, b] = candidate.split(':').map(Number);
      return { ratio: candidate, distance: Math.abs(Math.log(a / b) - logRatio) };
    })
    .reduce((best, candidate) => (candidate.distance < best.distance ? candidate : best)).ratio;

  const longEdge = Math.max(width, height);
  const resolution: '1K' | '2K' = longEdge >= 2048 ? '2K' : '1K';
  return { ratio, resolution };
}
