import { describe, expect, it } from 'vitest';
import { loadMinimaxWebTokenFile } from './minimax-web-token-file.js';

const BLOB = JSON.stringify({
  token: 'header-jwt-unit',
  queryToken: 'query-jwt-unit',
  fingerprint: { user_id: '445281245298540549', device_id: '12345678' },
  capturedAt: '2026-10-05T13:16:54.000Z'
});

function memoryFile(contents: string | null) {
  return async () => {
    if (contents === null) {
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    }
    return contents;
  };
}

describe('loadMinimaxWebTokenFile', () => {
  it('exports the file blob into the environment when the env var is unset', async () => {
    const env: NodeJS.ProcessEnv = {};
    const token = await loadMinimaxWebTokenFile({
      env,
      readFileImpl: memoryFile(`# captured by npm run auth:minimax-web\nMINIMAX_WEB_TOKEN=${BLOB}\n`) as typeof import('node:fs/promises').readFile
    });
    expect(token).toBe(BLOB);
    expect(env.MINIMAX_WEB_TOKEN).toBe(BLOB);
  });

  it('lets a set environment variable win over the file', async () => {
    const env: NodeJS.ProcessEnv = { MINIMAX_WEB_TOKEN: 'env-wins' };
    const token = await loadMinimaxWebTokenFile({
      env,
      readFileImpl: memoryFile(`MINIMAX_WEB_TOKEN=${BLOB}\n`) as typeof import('node:fs/promises').readFile
    });
    expect(token).toBe('env-wins');
  });

  it('returns undefined when no file exists', async () => {
    const env: NodeJS.ProcessEnv = {};
    const token = await loadMinimaxWebTokenFile({
      env,
      readFileImpl: memoryFile(null) as typeof import('node:fs/promises').readFile
    });
    expect(token).toBeUndefined();
    expect(env.MINIMAX_WEB_TOKEN).toBeUndefined();
  });
});
