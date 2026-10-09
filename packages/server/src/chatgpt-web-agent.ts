import { execSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import type { ChatgptWebSession } from '@miaw-token/core';
import { findChromiumExecutable } from './qwen-baxia-harvester.js';

/**
 * The chatgpt-web provider's resident browser. chatgpt.com's Cloudflare
 * challenges any client whose TLS fingerprint is not a real Chrome's, so the
 * gateway keeps a Playwright-driven Chrome on a persistent profile (gitignored
 * `.chatgpt-web-profile`) parked on chatgpt.com, and the provider's requests
 * execute inside that page: real TLS, real cookies, self-renewing Cloudflare
 * clearance. The exposed fetch is a drop-in `typeof fetch` whose Response
 * bodies stream, so the provider's SSE parsing is unchanged.
 *
 * The browser launches lazily on the first request, is seeded from the
 * CHATGPT_WEB_SESSION blob (extractor or login capture) when its profile has
 * no login yet, and dies with the gateway.
 */

const CHUNK_BINDING = '__miawChatgptChunk';
const START_TIMEOUT_MS = 60_000;

export interface ChatgptWebAgentOptions {
  /** Persistent profile directory; defaults to the repo-root .chatgpt-web-profile. */
  profileDir?: string;
  /** Defaults to headless (hidden window); set false to show it, e.g. to solve a challenge by hand. */
  headless?: boolean;
  executablePath?: string;
  /** Defaults to https://chatgpt.com. */
  siteUrl?: string;
  /** Session blob used to seed the profile's cookie jar (extractor or capture output). */
  session?: ChatgptWebSession;
  log?: (message: string) => void;
  env?: NodeJS.ProcessEnv;
}

interface AgentPage {
  page: Page;
}

interface PendingStream {
  started?: { status: number; headers: Array<[string, string]> };
  queued: string[];
  done: boolean;
  error?: string;
  startResolve?: (started: { status: number; headers: Array<[string, string]> }) => void;
  controller?: ReadableStreamDefaultController<Uint8Array>;
  finished?: boolean;
}

export function createChatgptWebAgent(options: ChatgptWebAgentOptions = {}) {
  const env = options.env ?? process.env;
  const siteUrl = (options.siteUrl ?? 'https://chatgpt.com').replace(/\/$/, '');
  const profileDir =
    options.profileDir ??
    env.CHATGPT_WEB_PROFILE_DIR ??
    fileURLToPath(new URL('../../../.chatgpt-web-profile', import.meta.url));
  const headless = options.headless ?? env.CHATGPT_WEB_HEADLESS !== 'false';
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
      options.executablePath ?? env.CHATGPT_BROWSER_PATH ?? env.QWEN_BROWSER_PATH;

    const launchOptions = {
      headless,
      args: [
        '--no-first-run',
        '--no-default-browser-check',
        // Cloudflare loops on automation-flagged browsers; hide the markers.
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
            'chatgpt-web needs a Chromium/Chrome binary for its resident browser, but none ' +
              'was found. Set CHATGPT_BROWSER_PATH or install one.'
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
      if (text.includes('chatgpt-web:')) {
        log(text.slice(0, 2000));
      }
    });

    await page.exposeFunction(CHUNK_BINDING, (streamId: string, event: Record<string, unknown>) =>
      handleChunk(String(streamId), event)
    );

    if (options.session?.sessionToken) {
      // The recorded jar is the source of truth. Clear first: an older run
      // may have left an anonymous session-token behind, and the site picks
      // whichever cookie wins the header — a stale anonymous token shadows
      // the seeded chunks.
      await context.clearCookies().catch(() => undefined);
      await seedCookies(context, options.session, siteUrl);
    }

    log(`chatgpt-web: resident browser ready — parked on ${siteUrl} (profile ${profileDir})`);
    agentStarted = true;
    await page
      .goto(siteUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 })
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
      throw new Error('The chatgpt-web resident browser page was closed; retry the request.');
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
      throw new TypeError(`chatgpt-web browser transport failed: ${String(error)}`);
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
 * page untouched. It performs the fetch, streams the body back through the
 * exposed binding, and — when chatgpt.com hands the turn off to its celsius
 * WebSocket (the *-wm codenames, gpt-6-pro) — transparently subscribes to the
 * turn's topic and keeps streaming, so callers see one continuous SSE stream.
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
      let sse = '';
      let handoffTurn = '';
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        let textChunk = decoder.decode(value, { stream: true });
        sse += textChunk;
        if (!handoffTurn) {
          const match = /"type"\\s*:\\s*"stream_handoff"[\\s\\S]*?"turn_exchange_id"\\s*:\\s*"([0-9a-f-]+)"/.exec(sse);
          if (match) handoffTurn = match[1];
        }
        if (handoffTurn && textChunk.indexOf('[DONE]') !== -1) {
          // The POST phase ends with [DONE] right after the handoff; the
          // celsius continuation delivers the real terminator. Forwarding
          // this one would close the stream before the answer arrives.
          textChunk = textChunk.split('data: [DONE]').join('');
        }
        emit(streamId, { type: 'chunk', text: textChunk });
      }

      if (handoffTurn) {
        console.log('chatgpt-web: stream handoff detected, following the celsius topic');
        const topic = 'conversation-turn-' + handoffTurn;
        const celsius = await fetch('/backend-api/celsius/ws/user', {
          headers: { accept: 'application/json', authorization: headers.authorization },
          credentials: 'include'
        });
        const wsInfo = await celsius.json();
        console.log('chatgpt-web: celsius ' + celsius.status + ' websocket_url ' + (wsInfo.websocket_url ? 'ok' : 'MISSING'));
        const ws = new WebSocket(wsInfo.websocket_url);
        await new Promise((resolve, reject) => {
          ws.onopen = () => resolve();
          ws.onerror = () => reject(new Error('celsius websocket failed to open'));
        });
        console.log('chatgpt-web: celsius websocket open');
        ws.send(JSON.stringify([
          { id: 1, command: { type: 'connect', presence: { type: 'presence', state: 'foreground' } } }
        ]));
        ws.send(JSON.stringify([
          { id: 2, command: { type: 'subscribe', topic_id: topic, offset: '0' } }
        ]));

        function forward(message) {
          if (!message || message.topic_id !== topic) return;
          const payload = message.payload;
          if (payload && payload.type === 'conversation-turn-stream' &&
              payload.payload && payload.payload.type === 'stream-item') {
            wsItems++;
            if (wsItems <= 3) {
              console.log('chatgpt-web: celsius item sample: ' + String(payload.payload.encoded_item).slice(0, 160));
            }
            emit(streamId, { type: 'chunk', text: payload.payload.encoded_item });
          }
        }

        let wsItems = 0;
        await new Promise((resolve) => {
          const timer = setTimeout(() => {
            console.log('chatgpt-web: celsius turn wait timed out after ' + wsItems + ' items');
            resolve();
          }, 120000);
          ws.onmessage = (event) => {
            let batch;
            try { batch = JSON.parse(event.data); } catch (e) { return; }
            for (const message of Array.isArray(batch) ? batch : [batch]) {
              if (message.type === 'reply' && message.reply && Array.isArray(message.reply.catchups)) {
                for (const catchup of message.reply.catchups) forward(catchup);
              } else if (message.type === 'message') {
                forward(message);
                if (message.payload && message.payload.type === 'done' && message.topic_id === topic) {
                  clearTimeout(timer);
                  console.log('chatgpt-web: celsius turn done after ' + wsItems + ' items');
                  resolve();
                }
              }
            }
          };
          ws.onclose = () => { clearTimeout(timer); resolve(); };
          ws.onerror = () => console.log('chatgpt-web: celsius websocket error');
        });

        try {
          ws.send(JSON.stringify([{ id: 3, command: { type: 'unsubscribe', topic_id: topic } }]));
        } catch (e) { /* already closing */ }
        ws.close();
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
 * The parked page keeps settling after goto (Cloudflare interstitials, app
 * redirects); an evaluate that lands mid-navigation dies with "Execution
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

type ChatgptWebAgentInstance = ReturnType<typeof createChatgptWebAgent>;
export type { ChatgptWebAgentInstance };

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
    const text =
      typeof event.text === 'string'
        ? event.text
        : typeof event.b64 === 'string'
          ? Buffer.from(event.b64, 'base64').toString('utf8')
          : '';
    if (entry.controller) {
      entry.controller.enqueue(Buffer.from(text, 'utf8'));
    } else {
      entry.queued.push(text);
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
    entry.controller?.enqueue(Buffer.from(chunk, 'utf8'));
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

async function seedCookies(
  context: Awaited<ReturnType<typeof chromium.launchPersistentContext>>,
  session: ChatgptWebSession,
  siteUrl: string
) {
  const url = `${siteUrl}/`;

  // Prefer the recorded companion jar verbatim (original names, including any
  // chunked session-token.0/.1 forms): chatgpt.com binds the session-token to
  // companions like __Secure-oai-is, and the exact browser-side form is what
  // the site honored when the jar was captured.
  if (session.cookies && Object.keys(session.cookies).length > 0) {
    const recorded = Object.entries(session.cookies).map(([name, value]) => ({
      name,
      value,
      url
    }));
    try {
      await context.addCookies(recorded);
      return;
    } catch {
      // Fall through to the derived seeding.
    }
  }

  const cookies = [
    { name: '__Secure-next-auth.session-token', value: session.sessionToken, url }
  ];
  if (session.puid) {
    cookies.push({ name: '_puid', value: session.puid, url });
  }
  if (session.deviceId) {
    cookies.push({ name: 'oai-did', value: session.deviceId, url });
  }
  if (session.cfClearance) {
    cookies.push({ name: 'cf_clearance', value: session.cfClearance, url });
  }
  try {
    await context.addCookies(cookies);
  } catch {
    // Seeding is best-effort; a logged-in profile works without it.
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
