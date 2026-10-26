import type { CredentialStore, ProviderCredential, ProviderId } from './types.js';
import { execFile } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import initSqlJs, { type Database } from 'sql.js';
import {
  OPENAI_SUBSCRIPTION_CLIENT_ID,
  OPENAI_SUBSCRIPTION_PROVIDER_ID,
  OPENAI_SUBSCRIPTION_TOKEN_URL,
  type OpenAISubscriptionCredentials,
  type OpenAISubscriptionTokenResponse,
  tokenResponseToCredentials
} from './openai-subscription-provider.js';
import { CLAUDE_OAUTH_CLIENT_ID, CLAUDE_OAUTH_TOKEN_URL } from './claude-oauth.js';
import { ZAI_SUBSCRIPTION_PROVIDER_ID } from './zai-subscription-provider.js';
import { ZAI_PROVIDER_ID } from './zai-provider.js';
import { ZAI_WEB_PROVIDER_ID } from './providers.js';
import { QWEN_WEB_PROVIDER_ID } from './qwen-web-provider.js';
import { QWENCLOUD_PROVIDER_ID } from './qwencloud-provider.js';
import { QWENCLOUD_WEB_PROVIDER_ID } from './qwencloud-web-provider.js';
import { DEEPSEEK_PROVIDER_ID } from './deepseek-provider.js';
import { DEEPSEEK_WEB_PROVIDER_ID } from './deepseek-web-provider.js';
import { GROK_WEB_PROVIDER_ID } from './grok-web-provider.js';
import { MIMO_PROVIDER_ID } from './mimo-provider.js';
import { MIMO_WEB_PROVIDER_ID } from './mimo-web-provider.js';
import { MINIMAX_WEB_PROVIDER_ID } from './minimax-web-provider.js';
import { OPENROUTER_PROVIDER_ID } from './openrouter-provider.js';
import { GROK_PROVIDER_ID } from './grok-provider.js';
import { KIMI_PROVIDER_ID } from './kimi-provider.js';
import { KIMI_WEB_PROVIDER_ID } from './kimi-web-provider.js';
import { QODER_PROVIDER_ID } from './qoder-provider.js';
import { QODER_WEB_PROVIDER_ID } from './qoder-web-provider.js';
import { HUNYUAN_PROVIDER_ID } from './hunyuan-provider.js';
import { MINIMAX_PROVIDER_ID } from './minimax-provider.js';
import { MINIMAX_TOKEN_PLAN_PROVIDER_ID } from './minimax-token-plan-provider.js';
import { MISTRAL_PROVIDER_ID } from './mistral-provider.js';
import { COHERE_PROVIDER_ID } from './cohere-provider.js';
import { PERPLEXITY_PROVIDER_ID } from './perplexity-provider.js';
import { NIM_PROVIDER_ID } from './nim-provider.js';
import { GEMINI_PROVIDER_ID } from './gemini-provider.js';
import {
  OPENAI_COMPATIBLE_KEY_ENV,
  OPENAI_COMPATIBLE_PROVIDER_ID,
  type OpenAICompatibleKeyBinding
} from './openai-compatible-provider.js';
import { CHATGPT_WEB_PROVIDER_ID } from './chatgpt-web-provider.js';
import { GEMINI_WEB_PROVIDER_ID } from './gemini-web-provider.js';

type EnvLike = Record<string, string | undefined>;
const execFileAsync = promisify(execFile);
const CLAUDE_CODE_KEYCHAIN_SERVICE = 'Claude Code-credentials';
const CLAUDE_CODE_CREDENTIALS_PATH = join('.claude', '.credentials.json');
const CLAUDE_OAUTH_CREDENTIALS_PATH = join('.miaw-token', 'claude-oauth.json');
const OPENAI_SUBSCRIPTION_CREDENTIALS_PATH = join('.miaw-token', 'openai-subscription.json');
const OPENAI_SUBSCRIPTION_REFRESH_SKEW_MS = 5 * 60 * 1000;

export interface ClaudeCodeOAuthCredentials {
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: number;
  scopes?: string[];
  subscriptionType?: string;
  rateLimitTier?: string;
}

