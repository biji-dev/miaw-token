import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface ZaiWebSidecarOptions {
  /** Whether the zai-web provider is enabled at all. */
  enabled: boolean;
  /** ZAI_WEB_BASE_URL (defaults to the sidecar's own default). */
  baseUrl?: string;
  /** ZAI_WEB_API_KEY — becomes the sidecar's AUTH_TOKEN. */
  apiKey?: string;
  /** Session token from the environment (ZAI_TOKEN), highest precedence. */
  token?: string;
  /** Vendored sidecar directory (binary + tokens.sqlite live here). */
  sidecarDir?: string;
  /** Repo-root path used to find .zai-web-token.env when no env token. */
  repoRoot?: string;
  log?: (message: string) => void;
  probe?: (baseUrl: string) => Promise<boolean>;
  spawnFn?: (command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) => ChildProcess;
  exists?: (path: string) => boolean;
  readTokenFile?: (path: string) => Promise<string>;
}

export interface ManagedZaiWebSidecar {
  child: ChildProcess | undefined;
  stop(): void;
}

const SIDECAR_PORT = 3001;
const SIDECAR_HOST = '127.0.0.1';
const RESTART_DELAY_MS = 3_000;
/** Uptime that counts as a stable run and resets the crash counter. */
const STABLE_UPTIME_MS = 60_000;
/** Quick consecutive crashes before supervision gives up honestly. */
const MAX_QUICK_CRASHES = 3;

/**
 * Embeds the vendored GLM-Free-API sidecar (sidecar/glm-free-api) into the
 * gateway's lifecycle. When the zai-web provider is enabled and nothing is
 * already serving its base URL, the sidecar binary is spawned as a child
 * process — one `npm run dev` brings up everything. An external sidecar (run
 * manually or elsewhere) always wins; the managed child is killed with the
 * gateway on SIGINT/SIGTERM/exit.
 */
