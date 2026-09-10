import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join, parse } from 'node:path';
import { config, parse as parseEnv } from 'dotenv';

/** Minimal template written when no .env exists yet; mirrors .env.example. */
export const ENV_TEMPLATE = `PORT=3000
HOST=127.0.0.1
AGGREGATOR_API_KEYS=

# Official provider API keys
OPENAI_API_KEY=
ANTHROPIC_AUTH_TOKEN=
ANTHROPIC_API_KEY=
ZAI_SUBSCRIPTION_API_KEY=

# Subscription providers (enabled after their setup flow runs)
ENABLE_OPENAI_SUBSCRIPTION_PROVIDER=false
ENABLE_CODEX_PROVIDER=false
ENABLE_ZAI_SUBSCRIPTION_PROVIDER=false

# Z.AI web-chat bridge (requires a local GLM-Free-API sidecar)
ENABLE_ZAI_WEB_PROVIDER=false
ZAI_WEB_BASE_URL=http://127.0.0.1:3001/v1
ZAI_WEB_API_KEY=
`;

/** Walks up from startDir to the filesystem root looking for a .env file. */
export function findEnvFile(startDir: string): string | undefined {
  let current = startDir;

  while (true) {
    const candidate = join(current, '.env');
    if (existsSync(candidate)) {
      return candidate;
    }

    const parent = dirname(current);
    if (parent === current || parse(current).root === current) {
      return undefined;
    }

    current = parent;
  }
}

/** Loads the nearest .env into process.env (without overriding set vars). */
export function loadEnv(startDir = process.cwd()): string | undefined {
  const path = findEnvFile(startDir);
  if (path) {
    config({ path, quiet: true });
  }
  return path;
}

/** Returns the parsed key/value pairs of a .env file, or {} when missing. */
export async function readEnvFile(path: string): Promise<Record<string, string>> {
  try {
    return parseEnv(await readFile(path, 'utf8'));
  } catch {
    return {};
  }
}

/**
 * Creates the env file from the template when it does not exist yet.
 * Returns true when a new file was created.
 */
export async function ensureEnvFile(path: string): Promise<boolean> {
  if (existsSync(path)) {
    return false;
  }
  await writeFile(path, ENV_TEMPLATE, { mode: 0o600 });
  return true;
}

/**
 * Updates or appends keys in a .env file while preserving its existing
 * layout: comments, blank lines, ordering, and untouched keys all survive.
 */
export async function updateEnvFile(path: string, updates: Record<string, string>): Promise<void> {
  const original = await readFile(path, 'utf8').catch(() => '');
  const lines = original.split('\n');
  const pending = new Map(Object.entries(updates));

  const updated = lines.map((line) => {
    const match = /^(\s*)(export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
    if (!match) {
      return line;
    }
    const replacement = pending.get(match[3]);
    if (replacement === undefined) {
      return line;
    }
    pending.delete(match[3]);
    return `${match[1]}${match[2] ?? ''}${formatEnvEntry(match[3], replacement)}`;
  });

  let appended = false;
  for (const [key, value] of pending) {
    if (!appended && updated.length && updated[updated.length - 1].trim() !== '') {
      updated.push('');
    }
    updated.push(formatEnvEntry(key, value));
    appended = true;
  }

  let content = updated.join('\n');
  if (original.trim() === '') {
    // Never start a fresh file with stray blank lines.
    content = content.replace(/^(?:\s*\n)+/, '');
  }
  if (!content.endsWith('\n')) {
    content += '\n';
  }

  await writeFile(path, content, { mode: 0o600 });
}

function formatEnvEntry(key: string, value: string): string {
  if (value !== '' && /[\s#"']/.test(value)) {
    return `${key}="${value.replaceAll('"', '\\"')}"`;
  }
  return `${key}=${value}`;
}
