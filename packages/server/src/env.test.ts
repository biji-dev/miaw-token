import { mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { findEnvFile } from './env.js';

describe('env loading', () => {
  it('finds a parent .env when started inside a workspace package', async () => {
    const root = join(tmpdir(), `miaw-token-env-${crypto.randomUUID()}`);
    const packageDir = join(root, 'packages', 'server');

    await mkdir(packageDir, { recursive: true });
    await writeFile(join(root, '.env'), 'AGGREGATOR_API_KEYS=dev-local-key\n');

    try {
      expect(findEnvFile(packageDir)).toBe(join(root, '.env'));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
