import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type BrowserContext } from 'playwright-core';
import { findChromiumExecutable } from './qwen-baxia-harvester.js';

/**
 * Captures a logged-in kimi.com session for the kimi-web provider: a
 * headful Chromium on a persistent profile where the user signs in by
 * hand. kimi.com's chat runs over the Connect protocol (gRPC-JSON over
 * HTTP) at /apiv2/kimi.gateway.chat.v1.ChatService/Chat, so the recorder
 * decodes the binary connect+json response frames into JSON events for
 * the manifest. Credentials are lifted from BOTH live traffic (the
 * Authorization bearer the app actually sends) and localStorage (the
 * refresh token may only live there), and the browser's real
 * X-Msh-Device-Id is harvested from traffic — the per-account device id
 * is part of kimi.com's anti-abuse framing, so the connector replays the
 * browser's id instead of minting a fresh one.
 *
 * Beyond the token, the capture records a protocol manifest: while the
 * window stays open the user sends two short messages (plain + thinking),
 * and every /apiv2 and /api/auth exchange lands in
 * .kimi-web-capture-manifest.json with secrets (authorization header,
 * cookies, token values) redacted. The manifest is what pins the
 * provider's request shapes, model ids, and stream event shapes against
 * the live site.
 */

const DEFAULT_LOGIN_TIMEOUT_MS = 10 * 60 * 1000;
const POLL_INTERVAL_MS = 2_000;
const CAPTURE_WINDOW_MS = 5 * 60 * 1000;
const MAX_COMPLETIONS_TO_WAIT_FOR = 2;
const MAX_BODY_CHARS = 40_000;

/** Fixed innocuous phrase so recorded bodies stay committable as fixtures. */
export const KIMI_CAPTURE_PHRASE = 'Say "miaw" and nothing else.';

const REDACTED_HEADERS = new Set(['cookie', 'set-cookie']);

export interface KimiWebLoginOptions {
  /** Chromium/Chrome binary; defaults to system Chrome, then discovery (KIMI_BROWSER_PATH / QWEN_BROWSER_PATH, Playwright cache). */
  executablePath?: string;
  /** Defaults to https://www.kimi.ai (kimi.com redirects international accounts there). */
  siteUrl?: string;
  /** How long to wait for the user to finish signing in. */
  timeoutMs?: number;
  /** Where to write KIMI_WEB_TOKEN; defaults to the repo-root .kimi-web-token.env. */
  tokenFilePath?: string;
  /** Persistent profile the login lands in (.kimi-web-profile). */
  profileDir?: string;
  /** Where to write the capture manifest; defaults to .kimi-web-capture-manifest.json. */
  manifestPath?: string;
  /** Skip the post-login protocol capture (token only). */
  skipProtocolCapture?: boolean;
  log?: (message: string) => void;
}

export interface KimiCaptureEntry {
  method: string;
  url: string;
  requestHeaders: Record<string, string>;
  requestBody?: unknown;
  status?: number;
  responseHeaders?: Record<string, string>;
  responseBody?: unknown;
}

export interface KimiCaptureManifest {
  capturedAt: string;
  siteUrl: string;
  userAgent?: string;
  localStorageKeys: string[];
  cookieNames: string[];
  requests: KimiCaptureEntry[];
}

/** The durable credential blob written to .kimi-web-token.env. */
export interface KimiWebSession {
  /** Long-lived token from browser storage; exchanged for access JWTs at runtime. */
  refreshToken?: string;
  /** A live access JWT, if one was observed; refreshed via refreshToken when it expires. */
  accessToken?: string;
  /** The browser's real X-Msh-Device-Id, replayed by the connector. */
  deviceId?: string;
  userAgent?: string;
  capturedAt?: string;
}

export interface KimiWebLoginResult {
  session: KimiWebSession;
  filePath: string;
  manifestPath: string;
  manifest: KimiCaptureManifest;
}

