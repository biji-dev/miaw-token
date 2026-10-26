import { homedir } from 'node:os';
import {
  createDefaultClaudeCodeCredentialSource,
  resolveClaudeOAuthCredentialsPath,
  resolveOpenAISubscriptionCredentialsPath,
  FileClaudeOAuthCredentialSource,
  FileOpenAISubscriptionCredentialSource,
  ZAI_WEB_DEFAULT_BASE_URL,
  type ClaudeCodeCredentialSource,
  type OpenAISubscriptionCredentialSource
} from '@miaw-token/core';
import { maskCredentialValue } from '@miaw-token/ai';
import { detectCommand, findExtractorScript, probeSidecar } from './tools.js';

type EnvLike = Record<string, string | undefined>;

/** Reads QWEN_WEB_TOKEN from the .qwen-web-token.env sitting next to .env, if any. */
async function readQwenTokenFile(envFilePath?: string): Promise<{ token: string } | undefined> {
  if (!envFilePath) {
    return undefined;
  }

  try {
    const { readFile } = await import('node:fs/promises');
    const { dirname, join } = await import('node:path');
    const contents = await readFile(join(dirname(envFilePath), '.qwen-web-token.env'), 'utf8');
    const token = /^QWEN_WEB_TOKEN=(.+)$/m.exec(contents)?.[1]?.trim();
    return token ? { token } : undefined;
  } catch {
    return undefined;
  }
}

/** Reads CHATGPT_WEB_SESSION from the .chatgpt-web-token.env sitting next to .env, if any. */
async function readChatgptTokenFile(envFilePath?: string): Promise<{ session: string } | undefined> {
  if (!envFilePath) {
    return undefined;
  }

  try {
    const { readFile } = await import('node:fs/promises');
    const { dirname, join } = await import('node:path');
    const contents = await readFile(join(dirname(envFilePath), '.chatgpt-web-token.env'), 'utf8');
    const session = /^CHATGPT_WEB_SESSION=(.+)$/m.exec(contents)?.[1]?.trim();
    return session ? { session } : undefined;
  } catch {
    return undefined;
  }
}

/** Reads GEMINI_WEB_SESSION from the .gemini-web-token.env sitting next to .env, if any. */
async function readGeminiTokenFile(envFilePath?: string): Promise<{ session: string } | undefined> {
  if (!envFilePath) {
    return undefined;
  }

  try {
    const { readFile } = await import('node:fs/promises');
    const { dirname, join } = await import('node:path');
    const contents = await readFile(join(dirname(envFilePath), '.gemini-web-token.env'), 'utf8');
    const session = /^GEMINI_WEB_SESSION=(.+)$/m.exec(contents)?.[1]?.trim();
    return session ? { session } : undefined;
  } catch {
    return undefined;
  }
}

/** Reads QWENCLOUD_WEB_SESSION from the .qwencloud-web-token.env sitting next to .env, if any. */
async function readQwencloudTokenFile(envFilePath?: string): Promise<{ session: string } | undefined> {
  if (!envFilePath) {
    return undefined;
  }

  try {
    const { readFile } = await import('node:fs/promises');
    const { dirname, join } = await import('node:path');
    const contents = await readFile(join(dirname(envFilePath), '.qwencloud-web-token.env'), 'utf8');
    const session = /^QWENCLOUD_WEB_SESSION=(.+)$/m.exec(contents)?.[1]?.trim();
    return session ? { session } : undefined;
  } catch {
    return undefined;
  }
}

/** Reads DEEPSEEK_WEB_TOKEN from the .deepseek-web-token.env sitting next to .env, if any. */
async function readDeepseekTokenFile(envFilePath?: string): Promise<{ token: string } | undefined> {
  if (!envFilePath) {
    return undefined;
  }

  try {
    const { readFile } = await import('node:fs/promises');
    const { dirname, join } = await import('node:path');
    const contents = await readFile(join(dirname(envFilePath), '.deepseek-web-token.env'), 'utf8');
    const token = /^DEEPSEEK_WEB_TOKEN=(.+)$/m.exec(contents)?.[1]?.trim();
    return token ? { token } : undefined;
  } catch {
    return undefined;
  }
}

/** Reads GROK_WEB_SESSION from the .grok-web-token.env sitting next to .env, if any. */
async function readGrokTokenFile(envFilePath?: string): Promise<{ session: string } | undefined> {
  if (!envFilePath) {
    return undefined;
  }

  try {
    const { readFile } = await import('node:fs/promises');
    const { dirname, join } = await import('node:path');
    const contents = await readFile(join(dirname(envFilePath), '.grok-web-token.env'), 'utf8');
    const session = /^GROK_WEB_SESSION=(.+)$/m.exec(contents)?.[1]?.trim();
    return session ? { session } : undefined;
  } catch {
    return undefined;
  }
}

