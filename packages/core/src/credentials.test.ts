import { afterEach, describe, expect, it, vi } from 'vitest';
import { EnvCredentialStore } from './credentials.js';

describe('EnvCredentialStore OpenAI OAuth credentials', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('prefers OPENAI_ACCESS_TOKEN over OPENAI_API_KEY', async () => {
    const store = new EnvCredentialStore({
      OPENAI_ACCESS_TOKEN: 'openai-oauth-env',
      OPENAI_API_KEY: 'sk-openai-env'
    });

    await expect(resolveCredential(store, 'openai')).resolves.toEqual({
      provider: 'openai',
      type: 'oauth',
      value: 'openai-oauth-env'
    });
  });

  it('exchanges OpenAI workload identity credentials before falling back to OPENAI_API_KEY', async () => {
    const fetchOpenAIToken = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          access_token: 'openai-wif-access',
          token_type: 'Bearer',
          expires_in: 3600
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    const store = createEnvCredentialStore(
      {
        OPENAI_WORKLOAD_IDENTITY_SUBJECT_TOKEN: 'external-oidc-jwt',
        OPENAI_WORKLOAD_IDENTITY_PROVIDER_ID: 'wip_test',
        OPENAI_WORKLOAD_IDENTITY_SERVICE_ACCOUNT_ID: 'svc_test',
        OPENAI_API_KEY: 'sk-openai-fallback'
      },
      { fetchOpenAIToken, now: () => 1_700_000_000_000 }
    );

    await expect(resolveCredential(store, 'openai')).resolves.toEqual({
      provider: 'openai',
      type: 'oauth',
      value: 'openai-wif-access'
    });
    expect(fetchOpenAIToken).toHaveBeenCalledWith({
      subjectToken: 'external-oidc-jwt',
      subjectTokenType: 'urn:ietf:params:oauth:token-type:jwt',
      identityProviderId: 'wip_test',
      serviceAccountId: 'svc_test'
    });
  });

  it('reuses cached OpenAI workload identity access tokens before the refresh window', async () => {
    const fetchOpenAIToken = vi.fn(async () => {
      return {
        access_token: 'openai-wif-cached',
        token_type: 'Bearer',
        expires_in: 3600
      };
    });
    const store = createEnvCredentialStore(
      {
        OPENAI_WORKLOAD_IDENTITY_SUBJECT_TOKEN: 'external-oidc-jwt',
        OPENAI_WORKLOAD_IDENTITY_PROVIDER_ID: 'wip_test',
        OPENAI_WORKLOAD_IDENTITY_SERVICE_ACCOUNT_ID: 'svc_test'
      },
      { fetchOpenAIToken, now: () => 1_700_000_000_000 }
    );

    await expect(resolveCredential(store, 'openai')).resolves.toEqual({
      provider: 'openai',
      type: 'oauth',
      value: 'openai-wif-cached'
    });
    await expect(resolveCredential(store, 'openai')).resolves.toEqual({
      provider: 'openai',
      type: 'oauth',
      value: 'openai-wif-cached'
    });
    expect(fetchOpenAIToken).toHaveBeenCalledTimes(1);
  });

  it('re-exchanges OpenAI workload identity credentials inside the refresh window', async () => {
    let now = 1_700_000_000_000;
    const fetchOpenAIToken = vi
      .fn()
      .mockResolvedValueOnce({
        access_token: 'openai-wif-old',
        token_type: 'Bearer',
        expires_in: 3600
      })
      .mockResolvedValueOnce({
        access_token: 'openai-wif-new',
        token_type: 'Bearer',
        expires_in: 3600
      });
    const store = createEnvCredentialStore(
      {
        OPENAI_WORKLOAD_IDENTITY_SUBJECT_TOKEN: 'external-oidc-jwt',
        OPENAI_WORKLOAD_IDENTITY_PROVIDER_ID: 'wip_test',
        OPENAI_WORKLOAD_IDENTITY_SERVICE_ACCOUNT_ID: 'svc_test'
      },
      { fetchOpenAIToken, now: () => now }
    );

    await expect(resolveCredential(store, 'openai')).resolves.toEqual({
      provider: 'openai',
      type: 'oauth',
      value: 'openai-wif-old'
    });

    now = 1_700_003_540_000;

    await expect(resolveCredential(store, 'openai')).resolves.toEqual({
      provider: 'openai',
      type: 'oauth',
      value: 'openai-wif-new'
    });
    expect(fetchOpenAIToken).toHaveBeenCalledTimes(2);
  });

  it('falls back to OPENAI_API_KEY when OpenAI workload identity exchange fails', async () => {
    const fetchOpenAIToken = vi.fn(async () => {
      return new Response(JSON.stringify({ error: 'invalid_request' }), {
        status: 400,
        headers: { 'content-type': 'application/json' }
      });
    });
    const store = createEnvCredentialStore(
      {
        OPENAI_WORKLOAD_IDENTITY_SUBJECT_TOKEN: 'external-oidc-jwt',
        OPENAI_WORKLOAD_IDENTITY_PROVIDER_ID: 'wip_test',
        OPENAI_WORKLOAD_IDENTITY_SERVICE_ACCOUNT_ID: 'svc_test',
        OPENAI_API_KEY: 'sk-openai-fallback'
      },
      { fetchOpenAIToken }
    );

    await expect(resolveCredential(store, 'openai')).resolves.toEqual({
      provider: 'openai',
      type: 'api-key',
      value: 'sk-openai-fallback'
    });
  });

  it('preserves OPENAI_API_KEY fallback behavior', async () => {
    const store = new EnvCredentialStore({
      OPENAI_API_KEY: 'sk-openai-env'
    });

    await expect(resolveCredential(store, 'openai')).resolves.toEqual({
      provider: 'openai',
      type: 'api-key',
      value: 'sk-openai-env'
    });
  });
});

