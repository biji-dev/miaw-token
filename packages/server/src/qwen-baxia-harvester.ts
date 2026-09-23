import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { QwenBaxiaTokenSource, QwenBaxiaTokens } from '@miaw-token/core';

/**
 * Harvests anti-bot clearance (bx-ua / bx-umidtoken) for chat.qwen.ai's Baxia
 * WAF by loading the site in a throwaway headless Chromium and asking its own
 * Baxia SDK for fresh tokens — the same clearance a real browser session has.
 * No login or account is involved: the SDK boots on the public homepage.
 *
 * Zero dependencies: Chromium is driven over its DevTools protocol with
 * Node's native WebSocket (Node >= 22).
 */

const SPOOFED_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36';
const DEFAULT_CACHE_TTL_MS = 20 * 60 * 1000;
const DEFAULT_HARVEST_TIMEOUT_MS = 60_000;

export interface QwenBaxiaHarvesterOptions {
  /** Chromium/Chrome binary; defaults to discovery (env QWEN_BROWSER_PATH, Playwright cache, system Chrome). */
  executablePath?: string;
  /** Site whose Baxia SDK to boot; defaults to https://chat.qwen.ai. */
  siteUrl?: string;
  cacheTtlMs?: number;
  timeoutMs?: number;
  log?: (message: string) => void;
  now?: () => number;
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

export function createQwenBaxiaHarvester(options: QwenBaxiaHarvesterOptions = {}): QwenBaxiaTokenSource {
  const siteUrl = options.siteUrl ?? 'https://chat.qwen.ai';
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_HARVEST_TIMEOUT_MS;
  const log = options.log ?? (() => {});
  const now = options.now ?? Date.now;

  let cached: { tokens: QwenBaxiaTokens; at: number } | undefined;
  let inFlight: Promise<QwenBaxiaTokens> | undefined;

  return {
    async getTokens(request: { force?: boolean } = {}): Promise<QwenBaxiaTokens> {
      if (!request.force && cached && now() - cached.at < cacheTtlMs) {
        return cached.tokens;
      }

      if (!inFlight) {
        inFlight = harvestBaxiaTokens({
          executablePath: options.executablePath,
          siteUrl,
          timeoutMs,
          log
        })
          .then((tokens) => {
            cached = { tokens, at: now() };
            log(`harvested fresh Baxia clearance for ${siteUrl} (bx-ua ${tokens.bxUa.length} chars)`);
            return tokens;
          })
          .finally(() => {
            inFlight = undefined;
          });
      }

      return inFlight;
    }
  };
}

interface HarvestOptions {
  executablePath?: string;
  siteUrl: string;
  timeoutMs: number;
  log: (message: string) => void;
}

async function harvestBaxiaTokens(options: HarvestOptions): Promise<QwenBaxiaTokens> {
  const executable = options.executablePath ?? findChromiumExecutable();

  if (!executable) {
    throw new Error(
      'qwen-web needs a Chromium/Chrome binary to refresh anti-bot tokens, but none was found. ' +
        'Set QWEN_BROWSER_PATH or install one (the Playwright cache from the zai sidecar also works).'
    );
  }

  if (typeof WebSocket !== 'function') {
    throw new Error(
      'qwen-web anti-bot harvesting requires Node >= 22 (native WebSocket for the DevTools protocol).'
    );
  }

  const userDataDir = mkdtempSync(join(tmpdir(), 'qwen-baxia-'));
  const child = spawn(
    executable,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      `--user-agent=${SPOOFED_USER_AGENT}`,
      'about:blank'
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );
  liveChildren.add(child);

  try {
    // The headless UA must be spoofed: the Baxia fingerprint embeds it and
    // HeadlessChrome signatures are rejected by the WAF.
    const wsBrowserUrl = await waitForDevToolsUrl(child, 15_000);
    const httpBase = wsBrowserUrl.replace(/^ws:/, 'http:').replace(/\/devtools\/browser.*$/, '');
    const tab = await (await fetch(`${httpBase}/json/new`, { method: 'PUT' })).json();

    const ws = new WebSocket(tab.webSocketDebuggerUrl as string);
    try {
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve();
        ws.onerror = () => reject(new Error('DevTools WebSocket connection failed'));
      });

          const send = createCdpSender(ws);
          await send('Page.enable');
          await send('Page.navigate', { url: options.siteUrl });
          return await pollForTokens(send, options.siteUrl, options.timeoutMs);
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
      // Leftover temp dirs never affect harvesting.
    }
  }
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

// getFYModule is a plain object on the current SDK build (not a function, as
// older reverse-engineered projects assumed) exposing per-call tokens.
// Exported for the login captures, which harvest clearance from a live,
// logged-in page in addition to this throwaway-browser harvester.
export const QWEN_BAXIA_HARVEST_EXPRESSION = `(() => {
  const fm = window.__baxia__ && window.__baxia__.getFYModule;
  if (!fm || typeof fm.getFYToken !== 'function') return { ready: false };
  let ua = ''; let uid = '';
  try { ua = fm.getFYToken() || ''; } catch (e) {}
  try { uid = fm.getUidToken() || ''; } catch (e) {}
  return { ready: !!(ua && uid.length > 20), ua, uid };
})()`;

async function pollForTokens(
  send: (method: string, params?: unknown) => Promise<unknown>,
  siteUrl: string,
  timeoutMs: number
): Promise<QwenBaxiaTokens> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1000));

    const result = (await send('Runtime.evaluate', {
      expression: QWEN_BAXIA_HARVEST_EXPRESSION,
      returnByValue: true
    })) as { result?: { value?: { ready?: boolean; ua?: string; uid?: string } } };

    const value = result?.result?.value;
    if (value?.ready && value.ua && value.uid) {
      return { bxUa: value.ua, bxUmidToken: value.uid };
    }
  }

  throw new Error(
    `The Baxia anti-bot SDK at ${siteUrl} did not produce tokens within ${Math.round(timeoutMs / 1000)}s`
  );
}

/**
 * Chromium discovery, no dependencies: explicit path (QWEN_BROWSER_PATH) →
 * the Playwright browser cache (shared with the zai sidecar token collector)
 * → system Chrome/Chromium/Edge/Brave.
 */
export function findChromiumExecutable(): string | undefined {
  const candidates: string[] = [];

  const explicit = process.env.QWEN_BROWSER_PATH;
  if (explicit) {
    candidates.push(explicit);
  }

  const home = homedir();
  const playwrightRoots =
    process.platform === 'darwin'
      ? [join(home, 'Library', 'Caches', 'ms-playwright')]
      : [join(home, '.cache', 'ms-playwright')];

  for (const root of playwrightRoots) {
    if (!existsSync(root)) {
      continue;
    }
    for (const chromium of readdirSync(root)) {
      if (!chromium.startsWith('chromium')) {
        continue;
      }
      const chromiumRoot = join(root, chromium);
      for (const variant of readdirSync(chromiumRoot)) {
        // macOS app bundles …
        candidates.push(
          join(chromiumRoot, variant, 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
          join(chromiumRoot, variant, 'Chromium.app', 'Contents', 'MacOS', 'Chromium')
        );
        // … and the flat Linux layout.
        if (variant.startsWith('chrome-linux')) {
          candidates.push(join(chromiumRoot, variant, 'chrome'), join(chromiumRoot, variant, 'headless_shell'));
        }
      }
    }
  }

  if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'
    );
  } else {
    candidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/usr/bin/microsoft-edge',
      '/usr/bin/brave-browser',
      '/snap/bin/chromium'
    );
  }

  return candidates.find((candidate) => existsSync(candidate));
}
