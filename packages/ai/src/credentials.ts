import {
  EncryptedSqliteCredentialStore,
  EnvCredentialStore,
  type CredentialStore,
  type ProviderCredential,
  type ProviderId
} from '@miaw-token/core';
import { homedir } from 'node:os';
import { join } from 'node:path';

import type { AiCredentialSource, CredentialInfo } from './types.js';

/**
 * Credentials supplied programmatically at construction time (library usage).
 * These take precedence over every other source.
 */
export class StaticCredentialStore implements CredentialStore {
  private readonly credentials = new Map<ProviderId, ProviderCredential>();

  constructor(initial: Partial<Record<ProviderId, ProviderCredential>> = {}) {
    for (const [provider, credential] of Object.entries(initial)) {
      if (credential) {
        this.credentials.set(provider, credential);
      }
    }
  }

  getCredential(provider: ProviderId): ProviderCredential | undefined {
    return this.credentials.get(provider);
  }
}

export interface RuntimeCredentialManagerOptions {
  /** Override for MIAW_CREDENTIALS_DB_PATH. */
  databasePath?: string;
  /** Override for MIAW_CREDENTIALS_DB_PASSPHRASE. */
  encryptionPassphrase?: string;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
}

const DEFAULT_CREDENTIALS_FILENAME = join('.miaw-token', 'credentials.db');

/**
 * Mutable credential store backing the HTTP credentials API. Persists to an
 * AES-256-GCM encrypted SQLite database when a passphrase is configured
 * (env `MIAW_CREDENTIALS_DB_PASSPHRASE`); otherwise falls back to memory-only
 * storage for the lifetime of the process.
 */
export class RuntimeCredentialManager {
  readonly persistent: boolean;
  readonly databasePath: string;

  private readonly passphrase?: string;
  private readonly memory = new Map<ProviderId, ProviderCredential>();
  private opening?: Promise<EncryptedSqliteCredentialStore>;

  constructor(options: RuntimeCredentialManagerOptions = {}) {
    const env = options.env ?? process.env;
    this.passphrase = options.encryptionPassphrase ?? env.MIAW_CREDENTIALS_DB_PASSPHRASE;
    this.databasePath =
      options.databasePath ?? env.MIAW_CREDENTIALS_DB_PATH ?? join(options.homeDir ?? homedir(), DEFAULT_CREDENTIALS_FILENAME);
    this.persistent = Boolean(this.passphrase);
  }

  async setCredential(credential: ProviderCredential): Promise<void> {
    const store = await this.ready();
    if (store) {
      await store.setCredential(credential);
      return;
    }
    this.memory.set(credential.provider, credential);
  }

  async getCredential(provider: ProviderId): Promise<ProviderCredential | undefined> {
    const store = await this.ready();
    if (store) {
      return store.getCredential(provider);
    }
    return this.memory.get(provider);
  }

  async deleteCredential(provider: ProviderId): Promise<void> {
    const store = await this.ready();
    if (store) {
      await store.deleteCredential(provider);
      return;
    }
    this.memory.delete(provider);
  }

  private async ready(): Promise<EncryptedSqliteCredentialStore | undefined> {
    if (!this.passphrase) {
      return undefined;
    }
    this.opening ??= EncryptedSqliteCredentialStore.open({
      databasePath: this.databasePath,
      encryptionKey: this.passphrase
    }).catch((error: unknown) => {
      this.opening = undefined;
      throw error;
    });
    return this.opening;
  }
}

export interface ChainedCredentialStoreOptions {
  /** Library-supplied credentials; highest precedence. */
  libCredentials?: Partial<Record<ProviderId, ProviderCredential>>;
  /** Mutable store behind the credentials API. */
  runtime: RuntimeCredentialManager;
  /** Env/OS source consulted last; defaults to a new EnvCredentialStore. */
  fallback?: CredentialStore;
}

/**
 * Credential resolution chain: library-set → API-set → env/OS sources.
 */
export class ChainedCredentialStore implements CredentialStore {
  private readonly lib: StaticCredentialStore;
  private readonly runtime: RuntimeCredentialManager;
  private readonly fallback: CredentialStore;

  constructor(options: ChainedCredentialStoreOptions) {
    this.lib = new StaticCredentialStore(options.libCredentials);
    this.runtime = options.runtime;
    this.fallback = options.fallback ?? new EnvCredentialStore();
  }

  get runtimeManager(): RuntimeCredentialManager {
    return this.runtime;
  }

  async getCredential(provider: ProviderId): Promise<ProviderCredential | undefined> {
    return (
      this.lib.getCredential(provider) ??
      (await this.runtime.getCredential(provider)) ??
      (await this.fallback.getCredential(provider))
    );
  }

  /**
   * Describes which chain layer currently provides a provider's credential,
   * with a masked hint. Never exposes the credential value.
   */
  async describe(provider: ProviderId): Promise<CredentialInfo> {
    const libCredential = this.lib.getCredential(provider);
    if (libCredential) {
      return toCredentialInfo(provider, libCredential, 'lib');
    }

    const runtimeCredential = await this.runtime.getCredential(provider);
    if (runtimeCredential) {
      return toCredentialInfo(provider, runtimeCredential, 'api');
    }

    const fallbackCredential = await this.fallback.getCredential(provider);
    if (fallbackCredential) {
      return toCredentialInfo(provider, fallbackCredential, 'env');
    }

    return { provider, configured: false };
  }
}

function toCredentialInfo(
  provider: ProviderId,
  credential: ProviderCredential,
  source: AiCredentialSource
): CredentialInfo {
  return {
    provider,
    configured: true,
    type: credential.type,
    hint: maskCredentialValue(credential.value),
    source
  };
}

export function maskCredentialValue(value: string): string | undefined {
  if (!value) {
    return undefined;
  }
  return `***${value.slice(-4)}`;
}
