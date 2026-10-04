import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type BrowserContext } from 'playwright-core';
import { findChromiumExecutable } from './qwen-baxia-harvester.js';

/**
 * Captures a logged-in MiMo AI Studio session for the mimo-web provider:
 * a headful Chromium on a persistent profile where the user signs in by
 * hand with their Xiaomi account. Auth is Xiaomi SSO cookies — the
 * reported set is serviceToken (~24h expiry), userId and
 * xiaomichatbot_ph — so the capture lifts the cookie jar for the
 * xiaomimimo.com domain plus the exact cookie header the app itself
 * sends on live /open-apis/ traffic (real traffic is the authoritative
 * shape; it also proves which cookies actually ride API requests).
 *
 * Beyond the cookies, the capture records a protocol manifest: while the
 * window stays open the user sends one or two short messages (plain +
 * a thinking variant if the UI offers one), and every /open-apis/ and
 * /api/ exchange lands in .mimo-web-capture-manifest.json with secrets
 * (cookies, set-cookie, authorization) redacted. SSE chat responses are
 * decoded into event arrays so the manifest pins the request shapes,
 * model ids, and stream event shapes against the live site — four
 * consecutive web connectors found public references wrong on the wire,
 * so the manifest, not the reference repo, is the spec.
 */

const DEFAULT_LOGIN_TIMEOUT_MS = 30 * 60 * 1000;
const POLL_INTERVAL_MS = 2_000;
const CAPTURE_WINDOW_MS = 5 * 60 * 1000;
const MAX_COMPLETIONS_TO_WAIT_FOR = 2;
const MAX_BODY_CHARS = 60_000;
const MAX_SSE_EVENTS = 400;

/** Fixed innocuous phrase so recorded bodies stay committable as fixtures. */
export const MIMO_CAPTURE_PHRASE = 'Say "miaw" and nothing else.';

const REDACTED_HEADERS = new Set(['cookie', 'set-cookie']);

export interface MimoWebLoginOptions {
  /** Chromium/Chrome binary; defaults to system Chrome, then discovery (MIMO_BROWSER_PATH / QWEN_BROWSER_PATH, Playwright cache). */
  executablePath?: string;
  /** Defaults to https://aistudio.xiaomimimo.com. */
  siteUrl?: string;
  /** How long to wait for the user to finish signing in. */
  timeoutMs?: number;
  /** Where to write MIMO_WEB_TOKEN; defaults to the repo-root .mimo-web-token.env. */
  tokenFilePath?: string;
  /** Persistent profile the login lands in (.mimo-web-profile). */
  profileDir?: string;
  /** Where to write the capture manifest; defaults to .mimo-web-capture-manifest.json. */
  manifestPath?: string;
  /** Skip the post-login protocol capture (cookies only). */
  skipProtocolCapture?: boolean;
  log?: (message: string) => void;
}

export interface MimoCaptureEntry {
  method: string;
  url: string;
  requestHeaders: Record<string, string>;
  requestBody?: unknown;
  status?: number;
  responseHeaders?: Record<string, string>;
  responseBody?: unknown;
}

export interface MimoCaptureManifest {
  capturedAt: string;
  siteUrl: string;
  userAgent?: string;
  localStorageKeys: string[];
  cookieNames: string[];
  requests: MimoCaptureEntry[];
}

/**
 * The durable credential blob written to .mimo-web-token.env. The app
 * cookie trio is what API requests need; the passport jar (account.xiaomi
 * .com / .xiaomi.com — passToken and friends) is the LONG-lived credential
 * the serviceLogin→/sts exchange mints fresh serviceTokens from, so it is
 * captured alongside (live-verified: the minted serviceToken is
 * short-lived, and every mint rotates the passToken — consumers must
 * write rotated passports back). The traffic cookieHeader is the exact
 * string the live app sent, preferred at replay time when present.
 */
export interface MimoWebSession {
  serviceToken?: string;
  userId?: string;
  xiaomichatbotPh?: string;
  /** Every cookie the capture saw for the xiaomimimo.com domain. */
  cookies?: Record<string, string>;
  /** Passport cookies (account.xiaomi.com / .xiaomi.com) — the mint source. */
  passportCookies?: Record<string, string>;
  /** The exact Cookie header observed on a live /open-apis/ request. */
  cookieHeader?: string;
  userAgent?: string;
  capturedAt?: string;
}

