import { existsSync } from 'node:fs';
import { dirname, join, parse } from 'node:path';
import { config } from 'dotenv';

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

export function loadEnv(startDir = process.cwd()): string | undefined {
  const path = findEnvFile(startDir);

  if (path) {
    config({ path, quiet: true });
  }

  return path;
}
