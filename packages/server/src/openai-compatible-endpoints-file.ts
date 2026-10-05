import { readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import {
  OPENAI_COMPATIBLE_DEFAULT_ENDPOINTS_FILE,
  OPENAI_COMPATIBLE_ENDPOINTS_FILE_ENV,
  parseOpenAICompatibleEndpointsFile,
  type OpenAICompatibleEndpointConfig
} from '@miaw-token/core';

/**
 * Reads the multi-endpoint config file (default .miaw/openai-compatible.json
 * next to the gateway working directory; OPENAI_COMPATIBLE_ENDPOINTS_FILE
 * overrides, absolute or relative). An absent default file simply means "no
 * endpoints configured"; an explicitly-configured file that is missing or
 * malformed fails startup loudly instead of silently dropping endpoints.
 */
export function readOpenAICompatibleEndpointsFile(
  env: NodeJS.ProcessEnv = process.env,
  deps: { readFileSync?: (path: string) => string; cwd?: () => string } = {}
): OpenAICompatibleEndpointConfig[] {
  const overridePath = env[OPENAI_COMPATIBLE_ENDPOINTS_FILE_ENV];
  const configuredPath = overridePath ?? OPENAI_COMPATIBLE_DEFAULT_ENDPOINTS_FILE;
  const absolutePath = isAbsolute(configuredPath)
    ? configuredPath
    : resolve((deps.cwd ?? process.cwd)(), configuredPath);
  const readFile = deps.readFileSync ?? ((path: string) => readFileSync(path, 'utf8'));

  let raw: string;
  try {
    raw = readFile(absolutePath);
  } catch {
    if (overridePath) {
      throw new Error(
        `openai-compatible endpoints file not found at ${absolutePath} (${OPENAI_COMPATIBLE_ENDPOINTS_FILE_ENV}).`
      );
    }
    return [];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Failed to parse openai-compatible endpoints file ${absolutePath}: ${(error as Error).message}`);
  }

  try {
    return parseOpenAICompatibleEndpointsFile(parsed);
  } catch (error) {
    throw new Error(`${(error as Error).message} (in ${absolutePath})`);
  }
}
