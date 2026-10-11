import { execSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium, type Page } from 'playwright-core';
import {
  GROK_WEB_GATEWAY_PATH,
  GROK_WEB_IMAGINE_GATEWAY_PATH,
  type GrokWebSession
} from '@miaw-token/core';
import { findChromiumExecutable } from './qwen-baxia-harvester.js';

/**
 * The grok-web provider's resident browser. grok.com fronts the web chat
 * with Cloudflare and speaks a WebSocket gateway (wss://grok.com/ws/mgw/)
 * whose anti-bot story is browser-shaped: the browser's own WebSocket API
 * cannot forge the x-statsig-id header the REST endpoints demand, and the
 * gateway never asks for one. So the gateway keeps a Playwright-driven
 * Chrome on a persistent profile (gitignored .grok-web-profile) parked on
 * grok.com, and the provider's turns execute inside that page: real TLS,
 * real sso/sso-rw/cf_clearance cookies, a real browser WebSocket.
 *
 * The exposed fetch is a drop-in `typeof fetch` whose Response bodies
 * stream. When called with the gateway path it opens a fresh in-page
 * WebSocket, runs the session.create → response.create dance, and relays
 * every received frame back as NDJSON — one JSON object per line — so the
 * provider's parser stays transport-blind. Other URLs run a plain in-page
 * fetch (cookies and clearance included) for REST probes.
 *
 * The browser launches lazily on the first request and dies with the
 * gateway.
 */

const CHUNK_BINDING = '__miawGrokChunk';
const DEFAULT_TURN_TIMEOUT_MS = 180_000;

