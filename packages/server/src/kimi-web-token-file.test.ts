import { describe, expect, it, vi } from 'vitest';
import { loadKimiWebTokenFile } from './kimi-web-token-file.js';

describe('loadKimiWebTokenFile', () => {
  it('prefers the environment variable over the file', async () => {
    const readFileImpl = vi.fn();
    const token = await loadKimiWebTokenFile({
      env: { KIMI_WEB_TOKEN: 'env-session' },
      readFileImpl: readFileImpl as unknown as typeof import('node:fs/promises').readFile,
      path: '/tmp/unused-kimi-web-token.env'
    });
    expect(token).toBe('env-session');
    expect(readFileImpl).not.toHaveBeenCalled();
  });

  it('loads the session blob from the token file and exports it', async () => {
    const blob = JSON.stringify({ refreshToken: 'unit-refresh', deviceId: '7000000000000000000' });
    const readFileImpl = vi.fn(async () => `KIMI_WEB_TOKEN=${blob}\n`);
    const env: NodeJS.ProcessEnv = {};
    const token = await loadKimiWebTokenFile({
      env,
      readFileImpl: readFileImpl as unknown as typeof import('node:fs/promises').readFile,
      path: '/tmp/kimi-web-token.env'
    });
    expect(token).toBe(blob);
    expect(env.KIMI_WEB_TOKEN).toBe(blob);
  });

  it('is a no-op when neither env nor file provides a token', async () => {
    const readFileImpl = vi.fn(async () => {
      throw new Error('ENOENT');
    });
    const env: NodeJS.ProcessEnv = {};
    const token = await loadKimiWebTokenFile({
      env,
      readFileImpl: readFileImpl as unknown as typeof import('node:fs/promises').readFile,
      path: '/tmp/missing-kimi-web-token.env'
    });
    expect(token).toBeUndefined();
    expect(env.KIMI_WEB_TOKEN).toBeUndefined();
  });
});
