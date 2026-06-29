import type { CredentialStore, ProviderCredential, ProviderId } from './types.js';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import initSqlJs, { type Database } from 'sql.js';

type EnvLike = Record<string, string | undefined>;

export class EnvCredentialStore implements CredentialStore {
  private readonly env: EnvLike;

  constructor(env: EnvLike = process.env) {
    this.env = env;
  }

  getCredential(provider: ProviderId): ProviderCredential | undefined {
    if (provider === 'openai' && this.env.OPENAI_API_KEY) {
      return {
        provider,
        type: 'api-key',
        value: this.env.OPENAI_API_KEY
      };
    }

    if (provider === 'anthropic' && this.env.ANTHROPIC_API_KEY) {
      return {
        provider,
        type: 'api-key',
        value: this.env.ANTHROPIC_API_KEY
      };
    }

    return undefined;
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
      type: row[1] === 'experimental-personal-token' ? 'experimental-personal-token' : 'api-key',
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
