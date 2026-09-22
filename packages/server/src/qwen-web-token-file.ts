import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

/**
 * Fallback credential source for the qwen-web provider: a gitignored
 * `.qwen-web-token.env` at the repo root holding `QWEN_WEB_TOKEN=<session
 * jwt>`, mirroring `.zai-web-token.env` for the zai-web sidecar. Used only
 * when the environment variable itself is unset.
 */
export async function loadQwenWebTokenFile(options: {
  env?: NodeJS.ProcessEnv;
  readFileImpl?: typeof readFile;
  path?: string;
} = {}): Promise<string | undefined> {
  const env = options.env ?? process.env;
  const readFileImpl = options.readFileImpl ?? readFile;
  const path =
    options.path ?? fileURLToPath(new URL('../../../.qwen-web-token.env', import.meta.url));

  if (env.QWEN_WEB_TOKEN) {
    return env.QWEN_WEB_TOKEN;
  }

  try {
    const contents = await readFileImpl(path, 'utf8');
    const match = /^QWEN_WEB_TOKEN=(.+)$/m.exec(contents);
    const token = match?.[1]?.trim();

    if (token) {
      env.QWEN_WEB_TOKEN = token;
      return token;
    }
  } catch {
    // No token file is the normal case for other setups; env wins anyway.
  }

  return undefined;
}
