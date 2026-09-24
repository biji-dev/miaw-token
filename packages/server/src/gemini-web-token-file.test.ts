import { describe, expect, it, vi } from 'vitest';
import { loadGeminiWebTokenFile } from './gemini-web-token-file.js';

describe('loadGeminiWebTokenFile', () => {
  it('prefers an existing environment variable', async () => {
    const env: NodeJS.ProcessEnv = { GEMINI_WEB_SESSION: 'from-env' };
    const readFileImpl = vi.fn();

    const session = await loadGeminiWebTokenFile({ env, readFileImpl, path: '/nope' });

    expect(session).toBe('from-env');
    expect(readFileImpl).not.toHaveBeenCalled();
  });

  it('loads GEMINI_WEB_SESSION from the token file into the environment', async () => {
    const env: NodeJS.ProcessEnv = {};
    const blob = JSON.stringify({ cookie: '__Secure-1PSID=x', userAgent: 'agent' });
    const readFileImpl = vi.fn(async () => `# comment\nGEMINI_WEB_SESSION=${blob}\n`);

    const session = await loadGeminiWebTokenFile({
      env,
      readFileImpl,
      path: '/repo/.gemini-web-token.env'
    });

    expect(session).toBe(blob);
    expect(env.GEMINI_WEB_SESSION).toBe(blob);
  });

  it('returns undefined when there is no file and no env value', async () => {
    const env: NodeJS.ProcessEnv = {};
    const readFileImpl = vi.fn(async () => {
      throw new Error('ENOENT');
    });

    const session = await loadGeminiWebTokenFile({
      env,
      readFileImpl,
      path: '/repo/.gemini-web-token.env'
    });

    expect(session).toBeUndefined();
    expect(env.GEMINI_WEB_SESSION).toBeUndefined();
  });
});
