import { mkdir, rename, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname } from 'node:path';

/** Env var overriding the provider-state file location. */
export const PROVIDER_STATE_PATH_ENV = 'MIAW_PROVIDER_STATE_PATH';

/** Default location, next to the encrypted credentials store. */
export const DEFAULT_PROVIDER_STATE_PATH = `${homedir()}/.miaw-token/provider-state.json`;

export interface ProviderStateFile {
  version: 1;
  /** Runtime enable/disable overrides keyed by provider id; absent = env default. */
  overrides: Record<string, boolean>;
}

export function resolveProviderStatePath(env: NodeJS.ProcessEnv = process.env): string {
  return env[PROVIDER_STATE_PATH_ENV] || DEFAULT_PROVIDER_STATE_PATH;
}

/**
 * Reads the persisted runtime overrides. A missing file is the common case
 * (nothing overridden yet); a corrupt file warns and starts empty rather
 * than taking the gateway down.
 */
export function loadProviderState(path: string): Record<string, boolean> {
  try {
    // Synchronous on purpose — the server loads this once at boot, before
    // the first request can arrive, and a blocking read of a ~1KB file is
    // cheaper than making the whole boot path async.
    const raw = readFileSync(path, 'utf8');
    const parsed = JSON.parse(raw) as Partial<ProviderStateFile>;
    if (!parsed || typeof parsed !== 'object' || parsed.overrides === undefined) {
      warnCorrupt(path, 'missing "overrides"');
      return {};
    }
    const overrides: Record<string, boolean> = {};
    for (const [provider, enabled] of Object.entries(parsed.overrides)) {
      if (typeof enabled === 'boolean') {
        overrides[provider] = enabled;
      }
    }
    return overrides;
  } catch (failure) {
    if ((failure as NodeJS.ErrnoException).code === 'ENOENT') {
      return {};
    }
    warnCorrupt(path, failure instanceof Error ? failure.message : String(failure));
    return {};
  }
}

/** Persists the override map atomically (tmp file + rename). */
export async function saveProviderState(
  path: string,
  overrides: Record<string, boolean>
): Promise<void> {
  const body = `${JSON.stringify({ version: 1, overrides }, null, 2)}\n`;
  const tmp = `${path}.tmp`;
  await mkdir(dirname(path), { recursive: true });
  await writeFile(tmp, body, 'utf8');
  await rename(tmp, path);
}

function warnCorrupt(path: string, reason: string): void {
  console.warn(`[provider-state] ignoring unreadable ${path} (${reason}) — starting with no runtime overrides.`);
}