export async function runKimiWebLoginCapture(
  options: KimiWebLoginOptions = {}
): Promise<KimiWebLoginResult> {
  // kimi.com routes international accounts to kimi.ai client-side (both
  // hosts serve the same app — verified live 2026-10-04), so the capture
  // targets kimi.ai directly: the credentials and the /apiv2 gateway both
  // live on that origin for non-CN accounts.
  const siteUrl = (options.siteUrl ?? 'https://www.kimi.ai').replace(/\/$/, '');
  const timeoutMs = options.timeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS;
  const log = options.log ?? (() => {});
  const filePath = resolveTokenFilePath(options.tokenFilePath);
  const manifestPath = resolveManifestPath(options.manifestPath);

  const explicitBrowser =
    options.executablePath ??
    process.env.KIMI_BROWSER_PATH ??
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
    log('kimi-web: opening kimi.com in THIS browser window.');
    log('kimi-web: it is a fresh profile — your saved passwords are NOT here; type them once.');
    log(
      `kimi-web: waiting up to ${Math.round(timeoutMs / 60_000)} minutes for the login to complete...`
    );
    log('kimi-web: if a captcha or verification step appears, complete it in the window.');
    await page.goto(siteUrl, { waitUntil: 'commit', timeout: 45_000 }).catch(() => undefined);

    const storage = await pollForLogin(context, recorder, siteUrl, timeoutMs, log);
    const session = await validateSession(context, recorder, siteUrl, storage, log);
    log('kimi-web: login detected, credentials captured.');

    let manifest = await buildManifest(context, siteUrl, recorder);
    if (!options.skipProtocolCapture) {
      manifest = await runProtocolCapture(context, recorder, siteUrl, log);
    }

    await writeTokenFile(filePath, session);
    await writeManifestFile(manifestPath, manifest);
    log(`kimi-web: session saved to ${filePath}`);
    log(`kimi-web: capture manifest saved to ${manifestPath}`);
    return { session, filePath, manifestPath, manifest };
  } finally {
    await context.close().catch(() => {
      // The user may have closed the window already.
    });
    // The profile persists deliberately so re-captures (and a possible
    // resident-browser transport) reuse this exact login.
  }
}

class CaptureRecorder {
  readonly entries: KimiCaptureEntry[] = [];
  /**
   * The live bearer (access JWT) lifted from an actual API request the
   * browser sent, plus the X-Msh-Device-Id it traveled with. Real traffic
   * is the authoritative source — storage wrappers can lag or lie.
   */
  bearerToken: string | undefined;
  deviceId: string | undefined;
  private readonly pending = new Map<import('playwright-core').Request, KimiCaptureEntry>();

  onRequest(request: import('playwright-core').Request): void {
    const url = request.url();
    if (!isProtocolUrl(url)) {
      return;
    }
    const entry: KimiCaptureEntry = {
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
        const authorization = headers.authorization ?? headers.Authorization;
        if (typeof authorization === 'string' && authorization.startsWith('Bearer ')) {
          const token = authorization.slice('Bearer '.length).trim();
          if (token.length > 0) {
            this.bearerToken = token;
          }
        }
        const device = headers['x-msh-device-id'] ?? headers['X-Msh-Device-Id'];
        if (typeof device === 'string' && /^\d{10,}$/.test(device)) {
          this.deviceId = device;
        }
      })
      .catch(() => undefined);
    const postData = request.postData();
    if (postData !== null) {
      entry.requestBody = decodeMaybeConnect(postData);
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
    // and the connect+json chat stream (which ends within seconds of the
    // message ending).
    void response
      .body()
      .then((buffer) => {
        entry.responseBody = decodeConnectBody(buffer);
      })
      .catch(() => undefined);
  }

  completionsSeen(): number {
    return this.entries.filter((entry) => entry.url.includes('ChatService/Chat')).length;
  }
}

function isProtocolUrl(url: string): boolean {
  return url.includes('/apiv2/') || url.includes('/api/auth/');
}

/**
 * Decodes a connect+json request/response into readable JSON for the
 * manifest. Connect frames carry a 5-byte prefix (1 flag byte + 4-byte
 * big-endian length) before each compact-JSON payload; unary JSON
 * requests (application/json) pass through unchanged.
 */