/** Reads KIMI_WEB_TOKEN from the .kimi-web-token.env sitting next to .env, if any. */
async function readKimiTokenFile(envFilePath?: string): Promise<{ token: string } | undefined> {
  if (!envFilePath) {
    return undefined;
  }

  try {
    const { readFile } = await import('node:fs/promises');
    const { dirname, join } = await import('node:path');
    const contents = await readFile(join(dirname(envFilePath), '.kimi-web-token.env'), 'utf8');
    const token = /^KIMI_WEB_TOKEN=(.+)$/m.exec(contents)?.[1]?.trim();
    return token ? { token } : undefined;
  } catch {
    return undefined;
  }
}

/** Reads MIMO_WEB_TOKEN from the .mimo-web-token.env sitting next to .env, if any. */
async function readMimoTokenFile(envFilePath?: string): Promise<{ token: string } | undefined> {
  if (!envFilePath) {
    return undefined;
  }

  try {
    const { readFile } = await import('node:fs/promises');
    const { dirname, join } = await import('node:path');
    const contents = await readFile(join(dirname(envFilePath), '.mimo-web-token.env'), 'utf8');
    const token = /^MIMO_WEB_TOKEN=(.+)$/m.exec(contents)?.[1]?.trim();
    return token ? { token } : undefined;
  } catch {
    return undefined;
  }
}

/** Reads MINIMAX_WEB_TOKEN from the .minimax-web-token.env sitting next to .env, if any. */
async function readMinimaxTokenFile(envFilePath?: string): Promise<{ token: string } | undefined> {
  if (!envFilePath) {
    return undefined;
  }

  try {
    const { readFile } = await import('node:fs/promises');
    const { dirname, join } = await import('node:path');
    const contents = await readFile(join(dirname(envFilePath), '.minimax-web-token.env'), 'utf8');
    const token = /^MINIMAX_WEB_TOKEN=(.+)$/m.exec(contents)?.[1]?.trim();
    return token ? { token } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Reads configured openai-compatible endpoint names from the
 * .miaw/openai-compatible.json sitting next to .env, if any. Best-effort:
 * malformed files surface as none (the gateway reports the loud error).
 */
async function readOpenAICompatibleEndpoints(
  envFilePath?: string,
  env: EnvLike = process.env
): Promise<string[]> {
  try {
    const { readFile } = await import('node:fs/promises');
    const { dirname, isAbsolute, join, resolve } = await import('node:path');
    const override = env.OPENAI_COMPATIBLE_ENDPOINTS_FILE;
    const path = override
      ? isAbsolute(override)
        ? override
        : resolve(process.cwd(), override)
      : envFilePath
        ? join(dirname(envFilePath), '.miaw', 'openai-compatible.json')
        : undefined;
    if (!path) {
      return [];
    }
    const { parseOpenAICompatibleEndpointsFile } = await import('@miaw-token/core');
    return parseOpenAICompatibleEndpointsFile(JSON.parse(await readFile(path, 'utf8'))).map(
      (entry) => entry.name
    );
  } catch {
    return [];
  }
}

/** Session-blob hint: capture metadata (capture date, fingerprint presence), never the JWTs. */
function maskMinimaxWebHint(token: string | undefined): string | undefined {
  if (!token) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(token) as {
      capturedAt?: string;
      fingerprint?: Record<string, unknown>;
    };
    const bits = [
      parsed.capturedAt ? `captured ${parsed.capturedAt.slice(0, 10)}` : undefined,
      parsed.fingerprint?.user_id ? 'fingerprint on file' : 'no fingerprint (bootstrap mode)'
    ].filter(Boolean);
    if (bits.length > 0) {
      return bits.join(', ');
    }
  } catch {
    // Bare pastes fall through to the generic mask.
  }
  return maskCredentialValue(token);
}

/** Session-blob hint: capture metadata (capture date, passport presence), never the cookies. */
function maskMimoHint(token: string | undefined): string | undefined {
  if (!token) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(token) as {
      capturedAt?: string;
      passportCookies?: Record<string, unknown>;
    };
    const bits = [
      parsed.capturedAt ? `captured ${parsed.capturedAt.slice(0, 10)}` : undefined,
      parsed.passportCookies?.passToken ? 'passport on file' : 'no passport (no auto-mint)'
    ].filter(Boolean);
    if (bits.length > 0) {
      return bits.join(', ');
    }
  } catch {
    // Bare pastes fall through to the generic mask.
  }
  return maskCredentialValue(token);
}

/** Session-blob hint: capture metadata (capture date, device id shape), never the tokens. */
function maskKimiHint(token: string | undefined): string | undefined {
  if (!token) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(token) as { capturedAt?: string; deviceId?: string };
    const bits = [
      parsed.capturedAt ? `captured ${parsed.capturedAt.slice(0, 10)}` : undefined,
      parsed.deviceId ? `device ${parsed.deviceId.slice(0, 3)}…` : undefined
    ].filter(Boolean);
    if (bits.length > 0) {
      return bits.join(', ');
    }
  } catch {
    // Bare token pastes fall through to the generic mask.
  }
  return maskCredentialValue(token);
}

