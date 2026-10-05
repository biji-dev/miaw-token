import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type BrowserContext } from 'playwright-core';
import { findChromiumExecutable } from './qwen-baxia-harvester.js';

/**
 * Captures a logged-in MiniMax Agent (agent.minimax.io) session for the
 * minimax-web provider: a headful Chromium on a persistent profile where
 * the user signs in by hand. Auth is a JWT that lives in
 * localStorage._token and rides requests as a `token` header AND a
 * `token=` query param, alongside a per-request MD5 signature pair
 * (x-signature, yy) and a synthetic fingerprint (uuid, device_id,
 * screen, user_id = realUserID — an 18-digit id distinct from the JWT
 * subject).
 *
 * Because five consecutive web connectors found public references wrong
 * on the wire, the capture treats LIVE TRAFFIC as the only spec: every
 * /minimax-cloud/, /v1/api/ and /matrix/ exchange lands in
 * .minimax-web-capture-manifest.json with the JWT redacted, pinning the
 * exact ordered query string (param order is signature-load-bearing),
 * the signature headers, the SSE frame shapes and the model ids the
 * account actually reaches. The site's own JS bundles are also fetched
 * and searched for the signing code — that bundle, not any third-party
 * repo, is the clean-room derivation source for the signature module
 * (protocol facts were only corroborated against an AGPL-3.0 reference;
 * no code was copied from it).
 *
 * The durable credential blob keeps the JWT plus the fingerprint params
 * lifted verbatim from a captured request, so node-side replay sends the
 * exact identity the site itself used.
 */

const DEFAULT_LOGIN_TIMEOUT_MS = 30 * 60 * 1000;
const POLL_INTERVAL_MS = 2_000;
const CAPTURE_WINDOW_MS = 8 * 60 * 1000;
const MAX_COMPLETIONS_TO_WAIT_FOR = 3;
const MAX_BODY_CHARS = 60_000;
const MAX_SSE_EVENTS = 400;
const MAX_BUNDLE_SNIPPETS_PER_TERM = 2;
const MAX_BUNDLE_FINDINGS = 40;
const BUNDLE_SNIPPET_CHARS = 2_000;

/** Fixed innocuous phrase so recorded bodies stay committable as fixtures. */
export const MINIMAX_CAPTURE_PHRASE = 'Say "miaw" and nothing else.';

const REDACTED_HEADERS = new Set(['cookie', 'set-cookie', 'token']);

/** Bundle substrings that locate the signing code (the clean-room source). */
const BUNDLE_SEARCH_TERMS = [
  'I*7Cf%WZ#S&%1RlZJ&C2',
  'ooui',
  'x-signature',
  'x-timestamp'
];

export interface MinimaxWebLoginOptions {
  /** Chromium/Chrome binary; defaults to system Chrome, then discovery (MINIMAX_BROWSER_PATH / MIMO_BROWSER_PATH / QWEN_BROWSER_PATH). */
  executablePath?: string;
  /** Defaults to https://agent.minimax.io (international). */
  siteUrl?: string;
  /** How long to wait for the user to finish signing in. */
  timeoutMs?: number;
  /** Where to write MINIMAX_WEB_TOKEN; defaults to the repo-root .minimax-web-token.env. */
  tokenFilePath?: string;
  /** Persistent profile the login lands in (.minimax-web-profile). */
  profileDir?: string;
  /** Where to write the capture manifest; defaults to .minimax-web-capture-manifest.json. */
  manifestPath?: string;
  /** Skip the post-login protocol capture (token only). */
  skipProtocolCapture?: boolean;
  /** Skip fetching the JS bundles for signature-code snippets. */
  skipBundleCapture?: boolean;
  log?: (message: string) => void;
}

export interface MinimaxCaptureEntry {
  method: string;
  url: string;
  requestHeaders: Record<string, string>;
  requestBody?: unknown;
  status?: number;
  responseHeaders?: Record<string, string>;
  responseBody?: unknown;
}

export interface MinimaxBundleFinding {
  scriptUrl: string;
  term: string;
  snippet: string;
}

export interface MinimaxCaptureManifest {
  capturedAt: string;
  siteUrl: string;
  userAgent?: string;
  localStorageKeys: string[];
  sessionStorageKeys: string[];
  cookieNames: string[];
  requests: MinimaxCaptureEntry[];
  bundleFindings: MinimaxBundleFinding[];
}