function decodeMaybeConnect(text: string): unknown {
  const parsed = parseMaybeJson(text);
  if (parsed !== undefined) {
    return parsed;
  }
  const frames = decodeConnectFrames(Buffer.from(text, 'utf8'));
  if (frames.length > 0) {
    return frames;
  }
  return text.slice(0, MAX_BODY_CHARS);
}

function decodeConnectBody(buffer: Buffer): unknown {
  const text = buffer.toString('utf8');
  const parsed = parseMaybeJson(text);
  if (parsed !== undefined) {
    return parsed;
  }
  const frames = decodeConnectFrames(buffer);
  if (frames.length > 0) {
    return frames.slice(0, 200);
  }
  return buffer.toString('base64').slice(0, MAX_BODY_CHARS);
}

/** Walks connect frames (flag byte + BE length + payload), skipping the end-of-stream trailer. */
export function decodeConnectFrames(buffer: Buffer): unknown[] {
  const frames: unknown[] = [];
  let offset = 0;
  while (offset + 5 <= buffer.length) {
    const flag = buffer[offset];
    const length = buffer.readUInt32BE(offset + 1);
    const start = offset + 5;
    const end = start + length;
    if (end > buffer.length) {
      break;
    }
    if ((flag & 0x80) === 0) {
      const payload = buffer.subarray(start, end).toString('utf8');
      const parsed = parseMaybeJson(payload);
      if (parsed !== undefined) {
        frames.push(parsed);
      }
    }
    offset = end;
  }
  return frames;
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

interface StorageSnapshot {
  refreshToken?: string;
  accessToken?: string;
  tokenKeyNames: string[];
}

/**
 * Polls for the signed-in state: an Authorization bearer on live /apiv2
 * traffic, or a token-bearing localStorage key. Returns whichever
 * credentials surfaced.
 */
async function pollForLogin(
  context: BrowserContext,
  recorder: CaptureRecorder,
  siteUrl: string,
  timeoutMs: number,
  log: (message: string) => void
): Promise<StorageSnapshot> {
  const deadline = Date.now() + timeoutMs;
  const origin = new URL(siteUrl).origin;
  let announced = false;

  while (Date.now() < deadline) {
    if (context.isClosed()) {
      throw new Error('The login browser window was closed before the sign-in completed.');
    }

    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));

    const storage = await scrapeStorage(context, origin);
    const bearer = recorder.bearerToken;
    if (!bearer && !storage.refreshToken && !storage.accessToken) {
      if (!announced) {
        announced = true;
        log('kimi-web: still waiting for the sign-in to finish in the capture window...');
      }
      continue;
    }
    return storage;
  }

  throw new Error(
    `No signed-in kimi.com credentials appeared within ${Math.round(timeoutMs / 60_000)} minutes. ` +
      'Run the login capture again and complete the sign-in in the opened browser window.'
  );
}

/**
 * Scrapes localStorage on the site's origin for token-bearing keys. Full
 * values are returned for capture (in memory only — the manifest records
 * key names, never token values).
 */
async function scrapeStorage(
  context: BrowserContext,
  origin: string
): Promise<StorageSnapshot> {
  const snapshot: StorageSnapshot = { tokenKeyNames: [] };
  for (const page of context.pages()) {
    if (!page.url().startsWith(origin)) {
      continue;
    }
    const found = await page
      .evaluate(() => {
        const out: { key: string; value: string }[] = [];
        for (let i = 0; i < window.localStorage.length; i += 1) {
          const key = window.localStorage.key(i);
          if (key === null) {
            continue;
          }
          const value = window.localStorage.getItem(key);
          if (value !== null) {
            out.push({ key, value });
          }
        }
        return out;
      })
      .catch(() => undefined);
    if (!found) {
      continue;
    }
    for (const { key, value } of found) {
      const looksLikeToken =
        /token|auth|refresh|session|credential/i.test(key) ||
        (value.startsWith('eyJ') && value.split('.').length === 3);
      if (!looksLikeToken) {
        continue;
      }
      snapshot.tokenKeyNames.push(key);
      // Some sites wrap tokens in JSON storage entries.
      for (const candidate of iterateTokenCandidates(key, value)) {
        if (candidate.value.startsWith('eyJ') && candidate.value.split('.').length === 3) {
          if (candidate.isRefresh) {
            snapshot.refreshToken ??= candidate.value;
          } else {
            snapshot.accessToken ??= candidate.value;
          }
        } else if (candidate.isRefresh && candidate.value.length >= 20) {
          // Refresh tokens are opaque strings, not JWTs.
          snapshot.refreshToken ??= candidate.value;
        }
      }
    }
  }
  snapshot.tokenKeyNames = [...new Set(snapshot.tokenKeyNames)].sort();
  return snapshot;
}