export async function manageZaiWebSidecar(
  options: ZaiWebSidecarOptions = { enabled: false }
): Promise<ManagedZaiWebSidecar> {
  const log = options.log ?? (() => {});
  const exists = options.exists ?? existsSync;
  const probe = options.probe ?? defaultProbe;
  const spawnFn = options.spawnFn ?? defaultSpawn;
  const baseUrl = options.baseUrl ?? `http://${SIDECAR_HOST}:${SIDECAR_PORT}/v1`;

  const nothing = { child: undefined, stop: () => {} };
  if (!options.enabled) {
    return nothing;
  }

  if (await probe(baseUrl)) {
    log(`[zai-web] external sidecar already running at ${baseUrl} — leaving it alone`);
    return nothing;
  }

  const sidecarDir =
    options.sidecarDir ?? fileURLToPath(new URL('../../../sidecar/glm-free-api', import.meta.url));

  if (!exists(join(sidecarDir, 'zai-api'))) {
    log('[zai-web] sidecar binary not built — run: npm run sidecar:build');
    return nothing;
  }
  if (!exists(join(sidecarDir, 'tokens.sqlite'))) {
    log('[zai-web] captcha token pool missing — run: npm run sidecar:collect');
    return nothing;
  }

  const token =
    options.token ?? (await readZaiWebTokenFile(options.repoRoot, options.readTokenFile));
  if (!token) {
    log('[zai-web] no chat.z.ai session token — set ZAI_TOKEN or .zai-web-token.env');
    return nothing;
  }

  const url = new URL(baseUrl);
  const managed: ManagedZaiWebSidecar = { child: undefined, stop: () => {} };

  let stopped = false;
  let quickCrashes = 0;
  let respawnTimer: NodeJS.Timeout | undefined;
  let startedAt = 0;

  const startChild = (): ChildProcess => {
    const child = spawnFn(join(sidecarDir, 'zai-api'), [], {
      cwd: sidecarDir,
      env: {
        ...process.env,
        HOST: url.hostname || SIDECAR_HOST,
        PORT: url.port || String(SIDECAR_PORT),
        ...(options.apiKey ? { AUTH_TOKEN: options.apiKey } : {}),
        ZAI_TOKEN: token
      }
    });
    startedAt = Date.now();
    managed.child = child;
    log(`[zai-web] embedded sidecar started (pid ${child.pid ?? '?'}) at ${baseUrl}`);
    child.stdout?.on('data', (chunk: Buffer) => forward(log, chunk));
    child.stderr?.on('data', (chunk: Buffer) => forward(log, chunk));
    child.on('exit', (code) => {
      log(`[zai-web] embedded sidecar exited (${code ?? 'signal'})`);
      if (stopped) {
        return;
      }
      // Crash recovery: the gateway owns this child, so an unexpected exit
      // gets a fresh spawn — unless it keeps dying quickly, which points at
      // state a restart cannot fix.
      const uptimeMs = Date.now() - startedAt;
      quickCrashes = uptimeMs > STABLE_UPTIME_MS ? 0 : quickCrashes + 1;
      if (quickCrashes >= MAX_QUICK_CRASHES) {
        log(
          '[zai-web] embedded sidecar keeps crashing — supervision gave up; ' +
            'restart the gateway to try again.'
        );
        return;
      }
      respawnTimer = setTimeout(() => {
        if (stopped) {
          return;
        }
        log('[zai-web] restarting the embedded sidecar after an unexpected exit...');
        startChild();
      }, RESTART_DELAY_MS);
      respawnTimer.unref?.();
    });
    return child;
  };

  startChild();

  const stop = () => {
    if (stopped) {
      return;
    }
    stopped = true;
    if (respawnTimer) {
      clearTimeout(respawnTimer);
    }
    const child = managed.child;
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
    }
  };
  managed.stop = stop;
  // Killing the child is cleanup, not a replacement for the gateway's own
  // signal handling — re-raise after the once-listener removed itself so the
  // default termination still runs (otherwise the gateway zombifies).
  const stopAndReraise = (signal: NodeJS.Signals) => {
    stop();
    process.kill(process.pid, signal);
  };
  process.once('SIGINT', () => stopAndReraise('SIGINT'));
  process.once('SIGTERM', () => stopAndReraise('SIGTERM'));
  process.once('exit', stop);

  return managed;
}

function forward(log: (message: string) => void, chunk: Buffer): void {
  for (const line of chunk.toString().split('\n')) {
    if (line.trim()) {
      log(`[zai-web] ${line}`);
    }
  }
}

/**
 * Reads the chat.z.ai session token from `<repoRoot>/.zai-web-token.env` — the
 * same file the embedded sidecar manager consumes. Also the lazy fallback the
 * server wiring hands the zai-web image bridge (`readServerOptionsFromEnv`),
 * so no file read happens at boot.
 */
export async function readZaiWebTokenFile(
  repoRoot: string | undefined,
  read: ((path: string) => Promise<string>) | undefined
): Promise<string | undefined> {
  const root =
    repoRoot ?? fileURLToPath(new URL('../../..', import.meta.url));
  const readFn = read ?? ((path: string) => readFile(path, 'utf8'));
  try {
    const match = (await readFn(join(root, '.zai-web-token.env'))).match(/^ZAI_TOKEN=(.+)$/m);
    return match?.[1]?.trim() || undefined;
  } catch {
    return undefined;
  }
}

async function defaultProbe(baseUrl: string): Promise<boolean> {
  try {
    const response = await fetch(new URL('/admin/health', baseUrl), {
      signal: AbortSignal.timeout(1500)
    });
    return response.ok;
  } catch {
    return false;
  }
}

function defaultSpawn(
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv }
): ChildProcess {
  const child = spawn(command, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
  child.on('error', (error) => {
    // Surface spawn failures (missing exec permission, OS refusal) in the log.
    console.error(`[zai-web] failed to start the embedded sidecar: ${error.message}`);
  });
  return child;
}
