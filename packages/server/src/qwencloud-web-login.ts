import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type BrowserContext, type Page } from 'playwright-core';
import type { QwencloudWebSession } from '@miaw-token/core';
import { QWEN_BAXIA_HARVEST_EXPRESSION, findChromiumExecutable } from './qwen-baxia-harvester.js';

/**
 * Captures a logged-in qwencloud.com session for the qwencloud-web provider:
 * a headful Chromium driven by Playwright on a persistent profile. The user
 * signs in by hand (email + verification code); we poll the cookie jar until
 * the console session cookie appears, validate it through
 * home.qwencloud.com's own user-info endpoint, harvest the cookie header,
 * user agent, and live Baxia clearance from the /try-ai page, and persist it
 * all as QWENCLOUD_WEB_SESSION JSON (mode 0600).
 */

const DEFAULT_LOGIN_TIMEOUT_MS = 10 * 60 * 1000;
const POLL_INTERVAL_MS = 2_000;
const BAXIA_HARVEST_TIMEOUT_MS = 30_000;

const SITE_HOST = 'qwencloud.com';
const CONSOLE_URL = 'https://home.qwencloud.com';
const USER_INFO_URL = 'https://home.qwencloud.com/tool/user/info.json';
const TRY_AI_URL = 'https://www.qwencloud.com/try-ai';

export interface QwencloudWebLoginOptions {
  /** Chromium/Chrome binary; defaults to system Chrome, then discovery (QWEN_BROWSER_PATH, Playwright cache). */
  executablePath?: string;
  /** How long to wait for the user to finish signing in. */
  timeoutMs?: number;
  /** Where to write the session blob; defaults to the repo-root .qwencloud-web-token.env. */
  tokenFilePath?: string;
  /** Persistent profile the login lands in; defaults to .qwencloud-web-profile (env QWENCLOUD_WEB_PROFILE_DIR). */
  profileDir?: string;
  log?: (message: string) => void;
}

export interface QwencloudWebLoginResult {
  session: QwencloudWebSession;
  filePath: string;
}

export async function runQwencloudWebLoginCapture(
  options: QwencloudWebLoginOptions = {}
): Promise<QwencloudWebLoginResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS;
  const log = options.log ?? (() => {});
  const filePath = resolveTokenFilePath(options.tokenFilePath);
  const profileDir = resolveProfileDir(options.profileDir);

  const explicitBrowser = options.executablePath ?? process.env.QWENCLOUD_BROWSER_PATH ?? process.env.QWEN_BROWSER_PATH;

  const launchOptions = {
    headless: false,
    args: [
      '--no-first-run',
      '--no-default-browser-check',
      // Alibaba's Baxia fingerprints automation-flagged browsers.
      '--disable-blink-features=AutomationControlled'
    ],
    ignoreDefaultArgs: ['--enable-automation'],
    timeout: 30_000
  };

  const context = await launchContext(profileDir, launchOptions, explicitBrowser, log);

  try {
    const page = context.pages()[0] ?? (await context.newPage());
    log('qwencloud-web: opening the QwenCloud sign-in page in THIS browser window.');
    log('qwencloud-web: sign in with your email + verification code (a fresh profile has no saved passwords).');
    log(
      `qwencloud-web: waiting up to ${Math.round(timeoutMs / 60_000)} minutes for the login to complete...`
    );
    await page.goto(CONSOLE_URL, { waitUntil: 'commit', timeout: 45_000 }).catch(() => undefined);

    const jar = await pollForLoginCookie(context, timeoutMs, log);
    const email = await validateSession(context, log);

    // The bx-ua/bx-umidtoken clearance boots on the /try-ai app pages, so
    // harvest it there after login. Best effort: when the SDK does not boot,
    // the gateway's throwaway-browser harvester (or this same rerun) covers it.
    await page.goto(TRY_AI_URL, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => {
      log('qwencloud-web: /try-ai did not finish loading; continuing without harvested Baxia tokens.');
    });
    const baxia = await harvestBaxiaFromPage(page, log);
    const userAgent = await page.evaluate(() => navigator.userAgent).catch(() => undefined);
    const switchAgent = await readWorkspaceTenantId(page, log);
    const cookie = buildCookieHeader(jar);

    if (!cookie) {
      throw new Error('The login was authenticated but no qwencloud.com cookies could be read. Retry the capture.');
    }

    const session: QwencloudWebSession = {
      cookie,
      ...(userAgent ? { userAgent } : {}),
      ...(baxia?.bxUa ? { bxUa: baxia.bxUa } : {}),
      ...(baxia?.bxUmidToken ? { bxUmidToken: baxia.bxUmidToken } : {}),
      ...(switchAgent !== undefined ? { switchAgent } : {}),
      ...(email ? { email } : {})
    };

    await writeTokenFile(filePath, session);
    log(`qwencloud-web: session saved to ${filePath}`);
    return { session, filePath };
  } finally {
    await context.close().catch(() => {
      // The user may have closed the window already.
    });
    // The profile persists deliberately: reruns keep the login warm, and a
    // future browser transport could reuse this exact profile.
  }
}