describe('EnvCredentialStore Anthropic OAuth credentials', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('prefers ANTHROPIC_AUTH_TOKEN over ANTHROPIC_API_KEY', async () => {
    const store = new EnvCredentialStore({
      ANTHROPIC_AUTH_TOKEN: 'sk-ant-oat01-env',
      ANTHROPIC_API_KEY: 'sk-ant-api03-env'
    });

    await expect(resolveCredential(store, 'anthropic')).resolves.toEqual({
      provider: 'anthropic',
      type: 'oauth',
      value: 'sk-ant-oat01-env'
    });
  });

  it('falls back to ANTHROPIC_API_KEY when OAuth credentials are unavailable', async () => {
    const source = createMemoryClaudeCredentialSource(undefined);
    const store = createEnvCredentialStore(
      { ANTHROPIC_API_KEY: 'sk-ant-api03-env' },
      { claudeCodeCredentialSource: source }
    );

    await expect(resolveCredential(store, 'anthropic')).resolves.toEqual({
      provider: 'anthropic',
      type: 'api-key',
      value: 'sk-ant-api03-env'
    });
  });

  it('loads an unexpired Claude Code OAuth access token', async () => {
    const source = createMemoryClaudeCredentialSource({
      claudeAiOauth: {
        accessToken: 'sk-ant-oat01-keychain',
        refreshToken: 'sk-ant-ort01-keychain',
        expiresAt: 1_700_000_600_000
      }
    });
    const store = createEnvCredentialStore(
      {},
      {
        claudeCodeCredentialSource: source,
        now: () => 1_700_000_000_000
      }
    );

    await expect(resolveCredential(store, 'anthropic')).resolves.toEqual({
      provider: 'anthropic',
      type: 'oauth',
      value: 'sk-ant-oat01-keychain'
    });
    expect(source.write).not.toHaveBeenCalled();
  });

  it('refreshes expired Claude Code OAuth credentials and persists token rotation', async () => {
    const source = createMemoryClaudeCredentialSource({
      claudeAiOauth: {
        accessToken: 'sk-ant-oat01-old',
        refreshToken: 'sk-ant-ort01-old',
        expiresAt: 1_700_000_000_000
      }
    });
    const fetchToken = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          access_token: 'sk-ant-oat01-new',
          refresh_token: 'sk-ant-ort01-new',
          expires_in: 28_800
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    const store = createEnvCredentialStore(
      {},
      {
        claudeCodeCredentialSource: source,
        fetchToken,
        now: () => 1_700_000_000_000
      }
    );

    await expect(resolveCredential(store, 'anthropic')).resolves.toEqual({
      provider: 'anthropic',
      type: 'oauth',
      value: 'sk-ant-oat01-new'
    });
    expect(fetchToken).toHaveBeenCalledWith('sk-ant-ort01-old');
    expect(source.write).toHaveBeenCalledWith({
      claudeAiOauth: {
        accessToken: 'sk-ant-oat01-new',
        refreshToken: 'sk-ant-ort01-new',
        expiresAt: 1_700_028_800_000
      }
    });
  });

  it('ignores malformed Claude Code credentials', async () => {
    const source = createMemoryClaudeCredentialSource({ claudeAiOauth: {} });
    const store = createEnvCredentialStore({}, { claudeCodeCredentialSource: source });

    await expect(resolveCredential(store, 'anthropic')).resolves.toBeUndefined();
  });
});

function createEnvCredentialStore(
  env: Record<string, string | undefined>,
  options: Record<string, unknown>
): EnvCredentialStore {
  return new (EnvCredentialStore as new (
    env: Record<string, string | undefined>,
    options: Record<string, unknown>
  ) => EnvCredentialStore)(env, options);
}

async function resolveCredential(store: EnvCredentialStore, provider: string) {
  return await Promise.resolve(store.getCredential(provider));
}

function createMemoryClaudeCredentialSource(initial: unknown) {
  let value = initial;
  return {
    read: vi.fn(async () => value),
    write: vi.fn(async (next: unknown) => {
      value = next;
    })
  };
}
