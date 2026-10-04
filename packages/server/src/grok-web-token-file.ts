import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

/**
 * Fallback credential source for the grok-web provider: a gitignored
 * `.grok-web-token.env` at the repo root holding
 * `GROK_WEB_SESSION=<session json>`, written by npm run auth:grok-web.
 * Used only when the environment variable itself is unset.
 */
export async function loadGrokWebTokenFile(options: {
  env?: NodeJS.ProcessEnv;
  readFileImpl?: typeof readFile;
  path?: string;
} = {}): Promise<string | undefined> {
  const env = options.env ?? process.env;
  const readFileImpl = options.readFileImpl ?? readFile;
  const path =
    options.path ?? fileURLToPath(new URL('../../../.grok-web-token.env', import.meta.url));

  if (env.GROK_WEB_SESSION) {
    return env.GROK_WEB_SESSION;
  }

  try {
    const contents = await readFileImpl(path, 'utf8');
    const match = /^GROK_WEB_SESSION=(.+)$/m.exec(contents);
    const session = match?.[1]?.trim();

    if (session) {
      env.GROK_WEB_SESSION = session;
      return session;
    }
  } catch {
    // No token file is the normal case for other setups; env wins anyway.
  }

  return undefined;
}