async function launchContext(
  profileDir: string,
  base: { headless: boolean; args: string[]; ignoreDefaultArgs: string[]; timeout: number },
  explicitBrowser: string | undefined,
  log: (message: string) => void
): Promise<BrowserContext> {
  if (explicitBrowser) {
    return chromium.launchPersistentContext(profileDir, { ...base, executablePath: explicitBrowser });
  }

  try {
    // channel: 'chrome' drives the installed Google Chrome without needing
    // a Playwright-managed download — a real Chrome for a real sign-in.
    return await chromium.launchPersistentContext(profileDir, { ...base, channel: 'chrome' });
  } catch {
    log('qwencloud-web: system Chrome unavailable, falling back to discovered Chromium.');
    const discovered = findChromiumExecutable();
    if (!discovered) {
      throw new Error(
        'qwencloud-web login capture needs a Chromium/Chrome binary, but none was found. ' +
          'Set QWENCLOUD_BROWSER_PATH or install one (the Playwright cache from the zai sidecar also works).'
      );
    }
    return chromium.launchPersistentContext(profileDir, { ...base, executablePath: discovered });
  }
}

interface JarCookie {
  name: string;
  value: string;
  domain: string;
}

async function pollForLoginCookie(
  context: BrowserContext,
  timeoutMs: number,
  log: (message: string) => void
): Promise<JarCookie[]> {
  const deadline = Date.now() + timeoutMs;
  let announced = false;

  while (Date.now() < deadline) {
    if (context.isClosed()) {
      throw new Error('The login browser window was closed before the sign-in completed.');
    }

    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));

    const cookies = await safeCookies(context);
    if (!cookies.some((cookie) => cookie.name === 'login_qwencloud_ticket')) {
      if (!announced) {
        announced = true;
        log('qwencloud-web: still waiting for the sign-in to finish in the capture window...');
      }
      continue;
    }

    log('qwencloud-web: login detected.');
    return cookies;
  }

  throw new Error(
    `No signed-in qwencloud.com session appeared within ${Math.round(timeoutMs / 60_000)} minutes. ` +
      'Run the login capture again and complete the sign-in in the opened browser window.'
  );
}

async function safeCookies(context: BrowserContext): Promise<JarCookie[]> {
  try {
    return await context.cookies();
  } catch {
    // Mid-navigation cookie reads can fail; the next poll retries.
    return [];
  }
}

/** Authoritative validation: the user-info endpoint only answers for a live session. */
async function validateSession(context: BrowserContext, log: (message: string) => void): Promise<string | undefined> {
  const response = await context.request.get(USER_INFO_URL).catch(() => undefined);
  const payload = ((await response?.json().catch(() => undefined)) ?? {}) as {
    data?: { secToken?: unknown; email?: unknown; loginUserEmail?: unknown };
  };
  if (!payload.data?.secToken) {
    throw new Error(
      'The login cookie appeared but home.qwencloud.com/user/info.json returned no sec token — ' +
        'the session is not fully established yet. Retry the capture.'
    );
  }
  const email = payload.data.email ?? payload.data.loginUserEmail;
  if (typeof email === 'string' && email) {
    log('qwencloud-web: session validated via the console user-info endpoint.');
    return email;
  }
  log('qwencloud-web: session validated via the console user-info endpoint.');
  return undefined;
}

