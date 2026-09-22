import { describe, expect, it, vi } from 'vitest';
import { loadChatgptWebTokenFile } from './chatgpt-web-token-file.js';

describe('loadChatgptWebTokenFile', () => {
  it('prefers an existing environment variable', async () => {
    const env: NodeJS.ProcessEnv = { CHATGPT_WEB_SESSION: 'from-env' };
    const readFileImpl = vi.fn();

    const session = await loadChatgptWebTokenFile({ env, readFileImpl, path: '/nope' });

    expect(session).toBe('from-env');
    expect(readFileImpl).not.toHaveBeenCalled();
  });

  it('loads CHATGPT_WEB_SESSION from the token file into the environment', async () => {
    const env: NodeJS.ProcessEnv = {};
    const blob = JSON.stringify({ sessionToken: 'sess', userAgent: 'agent' });
    const readFileImpl = vi.fn(async () => `# comment\nCHATGPT_WEB_SESSION=${blob}\n`);

    const session = await loadChatgptWebTokenFile({
      env,
      readFileImpl,
      path: '/repo/.chatgpt-web-token.env'
    });

    expect(session).toBe(blob);
    expect(env.CHATGPT_WEB_SESSION).toBe(blob);
  });

  it('returns undefined when there is no file and no env value', async () => {
    const env: NodeJS.ProcessEnv = {};
    const readFileImpl = vi.fn(async () => {
      throw new Error('ENOENT');
    });

    const session = await loadChatgptWebTokenFile({
      env,
      readFileImpl,
      path: '/repo/.chatgpt-web-token.env'
    });

    expect(session).toBeUndefined();
    expect(env.CHATGPT_WEB_SESSION).toBeUndefined();
  });
});
