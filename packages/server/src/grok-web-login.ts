import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  chromium,
  type BrowserContext,
  type Page,
  type WebSocket
} from 'playwright-core';
import { findChromiumExecutable } from './qwen-baxia-harvester.js';

/**
 * Captures a logged-in grok.com session for the grok-web provider: a headful
 * Chromium on a persistent profile where the user signs in by hand. grok.com
 * authenticates the web chat with SSO cookies (`sso` + `sso-rw`) behind
 * Cloudflare, so the profile — not a harvestable token — is the durable
 * credential, and this exact profile is what the resident browser reuses.
 *
 * Beyond the cookies, the capture records a protocol manifest: while the
 * window stays open the user sends a couple of short messages, and every
 * grok.com API exchange (REST /rest/* or /api/*, plus WebSocket frames on
 * /ws/*) lands in .grok-web-capture-manifest.json with secrets (cookies,
 * authorization, sso values) redacted. Whether the web chat speaks the
 * classic REST conversations/new protocol or the newer WebSocket gateway
 * is decided by this manifest — live traffic is the spec, references only
 * posed hypotheses.
 */

const DEFAULT_LOGIN_TIMEOUT_MS = 10 * 60 * 1000;
const POLL_INTERVAL_MS = 2_000;
const CAPTURE_WINDOW_MS = 6 * 60 * 1000;
const MAX_CHAT_EXCHANGES_TO_WAIT_FOR = 2;
const MAX_BODY_CHARS = 30_000;
const MAX_WS_FRAMES = 2_000;

/** Fixed innocuous phrase so recorded bodies stay committable as fixtures. */
export const GROK_CAPTURE_PHRASE = 'Say "miaw" and nothing else.';

const REDACTED_HEADERS = new Set(['cookie', 'set-cookie']);

export interface GrokWebLoginOptions {
  /** Chromium/Chrome binary; defaults to system Chrome, then discovery (GROK_BROWSER_PATH / QWEN_BROWSER_PATH, Playwright cache). */
  executablePath?: string;
  /** Defaults to https://grok.com. */
  siteUrl?: string;
  /** How long to wait for the user to finish signing in. */
  timeoutMs?: number;
  /** Where to write GROK_WEB_SESSION; defaults to the repo-root .grok-web-token.env. */
  tokenFilePath?: string;
  /** Persistent profile the login lands in (.grok-web-profile). */
  profileDir?: string;
  /** Where to write the capture manifest; defaults to .grok-web-capture-manifest.json. */
  manifestPath?: string;
  /** Skip the post-login protocol capture (session only). */
  skipProtocolCapture?: boolean;
  log?: (message: string) => void;
}

export interface GrokCaptureEntry {
  method: string;
  url: string;
  requestHeaders: Record<string, string>;
  requestBody?: unknown;
  status?: number;
  responseHeaders?: Record<string, string>;
  responseBody?: unknown;
}

export interface GrokWsFrameEntry {
  direction: 'sent' | 'received';
  url: string;
  payload: unknown;
  at: string;
}

export interface GrokCaptureManifest {
  capturedAt: string;
  siteUrl: string;
  userAgent?: string;
  siteVerificationMeta?: string;
  /** In-page POST /rest/rate-limits probe (tier-shape evidence; best-effort). */
  rateLimitProbe?: unknown;
  localStorageKeys: string[];
  cookieNames: string[];
  requests: GrokCaptureEntry[];
  websockets: { url: string; frames: GrokWsFrameEntry[] }[];
}

export interface GrokWebSession {
  /** The `sso` cookie value; `sso-rw` usually carries the same token. */
  ssoToken: string;
  /** Full grok.com cookie jar at capture time (analytics excluded) for node-transport seeding. */
  cookies: { name: string; value: string }[];
  userAgent: string;
  userId?: string;
  capturedAt: string;
}

export interface GrokWebLoginResult {
  session: GrokWebSession;
  rateLimitProbe?: unknown;
  filePath: string;
  manifestPath: string;
  manifest: GrokCaptureManifest;
}

