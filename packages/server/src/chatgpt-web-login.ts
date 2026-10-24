import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type BrowserContext, type Page } from 'playwright-core';
import type { ChatgptWebSession } from '@miaw-token/core';
import { findChromiumExecutable } from './qwen-baxia-harvester.js';

/**
 * Captures a logged-in chatgpt.com session for the chatgpt-web provider:
 * a headful Chromium driven by Playwright on a fresh throwaway profile
 * (Google login rejects browsers carrying stale session state). The user
 * signs in by hand; we poll the context cookie jar until the next-auth
 * session cookie appears, validate it through the context's own
 * /api/auth/session request, and persist the cookie set plus the user
 * agent it is bound to as CHATGPT_WEB_SESSION JSON (mode 0600).
 */

const DEFAULT_LOGIN_TIMEOUT_MS = 10 * 60 * 1000;
const POLL_INTERVAL_MS = 2_000;
const SESSION_PROBE_INTERVAL_MS = 15_000;

export interface ChatgptWebLoginOptions {
  /** Chromium/Chrome binary; defaults to system Chrome, then discovery (CHATGPT_BROWSER_PATH / QWEN_BROWSER_PATH, Playwright cache). */
  executablePath?: string;
  /** Defaults to https://chatgpt.com. */
  siteUrl?: string;
  /** How long to wait for the user to finish signing in. */
  timeoutMs?: number;
  /** Where to write the session blob; defaults to the repo-root .chatgpt-web-token.env. */
  tokenFilePath?: string;
  /**
   * Persistent profile the login lands in; defaults to the agent's
   * .chatgpt-web-profile so the resident browser reuses this exact login.
   */
  profileDir?: string;
  log?: (message: string) => void;
}

export interface ChatgptWebLoginResult {
  session: ChatgptWebSession;
  email?: string;
  filePath: string;
}

export async function runChatgptWebLoginCapture(
  options: ChatgptWebLoginOptions = {}
): Promise<ChatgptWebLoginResult> {
  const siteUrl = (options.siteUrl ?? 'https://chatgpt.com').replace(/\/$/, '');
  const timeoutMs = options.timeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS;
  const log = options.log ?? (() => {});
  const filePath = resolveTokenFilePath(options.tokenFilePath);

  const explicitBrowser =
    options.executablePath ?? process.env.CHATGPT_BROWSER_PATH ?? process.env.QWEN_BROWSER_PATH;

  const profileDir = resolveProfileDir();
  const launchOptions = {
    headless: false,
    // A real profile experience: no first-run detours between the user and
    // the sign-in form.
    args: [
      '--no-first-run',
      '--no-default-browser-check',
      // Cloudflare's check loops forever on automation-flagged browsers;
      // hiding the automation markers lets a human pass it normally.
      '--disable-blink-features=AutomationControlled'
    ],
    // Playwright passes --enable-automation by default; dropping it removes
    // the "controlled by automated software" state that sites fingerprint.
    ignoreDefaultArgs: ['--enable-automation'],
    timeout: 30_000
  };

  // Prefer an explicit binary, then system Chrome (channel), then discovery.
  const context = await launchContext(profileDir, launchOptions, explicitBrowser, log);

  try {
    const page = context.pages()[0] ?? (await context.newPage());
    log(`chatgpt-web: opening the ChatGPT sign-in form in THIS browser window.`);
    log(
      'chatgpt-web: it is a fresh profile — your saved passwords are NOT here; type them once.'
    );
    log(
      `chatgpt-web: waiting up to ${Math.round(timeoutMs / 60_000)} minutes for the login to complete...`
    );
    log('chatgpt-web: if a Cloudflare check appears, complete it in the window.');
    // 'commit' returns once navigation starts; the session poll below works
    // no matter how long the page itself takes to finish loading.
    await page
      .goto(`${siteUrl}/auth/login`, { waitUntil: 'commit', timeout: 45_000 })
      .catch(() => undefined);

    const captured = await pollForSessionCookie(context, siteUrl, timeoutMs, log);
    const session = await harvestSession(context, siteUrl, captured, page);

    await writeTokenFile(filePath, session);
    log(`chatgpt-web: session saved to ${filePath}`);
    return { session, email: captured.email, filePath };
  } finally {
    await context.close().catch(() => {
      // The user may have closed the window already.
    });
    // The profile persists deliberately: the gateway's resident browser
    // reuses this login, so the sign-in survives gateway restarts.
  }
}