export interface ClaudeCodeCredentialPayload {
  claudeAiOauth?: ClaudeCodeOAuthCredentials;
  [key: string]: unknown;
}

export interface ClaudeCodeCredentialSource {
  read(): Promise<ClaudeCodeCredentialPayload | undefined>;
  write(credentials: ClaudeCodeCredentialPayload): Promise<void>;
}

export interface OpenAISubscriptionCredentialSource {
  read(): Promise<OpenAISubscriptionCredentials | undefined>;
  write(credentials: OpenAISubscriptionCredentials): Promise<void>;
  delete(): Promise<void>;
}

interface ClaudeOAuthRefreshResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
}

type FetchTokenResult = ClaudeOAuthRefreshResponse | Response | undefined | null;
type FetchOpenAISubscriptionTokenResult = OpenAISubscriptionTokenResponse | Response | undefined | null;

export interface EnvCredentialStoreOptions {
  claudeCodeCredentialSource?: ClaudeCodeCredentialSource;
  claudeOAuthCredentialSource?: ClaudeCodeCredentialSource;
  openAISubscriptionCredentialSource?: OpenAISubscriptionCredentialSource;
  fetchToken?: (refreshToken: string) => Promise<FetchTokenResult>;
  fetchOpenAISubscriptionToken?: (refreshToken: string) => Promise<FetchOpenAISubscriptionTokenResult>;
  now?: () => number;
  platform?: NodeJS.Platform;
  homeDir?: string;
  /** providerId → keyEnv for openai-compatible config-file endpoints. */
  openAiCompatibleKeys?: OpenAICompatibleKeyBinding[];
}

export class EnvCredentialStore implements CredentialStore {
  private readonly env: EnvLike;
  private readonly claudeCodeCredentialSource: ClaudeCodeCredentialSource;
  private readonly claudeOAuthCredentialSource: ClaudeCodeCredentialSource;
  private readonly openAISubscriptionCredentialSource: OpenAISubscriptionCredentialSource;
  private readonly fetchToken: (refreshToken: string) => Promise<FetchTokenResult>;
  private readonly fetchOpenAISubscriptionToken: (
    refreshToken: string
  ) => Promise<FetchOpenAISubscriptionTokenResult>;
  private readonly now: () => number;
  private readonly openAiCompatibleKeys: Map<string, string>;

  constructor(env: EnvLike = process.env, options: EnvCredentialStoreOptions = {}) {
    this.env = env;
    this.openAiCompatibleKeys = new Map(
      (options.openAiCompatibleKeys ?? []).map((binding) => [binding.providerId, binding.keyEnv])
    );
    this.claudeCodeCredentialSource =
      options.claudeCodeCredentialSource ??
      createDefaultClaudeCodeCredentialSource({
        platform: options.platform ?? process.platform,
        homeDir: options.homeDir ?? homedir()
      });
    this.claudeOAuthCredentialSource =
      options.claudeOAuthCredentialSource ??
      new FileClaudeOAuthCredentialSource(
        resolveClaudeOAuthCredentialsPath(this.env, options.homeDir ?? homedir())
      );
    this.openAISubscriptionCredentialSource =
      options.openAISubscriptionCredentialSource ??
      new FileOpenAISubscriptionCredentialSource(
        resolveOpenAISubscriptionCredentialsPath(this.env, options.homeDir ?? homedir())
      );
    this.fetchToken = options.fetchToken ?? defaultFetchToken;
    this.fetchOpenAISubscriptionToken =
      options.fetchOpenAISubscriptionToken ?? defaultFetchOpenAISubscriptionToken;
    this.now = options.now ?? Date.now;
  }

