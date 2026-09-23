import { describe, expect, it, vi } from 'vitest';
import { loadQwencloudWebTokenFile } from './qwencloud-web-token-file.js';

describe('loadQwencloudWebTokenFile', () => {
  it('prefers an existing environment variable', async () => {
    const env: NodeJS.ProcessEnv = { QWENCLOUD_WEB_SESSION: 'from-env' };
    const readFileImpl = vi.fn();

    const session = await loadQwencloudWebTokenFile({ env, readFileImpl, path: '/nope' });

    expect(session).toBe('from-env');
    expect(readFileImpl).not.toHaveBeenCalled();
  });

  it('loads QWENCLOUD_WEB_SESSION from the token file into the environment', async () => {
    const env: NodeJS.ProcessEnv = {};
    const blob = JSON.stringify({ cookie: 'login_qwencloud_ticket=t', userAgent: 'agent' });
    const readFileImpl = vi.fn(async () => `# comment\nQWENCLOUD_WEB_SESSION=${blob}\n`);

    const session = await loadQwencloudWebTokenFile({
      env,
      readFileImpl,
      path: '/repo/.qwencloud-web-token.env'
    });

    expect(session).toBe(blob);
    expect(env.QWENCLOUD_WEB_SESSION).toBe(blob);
  });

  it('returns undefined when there is no file and no env value', async () => {
    const env: NodeJS.ProcessEnv = {};
    const readFileImpl = vi.fn(async () => {
      throw new Error('ENOENT');
    });

    const session = await loadQwencloudWebTokenFile({
      env,
      readFileImpl,
      path: '/repo/.qwencloud-web-token.env'
    });

    expect(session).toBeUndefined();
    expect(env.QWENCLOUD_WEB_SESSION).toBeUndefined();
  });
});