function iterateTokenCandidates(key: string, value: string): { key: string; value: string; isRefresh: boolean }[] {
  const candidates = [{ key, value, isRefresh: /refresh/i.test(key) }];
  const parsed = parseMaybeJson(value);
  if (parsed !== null && typeof parsed === 'object') {
    for (const [childKey, childValue] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof childValue === 'string' && childValue.length >= 20) {
        candidates.push({
          key: `${key}.${childKey}`,
          value: childValue,
          isRefresh: /refresh/i.test(childKey)
        });
      }
    }
  }
  return candidates;
}

/**
 * Cross-checks the harvested credentials against the live config service
 * (GetAvailableModels is the cheapest authenticated surface) and folds
 * the traffic-lifted bearer + device id into the session.
 */
async function validateSession(
  context: BrowserContext,
  recorder: CaptureRecorder,
  siteUrl: string,
  storage: StorageSnapshot,
  log: (message: string) => void
): Promise<KimiWebSession> {
  const accessToken = recorder.bearerToken ?? storage.accessToken;
  if (!accessToken && !storage.refreshToken) {
    throw new Error(
      'No kimi.com credential could be harvested (neither traffic bearer nor storage token). ' +
        'Make sure the sign-in fully completed, then run the login capture again.'
    );
  }

  const session: KimiWebSession = {
    refreshToken: storage.refreshToken,
    accessToken,
    deviceId: recorder.deviceId,
    capturedAt: new Date().toISOString()
  };

  if (accessToken) {
    const models = await fetchAvailableModels(context, siteUrl, accessToken, recorder.deviceId);
    if (models) {
      log(`kimi-web: token validated; ${models} model(s) visible on GetAvailableModels.`);
    } else {
      log('kimi-web: token captured but GetAvailableModels did not answer — continuing anyway.');
    }
  } else {
    log('kimi-web: refresh token captured (no traffic bearer yet) — will validate via refresh exchange.');
  }
  if (!session.deviceId) {
    log('kimi-web: no X-Msh-Device-Id observed yet — the connector will mint a stable one.');
  }
  return session;
}

async function fetchAvailableModels(
  context: BrowserContext,
  siteUrl: string,
  accessToken: string,
  deviceId?: string
): Promise<number | undefined> {
  const headers: Record<string, string> = {
    authorization: `Bearer ${accessToken}`,
    'content-type': 'application/json',
    'x-msh-platform': 'web'
  };
  if (deviceId) {
    headers['x-msh-device-id'] = deviceId;
  }
  const response = await context.request
    .post(`${siteUrl}/apiv2/kimi.gateway.config.v1.ConfigService/GetAvailableModels`, {
      headers,
      data: {}
    })
    .catch(() => undefined);
  const payload = ((await response?.json().catch(() => undefined)) ?? {}) as {
    availableModels?: unknown[];
    available_models?: unknown[];
  };
  const models = payload.availableModels ?? payload.available_models;
  return Array.isArray(models) ? models.length : undefined;
}