/** Session-blob hint: capture metadata (Chrome version, capture date), not the sso token. */
function maskGrokHint(session: string | undefined): string | undefined {
  if (!session) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(session) as { userAgent?: string; capturedAt?: string };
    const bits = [
      /Chrome\/(\d+)/.exec(parsed.userAgent ?? '')?.[1]
        ? `Chrome ${/Chrome\/(\d+)/.exec(parsed.userAgent!)?.[1]}`
        : undefined,
      parsed.capturedAt ? `captured ${parsed.capturedAt.slice(0, 10)}` : undefined
    ].filter(Boolean);
    if (bits.length > 0) {
      return bits.join(', ');
    }
  } catch {
    // Bare cookie values fall through to the generic mask.
  }
  return maskCredentialValue(session);
}

function maskChatgptHint(session: string | undefined): string | undefined {
  if (!session) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(session) as { email?: string; userAgent?: string };
    const bits = [
      parsed.email,
      /Chrome\/(\d+)/.exec(parsed.userAgent ?? '')?.[1]
        ? `Chrome ${/Chrome\/(\d+)/.exec(parsed.userAgent!)?.[1]}`
        : undefined
    ].filter(Boolean);
    if (bits.length > 0) {
      return bits.join(', ');
    }
  } catch {
    // Bare cookie values fall through to the generic mask.
  }
  return maskCredentialValue(session);
}

function maskQwenHint(token: string | undefined): string | undefined {
  return token ? maskCredentialValue(token) : undefined;
}

function maskQwencloudHint(session: string | undefined): string | undefined {
  if (!session) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(session) as { email?: string; userAgent?: string };
    const bits = [
      parsed.email,
      /Chrome\/(\d+)/.exec(parsed.userAgent ?? '')?.[1]
        ? `Chrome ${/Chrome\/(\d+)/.exec(parsed.userAgent!)?.[1]}`
        : undefined
    ].filter(Boolean);
    if (bits.length > 0) {
      return bits.join(', ');
    }
  } catch {
    // Bare cookie values fall through to the generic mask.
  }
  return maskCredentialValue(session);
}

export interface ProviderStatus {
  id: string;
  displayName: string;
  configured: boolean;
  enabled: boolean;
  /** Human-readable credential location, e.g. "env ANTHROPIC_AUTH_TOKEN". */
  source?: string;
  /** Masked credential or expiry detail; never the full value. */
  hint?: string;
}

export interface AnthropicCredentialStatus {
  configured: boolean;
  type?: 'oauth' | 'api-key';
  source?: string;
  masked?: string;
  expiresAt?: number;
}

export interface StatusReport {
  envFilePath?: string;
  gateway: {
    host: string;
    port: string;
    apiKeyConfigured: boolean;
    apiKeyHint?: string;
  };
  providers: ProviderStatus[];
  tools: {
    claudeCodeInstalled: boolean;
    codexInstalled: boolean;
    python3Installed: boolean;
    extractorScriptPath?: string;
  };
  zaiWeb: {
    baseUrl: string;
    sidecarReachable?: boolean;
  };
}

export interface StatusOptions {
  env?: EnvLike;
  envFilePath?: string;
  claudeCodeSource?: ClaudeCodeCredentialSource;
  claudeOAuthSource?: ClaudeCodeCredentialSource;
  openAISubscriptionSource?: OpenAISubscriptionCredentialSource;
  now?: () => number;
  platform?: NodeJS.Platform;
  homeDir?: string;
  /** Probe the GLM-Free-API sidecar; defaults to true. */
  checkSidecar?: boolean;
  /** Detect installed CLI tools; defaults to true. Pass a stub for tests. */
  detect?: (command: string) => Promise<boolean>;
  fetch?: typeof fetch;
  extractorSearchDir?: string;
}

