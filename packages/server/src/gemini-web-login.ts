import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type BrowserContext, type Page } from 'playwright-core';
import { parseGeminiWebSession, type GeminiWebSession } from '@miaw-token/core';
import { findChromiumExecutable } from './qwen-baxia-harvester.js';

/**
 * Captures a logged-in gemini.google.com session for the gemini-web
 * provider: a headful Chromium driven by Playwright on a persistent profile
 * (the gateway's resident browser reuses the exact login). The user signs in
 * by hand through Google Accounts; the durable signal is the
 * `__Secure-1PSID` cookie family, but the authoritative validation is the
 * gemini.google.com/app page serving the SNlM0e access token — Google sets
 * SID cookies long before the login flow finishes, so the poll probes the
 * page, not the jar. The full .google.com cookie header plus the bound user
 * agent are persisted as GEMINI_WEB_SESSION JSON (mode 0600).
 */

const DEFAULT_LOGIN_TIMEOUT_MS = 10 * 60 * 1000;
const POLL_INTERVAL_MS = 2_000;

export interface GeminiWebLoginOptions {
  /** Chromium/Chrome binary; defaults to system Chrome, then discovery (GEMINI_BROWSER_PATH / CHATGPT_BROWSER_PATH / QWEN_BROWSER_PATH, Playwright cache). */
  executablePath?: string;
  /** Defaults to https://gemini.google.com. */
  siteUrl?: string;
  /** How long to wait for the user to finish signing in. */
  timeoutMs?: number;
  /** Where to write the session blob; defaults to the repo-root .gemini-web-token.env. */
  tokenFilePath?: string;
  /**
   * Persistent profile the login lands in; defaults to the agent's
   * .gemini-web-profile so the resident browser reuses this exact login.
   */
  profileDir?: string;
  log?: (message: string) => void;
}

export interface GeminiWebLoginResult {
  session: GeminiWebSession;
  email?: string;
  filePath: string;
}

export async function runGeminiWebLoginCapture(
  options: GeminiWebLoginOptions = {}
): Promise<GeminiWebLoginResult> {
  const siteUrl = (options.siteUrl ?? 'https://gemini.google.com').replace(/\/$/, '');
  const timeoutMs = options.timeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS;
  const log = options.log ?? (() => {});
  const filePath = resolveTokenFilePath(options.tokenFilePath);

  const explicitBrowser =
    options.executablePath ??
    process.env.GEMINI_BROWSER_PATH ??
    process.env.CHATGPT_BROWSER_PATH ??
    process.env.QWEN_BROWSER_PATH;

  const profileDir = resolveProfileDir(options.profileDir);
  const launchOptions = {
    headless: false,
    // A real profile experience: no first-run detours between the user and
    // the sign-in form.
    args: [
      '--no-first-run',
      '--no-default-browser-check',
      // Google's bot checks loop forever on automation-flagged browsers;
      // hiding the automation markers lets a human pass them normally.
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
    log('gemini-web: opening gemini.google.com in THIS browser window.');
    log('gemini-web: sign in with your Google account when the page asks.');
    log(
      `gemini-web: waiting up to ${Math.round(timeoutMs / 60_000)} minutes for the login to complete...`
    );
    // 'commit' returns once navigation starts; the session poll below works
    // no matter how long the page itself takes to finish loading.
    await page.goto(siteUrl, { waitUntil: 'commit', timeout: 45_000 }).catch(() => undefined);

    const captured = await pollForGeminiSession(context, siteUrl, page, timeoutMs, log);
    const session = await harvestSession(context, captured, page);

    // Persisted through parseGeminiWebSession as a smoke test before writing.
    parseGeminiWebSession(JSON.stringify(session));
    await writeTokenFile(filePath, session);
    log(`gemini-web: session saved to ${filePath}`);
    return { session, email: captured.email, filePath };
  } finally {
    await context.close().catch(() => {
      // The user may have closed the window already.
    });
    // The profile persists deliberately: the gateway's resident browser
    // reuses this login, so the sign-in survives gateway restarts.
  }
}

function resolveProfileDir(explicit?: string): string {
  if (explicit) {
    return explicit;
  }
  if (process.env.GEMINI_WEB_PROFILE_DIR) {
    return process.env.GEMINI_WEB_PROFILE_DIR;
  }
  return fileURLToPath(new URL('../../../.gemini-web-profile', import.meta.url));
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
    log('gemini-web: system Chrome unavailable, falling back to discovered Chromium.');
    const discovered = findChromiumExecutable();
    if (!discovered) {
      throw new Error(
        'gemini-web login capture needs a Chromium/Chrome binary, but none was found. ' +
          'Set GEMINI_BROWSER_PATH or install one (the Playwright cache from the zai sidecar also works).'
      );
    }
    return chromium.launchPersistentContext(profileDir, {
      ...base,
      executablePath: discovered
    });
  }
}

interface GeminiSessionCapture {
  cookies: Array<{ name: string; value: string; domain: string }>;
  authUser: number;
  email?: string;
}

/** The logged-in marker: the /app page serving the SNlM0e access token. */
const SNL_M0E_RE = /"SNlM0e"\s*[:,]\s*"([^"]+)"/;

