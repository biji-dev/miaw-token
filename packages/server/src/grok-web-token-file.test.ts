import { describe, expect, it } from 'vitest';
import { loadGrokWebTokenFile } from './grok-web-token-file.js';
import { readFile } from 'node:fs/promises';

describe('loadGrokWebTokenFile', () => {
  it('prefers an existing environment variable over the token file', async () => {
    const env: NodeJS.ProcessEnv = { GROK_WEB_SESSION: '{"ssoToken":"env-session"}' };
    const loaded = await loadGrokWebTokenFile({
      env,
      readFileImpl: readFile,
      path: '/nonexistent/miaw-grok-web-token.env'
    });
    expect(loaded).toBe('{"ssoToken":"env-session"}');
  });

  it('loads the session blob from the token file into the environment', async () => {
    const env: NodeJS.ProcessEnv = {};
    const blob = '{"ssoToken":"file-session","userId":"00000000-0000-4000-8000-000000000000"}';
    const loaded = await loadGrokWebTokenFile({
      env,
      readFileImpl: (async () => `GROK_WEB_SESSION=${blob}\n`) as typeof readFile,
      path: '.grok-web-token.env'
    });
    expect(loaded).toBe(blob);
    expect(env.GROK_WEB_SESSION).toBe(blob);
  });

  it('returns undefined when neither exists', async () => {
    const env: NodeJS.ProcessEnv = {};
    const loaded = await loadGrokWebTokenFile({
      env,
      readFileImpl: readFile,
      path: '/nonexistent/miaw-grok-web-token.env'
    });
    expect(loaded).toBeUndefined();
    expect(env.GROK_WEB_SESSION).toBeUndefined();
  });
});
