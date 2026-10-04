import { describe, expect, it, vi } from 'vitest';
import { loadDeepseekWebTokenFile } from './deepseek-web-token-file.js';

describe('loadDeepseekWebTokenFile', () => {
  it('prefers an existing environment variable', async () => {
    const env: NodeJS.ProcessEnv = { DEEPSEEK_WEB_TOKEN: 'from-env' };
    const readFileImpl = vi.fn();

    const token = await loadDeepseekWebTokenFile({ env, readFileImpl, path: '/nope' });

    expect(token).toBe('from-env');
    expect(readFileImpl).not.toHaveBeenCalled();
  });

  it('loads DEEPSEEK_WEB_TOKEN from the token file into the environment', async () => {
    const env: NodeJS.ProcessEnv = {};
    const readFileImpl = vi.fn(async () => '# written by npm run auth:deepseek-web\nDEEPSEEK_WEB_TOKEN=fixture-user-token\n');

    const token = await loadDeepseekWebTokenFile({ env, readFileImpl, path: '/repo/.deepseek-web-token.env' });

    expect(token).toBe('fixture-user-token');
    expect(env.DEEPSEEK_WEB_TOKEN).toBe('fixture-user-token');
  });

  it('returns undefined when there is no file and no env value', async () => {
    const env: NodeJS.ProcessEnv = {};
    const readFileImpl = vi.fn(async () => {
      throw new Error('ENOENT');
    });

    const token = await loadDeepseekWebTokenFile({ env, readFileImpl, path: '/repo/.deepseek-web-token.env' });

    expect(token).toBeUndefined();
    expect(env.DEEPSEEK_WEB_TOKEN).toBeUndefined();
  });
});
