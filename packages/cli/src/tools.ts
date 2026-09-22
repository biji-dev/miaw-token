import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** Generates a local gateway API key for AGGREGATOR_API_KEYS. */
export function generateGatewayApiKey(): string {
  return `miaw-${randomBytes(24).toString('base64url')}`;
}

/** True when the command exists and exits cleanly (used for CLI tool detection). */
export async function detectCommand(command: string, args: string[] = ['--version']): Promise<boolean> {
  try {
    await execFileAsync(command, args, { timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
}

/** Runs a command with inherited stdio (interactive logins) and resolves its exit code. */
export function runCommandInherit(command: string, args: string[]): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: 'inherit' });
    child.on('error', () => resolve(1));
    child.on('close', (code) => resolve(code ?? 1));
  });
}

/**
 * Probes the GLM-Free-API sidecar. A 401 still means the sidecar is up —
 * only the API key would be wrong — so it counts as reachable.
 */
export async function probeSidecar(
  baseUrl: string,
  apiKey: string | undefined,
  fetchFn: typeof fetch = fetch
): Promise<boolean> {
  try {
    const response = await fetchFn(`${baseUrl.replace(/\/$/, '')}/models`, {
      headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
      signal: AbortSignal.timeout(2500)
    });
    return response.ok || response.status === 401;
  } catch {
    return false;
  }
}

/** Walks up looking for the repo's chat.z.ai token extractor script. */
export function findExtractorScript(startDir: string): string | undefined {
  return findRepoScript(startDir, 'extract-zai-web-token.py');
}

/** Walks up looking for the repo's chat.qwen.ai token extractor script. */
export function findQwenExtractorScript(startDir: string): string | undefined {
  return findRepoScript(startDir, 'extract-qwen-web-token.py');
}

export function findChatgptExtractorScript(startDir: string): string | undefined {
  return findRepoScript(startDir, 'extract-chatgpt-web-token.mjs');
}

function findRepoScript(startDir: string, fileName: string): string | undefined {
  let current = startDir;

  while (true) {
    const candidate = join(current, 'scripts', fileName);
    if (existsSync(candidate)) {
      return candidate;
    }

    const parent = dirname(current);
    if (parent === current) {
      return undefined;
    }

    current = parent;
  }
}

/** The packages/cli directory, regardless of running from src or dist. */
export function defaultExtractorSearchDir(): string {
  return dirname(dirname(fileURLToPath(import.meta.url)));
}
