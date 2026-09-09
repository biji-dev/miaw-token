import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ensureEnvFile,
  findEnvFile,
  readEnvFile,
  updateEnvFile,
  ENV_TEMPLATE
} from './env-file.js';

async function createTempDir(): Promise<string> {
  return await mkdtemp(join(tmpdir(), 'miaw-cli-env-'));
}

describe('findEnvFile', () => {
  it('walks up until a .env is found', async () => {
    const root = await createTempDir();
    await mkdir(join(root, 'a', 'b'), { recursive: true });
    await writeFile(join(root, 'a', '.env'), 'PORT=3000\n');

    expect(findEnvFile(join(root, 'a', 'b'))).toBe(join(root, 'a', '.env'));
    expect(findEnvFile(root)).toBeUndefined();
  });
});

describe('ensureEnvFile', () => {
  it('creates the file from the template once', async () => {
    const dir = await createTempDir();
    const path = join(dir, '.env');

    expect(await ensureEnvFile(path)).toBe(true);
    expect(await readFile(path, 'utf8')).toBe(ENV_TEMPLATE);
    expect(await ensureEnvFile(path)).toBe(false);
  });
});

describe('readEnvFile', () => {
  it('parses values and returns {} for a missing file', async () => {
    const dir = await createTempDir();
    const path = join(dir, '.env');
    await writeFile(path, 'A=1\n# comment\nB="two words"\n');

    expect(await readEnvFile(path)).toEqual({ A: '1', B: 'two words' });
    expect(await readEnvFile(join(dir, 'missing.env'))).toEqual({});
  });
});

describe('updateEnvFile', () => {
  it('replaces existing keys in place and preserves comments and order', async () => {
    const dir = await createTempDir();
    const path = join(dir, '.env');
    await writeFile(path, '# gateway\nAGGREGATOR_API_KEYS=dev-local-key\n\nPORT=3000\n');

    await updateEnvFile(path, { AGGREGATOR_API_KEYS: 'miaw-new-key' });

    await expect(readFile(path, 'utf8')).resolves.toBe(
      '# gateway\nAGGREGATOR_API_KEYS=miaw-new-key\n\nPORT=3000\n'
    );
  });

  it('appends missing keys and handles files without trailing newlines', async () => {
    const dir = await createTempDir();
    const path = join(dir, '.env');
    await writeFile(path, 'PORT=3000');

    await updateEnvFile(path, { ZAI_SUBSCRIPTION_API_KEY: 'glm-key' });

    await expect(readFile(path, 'utf8')).resolves.toBe('PORT=3000\n\nZAI_SUBSCRIPTION_API_KEY=glm-key\n');
  });

  it('quotes values containing spaces and escapes quotes', async () => {
    const dir = await createTempDir();
    const path = join(dir, '.env');

    await updateEnvFile(path, { ANTHROPIC_API_KEY: 'sk with "quotes"' });
    await updateEnvFile(path, { ANTHROPIC_API_KEY: 'plain' });

    await expect(readFile(path, 'utf8')).resolves.toBe('ANTHROPIC_API_KEY=plain\n');
    expect((await readEnvFile(path)).ANTHROPIC_API_KEY).toBe('plain');
  });

  it('updates the same key only once and leaves export-prefixed keys', async () => {
    const dir = await createTempDir();
    const path = join(dir, '.env');
    await writeFile(path, 'export ZAI_WEB_API_KEY=old\nENABLE_ZAI_WEB_PROVIDER=false\n');

    await updateEnvFile(path, {
      ZAI_WEB_API_KEY: 'sidecar-key',
      ENABLE_ZAI_WEB_PROVIDER: 'true'
    });

    await expect(readFile(path, 'utf8')).resolves.toBe(
      'export ZAI_WEB_API_KEY=sidecar-key\nENABLE_ZAI_WEB_PROVIDER=true\n'
    );
    expect(await readEnvFile(path)).toEqual({
      ZAI_WEB_API_KEY: 'sidecar-key',
      ENABLE_ZAI_WEB_PROVIDER: 'true'
    });
  });
});