export async function runGrokWebLoginCapture(
  options: GrokWebLoginOptions = {}
): Promise<GrokWebLoginResult> {
  const siteUrl = (options.siteUrl ?? 'https://grok.com').replace(/\/$/, '');
  const timeoutMs = options.timeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS;
  const log = options.log ?? (() => {});
  const filePath = resolveTokenFilePath(options.tokenFilePath);
  const manifestPath = resolveManifestPath(options.manifestPath);

  const explicitBrowser =
    options.executablePath ??
    process.env.GROK_BROWSER_PATH ??
    process.env.QWEN_BROWSER_PATH;

  const profileDir = resolveProfileDir(options.profileDir);
  const launchOptions = {
    headless: false,
    args: [
      '--no-first-run',
      '--no-default-browser-check',
      // Cloudflare's check loops forever on automation-flagged browsers;
      // hiding the automation markers lets a human pass it normally.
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
    log('grok-web: opening grok.com in THIS browser window.');
    log('grok-web: it is a fresh profile — your saved passwords are NOT here; type them once.');
    log(
      `grok-web: waiting up to ${Math.round(timeoutMs / 60_000)} minutes for the sign-in to complete...`
    );
    log('grok-web: if a Cloudflare check appears, complete it in the window.');
    await page.goto(siteUrl, { waitUntil: 'commit', timeout: 45_000 }).catch(() => undefined);

    const ssoToken = await pollForSsoCookie(context, timeoutMs, log);
    log('grok-web: sso cookie detected — login captured.');

    const siteVerificationMeta = await readSiteVerificationMeta(page);
    const rateLimitProbe = await probeRateLimits(page, log);
    let userId = recorder.userId;

    let manifest = await buildManifest(context, siteUrl, recorder, siteVerificationMeta);
    manifest.rateLimitProbe = rateLimitProbe;
    if (!options.skipProtocolCapture) {
      manifest = await runProtocolCapture(context, recorder, siteUrl, log, {
        siteVerificationMeta,
        rateLimitProbe
      });
      userId = userId ?? recorder.userId;
    }

    const session = await buildSession(context, {
      ssoToken,
      userAgent: manifest.userAgent ?? '',
      userId
    });

    await writeTokenFile(filePath, session);
    await writeManifestFile(manifestPath, manifest);
    log(`grok-web: session saved to ${filePath}`);
    log(`grok-web: capture manifest saved to ${manifestPath}`);
    return { session, rateLimitProbe, filePath, manifestPath, manifest };
  } finally {
    await context.close().catch(() => {
      // The user may have closed the window already.
    });
    // The profile persists deliberately so re-captures (and the resident
    // browser transport) reuse this exact Cloudflare clearance. The sso
    // cookies themselves are session-scoped, so the durable credential is
    // the session blob written below — the agent re-seeds from it on every
    // launch.
  }
}

class CaptureRecorder {
  readonly entries: GrokCaptureEntry[] = [];
  readonly websockets: { url: string; frames: GrokWsFrameEntry[] }[] = [];
  private readonly pending = new Map<import('playwright-core').Request, GrokCaptureEntry>();

  onRequest(request: import('playwright-core').Request): void {
    const url = request.url();
    if (!isProtocolUrl(url)) {
      return;
    }
    const entry: GrokCaptureEntry = {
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
        const headerUserId = headers['x-xai-user-id'];
        if (headerUserId) {
          this.noteUserId(headerUserId);
        }
      })
      .catch(() => undefined);
    const postData = request.postData();
    if (postData !== null) {
      entry.requestBody = parseMaybeJson(postData);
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
    // body() waits for the stream to finish — right for both plain JSON and
    // streamed NDJSON completions (which end within seconds of the message
    // ending).
    void response
      .body()
      .then((buffer) => {
        const text = buffer.toString('utf8');
        const parsed = parseMaybeJson(text);
        entry.responseBody = parsed ?? text.slice(0, MAX_BODY_CHARS);
        if (parsed) {
          this.scanForUserId(parsed);
        }
      })
      .catch(() => undefined);
  }

  /** The xAI user id, lifted from live traffic (the WebSocket gateway URL carries ?uid=…, and REST/WS payloads carry userId-ish fields). */
  userId: string | undefined;

  private noteUserId(value: string): void {
    if (!this.userId && value) {
      this.userId = value;
    }
  }

  private scanForUserId(value: unknown, depth = 0): void {
    if (depth > 4 || value === null || typeof value !== 'object') {
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        this.scanForUserId(item, depth + 1);
      }
      return;
    }
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (
        /^(userId|userID|user_id|accountId)$/i.test(key) &&
        typeof entry === 'string' &&
        entry.length >= 8
      ) {
        this.noteUserId(entry);
      }
      this.scanForUserId(entry, depth + 1);
    }
  }

  onWebsocket(ws: WebSocket): void {
    const url = ws.url();
    if (!url.includes('grok.com')) {
      return;
    }
    const socket = { url, frames: [] as GrokWsFrameEntry[] };
    this.websockets.push(socket);
    const uid = new URL(url).searchParams.get('uid');
    if (uid) {
      this.userId = uid;
    }
    const push = (direction: 'sent' | 'received', payload: unknown) => {
      if (socket.frames.length >= MAX_WS_FRAMES) {
        return;
      }
      socket.frames.push({
        direction,
        url,
        payload: typeof payload === 'string' ? truncate(payload) : `[binary ${String(payload)}]`,
        at: new Date().toISOString()
      });
    };
    ws.on('framesent', (frame: { payload: string | unknown }) => push('sent', frame.payload));
    ws.on('framereceived', (frame: { payload: string | unknown }) => {
      push('received', frame.payload);
      if (typeof frame.payload === 'string') {
        this.scanForUserId(parseMaybeJson(frame.payload));
      }
    });
  }

  chatExchangesSeen(): number {
    const rest = this.entries.filter(
      (entry) =>
        entry.method === 'POST' && /\/rest\/app-chat\/conversations\/new/.test(entry.url)
    ).length;
    const wsDone = this.websockets.reduce(
      (sum, socket) =>
        sum +
        socket.frames.filter(
          (frame) =>
            frame.direction === 'received' &&
            typeof frame.payload === 'string' &&
            (/response\.done/.test(frame.payload) || /"messageTag"\s*:\s*"final"/.test(frame.payload))
        ).length,
      0
    );
    return Math.max(rest, wsDone > 0 ? 1 : 0) + (rest > 0 && wsDone > 0 ? 0 : 0);
  }
}