  getCredential(provider: ProviderId): ProviderCredential | undefined | Promise<ProviderCredential | undefined> {
    if (provider === 'openai') {
      if (this.env.OPENAI_API_KEY) {
        return {
          provider,
          type: 'api-key',
          value: this.env.OPENAI_API_KEY
        };
      }

      return undefined;
    }

    if (provider === OPENAI_SUBSCRIPTION_PROVIDER_ID) {
      return this.getOpenAISubscriptionCredential(provider);
    }

    if (provider === ZAI_SUBSCRIPTION_PROVIDER_ID) {
      if (this.env.ZAI_SUBSCRIPTION_API_KEY) {
        return {
          provider,
          type: 'api-key',
          value: this.env.ZAI_SUBSCRIPTION_API_KEY
        };
      }

      return undefined;
    }

    if (provider === ZAI_PROVIDER_ID) {
      // PAYG open-platform key (z.ai console manage-apikey) for image
      // generation on api.z.ai — a THIRD Z.AI credential, distinct from
      // ZAI_SUBSCRIPTION_API_KEY (Coding Plan chat) and ZAI_WEB_API_KEY
      // (sidecar password).
      if (this.env.ZAI_API_KEY) {
        return {
          provider,
          type: 'api-key',
          value: this.env.ZAI_API_KEY
        };
      }

      return undefined;
    }

    if (provider === ZAI_WEB_PROVIDER_ID) {
      if (this.env.ZAI_WEB_API_KEY) {
        return {
          provider,
          type: 'api-key',
          value: this.env.ZAI_WEB_API_KEY
        };
      }

      return undefined;
    }

    if (provider === QWEN_WEB_PROVIDER_ID) {
      if (this.env.QWEN_WEB_TOKEN) {
        return {
          provider,
          type: 'api-key',
          value: this.env.QWEN_WEB_TOKEN
        };
      }

      return undefined;
    }

    if (provider === QWENCLOUD_PROVIDER_ID) {
      if (this.env.QWENCLOUD_API_KEY) {
        return {
          provider,
          type: 'api-key',
          value: this.env.QWENCLOUD_API_KEY
        };
      }

      return undefined;
    }

    if (provider === DEEPSEEK_PROVIDER_ID) {
      if (this.env.DEEPSEEK_API_KEY) {
        return {
          provider,
          type: 'api-key',
          value: this.env.DEEPSEEK_API_KEY
        };
      }

      return undefined;
    }

    if (provider === DEEPSEEK_WEB_PROVIDER_ID) {
      if (this.env.DEEPSEEK_WEB_TOKEN) {
        return {
          provider,
          type: 'api-key',
          value: this.env.DEEPSEEK_WEB_TOKEN
        };
      }

      return undefined;
    }

    if (provider === GROK_WEB_PROVIDER_ID) {
      if (this.env.GROK_WEB_SESSION) {
        return {
          provider,
          type: 'api-key',
          value: this.env.GROK_WEB_SESSION
        };
      }

      return undefined;
    }

    if (provider === MIMO_PROVIDER_ID) {
      if (this.env.MIMO_API_KEY) {
        return {
          provider,
          type: 'api-key',
          value: this.env.MIMO_API_KEY
        };
      }

      return undefined;
    }

    if (provider === MIMO_WEB_PROVIDER_ID) {
      // The token-file blob (captured cookies + passport) wins; a raw
      // cookie-header paste via MIMO_WEB_SESSION is the manual fallback.
      const value = this.env.MIMO_WEB_TOKEN ?? this.env.MIMO_WEB_SESSION;
      if (value) {
        return {
          provider,
          type: 'api-key',
          value
        };
      }

      return undefined;
    }

    if (provider === MINIMAX_WEB_PROVIDER_ID) {
      // The token-file blob (JWT pair + fingerprint) from the login
      // capture; a bare JWT paste via MINIMAX_WEB_TOKEN bootstraps the
      // identity live.
      if (this.env.MINIMAX_WEB_TOKEN) {
        return {
          provider,
          type: 'api-key',
          value: this.env.MINIMAX_WEB_TOKEN
        };
      }

      return undefined;
    }

    if (provider === OPENROUTER_PROVIDER_ID) {
      if (this.env.OPENROUTER_API_KEY) {
        return {
          provider,
          type: 'api-key',
          value: this.env.OPENROUTER_API_KEY
        };
      }

      return undefined;
    }

    if (provider === GROK_PROVIDER_ID) {
      if (this.env.XAI_API_KEY) {
        return {
          provider,
          type: 'api-key',
          value: this.env.XAI_API_KEY
        };
      }

      return undefined;
    }

    if (provider === KIMI_PROVIDER_ID) {
      if (this.env.KIMI_API_KEY) {
        return {
          provider,
          type: 'api-key',
          value: this.env.KIMI_API_KEY
        };
      }

      return undefined;
    }

    if (provider === KIMI_WEB_PROVIDER_ID) {
      if (this.env.KIMI_WEB_TOKEN) {
        return {
          provider,
          type: 'api-key',
          value: this.env.KIMI_WEB_TOKEN
        };
      }

      return undefined;
    }

    if (provider === QODER_PROVIDER_ID) {
      // Personal Access Token (pt-…) from qoder.com/account/integrations —
      // the same PAT also feeds the qoder-web client-protocol connector.
      if (this.env.QODER_API_KEY) {
        return {
          provider,
          type: 'api-key',
          value: this.env.QODER_API_KEY
        };
      }

      return undefined;
    }

    if (provider === QODER_WEB_PROVIDER_ID) {
      // The COSY client-protocol bridge takes the same PAT; a dedicated env
      // keeps the two connectors independently switchable.
      const value = this.env.QODER_WEB_PAT ?? this.env.QODER_API_KEY;
      if (value) {
        return {
          provider,
          type: 'api-key',
          value
        };
      }

      return undefined;
    }

    if (provider === HUNYUAN_PROVIDER_ID) {
      if (this.env.HUNYUAN_API_KEY) {
        return {
          provider,
          type: 'api-key',
          value: this.env.HUNYUAN_API_KEY
        };
      }

      return undefined;
    }

    if (provider === MINIMAX_PROVIDER_ID) {
      if (this.env.MINIMAX_API_KEY) {
        return {
          provider,
          type: 'api-key',
          value: this.env.MINIMAX_API_KEY
        };
      }

      return undefined;
    }

    // Token Plan Subscription Key (sk-cp-…, Account → Billing → Token Plan) —
    // a separate key type, never overloaded onto MINIMAX_API_KEY.
    if (provider === MINIMAX_TOKEN_PLAN_PROVIDER_ID) {
      if (this.env.MINIMAX_TOKEN_PLAN_API_KEY) {
        return {
          provider,
          type: 'api-key',
          value: this.env.MINIMAX_TOKEN_PLAN_API_KEY
        };
      }

      return undefined;
    }

    if (provider === MISTRAL_PROVIDER_ID) {
      if (this.env.MISTRAL_API_KEY) {
        return {
          provider,
          type: 'api-key',
          value: this.env.MISTRAL_API_KEY
        };
      }

      return undefined;
    }

    if (provider === COHERE_PROVIDER_ID) {
      if (this.env.COHERE_API_KEY) {
        return {
          provider,
          type: 'api-key',
          value: this.env.COHERE_API_KEY
        };
      }

      return undefined;
    }

    if (provider === PERPLEXITY_PROVIDER_ID) {
      if (this.env.PERPLEXITY_API_KEY) {
        return {
          provider,
          type: 'api-key',
          value: this.env.PERPLEXITY_API_KEY
        };
      }

      return undefined;
    }

    if (provider === NIM_PROVIDER_ID) {
      // NVIDIA's keys use the NVIDIA_ prefix even though the provider id is
      // `nim` (same split as grok → XAI_API_KEY).
      if (this.env.NVIDIA_API_KEY) {
        return {
          provider,
          type: 'api-key',
          value: this.env.NVIDIA_API_KEY
        };
      }

      return undefined;
    }

    if (provider === GEMINI_PROVIDER_ID) {
      // Google AI Studio key (aistudio.google.com) for the direct
      // generativelanguage.googleapis.com connector — distinct from
      // GEMINI_WEB_SESSION, which is the gemini.google.com web bridge.
      if (this.env.GEMINI_API_KEY) {
        return {
          provider,
          type: 'api-key',
          value: this.env.GEMINI_API_KEY
        };
      }

      return undefined;
    }

    if (provider === OPENAI_COMPATIBLE_PROVIDER_ID) {
      // Env single mode: one fixed key var for the bare endpoint.
      const singleKey = this.env[OPENAI_COMPATIBLE_KEY_ENV];
      if (singleKey) {
        return {
          provider,
          type: 'api-key',
          value: singleKey
        };
      }

      return undefined;
    }

    const compatKeyEnv = this.openAiCompatibleKeys.get(provider);
    if (compatKeyEnv) {
      // Config-file endpoints each name their own key var (preset default
      // like GROQ_API_KEY, or an explicit keyEnv in the endpoints file).
      const value = this.env[compatKeyEnv];
      if (value) {
        return {
          provider,
          type: 'api-key',
          value
        };
      }

      return undefined;
    }

    if (provider === CHATGPT_WEB_PROVIDER_ID) {
      if (this.env.CHATGPT_WEB_SESSION) {
        return {
          provider,
          type: 'api-key',
          value: this.env.CHATGPT_WEB_SESSION
        };
      }

      return undefined;
    }

    if (provider === GEMINI_WEB_PROVIDER_ID) {
      if (this.env.GEMINI_WEB_SESSION) {
        return {
          provider,
          type: 'api-key',
          value: this.env.GEMINI_WEB_SESSION
        };
      }

      return undefined;
    }

    if (provider === QWENCLOUD_WEB_PROVIDER_ID) {
      if (this.env.QWENCLOUD_WEB_SESSION) {
        return {
          provider,
          type: 'api-key',
          value: this.env.QWENCLOUD_WEB_SESSION
        };
      }

      return undefined;
    }

    if (provider === 'anthropic') {
      return this.getAnthropicCredential(provider);
    }

    return undefined;
  }

