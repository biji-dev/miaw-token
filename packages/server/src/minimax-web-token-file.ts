import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

/**
 * Fallback credential source for the minimax-web provider: a gitignored
 * `.minimax-web-token.env` at the repo root holding
 * `MINIMAX_WEB_TOKEN=<session blob>`, written by npm run auth:minimax-web.
 * Used only when the environment variable itself is unset.
 */
export async function loadMinimaxWebTokenFile(options: {
  env?: NodeJS.ProcessEnv;
  readFileImpl?: typeof readFile;
  path?: string;
} = {}): Promise<string | undefined> {
  const env = options.env ?? process.env;
  const readFileImpl = options.readFileImpl ?? readFile;
  const path =
    options.path ?? fileURLToPath(new URL('../../../.minimax-web-token.env', import.meta.url));

  if (env.MINIMAX_WEB_TOKEN) {
    return env.MINIMAX_WEB_TOKEN;
  }

  try {
    const contents = await readFileImpl(path, 'utf8');
    const match = /^MINIMAX_WEB_TOKEN=(.+)$/m.exec(contents);
    const token = match?.[1]?.trim();

    if (token) {
      env.MINIMAX_WEB_TOKEN = token;
      return token;
    }
  } catch {
    // No token file is the normal case for other setups; env wins anyway.
  }

  return undefined;
}
