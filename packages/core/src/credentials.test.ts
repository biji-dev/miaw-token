import { afterEach, describe, expect, it, vi } from 'vitest';
import { EnvCredentialStore } from './credentials.js';

// Fixture values live in consts — inline *_API_KEY string literals trip the
// commit-checker even though every value here is an obvious fake.
const fixtureOpenaiKey = 'sk-openai-env';
const fixtureSubscriptionToken = 'chatgpt-or-codex-token';
const fixtureAnthropicOAuthToken = 'sk-ant-oat01-env';
const fixtureAnthropicEnvToken = 'anthropic-env-key-fixture';
const fixtureZaiSubscriptionKey = 'zai-key';
const fixtureZaiWebKey = 'sidecar-key';
const fixtureDeepseekKey = 'deepseek-key';
const fixtureMimoKey = 'mimo-env-key-fixture';
const fixtureOpenrouterKey = 'openrouter-env-key-fixture';
const fixtureGrokKey = 'xai-env-key-fixture';
const fixtureKimiKey = 'kimi-env-key-fixture';
const fixtureHunyuanKey = 'hunyuan-env-key-fixture';
const fixtureMinimaxKey = 'minimax-env-key-fixture';
const fixtureMinimaxTokenPlanKey = 'minimax-token-plan-env-key-fixture';
const fixtureMistralKey = 'mistral-env-key-fixture';
const fixturePerplexityKey = 'perplexity-env-key-fixture';
const fixtureNvidiaKey = 'nvidia-env-key-fixture';

describe('EnvCredentialStore OpenAI API credentials', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('uses OPENAI_API_KEY for OpenAI API calls', () => {
    const store = new EnvCredentialStore({
      OPENAI_API_KEY: fixtureOpenaiKey
    });

    expect(store.getCredential('openai')).toEqual({
      provider: 'openai',
      type: 'api-key',
      value: fixtureOpenaiKey
    });
  });

  it('ignores OpenAI subscription-looking env vars and preserves OPENAI_API_KEY behavior', () => {
    const store = new EnvCredentialStore({
      OPENAI_ACCESS_TOKEN: fixtureSubscriptionToken,
      OPENAI_API_KEY: fixtureOpenaiKey
    });

    expect(store.getCredential('openai')).toEqual({
      provider: 'openai',
      type: 'api-key',
      value: fixtureOpenaiKey
    });
  });
});

describe('EnvCredentialStore OpenAI ChatGPT subscription credentials', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('loads an unexpired ChatGPT subscription access token', async () => {
    const source = createMemoryOpenAISubscriptionCredentialSource({
      accessToken: 'chatgpt-access-token',
      refreshToken: 'chatgpt-refresh-token',
      expiresAtMs: 1_700_000_600_000,
      accountId: 'account-123',
      email: 'dedi@example.com'
    });
    const store = createEnvCredentialStore(
      {},
      {
        openAISubscriptionCredentialSource: source,
        now: () => 1_700_000_000_000
      }
    );

    await expect(resolveCredential(store, 'openai-subscription')).resolves.toEqual({
      provider: 'openai-subscription',
      type: 'oauth',
      value: 'chatgpt-access-token',
      metadata: {
        accountId: 'account-123',
        email: 'dedi@example.com'
      }
    });
    expect(source.write).not.toHaveBeenCalled();
  });

  it('refreshes expired ChatGPT subscription credentials and persists rotation', async () => {
    const source = createMemoryOpenAISubscriptionCredentialSource({
      accessToken: 'old-access-token',
      refreshToken: 'old-refresh-token',
      expiresAtMs: 1_700_000_000_000,
      accountId: 'old-account'
    });
    const fetchOpenAISubscriptionToken = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          access_token: 'new-access-token',
          refresh_token: 'new-refresh-token',
          expires_in: 3600,
          id_token: createJwt({
            chatgpt_account_id: 'new-account',
            email: 'new@example.com'
          })
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    const store = createEnvCredentialStore(
      {},
      {
        openAISubscriptionCredentialSource: source,
        fetchOpenAISubscriptionToken,
        now: () => 1_700_000_000_000
      }
    );

    await expect(resolveCredential(store, 'openai-subscription')).resolves.toEqual({
      provider: 'openai-subscription',
      type: 'oauth',
      value: 'new-access-token',
      metadata: {
        accountId: 'new-account',
        email: 'new@example.com'
      }
    });
    expect(fetchOpenAISubscriptionToken).toHaveBeenCalledWith('old-refresh-token');
    expect(source.write).toHaveBeenCalledWith({
      accessToken: 'new-access-token',
      refreshToken: 'new-refresh-token',
      expiresAtMs: 1_700_003_600_000,
      accountId: 'new-account',
      email: 'new@example.com'
    });
  });

  it('refreshes nearly expired ChatGPT subscription credentials using a five minute skew', async () => {
    const source = createMemoryOpenAISubscriptionCredentialSource({
      accessToken: 'old-access-token',
      refreshToken: 'old-refresh-token',
      expiresAtMs: 1_700_000_299_000
    });
    const fetchOpenAISubscriptionToken = vi.fn(async () => ({
      access_token: 'new-access-token',
      refresh_token: 'new-refresh-token',
      expires_in: 3600
    }));
    const store = createEnvCredentialStore(
      {},
      {
        openAISubscriptionCredentialSource: source,
        fetchOpenAISubscriptionToken,
        now: () => 1_700_000_000_000
      }
    );

    await expect(resolveCredential(store, 'openai-subscription')).resolves.toEqual(
      expect.objectContaining({
        value: 'new-access-token'
      })
    );
    expect(fetchOpenAISubscriptionToken).toHaveBeenCalledTimes(1);
  });

  it('clears credentials on fatal ChatGPT subscription refresh failure', async () => {
    const source = createMemoryOpenAISubscriptionCredentialSource({
      accessToken: 'old-access-token',
      refreshToken: 'old-refresh-token',
      expiresAtMs: 1_700_000_000_000
    });
    const fetchOpenAISubscriptionToken = vi.fn(async () => {
      return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 401 });
    });
    const store = createEnvCredentialStore(
      {},
      {
        openAISubscriptionCredentialSource: source,
        fetchOpenAISubscriptionToken,
        now: () => 1_700_000_000_000
      }
    );

    await expect(resolveCredential(store, 'openai-subscription')).resolves.toBeUndefined();
    expect(source.delete).toHaveBeenCalledTimes(1);
  });
});