/**
 * The durable credential blob written to .minimax-web-token.env. The JWT
 * is the credential; `fingerprint` holds the identity query params
 * (user_id/realUserID, uuid, device_id, screen, timezone, version_code,
 * …) lifted VERBATIM from a captured request so replay sends the exact
 * identity the site itself used. user_id is an 18-digit number exceeding
 * 2^53 — it must stay a string everywhere or JSON number rounding
 * silently maps requests to a different account.
 */
export interface MinimaxWebSession {
  token: string;
  /**
   * The JWT from localStorage.user_detail_agent.token — rides the query
   * string (`token=` param) and is a DIFFERENT rotating JWT from the
   * header token (localStorage._token); the two can lag each other by one
   * renewal. Both are replaced by POST /v1/api/user/renewal responses.
   */
  queryToken?: string;
  fingerprint?: Record<string, string>;
  userAgent?: string;
  capturedAt?: string;
}

export interface MinimaxWebLoginResult {
  session: MinimaxWebSession;
  filePath: string;
  manifestPath: string;
  manifest: MinimaxCaptureManifest;
}

export async function runMinimaxWebLoginCapture(
  options: MinimaxWebLoginOptions = {}
): Promise<MinimaxWebLoginResult> {
  const siteUrl = (options.siteUrl ?? 'https://agent.minimax.io').replace(/\/$/, '');
  const timeoutMs = options.timeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS;
  const log = options.log ?? (() => {});
  const filePath = resolveTokenFilePath(options.tokenFilePath);
  const manifestPath = resolveManifestPath(options.manifestPath);

  const explicitBrowser =
    options.executablePath ??
    process.env.MINIMAX_BROWSER_PATH ??
    process.env.MIMO_BROWSER_PATH ??
    process.env.QWEN_BROWSER_PATH;

  const profileDir = resolveProfileDir(options.profileDir);
  const launchOptions = {
    headless: false,
    args: [
      '--no-first-run',
      '--no-default-browser-check',
      // Anti-bot checks loop forever on automation-flagged browsers;
      // hiding the automation markers lets a human pass them normally.
      '--disable-blink-features=AutomationControlled'
    ],
    ignoreDefaultArgs: ['--enable-automation'],
    timeout: 30_000
  };

  const context = await launchContext(profileDir, launchOptions, explicitBrowser, log);

  try {
    const recorder = new CaptureRecorder();
    attachRecorder(context, recorder);

    const page = context.pages()[0] ?? (await context.newPage());
    log('minimax-web: opening MiniMax Agent (agent.minimax.io) in THIS browser window.');
    log('minimax-web: it is a fresh profile — your saved passwords are NOT here; type them once.');
    log('minimax-web: sign in with your MiniMax Agent account (this login is SEPARATE from platform.minimax.io).');
    log(
      `minimax-web: waiting up to ${Math.round(timeoutMs / 60_000)} minutes for the sign-in to complete...`
    );
    log('minimax-web: if a captcha or verification step appears, complete it in the window.');
    await page.goto(siteUrl, { waitUntil: 'commit', timeout: 45_000 }).catch(() => undefined);

    const session = await pollForLogin(context, recorder, timeoutMs, log);
    log('minimax-web: login detected, JWT captured.');
    logJwtExpiry(session.token, log);

    // Reload once so the app's own init sequence (config → agent list →
    // channel connections) lands in the recorder with live signatures —
    // fresh accounts that skip it are reported to fail on the first
    // message, and the config call pins the model list.
    await reloadAndWaitForInit(context, recorder, log);

    await liftFingerprintFromTraffic(recorder, session, log);
    await scrapePageIdentity(context, recorder, session, siteUrl, log);

    let manifest = await buildManifest(context, siteUrl, recorder);
    if (!options.skipProtocolCapture) {
      manifest = await runProtocolCapture(context, recorder, manifest, log);
    }
    if (!options.skipBundleCapture) {
      manifest.bundleFindings = await captureBundleFindings(context, log);
    }

    await writeTokenFile(filePath, session);
    await writeManifestFile(manifestPath, manifest);
    log(`minimax-web: session saved to ${filePath}`);
    log(`minimax-web: capture manifest saved to ${manifestPath}`);
    return { session, filePath, manifestPath, manifest };
  } finally {
    await context.close().catch(() => {
      // The user may have closed the window already.
    });
    // The profile persists deliberately so re-captures reuse the exact
    // login and the same synthetic fingerprint identity.
  }
}

