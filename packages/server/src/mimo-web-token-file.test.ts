import { describe, expect, it } from 'vitest';
import { loadMimoWebTokenFile } from './mimo-web-token-file.js';

const BLOB = JSON.stringify({
  cookies: { xiaomichatbot_serviceToken: 'tok', userId: '1', xiaomichatbot_ph: '"ph=="' },
  passportCookies: { passToken: 'pptok' },
  capturedAt: '2026-10-04T11:38:39.282Z'
});

function memoryFile(contents: string | null) {
  return async () => {
    if (contents === null) {
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    }
    return contents;
  };
}

describe('loadMimoWebTokenFile', () => {
  it('exports the file blob into the environment when the env var is unset', async () => {
    const env: NodeJS.ProcessEnv = {};
    const token = await loadMimoWebTokenFile({
      env,
      readFileImpl: memoryFile(`# captured by npm run auth:mimo-web\nMIMO_WEB_TOKEN=${BLOB}\n`) as typeof import('node:fs/promises').readFile
    });
    expect(token).toBe(BLOB);
    expect(env.MIMO_WEB_TOKEN).toBe(BLOB);
  });

  it('lets a set environment variable win over the file', async () => {
    const env: NodeJS.ProcessEnv = { MIMO_WEB_TOKEN: 'env-wins' };
    const token = await loadMimoWebTokenFile({
      env,
      readFileImpl: memoryFile(`MIMO_WEB_TOKEN=${BLOB}\n`) as typeof import('node:fs/promises').readFile
    });
    expect(token).toBe('env-wins');
  });

  it('returns undefined when no file exists', async () => {
    const env: NodeJS.ProcessEnv = {};
    const token = await loadMimoWebTokenFile({
      env,
      readFileImpl: memoryFile(null) as typeof import('node:fs/promises').readFile
    });
    expect(token).toBeUndefined();
    expect(env.MIMO_WEB_TOKEN).toBeUndefined();
  });
});
