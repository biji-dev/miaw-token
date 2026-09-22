import { describe, expect, it, vi } from 'vitest';
import { loadQwenWebTokenFile } from './qwen-web-token-file.js';

describe('loadQwenWebTokenFile', () => {
  it('prefers an existing environment variable', async () => {
    const env: NodeJS.ProcessEnv = { QWEN_WEB_TOKEN: 'from-env' };
    const readFileImpl = vi.fn();

    const token = await loadQwenWebTokenFile({ env, readFileImpl, path: '/nope' });

    expect(token).toBe('from-env');
    expect(readFileImpl).not.toHaveBeenCalled();
  });

  it('loads QWEN_WEB_TOKEN from the token file into the environment', async () => {
    const env: NodeJS.ProcessEnv = {};
    const readFileImpl = vi.fn(async () => '# comment\nQWEN_WEB_TOKEN=eyJfixture.token.value\n');

    const token = await loadQwenWebTokenFile({ env, readFileImpl, path: '/repo/.qwen-web-token.env' });

    expect(token).toBe('eyJfixture.token.value');
    expect(env.QWEN_WEB_TOKEN).toBe('eyJfixture.token.value');
  });

  it('returns undefined when there is no file and no env value', async () => {
    const env: NodeJS.ProcessEnv = {};
    const readFileImpl = vi.fn(async () => {
      throw new Error('ENOENT');
    });

    const token = await loadQwenWebTokenFile({ env, readFileImpl, path: '/repo/.qwen-web-token.env' });

    expect(token).toBeUndefined();
    expect(env.QWEN_WEB_TOKEN).toBeUndefined();
  });
});