function resolveProfileDir(): string {
  const explicit = process.env.CHATGPT_WEB_PROFILE_DIR;
  if (explicit) {
    return explicit;
  }
  return fileURLToPath(new URL('../../../.chatgpt-web-profile', import.meta.url));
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
) {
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
    log('chatgpt-web: system Chrome unavailable, falling back to discovered Chromium.');
    const discovered = findChromiumExecutable();
    if (!discovered) {
      throw new Error(
        'chatgpt-web login capture needs a Chromium/Chrome binary, but none was found. ' +
          'Set CHATGPT_BROWSER_PATH or install one (the Playwright cache from the zai sidecar also works).'
      );
    }
    return chromium.launchPersistentContext(profileDir, {
      ...base,
      executablePath: discovered
    });
  }
}

interface SessionCookieCapture {
  cookies: Array<{ name: string; value: string; domain: string }>;
  email?: string;
  accountId?: string;
}

export async function pollForSessionCookie(
  context: BrowserContext,
  siteUrl: string,
  timeoutMs: number,
  log: (message: string) => void
): Promise<SessionCookieCapture> {
  const deadline = Date.now() + timeoutMs;
  let announced = false;
  let announcedAnonymous = false;
  let announcedCookie = false;
  let lastProbedToken: string | undefined;
  let lastProbeAt = 0;

  while (Date.now() < deadline) {
    if (context.isClosed()) {
      throw new Error('The login browser window was closed before the sign-in completed.');
    }

    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));

    // The authoritative signal is the session endpoint itself, probed with
    // the context's cookie jar — it works no matter how the cookie is named,
    // partitioned, or scoped. The cookie check is a fast path that skips the
    // probe until it could possibly succeed.
    const cookies = await safeCookies(context, siteUrl);
    const host = new URL(siteUrl).hostname;
    const sessionToken = reassembleSessionToken(
      cookies.filter((cookie) => isSiteCookie(cookie, host))
    );
    if (!sessionToken) {
      if (!announced) {
        announced = true;
        log('chatgpt-web: still waiting for the sign-in to finish in the capture window...');
      }
      continue;
    }

    if (!announcedCookie) {
      announcedCookie = true;
      log('chatgpt-web: session cookie detected, validating it...');
    }
    // Re-validate when the cookie value changes (the sign-in replaces it)
    // or at a slow fallback cadence — polling the endpoint every 2s for a
    // ten-minute window would look abusive.
    if (sessionToken === lastProbedToken && Date.now() - lastProbeAt < SESSION_PROBE_INTERVAL_MS) {
      continue;
    }
    lastProbedToken = sessionToken;
    lastProbeAt = Date.now();
    const response = await context.request
      .get(`${siteUrl}/api/auth/session`)
      .catch(() => undefined);
    const payload = ((await response?.json().catch(() => undefined)) ?? {}) as {
      user?: { email?: string };
      chatgpt_account_id?: string;
      accessToken?: string;
    };
    // next-auth hands logged-out visitors a session cookie too, and answers
    // /api/auth/session with an empty object for it. Only a payload the
    // provider could actually use (an accessToken to exchange) is a login;
    // otherwise keep waiting for the real sign-in to replace the cookie.
    if (!payload.accessToken) {
      if (!announcedAnonymous) {
        announcedAnonymous = true;
        log(
          'chatgpt-web: an anonymous session cookie appeared — finish the real sign-in in the window.'
        );
      }
      continue;
    }
    return {
      cookies,
      email: payload.user?.email,
      accountId: payload.chatgpt_account_id
    };
  }

  throw new Error(
    `No signed-in chatgpt.com session appeared within ${Math.round(timeoutMs / 60_000)} minutes. ` +
      'Run the login capture again and complete the sign-in in the opened browser window.'
  );
}

async function safeCookies(
  context: BrowserContext,
  siteUrl: string
): Promise<Array<{ name: string; value: string; domain: string }>> {
  try {
    return await context.cookies();
  } catch {
    // Mid-navigation cookie reads can fail; the next poll retries.
    return [];
  }
}