export interface MimoWebLoginResult {
  session: MimoWebSession;
  filePath: string;
  manifestPath: string;
  manifest: MimoCaptureManifest;
}

export async function runMimoWebLoginCapture(
  options: MimoWebLoginOptions = {}
): Promise<MimoWebLoginResult> {
  const siteUrl = (options.siteUrl ?? 'https://aistudio.xiaomimimo.com').replace(/\/$/, '');
  const timeoutMs = options.timeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS;
  const log = options.log ?? (() => {});
  const filePath = resolveTokenFilePath(options.tokenFilePath);
  const manifestPath = resolveManifestPath(options.manifestPath);

  const explicitBrowser =
    options.executablePath ??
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
    log('mimo-web: opening MiMo AI Studio (aistudio.xiaomimimo.com) in THIS browser window.');
    log('mimo-web: it is a fresh profile — your saved passwords are NOT here; type them once.');
    log(
      `mimo-web: waiting up to ${Math.round(timeoutMs / 60_000)} minutes for the Xiaomi sign-in to complete...`
    );
    log('mimo-web: if a captcha or verification step appears, complete it in the window.');
    await page.goto(siteUrl, { waitUntil: 'commit', timeout: 45_000 }).catch(() => undefined);

    const session = await pollForLogin(context, recorder, siteUrl, timeoutMs, log);
    log('mimo-web: login detected, SSO cookies captured.');
    session.passportCookies = await readPassportCookies(context);
    await validateSession(context, recorder, siteUrl, session, log);

    let manifest = await buildManifest(context, siteUrl, recorder);
    if (!options.skipProtocolCapture) {
      manifest = await runProtocolCapture(context, recorder, log);
    }

    await writeTokenFile(filePath, session);
    await writeManifestFile(manifestPath, manifest);
    log(`mimo-web: session saved to ${filePath}`);
    log(`mimo-web: capture manifest saved to ${manifestPath}`);
    return { session, filePath, manifestPath, manifest };
  } finally {
    await context.close().catch(() => {
      // The user may have closed the window already.
    });
    // The profile persists deliberately so re-captures reuse the exact
    // login (and survive the ~24h serviceToken churn inside the window).
  }
}

class CaptureRecorder {
  readonly entries: MimoCaptureEntry[] = [];
  /**
   * The exact Cookie header the live app sent on an /open-apis/ request,
   * plus the response content-type so SSE bodies get decoded as events.
   * Real traffic is the authoritative cookie shape — the jar can lag.
   */
  cookieHeader: string | undefined;
  private readonly pending = new Map<import('playwright-core').Request, MimoCaptureEntry>();

