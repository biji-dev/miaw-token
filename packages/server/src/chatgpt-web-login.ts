import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ChatgptWebSession } from '@miaw-token/core';
import { findChromiumExecutable } from './qwen-baxia-harvester.js';

/**
 * Captures a logged-in chatgpt.com session for the chatgpt-web provider: a
 * headful Chromium over raw CDP (zero dependencies, Node >= 22) on a fresh
 * throwaway profile — Google login rejects CDP browsers carrying stale
 * session state, so the profile must start empty (same lesson as qwen-web).
 * The user signs in by hand; we poll the page's own /api/auth/session until
 * an accessToken appears, then harvest the session cookies plus the user
 * agent they are bound to, and write them as CHATGPT_WEB_SESSION JSON.
 */

const DEFAULT_LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
const POLL_INTERVAL_MS = 2_000;

export interface ChatgptWebLoginOptions {
  /** Chromium/Chrome binary; defaults to discovery (CHATGPT_BROWSER_PATH / QWEN_BROWSER_PATH, Playwright cache, system Chrome). */
  executablePath?: string;
  /** Defaults to https://chatgpt.com. */
  siteUrl?: string;
  /** How long to wait for the user to finish signing in. */
  timeoutMs?: number;
  /** Where to write the session blob; defaults to the repo-root .chatgpt-web-token.env. */
  tokenFilePath?: string;
  log?: (message: string) => void;
  now?: () => number;
}

export interface ChatgptWebLoginResult {
  session: ChatgptWebSession;
  email?: string;
  filePath: string;
}

interface CdpCookie {
  name: string;
  value: string;
  domain: string;
}

const liveChildren = new Set<ChildProcess>();
process.once('exit', () => {
  for (const child of liveChildren) {
    try {
      child.kill('SIGKILL');
    } catch {
      // Already gone.
    }
  }
});

export async function runChatgptWebLoginCapture(
  options: ChatgptWebLoginOptions = {}
): Promise<ChatgptWebLoginResult> {
  const siteUrl = (options.siteUrl ?? 'https://chatgpt.com').replace(/\/$/, '');
  const timeoutMs = options.timeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS;
  const log = options.log ?? (() => {});
  const filePath = resolveTokenFilePath(options.tokenFilePath);

  const executable =
    options.executablePath ??
    process.env.CHATGPT_BROWSER_PATH ??
    findChromiumExecutable();

  if (!executable) {
    throw new Error(
      'chatgpt-web login capture needs a Chromium/Chrome binary, but none was found. ' +
        'Set CHATGPT_BROWSER_PATH or install one (the Playwright cache from the zai sidecar also works).'
    );
  }
  if (typeof WebSocket !== 'function') {
    throw new Error(
      'chatgpt-web login capture requires Node >= 22 (native WebSocket for the DevTools protocol).'
    );
  }

  const userDataDir = mkdtempSync(join(tmpdir(), 'chatgpt-web-login-'));
  const child = spawn(
    executable,
    [
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      'about:blank'
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );
  liveChildren.add(child);

  try {
    log('chatgpt-web: waiting for the browser...');
    const wsBrowserUrl = await waitForDevToolsUrl(child, 15_000);
    const httpBase = wsBrowserUrl.replace(/^ws:/, 'http:').replace(/\/devtools\/browser.*$/, '');
    const tab = (await (await fetch(`${httpBase}/json/new`, { method: 'PUT' })).json()) as {
      webSocketDebuggerUrl: string;
    };

    const ws = new WebSocket(tab.webSocketDebuggerUrl);
    try {
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve();
        ws.onerror = () => reject(new Error('DevTools WebSocket connection failed'));
      });

      const send = createCdpSender(ws);
      await send('Page.enable');
      log(`chatgpt-web: opening ${siteUrl} — sign in with your ChatGPT account.`);
      log(
        `chatgpt-web: waiting up to ${Math.round(timeoutMs / 60_000)} minutes for the login to complete...`
      );
      await send('Page.navigate', { url: siteUrl });

      const auth = await pollForAuthenticatedSession(send, timeoutMs, log);
      const session = await harvestSession(send, siteUrl, auth);

      await writeTokenFile(filePath, session);
      log(`chatgpt-web: session saved to ${filePath}`);
      return { session, email: auth.email, filePath };
    } finally {
      ws.close();
    }
  } finally {
    try {
      child.kill('SIGKILL');
    } catch {
      // Already gone.
    }
    liveChildren.delete(child);
    try {
      // Chrome may still be flushing during kill; ENOTEMPTY/EBUSY are retryable.
      rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // Leftover temp dirs never affect capture.
    }
  }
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

