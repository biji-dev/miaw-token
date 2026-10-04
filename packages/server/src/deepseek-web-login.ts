import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type BrowserContext } from 'playwright-core';
import { findChromiumExecutable } from './qwen-baxia-harvester.js';

/**
 * Captures a logged-in chat.deepseek.com session for the deepseek-web
 * provider: a headful Chromium on a persistent profile where the user
 * signs in by hand. The userToken is lifted from the Bearer header of an
 * actual API request the signed-in browser sends (the site no longer
 * reliably exposes it via localStorage) and validated through
 * /api/v0/users/current, whose envelope — not its HTTP status — carries
 * auth failures.
 *
 * Beyond the token, the capture records a protocol manifest: while the
 * window stays open the user sends one or two short messages, and every
 * /api/v0 exchange (create_pow_challenge, chat_session/create,
 * chat/completion SSE, …) plus any .wasm asset load lands in
 * .deepseek-web-capture-manifest.json with secrets (authorization header,
 * cookies) redacted. The manifest is what pins the provider's request
 * shapes, model ids, and PoW header encoding against the live site.
 */

const DEFAULT_LOGIN_TIMEOUT_MS = 10 * 60 * 1000;
const POLL_INTERVAL_MS = 2_000;
const CAPTURE_WINDOW_MS = 5 * 60 * 1000;
const MAX_COMPLETIONS_TO_WAIT_FOR = 2;
const MAX_SSE_BODY_CHARS = 40_000;

/** Fixed innocuous phrase so recorded bodies stay committable as fixtures. */
export const DEEPSEEK_CAPTURE_PHRASE = 'Say "miaw" and nothing else.';

const REDACTED_HEADERS = new Set(['cookie', 'set-cookie']);

export interface DeepseekWebLoginOptions {
  /** Chromium/Chrome binary; defaults to system Chrome, then discovery (DEEPSEEK_BROWSER_PATH / QWEN_BROWSER_PATH, Playwright cache). */
  executablePath?: string;
  /** Defaults to https://chat.deepseek.com. */
  siteUrl?: string;
  /** How long to wait for the user to finish signing in. */
  timeoutMs?: number;
  /** Where to write DEEPSEEK_WEB_TOKEN; defaults to the repo-root .deepseek-web-token.env. */
  tokenFilePath?: string;
  /** Persistent profile the login lands in (.deepseek-web-profile). */
  profileDir?: string;
  /** Where to write the capture manifest; defaults to .deepseek-web-capture-manifest.json. */
  manifestPath?: string;
  /** Skip the post-login protocol capture (token only). */
  skipProtocolCapture?: boolean;
  log?: (message: string) => void;
}

export interface DeepseekCaptureEntry {
  method: string;
  url: string;
  requestHeaders: Record<string, string>;
  requestBody?: unknown;
  status?: number;
  responseHeaders?: Record<string, string>;
  responseBody?: unknown;
}

export interface DeepseekCaptureManifest {
  capturedAt: string;
  siteUrl: string;
  userAgent?: string;
  localStorageKeys: string[];
  cookieNames: string[];
  requests: DeepseekCaptureEntry[];
}

export interface DeepseekWebLoginResult {
  userToken: string;
  email?: string;
  filePath: string;
  manifestPath: string;
  manifest: DeepseekCaptureManifest;
}

