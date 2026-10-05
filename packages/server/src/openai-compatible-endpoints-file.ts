import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, parse, resolve } from 'node:path';
import {
  OPENAI_COMPATIBLE_DEFAULT_ENDPOINTS_FILE,
  OPENAI_COMPATIBLE_ENDPOINTS_FILE_ENV,
  parseOpenAICompatibleEndpointsFile,
  type OpenAICompatibleEndpointConfig
} from '@miaw-token/core';

/**
 * Finds .miaw/openai-compatible.json by walking up from `startDir`, the
 * same discovery rule as the .env loader — `npm run dev` executes the
 * server with cwd=packages/server while the config belongs next to the
 * repo-root .env.
 */
function findDefaultEndpointsFile(startDir: string): string | undefined {
  let current = startDir;

  while (true) {
    const candidate = join(current, OPENAI_COMPATIBLE_DEFAULT_ENDPOINTS_FILE);
    if (existsSync(candidate)) {
      return candidate;
    }

    const parent = dirname(current);
    if (parent === current || parse(current).root === current) {
      return undefined;
    }

    current = parent;
  }
}

/**
 * Reads the multi-endpoint config file (default .miaw/openai-compatible.json,
 * discovered by walking up from the working directory; OPENAI_COMPATIBLE_
 * ENDPOINTS_FILE overrides, absolute or cwd-relative). An absent default
 * file simply means "no endpoints configured"; an explicitly-configured
 * file that is missing or malformed fails startup loudly instead of
 * silently dropping endpoints.
 */
export function readOpenAICompatibleEndpointsFile(
  env: NodeJS.ProcessEnv = process.env,
  deps: { readFileSync?: (path: string) => string; cwd?: () => string } = {}
): OpenAICompatibleEndpointConfig[] {
  const overridePath = env[OPENAI_COMPATIBLE_ENDPOINTS_FILE_ENV];
  const cwd = (deps.cwd ?? process.cwd)();
  const discoveredPath = overridePath
    ? isAbsolute(overridePath)
      ? overridePath
      : resolve(cwd, overridePath)
    : findDefaultEndpointsFile(cwd);
  const readFile = deps.readFileSync ?? ((path: string) => readFileSync(path, 'utf8'));

  if (!discoveredPath) {
    if (overridePath) {
      throw new Error(
        `openai-compatible endpoints file not found at ${discoveredPath} (${OPENAI_COMPATIBLE_ENDPOINTS_FILE_ENV}).`
      );
    }
    return [];
  }

  let raw: string;
  try {
    raw = readFile(discoveredPath);
  } catch {
    if (overridePath) {
      throw new Error(
        `openai-compatible endpoints file not readable at ${discoveredPath} (${OPENAI_COMPATIBLE_ENDPOINTS_FILE_ENV}).`
      );
    }
    return [];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Failed to parse openai-compatible endpoints file ${discoveredPath}: ${(error as Error).message}`);
  }

  try {
    return parseOpenAICompatibleEndpointsFile(parsed);
  } catch (error) {
    throw new Error(`${(error as Error).message} (in ${discoveredPath})`);
  }
}
