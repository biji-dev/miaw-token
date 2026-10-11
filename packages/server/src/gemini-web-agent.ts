import { execSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium, type Page } from 'playwright-core';
import { findChromiumExecutable } from './qwen-baxia-harvester.js';

/**
 * The gemini-web provider's resident browser. Google can fingerprint-wall
 * non-Chrome clients against gemini.google.com and keeps rotating its
 * internal endpoints, so the gateway can keep a Playwright-driven Chrome on
 * the persistent login profile (gitignored `.gemini-web-profile`, created by
 * the login capture) parked on gemini.google.com/app, with the provider's
 * requests executing inside that page: real TLS, real cookies, PSIDTS
 * rotation handled by the page itself. The exposed fetch is a drop-in
 * `typeof fetch` whose Response bodies stream, so the provider's chunk
 * parsing is unchanged.
 *
 * The browser launches lazily on the first request and dies with the
 * gateway. It relies on the profile's NATIVE login — Google's Device Bound
 * Session Credentials reject sessions seeded from captured cookies (the
 * page serves its signed-out variant, no SNlM0e), so cookie seeding is
 * deliberately absent; pasted-session setups use the node transport.
 */

const CHUNK_BINDING = '__miawGeminiChunk';

export interface GeminiWebAgentOptions {
  /** Login profile directory; defaults to the repo-root .gemini-web-profile. */
  profileDir?: string;
  /** Defaults to headless (hidden window); set false to show it, e.g. to solve a challenge by hand. */
  headless?: boolean;
  executablePath?: string;
  /** Defaults to https://gemini.google.com. */
  siteUrl?: string;
  log?: (message: string) => void;
  env?: NodeJS.ProcessEnv;
}

interface AgentPage {
  page: Page;
}

interface PendingStream {
  started?: { status: number; headers: Array<[string, string]> };
  queued: Buffer[];
  done: boolean;
  error?: string;
  startResolve?: (started: { status: number; headers: Array<[string, string]> }) => void;
  controller?: ReadableStreamDefaultController<Uint8Array>;
  finished?: boolean;
}