export async function runDeepseekWebLoginCapture(
  options: DeepseekWebLoginOptions = {}
): Promise<DeepseekWebLoginResult> {
  const siteUrl = (options.siteUrl ?? 'https://chat.deepseek.com').replace(/\/$/, '');
  const timeoutMs = options.timeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS;
  const log = options.log ?? (() => {});
  const filePath = resolveTokenFilePath(options.tokenFilePath);
  const manifestPath = resolveManifestPath(options.manifestPath);

  const explicitBrowser =
    options.executablePath ??
    process.env.DEEPSEEK_BROWSER_PATH ??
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
    log('deepseek-web: opening chat.deepseek.com in THIS browser window.');
    log('deepseek-web: it is a fresh profile — your saved passwords are NOT here; type them once.');
    log(
      `deepseek-web: waiting up to ${Math.round(timeoutMs / 60_000)} minutes for the login to complete...`
    );
    log('deepseek-web: if a Cloudflare check or slider captcha appears, complete it in the window.');
    await page.goto(siteUrl, { waitUntil: 'commit', timeout: 45_000 }).catch(() => undefined);

    const userToken = await pollForBearerToken(context, recorder, siteUrl, timeoutMs, log);
    const email = await validateUserToken(context, siteUrl, userToken, log);
    log('deepseek-web: login detected, userToken captured.');

    let manifest = await buildManifest(context, siteUrl, recorder);
    if (!options.skipProtocolCapture) {
      manifest = await runProtocolCapture(context, recorder, manifest.siteUrl, log);
    }

    await writeTokenFile(filePath, userToken);
    await writeManifestFile(manifestPath, manifest);
    log(`deepseek-web: token saved to ${filePath}`);
    log(`deepseek-web: capture manifest saved to ${manifestPath}`);
    return { userToken, email, filePath, manifestPath, manifest };
  } finally {
    await context.close().catch(() => {
      // The user may have closed the window already.
    });
    // The profile persists deliberately so re-captures (and a future
    // resident-browser transport) reuse this exact login.
  }
}

class CaptureRecorder {
  readonly entries: DeepseekCaptureEntry[] = [];
  /**
   * The live Bearer token, lifted from an actual API request the browser
   * sent. chat.deepseek.com no longer reliably exposes userToken through
   * localStorage (the appKit wrapper there can hold null while the site
   * is signed in), so real traffic is the authoritative source.
   */
  bearerToken: string | undefined;
  private readonly pending = new Map<import('playwright-core').Request, DeepseekCaptureEntry>();

  onRequest(request: import('playwright-core').Request): void {
    const url = request.url();
    if (!isProtocolUrl(url)) {
      return;
    }
    const entry: DeepseekCaptureEntry = {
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
    // the completion SSE (which ends within seconds of the message ending).
    void response
      .body()
      .then((buffer) => {
        const text = buffer.toString('utf8');
        entry.responseBody = parseMaybeJson(text) ?? text.slice(0, MAX_SSE_BODY_CHARS);
      })
      .catch(() => undefined);
  }

  completionsSeen(): number {
    return this.entries.filter((entry) => entry.url.includes('/api/v0/chat/completion')).length;
  }
}

function isProtocolUrl(url: string): boolean {
  return url.includes('/api/v0/') || url.endsWith('.wasm') || url.includes('.wasm?');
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

async function pollForBearerToken(
  context: BrowserContext,
  recorder: CaptureRecorder,
  siteUrl: string,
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

    const token = recorder.bearerToken;
    if (!token) {
      if (!announced) {
        announced = true;
        log('deepseek-web: still waiting for the sign-in to finish in the capture window...');
      }
      continue;
    }
    return token;
  }

  throw new Error(
    `No signed-in chat.deepseek.com userToken appeared within ${Math.round(timeoutMs / 60_000)} minutes. ` +
      'Run the login capture again and complete the sign-in in the opened browser window.'
  );
}

async function validateUserToken(
  context: BrowserContext,
  siteUrl: string,
  userToken: string,
  log: (message: string) => void
): Promise<string | undefined> {
  const response = await context.request
    .get(`${siteUrl}/api/v0/users/current`, {
      headers: { authorization: `Bearer ${userToken}` }
    })
    .catch(() => undefined);
  // The API reports auth failures as HTTP 200 with an error code in the
  // JSON envelope, so the envelope must be checked, not just the status.
  const payload = ((await response?.json().catch(() => undefined)) ?? {}) as {
    code?: number;
    msg?: string;
  };
  if (!response || response.status() !== 200 || payload.code !== 0) {
    throw new Error(
      `The captured userToken failed validation (${payload.msg ?? response?.status() ?? 'no response'}). ` +
        'The site may have rotated it mid-capture; run the login capture again.'
    );
  }
  const email = findEmail(payload);
  if (email) {
    log(`deepseek-web: token validated for ${maskEmail(email)}.`);
  } else {
    log('deepseek-web: token validated.');
  }
  return email;
}

function findEmail(value: unknown, depth = 0): string | undefined {
  if (depth > 4 || value === null || typeof value !== 'object') {
    return undefined;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findEmail(item, depth + 1);
      if (found) {
        return found;
      }
    }
    return undefined;
  }
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (key === 'email' && typeof entry === 'string' && entry.includes('@')) {
      return entry;
    }
    const found = findEmail(entry, depth + 1);
    if (found) {
      return found;
    }
  }
  return undefined;
}

