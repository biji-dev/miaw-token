import { createHash } from 'node:crypto';

/**
 * The MiniMax Agent (agent.minimax.io) request-signing stack, clean-room
 * derived from the site's own production JS bundle (module build
 * `mavis-chat/prod-web-va-0.1.200`, chunk 99384-89390448ea86f873.js) and
 * byte-verified against live captured traffic, then live-proven with
 * freshly computed signatures (2026-10-05 — full derivation record in
 * docs/MINIMAX-WEB-RESEARCH.md). No third-party code was copied.
 *
 * Every API call carries four auth pieces:
 *  - `token` header: the JWT from localStorage._token
 *  - `token=` query param: a DIFFERENT rotating JWT (user_detail_agent.token)
 *  - `x-signature`: md5(unixSeconds + SALT + rawBody)
 *  - `yy`: md5(encodeURIComponent(urlString) + "_" + yyBody + md5(unixMs) + "ooui")
 *
 * This module is deliberately isolated and swappable: if the site ever
 * rotates the recipe (watch for 400 {"error":"invalid signature"}), only
 * this file changes — re-capture the bundle, re-derive, and update the
 * golden vectors in minimax-web-signature.test.ts.
 */

/** Static signature salt baked into the web bundle (churn risk — bundle grep confirms it). */
export const MINIMAX_WEB_SIGNATURE_SALT = 'I*7Cf%WZ#S&%1RlZJ&C2';
/** Static suffix appended inside the yy pre-image. */
export const MINIMAX_WEB_SIGNATURE_SUFFIX = 'ooui';

/**
 * Which call family a request belongs to — decides the param tail and the
 * URL scope inside the yy pre-image (both are server-enforced; the wrong
 * scope is an invalid signature):
 *  - `cloud`: /minimax-cloud/* on the agent host — relative URL, + region
 *  - `sse`: the message POST on agent-stream — ABSOLUTE URL, + region
 *  - `account`: /v1/api/* and /matrix/* — relative URL, NO region
 */
export type MinimaxWebSignFamily = 'cloud' | 'sse' | 'account';

/**
 * Fixed query-param order — load-bearing: yy digests the encoded URL, so
 * order is part of the signature. Mirrors the bundle's fingerprint-map
 * insertion order (device_platform … token, then client[, region]).
 */
export const MINIMAX_WEB_QUERY_ORDER = [
  'device_platform',
  'biz_id',
  'app_id',
  'version_code',
  'unix',
  'timezone_offset',
  'sys_language',
  'lang',
  'uuid',
  'device_id',
  'os_name',
  'browser_name',
  'device_memory',
  'cpu_core_num',
  'browser_language',
  'browser_platform',
  'user_id',
  'op_ticket',
  'screen_width',
  'screen_height',
  'token',
  'client',
  'region'
] as const;

/**
 * Fallback param values (the bundle's own defaults for a fresh browser
 * identity). Captured fingerprints override these per key.
 */
export const MINIMAX_WEB_FINGERPRINT_DEFAULTS: Record<string, string> = {
  device_platform: 'web',
  biz_id: '3',
  app_id: '3001',
  version_code: '22201',
  timezone_offset: '25200',
  sys_language: 'en',
  lang: 'en',
  os_name: 'macOS',
  browser_name: 'Chrome',
  device_memory: '16',
  cpu_core_num: '10',
  browser_language: 'en-US',
  browser_platform: 'MacIntel',
  screen_width: '1280',
  screen_height: '720',
  client: 'web',
  region: 'en'
};

export interface MinimaxWebSignInput {
  /** Scheme + host the request is sent to (e.g. https://agent.minimax.io). */
  origin: string;
  /** Request path starting with '/'. */
  path: string;
  method: string;
  /** Serialized JSON body ('' or undefined when none). */
  bodyString?: string;
  /** The header JWT (localStorage._token). */
  headerToken: string;
  /** The query-string JWT (user_detail_agent.token) — a different token. */
  queryToken: string;
  /** Captured identity params (user_id, uuid, device_id, screen, …). */
  fingerprint?: Record<string, string>;
  family: MinimaxWebSignFamily;
  /**
   * Endpoint-specific params that ride FIRST in the query (before the
   * fingerprint block), e.g. the agent list's limit=20 — the site's own
   * order, and they are inside the yy pre-image like every other param.
   */
  extraParams?: [string, string][];
  /** Epoch-ms clock, overridable for tests. */
  now?: () => number;
}

export interface MinimaxWebSignedRequest {
  /** The URL to actually fetch (synthetic params removed). */
  url: string;
  /** The four auth headers to merge into the fetch headers. */
  headers: {
    token: string;
    'x-timestamp': string;
    'x-signature': string;
    yy: string;
  };
  unixMs: number;
}

function md5(value: string): string {
  return createHash('md5').update(value, 'utf8').digest('hex');
}

