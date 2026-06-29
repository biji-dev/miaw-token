import type { CredentialStore, ProviderCredential, ProviderId } from './types.js';
import { execFile } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import initSqlJs, { type Database } from 'sql.js';

type EnvLike = Record<string, string | undefined>;
const execFileAsync = promisify(execFile);
const CLAUDE_CODE_KEYCHAIN_SERVICE = 'Claude Code-credentials';
const CLAUDE_CODE_CREDENTIALS_PATH = join('.claude', '.credentials.json');
const OPENAI_WORKLOAD_IDENTITY_TOKEN_EXCHANGE_URL = 'https://auth.openai.com/oauth/token';
const OPENAI_WORKLOAD_IDENTITY_GRANT_TYPE = 'urn:ietf:params:oauth:grant-type:token-exchange';
const OPENAI_WORKLOAD_IDENTITY_DEFAULT_SUBJECT_TOKEN_TYPE = 'urn:ietf:params:oauth:token-type:jwt';
const OPENAI_TOKEN_REFRESH_SKEW_MS = 60_000;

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

interface ClaudeOAuthRefreshResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
}

type FetchTokenResult = ClaudeOAuthRefreshResponse | Response | undefined | null;

export interface OpenAIWorkloadIdentityTokenRequest {
  subjectToken: string;
  subjectTokenType: string;
  identityProviderId: string;
  serviceAccountId: string;
}

interface OpenAIWorkloadIdentityTokenResponse {
  access_token: string;
  token_type?: string;
  expires_in: number;
  scope?: string;
}

type OpenAIFetchTokenResult = OpenAIWorkloadIdentityTokenResponse | Response | undefined | null;

export interface EnvCredentialStoreOptions {
  claudeCodeCredentialSource?: ClaudeCodeCredentialSource;
  fetchToken?: (refreshToken: string) => Promise<FetchTokenResult>;
  fetchOpenAIToken?: (request: OpenAIWorkloadIdentityTokenRequest) => Promise<OpenAIFetchTokenResult>;
  now?: () => number;
  platform?: NodeJS.Platform;
  homeDir?: string;
}

export class EnvCredentialStore implements CredentialStore {
  private readonly env: EnvLike;
  private readonly claudeCodeCredentialSource: ClaudeCodeCredentialSource;
  private readonly fetchToken: (refreshToken: string) => Promise<FetchTokenResult>;
  private readonly fetchOpenAIToken: (request: OpenAIWorkloadIdentityTokenRequest) => Promise<OpenAIFetchTokenResult>;
  private readonly now: () => number;
  private openAITokenCache?: {
    accessToken: string;
    expiresAt: number;
  };

  constructor(env: EnvLike = process.env, options: EnvCredentialStoreOptions = {}) {
    this.env = env;
    this.claudeCodeCredentialSource =
      options.claudeCodeCredentialSource ??
      createDefaultClaudeCodeCredentialSource({
        platform: options.platform ?? process.platform,
        homeDir: options.homeDir ?? homedir()
      });
    this.fetchToken = options.fetchToken ?? defaultFetchToken;
    this.fetchOpenAIToken = options.fetchOpenAIToken ?? defaultFetchOpenAIToken;
    this.now = options.now ?? Date.now;
  }

  getCredential(provider: ProviderId): ProviderCredential | undefined | Promise<ProviderCredential | undefined> {
    if (provider === 'openai') {
      return this.getOpenAICredential(provider);
    }

    if (provider === 'anthropic') {
      return this.getAnthropicCredential(provider);
    }

    return undefined;
  }

  private async getOpenAICredential(provider: ProviderId): Promise<ProviderCredential | undefined> {
    if (this.env.OPENAI_ACCESS_TOKEN) {
      return {
        provider,
        type: 'oauth',
        value: this.env.OPENAI_ACCESS_TOKEN
      };
    }

    const workloadIdentityCredential = await this.getOpenAIWorkloadIdentityCredential(provider);
    if (workloadIdentityCredential) {
      return workloadIdentityCredential;
    }

    if (this.env.OPENAI_API_KEY) {
      return {
        provider,
        type: 'api-key',
        value: this.env.OPENAI_API_KEY
      };
    }

    return undefined;
  }