export async function collectStatus(options: StatusOptions = {}): Promise<StatusReport> {
  const env = options.env ?? process.env;
  const now = options.now ?? Date.now;
  const homeDir = options.homeDir ?? homedir();
  const claudeCodeSource =
    options.claudeCodeSource ??
    createDefaultClaudeCodeCredentialSource({ platform: options.platform ?? process.platform, homeDir });
  const claudeOAuthSource =
    options.claudeOAuthSource ??
    new FileClaudeOAuthCredentialSource(resolveClaudeOAuthCredentialsPath(env, homeDir));
  const openAISubscriptionSource =
    options.openAISubscriptionSource ??
    new FileOpenAISubscriptionCredentialSource(resolveOpenAISubscriptionCredentialsPath(env, homeDir));
  const detect = options.detect ?? ((command: string) => detectCommand(command));
  const fetch = options.fetch ?? globalThis.fetch;

  const anthropic = await checkAnthropic({ env, claudeCodeSource, claudeOAuthSource, now });
  const subscription = await openAISubscriptionSource.read().catch(() => undefined);
  const zaiWebBase = env.ZAI_WEB_BASE_URL ?? ZAI_WEB_DEFAULT_BASE_URL;
  // The qwen-web token file lives next to .env, like .zai-web-token.env.
  const qwenTokenFile = await readQwenTokenFile(options.envFilePath);
  // So does the chatgpt-web session file.
  const chatgptTokenFile = await readChatgptTokenFile(options.envFilePath);
  const geminiTokenFile = await readGeminiTokenFile(options.envFilePath);
  const qwencloudTokenFile = await readQwencloudTokenFile(options.envFilePath);
  const deepseekTokenFile = await readDeepseekTokenFile(options.envFilePath);
  const grokTokenFile = await readGrokTokenFile(options.envFilePath);
  const kimiTokenFile = await readKimiTokenFile(options.envFilePath);
  const mimoTokenFile = await readMimoTokenFile(options.envFilePath);
  const minimaxTokenFile = await readMinimaxTokenFile(options.envFilePath);
  const compatEndpoints = await readOpenAICompatibleEndpoints(options.envFilePath, env);
  // Optional providers default to enabled (opt out with "false"), matching
  // the gateway's readServerOptionsFromEnv.
  const codexEnabled = env.ENABLE_CODEX_PROVIDER !== 'false';

  const providers: ProviderStatus[] = [
    {
      id: 'openai',
      displayName: 'OpenAI API',
      configured: Boolean(env.OPENAI_API_KEY),
      enabled: true,
      source: env.OPENAI_API_KEY ? 'env OPENAI_API_KEY' : undefined,
      hint: env.OPENAI_API_KEY ? maskCredentialValue(env.OPENAI_API_KEY) : undefined
    },
    {
      id: 'anthropic',
      displayName: 'Anthropic (Claude)',
      configured: anthropic.configured,
      enabled: true,
      source: anthropic.source,
      hint: [anthropic.masked, describeExpiry(anthropic.expiresAt, now)]
        .filter(Boolean)
        .join(', ') || undefined
    },
    {
      id: 'openai-subscription',
      displayName: 'ChatGPT Subscription',
      configured: Boolean(subscription?.accessToken),
      enabled: env.ENABLE_OPENAI_SUBSCRIPTION_PROVIDER !== 'false',
      source: subscription?.accessToken ? 'miaw-token store (~/.miaw-token/openai-subscription.json)' : undefined,
      hint: subscription?.accessToken
        ? [subscription.email, describeExpiry(subscription.expiresAtMs, now)].filter(Boolean).join(', ')
        : undefined
    },
    {
      id: 'codex',
      displayName: 'Codex CLI',
      configured: codexEnabled,
      enabled: codexEnabled,
      source: 'authentication owned by `codex login`',
      hint: codexEnabled ? 'enabled in .env' : 'not enabled'
    },
    {
      id: 'zai-subscription',
      displayName: 'Z.AI GLM Coding Plan',
      configured: Boolean(env.ZAI_SUBSCRIPTION_API_KEY),
      enabled: env.ENABLE_ZAI_SUBSCRIPTION_PROVIDER !== 'false',
      source: env.ZAI_SUBSCRIPTION_API_KEY ? 'env ZAI_SUBSCRIPTION_API_KEY' : undefined,
      hint: env.ZAI_SUBSCRIPTION_API_KEY ? maskCredentialValue(env.ZAI_SUBSCRIPTION_API_KEY) : undefined
    },
    {
      id: 'zai-api',
      displayName: 'Z.AI PAYG API (image generation)',
      configured: Boolean(env.ZAI_API_KEY),
      enabled: env.ENABLE_ZAI_PROVIDER !== 'false',
      source: env.ZAI_API_KEY ? 'env ZAI_API_KEY' : undefined,
      hint: env.ZAI_API_KEY ? maskCredentialValue(env.ZAI_API_KEY) : undefined
    },
    {
      id: 'zai-web',
      displayName: 'Z.AI Web Chat (sidecar)',
      configured: Boolean(env.ZAI_WEB_API_KEY),
      enabled: env.ENABLE_ZAI_WEB_PROVIDER !== 'false',
      source: env.ZAI_WEB_API_KEY ? 'env ZAI_WEB_API_KEY (sidecar key)' : undefined,
      hint: env.ZAI_WEB_API_KEY ? maskCredentialValue(env.ZAI_WEB_API_KEY) : undefined
    },
    {
      id: 'qwen-web',
      displayName: 'Qwen Web Chat (native bridge)',
      configured: Boolean(env.QWEN_WEB_TOKEN || qwenTokenFile?.token),
      enabled: env.ENABLE_QWEN_WEB_PROVIDER !== 'false',
      source: env.QWEN_WEB_TOKEN
        ? 'env QWEN_WEB_TOKEN'
        : qwenTokenFile?.token
          ? '.qwen-web-token.env'
          : undefined,
      hint: maskQwenHint(env.QWEN_WEB_TOKEN ?? qwenTokenFile?.token)
    },
    {
      id: 'qwencloud',
      displayName: 'QwenCloud API (pay-as-you-go / Token Plan)',
      configured: Boolean(env.QWENCLOUD_API_KEY),
      enabled: env.ENABLE_QWENCLOUD_PROVIDER !== 'false',
      source: env.QWENCLOUD_API_KEY ? 'env QWENCLOUD_API_KEY' : undefined,
      hint: env.QWENCLOUD_API_KEY ? maskCredentialValue(env.QWENCLOUD_API_KEY) : undefined
    },
    {
      id: 'deepseek',
      displayName: 'DeepSeek API (pay-as-you-go)',
      configured: Boolean(env.DEEPSEEK_API_KEY),
      enabled: env.ENABLE_DEEPSEEK_PROVIDER !== 'false',
      source: env.DEEPSEEK_API_KEY ? 'env DEEPSEEK_API_KEY' : undefined,
      hint: env.DEEPSEEK_API_KEY ? maskCredentialValue(env.DEEPSEEK_API_KEY) : undefined
    },
    {
      id: 'deepseek-web',
      displayName: 'DeepSeek Web Chat (free, native bridge)',
      configured: Boolean(env.DEEPSEEK_WEB_TOKEN || deepseekTokenFile?.token),
      enabled: env.ENABLE_DEEPSEEK_WEB_PROVIDER !== 'false',
      source: env.DEEPSEEK_WEB_TOKEN
        ? 'env DEEPSEEK_WEB_TOKEN'
        : deepseekTokenFile?.token
          ? '.deepseek-web-token.env'
          : undefined,
      hint: (env.DEEPSEEK_WEB_TOKEN ?? deepseekTokenFile?.token)
        ? maskCredentialValue(env.DEEPSEEK_WEB_TOKEN ?? deepseekTokenFile!.token!)
        : undefined
    },
    {
      id: 'mimo',
      displayName: 'MiMo API (pay-as-you-go)',
      configured: Boolean(env.MIMO_API_KEY),
      enabled: env.ENABLE_MIMO_PROVIDER !== 'false',
      source: env.MIMO_API_KEY ? 'env MIMO_API_KEY' : undefined,
      hint: env.MIMO_API_KEY ? maskCredentialValue(env.MIMO_API_KEY) : undefined
    },
    {
      id: 'openrouter',
      displayName: 'OpenRouter (usage-based aggregator)',
      configured: Boolean(env.OPENROUTER_API_KEY),
      enabled: env.ENABLE_OPENROUTER_PROVIDER !== 'false',
      source: env.OPENROUTER_API_KEY ? 'env OPENROUTER_API_KEY' : undefined,
      hint: env.OPENROUTER_API_KEY ? maskCredentialValue(env.OPENROUTER_API_KEY) : undefined
    },
    {
      id: 'grok',
      displayName: 'Grok API (pay-per-token)',
      configured: Boolean(env.XAI_API_KEY),
      enabled: env.ENABLE_GROK_PROVIDER !== 'false',
      source: env.XAI_API_KEY ? 'env XAI_API_KEY' : undefined,
      hint: env.XAI_API_KEY ? maskCredentialValue(env.XAI_API_KEY) : undefined
    },
    {
      id: 'grok-web',
      displayName: 'Grok Web Chat (free, resident-browser bridge)',
      configured: Boolean(env.GROK_WEB_SESSION || grokTokenFile?.session),
      enabled: env.ENABLE_GROK_WEB_PROVIDER !== 'false',
      source: env.GROK_WEB_SESSION
        ? 'env GROK_WEB_SESSION'
        : grokTokenFile?.session
          ? '.grok-web-token.env'
          : undefined,
      hint: maskGrokHint(env.GROK_WEB_SESSION ?? grokTokenFile?.session)
    },
    {
      id: 'kimi',
      displayName: 'Kimi API (Moonshot, pay-per-token)',
      configured: Boolean(env.KIMI_API_KEY),
      enabled: env.ENABLE_KIMI_PROVIDER !== 'false',
      source: env.KIMI_API_KEY ? 'env KIMI_API_KEY' : undefined,
      hint: env.KIMI_API_KEY ? maskCredentialValue(env.KIMI_API_KEY) : undefined
    },
    {
      id: 'kimi-web',
      displayName: 'Kimi Web Chat (free, Connect-protocol bridge)',
      configured: Boolean(env.KIMI_WEB_TOKEN || kimiTokenFile?.token),
      enabled: env.ENABLE_KIMI_WEB_PROVIDER !== 'false',
      source: env.KIMI_WEB_TOKEN
        ? 'env KIMI_WEB_TOKEN'
        : kimiTokenFile?.token
          ? '.kimi-web-token.env'
          : undefined,
      hint: maskKimiHint(env.KIMI_WEB_TOKEN ?? kimiTokenFile?.token)
    },
    {
      id: 'qoder',
      displayName: 'Qoder Forward API (PAT, subscription credits)',
      configured: Boolean(env.QODER_API_KEY),
      enabled: env.ENABLE_QODER_PROVIDER !== 'false',
      source: env.QODER_API_KEY ? 'env QODER_API_KEY' : undefined,
      hint: env.QODER_API_KEY ? maskCredentialValue(env.QODER_API_KEY) : undefined
    },
    {
      id: 'qoder-web',
      displayName: 'Qoder Client Protocol (COSY bridge, plan credits)',
      configured: Boolean(env.QODER_WEB_PAT || env.QODER_API_KEY),
      enabled: env.ENABLE_QODER_WEB_PROVIDER !== 'false',
      source: env.QODER_WEB_PAT
        ? 'env QODER_WEB_PAT'
        : env.QODER_API_KEY
          ? 'env QODER_API_KEY (shared PAT)'
          : undefined,
      hint: (env.QODER_WEB_PAT ?? env.QODER_API_KEY)
        ? maskCredentialValue(env.QODER_WEB_PAT ?? env.QODER_API_KEY!)
        : undefined
    },
    {
      id: 'mimo-web',
      displayName: 'MiMo Web Chat (free, AI Studio SSE bridge)',
      configured: Boolean(env.MIMO_WEB_TOKEN || env.MIMO_WEB_SESSION || mimoTokenFile?.token),
      enabled: env.ENABLE_MIMO_WEB_PROVIDER !== 'false',
      source: env.MIMO_WEB_TOKEN
        ? 'env MIMO_WEB_TOKEN'
        : env.MIMO_WEB_SESSION
          ? 'env MIMO_WEB_SESSION'
          : mimoTokenFile?.token
            ? '.mimo-web-token.env'
            : undefined,
      hint: maskMimoHint(env.MIMO_WEB_TOKEN ?? mimoTokenFile?.token ?? env.MIMO_WEB_SESSION)
    },
    {
      id: 'hunyuan',
      displayName: 'Hunyuan API (Tencent TokenHub, pay-per-token)',
      configured: Boolean(env.HUNYUAN_API_KEY),
      enabled: env.ENABLE_HUNYUAN_PROVIDER !== 'false',
      source: env.HUNYUAN_API_KEY ? 'env HUNYUAN_API_KEY' : undefined,
      hint: env.HUNYUAN_API_KEY ? maskCredentialValue(env.HUNYUAN_API_KEY) : undefined
    },
    {
      id: 'minimax',
      displayName: 'MiniMax API (pay-as-you-go M3 flagship)',
      configured: Boolean(env.MINIMAX_API_KEY),
      enabled: env.ENABLE_MINIMAX_PROVIDER !== 'false',
      source: env.MINIMAX_API_KEY ? 'env MINIMAX_API_KEY' : undefined,
      hint: env.MINIMAX_API_KEY ? maskCredentialValue(env.MINIMAX_API_KEY) : undefined
    },
    {
      id: 'minimax-token-plan',
      displayName: 'MiniMax Token Plan (flat-fee subscription, 5h + weekly windows)',
      configured: Boolean(env.MINIMAX_TOKEN_PLAN_API_KEY),
      enabled: env.ENABLE_MINIMAX_TOKEN_PLAN_PROVIDER !== 'false',
      source: env.MINIMAX_TOKEN_PLAN_API_KEY ? 'env MINIMAX_TOKEN_PLAN_API_KEY' : undefined,
      hint: env.MINIMAX_TOKEN_PLAN_API_KEY ? maskCredentialValue(env.MINIMAX_TOKEN_PLAN_API_KEY) : undefined
    },
    {
      id: 'minimax-web',
      displayName: 'MiniMax Agent Web Chat (free, signed-fingerprint bridge)',
      configured: Boolean(env.MINIMAX_WEB_TOKEN || minimaxTokenFile?.token),
      enabled: env.ENABLE_MINIMAX_WEB_PROVIDER !== 'false',
      source: env.MINIMAX_WEB_TOKEN
        ? 'env MINIMAX_WEB_TOKEN'
        : minimaxTokenFile?.token
          ? '.minimax-web-token.env'
          : undefined,
      hint: maskMinimaxWebHint(env.MINIMAX_WEB_TOKEN ?? minimaxTokenFile?.token)
    },
    {
      id: 'mistral',
      displayName: 'Mistral API (La Plateforme, pay-as-you-go)',
      configured: Boolean(env.MISTRAL_API_KEY),
      enabled: env.ENABLE_MISTRAL_PROVIDER !== 'false',
      source: env.MISTRAL_API_KEY ? 'env MISTRAL_API_KEY' : undefined,
      hint: env.MISTRAL_API_KEY ? maskCredentialValue(env.MISTRAL_API_KEY) : undefined
    },
    {
      id: 'cohere',
      displayName: 'Cohere API (Command A family, pay-as-you-go)',
      configured: Boolean(env.COHERE_API_KEY),
      enabled: env.ENABLE_COHERE_PROVIDER !== 'false',
      source: env.COHERE_API_KEY ? 'env COHERE_API_KEY' : undefined,
      hint: env.COHERE_API_KEY ? maskCredentialValue(env.COHERE_API_KEY) : undefined
    },
    {
      id: 'perplexity',
      displayName: 'Perplexity Agent API (pay-as-you-go)',
      configured: Boolean(env.PERPLEXITY_API_KEY),
      enabled: env.ENABLE_PERPLEXITY_PROVIDER !== 'false',
      source: env.PERPLEXITY_API_KEY ? 'env PERPLEXITY_API_KEY' : undefined,
      hint: env.PERPLEXITY_API_KEY ? maskCredentialValue(env.PERPLEXITY_API_KEY) : undefined
    },
    {
      id: 'nim',
      displayName: 'NVIDIA NIM API (Nemotron family)',
      configured: Boolean(env.NVIDIA_API_KEY),
      enabled: env.ENABLE_NVIDIA_PROVIDER !== 'false',
      source: env.NVIDIA_API_KEY ? 'env NVIDIA_API_KEY' : undefined,
      hint: env.NVIDIA_API_KEY ? maskCredentialValue(env.NVIDIA_API_KEY) : undefined
    },
    {
      id: 'gemini',
      displayName: 'Gemini API (Google AI Studio, image generation)',
      configured: Boolean(env.GEMINI_API_KEY),
      enabled: env.ENABLE_GEMINI_PROVIDER !== 'false',
      source: env.GEMINI_API_KEY ? 'env GEMINI_API_KEY' : undefined,
      hint: env.GEMINI_API_KEY ? maskCredentialValue(env.GEMINI_API_KEY) : undefined
    },
    {
      id: 'openai-compatible',
      displayName: 'OpenAI-compatible endpoints (host presets + self-hosted)',
      configured: Boolean(env.OPENAI_COMPATIBLE_BASE_URL || compatEndpoints.length > 0),
      enabled: env.ENABLE_OPENAI_COMPATIBLE_PROVIDER !== 'false',
      source:
        env.OPENAI_COMPATIBLE_BASE_URL && compatEndpoints.length > 0
          ? `env OPENAI_COMPATIBLE_BASE_URL + ${compatEndpoints.length} config file endpoint(s)`
          : env.OPENAI_COMPATIBLE_BASE_URL
            ? 'env OPENAI_COMPATIBLE_BASE_URL'
            : compatEndpoints.length > 0
              ? `.miaw/openai-compatible.json (${compatEndpoints.join(', ')})`
              : undefined,
      hint: env.OPENAI_COMPATIBLE_API_KEY
        ? maskCredentialValue(env.OPENAI_COMPATIBLE_API_KEY)
        : undefined
    },
    {
      id: 'chatgpt-web',
      displayName: 'ChatGPT Web (native bridge)',
      configured: Boolean(env.CHATGPT_WEB_SESSION || chatgptTokenFile?.session),
      enabled: env.ENABLE_CHATGPT_WEB_PROVIDER !== 'false',
      source: env.CHATGPT_WEB_SESSION
        ? 'env CHATGPT_WEB_SESSION'
        : chatgptTokenFile?.session
          ? '.chatgpt-web-token.env'
          : undefined,
      hint: maskChatgptHint(env.CHATGPT_WEB_SESSION ?? chatgptTokenFile?.session)
    },
    {
      id: 'gemini-web',
      displayName: 'Gemini Web (native bridge)',
      configured: Boolean(env.GEMINI_WEB_SESSION || geminiTokenFile?.session),
      enabled: env.ENABLE_GEMINI_WEB_PROVIDER !== 'false',
      source: env.GEMINI_WEB_SESSION
        ? 'env GEMINI_WEB_SESSION'
        : geminiTokenFile?.session
          ? '.gemini-web-token.env'
          : undefined,
      hint: maskChatgptHint(env.GEMINI_WEB_SESSION ?? geminiTokenFile?.session)
    },
    {
      id: 'qwencloud-web',
      displayName: 'QwenCloud Web (native bridge)',
      configured: Boolean(env.QWENCLOUD_WEB_SESSION || qwencloudTokenFile?.session),
      enabled: env.ENABLE_QWENCLOUD_WEB_PROVIDER !== 'false',
      source: env.QWENCLOUD_WEB_SESSION
        ? 'env QWENCLOUD_WEB_SESSION'
        : qwencloudTokenFile?.session
          ? '.qwencloud-web-token.env'
          : undefined,
      hint: maskQwencloudHint(env.QWENCLOUD_WEB_SESSION ?? qwencloudTokenFile?.session)
    }
  ];

  const [claudeCodeInstalled, codexInstalled, python3Installed] = await Promise.all([
    detect('claude'),
    detect('codex'),
    detect('python3')
  ]);

  const apiKey = env.AGGREGATOR_API_KEYS;

  return {
    envFilePath: options.envFilePath,
    gateway: {
      host: env.HOST ?? '127.0.0.1',
      port: env.PORT ?? '3000',
      apiKeyConfigured: Boolean(apiKey),
      apiKeyHint: apiKey
        ? `${apiKey.split(',').length} key(s), first ${maskCredentialValue(apiKey.split(',')[0])}`
        : undefined
    },
    providers,
    tools: {
      claudeCodeInstalled,
      codexInstalled,
      python3Installed,
      extractorScriptPath: findExtractorScript(options.extractorSearchDir ?? process.cwd())
    },
    zaiWeb: {
      baseUrl: zaiWebBase,
      sidecarReachable:
        options.checkSidecar === false
          ? undefined
          : await probeSidecar(zaiWebBase, env.ZAI_WEB_API_KEY, fetch)
    }
  };
}