class CaptureRecorder {
  readonly entries: MinimaxCaptureEntry[] = [];
  /** First raw `token` header seen on an API request — login fallback. */
  rawToken: string | undefined;
  private readonly pending = new Map<import('playwright-core').Request, MinimaxCaptureEntry>();

  onRequest(request: import('playwright-core').Request): void {
    const url = request.url();
    if (!isProtocolUrl(url)) {
      return;
    }
    const entry: MinimaxCaptureEntry = {
      method: request.method(),
      url: redactTokenInUrl(url),
      requestHeaders: {}
    };
    this.entries.push(entry);
    this.pending.set(request, entry);
    void request
      .allHeaders()
      .then((headers) => {
        entry.requestHeaders = maskHeaders(headers);
        const token = headers.token ?? headers.Token;
        if (typeof token === 'string' && token.length > 0 && this.rawToken === undefined) {
          this.rawToken = token;
        }
      })
      .catch(() => undefined);
    const postData = request.postData();
    if (postData !== null) {
      entry.requestBody = decodeMaybeJson(postData);
    }
  }

  onResponse(response: import('playwright-core').Response): void {
    const entry = this.pending.get(response.request());
    if (!entry) {
      return;
    }
    this.pending.delete(response.request());
    entry.status = response.status();
    void response
      .allHeaders()
      .then((headers) => {
        entry.responseHeaders = maskHeaders(headers);
      })
      .catch(() => undefined);
    // body() waits for the stream to finish — right for both plain JSON
    // and the SSE chat stream (which ends within seconds of the message
    // ending).
    void response
      .body()
      .then((buffer) => {
        entry.responseBody = decodeResponseBody(buffer, entry);
      })
      .catch(() => undefined);
  }

  completionsSeen(): number {
    return this.entries.filter((entry) => isMessageUrl(entry.url)).length;
  }

  /** Recorded protocol URLs (unredacted; query param order is signature-load-bearing). */
  readonly rawUrls: string[] = [];

  recordRawUrl(url: string): void {
    if (isProtocolUrl(url) && !this.rawUrls.includes(url)) {
      this.rawUrls.push(url);
    }
  }
}

function isProtocolUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (!/minimax/i.test(parsed.hostname)) {
    return false;
  }
  return (
    parsed.pathname.includes('/minimax-cloud/') ||
    parsed.pathname.includes('/v1/api/') ||
    parsed.pathname.includes('/matrix/')
  );
}

function isMessageUrl(url: string): boolean {
  return url.includes('/session/') && url.includes('/message');
}

function redactTokenInUrl(url: string): string {
  return url.replace(/([?&])token=[^&]*/, '$1token=<redacted>');
}

function decodeMaybeJson(text: string): unknown {
  const parsed = parseMaybeJson(text);
  if (parsed !== undefined) {
    return parsed;
  }
  return text.slice(0, MAX_BODY_CHARS);
}

/**
 * Decodes a response body for the manifest: JSON passes through, SSE
 * (text/event-stream) becomes its event array (each event's joined data
 * payload parsed as JSON when possible), anything else is kept as text.
 */
function decodeResponseBody(buffer: Buffer, entry: MinimaxCaptureEntry): unknown {
  const contentType = readContentType(entry);
  const text = buffer.toString('utf8');
  if (contentType.includes('text/event-stream')) {
    return decodeSseEvents(text).slice(0, MAX_SSE_EVENTS);
  }
  const parsed = parseMaybeJson(text);
  if (parsed !== undefined) {
    return parsed;
  }
  return text.slice(0, MAX_BODY_CHARS);
}

function readContentType(entry: MinimaxCaptureEntry): string {
  if (entry.responseHeaders) {
    for (const [name, value] of Object.entries(entry.responseHeaders)) {
      if (name.toLowerCase() === 'content-type') {
        return value;
      }
    }
  }
  return '';
}

