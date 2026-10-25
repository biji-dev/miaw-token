import { describe, expect, it } from 'vitest';
import type { CredentialStore, ProviderCredential, ProviderId } from '@miaw-token/core';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  ChainedCredentialStore,
  RuntimeCredentialManager,
  StaticCredentialStore,
  maskCredentialValue
} from './credentials.js';

function apiKey(provider: string, value: string): ProviderCredential {
  return { provider, type: 'api-key', value };
}

function fakeStore(credentials: Record<string, ProviderCredential>): CredentialStore {
  return {
    getCredential: (provider: ProviderId) => credentials[provider]
  };
}

describe('StaticCredentialStore', () => {
  it('returns only the credentials it was constructed with', () => {
    const store = new StaticCredentialStore({ openai: apiKey('openai', 'sk-lib') });
    expect(store.getCredential('openai')).toMatchObject({ value: 'sk-lib' });
    expect(store.getCredential('anthropic')).toBeUndefined();
  });
});

describe('ChainedCredentialStore', () => {
  it('prefers lib credentials over API-set and env credentials', async () => {
    const chain = new ChainedCredentialStore({
      libCredentials: { zai: apiKey('zai', 'sk-lib') },
      runtime: memoryManager(),
      fallback: fakeStore({ zai: apiKey('zai', 'sk-env') })
    });
    await chain.runtimeManager.setCredential(apiKey('zai', 'sk-api'));

    expect(await chain.getCredential('zai')).toMatchObject({ value: 'sk-lib' });
  });

  it('falls back to API-set credentials, then env credentials', async () => {
    const chain = new ChainedCredentialStore({
      runtime: memoryManager(),
      fallback: fakeStore({
        openai: apiKey('openai', 'sk-env'),
        anthropic: apiKey('anthropic', 'sk-ant-env')
      })
    });
    await chain.runtimeManager.setCredential(apiKey('openai', 'sk-api'));

    expect(await chain.getCredential('openai')).toMatchObject({ value: 'sk-api' });
    expect(await chain.getCredential('anthropic')).toMatchObject({ value: 'sk-ant-env' });
    expect(await chain.getCredential('codex')).toBeUndefined();
  });

  // anthropic is the one dual-credential connector: the env fallback resolves
  // OAuth (browser sign-in / Claude Code / ANTHROPIC_AUTH_TOKEN) ahead of
  // ANTHROPIC_API_KEY, yet a key pasted into the Connect screen must take
  // over until it is removed again.
  it('lets a runtime-saved anthropic API key beat OAuth until removed', async () => {
    const oauthCredential: ProviderCredential = {
      provider: 'anthropic',
      type: 'oauth',
      value: 'sk-ant-oat01-signed-in'
    };
    const chain = new ChainedCredentialStore({
      runtime: memoryManager(),
      fallback: fakeStore({ anthropic: oauthCredential })
    });

    expect(await chain.getCredential('anthropic')).toEqual(oauthCredential);

    await chain.runtimeManager.setCredential(apiKey('anthropic', 'sk-ant-api03-console'));
    expect(await chain.getCredential('anthropic')).toMatchObject({
      type: 'api-key',
      value: 'sk-ant-api03-console'
    });
    expect(await chain.describe('anthropic')).toEqual({
      provider: 'anthropic',
      configured: true,
      type: 'api-key',
      hint: '***sole',
      source: 'api'
    });

    await chain.runtimeManager.deleteCredential('anthropic');
    expect(await chain.getCredential('anthropic')).toEqual(oauthCredential);
    expect((await chain.describe('anthropic')).source).toBe('env');
  });

  it('describes the winning source with a masked hint', async () => {
    const chain = new ChainedCredentialStore({
      libCredentials: { openai: apiKey('openai', 'sk-lib-1234') },
      runtime: memoryManager(),
      fallback: fakeStore({})
    });
    await chain.runtimeManager.setCredential(apiKey('zai', 'sk-api-9876'));

    expect(await chain.describe('openai')).toEqual({
      provider: 'openai',
      configured: true,
      type: 'api-key',
      hint: '***1234',
      source: 'lib'
    });
    expect(await chain.describe('zai')).toEqual({
      provider: 'zai',
      configured: true,
      type: 'api-key',
      hint: '***9876',
      source: 'api'
    });
    expect(await chain.describe('codex')).toEqual({ provider: 'codex', configured: false });
  });
});

describe('RuntimeCredentialManager', () => {
  it('keeps credentials in memory when no passphrase is configured', async () => {
    const manager = new RuntimeCredentialManager({ env: {} });
    expect(manager.persistent).toBe(false);

    await manager.setCredential(apiKey('zai', 'sk-memory'));
    expect(await manager.getCredential('zai')).toMatchObject({ value: 'sk-memory' });

    await manager.deleteCredential('zai');
    expect(await manager.getCredential('zai')).toBeUndefined();
  });

  it('persists credentials encrypted across instances when a passphrase is configured', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'miaw-ai-'));
    const databasePath = join(directory, 'credentials.db');

    try {
      const manager = new RuntimeCredentialManager({
        databasePath,
        encryptionPassphrase: 'test-passphrase',
        env: {}
      });
      expect(manager.persistent).toBe(true);

      await manager.setCredential({
        provider: 'openai-subscription',
        type: 'oauth',
        value: 'oauth-token-value',
        metadata: { accountId: 'acct-1' }
      });

      const reopened = new RuntimeCredentialManager({
        databasePath,
        encryptionPassphrase: 'test-passphrase',
        env: {}
      });
      expect(await reopened.getCredential('openai-subscription')).toEqual({
        provider: 'openai-subscription',
        type: 'oauth',
        value: 'oauth-token-value',
        metadata: { accountId: 'acct-1' }
      });

      await reopened.deleteCredential('openai-subscription');
      expect(await reopened.getCredential('openai-subscription')).toBeUndefined();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe('maskCredentialValue', () => {
  it('masks all but the last four characters', () => {
    expect(maskCredentialValue('sk-very-secret-key')).toBe('***-key');
  });

  it('handles short and empty values', () => {
    expect(maskCredentialValue('ab')).toBe('***ab');
    expect(maskCredentialValue('')).toBeUndefined();
  });
});

function memoryManager(): RuntimeCredentialManager {
  return new RuntimeCredentialManager({ env: {} });
}