/**
 * Applies the anthropic credential precedence and reports which source won:
 * ANTHROPIC_AUTH_TOKEN, Claude Code credentials, the miaw-token Claude OAuth
 * store, then ANTHROPIC_API_KEY.
 */
export async function checkAnthropic(options: {
  env: EnvLike;
  claudeCodeSource: ClaudeCodeCredentialSource;
  claudeOAuthSource: ClaudeCodeCredentialSource;
  now?: () => number;
}): Promise<AnthropicCredentialStatus> {
  const { env } = options;

  if (env.ANTHROPIC_AUTH_TOKEN) {
    return {
      configured: true,
      type: 'oauth',
      source: 'env ANTHROPIC_AUTH_TOKEN',
      masked: maskCredentialValue(env.ANTHROPIC_AUTH_TOKEN)
    };
  }

  const claudeCode = await readOAuthSource(options.claudeCodeSource);
  if (claudeCode.configured) {
    return { ...claudeCode, source: 'Claude Code credentials (keychain or ~/.claude/.credentials.json)' };
  }

  const own = await readOAuthSource(options.claudeOAuthSource);
  if (own.configured) {
    return { ...own, source: 'miaw-token store (~/.miaw-token/claude-oauth.json)' };
  }

  if (env.ANTHROPIC_API_KEY) {
    return {
      configured: true,
      type: 'api-key',
      source: 'env ANTHROPIC_API_KEY',
      masked: maskCredentialValue(env.ANTHROPIC_API_KEY)
    };
  }

  return { configured: false };
}