/** Frames an SSE body into events: data lines joined per blank-line boundary, each parsed as JSON when it parses. */
export function decodeSseEvents(text: string): unknown[] {
  const events: unknown[] = [];
  let dataLines: string[] = [];
  const flush = () => {
    if (dataLines.length === 0) {
      return;
    }
    const joined = dataLines.join('\n');
    events.push(parseMaybeJson(joined) ?? joined.slice(0, MAX_BODY_CHARS));
    dataLines = [];
  };
  for (const rawLine of text.split(/\r?\n/)) {
    if (rawLine === '') {
      flush();
      continue;
    }
    if (rawLine.startsWith('data:')) {
      dataLines.push(rawLine.slice('data:'.length).replace(/^ /, ''));
    }
    // comment lines, ids, retry hints are ignored
  }
  flush();
  return events;
}

function attachRecorder(context: BrowserContext, recorder: CaptureRecorder): void {
  context.on('request', (request) => {
    recorder.recordRawUrl(request.url());
    recorder.onRequest(request);
  });
  context.on('response', (response) => recorder.onResponse(response));
}

function maskHeaders(headers: Record<string, string>): Record<string, string> {
  const masked: Record<string, string> = {};
  for (const [rawName, value] of Object.entries(headers)) {
    const name = rawName.toLowerCase();
    if (REDACTED_HEADERS.has(name)) {
      masked[name] = '<redacted>';
    } else if (name === 'authorization') {
      masked[name] = value.startsWith('Bearer ') ? 'Bearer <redacted>' : '<redacted>';
    } else {
      masked[name] = value;
    }
  }
  return masked;
}

function parseMaybeJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * Polls for the signed-in state: localStorage._token appearing on the
 * agent origin, or the app itself making a token-bearing API request.
 */
async function pollForLogin(
  context: BrowserContext,
  recorder: CaptureRecorder,
  timeoutMs: number,
  log: (message: string) => void
): Promise<MinimaxWebSession> {
  const deadline = Date.now() + timeoutMs;
  let lastInventoryLog = 0;

  while (Date.now() < deadline) {
    if (context.isClosed()) {
      throw new Error('The login browser window was closed before the sign-in completed.');
    }

    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));

    const storedToken = await readStoredToken(context);
    const token = storedToken ?? recorder.rawToken;
    if (token === undefined) {
      // Storage-key inventory every 30s keeps a stuck sign-in diagnosable
      // from the log (names only — never values).
      if (Date.now() - lastInventoryLog > 30_000) {
        lastInventoryLog = Date.now();
        const inventory = await storageKeyInventory(context);
        log(
          `minimax-web: still waiting for the sign-in... storage keys so far: ${inventory || '(none yet)'}`
        );
      }
      continue;
    }

    return { token, capturedAt: new Date().toISOString() };
  }

  throw new Error(
    `No signed-in MiniMax Agent token appeared within ${Math.round(timeoutMs / 60_000)} minutes. ` +
      'Run the login capture again and complete the sign-in in the opened browser window.'
  );
}

async function readStoredToken(context: BrowserContext): Promise<string | undefined> {
  for (const page of context.pages()) {
    if (!/minimax/i.test(new URL(page.url()).hostname)) {
      continue;
    }
    const token = await page
      .evaluate(() => {
        const candidates = ['_token', 'token', 'minimax_token'];
        for (const key of candidates) {
          const value = window.localStorage.getItem(key);
          if (value && value.length > 20) {
            return value;
          }
        }
        return undefined;
      })
      .catch(() => undefined);
    if (typeof token === 'string') {
      return token;
    }
  }
  return undefined;
}

/** One-line storage inventory across agent pages (names only, for the log). */
async function storageKeyInventory(context: BrowserContext): Promise<string> {
  const keys = new Set<string>();
  for (const page of context.pages()) {
    if (!/minimax/i.test(new URL(page.url()).hostname)) {
      continue;
    }
    const local = await page
      .evaluate(() => Object.keys(window.localStorage))
      .catch(() => undefined);
    if (local) {
      for (const key of local) {
        keys.add(key);
      }
    }
    const session = await page
      .evaluate(() => Object.keys(window.sessionStorage))
      .catch(() => undefined);
    if (session) {
      for (const key of session) {
        keys.add(`session:${key}`);
      }
    }
  }
  return [...keys].sort().join(',');
}

/**
 * Reloads the app so the init sequence (GET /config → /agent →
 * /channel/connections) lands in the recorder with live signatures, and
 * the config call pins the model list the account actually reaches.
 */