async function pollForGeminiSession(
  context: BrowserContext,
  siteUrl: string,
  page: Page,
  timeoutMs: number,
  log: (message: string) => void
): Promise<GeminiSessionCapture> {
  const deadline = Date.now() + timeoutMs;
  let announced = false;
  const announceOnce = (message: string) => {
    if (!announced) {
      announced = true;
      log(`gemini-web: ${message}`);
    }
  };

  while (Date.now() < deadline) {
    if (context.isClosed()) {
      throw new Error('The login browser window was closed before the sign-in completed.');
    }

    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));

    const cookies = await safeCookies(context);
    const psid = cookies.find((cookie) => cookie.name === '__Secure-1PSID')?.value;
    if (!psid) {
      announceOnce('still waiting for the sign-in to finish in the capture window...');
      continue;
    }

    // Google sets the SID cookie family long before the login flow is done;
    // the authoritative check is the Gemini app page serving SNlM0e. Read it
    // from the parked page itself — the real browser session — and never
    // interrupt an accounts.google.com sign-in still in progress in the tab.
    // (Playwright's request context is no substitute: Google's edge rejects
    // its TLS fingerprint, so the probe dies connectionless.)
    let html = '';
    const url = page.url();
    try {
      if (url.startsWith('https://accounts.google.com')) {
        announceOnce('Google session detected; completing the sign-in flow...');
        continue;
      }
      html = await page.content();
      if (!SNL_M0E_RE.test(html)) {
        await page.goto(`${siteUrl}/app?hl=en`, {
          waitUntil: 'domcontentloaded',
          timeout: 45_000
        });
        html = await page.content();
      }
    } catch {
      announceOnce('Google session detected; waiting for the Gemini page to accept it...');
      continue;
    }

    if (!SNL_M0E_RE.test(html)) {
      announceOnce('Google session detected; waiting for the Gemini page to accept it...');
      continue;
    }

    log('gemini-web: login detected and validated.');
    const authUser = /\/u\/(\d+)\//.exec(page.url())?.[1];
    return {
      cookies,
      authUser: authUser ? Number(authUser) : 0,
      email: extractEmail(html)
    };
  }

  throw new Error(
    `No signed-in gemini.google.com session appeared within ${Math.round(timeoutMs / 60_000)} minutes. ` +
      'Run the login capture again and complete the sign-in in the opened browser window.'
  );
}

async function safeCookies(
  context: BrowserContext
): Promise<Array<{ name: string; value: string; domain: string }>> {
  try {
    return await context.cookies();
  } catch {
    // Mid-navigation cookie reads can fail; the next poll retries.
    return [];
  }
}

/**
 * The account email is embedded in the page's serialized account data; take
 * the first plausible address, preferring WIZ_global_data-style fields.
 */
function extractEmail(html: string): string | undefined {
  const candidates = /[<"']([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})[>"']/g;
  const seen = new Set<string>();
  for (const match of html.matchAll(candidates)) {
    const email = match[1];
    if (email.includes('example.com') || email.includes('googlemail')) {
      continue;
    }
    seen.add(email);
  }
  return seen.size === 1 ? [...seen][0] : undefined;
}

async function harvestSession(
  context: BrowserContext,
  captured: GeminiSessionCapture,
  page: Page
): Promise<GeminiWebSession> {
  const userAgent = await page.evaluate(() => navigator.userAgent).catch(() => undefined);
  if (!userAgent) {
    throw new Error('Could not read the browser user agent during capture.');
  }

  const psid = captured.cookies.find((cookie) => cookie.name === '__Secure-1PSID')?.value;
  if (!psid) {
    throw new Error(
      'The session was authenticated but the __Secure-1PSID cookie could not be read. Retry the capture.'
    );
  }

  // Record the whole .google.com jar: Gemini requests ride on the full
  // Google cookie set (SID/HSID/SSID/APISID/NID companions bind the PSID).
  const jar: Record<string, string> = {};
  for (const entry of captured.cookies) {
    if (!(entry.domain === 'google.com' || entry.domain.endsWith('.google.com'))) {
      continue;
    }
    if (/^(_ga|__utma|__utmb|__utmc|__utmt|__utmz|OSRAIN)/.test(entry.name)) {
      continue;
    }
    jar[entry.name] = entry.value;
  }

  return {
    cookie: Object.entries(jar)
      .map(([name, value]) => `${name}=${value}`)
      .join('; '),
    userAgent,
    ...(captured.authUser > 0 ? { authUser: captured.authUser } : {}),
    ...(captured.email ? { email: captured.email } : {})
  };
}

function resolveTokenFilePath(explicit?: string): string {
  if (explicit && isAbsolute(explicit)) {
    return explicit;
  }
  const repoRootFile = fileURLToPath(
    new URL('../../../.gemini-web-token.env', import.meta.url)
  );
  return explicit ? join(dirname(repoRootFile), explicit) : repoRootFile;
}

async function writeTokenFile(path: string, session: GeminiWebSession): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `GEMINI_WEB_SESSION=${JSON.stringify(session)}\n`, {
    mode: 0o600
  });
  await chmod(path, 0o600).catch(() => {
    // Windows and some filesystems reject chmod; the write already succeeded.
  });
}