function isSiteCookie(cookie: { domain: string }, host: string): boolean {
  return cookie.domain === host || cookie.domain.endsWith(`.${host}`);
}

/**
 * NextAuth chunks the session cookie into `.0`/`.1`/… once it exceeds the
 * 4096-byte cookie limit — the 2026-10 JWE session token always does, so the
 * plain `__Secure-next-auth.session-token` name no longer appears at all.
 * The value is the chunks joined in index order; the site can hold both
 * host-only and domain copies after re-setting its cookies, so reassemble
 * per domain and keep the longest candidate.
 */
export function reassembleSessionToken(
  cookies: Array<{ name: string; value: string; domain: string }>
): string | undefined {
  const chunkedByDomain = new Map<string, Map<number, string>>();
  const plain: string[] = [];

  for (const cookie of cookies) {
    if (cookie.name === '__Secure-next-auth.session-token') {
      if (cookie.value) {
        plain.push(cookie.value);
      }
      continue;
    }
    const chunk = /^__Secure-next-auth\.session-token\.(\d+)$/.exec(cookie.name);
    if (!chunk || !cookie.value) {
      continue;
    }
    const index = Number(chunk[1]);
    const bucket = chunkedByDomain.get(cookie.domain) ?? new Map<number, string>();
    bucket.set(index, cookie.value);
    chunkedByDomain.set(cookie.domain, bucket);
  }

  const candidates = [
    ...plain,
    ...[...chunkedByDomain.values()].map((bucket) =>
      [...bucket.keys()]
        .sort((a, b) => a - b)
        .map((index) => bucket.get(index) ?? '')
        .join('')
    )
  ].filter((value) => value.length > 0);

  if (candidates.length === 0) {
    return undefined;
  }
  return candidates.reduce((longest, value) => (value.length > longest.length ? value : longest));
}

export async function harvestSession(
  context: BrowserContext,
  siteUrl: string,
  captured: SessionCookieCapture,
  page: Page
): Promise<ChatgptWebSession> {
  const cookie = (name: string): string | undefined =>
    captured.cookies.find((entry) => entry.name === name)?.value;

  const userAgent = await page
    .evaluate(() => navigator.userAgent)
    .catch(() => undefined);

  // The session cookie may arrive chunked (.0/.1 — the JWE token outgrew the
  // cookie limit); reassemble whatever form the sign-in produced.
  const sessionToken = reassembleSessionToken(captured.cookies);
  if (!sessionToken) {
    throw new Error(
      'The session was authenticated but the __Secure-next-auth.session-token cookie ' +
        'could not be read. Retry the capture.'
    );
  }
  if (!userAgent) {
    throw new Error('Could not read the browser user agent during capture.');
  }

  // Record the whole chatgpt.com jar: chatgpt.com binds the session-token to
  // companion cookies (__Secure-oai-is and friends), so the token alone would
  // authenticate as anonymous when seeded elsewhere.
  const jar: Record<string, string> = {};
  for (const entry of captured.cookies) {
    if (entry.name === '__Secure-next-auth.session-token' || /^__Secure-next-auth\.session-token\.\d+$/.test(entry.name)) {
      jar[entry.name] = entry.value;
    } else if (!['_ga', '_ga_9SHBSK2D9J', '__stripe_mid', '_dd_s', 'g_state', 'precise_location_permission'].includes(entry.name)) {
      jar[entry.name] = entry.value;
    }
  }

  return {
    sessionToken,
    userAgent,
    deviceId: cookie('oai-did'),
    puid: cookie('_puid'),
    cfClearance: cookie('cf_clearance'),
    accountId: captured.accountId,
    email: captured.email,
    cookies: jar
  };
}

function resolveTokenFilePath(explicit?: string): string {
  if (explicit && isAbsolute(explicit)) {
    return explicit;
  }
  const repoRootFile = fileURLToPath(
    new URL('../../../.chatgpt-web-token.env', import.meta.url)
  );
  return explicit ? join(dirname(repoRootFile), explicit) : repoRootFile;
}

async function writeTokenFile(path: string, session: ChatgptWebSession): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `CHATGPT_WEB_SESSION=${JSON.stringify(session)}\n`, {
    mode: 0o600
  });
  await chmod(path, 0o600).catch(() => {
    // Windows and some filesystems reject chmod; the write already succeeded.
  });
}