  private async getOpenAISubscriptionCredential(provider: ProviderId): Promise<ProviderCredential | undefined> {
    const credentials = await this.openAISubscriptionCredentialSource.read().catch(() => undefined);
    if (!credentials?.accessToken) {
      return undefined;
    }

    if (this.now() + OPENAI_SUBSCRIPTION_REFRESH_SKEW_MS >= credentials.expiresAtMs) {
      if (!credentials.refreshToken) {
        return undefined;
      }

      const refreshed = await parseOpenAISubscriptionRefreshResponse(
        await this.fetchOpenAISubscriptionToken(credentials.refreshToken),
        this.now
      );

      if (!refreshed) {
        return undefined;
      }

      if (refreshed === 'fatal') {
        await this.openAISubscriptionCredentialSource.delete().catch(() => undefined);
        return undefined;
      }

      await this.openAISubscriptionCredentialSource.write(refreshed);
      return openAISubscriptionCredentialToProviderCredential(provider, refreshed);
    }

    return openAISubscriptionCredentialToProviderCredential(provider, credentials);
  }

  private async getAnthropicCredential(provider: ProviderId): Promise<ProviderCredential | undefined> {
    if (this.env.ANTHROPIC_AUTH_TOKEN) {
      return {
        provider,
        type: 'oauth',
        value: this.env.ANTHROPIC_AUTH_TOKEN
      };
    }

    const claudeCodeCredential = await this.readClaudeOAuthCredential(provider, this.claudeCodeCredentialSource);
    if (claudeCodeCredential) {
      return claudeCodeCredential;
    }

    const ownCredential = await this.readClaudeOAuthCredential(provider, this.claudeOAuthCredentialSource);
    if (ownCredential) {
      return ownCredential;
    }

    if (this.env.ANTHROPIC_API_KEY) {
      return {
        provider,
        type: 'api-key',
        value: this.env.ANTHROPIC_API_KEY
      };
    }

    return undefined;
  }