export interface GrokWebAgentOptions {
  /** Persistent profile directory; defaults to the repo-root .grok-web-profile. */
  profileDir?: string;
  /** Defaults to headless (hidden window); set false to show it, e.g. to solve a challenge by hand. */
  headless?: boolean;
  executablePath?: string;
  /** Defaults to https://grok.com. */
  siteUrl?: string;
  /** Session blob used to seed the profile's cookie jar (login capture output). */
  session?: GrokWebSession;
  /** xAI user id for the gateway URL (?uid=…); resolved from the page jar when absent. */
  userId?: string;
  log?: (message: string) => void;
  env?: NodeJS.ProcessEnv;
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

interface AgentPage {
  page: Page;
}

export function createGrokWebAgent(options: GrokWebAgentOptions = {}) {
  const env = options.env ?? process.env;
  const siteUrl = (options.siteUrl ?? 'https://grok.com').replace(/\/$/, '');
  const profileDir =
    options.profileDir ??
    env.GROK_WEB_PROFILE_DIR ??
    fileURLToPath(new URL('../../../.grok-web-profile', import.meta.url));
  const headless = options.headless ?? env.GROK_WEB_HEADLESS !== 'false';
  const log = options.log ?? (() => {});

  let agentPromise: Promise<AgentPage> | undefined;
  let agentStarted = false;
  let cachedUserId: string | undefined;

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
      options.executablePath ?? env.GROK_BROWSER_PATH ?? env.QWEN_BROWSER_PATH;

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
            'grok-web needs a Chromium/Chrome binary for its resident browser, but none ' +
              'was found. Set GROK_BROWSER_PATH or install one.'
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
      if (text.includes('grok-web:')) {
        log(text.slice(0, 2000));
      }
    });

    await page.exposeFunction(CHUNK_BINDING, (streamId: string, event: Record<string, unknown>) =>
      handleChunk(String(streamId), event)
    );

    if (options.session) {
      // The sso cookies are session-scoped and never persist to the profile
      // disk (verified live 2026-10-04), so every launch re-seeds the jar
      // from the captured blob. Clear first so a stale anonymous jar cannot
      // shadow the seeded login.
      await context.clearCookies().catch(() => undefined);
      await seedCookies(context, options.session, siteUrl);
    }

    log(`grok-web: resident browser ready — parked on ${siteUrl} (profile ${profileDir})`);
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

  /**
   * The gateway URL carries the xAI user id. The login capture records it in
   * the session blob; otherwise it is lifted from the parked page's own
   * x-userid cookie (set by grok.com alongside sso).
   */
  async function resolveUserId(page: Page): Promise<string> {
    if (cachedUserId) {
      return cachedUserId;
    }
    let userId = options.userId ?? options.session?.userId;
    if (!userId) {
      const cookies = await page.context().cookies(siteUrl).catch(() => []);
      userId = cookies.find((cookie) => cookie.name === 'x-userid')?.value;
    }
    if (!userId || userId.length === 0) {
      throw new Error(
        'grok-web could not resolve the xAI user id for the gateway URL. ' +
          'Re-run npm run auth:grok-web so the capture records it.'
      );
    }
    cachedUserId = userId;
    return userId;
  }

  const fetchFn: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const { page } = await ensureAgent();
    if (page.isClosed()) {
      agentPromise = undefined;
      throw new Error('The grok-web resident browser page was closed; retry the request.');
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

    if (url.includes(GROK_WEB_GATEWAY_PATH)) {
      const userId = await resolveUserId(page);
      const wsUrl = `${siteUrl.replace(/^http/, 'ws')}${GROK_WEB_GATEWAY_PATH}?uid=${encodeURIComponent(userId)}`;
      const frames = body ? (JSON.parse(body) as {
        session?: { event?: unknown };
        response?: { event?: unknown };
      }) : {};
      try {
        // Raw-string page script (esbuild keepNames would inject __name()
        // calls into compiled function sources and crash in the page).
        await withNavigationRetry(() =>
          page.evaluate(pageGatewayFunction, {
            url: wsUrl,
            sessionFrame: JSON.stringify(frames.session ?? {}),
            responseFrame: JSON.stringify(frames.response ?? {}),
            streamId,
            binding: CHUNK_BINDING,
            timeoutMs: DEFAULT_TURN_TIMEOUT_MS
          })
        );
      } catch (error) {
        releasePending(streamId, `in-page gateway dance failed: ${String(error)}`);
        throw new TypeError(`grok-web browser transport failed: ${String(error)}`);
      }
    } else if (url.includes(GROK_WEB_IMAGINE_GATEWAY_PATH)) {
      // The imagine listener needs NO ?uid= and NO session.create — the two
      // flat conversation.item.create frames ride as pre-stringified JSON and
      // the page's cookie jar alone authenticates. expectedCount (the
      // provider puts it alongside reset/request) tells the page script when
      // the turn is done — one "completed" json frame per image.
      const frames = body
        ? (JSON.parse(body) as { reset?: unknown; request?: unknown; expectedCount?: number })
        : {};
      const wssUrl = `${siteUrl.replace(/^http/, 'ws')}${GROK_WEB_IMAGINE_GATEWAY_PATH}`;
      try {
        // Raw-string page script (same esbuild keepNames constraint as the
        // gateway dance).
        await withNavigationRetry(() =>
          page.evaluate(pageImagineFunction, {
            url: wssUrl,
            resetFrame: JSON.stringify(frames.reset ?? {}),
            requestFrame: JSON.stringify(frames.request ?? {}),
            streamId,
            binding: CHUNK_BINDING,
            timeoutMs: DEFAULT_TURN_TIMEOUT_MS,
            expectedCount: frames.expectedCount ?? 1
          })
        );
      } catch (error) {
        releasePending(streamId, `in-page imagine dance failed: ${String(error)}`);
        throw new TypeError(`grok-web browser transport failed: ${String(error)}`);
      }
    } else {
      try {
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
        throw new TypeError(`grok-web browser transport failed: ${String(error)}`);
      }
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
 * The in-page WebSocket gateway dance, executed by page.evaluate. Plain
 * JavaScript in a string on purpose: it must survive serialization into the
 * page untouched. Opens the mgw socket, sends session.create, waits for the
 * minted session_id to patch into response.create, then relays every
 * received frame outward as NDJSON until response.done (or an in-band error
 * frame) closes the turn. Browser WebSockets set no custom headers — the
 * page's cookie jar authenticates, which is exactly why this transport
 * sidesteps the x-statsig-id wall the REST endpoints sit behind.
 */
const PAGE_GATEWAY_SCRIPT = `async ({ url, sessionFrame, responseFrame, streamId, binding, timeoutMs }) => {
  const emit = window[binding];
  emit(streamId, { type: 'start', status: 200, headers: [['content-type', 'application/x-ndjson']] });

  let ws;
  try {
    ws = new WebSocket(url);
  } catch (error) {
    emit(streamId, { type: 'error', message: 'grok-web: gateway websocket rejected: ' + String(error) });
    return;
  }

  let sessionId = '';
  let responseSent = false;
  let finished = false;
  const guard = setTimeout(() => {
    if (!finished) {
      finished = true;
      try { ws.close(); } catch (e) {}
      emit(streamId, { type: 'chunk', text: JSON.stringify({ event: { type: 'error', error: { message: 'grok-web: gateway turn timed out' } } }) + '\\n' });
      emit(streamId, { type: 'end' });
    }
  }, timeoutMs);

  const finish = () => {
    if (finished) return;
    finished = true;
    clearTimeout(guard);
    // A close before response.done means the turn dropped mid-flight — say
    // so as an in-band error frame instead of faking a clean finish.
    emit(streamId, { type: 'chunk', text: JSON.stringify({ event: { type: 'error', error: { message: 'grok-web: gateway socket closed before the turn finished' } } }) + '\\n' });
    emit(streamId, { type: 'end' });
  };

  await new Promise((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error('grok-web: gateway websocket failed to open (Cloudflare or session rejection)'));
  });

  ws.onmessage = (event) => {
    if (finished) return;
    const data = String(event.data);
    emit(streamId, { type: 'chunk', text: data + '\\n' });

    let frame;
    try { frame = JSON.parse(data); } catch (e) { return; }
    const type = frame && frame.event && frame.event.type;

    if (type === 'session.created' && !responseSent) {
      responseSent = true;
      sessionId = typeof frame.session_id === 'string' ? frame.session_id : '';
      const parsed = JSON.parse(responseFrame);
      ws.send(JSON.stringify(sessionId ? { session_id: sessionId, event: parsed.event } : parsed));
      return;
    }

    if (type === 'response.done' || type === 'error') {
      finished = true;
      clearTimeout(guard);
      if (type === 'response.done') {
        try {
          ws.send(JSON.stringify({ session_id: sessionId, event: { type: 'session.disconnect' } }));
        } catch (e) {}
      }
      try { ws.close(); } catch (e) {}
      ws.onclose = null;
      emit(streamId, { type: 'end' });
    }
  };
  ws.onclose = () => finish();
  ws.onerror = () => finish();

  ws.send(sessionFrame);
}`;

/**
 * The in-page imagine-listener dance, executed by page.evaluate (raw string
 * on purpose, same serialization constraint as the gateway dance). Opens
 * wss://grok.com/ws/imagine/listen — no uid query, no castle token, no
 * session.create — sends the reset frame on open and the request frame 250 ms
 * later (the proven capture's cadence), then relays every received flat frame
 * outward as NDJSON until one "completed" json frame per image has arrived
 * (expectedCount of them). A close/error/timeout before the images finish
 * emits the gateway's in-band error envelope so the provider's parser
 * classifies it.
 */
const PAGE_IMAGINE_SCRIPT = `async ({ url, resetFrame, requestFrame, streamId, binding, timeoutMs, expectedCount }) => {
  const emit = window[binding];
  emit(streamId, { type: 'start', status: 200, headers: [['content-type', 'application/x-ndjson']] });

  let ws;
  try {
    ws = new WebSocket(url);
  } catch (error) {
    emit(streamId, { type: 'error', message: 'grok-web: imagine listener websocket rejected: ' + String(error) });
    return;
  }

  let finished = false;
  let completions = 0;
  const guard = setTimeout(() => {
    if (!finished) {
      finished = true;
      try { ws.close(); } catch (e) {}
      emit(streamId, { type: 'chunk', text: JSON.stringify({ event: { type: 'error', error: { message: 'grok-web: imagine listener turn timed out' } } }) + '\\n' });
      emit(streamId, { type: 'end' });
    }
  }, timeoutMs);

  const finish = () => {
    if (finished) return;
    finished = true;
    clearTimeout(guard);
    // A close before the images finished means the turn dropped mid-flight —
    // say so as an in-band error frame instead of faking a clean finish.
    emit(streamId, { type: 'chunk', text: JSON.stringify({ event: { type: 'error', error: { message: 'grok-web: imagine listener closed before the images finished' } } }) + '\\n' });
    emit(streamId, { type: 'end' });
  };

  await new Promise((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error('grok-web: imagine listener failed to open (Cloudflare or session rejection)'));
  });

  ws.onmessage = (event) => {
    if (finished) return;
    const data = String(event.data);
    emit(streamId, { type: 'chunk', text: data + '\\n' });

    let frame;
    try { frame = JSON.parse(data); } catch (e) { return; }
    const type = frame && frame.type;

    if (type === 'json' && frame.current_status === 'completed') {
      completions++;
      if (completions >= expectedCount) {
        finished = true;
        clearTimeout(guard);
        try { ws.close(); } catch (e) {}
        ws.onclose = null;
        emit(streamId, { type: 'end' });
      }
    }
  };
  ws.onclose = () => finish();
  ws.onerror = () => finish();

  ws.send(resetFrame);
  setTimeout(() => {
    if (!finished) ws.send(requestFrame);
  }, 250);
}`;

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
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        emit(streamId, { type: 'chunk', text: decoder.decode(value, { stream: true }) });
      }
      emit(streamId, { type: 'end' });
    } catch (error) {
      emit(streamId, { type: 'error', message: String(error) });
    }
  })();
}`;

const pageGatewayFunction = new Function(`return (${PAGE_GATEWAY_SCRIPT});`)() as (arg: {
  url: string;
  sessionFrame: string;
  responseFrame: string;
  streamId: string;
  binding: string;
  timeoutMs: number;
}) => Promise<void>;

const pageImagineFunction = new Function(`return (${PAGE_IMAGINE_SCRIPT});`)() as (arg: {
  url: string;
  resetFrame: string;
  requestFrame: string;
  streamId: string;
  binding: string;
  timeoutMs: number;
  expectedCount: number;
}) => Promise<void>;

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

type GrokWebAgentInstance = ReturnType<typeof createGrokWebAgent>;
export type { GrokWebAgentInstance };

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
  session: GrokWebSession,
  siteUrl: string
) {
  const url = `${siteUrl}/`;

  // The recorded jar is the source of truth: sso, sso-rw and their
  // companions (cf_clearance, x-userid, grok_device_id) authenticate
  // together, and the exact browser-side form is what grok.com honored
  // when the jar was captured.
  const recorded = session.cookies?.map((cookie) => ({
    name: cookie.name,
    value: cookie.value,
    url
  }));
  if (recorded && recorded.length > 0) {
    try {
      await context.addCookies(recorded);
      return;
    } catch {
      // Fall through to the derived seeding.
    }
  }

  try {
    await context.addCookies([
      { name: 'sso', value: session.ssoToken, url },
      { name: 'sso-rw', value: session.ssoToken, url }
    ]);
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