async function reloadAndWaitForInit(
  context: BrowserContext,
  recorder: CaptureRecorder,
  log: (message: string) => void
): Promise<void> {
  for (const page of context.pages()) {
    if (!/minimax/i.test(new URL(page.url()).hostname)) {
      continue;
    }
    await page.reload({ waitUntil: 'commit', timeout: 45_000 }).catch(() => undefined);
    break;
  }
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (context.isClosed()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    if (recorder.entries.some((entry) => entry.url.includes('/minimax-cloud/api/v1/config'))) {
      log('minimax-web: init sequence captured (config call seen).');
      return;
    }
  }
  log('minimax-web: no /config call observed after reload — continuing anyway.');
}

/**
 * Lifts the fingerprint query params (user_id, uuid, device_id, screen,
 * timezone, version_code, …) verbatim from a captured BUSINESS request
 * URL so node-side replay sends the exact identity the site itself used.
 * Bootstrap URLs (user_id=0, e.g. /v1/api/user/info) are skipped — they
 * do not carry the real 18-digit account id. Param ORDER lives in the
 * recorded URL; the values live in the session blob.
 */
async function liftFingerprintFromTraffic(
  recorder: CaptureRecorder,
  session: MinimaxWebSession,
  log: (message: string) => void
): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    for (const rawUrl of recorder.rawUrls) {
      const parsed = new URL(rawUrl);
      const userId = parsed.searchParams.get('user_id');
      if (userId === null || userId === '0') {
        continue;
      }
      const fingerprint: Record<string, string> = {};
      for (const [key, value] of parsed.searchParams) {
        if (key === 'token' || key === 'unix') {
          continue;
        }
        fingerprint[key] = value;
      }
      if (Object.keys(fingerprint).length > 0) {
        session.fingerprint = fingerprint;
        log(
          `minimax-web: fingerprint lifted from live traffic (${Object.keys(fingerprint).length} query params; ` +
            `user_id=${fingerprint.user_id ? `${fingerprint.user_id.slice(0, 3)}…` : '<absent>'}).`
        );
        return;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  log('minimax-web: WARNING — no business traffic seen, fingerprint not lifted; replay may need the browser open.');
}

/**
 * Cross-checks the fingerprint against page-side truth (UA, screen,
 * timezone) and folds in the storage-side identity values as fallbacks.
 */
async function scrapePageIdentity(
  context: BrowserContext,
  recorder: CaptureRecorder,
  session: MinimaxWebSession,
  siteUrl: string,
  log: (message: string) => void
): Promise<void> {
  const origin = new URL(siteUrl).origin;
  for (const page of context.pages()) {
    if (!page.url().startsWith(origin)) {
      continue;
    }
    const identity = await page
      .evaluate(() => {
        const readJson = (key: string): unknown => {
          try {
            return JSON.parse(window.localStorage.getItem(key) ?? '');
          } catch {
            return undefined;
          }
        };
        return {
          userAgent: navigator.userAgent,
          screenWidth: window.screen.width,
          screenHeight: window.screen.height,
          timezoneOffset: -new Date().getTimezoneOffset() * 60,
          uniqueUserId: window.localStorage.getItem('UNIQUE_USER_ID') ?? undefined,
          tabDeviceId: window.sessionStorage.getItem('tab_device_id') ?? undefined,
          userDetail: readJson('user_detail_agent')
        };
      })
      .catch(() => undefined);
    if (!identity) {
      continue;
    }
    session.userAgent = identity.userAgent;
    const fingerprint = (session.fingerprint ??= {});
    const apply = (key: string, value: string | number | undefined) => {
      if (value === undefined || value === null || value === '') {
        return;
      }
      fingerprint[key] ??= String(value);
    };
    apply('uuid', identity.uniqueUserId);
    apply('device_id', identity.tabDeviceId);
    apply('screen_width', identity.screenWidth);
    apply('screen_height', identity.screenHeight);
    apply('timezone_offset', identity.timezoneOffset);
    const realFromDetail = findRealUserId(identity.userDetail);
    apply('user_id', realFromDetail);
    const queryTokenFromDetail = findQueryToken(identity.userDetail);
    if (queryTokenFromDetail !== undefined) {
      session.queryToken ??= queryTokenFromDetail;
    }
    if (realFromDetail !== undefined) {
      log('minimax-web: realUserID found in localStorage.user_detail_agent (cross-check).');
    }
    break;
  }
}

/** Reads user_detail_agent.token — the query-string JWT (distinct from _token). */
function findQueryToken(value: unknown): string | undefined {
  if (value === null || typeof value !== 'object') {
    return undefined;
  }
  const entry = (value as Record<string, unknown>).token;
  return typeof entry === 'string' && entry.length > 20 ? entry : undefined;
}

/** Recursively searches a parsed storage object for the realUserID field. */
function findRealUserId(value: unknown, depth = 0): string | undefined {
  if (depth > 4 || value === null || typeof value !== 'object') {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  for (const [key, entry] of Object.entries(record)) {
    if (/^(realUserID|real_user_id)$/i.test(key) && typeof entry === 'string' && entry.length > 0) {
      return entry;
    }
  }
  for (const entry of Object.values(record)) {
    const found = findRealUserId(entry, depth + 1);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
}

function logJwtExpiry(token: string, log: (message: string) => void): void {
  const parts = token.split('.');
  if (parts.length !== 3) {
    log('minimax-web: token is not a JWT — treating it as an opaque session token.');
    return;
  }
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
      exp?: number;
    };
    if (typeof payload.exp === 'number') {
      log(`minimax-web: JWT expires ${new Date(payload.exp * 1000).toISOString()}.`);
    }
  } catch {
    // Display-only; ignore malformed payloads.
  }
}

async function runProtocolCapture(
  context: BrowserContext,
  recorder: CaptureRecorder,
  manifest: MinimaxCaptureManifest,
  log: (message: string) => void
): Promise<MinimaxCaptureManifest> {
  log('minimax-web: protocol capture — sending the capture phrase automatically...');

  // Auto-send: find the composer and send the phrase ourselves (the
  // operator only ever signs in by hand). Falls back to asking the user
  // when the composer cannot be driven.
  const sent = await autoSendCapturePhrase(context, recorder, log);
  if (!sent) {
    log('minimax-web: could not drive the chat composer — in the SAME browser window, please:');
    log(`minimax-web:   1. with the DEFAULT model, send: ${MINIMAX_CAPTURE_PHRASE}`);
    log('minimax-web:   2. switch the model in the UI picker and send the same phrase again');
    log('minimax-web:   3. toggle the THINKING mode (if offered) and send it once more');
  } else {
    log('minimax-web: after the reply finishes, ALSO do this in the SAME window (each adds a captured exchange):');
    log('minimax-web:   - switch the model in the UI picker and send the same phrase again');
    log('minimax-web:   - toggle the THINKING mode (if offered) and send it once more');
  }
  log('minimax-web:   - if you have a spare chat in the sidebar, DELETE it — that reveals the cleanup endpoint.');

  const autoSentAt = sent ? Date.now() : 0;
  const deadline = Date.now() + CAPTURE_WINDOW_MS;
  let lastAnnounced = 0;
  let lastSeen = 0;
  while (Date.now() < deadline) {
    if (context.isClosed()) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    const seen = recorder.completionsSeen();
    if (seen >= MAX_COMPLETIONS_TO_WAIT_FOR) {
      break;
    }
    // After an auto-send, one exchange is enough to proceed; manual
    // model/thinking variants get 3 minutes to appear, then stop waiting.
    if (autoSentAt > 0 && seen >= 1 && Date.now() - Math.max(autoSentAt, lastSeen) > 180_000) {
      break;
    }
    if (seen > lastSeen) {
      lastSeen = seen;
      lastAnnounced = Date.now();
    }
    if (Date.now() - lastAnnounced > 30_000) {
      lastAnnounced = Date.now();
      log(
        `minimax-web: captured ${seen}/${MAX_COMPLETIONS_TO_WAIT_FOR} chat exchange(s) so far; waiting...`
      );
    }
  }

  // Give the trailing SSE stream a moment to land in the recorder.
  await new Promise((resolve) => setTimeout(resolve, 3_000));

  const completions = recorder.entries.filter((entry) => isMessageUrl(entry.url));
  log(
    `minimax-web: captured ${completions.length} chat exchange(s), ` +
      `${recorder.entries.filter((entry) => entry.url.includes('/config')).length} config call(s), ` +
      `${recorder.entries.filter((entry) => entry.method === 'DELETE' || entry.url.includes('delete')).length} delete-like call(s), ` +
      `${recorder.entries.length} protocol request(s) total.`
  );
  for (const entry of completions) {
    const body = entry.requestBody as Record<string, unknown> | null;
    const mode = body && typeof body === 'object' && 'mode' in body ? String(body.mode) : undefined;
    const model =
      body && typeof body === 'object' && 'model' in body ? JSON.stringify(body.model) : undefined;
    log(
      `minimax-web: chat: mode=${mode ?? '<none>'} model=${model ?? '<default>'} status=${entry.status ?? '?'}`
    );
  }
  return { ...manifest, requests: recorder.entries };
}

/**
 * Drives the chat composer directly: waits for the input, types the
 * capture phrase, presses Enter, and confirms a message POST fired.
 * Returns true when a message was sent.
 */
async function autoSendCapturePhrase(
  context: BrowserContext,
  recorder: CaptureRecorder,
  log: (message: string) => void
): Promise<boolean> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (context.isClosed()) {
      return false;
    }
    for (const page of context.pages()) {
      if (!/minimax/i.test(new URL(page.url()).hostname)) {
        continue;
      }
      const composer = page.locator('textarea, [contenteditable="true"]').first();
      if (!(await composer.isVisible().catch(() => false))) {
        continue;
      }
      try {
        const before = recorder.completionsSeen();
        await composer.fill(MINIMAX_CAPTURE_PHRASE, { timeout: 10_000 });
        await composer.press('Enter', { timeout: 10_000 });
        // Confirm the send actually produced a message POST.
        const confirmDeadline = Date.now() + 15_000;
        while (Date.now() < confirmDeadline) {
          if (recorder.completionsSeen() > before) {
            log(`minimax-web: capture phrase sent automatically: "${MINIMAX_CAPTURE_PHRASE}"`);
            return true;
          }
          await new Promise((resolve) => setTimeout(resolve, 1_000));
        }
        log('minimax-web: composer typed but no message POST followed (Enter may not send).');
        return false;
      } catch {
        log('minimax-web: composer was visible but could not be driven.');
        return false;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  return false;
}

/**
 * Fetches the site's own JS bundles and records code snippets around the
 * signature-related literals. This bundle — not any third-party repo —
 * is the clean-room derivation source for the signature module.
 */
async function captureBundleFindings(
  context: BrowserContext,
  log: (message: string) => void
): Promise<MinimaxBundleFinding[]> {
  const page = context.pages().find((candidate) => /minimax/i.test(new URL(candidate.url()).hostname));
  if (!page) {
    return [];
  }
  const scriptUrls = await page
    .evaluate(() => {
      const urls = new Set<string>();
      for (const script of Array.from(document.scripts)) {
        if (script.src) {
          urls.add(script.src);
        }
      }
      const resources = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
      for (const entry of resources) {
        if (/\.js(\?|$)/.test(entry.name)) {
          urls.add(entry.name);
        }
      }
      return [...urls];
    })
    .catch(() => [] as string[]);

  const findings: MinimaxBundleFinding[] = [];
  const perTerm = new Map<string, number>();
  for (const url of scriptUrls.slice(0, 80)) {
    if (findings.length >= MAX_BUNDLE_FINDINGS) {
      break;
    }
    const response = await context.request.get(url).catch(() => undefined);
    if (!response || !response.ok()) {
      continue;
    }
    const text = await response.text().catch(() => '');
    if (!text) {
      continue;
    }
    for (const term of BUNDLE_SEARCH_TERMS) {
      const seen = perTerm.get(term) ?? 0;
      if (seen >= MAX_BUNDLE_SNIPPETS_PER_TERM) {
        continue;
      }
      let index = text.indexOf(term);
      let hits = 0;
      while (index !== -1 && hits < MAX_BUNDLE_SNIPPETS_PER_TERM && findings.length < MAX_BUNDLE_FINDINGS) {
        findings.push({
          scriptUrl: url,
          term,
          snippet: text.slice(Math.max(0, index - BUNDLE_SNIPPET_CHARS / 2), index + BUNDLE_SNIPPET_CHARS / 2)
        });
        hits += 1;
        perTerm.set(term, seen + hits);
        index = text.indexOf(term, index + 1);
      }
    }
  }
  const termsFound = [...perTerm.entries()].filter(([, count]) => count > 0).map(([term]) => term);
  log(
    termsFound.length > 0
      ? `minimax-web: bundle scan found signature terms: ${termsFound.join(', ')} (${findings.length} snippet(s)).`
      : 'minimax-web: bundle scan found NONE of the expected signature terms — recipe may have rotated; see research doc.'
  );
  return findings;
}

async function buildManifest(
  context: BrowserContext,
  siteUrl: string,
  recorder: CaptureRecorder
): Promise<MinimaxCaptureManifest> {
  const origin = new URL(siteUrl).origin;
  const localStorageKeys = new Set<string>();
  const sessionStorageKeys = new Set<string>();
  let userAgent: string | undefined;
  for (const page of context.pages()) {
    if (!/minimax/i.test(new URL(page.url()).hostname)) {
      continue;
    }
    userAgent = (await page.evaluate(() => navigator.userAgent).catch(() => undefined)) ?? userAgent;
    const local = await page
      .evaluate(() => Object.keys(window.localStorage))
      .catch(() => undefined);
    if (local) {
      for (const key of local) {
        localStorageKeys.add(key);
      }
    }
    const session = await page
      .evaluate(() => Object.keys(window.sessionStorage))
      .catch(() => undefined);
    if (session) {
      for (const key of session) {
        sessionStorageKeys.add(key);
      }
    }
  }
  const cookieNames = (await safeCookieNames(context)).sort();
  return {
    capturedAt: new Date().toISOString(),
    siteUrl,
    userAgent,
    localStorageKeys: [...localStorageKeys].sort(),
    sessionStorageKeys: [...sessionStorageKeys].sort(),
    cookieNames,
    requests: recorder.entries,
    bundleFindings: []
  };
}

async function safeCookieNames(context: BrowserContext): Promise<string[]> {
  try {
    const cookies = await context.cookies();
    return cookies.map((cookie) => cookie.name);
  } catch {
    return [];
  }
}

function resolveProfileDir(explicit?: string): string {
  if (explicit) {
    return explicit;
  }
  if (process.env.MINIMAX_WEB_PROFILE_DIR) {
    return process.env.MINIMAX_WEB_PROFILE_DIR;
  }
  return fileURLToPath(new URL('../../../.minimax-web-profile', import.meta.url));
}

async function launchContext(
  profileDir: string,
  base: {
    headless: boolean;
    args: string[];
    ignoreDefaultArgs: string[];
    timeout: number;
  },
  explicitBrowser: string | undefined,
  log: (message: string) => void
): Promise<BrowserContext> {
  if (explicitBrowser) {
    return chromium.launchPersistentContext(profileDir, {
      ...base,
      executablePath: explicitBrowser
    });
  }

  try {
    // channel: 'chrome' drives the installed Google Chrome without needing
    // a Playwright-managed download — a real Chrome for a real sign-in.
    return await chromium.launchPersistentContext(profileDir, {
      ...base,
      channel: 'chrome'
    });
  } catch {
    log('minimax-web: system Chrome unavailable, falling back to discovered Chromium.');
    const discovered = findChromiumExecutable();
    if (!discovered) {
      throw new Error(
        'minimax-web login capture needs a Chromium/Chrome binary, but none was found. ' +
          'Set MINIMAX_BROWSER_PATH or install one (the Playwright cache from the zai sidecar also works).'
      );
    }
    return chromium.launchPersistentContext(profileDir, {
      ...base,
      executablePath: discovered
    });
  }
}

function resolveTokenFilePath(explicit?: string): string {
  if (explicit && isAbsolute(explicit)) {
    return explicit;
  }
  const repoRootFile = fileURLToPath(
    new URL('../../../.minimax-web-token.env', import.meta.url)
  );
  return explicit ? join(dirname(repoRootFile), explicit) : repoRootFile;
}

function resolveManifestPath(explicit?: string): string {
  if (explicit && isAbsolute(explicit)) {
    return explicit;
  }
  const repoRootFile = fileURLToPath(
    new URL('../../../.minimax-web-capture-manifest.json', import.meta.url)
  );
  return explicit ? join(dirname(repoRootFile), explicit) : repoRootFile;
}

async function writeTokenFile(path: string, session: MinimaxWebSession): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `MINIMAX_WEB_TOKEN=${JSON.stringify(session)}\n`, {
    mode: 0o600
  });
  await chmod(path, 0o600).catch(() => {
    // Windows and some filesystems reject chmod; the write already succeeded.
  });
}

async function writeManifestFile(path: string, manifest: MinimaxCaptureManifest): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(manifest, null, 2)}\n`, {
    mode: 0o600
  });
  await chmod(path, 0o600).catch(() => {
    // Best-effort only; the manifest is a local research artifact.
  });
}