  private async readClaudeOAuthCredential(
    provider: ProviderId,
    source: ClaudeCodeCredentialSource
  ): Promise<ProviderCredential | undefined> {
    const payload = await source.read().catch(() => undefined);
    const oauth = payload?.claudeAiOauth;

    if (!payload || !oauth?.accessToken) {
      return undefined;
    }

    if (oauth.expiresAt && this.now() >= oauth.expiresAt) {
      if (!oauth.refreshToken) {
        return undefined;
      }

      const refreshed = await parseRefreshResponse(await this.fetchToken(oauth.refreshToken));
      if (!refreshed?.access_token) {
        return undefined;
      }

      payload.claudeAiOauth = {
        ...oauth,
        accessToken: refreshed.access_token,
        refreshToken: refreshed.refresh_token ?? oauth.refreshToken,
        expiresAt: this.now() + refreshed.expires_in * 1000
      };
      await source.write(payload);
    }

    const accessToken = payload.claudeAiOauth?.accessToken;
    if (!accessToken) {
      return undefined;
    }

    return {
      provider,
      type: 'oauth',
      value: accessToken
    };
  }
}

export function resolveOpenAISubscriptionCredentialsPath(
  env: EnvLike = process.env,
  homeDir = homedir()
): string {
  return env.OPENAI_SUBSCRIPTION_CREDENTIALS_PATH ?? join(homeDir, OPENAI_SUBSCRIPTION_CREDENTIALS_PATH);
}