function isProtocolUrl(url: string): boolean {
  if (!url.includes('grok.com')) {
    return false;
  }
  return /\/rest\/|\/api\/|\/ws\//.test(url);
}

function attachRecorder(context: BrowserContext, recorder: CaptureRecorder): void {
  context.on('request', (request) => recorder.onRequest(request));
  context.on('response', (response) => recorder.onResponse(response));
  // 'websocket' is a Page event in playwright — hook every page, current and future.
  const hookPage = (page: Page) => {
    page.on('websocket', (ws) => recorder.onWebsocket(ws));
  };
  for (const page of context.pages()) {
    hookPage(page);
  }
  context.on('page', hookPage);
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

function truncate(text: string): string {
  return text.length > MAX_BODY_CHARS ? `${text.slice(0, MAX_BODY_CHARS)}…` : text;
}

function parseMaybeJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

async function pollForSsoCookie(
  context: BrowserContext,
  timeoutMs: number,
  log: (message: string) => void
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  let announced = false;

  while (Date.now() < deadline) {
    if (context.isClosed()) {
      throw new Error('The login browser window was closed before the sign-in completed.');
    }

    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));

    const sso = await findSsoCookie(context);
    if (!sso) {
      if (!announced) {
        announced = true;
        log('grok-web: still waiting for the sign-in to finish in the capture window...');
      }
      continue;
    }
    return sso;
  }

  throw new Error(
    `No signed-in grok.com sso cookie appeared within ${Math.round(timeoutMs / 60_000)} minutes. ` +
      'Run the login capture again and complete the sign-in in the opened browser window.'
  );
}

async function findSsoCookie(context: BrowserContext): Promise<string | undefined> {
  try {
    const cookies = await context.cookies('https://grok.com');
    const sso = cookies.find((cookie) => cookie.name === 'sso');
    return sso?.value || undefined;
  } catch {
    return undefined;
  }
}

async function readSiteVerificationMeta(page: Page): Promise<string | undefined> {
  return page
    .evaluate(() => {
      const meta = document.querySelector(
        'meta[name="grok-site-verification"]'
      ) as HTMLMetaElement | null;
      return meta?.content ?? undefined;
    })
    .catch(() => undefined);
}

/**
 * Best-effort in-page rate-limits probe: validates the session through the
 * page's own cookie jar and — when the endpoint answers — records the quota
 * shape that distinguishes Basic / SuperGrok / SuperGrok Heavy accounts.
 */
async function probeRateLimits(
  page: Page,
  log: (message: string) => void
): Promise<unknown> {
  const probe = await page
    .evaluate(async () => {
      const response = await fetch('/rest/rate-limits', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ modelName: 'auto' }),
        credentials: 'include'
      }).catch(() => undefined);
      if (!response) {
        return { error: 'fetch failed' };
      }
      const text = await response.text().catch(() => '');
      return { status: response.status, body: text.slice(0, 2_000) };
    })
    .catch(() => undefined);
  if (probe && typeof probe === 'object' && 'status' in probe) {
    log(`grok-web: rate-limits probe status ${String(probe.status)}.`);
  } else {
    log('grok-web: rate-limits probe unavailable (recorded as a data point).');
  }
  return probe;
}