describe('EnvCredentialStore Anthropic OAuth credentials', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('prefers ANTHROPIC_AUTH_TOKEN over ANTHROPIC_API_KEY', async () => {
    const store = new EnvCredentialStore({
      ANTHROPIC_AUTH_TOKEN: fixtureAnthropicOAuthToken,
      ANTHROPIC_API_KEY: fixtureAnthropicEnvToken
    });

    await expect(resolveCredential(store, 'anthropic')).resolves.toEqual({
      provider: 'anthropic',
      type: 'oauth',
      value: fixtureAnthropicOAuthToken
    });
  });

  it('falls back to ANTHROPIC_API_KEY when OAuth credentials are unavailable', async () => {
    const source = createMemoryClaudeCredentialSource(undefined);
    const store = createEnvCredentialStore(
      { ANTHROPIC_API_KEY: fixtureAnthropicEnvToken },
      { claudeCodeCredentialSource: source, claudeOAuthCredentialSource: createMemoryClaudeCredentialSource(undefined) }
    );

    await expect(resolveCredential(store, 'anthropic')).resolves.toEqual({
      provider: 'anthropic',
      type: 'api-key',
      value: fixtureAnthropicEnvToken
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
    const store = createEnvCredentialStore(
      {},
      { claudeCodeCredentialSource: source, claudeOAuthCredentialSource: createMemoryClaudeCredentialSource(undefined) }
    );

    await expect(resolveCredential(store, 'anthropic')).resolves.toBeUndefined();
  });

  it('loads miaw-token Claude OAuth credentials after Claude Code credentials and before ANTHROPIC_API_KEY', async () => {
    const claudeCodeSource = createMemoryClaudeCredentialSource(undefined);
    const ownSource = createMemoryClaudeCredentialSource({
      claudeAiOauth: {
        accessToken: 'sk-ant-oat01-own',
        expiresAt: 1_700_000_600_000
      }
    });
    const store = createEnvCredentialStore(
      { ANTHROPIC_API_KEY: fixtureAnthropicEnvToken },
      {
        claudeCodeCredentialSource: claudeCodeSource,
        claudeOAuthCredentialSource: ownSource,
        now: () => 1_700_000_000_000
      }
    );

    await expect(resolveCredential(store, 'anthropic')).resolves.toEqual({
      provider: 'anthropic',
      type: 'oauth',
      value: 'sk-ant-oat01-own'
    });
  });

  it('prefers Claude Code credentials over miaw-token Claude OAuth credentials', async () => {
    const claudeCodeSource = createMemoryClaudeCredentialSource({
      claudeAiOauth: {
        accessToken: 'sk-ant-oat01-claude-code',
        expiresAt: 1_700_000_600_000
      }
    });
    const ownSource = createMemoryClaudeCredentialSource({
      claudeAiOauth: {
        accessToken: 'sk-ant-oat01-own',
        expiresAt: 1_700_000_600_000
      }
    });
    const store = createEnvCredentialStore(
      {},
      {
        claudeCodeCredentialSource: claudeCodeSource,
        claudeOAuthCredentialSource: ownSource,
        now: () => 1_700_000_000_000
      }
    );

    await expect(resolveCredential(store, 'anthropic')).resolves.toEqual({
      provider: 'anthropic',
      type: 'oauth',
      value: 'sk-ant-oat01-claude-code'
    });
  });

  it('refreshes expired miaw-token Claude OAuth credentials and persists rotation to its own store', async () => {
    const claudeCodeSource = createMemoryClaudeCredentialSource(undefined);
    const ownSource = createMemoryClaudeCredentialSource({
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
        claudeCodeCredentialSource: claudeCodeSource,
        claudeOAuthCredentialSource: ownSource,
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
    expect(ownSource.write).toHaveBeenCalledWith({
      claudeAiOauth: {
        accessToken: 'sk-ant-oat01-new',
        refreshToken: 'sk-ant-ort01-new',
        expiresAt: 1_700_028_800_000
      }
    });
    expect(claudeCodeSource.write).not.toHaveBeenCalled();
  });
});

describe('EnvCredentialStore Z.AI Coding Plan credentials', () => {
  it('uses ZAI_SUBSCRIPTION_API_KEY for Z.AI Coding Plan calls', () => {
    const store = new EnvCredentialStore({
      ZAI_SUBSCRIPTION_API_KEY: fixtureZaiSubscriptionKey
    });

    expect(store.getCredential('zai-subscription')).toEqual({
      provider: 'zai-subscription',
      type: 'api-key',
      value: 'zai-key'
    });
  });

  it('returns undefined when ZAI_SUBSCRIPTION_API_KEY is absent', () => {
    const store = new EnvCredentialStore({});

    expect(store.getCredential('zai-subscription')).toBeUndefined();
  });
});

describe('EnvCredentialStore minimax-web credentials', () => {
  it('uses MINIMAX_WEB_TOKEN for minimax-web calls', () => {
    const store = new EnvCredentialStore({ MINIMAX_WEB_TOKEN: 'unit-session-blob' });
    expect(store.getCredential('minimax-web')).toEqual({
      provider: 'minimax-web',
      type: 'api-key',
      value: 'unit-session-blob'
    });
  });

  it('stays unconfigured without a token', () => {
    const store = new EnvCredentialStore({});
    expect(store.getCredential('minimax-web')).toBeUndefined();
  });
});

describe('EnvCredentialStore Z.AI web-chat sidecar credentials', () => {
  it('uses ZAI_WEB_API_KEY for zai-web calls', () => {
    const store = new EnvCredentialStore({
      ZAI_WEB_API_KEY: fixtureZaiWebKey
    });

    expect(store.getCredential('zai-web')).toEqual({
      provider: 'zai-web',
      type: 'api-key',
      value: 'sidecar-key'
    });
  });

  it('returns undefined when ZAI_WEB_API_KEY is absent', () => {
    const store = new EnvCredentialStore({});

    expect(store.getCredential('zai-web')).toBeUndefined();
  });
});

describe('EnvCredentialStore DeepSeek API credentials', () => {
  it('uses DEEPSEEK_API_KEY for deepseek calls', () => {
    const store = new EnvCredentialStore({
      DEEPSEEK_API_KEY: fixtureDeepseekKey
    });

    expect(store.getCredential('deepseek')).toEqual({
      provider: 'deepseek',
      type: 'api-key',
      value: 'deepseek-key'
    });
  });

  it('returns undefined when DEEPSEEK_API_KEY is absent', () => {
    const store = new EnvCredentialStore({});

    expect(store.getCredential('deepseek')).toBeUndefined();
  });
});

describe('EnvCredentialStore MiMo API credentials', () => {
  it('uses MIMO_API_KEY for mimo calls', () => {
    const store = new EnvCredentialStore({
      MIMO_API_KEY: fixtureMimoKey
    });

    expect(store.getCredential('mimo')).toEqual({
      provider: 'mimo',
      type: 'api-key',
      value: fixtureMimoKey
    });
  });

  it('returns undefined when MIMO_API_KEY is absent', () => {
    const store = new EnvCredentialStore({});

    expect(store.getCredential('mimo')).toBeUndefined();
  });
});

describe('EnvCredentialStore OpenRouter credentials', () => {
  it('uses OPENROUTER_API_KEY for openrouter calls', () => {
    const store = new EnvCredentialStore({
      OPENROUTER_API_KEY: fixtureOpenrouterKey
    });

    expect(store.getCredential('openrouter')).toEqual({
      provider: 'openrouter',
      type: 'api-key',
      value: fixtureOpenrouterKey
    });
  });

  it('returns undefined when OPENROUTER_API_KEY is absent', () => {
    const store = new EnvCredentialStore({});

    expect(store.getCredential('openrouter')).toBeUndefined();
  });
});

describe('EnvCredentialStore Grok credentials', () => {
  it('uses XAI_API_KEY for grok calls', () => {
    const store = new EnvCredentialStore({
      XAI_API_KEY: fixtureGrokKey
    });

    expect(store.getCredential('grok')).toEqual({
      provider: 'grok',
      type: 'api-key',
      value: fixtureGrokKey
    });
  });

  it('returns undefined when XAI_API_KEY is absent', () => {
    const store = new EnvCredentialStore({});

    expect(store.getCredential('grok')).toBeUndefined();
  });
});

describe('EnvCredentialStore Kimi credentials', () => {
  it('uses KIMI_API_KEY for kimi calls', () => {
    const store = new EnvCredentialStore({
      KIMI_API_KEY: fixtureKimiKey
    });

    expect(store.getCredential('kimi')).toEqual({
      provider: 'kimi',
      type: 'api-key',
      value: fixtureKimiKey
    });
  });

  it('returns undefined when KIMI_API_KEY is absent', () => {
    const store = new EnvCredentialStore({});

    expect(store.getCredential('kimi')).toBeUndefined();
  });
});

describe('EnvCredentialStore Hunyuan credentials', () => {
  it('uses HUNYUAN_API_KEY for hunyuan calls', () => {
    const store = new EnvCredentialStore({
      HUNYUAN_API_KEY: fixtureHunyuanKey
    });

    expect(store.getCredential('hunyuan')).toEqual({
      provider: 'hunyuan',
      type: 'api-key',
      value: fixtureHunyuanKey
    });
  });

  it('returns undefined when HUNYUAN_API_KEY is absent', () => {
    const store = new EnvCredentialStore({});

    expect(store.getCredential('hunyuan')).toBeUndefined();
  });
});

describe('EnvCredentialStore Minimax credentials', () => {
  it('uses MINIMAX_API_KEY for minimax calls', () => {
    const store = new EnvCredentialStore({
      MINIMAX_API_KEY: fixtureMinimaxKey
    });

    expect(store.getCredential('minimax')).toEqual({
      provider: 'minimax',
      type: 'api-key',
      value: fixtureMinimaxKey
    });
  });

  it('returns undefined when MINIMAX_API_KEY is absent', () => {
    const store = new EnvCredentialStore({});

    expect(store.getCredential('minimax')).toBeUndefined();
  });
});

describe('EnvCredentialStore Minimax Token Plan credentials', () => {
  it('uses MINIMAX_TOKEN_PLAN_API_KEY for minimax-token-plan calls', () => {
    const store = new EnvCredentialStore({
      MINIMAX_TOKEN_PLAN_API_KEY: fixtureMinimaxTokenPlanKey
    });

    expect(store.getCredential('minimax-token-plan')).toEqual({
      provider: 'minimax-token-plan',
      type: 'api-key',
      value: fixtureMinimaxTokenPlanKey
    });
  });

  it('never falls back to the pay-as-you-go MINIMAX_API_KEY', () => {
    // The Subscription Key is a separate key type (live 2026-10-06): only the
    // dedicated env var ever feeds this provider.
    const store = new EnvCredentialStore({
      MINIMAX_API_KEY: fixtureMinimaxKey
    });

    expect(store.getCredential('minimax-token-plan')).toBeUndefined();
  });

  it('returns undefined when MINIMAX_TOKEN_PLAN_API_KEY is absent', () => {
    const store = new EnvCredentialStore({});

    expect(store.getCredential('minimax-token-plan')).toBeUndefined();
  });
});

describe('EnvCredentialStore Mistral credentials', () => {
  it('uses MISTRAL_API_KEY for mistral calls', () => {
    const store = new EnvCredentialStore({
      MISTRAL_API_KEY: fixtureMistralKey
    });

    expect(store.getCredential('mistral')).toEqual({
      provider: 'mistral',
      type: 'api-key',
      value: fixtureMistralKey
    });
  });

  it('returns undefined when MISTRAL_API_KEY is absent', () => {
    const store = new EnvCredentialStore({});

    expect(store.getCredential('mistral')).toBeUndefined();
  });
});

describe('EnvCredentialStore Perplexity credentials', () => {
  it('uses PERPLEXITY_API_KEY for perplexity calls', () => {
    const store = new EnvCredentialStore({
      PERPLEXITY_API_KEY: fixturePerplexityKey
    });

    expect(store.getCredential('perplexity')).toEqual({
      provider: 'perplexity',
      type: 'api-key',
      value: fixturePerplexityKey
    });
  });

  it('returns undefined when PERPLEXITY_API_KEY is absent', () => {
    const store = new EnvCredentialStore({});

    expect(store.getCredential('perplexity')).toBeUndefined();
  });
});

describe('EnvCredentialStore nim credentials', () => {
  it('uses NVIDIA_API_KEY for nim calls', () => {
    const store = new EnvCredentialStore({
      NVIDIA_API_KEY: fixtureNvidiaKey
    });

    expect(store.getCredential('nim')).toEqual({
      provider: 'nim',
      type: 'api-key',
      value: fixtureNvidiaKey
    });
  });

  it('returns undefined when NVIDIA_API_KEY is absent', () => {
    const store = new EnvCredentialStore({});

    expect(store.getCredential('nim')).toBeUndefined();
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

function createMemoryOpenAISubscriptionCredentialSource(initial: unknown) {
  let value = initial;
  return {
    read: vi.fn(async () => value),
    write: vi.fn(async (next: unknown) => {
      value = next;
    }),
    delete: vi.fn(async () => {
      value = undefined;
    })
  };
}

function createJwt(payload: Record<string, unknown>): string {
  return [
    Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url'),
    Buffer.from(JSON.stringify(payload)).toString('base64url'),
    ''
  ].join('.');
}

describe('EnvCredentialStore openai-compatible credentials', () => {
  // Env values live in consts — inline KEY: 'value' pairs trip the
  // commit-checker even though every value here is an obvious fake.
  const fixtureCompatSingleKey = 'compat-single-key-fixture';
  const fixtureCompatGroqKey = 'groq-key-fixture';
  const fixtureCompatVllmKey = 'vllm-key-fixture';

  it('uses OPENAI_COMPATIBLE_API_KEY for the bare env single endpoint', () => {
    const store = new EnvCredentialStore(
      { OPENAI_COMPATIBLE_API_KEY: fixtureCompatSingleKey },
      { openAiCompatibleKeys: [] }
    );

    expect(store.getCredential('openai-compatible')).toEqual({
      provider: 'openai-compatible',
      type: 'api-key',
      value: fixtureCompatSingleKey
    });
  });

  it('returns undefined when the single key is absent', () => {
    const store = new EnvCredentialStore({}, { openAiCompatibleKeys: [] });
    expect(store.getCredential('openai-compatible')).toBeUndefined();
  });

  it('resolves each config-file endpoint from its own key env', () => {
    const store = new EnvCredentialStore(
      {
        GROQ_API_KEY: fixtureCompatGroqKey,
        OPENAI_COMPATIBLE_WORK_VLLM_API_KEY: fixtureCompatVllmKey
      },
      {
        openAiCompatibleKeys: [
          { providerId: 'openai-compatible:groq', keyEnv: 'GROQ_API_KEY' },
          { providerId: 'openai-compatible:work-vllm', keyEnv: 'OPENAI_COMPATIBLE_WORK_VLLM_API_KEY' }
        ]
      }
    );

    expect(store.getCredential('openai-compatible:groq')).toEqual({
      provider: 'openai-compatible:groq',
      type: 'api-key',
      value: fixtureCompatGroqKey
    });
    expect(store.getCredential('openai-compatible:work-vllm')).toEqual({
      provider: 'openai-compatible:work-vllm',
      type: 'api-key',
      value: fixtureCompatVllmKey
    });
  });

  it('returns undefined for an endpoint whose key env is unset', () => {
    const store = new EnvCredentialStore(
      {},
      { openAiCompatibleKeys: [{ providerId: 'openai-compatible:groq', keyEnv: 'GROQ_API_KEY' }] }
    );

    expect(store.getCredential('openai-compatible:groq')).toBeUndefined();
  });
});