async function runProtocolCapture(
  context: BrowserContext,
  recorder: CaptureRecorder,
  siteUrl: string,
  log: (message: string) => void
): Promise<KimiCaptureManifest> {
  log('kimi-web: protocol capture — in the SAME browser window, please:');
  log(`kimi-web:   1. with the DEFAULT (non-thinking) model, send: ${KIMI_CAPTURE_PHRASE}`);
  log('kimi-web:   2. switch to a THINKING model variant (if offered), send it again:');
  log(`kimi-web:      ${KIMI_CAPTURE_PHRASE}`);
  log('kimi-web: no other text is needed; recorded request bodies end up in the local manifest.');

  const deadline = Date.now() + CAPTURE_WINDOW_MS;
  let lastAnnounced = 0;
  while (Date.now() < deadline) {
    if (context.isClosed()) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    const seen = recorder.completionsSeen();
    if (seen >= MAX_COMPLETIONS_TO_WAIT_FOR) {
      break;
    }
    if (Date.now() - lastAnnounced > 30_000) {
      lastAnnounced = Date.now();
      log(
        `kimi-web: captured ${seen}/${MAX_COMPLETIONS_TO_WAIT_FOR} chat exchange(s) so far; waiting...`
      );
    }
  }

  // Give the trailing connect stream a moment to land in the recorder.
  await new Promise((resolve) => setTimeout(resolve, 3_000));

  const completions = recorder.entries.filter((entry) =>
    entry.url.includes('ChatService/Chat')
  );
  log(
    `kimi-web: captured ${completions.length} chat exchange(s), ` +
      `${recorder.entries.filter((entry) => entry.url.includes('GetAvailableModels')).length} model-list call(s), ` +
      `${recorder.entries.filter((entry) => entry.url.includes('/api/auth/')).length} auth exchange(s).`
  );
  for (const entry of completions) {
    const body = entry.requestBody;
    const scenario = readScenario(body);
    log(`kimi-web: chat: scenario=${scenario ?? '<unparsed>'}`);
  }
  return buildManifest(context, siteUrl, recorder);
}

function readScenario(body: unknown): string | undefined {
  const record = Array.isArray(body) ? (body[0] as Record<string, unknown>) : body;
  if (record === null || typeof record !== 'object') {
    return undefined;
  }
  const scenario = (record as Record<string, unknown>).scenario;
  return typeof scenario === 'string' ? scenario : undefined;
}

async function buildManifest(
  context: BrowserContext,
  siteUrl: string,
  recorder: CaptureRecorder
): Promise<KimiCaptureManifest> {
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
  if (process.env.KIMI_WEB_PROFILE_DIR) {
    return process.env.KIMI_WEB_PROFILE_DIR;
  }
  return fileURLToPath(new URL('../../../.kimi-web-profile', import.meta.url));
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
    log('kimi-web: system Chrome unavailable, falling back to discovered Chromium.');
    const discovered = findChromiumExecutable();
    if (!discovered) {
      throw new Error(
        'kimi-web login capture needs a Chromium/Chrome binary, but none was found. ' +
          'Set KIMI_BROWSER_PATH or install one (the Playwright cache from the zai sidecar also works).'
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
    new URL('../../../.kimi-web-token.env', import.meta.url)
  );
  return explicit ? join(dirname(repoRootFile), explicit) : repoRootFile;
}

function resolveManifestPath(explicit?: string): string {
  if (explicit && isAbsolute(explicit)) {
    return explicit;
  }
  const repoRootFile = fileURLToPath(
    new URL('../../../.kimi-web-capture-manifest.json', import.meta.url)
  );
  return explicit ? join(dirname(repoRootFile), explicit) : repoRootFile;
}

async function writeTokenFile(path: string, session: KimiWebSession): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `KIMI_WEB_TOKEN=${JSON.stringify(session)}\n`, {
    mode: 0o600
  });
  await chmod(path, 0o600).catch(() => {
    // Windows and some filesystems reject chmod; the write already succeeded.
  });
}

async function writeManifestFile(path: string, manifest: KimiCaptureManifest): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(manifest, null, 2)}\n`, {
    mode: 0o600
  });
  await chmod(path, 0o600).catch(() => {
    // Best-effort only; the manifest is a local research artifact.
  });
}