interface AuthenticatedSession {
  email?: string;
  accountId?: string;
}

const SESSION_PROBE_EXPRESSION = `fetch('/api/auth/session', { credentials: 'include' })
  .then((response) => response.json())
  .then((payload) => ({
    ready: !!payload.accessToken,
    email: (payload.user && payload.user.email) || null,
    accountId: payload.chatgpt_account_id || null
  }))
  .catch(() => ({ ready: false }))`;

async function pollForAuthenticatedSession(
  send: (method: string, params?: unknown) => Promise<unknown>,
  timeoutMs: number,
  log: (message: string) => void
): Promise<AuthenticatedSession> {
  const deadline = Date.now() + timeoutMs;
  let announced = false;

  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));

    const result = (await send('Runtime.evaluate', {
      expression: SESSION_PROBE_EXPRESSION,
      awaitPromise: true,
      returnByValue: true
    })) as { result?: { value?: { ready?: boolean; email?: string | null; accountId?: string | null } } };

    const value = result?.result?.value;
    if (value?.ready) {
      log('chatgpt-web: login detected.');
      return {
        email: value.email ?? undefined,
        accountId: value.accountId ?? undefined
      };
    }
    if (!announced) {
      announced = true;
      log('chatgpt-web: still waiting for a signed-in session (polling /api/auth/session)...');
    }
  }

  throw new Error(
    `No signed-in chatgpt.com session appeared within ${Math.round(timeoutMs / 60_000)} minutes. ` +
      'Run the login capture again and complete the sign-in in the opened browser window.'
  );
}

async function harvestSession(
  send: (method: string, params?: unknown) => Promise<unknown>,
  siteUrl: string,
  auth: AuthenticatedSession
): Promise<ChatgptWebSession> {
  const host = new URL(siteUrl).hostname;
  const cookiesResult = (await send('Storage.getCookies')) as { cookies?: CdpCookie[] };
  const cookies = (cookiesResult.cookies ?? []).filter((cookie) =>
    cookie.domain === host || cookie.domain.endsWith(`.${host}`)
  );
  const cookie = (name: string): string | undefined =>
    cookies.find((entry) => entry.name === name)?.value;

  const uaResult = (await send('Runtime.evaluate', {
    expression: 'navigator.userAgent',
    returnByValue: true
  })) as { result?: { value?: string } };

  const sessionToken = cookie('__Secure-next-auth.session-token');
  const userAgent = uaResult.result?.value;

  if (!sessionToken) {
    throw new Error(
      'The session was authenticated but the __Secure-next-auth.session-token cookie ' +
        'could not be read. Sign out of any intervening proxies and retry the capture.'
    );
  }
  if (!userAgent) {
    throw new Error('Could not read the browser user agent during capture.');
  }

  return {
    sessionToken,
    userAgent,
    deviceId: cookie('oai-did'),
    puid: cookie('_puid'),
    cfClearance: cookie('cf_clearance'),
    accountId: auth.accountId,
    email: auth.email
  };
}

function waitForDevToolsUrl(child: ChildProcess, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: string[] = [];
    const timer = setTimeout(() => reject(new Error('Chromium did not expose its DevTools port in time')), timeoutMs);

    const onData = (buffer: Buffer | string): void => {
      chunks.push(String(buffer));
      const match = chunks.join('').match(/DevTools listening on (ws:\/\/\S+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    };

    child.stderr?.on('data', onData);
    child.stdout?.on('data', onData);
    child.once('exit', () => {
      clearTimeout(timer);
      reject(new Error('Chromium exited before exposing its DevTools port'));
    });
  });
}

function createCdpSender(ws: WebSocket): (method: string, params?: unknown) => Promise<unknown> {
  let nextId = 0;
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();

  ws.onmessage = (event: MessageEvent) => {
    const message = JSON.parse(String(event.data)) as { id?: number; result?: unknown; error?: { message?: string } };
    if (message.id !== undefined && pending.has(message.id)) {
      const entry = pending.get(message.id)!;
      pending.delete(message.id);
      if (message.error) {
        entry.reject(new Error(`CDP ${message.error.message ?? 'error'}`));
      } else {
        entry.resolve(message.result);
      }
    }
  };

  return (method: string, params: unknown = {}) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
}