async function runProtocolCapture(
  context: BrowserContext,
  recorder: CaptureRecorder,
  siteUrl: string,
  log: (message: string) => void,
  carried: { siteVerificationMeta?: string; rateLimitProbe?: unknown } = {}
): Promise<GrokCaptureManifest> {
  log('grok-web: protocol capture — in the SAME browser window, please:');
  log(`grok-web:   1. send this message to Grok: ${GROK_CAPTURE_PHRASE}`);
  log('grok-web:   2. switch the model picker to another model you can access (if any) and send it again');
  log('grok-web: no other text is needed; recorded traffic ends up in the local manifest.');

  const deadline = Date.now() + CAPTURE_WINDOW_MS;
  let lastAnnounced = 0;
  while (Date.now() < deadline) {
    if (context.isClosed()) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    const seen = recorder.chatExchangesSeen();
    if (seen >= MAX_CHAT_EXCHANGES_TO_WAIT_FOR) {
      break;
    }
    if (Date.now() - lastAnnounced > 30_000) {
      lastAnnounced = Date.now();
      log(
        `grok-web: captured ${seen}/${MAX_CHAT_EXCHANGES_TO_WAIT_FOR} chat exchange(s) so far; waiting...`
      );
    }
  }

  // Give trailing streams/frames a moment to land in the recorder.
  await new Promise((resolve) => setTimeout(resolve, 3_000));

  const manifest = await buildManifest(context, siteUrl, recorder, carried.siteVerificationMeta);
  manifest.rateLimitProbe = carried.rateLimitProbe;
  const restChats = manifest.requests.filter((entry) =>
    /\/rest\/app-chat\/conversations\/new/.test(entry.url)
  );
  log(
    `grok-web: captured ${manifest.requests.length} API request(s), ` +
      `${manifest.websockets.length} websocket(s) with ` +
      `${manifest.websockets.reduce((sum, socket) => sum + socket.frames.length, 0)} frame(s).`
  );
  for (const socket of manifest.websockets) {
    log(`grok-web: websocket: ${socket.url}`);
  }
  for (const entry of restChats) {
    const body = entry.requestBody as { modelName?: string } | undefined;
    log(`grok-web: conversations/new: modelName=${String(body?.modelName)}`);
  }
  return manifest;
}

async function buildManifest(
  context: BrowserContext,
  siteUrl: string,
  recorder: CaptureRecorder,
  siteVerificationMeta?: string
): Promise<GrokCaptureManifest> {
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
    siteVerificationMeta,
    localStorageKeys: [...localStorageKeys].sort(),
    cookieNames,
    requests: recorder.entries,
    websockets: recorder.websockets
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

async function buildSession(
  context: BrowserContext,
  parts: { ssoToken: string; userAgent: string; userId?: string }
): Promise<GrokWebSession> {
  const all = await context.cookies('https://grok.com').catch(() => []);
  const jar = all
    .filter((cookie) => !/^(__Host-GAPS|__cf_bm|_ga|_gat|_gid|__utm)/.test(cookie.name))
    .map((cookie) => ({ name: cookie.name, value: cookie.value }));
  return {
    ssoToken: parts.ssoToken,
    cookies: jar,
    userAgent: parts.userAgent,
    userId: parts.userId,
    capturedAt: new Date().toISOString()
  };
}

function resolveProfileDir(explicit?: string): string {
  if (explicit) {
    return explicit;
  }
  if (process.env.GROK_WEB_PROFILE_DIR) {
    return process.env.GROK_WEB_PROFILE_DIR;
  }
  return fileURLToPath(new URL('../../../.grok-web-profile', import.meta.url));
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
    log('grok-web: system Chrome unavailable, falling back to discovered Chromium.');
    const discovered = findChromiumExecutable();
    if (!discovered) {
      throw new Error(
        'grok-web login capture needs a Chromium/Chrome binary, but none was found. ' +
          'Set GROK_BROWSER_PATH or install one (the Playwright cache from the zai sidecar also works).'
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
  const repoRootFile = fileURLToPath(new URL('../../../.grok-web-token.env', import.meta.url));
  return explicit ? join(dirname(repoRootFile), explicit) : repoRootFile;
}

function resolveManifestPath(explicit?: string): string {
  if (explicit && isAbsolute(explicit)) {
    return explicit;
  }
  const repoRootFile = fileURLToPath(
    new URL('../../../.grok-web-capture-manifest.json', import.meta.url)
  );
  return explicit ? join(dirname(repoRootFile), explicit) : repoRootFile;
}

async function writeTokenFile(path: string, session: GrokWebSession): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `GROK_WEB_SESSION=${JSON.stringify(session)}\n`, {
    mode: 0o600
  });
  await chmod(path, 0o600).catch(() => {
    // Windows and some filesystems reject chmod; the write already succeeded.
  });
}

async function writeManifestFile(path: string, manifest: GrokCaptureManifest): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(manifest, null, 2)}\n`, {
    mode: 0o600
  });
  await chmod(path, 0o600).catch(() => {
    // Best-effort only; the manifest is a local research artifact.
  });
}