export function resolveClaudeOAuthCredentialsPath(
  env: EnvLike = process.env,
  homeDir = homedir()
): string {
  return env.CLAUDE_OAUTH_CREDENTIALS_PATH ?? join(homeDir, CLAUDE_OAUTH_CREDENTIALS_PATH);
}

export class ExperimentalPersonalTokenStore implements CredentialStore {
  private readonly enabled: boolean;
  private readonly tokens: Partial<Record<ProviderId, string>>;

  constructor(options: { enabled?: boolean; tokens?: Partial<Record<ProviderId, string>> } = {}) {
    this.enabled = options.enabled ?? false;
    this.tokens = options.tokens ?? {};
  }

  getCredential(provider: ProviderId): ProviderCredential | undefined {
    const value = this.tokens[provider];

    if (!this.enabled || !value) {
      return undefined;
    }

    return {
      provider,
      type: 'experimental-personal-token',
      value
    };
  }
}

export interface EncryptedSqliteCredentialStoreOptions {
  databasePath: string;
  encryptionKey: string;
}

export class EncryptedSqliteCredentialStore implements CredentialStore {
  private readonly databasePath: string;
  private readonly encryptionKey: Buffer;
  private readonly database: Database;

  private constructor(options: {
    databasePath: string;
    encryptionKey: Buffer;
    database: Database;
  }) {
    this.databasePath = options.databasePath;
    this.encryptionKey = options.encryptionKey;
    this.database = options.database;
    this.database.run(
      'CREATE TABLE IF NOT EXISTS credentials (provider TEXT PRIMARY KEY, type TEXT NOT NULL, encrypted_value TEXT NOT NULL)'
    );
  }

  static async open(
    options: EncryptedSqliteCredentialStoreOptions
  ): Promise<EncryptedSqliteCredentialStore> {
    await mkdir(dirname(options.databasePath), { recursive: true });
    const SQL = await initSqlJs();
    const existingBytes = await readFile(options.databasePath).catch(() => undefined);
    const database = existingBytes
      ? new SQL.Database(new Uint8Array(existingBytes))
      : new SQL.Database();

    const store = new EncryptedSqliteCredentialStore({
      databasePath: options.databasePath,
      encryptionKey: createHash('sha256').update(options.encryptionKey).digest(),
      database
    });
    await store.persist();
    return store;
  }

  getCredential(provider: ProviderId): ProviderCredential | undefined {
    const result = this.database.exec(
      'SELECT provider, type, encrypted_value FROM credentials WHERE provider = $provider LIMIT 1',
      { $provider: provider }
    );
    const row = result[0]?.values[0];

    if (!row) {
      return undefined;
    }

    return {
      provider: String(row[0]),
      type: toStoredCredentialType(String(row[1])),
      ...parseStoredCredentialPayload(this.decrypt(String(row[2])))
    };
  }

  async setCredential(credential: ProviderCredential): Promise<void> {
    this.database.run(
      'INSERT OR REPLACE INTO credentials (provider, type, encrypted_value) VALUES ($provider, $type, $encryptedValue)',
      {
        $provider: credential.provider,
        $type: credential.type,
        $encryptedValue: this.encrypt(
          JSON.stringify({ v: 1, value: credential.value, metadata: credential.metadata ?? null })
        )
      }
    );
    await this.persist();
  }

