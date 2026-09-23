import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

/**
 * Fallback credential source for the qwencloud-web provider: a gitignored
 * `.qwencloud-web-token.env` at the repo root holding
 * `QWENCLOUD_WEB_SESSION=<session json>`, mirroring `.chatgpt-web-token.env`.
 * Used only when the environment variable itself is unset.
 */
export async function loadQwencloudWebTokenFile(options: {
  env?: NodeJS.ProcessEnv;
  readFileImpl?: typeof readFile;
  path?: string;
} = {}): Promise<string | undefined> {
  const env = options.env ?? process.env;
  const readFileImpl = options.readFileImpl ?? readFile;
  const path =
    options.path ?? fileURLToPath(new URL('../../../.qwencloud-web-token.env', import.meta.url));

  if (env.QWENCLOUD_WEB_SESSION) {
    return env.QWENCLOUD_WEB_SESSION;
  }

  try {
    const contents = await readFileImpl(path, 'utf8');
    const match = /^QWENCLOUD_WEB_SESSION=(.+)$/m.exec(contents);
    const session = match?.[1]?.trim();

    if (session) {
      env.QWENCLOUD_WEB_SESSION = session;
      return session;
    }
  } catch {
    // No token file is the normal case for other setups; env wins anyway.
  }

  return undefined;
}