async function runProtocolCapture(
  context: BrowserContext,
  recorder: CaptureRecorder,
  siteUrl: string,
  log: (message: string) => void
): Promise<DeepseekCaptureManifest> {
  log('deepseek-web: protocol capture — in the SAME browser window, please:');
  log(`deepseek-web:   1. with DeepThink (thinking) ON, send: ${DEEPSEEK_CAPTURE_PHRASE}`);
  log(`deepseek-web:   2. with DeepThink OFF, send it again: ${DEEPSEEK_CAPTURE_PHRASE}`);
  log('deepseek-web: no other text is needed; recorded request bodies end up in the local manifest.');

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
        `deepseek-web: captured ${seen}/${MAX_COMPLETIONS_TO_WAIT_FOR} completion exchanges so far; waiting...`
      );
    }
  }

  // Give the trailing SSE body a moment to land in the recorder.
  await new Promise((resolve) => setTimeout(resolve, 3_000));

  const refreshed = await buildManifest(context, siteUrl, recorder);
  const completions = refreshed.requests.filter((entry) =>
    entry.url.includes('/api/v0/chat/completion')
  );
  log(
    `deepseek-web: captured ${completions.length} completion exchange(s), ` +
      `${refreshed.requests.filter((entry) => entry.url.includes('create_pow_challenge')).length} PoW challenge(s), ` +
      `${refreshed.requests.filter((entry) => entry.url.endsWith('.wasm') || entry.url.includes('.wasm?')).length} wasm load(s).`
  );
  for (const entry of completions) {
    const body = entry.requestBody as { thinking_enabled?: boolean; model?: string } | undefined;
    log(
      `deepseek-web: completion: thinking_enabled=${String(body?.thinking_enabled)}, model=${String(body?.model)}`
    );
  }
  return refreshed;
}

async function buildManifest(
  context: BrowserContext,
  siteUrl: string,
  recorder: CaptureRecorder
): Promise<DeepseekCaptureManifest> {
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
  if (process.env.DEEPSEEK_WEB_PROFILE_DIR) {
    return process.env.DEEPSEEK_WEB_PROFILE_DIR;
  }
  return fileURLToPath(new URL('../../../.deepseek-web-profile', import.meta.url));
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
    log('deepseek-web: system Chrome unavailable, falling back to discovered Chromium.');
    const discovered = findChromiumExecutable();
    if (!discovered) {
      throw new Error(
        'deepseek-web login capture needs a Chromium/Chrome binary, but none was found. ' +
          'Set DEEPSEEK_BROWSER_PATH or install one (the Playwright cache from the zai sidecar also works).'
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
    new URL('../../../.deepseek-web-token.env', import.meta.url)
  );
  return explicit ? join(dirname(repoRootFile), explicit) : repoRootFile;
}

function resolveManifestPath(explicit?: string): string {
  if (explicit && isAbsolute(explicit)) {
    return explicit;
  }
  const repoRootFile = fileURLToPath(
    new URL('../../../.deepseek-web-capture-manifest.json', import.meta.url)
  );
  return explicit ? join(dirname(repoRootFile), explicit) : repoRootFile;
}

async function writeTokenFile(path: string, userToken: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `DEEPSEEK_WEB_TOKEN=${userToken}\n`, {
    mode: 0o600
  });
  await chmod(path, 0o600).catch(() => {
    // Windows and some filesystems reject chmod; the write already succeeded.
  });
}

async function writeManifestFile(path: string, manifest: DeepseekCaptureManifest): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(manifest, null, 2)}\n`, {
    mode: 0o600
  });
  await chmod(path, 0o600).catch(() => {
    // Best-effort only; the manifest is a local research artifact.
  });
}

function maskEmail(email: string): string {
  const [user, domain] = email.split('@');
  if (!domain) {
    return email;
  }
  const visible = user.slice(0, 2);
  return `${visible}${'*'.repeat(Math.max(user.length - 2, 1))}@${domain}`;
}