export function createGeminiWebAgent(options: GeminiWebAgentOptions = {}) {
  const env = options.env ?? process.env;
  const siteUrl = (options.siteUrl ?? 'https://gemini.google.com').replace(/\/$/, '');
  const profileDir =
    options.profileDir ??
    env.GEMINI_WEB_PROFILE_DIR ??
    fileURLToPath(new URL('../../../.gemini-web-profile', import.meta.url));
  const headless = options.headless ?? env.GEMINI_WEB_HEADLESS !== 'false';
  const log = options.log ?? (() => {});

  let agentPromise: Promise<AgentPage> | undefined;
  let agentStarted = false;

  function ensureAgent(): Promise<AgentPage> {
    if (!agentPromise) {
      agentPromise = launch().catch((error) => {
        agentPromise = undefined;
        throw error;
      });
    }
    return agentPromise;
  }

  async function launch(): Promise<AgentPage> {
    mkdirSync(profileDir, { recursive: true });

    const explicitBrowser =
      options.executablePath ??
      env.GEMINI_BROWSER_PATH ??
      env.CHATGPT_BROWSER_PATH ??
      env.QWEN_BROWSER_PATH;

    const launchOptions = {
      headless,
      args: [
        '--no-first-run',
        '--no-default-browser-check',
        // Google's bot checks loop on automation-flagged browsers; hide the
        // markers so a parked page stays clean.
        '--disable-blink-features=AutomationControlled'
      ],
      ignoreDefaultArgs: ['--enable-automation'],
      timeout: 30_000,
      // The gateway (via the zai sidecar manager) owns signal handling; a
      // second listener set here would suppress default termination.
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false
    };

    let context;
    if (explicitBrowser) {
      context = await chromium.launchPersistentContext(profileDir, {
        ...launchOptions,
        executablePath: explicitBrowser
      });
    } else {
      try {
        context = await chromium.launchPersistentContext(profileDir, {
          ...launchOptions,
          channel: 'chrome'
        });
      } catch {
        const discovered = findChromiumExecutable();
        if (!discovered) {
          throw new Error(
            'gemini-web needs a Chromium/Chrome binary for its resident browser, but none ' +
              'was found. Set GEMINI_BROWSER_PATH or install one.'
          );
        }
        context = await chromium.launchPersistentContext(profileDir, {
          ...launchOptions,
          executablePath: discovered
        });
      }
    }

    const page = context.pages()[0] ?? (await context.newPage());
    page.on('console', (message) => {
      const text = message.text();
      if (text.includes('gemini-web:')) {
        log(text.slice(0, 2000));
      }
    });

    await page.exposeFunction(CHUNK_BINDING, (streamId: string, event: Record<string, unknown>) =>
      handleChunk(String(streamId), event)
    );

    log(`gemini-web: resident browser ready — parked on ${siteUrl}/app (profile ${profileDir})`);
    agentStarted = true;
    await page
      .goto(`${siteUrl}/app`, { waitUntil: 'domcontentloaded', timeout: 60_000 })
      .catch(() => undefined);

    // Self-removing once-listeners: they clean up synchronously and let the
    // sidecar manager's re-raise terminate the gateway (no zombification).
    const kill = () => killBrowserProcess(profileDir);
    process.once('SIGINT', kill);
    process.once('SIGTERM', kill);
    process.once('exit', kill);

    return { page };
  }

  const fetchFn: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const { page } = await ensureAgent();
    if (page.isClosed()) {
      agentPromise = undefined;
      throw new Error('The gemini-web resident browser page was closed; retry the request.');
    }

    const url = String(input);
    const headers: Record<string, string> = {};
    const headerInit = init?.headers;
    if (headerInit) {
      const iterable =
        headerInit instanceof Headers
          ? [...headerInit.entries()]
          : Array.isArray(headerInit)
            ? (headerInit as Array<[string, string]>)
            : Object.entries(headerInit as Record<string, string>);
      for (const [name, value] of iterable) {
        headers[name] = value;
      }
    }
    const body = typeof init?.body === 'string' ? init.body : undefined;

    const streamId = `s${nextStreamId++}`;
    const stream = registerPending(streamId);

    try {
      // The page script is a raw string built into a function at runtime:
      // esbuild's keepNames injects __name() calls into TypeScript-compiled
      // function sources (which then crash in the page), while Playwright
      // never invokes plain string expressions with arguments. A runtime-
      // built function carries the pristine source AND gets called.
      await withNavigationRetry(() =>
        page.evaluate(pageFetchFunction, {
          url,
          method: init?.method ?? 'GET',
          headers,
          body,
          streamId,
          binding: CHUNK_BINDING
        })
      );
    } catch (error) {
      releasePending(streamId, `in-page fetch failed: ${String(error)}`);
      throw new TypeError(`gemini-web browser transport failed: ${String(error)}`);
    }

    const started = await stream.startedPromise;
    return new Response(stream.readable, {
      status: started.status,
      headers: new Headers(started.headers)
    });
  }) as typeof fetch;

  function isStarted(): boolean {
    return agentStarted;
  }

  return {
    fetch: fetchFn,
    isStarted,
    close: async () => {
      const agent = agentPromise;
      agentPromise = undefined;
      const page = await agent?.catch(() => undefined);
      await page?.page.context().close().catch(() => undefined);
      killBrowserProcess(profileDir);
    }
  };
}

/**
 * The transport's in-page script, executed by page.evaluate. Plain
 * JavaScript in a string on purpose: it must survive serialization into the
 * page untouched. It performs the fetch with the page's credentials and
 * streams the body back through the exposed binding. Gemini's
 * StreamGenerate is plain chunked HTTP, so there is nothing to hand off to:
 * the body ends when the answer ends.
 */
const PAGE_FETCH_SCRIPT = `async ({ url, method, headers, body, streamId, binding }) => {
  const response = await fetch(url, { method, headers, body, credentials: 'include' });
  const emit = window[binding];
  emit(streamId, { type: 'start', status: response.status, headers: [...response.headers.entries()] });

  if (!response.body) {
    const text = await response.text();
    emit(streamId, { type: 'chunk', text });
    emit(streamId, { type: 'end' });
    return;
  }

  const reader = response.body.getReader();
  void (async () => {
    try {
      // Non-text bodies (image bytes from the lh3 manifest walk) must not
      // ride a TextDecoder: every non-UTF-8 byte would become U+FFFD. Those
      // stream as base64 chunks instead; the agent decodes them back to
      // exact bytes.
      const isText = (response.headers.get('content-type') || '').startsWith('text/');
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (isText) {
          emit(streamId, { type: 'chunk', text: decoder.decode(value, { stream: true }) });
        } else {
          let bin = '';
          for (let i = 0; i < value.length; i += 0x8000) {
            bin += String.fromCharCode.apply(null, value.subarray(i, i + 0x8000));
          }
          emit(streamId, { type: 'chunk', b64: btoa(bin) });
        }
      }
      emit(streamId, { type: 'end' });
    } catch (error) {
      emit(streamId, { type: 'error', message: String(error) });
    }
  })();
}`;