  onRequest(request: import('playwright-core').Request): void {
    const url = request.url();
    if (!isProtocolUrl(url)) {
      return;
    }
    const entry: MimoCaptureEntry = {
      method: request.method(),
      url,
      requestHeaders: {}
    };
    this.entries.push(entry);
    this.pending.set(request, entry);
    void request
      .allHeaders()
      .then((headers) => {
        entry.requestHeaders = maskHeaders(headers);
        const cookie = headers.cookie ?? headers.Cookie;
        if (
          typeof cookie === 'string' &&
          cookie.length > 0 &&
          isProtocolUrl(url)
        ) {
          this.cookieHeader = cookie;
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
    return this.entries.filter((entry) => entry.url.includes('/bot/chat')).length;
  }
}

function isProtocolUrl(url: string): boolean {
  if (!url.includes('xiaomimimo.com')) {
    return false;
  }
  return url.includes('/open-apis/') || /\/api\//.test(url);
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
function decodeResponseBody(buffer: Buffer, entry: MimoCaptureEntry): unknown {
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

function readContentType(entry: MimoCaptureEntry): string {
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
  context.on('request', (request) => recorder.onRequest(request));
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
 * Polls for the signed-in state: the Xiaomi SSO cookies (serviceToken +
 * userId at minimum) appearing on the xiaomimimo.com domain, or the
 * app itself making an authenticated /open-apis/ request.
 */
async function pollForLogin(
  context: BrowserContext,
  recorder: CaptureRecorder,
  siteUrl: string,
  timeoutMs: number,
  log: (message: string) => void
): Promise<MimoWebSession> {
  const deadline = Date.now() + timeoutMs;
  let lastInventoryLog = 0;

  while (Date.now() < deadline) {
    if (context.isClosed()) {
      throw new Error('The login browser window was closed before the sign-in completed.');
    }

    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));

    const jar = await readDomainCookies(context);
    const hasServiceToken = jar.serviceToken !== undefined;
    const hasUserId = jar.userId !== undefined;
    if ((!hasServiceToken || !hasUserId) && recorder.cookieHeader === undefined) {
      // Cookie-name inventory every 30s keeps a stuck sign-in diagnosable
      // from the log (names only — never values).
      if (Date.now() - lastInventoryLog > 30_000) {
        lastInventoryLog = Date.now();
        const inventory = await cookieNameInventory(context);
        log(
          `mimo-web: still waiting for the Xiaomi sign-in... cookies so far: ${inventory || '(none yet — the site sets nothing before login)'}`
        );
      }
      continue;
    }

    const session: MimoWebSession = {
      serviceToken: jar.serviceToken,
      userId: jar.userId,
      xiaomichatbotPh: jar.xiaomichatbot_ph,
      cookies: Object.keys(jar).length > 0 ? jar : undefined,
      capturedAt: new Date().toISOString()
    };
    return session;
  }

  throw new Error(
    `No signed-in MiMo AI Studio cookies appeared within ${Math.round(timeoutMs / 60_000)} minutes. ` +
      'Run the login capture again and complete the Xiaomi sign-in in the opened browser window.'
  );
}

/** Reads every cookie whose domain is xiaomimimo.com, as a name→value map. */
async function readDomainCookies(context: BrowserContext): Promise<Record<string, string>> {
  try {
    const cookies = await context.cookies();
    const jar: Record<string, string> = {};
    for (const cookie of cookies) {
      if (!cookie.domain.includes('xiaomimimo.com')) {
        continue;
      }
      jar[cookie.name] = cookie.value;
    }
    return jar;
  } catch {
    return {};
  }
}

/** One-line cookie inventory across ALL domains (names only, for the log). */
async function cookieNameInventory(context: BrowserContext): Promise<string> {
  try {
    const cookies = await context.cookies();
    const byDomain = new Map<string, string[]>();
    for (const cookie of cookies) {
      const names = byDomain.get(cookie.domain) ?? [];
      names.push(cookie.name);
      byDomain.set(cookie.domain, names);
    }
    return [...byDomain.entries()].map(([domain, names]) => `${domain}[${names.sort().join(',')}]`).join(' ');
  } catch {
    return '';
  }
}

/** The Xiaomi passport jar (account.xiaomi.com / .xiaomi.com) — the mint source. */
async function readPassportCookies(context: BrowserContext): Promise<Record<string, string>> {
  try {
    const cookies = await context.cookies();
    const jar: Record<string, string> = {};
    for (const cookie of cookies) {
      if (
        cookie.domain.includes('account.xiaomi.com') ||
        cookie.domain === '.xiaomi.com' ||
        cookie.domain === 'xiaomi.com'
      ) {
        jar[cookie.name] = cookie.value;
      }
    }
    return jar;
  } catch {
    return {};
  }
}

/** Cross-checks the cookies against the model config endpoint and folds the traffic cookie header + UA into the session. */
async function validateSession(
  context: BrowserContext,
  recorder: CaptureRecorder,
  siteUrl: string,
  session: MimoWebSession,
  log: (message: string) => void
): Promise<void> {
  const jar = session.cookies ?? {};
  if (Object.keys(jar).length === 0) {
    throw new Error(
      'No xiaomimimo.com cookies could be harvested. ' +
        'Make sure the sign-in fully completed and landed back on the AI Studio page, then run the login capture again.'
    );
  }

  // The traffic cookie header (observed once the app speaks to /open-apis/)
  // is the authoritative replay shape; fold it and the UA in.
  const trafficHeader = await waitForTrafficCookie(context, recorder, session, siteUrl, 30_000);
  if (trafficHeader) {
    session.cookieHeader = trafficHeader.header;
    if (trafficHeader.userAgent) {
      session.userAgent = trafficHeader.userAgent;
    }
  }

  const response = await context.request
    .get(`${siteUrl}/open-apis/bot/config`, {
      headers: { cookie: buildCookieHeader(session) }
    })
    .catch(() => undefined);
  if (!response) {
    log('mimo-web: cookie capture continued without a config probe (request failed).');
    return;
  }
  if (response.status() !== 200) {
    log(`mimo-web: warning — bot/config answered ${response.status()} with the captured cookies.`);
    return;
  }
  const payload = ((await response.json().catch(() => undefined)) ?? {}) as {
    data?: { modelConfigListNg?: unknown[] };
    modelConfigListNg?: unknown[];
  };
  const models = payload.data?.modelConfigListNg ?? payload.modelConfigListNg;
  const count = Array.isArray(models) ? models.length : undefined;
  log(
    count !== undefined
      ? `mimo-web: cookies validated; ${count} model config entr(y|ies) visible on /open-apis/bot/config.`
      : 'mimo-web: cookies validated (bot/config answered 200; model list shape recorded in the manifest).'
  );
}

/**
 * Waits briefly for the app to make its own /open-apis/ request so the
 * exact cookie header can be lifted from real traffic, while re-seeding
 * the session jar from the live browser cookies (the SSO dance may still
 * be settling when login is first detected) and grabbing the UA.
 */
async function waitForTrafficCookie(
  context: BrowserContext,
  recorder: CaptureRecorder,
  session: MimoWebSession,
  siteUrl: string,
  waitMs: number
): Promise<{ header: string; userAgent?: string } | undefined> {
  const origin = new URL(siteUrl).origin;
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    if (context.isClosed()) {
      return undefined;
    }
    const jar = await readDomainCookies(context);
    if (Object.keys(jar).length > 0) {
      session.cookies = jar;
      session.serviceToken = jar.serviceToken;
      session.userId = jar.userId;
      session.xiaomichatbotPh = jar.xiaomichatbot_ph;
    }
    if (!session.userAgent) {
      for (const page of context.pages()) {
        if (!page.url().startsWith(origin)) {
          continue;
        }
        const ua = await page
          .evaluate(() => navigator.userAgent)
          .catch(() => undefined);
        if (typeof ua === 'string' && ua.length > 0) {
          session.userAgent = ua;
          break;
        }
      }
    }
    if (recorder.cookieHeader) {
      return { header: recorder.cookieHeader, userAgent: session.userAgent };
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  return undefined;
}

function buildCookieHeader(session: MimoWebSession): string {
  if (session.cookieHeader) {
    return session.cookieHeader;
  }
  const jar = session.cookies ?? {};
  return Object.entries(jar)
    .map(([name, value]) => `${name}=${value}`)
    .join('; ');
}

async function runProtocolCapture(
  context: BrowserContext,
  recorder: CaptureRecorder,
  log: (message: string) => void
): Promise<MimoCaptureManifest> {
  log('mimo-web: protocol capture — sending the capture phrase automatically...');

  // Auto-send: find the composer and send the phrase ourselves (the
  // operator only ever signs in by hand). Falls back to asking the user
  // when the composer cannot be driven.
  const sent = await autoSendCapturePhrase(context, log);
  if (!sent) {
    log('mimo-web: could not drive the chat composer — in the SAME browser window, please:');
    log(`mimo-web:   1. with the DEFAULT model, send: ${MIMO_CAPTURE_PHRASE}`);
    log('mimo-web:   2. if a THINKING switch exists, toggle it and send the same phrase again');
  }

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
    // After an auto-send, one exchange is enough; give a thinking variant
    // 60s to appear (manual toggle), then stop waiting.
    if (autoSentAt > 0 && seen >= 1 && Date.now() - Math.max(autoSentAt, lastSeen) > 60_000) {
      break;
    }
    if (seen > lastSeen) {
      lastSeen = seen;
      lastAnnounced = Date.now();
    }
    if (Date.now() - lastAnnounced > 30_000) {
      lastAnnounced = Date.now();
      log(
        `mimo-web: captured ${seen}/${MAX_COMPLETIONS_TO_WAIT_FOR} chat exchange(s) so far; waiting...`
      );
    }
  }

  // Give the trailing SSE stream a moment to land in the recorder.
  await new Promise((resolve) => setTimeout(resolve, 3_000));

  const completions = recorder.entries.filter((entry) => entry.url.includes('/bot/chat'));
  log(
    `mimo-web: captured ${completions.length} chat exchange(s), ` +
      `${recorder.entries.filter((entry) => entry.url.includes('/bot/config')).length} config call(s), ` +
      `${recorder.entries.length} protocol request(s) total.`
  );
  for (const entry of completions) {
    const model = readModelField(entry.requestBody);
    log(`mimo-web: chat: model=${model ?? '<unparsed>'} status=${entry.status ?? '?'}`);
  }
  return buildManifestFromRecorder(context, recorder);
}

/**
 * Drives the chat composer directly: waits for the input, types the
 * capture phrase, presses Enter. Returns true when a message was sent.
 */
async function autoSendCapturePhrase(
  context: BrowserContext,
  log: (message: string) => void
): Promise<boolean> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (context.isClosed()) {
      return false;
    }
    for (const page of context.pages()) {
      if (!page.url().includes('xiaomimimo.com')) {
        continue;
      }
      const composer = page.locator('textarea, [contenteditable="true"]').first();
      if (!(await composer.isVisible().catch(() => false))) {
        continue;
      }
      try {
        await composer.fill(MIMO_CAPTURE_PHRASE, { timeout: 10_000 });
        await composer.press('Enter', { timeout: 10_000 });
        log(`mimo-web: capture phrase sent automatically: "${MIMO_CAPTURE_PHRASE}"`);
        return true;
      } catch {
        log('mimo-web: composer was visible but could not be driven.');
        return false;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  return false;
}

function readModelField(body: unknown): string | undefined {
  const record = body as Record<string, unknown> | null;
  if (record === null || typeof record !== 'object') {
    return undefined;
  }
  for (const key of ['model', 'modelId', 'botId', 'modelName']) {
    const value = record[key];
    if (typeof value === 'string') {
      return value;
    }
  }
  return undefined;
}

async function buildManifest(
  context: BrowserContext,
  siteUrl: string,
  recorder: CaptureRecorder
): Promise<MimoCaptureManifest> {
  const origin = new URL(siteUrl).origin;
  const localStorageKeys = new Set<string>();
  let userAgent: string | undefined;
  for (const page of context.pages()) {
    if (!page.url().startsWith(origin)) {
      continue;
    }
    userAgent = (await page.evaluate(() => navigator.userAgent).catch(() => undefined)) ?? userAgent;
    const keys = await page
      .evaluate(() => Object.keys(window.localStorage))
      .catch(() => undefined);
    if (keys) {
      for (const key of keys) {
        localStorageKeys.add(key);
      }
    }
  }
  const cookieNames = (await safeCookieNames(context)).sort();
  return {
    capturedAt: new Date().toISOString(),
    siteUrl,
    userAgent,
    localStorageKeys: [...localStorageKeys].sort(),
    cookieNames,
    requests: recorder.entries
  };
}

async function buildManifestFromRecorder(
  context: BrowserContext,
  recorder: CaptureRecorder
): Promise<MimoCaptureManifest> {
  const first = recorder.entries[0];
  const siteUrl = first ? new URL(first.url).origin : 'https://aistudio.xiaomimimo.com';
  return buildManifest(context, siteUrl, recorder);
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
  if (process.env.MIMO_WEB_PROFILE_DIR) {
    return process.env.MIMO_WEB_PROFILE_DIR;
  }
  return fileURLToPath(new URL('../../../.mimo-web-profile', import.meta.url));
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
    log('mimo-web: system Chrome unavailable, falling back to discovered Chromium.');
    const discovered = findChromiumExecutable();
    if (!discovered) {
      throw new Error(
        'mimo-web login capture needs a Chromium/Chrome binary, but none was found. ' +
          'Set MIMO_BROWSER_PATH or install one (the Playwright cache from the zai sidecar also works).'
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
    new URL('../../../.mimo-web-token.env', import.meta.url)
  );
  return explicit ? join(dirname(repoRootFile), explicit) : repoRootFile;
}

function resolveManifestPath(explicit?: string): string {
  if (explicit && isAbsolute(explicit)) {
    return explicit;
  }
  const repoRootFile = fileURLToPath(
    new URL('../../../.mimo-web-capture-manifest.json', import.meta.url)
  );
  return explicit ? join(dirname(repoRootFile), explicit) : repoRootFile;
}

async function writeTokenFile(path: string, session: MimoWebSession): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `MIMO_WEB_TOKEN=${JSON.stringify(session)}\n`, {
    mode: 0o600
  });
  await chmod(path, 0o600).catch(() => {
    // Windows and some filesystems reject chmod; the write already succeeded.
  });
}

async function writeManifestFile(path: string, manifest: MimoCaptureManifest): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(manifest, null, 2)}\n`, {
    mode: 0o600
  });
  await chmod(path, 0o600).catch(() => {
    // Best-effort only; the manifest is a local research artifact.
  });
}
