import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';

describe('CLI environment loading', () => {
  it('loads .env before starting the server', async () => {
    const source = await readFile(new URL('./cli.ts', import.meta.url), 'utf8');

    expect(source).toContain("import { loadEnv } from './env.js';");
    expect(source).toContain('loadEnv();');
  });
});