const pageFetchFunction = new Function(`return (${PAGE_FETCH_SCRIPT});`)() as (arg: {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
  streamId: string;
  binding: string;
}) => Promise<void>;

/** One agent per gateway process; its streams are tracked here. */
const pending = new Map<string, PendingStream>();
let nextStreamId = 0;

/**
 * The parked page keeps settling after goto (Google consent interstitials,
 * app redirects); an evaluate that lands mid-navigation dies with "Execution
 * context was destroyed". Retry until the page holds still.
 */
async function withNavigationRetry<T>(call: () => Promise<T>, attempts = 4): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await call();
    } catch (error) {
      const message = String(error);
      const transient =
        message.includes('Execution context was destroyed') ||
        message.includes('net::ERR_ABORTED') ||
        message.includes('Target closed');
      if (!transient || attempt >= attempts - 1) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  }
}

type GeminiWebAgentInstance = ReturnType<typeof createGeminiWebAgent>;
export type { GeminiWebAgentInstance };

function registerPending(streamId: string) {
  let startResolve!: (started: { status: number; headers: Array<[string, string]> }) => void;
  let startReject!: (error: Error) => void;
  const startedPromise = new Promise<{ status: number; headers: Array<[string, string]> }>(
    (resolve, reject) => {
      startResolve = resolve;
      startReject = reject;
    }
  );

  const entry: PendingStream = { queued: [], done: false };
  const readable = new ReadableStream<Uint8Array>({
    start(controller) {
      entry.controller = controller;
      flushQueue(entry);
      if (entry.done && !entry.finished) {
        entry.finished = true;
        controller.close();
      }
    },
    cancel() {
      entry.done = true;
      pending.delete(streamId);
    }
  });

  entry.startResolve = (started) => {
    entry.started = started;
    startResolve(started);
    const timer = setTimeout(() => {
      if (!entry.done) {
        releasePending(streamId, 'stream stalled waiting for data');
      }
    }, 10 * 60_000);
    timer.unref?.();
  };

  pending.set(streamId, entry);
  void startReject;


  return { readable, startedPromise };
}

function handleChunk(streamId: string, event: Record<string, unknown>) {
  const entry = pending.get(streamId);
  if (!entry) {
    return;
  }

  const type = event.type;
  if (type === 'start') {
    entry.startResolve?.({
      status: Number(event.status ?? 200),
      headers: (event.headers as Array<[string, string]>) ?? []
    });
    return;
  }

  if (type === 'chunk') {
    // Binary bodies (image bytes from the lh3 manifest walk) must stay
    // byte-exact: a utf8 round-trip would replace every non-UTF-8 byte with
    // U+FFFD. The page emits b64 chunks for non-text content types.
    const chunk =
      typeof event.b64 === 'string'
        ? Buffer.from(event.b64, 'base64')
        : Buffer.from(typeof event.text === 'string' ? event.text : '', 'utf8');
    if (entry.controller) {
      entry.controller.enqueue(chunk);
    } else {
      entry.queued.push(chunk);
    }
    return;
  }

  if (type === 'end') {
    entry.done = true;
    pending.delete(streamId);
    if (entry.controller && !entry.finished) {
      entry.finished = true;
      entry.controller.close();
    }
    return;
  }

  if (type === 'error') {
    releasePending(streamId, String(event.message ?? 'stream failed'));
  }
}

function flushQueue(entry: PendingStream) {
  for (const chunk of entry.queued) {
    entry.controller?.enqueue(chunk);
  }
  entry.queued = [];
}

function releasePending(streamId: string, message: string) {
  const entry = pending.get(streamId);
  pending.delete(streamId);
  if (entry?.controller && !entry.finished) {
    entry.finished = true;
    entry.controller.error(new Error(message));
  }
  if (!entry?.started) {
    entry?.startResolve?.({ status: 502, headers: [] });
  }
}

/**
 * Kills the resident Chrome by its unique profile-dir argument. Synchronous on
 * purpose: it must complete inside exit/signal handlers. The pattern is
 * specific enough never to match the gateway itself.
 */
function killBrowserProcess(profileDir: string) {
  if (!existsSync(profileDir)) {
    return;
  }
  try {
    execSync(`pkill -f -- "--user-data-dir=${profileDir}"`, { stdio: 'ignore' });
  } catch {
    // Already gone.
  }
}