async function readOAuthSource(
  source: ClaudeCodeCredentialSource
): Promise<Omit<AnthropicCredentialStatus, 'source'>> {
  const payload = await source.read().catch(() => undefined);
  const oauth = payload?.claudeAiOauth;

  if (!oauth?.accessToken) {
    return { configured: false };
  }

  return {
    configured: true,
    type: 'oauth',
    masked: maskCredentialValue(oauth.accessToken),
    expiresAt: oauth.expiresAt
  };
}

function describeExpiry(expiresAt: number | undefined, now: () => number): string | undefined {
  if (expiresAt === undefined) {
    return undefined;
  }
  if (now() >= expiresAt) {
    return 'expired (refreshes automatically when possible)';
  }
  return `expires ${new Date(expiresAt).toISOString().slice(0, 10)}`;
}

/** Renders the status report as plain text for the terminal. */
export function renderStatusReport(report: StatusReport): string {
  const lines: string[] = [];

  lines.push('miaw-token status');
  lines.push('');
  lines.push(`env file: ${report.envFilePath ?? 'not found (run: npm run setup)'}`);
  lines.push(
    `gateway:  ${report.gateway.host}:${report.gateway.port} — ${
      report.gateway.apiKeyConfigured
        ? `gateway key configured (${report.gateway.apiKeyHint})`
        : 'AGGREGATOR_API_KEYS missing'
    }`
  );
  lines.push('');
  lines.push('Providers:');

  for (const provider of report.providers) {
    const mark = provider.configured ? '✓' : '✗';
    const enabled = provider.enabled ? '' : ' [disabled]';
    const detail = [provider.source, provider.hint].filter(Boolean).join(' — ');
    lines.push(`  ${mark} ${provider.displayName}${enabled}`);
    if (detail) {
      lines.push(`      ${detail}`);
    }
  }

  lines.push('');
  lines.push('Local tools:');
  lines.push(`  Claude Code CLI: ${report.tools.claudeCodeInstalled ? 'installed' : 'not found'}`);
  lines.push(`  Codex CLI:       ${report.tools.codexInstalled ? 'installed' : 'not found'}`);
  lines.push(`  python3:         ${report.tools.python3Installed ? 'installed' : 'not found'}`);
  lines.push(
    `  z.ai extractor:  ${report.tools.extractorScriptPath ?? 'not found (scripts/ outside this checkout)'}`
  );
  lines.push('');
  lines.push('Z.AI web sidecar:');
  const sidecarState =
    report.zaiWeb.sidecarReachable === undefined
      ? 'not probed'
      : report.zaiWeb.sidecarReachable
        ? 'reachable'
        : 'not reachable';
  lines.push(`  ${report.zaiWeb.baseUrl} — ${sidecarState}`);
  lines.push('');
  lines.push('Next steps:');
  lines.push('  Configure a provider: npm run setup claude|chatgpt|chatgpt-web|gemini-web|zai|zai-web|qwen-web');
  lines.push('  Start the gateway:    npm run dev');

  return lines.join('\n');
}