/**
 * The bundle computes `Date.parse(new Date().toString())` — toString()
 * carries no milliseconds, so the clock reading is always floored to the
 * second (`…000`). Both the `unix` param and the yy time digest derive
 * from that single reading; do not "fix" this to raw Date.now().
 */
export function minimaxWebClockMs(now: () => number = Date.now): number {
  return Math.floor(now() / 1000) * 1000;
}

/**
 * Builds the ordered query pairs. `op_ticket` is the asymmetry trap: when
 * the account has no ticket (undefined in user_detail_agent), the SIGNED
 * string contains `op_ticket=undefined` (raw URLSearchParams stringifies
 * undefined) while the SENT URL drops it (the send path filters
 * null/undefined). Sign-with, send-without — replicated exactly.
 */
export function buildMinimaxWebQueryPairs(options: {
  unixMs: number;
  queryToken: string;
  fingerprint?: Record<string, string>;
  family: MinimaxWebSignFamily;
  extraParams?: [string, string][];
}): { signed: [string, string][]; sent: [string, string][] } {
  const { unixMs, queryToken, fingerprint = {}, family, extraParams = [] } = options;
  const withRegion = family === 'cloud' || family === 'sse';
  const signed: [string, string][] = [...extraParams];
  for (const key of MINIMAX_WEB_QUERY_ORDER) {
    let value: string | undefined;
    if (key === 'unix') {
      value = String(unixMs);
    } else if (key === 'token') {
      value = queryToken;
    } else if (key === 'region') {
      if (!withRegion) {
        continue;
      }
      value = fingerprint.region ?? MINIMAX_WEB_FINGERPRINT_DEFAULTS.region;
    } else if (key === 'user_id') {
      // The bundle always emits user_id (0 until realUserID is known) —
      // and an 18-digit real id must never round through a number.
      value = fingerprint.user_id ?? '0';
    } else if (key === 'op_ticket') {
      const ticket = fingerprint.op_ticket;
      if (ticket !== undefined) {
        signed.push([key, ticket]);
        continue;
      }
      // No ticket on the account: signed as the literal string
      // "undefined", omitted from the sent URL.
      signed.push([key, 'undefined']);
      continue;
    } else {
      value = fingerprint[key] ?? MINIMAX_WEB_FINGERPRINT_DEFAULTS[key];
    }
    if (value !== undefined) {
      signed.push([key, value]);
    }
  }
  const sent = signed.filter(([key]) => key !== 'op_ticket' || fingerprint.op_ticket !== undefined);
  return { signed, sent };
}

/** Signs one MiniMax Agent API request. */
export function signMinimaxWebRequest(input: MinimaxWebSignInput): MinimaxWebSignedRequest {
  const now = input.now ?? Date.now;
  const unixMs = minimaxWebClockMs(now);
  const unixSeconds = Math.floor(unixMs / 1000);
  const bodyString = input.bodyString ?? '';

  const { signed, sent } = buildMinimaxWebQueryPairs({
    unixMs,
    queryToken: input.queryToken,
    fingerprint: input.fingerprint,
    family: input.family,
    extraParams: input.extraParams
  });
  const qsSigned = new URLSearchParams(signed).toString();
  const qsSent = new URLSearchParams(sent).toString();
  const relative = `${input.path}?${qsSigned}`;

  // The yy pre-image URL scope is family-specific: the SSE message POST
  // (agent-stream host) signs the ABSOLUTE URL; everything else signs the
  // relative path + query. Server-enforced.
  const yyUrl = input.family === 'sse' ? `${input.origin}${relative}` : relative;

  // yyBody: JSON.stringify of the body STRING for POSTs with a body
  // (double-encoded — the bundle's yy module has no typeof check), '{}'
  // otherwise.
  const yyBody =
    input.method.toUpperCase() === 'POST' && bodyString.length > 0
      ? JSON.stringify(bodyString)
      : '{}';

  const yy = md5(
    `${encodeURIComponent(yyUrl)}_${yyBody}${md5(String(unixMs))}${MINIMAX_WEB_SIGNATURE_SUFFIX}`
  );
  const xSignature = md5(`${unixSeconds}${MINIMAX_WEB_SIGNATURE_SALT}${bodyString}`);

  return {
    url: `${input.origin}${input.path}?${qsSent}`,
    headers: {
      token: input.headerToken,
      'x-timestamp': String(unixSeconds),
      'x-signature': xSignature,
      yy
    },
    unixMs
  };
}

/** Generates the bundle's own fallback synthetic device id (8 digits). */
export function generateMinimaxWebDeviceId(): string {
  return String(10_000_000 + Math.floor(90_000_000 * Math.random()));
}

/** Generates a dashed uuid the shape the site stores in UNIQUE_USER_ID. */
export function generateMinimaxWebUuid(): string {
  return crypto.randomUUID();
}