  async deleteCredential(provider: ProviderId): Promise<void> {
    this.database.run('DELETE FROM credentials WHERE provider = $provider', { $provider: provider });
    await this.persist();
  }

  async close(): Promise<void> {
    await this.persist();
    this.database.close();
  }

  private async persist(): Promise<void> {
    await writeFile(this.databasePath, Buffer.from(this.database.export()));
  }

  private encrypt(value: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.encryptionKey, iv);
    const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [iv, tag, encrypted].map((part) => part.toString('base64url')).join('.');
  }

  private decrypt(value: string): string {
    const [iv, tag, encrypted] = value.split('.').map((part) => Buffer.from(part, 'base64url'));

    if (!iv || !tag || !encrypted) {
      throw new Error('Invalid encrypted credential payload');
    }

    const decipher = createDecipheriv('aes-256-gcm', this.encryptionKey, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
  }
}

function toStoredCredentialType(type: string): ProviderCredential['type'] {
  if (type === 'experimental-personal-token' || type === 'oauth') {
    return type;
  }
  return 'api-key';
}

function parseStoredCredentialPayload(
  payload: string
): { value: string; metadata?: ProviderCredential['metadata'] } {
  try {
    const parsed = JSON.parse(payload) as {
      v?: unknown;
      value?: unknown;
      metadata?: unknown;
    };

    if (parsed && typeof parsed === 'object' && parsed.v === 1 && typeof parsed.value === 'string') {
      if (parsed.metadata && typeof parsed.metadata === 'object') {
        return { value: parsed.value, metadata: parsed.metadata as ProviderCredential['metadata'] };
      }
      return { value: parsed.value };
    }
  } catch {
    // Legacy payloads store the raw credential value as a plain string.
  }

  return { value: payload };
}

export function createDefaultClaudeCodeCredentialSource(options: {
  platform: NodeJS.Platform;
  homeDir: string;
}): ClaudeCodeCredentialSource {
  if (options.platform === 'darwin') {
    return new MacOsKeychainClaudeCodeCredentialSource();
  }

  return new FileClaudeCodeCredentialSource(join(options.homeDir, CLAUDE_CODE_CREDENTIALS_PATH));
}

/**
 * Stores OAuth credentials from miaw-token's own Claude sign-in. The payload
 * shape matches Claude Code's so the shared refresh path works unchanged, but
 * the file lives under ~/.miaw-token and never touches Claude Code's own
 * keychain entry or credentials file.
 */
export class FileClaudeOAuthCredentialSource implements ClaudeCodeCredentialSource {
  constructor(private readonly filePath: string) {}

  async read(): Promise<ClaudeCodeCredentialPayload | undefined> {
    try {
      return parseClaudeCodeCredentialPayload(await readFile(this.filePath, 'utf8'));
    } catch {
      return undefined;
    }
  }

  async write(credentials: ClaudeCodeCredentialPayload): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    await writeFile(this.filePath, `${JSON.stringify(credentials, null, 2)}\n`, { mode: 0o600 });
  }

  async delete(): Promise<void> {
    await rm(this.filePath, { force: true });
  }
}

class MacOsKeychainClaudeCodeCredentialSource implements ClaudeCodeCredentialSource {
  async read(): Promise<ClaudeCodeCredentialPayload | undefined> {
    try {
      const { stdout } = await execFileAsync('security', [
        'find-generic-password',
        '-s',
        CLAUDE_CODE_KEYCHAIN_SERVICE,
        '-w'
      ]);
      return parseClaudeCodeCredentialPayload(stdout);
    } catch {
      return undefined;
    }
  }

  async write(credentials: ClaudeCodeCredentialPayload): Promise<void> {
    await execFileAsync('security', [
      'add-generic-password',
      '-s',
      CLAUDE_CODE_KEYCHAIN_SERVICE,
      '-w',
      JSON.stringify(credentials),
      '-U'
    ]);
  }
}

class FileClaudeCodeCredentialSource implements ClaudeCodeCredentialSource {
  constructor(private readonly filePath: string) {}