  private async getOpenAIWorkloadIdentityCredential(provider: ProviderId): Promise<ProviderCredential | undefined> {
    const request = this.createOpenAIWorkloadIdentityRequest();
    if (!request) {
      return undefined;
    }

    if (this.openAITokenCache && this.now() < this.openAITokenCache.expiresAt - OPENAI_TOKEN_REFRESH_SKEW_MS) {
      return {
        provider,
        type: 'oauth',
        value: this.openAITokenCache.accessToken
      };
    }

    const exchanged = await parseOpenAIWorkloadIdentityTokenResponse(await this.fetchOpenAIToken(request));
    if (!exchanged?.access_token || !Number.isFinite(exchanged.expires_in) || exchanged.expires_in <= 0) {
      return undefined;
    }

    this.openAITokenCache = {
      accessToken: exchanged.access_token,
      expiresAt: this.now() + exchanged.expires_in * 1000
    };

    return {
      provider,
      type: 'oauth',
      value: exchanged.access_token
    };
  }

  private createOpenAIWorkloadIdentityRequest(): OpenAIWorkloadIdentityTokenRequest | undefined {
    const subjectToken = this.env.OPENAI_WORKLOAD_IDENTITY_SUBJECT_TOKEN;
    const identityProviderId = this.env.OPENAI_WORKLOAD_IDENTITY_PROVIDER_ID;
    const serviceAccountId = this.env.OPENAI_WORKLOAD_IDENTITY_SERVICE_ACCOUNT_ID;

    if (!subjectToken || !identityProviderId || !serviceAccountId) {
      return undefined;
    }

    return {
      subjectToken,
      subjectTokenType:
        this.env.OPENAI_WORKLOAD_IDENTITY_SUBJECT_TOKEN_TYPE ??
        OPENAI_WORKLOAD_IDENTITY_DEFAULT_SUBJECT_TOKEN_TYPE,
      identityProviderId,
      serviceAccountId
    };
  }

  private async getAnthropicCredential(provider: ProviderId): Promise<ProviderCredential | undefined> {
    if (this.env.ANTHROPIC_AUTH_TOKEN) {
      return {
        provider,
        type: 'oauth',
        value: this.env.ANTHROPIC_AUTH_TOKEN
      };
    }

    const oauthCredential = await this.readClaudeCodeOAuthCredential(provider);
    if (oauthCredential) {
      return oauthCredential;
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

  private async readClaudeCodeOAuthCredential(provider: ProviderId): Promise<ProviderCredential | undefined> {
    const payload = await this.claudeCodeCredentialSource.read().catch(() => undefined);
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
      await this.claudeCodeCredentialSource.write(payload);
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
      value: this.decrypt(String(row[2]))
    };
  }

  async setCredential(credential: ProviderCredential): Promise<void> {
    this.database.run(
      'INSERT OR REPLACE INTO credentials (provider, type, encrypted_value) VALUES ($provider, $type, $encryptedValue)',
      {
        $provider: credential.provider,
        $type: credential.type,
        $encryptedValue: this.encrypt(credential.value)
      }
    );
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

function createDefaultClaudeCodeCredentialSource(options: {
  platform: NodeJS.Platform;
  homeDir: string;
}): ClaudeCodeCredentialSource {
  if (options.platform === 'darwin') {
    return new MacOsKeychainClaudeCodeCredentialSource();
  }

  return new FileClaudeCodeCredentialSource(join(options.homeDir, CLAUDE_CODE_CREDENTIALS_PATH));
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
    return await fetch('https://console.anthropic.com/v1/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken
      }).toString(),
      signal: AbortSignal.timeout(15_000)
    });
  } catch {
    return undefined;
  }
}

async function defaultFetchOpenAIToken(request: OpenAIWorkloadIdentityTokenRequest): Promise<Response | undefined> {
  try {
    return await fetch(OPENAI_WORKLOAD_IDENTITY_TOKEN_EXCHANGE_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        grant_type: OPENAI_WORKLOAD_IDENTITY_GRANT_TYPE,
        subject_token_type: request.subjectTokenType,
        subject_token: request.subjectToken,
        identity_provider_id: request.identityProviderId,
        service_account_id: request.serviceAccountId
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

async function parseOpenAIWorkloadIdentityTokenResponse(
  result: OpenAIFetchTokenResult
): Promise<OpenAIWorkloadIdentityTokenResponse | undefined> {
  if (!result) {
    return undefined;
  }

  if (result instanceof Response) {
    if (!result.ok) {
      return undefined;
    }
    return (await result.json()) as OpenAIWorkloadIdentityTokenResponse;
  }

  return result;
}