async function harvestBaxiaFromPage(
  page: Page,
  log: (message: string) => void
): Promise<{ bxUa: string; bxUmidToken: string } | undefined> {
  const deadline = Date.now() + BAXIA_HARVEST_TIMEOUT_MS;

  while (Date.now() < deadline) {
    const result = (await page
      .evaluate(QWEN_BAXIA_HARVEST_EXPRESSION)
      .catch(() => undefined)) as { ready?: boolean; ua?: string; uid?: string } | undefined;

    if (result?.ready && result.ua && result.uid) {
      log('qwencloud-web: harvested live Baxia clearance from /try-ai.');
      return { bxUa: result.ua, bxUmidToken: result.uid };
    }

    await new Promise((resolve) => setTimeout(resolve, 1000));
  }

  log(
    'qwencloud-web: Baxia SDK did not produce tokens on /try-ai; ' +
      'the gateway will harvest clearance at request time instead.'
  );
  return undefined;
}

/**
 * The console RPCs identify the account's workspace ("business space") by its
 * tenant id, sent as `switchAgent` in every request; without it the gateway
 * answers BailianGateway.Workspace.NotAuthorised. The /try-ai app stores the
 * current workspace in localStorage once the console initializes.
 */
async function readWorkspaceTenantId(
  page: Page,
  log: (message: string) => void
): Promise<number | undefined> {
  const tenantId = await page
    .evaluate(`(() => {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && /:current_workspace$/.test(key)) {
          try {
            const workspace = JSON.parse(localStorage.getItem(key));
            if (workspace && (typeof workspace.tenantId === 'number' || typeof workspace.tenantId === 'string')) {
              return String(workspace.tenantId);
            }
          } catch {}
        }
      }
      return null;
    })()`)
    .catch(() => null);

  const parsed = typeof tenantId === 'string' ? Number(tenantId) : NaN;
  if (Number.isFinite(parsed) && parsed > 0) {
    log(`qwencloud-web: workspace tenant id captured (${parsed}).`);
    return parsed;
  }

  log('qwencloud-web: no workspace found in localStorage; requests may fail until recaptured.');
  return undefined;
}

function buildCookieHeader(cookies: JarCookie[]): string {
  // Keep the qwencloud.com jar minus obvious analytics noise; the session
  // cookie travels with its companions (acw_tc, cdn_sec_tc, …).
  return cookies
    .filter(
      (cookie) =>
        isSiteCookie(cookie) && !/^(_ga|_gid|aplus|cna|sca_|umid_|_umdata)/.test(cookie.name)
    )
    .map((cookie) => `${cookie.name}=${cookie.value}`)
    .join('; ');
}

function isSiteCookie(cookie: { domain: string }): boolean {
  return cookie.domain === SITE_HOST || cookie.domain.endsWith(`.${SITE_HOST}`);
}

function resolveProfileDir(explicit?: string): string {
  if (explicit) {
    return explicit;
  }
  const fromEnv = process.env.QWENCLOUD_WEB_PROFILE_DIR;
  if (fromEnv) {
    return fromEnv;
  }
  return fileURLToPath(new URL('../../../.qwencloud-web-profile', import.meta.url));
}

function resolveTokenFilePath(explicit?: string): string {
  if (explicit && isAbsolute(explicit)) {
    return explicit;
  }
  const repoRootFile = fileURLToPath(
    new URL('../../../.qwencloud-web-token.env', import.meta.url)
  );
  return explicit ? join(dirname(repoRootFile), explicit) : repoRootFile;
}

async function writeTokenFile(path: string, session: QwencloudWebSession): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `QWENCLOUD_WEB_SESSION=${JSON.stringify(session)}\n`, {
    mode: 0o600
  });
  await chmod(path, 0o600).catch(() => {
    // Windows and some filesystems reject chmod; the write already succeeded.
  });
}