  async read(): Promise<ClaudeCodeCredentialPayload | undefined> {
    try {
      return parseClaudeCodeCredentialPayload(await readFile(this.filePath, 'utf8'));
    } catch {
      return undefined;
    }
  }

  async write(credentials: ClaudeCodeCredentialPayload): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    await writeFile(this.filePath, `${JSON.stringify(credentials, null, 2)}\n`, { mode: 0o600 });
  }
}

export class FileOpenAISubscriptionCredentialSource implements OpenAISubscriptionCredentialSource {
  constructor(private readonly filePath: string) {}

  async read(): Promise<OpenAISubscriptionCredentials | undefined> {
    try {
      return parseOpenAISubscriptionCredentialPayload(await readFile(this.filePath, 'utf8'));
    } catch {
      return undefined;
    }
  }

  async write(credentials: OpenAISubscriptionCredentials): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    await writeFile(this.filePath, `${JSON.stringify(credentials, null, 2)}\n`, { mode: 0o600 });
  }

  async delete(): Promise<void> {
    await rm(this.filePath, { force: true });
  }
}

function parseClaudeCodeCredentialPayload(value: string): ClaudeCodeCredentialPayload | undefined {
  try {
    const parsed = JSON.parse(value) as ClaudeCodeCredentialPayload;
    return typeof parsed === 'object' && parsed !== null ? parsed : undefined;
  } catch {
    return undefined;
  }
}

async function defaultFetchToken(refreshToken: string): Promise<Response | undefined> {
  try {
    return await fetch(CLAUDE_OAUTH_TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: CLAUDE_OAUTH_CLIENT_ID,
        refresh_token: refreshToken
      }).toString(),
      signal: AbortSignal.timeout(15_000)
    });
  } catch {
    return undefined;
  }
}

async function defaultFetchOpenAISubscriptionToken(refreshToken: string): Promise<Response | undefined> {
  try {
    return await fetch(OPENAI_SUBSCRIPTION_TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: OPENAI_SUBSCRIPTION_CLIENT_ID,
        refresh_token: refreshToken
      }),
      signal: AbortSignal.timeout(15_000)
    });
  } catch {
    return undefined;
  }
}

async function parseRefreshResponse(result: FetchTokenResult): Promise<ClaudeOAuthRefreshResponse | undefined> {
  if (!result) {
    return undefined;
  }

  if (result instanceof Response) {
    if (!result.ok) {
      return undefined;
    }
    return (await result.json()) as ClaudeOAuthRefreshResponse;
  }

  return result;
}

function parseOpenAISubscriptionCredentialPayload(value: string): OpenAISubscriptionCredentials | undefined {
  try {
    const parsed = JSON.parse(value) as Partial<OpenAISubscriptionCredentials>;
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      typeof parsed.accessToken === 'string' &&
      typeof parsed.refreshToken === 'string' &&
      typeof parsed.expiresAtMs === 'number'
    ) {
      return {
        accessToken: parsed.accessToken,
        refreshToken: parsed.refreshToken,
        expiresAtMs: parsed.expiresAtMs,
        accountId: typeof parsed.accountId === 'string' ? parsed.accountId : undefined,
        email: typeof parsed.email === 'string' ? parsed.email : undefined
      };
    }
  } catch {
    return undefined;
  }

  return undefined;
}

async function parseOpenAISubscriptionRefreshResponse(
  result: FetchOpenAISubscriptionTokenResult,
  now: () => number
): Promise<OpenAISubscriptionCredentials | 'fatal' | undefined> {
  if (!result) {
    return undefined;
  }

  if (result instanceof Response) {
    if (!result.ok) {
      return result.status === 400 || result.status === 401 || result.status === 403 ? 'fatal' : undefined;
    }
    return tokenResponseToCredentials((await result.json()) as OpenAISubscriptionTokenResponse, now);
  }

  return tokenResponseToCredentials(result, now);
}

function openAISubscriptionCredentialToProviderCredential(
  provider: ProviderId,
  credentials: OpenAISubscriptionCredentials
): ProviderCredential {
  return {
    provider,
    type: 'oauth',
    value: credentials.accessToken,
    metadata: {
      accountId: credentials.accountId,
      email: credentials.email
    }
  };
}
