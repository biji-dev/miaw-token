import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import { buildServer as buildServerBase, readServerOptionsFromEnv } from './index.js';
import {
  DeepseekProvider,
  MinimaxProvider,
  OpenAICompatibleProvider,
  OpenrouterProvider,
  type CredentialStore,
  type ProviderAdapter,
  type ProviderChatCompletionChunk,
  type ProviderStreamEvent
} from '@miaw-token/core';

// The default fallback credential store reads the host process env and the
// macOS Keychain — including a live refresh of the developer's Claude Code
// token when the stored one is expired. Offline tests must reach neither:
// every server in this file builds against this no-op fallback instead, so
// anthropic's place in the default dynamic-sync list resolves instantly and
// never spawns `security` or hits the network. Tests that need credentials
// pass their own `credentials` map or override the fallback explicitly.
const hermeticFallbackStore: CredentialStore = {
  async getCredential() {
    return undefined;
  }
};

function buildServer(options: Parameters<typeof buildServerBase>[0] = {}) {
  return buildServerBase(
    options.fallbackCredentialStore
      ? options
      : { ...options, fallbackCredentialStore: hermeticFallbackStore }
  );
}

const latestOpenAIModelIds = ['coding-fast', 'openai/gpt-6-astra'];
const latestAnthropicModelIds = [
  'anthropic/claude-fable-5-1',
  'anthropic/claude-opus-5-5',
  'anthropic/claude-sonnet-5-5',
  'anthropic/claude-haiku-5-5'
];
const latestModelIds = [...latestOpenAIModelIds, ...latestAnthropicModelIds];

describe('server compatibility endpoints', () => {
  it('serves health checks without auth', async () => {
    const app = buildServer({ gatewayApiKeys: ['local-key'] });

    const response = await app.inject({
      method: 'GET',
      url: '/healthz'
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ ok: true });
  });

  it('rejects /v1 requests without a gateway API key', async () => {
    const app = buildServer({ gatewayApiKeys: ['local-key'] });

    const response = await app.inject({
      method: 'GET',
      url: '/v1/models'
    });

    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({
      error: {
        message: 'Missing or invalid gateway API key',
        type: 'authentication_error',
        code: 'invalid_api_key'
      }
    });
  });

  it('returns all latest model aliases with auth', async () => {
    const app = buildServer({ gatewayApiKeys: ['local-key'] });

    const response = await app.inject({
      method: 'GET',
      url: '/v1/models',
      headers: { authorization: 'Bearer local-key' }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(
      expect.objectContaining({
        object: 'list',
        data: expect.arrayContaining(
          latestModelIds.map((id) => expect.objectContaining({ id, object: 'model' }))
        )
      })
    );
  });

  it('returns Codex subscription model aliases only when enabled', async () => {
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      enableCodexProvider: true
    });

    const response = await app.inject({
      method: 'GET',
      url: '/v1/models',
      headers: { authorization: 'Bearer local-key' }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'coding-fast-subscription', owned_by: 'codex' }),
        expect.objectContaining({ id: 'codex/gpt-6.1-sol', owned_by: 'codex' })
      ])
    );
  });

  it('returns direct ChatGPT subscription model aliases only when enabled', async () => {
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      enableOpenAISubscriptionProvider: true
    });

    const response = await app.inject({
      method: 'GET',
      url: '/v1/models',
      headers: { authorization: 'Bearer local-key' }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'chatgpt/gpt-6.1-sol', owned_by: 'openai-subscription' }),
        expect.objectContaining({
          id: 'coding-fast-direct-subscription',
          owned_by: 'openai-subscription'
        })
      ])
    );
  });

  it('returns Z.AI subscription model aliases only when enabled', async () => {
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      enableZaiSubscriptionProvider: true
    });

    const response = await app.inject({
      method: 'GET',
      url: '/v1/models',
      headers: { authorization: 'Bearer local-key' }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'zai/glm-5.3', owned_by: 'zai-subscription' }),
        expect.objectContaining({ id: 'zai/glm-5.3-flash', owned_by: 'zai-subscription' }),
        expect.objectContaining({ id: 'coding-fast-glm', owned_by: 'zai-subscription' })
      ])
    );
  });

  it('reads ENABLE_CODEX_PROVIDER from environment options', () => {
    expect(
      readServerOptionsFromEnv({
        AGGREGATOR_API_KEYS: 'local-key',
        ENABLE_CODEX_PROVIDER: 'true'
      })
    ).toEqual(
      expect.objectContaining({
        gatewayApiKeys: ['local-key'],
        enableCodexProvider: true
      })
    );
  });

  it('enables optional providers by default and honors explicit opt-outs', () => {
    const defaults = readServerOptionsFromEnv({ AGGREGATOR_API_KEYS: 'local-key' });
    expect(defaults.enableCodexProvider).toBe(true);
    expect(defaults.enableOpenAISubscriptionProvider).toBe(true);
    expect(defaults.enableZaiSubscriptionProvider).toBe(true);
    expect(defaults.enableZaiWebProvider).toBe(true);
    expect(defaults.enableOpenAISubscriptionImageProvider).toBe(false);
    expect(defaults.enableOpenrouterProvider).toBe(true);
    expect(defaults.enableGrokProvider).toBe(true);
    expect(defaults.enableGrokWebProvider).toBe(true);
    expect(defaults.enableKimiProvider).toBe(true);
    expect(defaults.enableHunyuanProvider).toBe(true);
    expect(defaults.enableMinimaxProvider).toBe(true);
    expect(defaults.enableMinimaxTokenPlanProvider).toBe(true);
    expect(defaults.enableMistralProvider).toBe(true);
    expect(defaults.enableNvidiaProvider).toBe(true);
    expect(defaults.enableGeminiProvider).toBe(true);
    expect(defaults.enableZaiProvider).toBe(true);

    const optedOut = readServerOptionsFromEnv({
      AGGREGATOR_API_KEYS: 'local-key',
      ENABLE_CODEX_PROVIDER: 'false',
      ENABLE_OPENAI_SUBSCRIPTION_PROVIDER: 'false',
      ENABLE_ZAI_SUBSCRIPTION_PROVIDER: 'false',
      ENABLE_ZAI_WEB_PROVIDER: 'false',
      ENABLE_OPENROUTER_PROVIDER: 'false',
      ENABLE_GROK_PROVIDER: 'false',
      ENABLE_GROK_WEB_PROVIDER: 'false',
      ENABLE_KIMI_PROVIDER: 'false',
      ENABLE_HUNYUAN_PROVIDER: 'false',
      ENABLE_MINIMAX_PROVIDER: 'false',
      ENABLE_MINIMAX_TOKEN_PLAN_PROVIDER: 'false',
      ENABLE_MISTRAL_PROVIDER: 'false',
      ENABLE_NVIDIA_PROVIDER: 'false',
      ENABLE_GEMINI_PROVIDER: 'false',
      ENABLE_ZAI_PROVIDER: 'false'
    });
    expect(optedOut.enableCodexProvider).toBe(false);
    expect(optedOut.enableOpenAISubscriptionProvider).toBe(false);
    expect(optedOut.enableZaiSubscriptionProvider).toBe(false);
    expect(optedOut.enableZaiWebProvider).toBe(false);
    expect(optedOut.enableOpenrouterProvider).toBe(false);
    expect(optedOut.enableGrokProvider).toBe(false);
    expect(optedOut.enableGrokWebProvider).toBe(false);
    expect(optedOut.enableKimiProvider).toBe(false);
    expect(optedOut.enableHunyuanProvider).toBe(false);
    expect(optedOut.enableMinimaxProvider).toBe(false);
    expect(optedOut.enableMinimaxTokenPlanProvider).toBe(false);
    expect(optedOut.enableMistralProvider).toBe(false);
    expect(optedOut.enableNvidiaProvider).toBe(false);
    expect(optedOut.enableGeminiProvider).toBe(false);
    expect(optedOut.enableZaiProvider).toBe(false);
  });

  it('registers perplexity by default and leaves it unregistered under ENABLE_PERPLEXITY_PROVIDER=false', async () => {
    const defaulted = buildServer(readServerOptionsFromEnv({ AGGREGATOR_API_KEYS: 'local-key' }));
    const defaultResponse = await defaulted.inject({
      method: 'GET',
      url: '/v1/ai/providers',
      headers: { authorization: 'Bearer local-key' }
    });
    expect(defaultResponse.statusCode).toBe(200);
    const defaultById = Object.fromEntries(
      defaultResponse.json().providers.map((provider: { id: string }) => [provider.id, provider])
    );
    expect(defaultById.perplexity.enabled).toBe(true);
    expect(defaultById.perplexity.models.map((model: { id: string }) => model.id)).toEqual(
      expect.arrayContaining([
        'perplexity/perplexity/kimi-k3',
        'perplexity/perplexity/glm-5.3',
        'perplexity/perplexity/glm-5.3-flash',
        'perplexity/perplexity/nemotron-3.5-super-120b-a12b'
      ])
    );

    const optedOut = buildServer(
      readServerOptionsFromEnv({
        AGGREGATOR_API_KEYS: 'local-key',
        ENABLE_PERPLEXITY_PROVIDER: 'false'
      })
    );
    const optedOutResponse = await optedOut.inject({
      method: 'GET',
      url: '/v1/ai/providers',
      headers: { authorization: 'Bearer local-key' }
    });
    expect(optedOutResponse.statusCode).toBe(200);
    const optedOutById = Object.fromEntries(
      optedOutResponse.json().providers.map((provider: { id: string }) => [provider.id, provider])
    );
    expect(optedOutById.perplexity.enabled).toBe(false);
    expect(optedOutById.perplexity.models).toEqual([]);
  });

  it('reads ENABLE_OPENAI_SUBSCRIPTION_PROVIDER from environment options', () => {
    expect(
      readServerOptionsFromEnv({
        AGGREGATOR_API_KEYS: 'local-key',
        ENABLE_OPENAI_SUBSCRIPTION_PROVIDER: 'true'
      })
    ).toEqual(
      expect.objectContaining({
        gatewayApiKeys: ['local-key'],
        enableOpenAISubscriptionProvider: true
      })
    );
  });

  it('reads ENABLE_OPENAI_SUBSCRIPTION_IMAGE_PROVIDER from environment options', () => {
    expect(
      readServerOptionsFromEnv({
        AGGREGATOR_API_KEYS: 'local-key',
        ENABLE_OPENAI_SUBSCRIPTION_IMAGE_PROVIDER: 'true'
      })
    ).toEqual(
      expect.objectContaining({
        gatewayApiKeys: ['local-key'],
        enableOpenAISubscriptionImageProvider: true
      })
    );
  });

  it('reads ENABLE_ZAI_SUBSCRIPTION_PROVIDER from environment options', () => {
    expect(
      readServerOptionsFromEnv({
        AGGREGATOR_API_KEYS: 'local-key',
        ENABLE_ZAI_SUBSCRIPTION_PROVIDER: 'true'
      })
    ).toEqual(
      expect.objectContaining({
        gatewayApiKeys: ['local-key'],
        enableZaiSubscriptionProvider: true
      })
    );
  });

  it('reads ENABLE_ZAI_WEB_PROVIDER and ZAI_WEB_BASE_URL from environment options', () => {
    expect(
      readServerOptionsFromEnv({
        AGGREGATOR_API_KEYS: 'local-key',
        ENABLE_ZAI_WEB_PROVIDER: 'true',
        ZAI_WEB_BASE_URL: 'http://127.0.0.1:9099/v1'
      })
    ).toEqual(
      expect.objectContaining({
        gatewayApiKeys: ['local-key'],
        enableZaiWebProvider: true,
        zaiWebBaseUrl: 'http://127.0.0.1:9099/v1'
      })
    );
  });

  it('reads ENABLE_OPENROUTER_PROVIDER and OPENROUTER_BASE_URL from environment options', () => {
    expect(
      readServerOptionsFromEnv({
        AGGREGATOR_API_KEYS: 'local-key',
        ENABLE_OPENROUTER_PROVIDER: 'true',
        OPENROUTER_BASE_URL: 'https://openrouter.test/api/v1'
      })
    ).toEqual(
      expect.objectContaining({
        gatewayApiKeys: ['local-key'],
        enableOpenrouterProvider: true,
        openrouterBaseUrl: 'https://openrouter.test/api/v1'
      })
    );
  });

  it('reads ENABLE_GROK_WEB_PROVIDER and GROK_WEB_BASE_URL from environment options', () => {
    expect(
      readServerOptionsFromEnv({
        AGGREGATOR_API_KEYS: 'local-key',
        ENABLE_GROK_WEB_PROVIDER: 'true',
        GROK_WEB_BASE_URL: 'https://grok.example'
      })
    ).toEqual(
      expect.objectContaining({
        gatewayApiKeys: ['local-key'],
        enableGrokWebProvider: true,
        grokWebBaseUrl: 'https://grok.example'
      })
    );
  });

  it('reads ENABLE_MINIMAX_WEB_PROVIDER and MINIMAX_WEB_BASE_URL from environment options', () => {
    expect(
      readServerOptionsFromEnv({
        AGGREGATOR_API_KEYS: 'local-key',
        ENABLE_MINIMAX_WEB_PROVIDER: 'true',
        MINIMAX_WEB_BASE_URL: 'https://agent.minimax.example'
      })
    ).toEqual(
      expect.objectContaining({
        gatewayApiKeys: ['local-key'],
        enableMinimaxWebProvider: true,
        minimaxWebBaseUrl: 'https://agent.minimax.example'
      })
    );
  });

  it('reads the *_ANTHROPIC_BASE_URL overrides for deepseek, kimi, and minimax', () => {
    expect(
      readServerOptionsFromEnv({
        AGGREGATOR_API_KEYS: 'local-key',
        DEEPSEEK_ANTHROPIC_BASE_URL: 'https://deepseek-anthropic.test/anthropic',
        KIMI_ANTHROPIC_BASE_URL: 'https://moonshot-anthropic.test/anthropic',
        MINIMAX_ANTHROPIC_BASE_URL: 'https://minimax-anthropic.test/anthropic',
        MINIMAX_TOKEN_PLAN_BASE_URL: 'https://minimax-token-plan.test/v1',
        MINIMAX_TOKEN_PLAN_ANTHROPIC_BASE_URL: 'https://minimax-token-plan.test/anthropic',
        MINIMAX_TOKEN_PLAN_REMAINS_URL: 'https://minimax-token-plan.test/v1/token_plan/remains'
      })
    ).toEqual(
      expect.objectContaining({
        deepseekAnthropicBaseUrl: 'https://deepseek-anthropic.test/anthropic',
        kimiAnthropicBaseUrl: 'https://moonshot-anthropic.test/anthropic',
        minimaxAnthropicBaseUrl: 'https://minimax-anthropic.test/anthropic',
        minimaxTokenPlanBaseUrl: 'https://minimax-token-plan.test/v1',
        minimaxTokenPlanAnthropicBaseUrl: 'https://minimax-token-plan.test/anthropic',
        minimaxTokenPlanRemainsUrl: 'https://minimax-token-plan.test/v1/token_plan/remains'
      })
    );
  });

  it('wires the minimax-web renewal write-back only for a session blob credential', () => {
    const unconfigured = readServerOptionsFromEnv({
      AGGREGATOR_API_KEYS: 'local-key'
    });
    expect(unconfigured.minimaxWebOnTokenRefreshed).toBeUndefined();

    const bareToken = readServerOptionsFromEnv({
      AGGREGATOR_API_KEYS: 'local-key',
      MINIMAX_WEB_TOKEN: 'bare-pasted-jwt'
    });
    expect(bareToken.minimaxWebOnTokenRefreshed).toBeUndefined();

    const blob = readServerOptionsFromEnv({
      AGGREGATOR_API_KEYS: 'local-key',
      MINIMAX_WEB_TOKEN: JSON.stringify({
        token: 'unit-header-jwt',
        fingerprint: { user_id: '445281245298540549' }
      })
    });
    expect(typeof blob.minimaxWebOnTokenRefreshed).toBe('function');
  });

  it('reads ENABLE_KIMI_WEB_PROVIDER and KIMI_WEB_BASE_URL from environment options', () => {
    expect(
      readServerOptionsFromEnv({
        AGGREGATOR_API_KEYS: 'local-key',
        ENABLE_KIMI_WEB_PROVIDER: 'true',
        KIMI_WEB_BASE_URL: 'https://kimi.example'
      })
    ).toEqual(
      expect.objectContaining({
        gatewayApiKeys: ['local-key'],
        enableKimiWebProvider: true,
        kimiWebBaseUrl: 'https://kimi.example'
      })
    );
  });

  it('wires the kimi-web token write-back only for a session blob credential', () => {
    const unconfigured = readServerOptionsFromEnv({
      AGGREGATOR_API_KEYS: 'local-key'
    });
    expect(unconfigured.kimiWebOnTokenRefreshed).toBeUndefined();

    const bareToken = readServerOptionsFromEnv({
      AGGREGATOR_API_KEYS: 'local-key',
      KIMI_WEB_TOKEN: 'bare-pasted-token'
    });
    expect(bareToken.kimiWebOnTokenRefreshed).toBeUndefined();

    const blob = readServerOptionsFromEnv({
      AGGREGATOR_API_KEYS: 'local-key',
      KIMI_WEB_TOKEN: JSON.stringify({
        refreshToken: 'unit-refresh',
        deviceId: '7000000000000000000'
      })
    });
    expect(typeof blob.kimiWebOnTokenRefreshed).toBe('function');
  });

  it('mounts the grok-web resident agent only when a session blob exists', () => {
    const unconfigured = readServerOptionsFromEnv({
      AGGREGATOR_API_KEYS: 'local-key',
      GROK_WEB_PROFILE_DIR: '/nonexistent/miaw-grok-test-profile'
    });
    expect(unconfigured.grokWebBrowserTransport).toBeUndefined();
    expect(unconfigured.grokWebFetch).toBeUndefined();

    // A profile without a session blob is NOT enough: grok.com's sso cookies
    // are session-scoped and never persist to disk, so the agent must seed
    // from GROK_WEB_SESSION on every launch (live 2026-10-04).
    const profileOnly = readServerOptionsFromEnv({
      AGGREGATOR_API_KEYS: 'local-key',
      GROK_WEB_PROFILE_DIR: '/nonexistent/miaw-grok-test-profile'
    });
    expect(profileOnly.grokWebBrowserTransport).toBeUndefined();

    const configured = readServerOptionsFromEnv({
      AGGREGATOR_API_KEYS: 'local-key',
      GROK_WEB_PROFILE_DIR: '/nonexistent/miaw-grok-test-profile',
      GROK_WEB_SESSION: '{"ssoToken":"unit-sso","userId":"00000000-0000-4000-8000-000000000000"}'
    });
    expect(configured.grokWebBrowserTransport).toBe(true);
    expect(typeof configured.grokWebFetch).toBe('function');
    expect(typeof configured.grokWebBrowserReady).toBe('function');
    // Constructing the agent never launches a browser; the first real
    // generation does.
    expect(configured.grokWebBrowserReady?.()).toBe(false);
  });

  it('mounts the chatgpt/gemini resident agents with cold-browser model listing', async () => {
    const unconfigured = readServerOptionsFromEnv({
      AGGREGATOR_API_KEYS: 'local-key',
      CHATGPT_WEB_PROFILE_DIR: '/nonexistent/miaw-chatgpt-test-profile',
      GEMINI_WEB_PROFILE_DIR: '/nonexistent/miaw-gemini-test-profile'
    });
    expect(unconfigured.chatgptWebBrowserTransport).toBeUndefined();
    expect(unconfigured.geminiWebBrowserTransport).toBeUndefined();

    // chatgpt-web seeds from CHATGPT_WEB_SESSION; gemini-web just needs the
    // login profile directory to exist. Neither constructor may launch the
    // browser — the browserReady flags start false so model listings skip
    // until the first real generation warms them up.
    const geminiProfile = await mkdtemp(join(tmpdir(), 'miaw-gemini-reader-'));
    try {
      const configured = readServerOptionsFromEnv({
        AGGREGATOR_API_KEYS: 'local-key',
        CHATGPT_WEB_PROFILE_DIR: '/nonexistent/miaw-chatgpt-test-profile',
        CHATGPT_WEB_SESSION: '{"sessionToken":"unit-token"}',
        GEMINI_WEB_PROFILE_DIR: geminiProfile
      });
      expect(configured.chatgptWebBrowserTransport).toBe(true);
      expect(typeof configured.chatgptWebFetch).toBe('function');
      expect(typeof configured.chatgptWebBrowserReady).toBe('function');
      expect(configured.chatgptWebBrowserReady?.()).toBe(false);
      expect(configured.geminiWebBrowserTransport).toBe(true);
      expect(typeof configured.geminiWebFetch).toBe('function');
      expect(typeof configured.geminiWebBrowserReady).toBe('function');
      expect(configured.geminiWebBrowserReady?.()).toBe(false);
    } finally {
      await rm(geminiProfile, { recursive: true, force: true });
    }
  });

  it('serves per-provider key credit status', async () => {
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      providers: {
        openrouter: {
          id: 'openrouter',
          keyStatus: async () => ({ label: 'fixture-label', usage: 1.25, limit: 10, isFreeTier: false })
        }
      }
    });

    const denied = await app.inject({
      method: 'GET',
      url: '/v1/ai/providers/openrouter/key-status'
    });
    expect(denied.statusCode).toBe(401);

    const response = await app.inject({
      method: 'GET',
      url: '/v1/ai/providers/openrouter/key-status',
      headers: { authorization: 'Bearer local-key' }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      provider: 'openrouter',
      keyStatus: { label: 'fixture-label', usage: 1.25, limit: 10, isFreeTier: false }
    });
  });

  it('passes the keyStatus detail line through the response schema', async () => {
    // Live seam found 2026-10-06: fast-json-stringify silently drops fields
    // the schema does not declare — the MiniMax Token Plan's quota-window
    // detail line disappeared from this route until detail was whitelisted.
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      providers: {
        'minimax-token-plan': {
          id: 'minimax-token-plan',
          keyStatus: async () => ({
            usage: 1,
            limit: 100,
            detail: '5h window 99% left (resets 2026-10-06 17:27 UTC) · weekly 99% left'
          })
        }
      }
    });

    const response = await app.inject({
      method: 'GET',
      url: '/v1/ai/providers/minimax-token-plan/key-status',
      headers: { authorization: 'Bearer local-key' }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      provider: 'minimax-token-plan',
      keyStatus: {
        usage: 1,
        limit: 100,
        detail: '5h window 99% left (resets 2026-10-06 17:27 UTC) · weekly 99% left'
      }
    });
  });

  it('answers 501 for providers without a key-status surface and 404 for unknown ones', async () => {
    const app = buildServer({ gatewayApiKeys: ['local-key'] });

    const unsupported = await app.inject({
      method: 'GET',
      url: '/v1/ai/providers/openai/key-status',
      headers: { authorization: 'Bearer local-key' }
    });
    expect(unsupported.statusCode).toBe(501);

    const unknown = await app.inject({
      method: 'GET',
      url: '/v1/ai/providers/not-a-provider/key-status',
      headers: { authorization: 'Bearer local-key' }
    });
    expect(unknown.statusCode).toBe(404);
  });

  it.each(latestOpenAIModelIds)('serves OpenAI-compatible chat completions for %s', async (model) => {
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      providers: {
        openai: {
          id: 'openai',
          async chatCompletion(request) {
            return {
              id: 'chatcmpl_test',
              model: request.model,
              content: `hello from ${request.model}`
            };
          }
        }
      }
    });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { authorization: 'Bearer local-key' },
      payload: {
        model,
        messages: [{ role: 'user', content: 'hello' }]
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(
      expect.objectContaining({
        object: 'chat.completion',
        choices: [
          expect.objectContaining({
            message: expect.objectContaining({
              content: expect.stringMatching(/^hello from (gpt-6\.1-sol|gpt-6-astra)$/)
            })
          })
        ]
      })
    );
  });

  // The bridge surface: anthropic/claude-* ids on /v1/chat/completions and
  // /v1/responses, served by the REAL AnthropicProvider (spec 30's
  // anthropic-chat-bridge) behind a stubbed global fetch — these tests pin the
  // translated upstream request shape, so no fake provider is injected.
  describe('anthropic chat-bridge surface (real provider, stubbed upstream)', () => {
    afterEach(() => {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    });

    const ANTHROPIC_MESSAGES_URL = 'https://api.anthropic.com/v1/messages';

    // Verbatim Anthropic Messages SSE lifecycle: message_start (usage with
    // cache fields → prompt 12+3+5=20), one thinking delta, text deltas
    // 'Hel'+'lo', message_delta end_turn output_tokens 7, message_stop.
    const ANTHROPIC_SSE_FIXTURE = `event: message_start
data: {"type":"message_start","message":{"id":"msg_srv_01","type":"message","role":"assistant","model":"claude-sonnet-5-5","content":[],"stop_reason":null,"usage":{"input_tokens":12,"output_tokens":1,"cache_creation_input_tokens":3,"cache_read_input_tokens":5}}}

event: content_block_start
data: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}

event: content_block_delta
data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"pondering"}}

event: content_block_stop
data: {"type":"content_block_stop","index":0}

event: content_block_start
data: {"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}

event: content_block_delta
data: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Hel"}}

event: content_block_delta
data: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"lo"}}

event: content_block_stop
data: {"type":"content_block_stop","index":1}

event: message_delta
data: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":7}}

event: message_stop
data: {"type":"message_stop"}
`;

    function buildBridgeServer() {
      return buildServer({
        gatewayApiKeys: ['local-key'],
        // Static catalogs only — the constructor's dynamic-model sync would
        // otherwise race this fetch mock with a GET /models call.
        dynamicModelProviders: [],
        // Lib-tier credential (zai-web sidecar precedent): hermetic, never
        // consults process env or the OS keychain; arrives as x-api-key.
        credentials: {
          anthropic: { provider: 'anthropic', type: 'api-key', value: 'sk-ant-local-test' }
        }
      });
    }

    function stubAnthropicJsonFetch(): ReturnType<typeof vi.fn> {
      return vi.fn(async () =>
        new Response(
          JSON.stringify({
            id: 'msg_srv_01',
            type: 'message',
            role: 'assistant',
            model: 'claude-sonnet-5-5',
            content: [{ type: 'text', text: 'hi there' }],
            stop_reason: 'end_turn',
            usage: { input_tokens: 9, output_tokens: 3 }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      );
    }

    it('serves anthropic/claude-* chat completions with the request translated to Messages', async () => {
      const fetchMock = stubAnthropicJsonFetch();
      vi.stubGlobal('fetch', fetchMock);
      const app = buildBridgeServer();

      const response = await app.inject({
        method: 'POST',
        url: '/v1/chat/completions',
        headers: { authorization: 'Bearer local-key' },
        payload: {
          model: 'anthropic/claude-sonnet-5-5',
          messages: [
            { role: 'system', content: 'Be terse.' },
            { role: 'user', content: 'hello' }
          ]
        }
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(
        expect.objectContaining({
          object: 'chat.completion',
          model: 'claude-sonnet-5-5',
          choices: [
            expect.objectContaining({
              message: expect.objectContaining({ content: 'hi there' })
            })
          ],
          usage: { prompt_tokens: 9, completion_tokens: 3 }
        })
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledWith(
        ANTHROPIC_MESSAGES_URL,
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({ 'x-api-key': 'sk-ant-local-test' })
        })
      );
      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      // Exact body: system hoisted to the top-level string, max_tokens
      // defaulted, no temperature/thinking/stream keys.
      expect(JSON.parse(String(init.body))).toEqual({
        model: 'claude-sonnet-5-5',
        max_tokens: 4096,
        system: 'Be terse.',
        messages: [{ role: 'user', content: 'hello' }]
      });
    });

    it('streams anthropic/claude-* chat completions from the Messages SSE lifecycle', async () => {
      const fetchMock = vi.fn(async () =>
        new Response(ANTHROPIC_SSE_FIXTURE, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' }
        })
      );
      vi.stubGlobal('fetch', fetchMock);
      const app = buildBridgeServer();

      const response = await app.inject({
        method: 'POST',
        url: '/v1/chat/completions',
        headers: { authorization: 'Bearer local-key' },
        payload: {
          model: 'anthropic/claude-sonnet-5-5',
          stream: true,
          messages: [{ role: 'user', content: 'hello' }]
        }
      });

      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toContain('text/event-stream');

      const frames = response.body
        .split('\n\n')
        .filter((frame) => frame.startsWith('data: ') && !frame.includes('[DONE]'))
        .map((frame) => JSON.parse(frame.slice('data: '.length)));
      expect(frames.length).toBe(5);
      // message_start role chunk first; every frame shares the upstream id.
      expect(frames[0]).toMatchObject({
        id: 'msg_srv_01',
        object: 'chat.completion.chunk',
        choices: [{ delta: { role: 'assistant', content: '' }, finish_reason: null }]
      });
      expect(new Set(frames.map((frame) => frame.id))).toEqual(new Set(['msg_srv_01']));
      // Thinking delta rides reasoning_content (deepseek/nim convention).
      expect(response.body).toContain('"reasoning_content":"pondering"');
      expect(response.body).toContain('"content":"Hel"');
      expect(response.body).toContain('"content":"lo"');
      // Final frame: joined content is NOT re-sent, mapped stop reason, and
      // usage with cache tokens summed into prompt_tokens.
      expect(frames[frames.length - 1]).toEqual({
        id: 'msg_srv_01',
        object: 'chat.completion.chunk',
        created: expect.any(Number),
        model: 'claude-sonnet-5-5',
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        usage: { prompt_tokens: 20, completion_tokens: 7 }
      });
      expect(response.body.trim().endsWith('data: [DONE]')).toBe(true);

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(JSON.parse(String(init.body)).stream).toBe(true);
    });

    it('emulates /v1/responses for anthropic/claude-* through the chat bridge', async () => {
      const fetchMock = stubAnthropicJsonFetch();
      vi.stubGlobal('fetch', fetchMock);
      const app = buildBridgeServer();

      const response = await app.inject({
        method: 'POST',
        url: '/v1/responses',
        headers: { authorization: 'Bearer local-key' },
        payload: {
          model: 'anthropic/claude-sonnet-5-5',
          input: 'Reply with the single word: pong'
        }
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(
        expect.objectContaining({
          object: 'response',
          status: 'completed',
          model: 'claude-sonnet-5-5',
          output_text: 'hi there'
        })
      );
      // The responses-via-chat emulation carries the bridge upstream.
      expect(fetchMock).toHaveBeenCalledWith(
        ANTHROPIC_MESSAGES_URL,
        expect.objectContaining({ method: 'POST' })
      );
      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(JSON.parse(String(init.body)).messages).toEqual([
        { role: 'user', content: 'Reply with the single word: pong' }
      ]);
    });

    it('propagates an upstream Anthropic failure honestly instead of masking it', async () => {
      const fetchMock = vi.fn(async () =>
        new Response(
          JSON.stringify({
            type: 'error',
            error: { type: 'invalid_request_error', message: 'low credits' }
          }),
          { status: 400, headers: { 'content-type': 'application/json' } }
        )
      );
      vi.stubGlobal('fetch', fetchMock);
      const app = buildBridgeServer();

      const response = await app.inject({
        method: 'POST',
        url: '/v1/chat/completions',
        headers: { authorization: 'Bearer local-key' },
        payload: {
          model: 'anthropic/claude-sonnet-5-5',
          messages: [{ role: 'user', content: 'hello' }]
        }
      });

      // Plain vendor failures ride the gateway's generic 500 branch (not an
      // AggregatorError): readProviderError frames them as
      // "Provider request failed (status): body" and the JSON envelope
      // preserves that message verbatim — the vendor error is never masked.
      // The "(400)" below is the UPSTREAM status inside the message; the
      // HTTP envelope itself is deliberately 500 (architect-confirmed).
      expect(response.statusCode).toBe(500);
      const envelope = response.json();
      expect(envelope.error.type).toBe('server_error');
      expect(envelope.error.message).toContain('Provider request failed (400)');
      expect(envelope.error.message).toContain('low credits');
    });
  });

  describe('perplexity Responses bridge (real provider, stubbed upstream)', () => {
    afterEach(() => {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    });

    const PERPLEXITY_RESPONSES_URL = 'https://api.perplexity.ai/v1/responses';

    // Verbatim Agent API POST /responses payload (live shape 2026-10-08): a
    // resp_ id, one message output item carrying output_text, usage in
    // input/output_tokens.
    const PERPLEXITY_RESPONSE_FIXTURE = {
      id: 'resp_0b6f2e6d',
      object: 'response',
      model: 'perplexity/glm-5.3-flash',
      status: 'completed',
      output: [
        {
          type: 'message',
          id: 'msg_0a4c9e11',
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'output_text', text: 'pong from perplexity', annotations: [] }]
        }
      ],
      incomplete_details: null,
      usage: { input_tokens: 37, output_tokens: 36, total_tokens: 73 }
    };

    it('serves perplexity/perplexity/* chat completions translated to Responses upstream', async () => {
      const fetchMock = vi.fn(async () =>
        new Response(JSON.stringify(PERPLEXITY_RESPONSE_FIXTURE), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
      );
      vi.stubGlobal('fetch', fetchMock);
      const app = buildServer({
        gatewayApiKeys: ['local-key'],
        // Static catalogs only — the constructor's dynamic-model sync would
        // otherwise race this fetch mock with a GET /models call.
        dynamicModelProviders: [],
        enablePerplexityProvider: true,
        // Lib-tier credential (anthropic bridge precedent): hermetic, never
        // consults process env or the OS keychain.
        credentials: {
          perplexity: { provider: 'perplexity', type: 'api-key', value: 'pplx-local-test' }
        }
      });

      const response = await app.inject({
        method: 'POST',
        url: '/v1/chat/completions',
        headers: { authorization: 'Bearer local-key' },
        payload: {
          model: 'perplexity/perplexity/glm-5.3-flash',
          messages: [
            { role: 'system', content: 'Be terse.' },
            { role: 'user', content: 'hello' }
          ]
        }
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(
        expect.objectContaining({
          object: 'chat.completion',
          model: 'perplexity/glm-5.3-flash',
          choices: [
            expect.objectContaining({
              message: expect.objectContaining({ content: 'pong from perplexity' })
            })
          ],
          usage: { prompt_tokens: 37, completion_tokens: 36 }
        })
      );
      // The chat surface rode the Responses-native upstream.
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledWith(
        PERPLEXITY_RESPONSES_URL,
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({ authorization: 'Bearer pplx-local-test' })
        })
      );
      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      // Chat messages mapped onto Responses input items, the upstream slug
      // verbatim, the stateless pin set, streaming off.
      expect(JSON.parse(String(init.body))).toEqual(
        expect.objectContaining({
          model: 'perplexity/glm-5.3-flash',
          input: [
            { role: 'system', content: 'Be terse.' },
            { role: 'user', content: 'hello' }
          ],
          store: false,
          stream: false
        })
      );
    });
  });

  it('serves OpenAI-compatible image generations with the low-cost default model', async () => {
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      providers: {
        openai: {
          id: 'openai',
          async imageGeneration(request) {
            return {
              created: 1_700_000_000,
              data: [
                {
                  b64_json: `image from ${request.providerModel}`,
                  revised_prompt: request.prompt
                }
              ]
            };
          }
        }
      }
    });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/images/generations',
      headers: { authorization: 'Bearer local-key' },
      payload: {
        prompt: 'draw a cat'
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      created: 1_700_000_000,
      data: [
        {
          b64_json: 'image from gpt-image-1-mini',
          revised_prompt: 'draw a cat'
        }
      ]
    });
  });

  it('serves OpenAI-compatible image edits', async () => {
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      providers: {
        openai: {
          id: 'openai',
          async imageEdit(request) {
            return {
              created: 1_700_000_001,
              data: [{ b64_json: `${request.prompt}:${request.image}` }]
            };
          }
        }
      }
    });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/images/edits',
      headers: { authorization: 'Bearer local-key' },
      payload: {
        model: 'openai/gpt-image-2.5-flare',
        prompt: 'add a hat',
        image: 'data:image/png;base64,input-image'
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      created: 1_700_000_001,
      data: [{ b64_json: 'add a hat:data:image/png;base64,input-image' }]
    });
  });

  it('accepts multi-MB edit bodies — the body limit must not gate multi-reference edits', async () => {
    // Live-found 2026-10-13 (gemini edit round E3): a 2-reference edit
    // carries ~1.8MB of inline base64 and Fastify's 1MiB default rejected
    // it with a 500 "Request body is too large" BEFORE any provider code
    // ran. The gateway raises bodyLimit to 50MB; this pins the headroom —
    // a 6MB payload (7 × ~890KB references) must reach the provider.
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      providers: {
        openai: {
          id: 'openai',
          async imageEdit(request) {
            return {
              created: 1_700_000_002,
              data: [{ b64_json: (request.image as string[]).join(',').length.toString() }]
            };
          }
        }
      }
    });

    const bigReference = `iVBORw0KGgo${'A'.repeat(900_000)}`;
    const response = await app.inject({
      method: 'POST',
      url: '/v1/images/edits',
      headers: { authorization: 'Bearer local-key' },
      payload: {
        model: 'openai/gpt-image-2.5-flare',
        prompt: 'blend the references',
        image: Array.from({ length: 7 }, () => bigReference)
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      created: 1_700_000_002,
      data: [{ b64_json: (7 * (bigReference.length + 1) - 1).toString() }]
    });
  });

  it('rejects image generation when the resolved provider does not support images', async () => {
    const app = buildServer({ gatewayApiKeys: ['local-key'] });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/images/generations',
      headers: { authorization: 'Bearer local-key' },
      payload: {
        model: 'anthropic/claude-sonnet-5-5',
        prompt: 'draw a cat'
      }
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      error: {
        message: 'Unsupported operation: images.generations',
        type: 'invalid_request_error',
        code: 'unsupported_operation'
      }
    });
  });

  it('serves speech generation as RAW AUDIO BYTES with the provider content-type', async () => {
    // Audio Phase 0 (2026-10-26), decision #4: the TTS response body is
    // bytes, never JSON/b64 — and the content-type header is only committed
    // after the provider call, so failures keep the JSON error envelope.
    const audioBytes = Uint8Array.from([0xff, 0xfb, 0x90, 0x00, 0xff, 0xfb, 0x10]);
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      providers: {
        openai: {
          id: 'openai',
          async speechGeneration() {
            return { audio: audioBytes, contentType: 'audio/mpeg' };
          }
        }
      }
    });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/audio/speech',
      headers: { authorization: 'Bearer local-key' },
      payload: { input: 'The quick brown fox.' }
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('audio/mpeg');
    expect(new Uint8Array(response.rawPayload)).toEqual(audioBytes);
  });

  it('rejects speech generation for providers without TTS with the honest 400 gate', async () => {
    const app = buildServer({ gatewayApiKeys: ['local-key'] });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/audio/speech',
      headers: { authorization: 'Bearer local-key' },
      payload: { model: 'anthropic/claude-sonnet-5-5', input: 'hello' }
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      error: {
        message: 'Unsupported operation: audio.speech',
        type: 'invalid_request_error',
        code: 'unsupported_operation'
      }
    });
  });

  it('answers a speech body without input with 400 invalid_request, not an upstream 500', async () => {
    const app = buildServer({ gatewayApiKeys: ['local-key'] });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/audio/speech',
      headers: { authorization: 'Bearer local-key' },
      payload: { model: 'openai/tts-1' }
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      error: {
        message: 'input is required and must be a non-empty string',
        type: 'invalid_request_error',
        code: 'invalid_request'
      }
    });
  });

  it('serves transcriptions from a multipart upload and returns the JSON envelope', async () => {
    const speechTranscription = vi.fn(async () => ({ text: 'hello world' }));
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      providers: {
        openai: { id: 'openai', speechTranscription } as never
      }
    });

    const boundary = '----miawAudioTest';
    const multipartBody = [
      `--${boundary}`,
      'content-disposition: form-data; name="model"',
      '',
      'openai/whisper-1',
      `--${boundary}`,
      'content-disposition: form-data; name="language"',
      '',
      'en',
      // File part last — pins that parsing is order-independent (fields
      // collected before AND after the file).
      `--${boundary}`,
      'content-disposition: form-data; name="file"; filename="clip.mp3"',
      'content-type: audio/mpeg',
      '',
      'ID3fake-audio-bytes',
      `--${boundary}--`,
      ''
    ].join('\r\n');

    const response = await app.inject({
      method: 'POST',
      url: '/v1/audio/transcriptions',
      headers: {
        authorization: 'Bearer local-key',
        'content-type': `multipart/form-data; boundary=${boundary}`
      },
      payload: multipartBody
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ text: 'hello world' });
    expect(speechTranscription).toHaveBeenCalledWith(
      expect.objectContaining({
        providerModel: 'whisper-1',
        language: 'en',
        responseFormat: 'json',
        file: {
          data: Uint8Array.from(Buffer.from('ID3fake-audio-bytes')),
          filename: 'clip.mp3',
          contentType: 'audio/mpeg'
        }
      })
    );
  });

  it('answers non-multipart transcription bodies with 400 invalid_request', async () => {
    const app = buildServer({ gatewayApiKeys: ['local-key'] });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/audio/transcriptions',
      headers: { authorization: 'Bearer local-key' },
      payload: { model: 'openai/whisper-1' }
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      error: {
        message: '/v1/audio/transcriptions requires a multipart/form-data body with a file part',
        type: 'invalid_request_error',
        code: 'invalid_request'
      }
    });
  });

  it('rejects transcriptions for providers without ASR with the honest 400 gate', async () => {
    const app = buildServer({ gatewayApiKeys: ['local-key'] });
    const boundary = '----miawAudioTest';

    const response = await app.inject({
      method: 'POST',
      url: '/v1/audio/transcriptions',
      headers: {
        authorization: 'Bearer local-key',
        'content-type': `multipart/form-data; boundary=${boundary}`
      },
      payload: [
        `--${boundary}`,
        'content-disposition: form-data; name="model"',
        '',
        'anthropic/claude-sonnet-5-5',
        `--${boundary}`,
        'content-disposition: form-data; name="file"; filename="clip.mp3"',
        '',
        'ID3fake-audio-bytes',
        `--${boundary}--`,
        ''
      ].join('\r\n')
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      error: {
        message: 'Unsupported operation: audio.transcriptions',
        type: 'invalid_request_error',
        code: 'unsupported_operation'
      }
    });
  });

  it('answers multipart bodies over the 25MB file cap with an honest 413, not a framework 500', async () => {
    const app = buildServer({ gatewayApiKeys: ['local-key'] });
    const boundary = '----miawAudioTest';
    const oversized = 'x'.repeat(25 * 1024 * 1024 + 1);

    const response = await app.inject({
      method: 'POST',
      url: '/v1/audio/transcriptions',
      headers: {
        authorization: 'Bearer local-key',
        'content-type': `multipart/form-data; boundary=${boundary}`
      },
      payload: [
        `--${boundary}`,
        'content-disposition: form-data; name="file"; filename="big.mp3"',
        '',
        oversized,
        `--${boundary}--`,
        ''
      ].join('\r\n')
    });

    expect(response.statusCode).toBe(413);
    expect(response.json()).toEqual({
      error: {
        message: 'audio file exceeds the 25MB transcription limit',
        type: 'invalid_request_error',
        code: 'file_too_large'
      }
    });
  });

  it('answers /v1/audio/translations with the deliberate-non-goal honest 400', async () => {
    const app = buildServer({ gatewayApiKeys: ['local-key'] });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/audio/translations',
      headers: { authorization: 'Bearer local-key' },
      payload: {}
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      error: {
        message: expect.stringContaining('/v1/audio/transcriptions'),
        type: 'invalid_request_error',
        code: 'unsupported_operation'
      }
    });
  });

  // The OpenRouter images route exercised against the REAL OpenrouterProvider
  // with only the upstream fetch mocked (deepseek-native precedent), so the
  // provider's own request mapping and error translation are covered
  // end-to-end through HTTP instead of against a stubbed provider object.
  function buildOpenrouterImagesServer(fetchMock: ReturnType<typeof vi.fn>) {
    return buildServer({
      gatewayApiKeys: ['local-key'],
      enableOpenrouterProvider: true,
      // Static catalogs only — the constructor's dynamic-model sync would
      // otherwise race this fetch mock with a GET /models call.
      dynamicModelProviders: [],
      // Lib-tier credential (anthropic bridge precedent): hermetic, never
      // consults process env or the OS keychain.
      credentials: {
        openrouter: { provider: 'openrouter', type: 'api-key', value: 'fixture-key' }
      },
      providers: {
        openrouter: new OpenrouterProvider({ fetch: fetchMock, now: () => 1_700_000_000_000 })
      }
    });
  }

  it('serves openrouter image generation through the real provider with the recorded live fixture', async () => {
    // Verbatim OpenRouter POST /images response (recorded live 2026-10-09;
    // b64 shortened). media_type and usage are upstream extras this provider
    // does not carry through.
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          created: 0,
          data: [{ b64_json: 'aGVsbG8=', media_type: 'image/jpeg' }],
          usage: { prompt_tokens: 5, completion_tokens: 1406, total_tokens: 1411, cost: 0.0357525 }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    const app = buildOpenrouterImagesServer(fetchMock);

    const response = await app.inject({
      method: 'POST',
      url: '/v1/images/generations',
      headers: { authorization: 'Bearer local-key' },
      payload: {
        model: 'openrouter/google/gemini-nano-banana-2.1',
        prompt: 'a watercolor cat astronaut'
      }
    });

    expect(response.statusCode).toBe(200);
    // Exact OpenAI envelope: the provider maps b64_json only and the route's
    // OpenAIImagesResponse schema also strips undeclared fields, so
    // media_type/usage never reach the client.
    expect(response.json()).toEqual({
      created: 1_700_000_000,
      data: [{ b64_json: 'aGVsbG8=' }]
    });
    // One POST to the real upstream, gateway credential swapped for the
    // OpenRouter key.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://openrouter.ai/api/v1/images',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ authorization: 'Bearer fixture-key' })
      })
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    // The gateway `openrouter/` prefix is stripped to the vendor-slug model
    // id, and the privacy default rides along like chat does.
    expect(JSON.parse(String(init.body))).toEqual(
      expect.objectContaining({
        model: 'google/gemini-nano-banana-2.1',
        provider: { data_collection: 'deny' }
      })
    );
  });

  it('rejects openrouter image generation with response_format url before any upstream call', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ created: 0, data: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    );
    const app = buildOpenrouterImagesServer(fetchMock);

    const response = await app.inject({
      method: 'POST',
      url: '/v1/images/generations',
      headers: { authorization: 'Bearer local-key' },
      payload: {
        model: 'openrouter/google/gemini-nano-banana-2.1',
        prompt: 'a watercolor cat astronaut',
        response_format: 'url'
      }
    });

    // The provider's InvalidRequestError is an AggregatorError with
    // statusCode 400, mapped by toOpenAIError exactly like the
    // unsupported-provider case above.
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      error: {
        message: expect.stringContaining('b64_json only'),
        type: 'invalid_request_error',
        code: 'invalid_request'
      }
    });
    // The rejection happens in the provider before fetch — upstream is
    // never asked for a url it cannot return.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('surfaces an openrouter upstream image failure as a 500 server error with the vendor envelope', async () => {
    // Verbatim recorded 404 body (2026-10-09).
    const fetchMock = vi.fn(async () =>
      new Response('{"error":{"message":"No model found for \\"totally/bogus-model-xyz\\"","code":404}}', {
        status: 404,
        headers: { 'content-type': 'application/json' }
      })
    );
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      enableOpenrouterProvider: true,
      // Unlike the shared builder above, the openrouter prefix fallback must
      // be armed here: `openrouter/totally/bogus-model-xyz` is deliberately
      // not in the static catalog, and resolution rides the aggregator's
      // on-the-spot `<provider>/<upstream-id>` fallback. Hermetic all the
      // same — the only credential is the lib-tier one below, the background
      // sync's GET /models 404s against this same mock and is swallowed by
      // the sync's per-provider catch.
      dynamicModelProviders: ['openrouter'],
      credentials: {
        openrouter: { provider: 'openrouter', type: 'api-key', value: 'fixture-key' }
      },
      providers: {
        openrouter: new OpenrouterProvider({ fetch: fetchMock, now: () => 1_700_000_000_000 })
      }
    });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/images/generations',
      headers: { authorization: 'Bearer local-key' },
      payload: {
        model: 'openrouter/totally/bogus-model-xyz',
        prompt: 'a watercolor cat astronaut'
      }
    });

    // A plain vendor Error (not an AggregatorError) rides the gateway's
    // generic 500 branch — the upstream status stays inside the message
    // while the HTTP envelope is deliberately 500, and the vendor envelope
    // text is surfaced verbatim.
    expect(response.statusCode).toBe(500);
    const envelope = response.json();
    expect(envelope).toEqual({
      error: {
        message: expect.stringContaining('OpenRouter image generation failed (404)'),
        type: 'server_error',
        code: 'internal_error'
      }
    });
    // The envelope text rides inside the thrown message verbatim — i.e.
    // JSON-escaped, exactly as `response.text()` handed it to the Error.
    expect(envelope.error.message).toContain('No model found for \\"totally/bogus-model-xyz\\"');
  });

  it('returns an authentication error when subscription image credentials are missing', async () => {
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      enableOpenAISubscriptionImageProvider: true,
      credentialStore: {
        getCredential() {
          return undefined;
        }
      }
    });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/images/generations',
      headers: { authorization: 'Bearer local-key' },
      payload: {
        model: 'chatgpt-image-subscription',
        prompt: 'draw a cat'
      }
    });

    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({
      error: {
        message: 'ChatGPT subscription credentials are missing. Run `npm run auth:openai-subscription` before using this provider.',
        type: 'authentication_error',
        code: 'missing_provider_credentials'
      }
    });
  });

  it('streams OpenAI-compatible chat completions as SSE', async () => {
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      providers: {
        openai: {
          id: 'openai',
          async *streamChatCompletion() {
            yield {
              type: 'chat.completion.chunk',
              data: {
                id: 'chunk_1',
                object: 'chat.completion.chunk',
                choices: [{ delta: { content: 'hello' } }]
              }
            };
          }
        }
      }
    });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { authorization: 'Bearer local-key' },
      payload: {
        model: 'coding-fast',
        stream: true,
        messages: [{ role: 'user', content: 'hello' }]
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/event-stream');
    expect(response.body).toContain('data: {"id":"chunk_1"');
    expect(response.body).toContain('data: [DONE]');
  });

  it.each(latestAnthropicModelIds)('serves Anthropic-compatible messages for %s', async (model) => {
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      providers: {
        anthropic: {
          id: 'anthropic',
          async messages(request) {
            return {
              id: 'msg_test',
              model: request.model,
              content: `hello from ${request.model}`
            };
          }
        }
      }
    });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/messages',
      headers: { authorization: 'Bearer local-key' },
      payload: {
        model,
        max_tokens: 256,
        messages: [{ role: 'user', content: 'hello' }]
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(
      expect.objectContaining({
        type: 'message',
        content: [{ type: 'text', text: expect.stringMatching(/^hello from claude-/) }]
      })
    );
  });

  it('serves Anthropic-compatible messages for Z.AI subscription models', async () => {
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      enableZaiSubscriptionProvider: true,
      providers: {
        'zai-subscription': {
          id: 'zai-subscription',
          async messages(request) {
            return {
              id: 'msg_zai',
              model: request.model,
              content: `hello from ${request.model}`
            };
          }
        }
      }
    });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/messages',
      headers: { authorization: 'Bearer local-key' },
      payload: {
        model: 'zai/glm-5.3',
        max_tokens: 256,
        messages: [{ role: 'user', content: 'hello' }]
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(
      expect.objectContaining({
        type: 'message',
        model: 'glm-5.3',
        content: [{ type: 'text', text: 'hello from glm-5.3' }]
      })
    );
  });

  it('authenticates Anthropic-compatible clients that send x-api-key instead of a bearer token', async () => {
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      enableZaiSubscriptionProvider: true,
      providers: {
        'zai-subscription': {
          id: 'zai-subscription',
          async messages(request) {
            return {
              id: 'msg_zai',
              model: request.model,
              content: 'hello via x-api-key'
            };
          }
        }
      }
    });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/messages',
      headers: {
        'x-api-key': 'local-key',
        'anthropic-version': '2023-06-01'
      },
      payload: {
        model: 'zai/glm-5.3',
        max_completion_tokens: 64,
        messages: [{ role: 'user', content: 'hello' }]
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(
      expect.objectContaining({
        content: [{ type: 'text', text: 'hello via x-api-key' }]
      })
    );
  });

  it('rejects an invalid x-api-key gateway token', async () => {
    const app = buildServer({ gatewayApiKeys: ['local-key'] });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/messages',
      headers: { 'x-api-key': 'wrong-key' },
      payload: {
        model: 'anthropic/claude-fable-5-1',
        max_completion_tokens: 64,
        messages: [{ role: 'user', content: 'hello' }]
      }
    });

    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({
      type: 'error',
      error: {
        message: 'Missing or invalid gateway API key',
        type: 'authentication_error'
      }
    });
  });

  it('prefers the bearer token when both authorization and x-api-key are present', async () => {
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      providers: {
        anthropic: {
          id: 'anthropic',
          async messages(request) {
            return {
              id: 'msg_test',
              model: request.model,
              content: 'ok'
            };
          }
        }
      }
    });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/messages',
      headers: {
        authorization: 'Bearer local-key',
        'x-api-key': 'wrong-key'
      },
      payload: {
        model: 'anthropic/claude-fable-5-1',
        max_completion_tokens: 64,
        messages: [{ role: 'user', content: 'hello' }]
      }
    });

    expect(response.statusCode).toBe(200);
  });

  function buildDeepseekNativeServer(fetchMock: ReturnType<typeof vi.fn>) {
    return buildServer({
      gatewayApiKeys: ['local-key'],
      enableDeepseekProvider: true,
      dynamicModelProviders: [],
      credentials: {
        deepseek: { provider: 'deepseek', type: 'api-key', value: 'sk-deepseek-fixture' }
      },
      providers: {
        deepseek: new DeepseekProvider({ fetch: fetchMock })
      }
    });
  }

  it('serves /v1/messages through the deepseek native /anthropic surface', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            id: 'msg_ds_native',
            type: 'message',
            role: 'assistant',
            model: 'deepseek-flash',
            content: [{ type: 'text', text: 'native anthropic reply' }],
            usage: { input_tokens: 12, output_tokens: 5 }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    );
    const app = buildDeepseekNativeServer(fetchMock);

    const response = await app.inject({
      method: 'POST',
      url: '/v1/messages',
      headers: { authorization: 'Bearer local-key' },
      payload: {
        model: 'deepseek/deepseek-flash',
        max_tokens: 256,
        messages: [{ role: 'user', content: 'hello' }]
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(
      expect.objectContaining({
        type: 'message',
        model: 'deepseek-flash',
        content: [{ type: 'text', text: 'native anthropic reply' }],
        usage: { input_tokens: 12, output_tokens: 5 }
      })
    );
    // The native path must hit the vendor's /anthropic endpoint — a
    // /chat/completions URL here would mean the generic adapter won.
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.deepseek.com/anthropic/v1/messages');
  });

  it('streams /v1/messages through the deepseek native SSE passthrough', async () => {
    const encoder = new TextEncoder();
    const fetchMock = vi.fn(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              for (const frame of [
                'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_ds_s","model":"deepseek-flash"}}\n\n',
                'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"native"}}\n\n',
                'event: message_stop\ndata: {"type":"message_stop"}\n\n'
              ]) {
                controller.enqueue(encoder.encode(frame));
              }
              controller.close();
            }
          }),
          { status: 200, headers: { 'content-type': 'text/event-stream' } }
        )
    );
    const app = buildDeepseekNativeServer(fetchMock);

    const response = await app.inject({
      method: 'POST',
      url: '/v1/messages',
      headers: { authorization: 'Bearer local-key' },
      payload: {
        model: 'deepseek/deepseek-flash',
        max_tokens: 256,
        stream: true,
        messages: [{ role: 'user', content: 'hello' }]
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/event-stream');
    expect(response.body).toContain('event: message_start');
    expect(response.body).toContain('event: content_block_delta');
    expect(response.body).toContain('event: message_stop');
  });

  it('keeps the JSON error envelope for pre-flight failures on streaming /v1/messages', async () => {
    const app = buildServer({ gatewayApiKeys: ['local-key'] });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/messages',
      headers: { authorization: 'Bearer local-key' },
      payload: {
        model: 'no-such-provider/no-such-model',
        max_tokens: 64,
        stream: true,
        messages: [{ role: 'user', content: 'hello' }]
      }
    });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({
      type: 'error',
      error: {
        message: expect.stringContaining('no-such-provider/no-such-model'),
        type: 'not_found_error'
      }
    });
  });

  it('delivers mid-stream failures as in-band error events', async () => {
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      providers: {
        anthropic: {
          id: 'anthropic',
          async *streamMessages() {
            yield { type: 'message_start', data: { type: 'message_start' } };
            throw new Error('upstream exploded mid-stream');
          }
        }
      }
    });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/messages',
      headers: { authorization: 'Bearer local-key' },
      payload: {
        model: 'anthropic/claude-sonnet-5-5',
        max_tokens: 64,
        stream: true,
        messages: [{ role: 'user', content: 'hello' }]
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/event-stream');
    expect(response.body).toContain('event: message_start');
    expect(response.body).toContain('event: error');
    expect(response.body).toContain('upstream exploded mid-stream');
  });

  it('streams Anthropic-compatible messages as SSE', async () => {
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      providers: {
        anthropic: {
          id: 'anthropic',
          async *streamMessages() {
            yield {
              type: 'content_block_delta',
              data: {
                delta: { type: 'text_delta', text: 'hello' }
              }
            };
          }
        }
      }
    });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/messages',
      headers: { authorization: 'Bearer local-key' },
      payload: {
        model: 'anthropic/claude-sonnet-5-5',
        max_tokens: 256,
        stream: true,
        messages: [{ role: 'user', content: 'hello' }]
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/event-stream');
    expect(response.body).toContain('event: content_block_delta');
    expect(response.body).toContain('data: {"delta":{"type":"text_delta","text":"hello"}}');
  });
});

describe('server committed-SSE error handler', () => {
  // The masking is not reachable through the production routes on Fastify 5.9
  // (they convert mid-stream failures to in-band events themselves), so these
  // probes force the state the global handler must survive: a handler that
  // commits a raw SSE response and then throws. On unfixed code the error
  // handler's reply.send(object) throws ERR_HTTP_HEADERS_SENT inside the
  // error path, the stream is never terminated, and the probe times out with
  // the upstream message nowhere in the body — that failure IS the red.
  const upstreamMessage = 'upstream rate-limited the committed-sse probe turn';

  function registerCommittedSseProbe(app: FastifyInstance, url: string, firstFrame: string): void {
    app.post(url, async (_request, reply) => {
      reply.header('content-type', 'text/event-stream; charset=utf-8');
      reply.raw.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
      reply.raw.write(firstFrame);
      throw new Error(upstreamMessage);
    });
  }

  it('frames an error on a committed raw response in-band with the OpenAI envelope', async () => {
    const app = buildServer({ gatewayApiKeys: ['local-key'] });
    registerCommittedSseProbe(app, '/__sse_probe_openai', 'data: {"partial":"chunk-one"}\n\n');

    const response = await app.inject({ method: 'POST', url: '/__sse_probe_openai' });

    expect(response.body).toContain('data: {"partial":"chunk-one"}');
    const errorFrame = response.body
      .split('\n\n')
      .find((frame) => frame.startsWith('data: {"error"'));
    expect(errorFrame).toBeDefined();
    expect(JSON.parse(errorFrame!.slice('data: '.length))).toEqual({
      error: {
        message: upstreamMessage,
        type: 'server_error',
        code: 'internal_error'
      }
    });
    expect(response.body.trim().endsWith('data: [DONE]')).toBe(true);
    expect(response.body).not.toContain('FST_ERR');
    expect(response.body).not.toContain('ERR_HTTP');
  });

  it('frames an error on a committed raw response in-band with the Anthropic envelope', async () => {
    const app = buildServer({ gatewayApiKeys: ['local-key'] });
    // The path prefix is what flips the error handler to the Anthropic
    // envelope ((request.url ?? '').startsWith('/v1/messages')).
    registerCommittedSseProbe(
      app,
      '/v1/messages/__sse_probe',
      'event: message_start\ndata: {"type":"message_start"}\n\n'
    );

    const response = await app.inject({ method: 'POST', url: '/v1/messages/__sse_probe' });

    expect(response.body).toContain('event: message_start');
    const errorEvent = response.body
      .split('\n\n')
      .find((frame) => frame.startsWith('event: error'));
    expect(errorEvent).toBeDefined();
    const dataLine = errorEvent!.split('\n').find((line) => line.startsWith('data: '));
    expect(dataLine).toBeDefined();
    expect(JSON.parse(dataLine!.slice('data: '.length))).toEqual({
      type: 'error',
      error: { type: 'api_error', message: upstreamMessage }
    });
    expect(response.body).not.toContain('FST_ERR');
    expect(response.body).not.toContain('ERR_HTTP');
  });
});

describe('server zai-web sidecar provider', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function stubSidecarFetch() {
    return vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'chatcmpl_sidecar',
          object: 'chat.completion',
          created: 1_700_000_000,
          model: 'glm-5.2',
          choices: [
            { index: 0, message: { role: 'assistant', content: 'pong from sidecar' }, finish_reason: 'stop' }
          ]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
  }

  function buildZaiWebServer() {
    return buildServer({
      gatewayApiKeys: ['local-key'],
      enableZaiWebProvider: true,
      zaiWebBaseUrl: 'http://127.0.0.1:9099/v1',
      dynamicModelProviders: [],
      credentials: {
        'zai-web': { provider: 'zai-web', type: 'api-key', value: 'sidecar-key' }
      }
    });
  }

  it('auto-syncs available sidecar models into the model listing', async () => {
    const fetchMock = vi.fn(async (input: unknown) => {
      const url = String(input);
      if (url.endsWith('/models')) {
        return new Response(
          JSON.stringify({ data: [{ id: 'glm-4.7' }, { id: 'GLM-5-Turbo' }] }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      throw new Error('unexpected fetch: ' + url);
    });
    vi.stubGlobal('fetch', fetchMock);
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      enableZaiWebProvider: true,
      zaiWebBaseUrl: 'http://127.0.0.1:9099/v1',
      // This test exercises the sidecar sync specifically; the default dynamic
      // providers (which also include openai/anthropic) would race it.
      dynamicModelProviders: ['zai-web'],
      credentials: {
        'zai-web': { provider: 'zai-web', type: 'api-key', value: 'sidecar-key' }
      }
    });
    await new Promise((resolve) => setImmediate(resolve));

    const response = await app.inject({
      method: 'GET',
      url: '/v1/models',
      headers: { authorization: 'Bearer local-key' }
    });

    expect(response.statusCode).toBe(200);
    const ids = response.json().data.map((model: { id: string }) => model.id);
    expect(ids).toEqual(
      expect.arrayContaining(['zai-web/glm-5.3', 'zai-web/glm-4.7', 'zai-web/GLM-5-Turbo'])
    );
    expect(ids.filter((id: string) => id === 'zai-web/glm-5.2')).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:9099/v1/models',
      expect.objectContaining({
        headers: expect.objectContaining({ authorization: 'Bearer sidecar-key' })
      })
    );
  });

  it('serves chat completions for zai-web models through the sidecar', async () => {
    const fetchMock = stubSidecarFetch();
    vi.stubGlobal('fetch', fetchMock);
    const app = buildZaiWebServer();

    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { authorization: 'Bearer local-key' },
      payload: {
        model: 'zai-web/glm-5.2',
        messages: [{ role: 'user', content: 'Reply with the single word: pong' }]
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(
      expect.objectContaining({
        model: 'glm-5.2',
        choices: [{ index: 0, message: { role: 'assistant', content: 'pong from sidecar' }, finish_reason: 'stop' }]
      })
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:9099/v1/chat/completions',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          authorization: 'Bearer sidecar-key',
          'content-type': 'application/json'
        })
      })
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual(
      expect.objectContaining({ model: 'glm-5.2' })
    );
  });

  it('streams zai-web chat completions as SSE through the native sidecar stream', async () => {
    // Live-probed sidecar stream shape: first delta carries content:'' with
    // NO role field, reasoning arrives as reasoning_content bursts, usage
    // never arrives, and [DONE] terminates the stream.
    const chunk = (delta: Record<string, unknown>, finish: string | null = null) =>
      `data: ${JSON.stringify({
        id: 'chatcmpl_sidecar',
        object: 'chat.completion.chunk',
        created: 1_700_000_000,
        model: 'glm-5.2',
        choices: [{ index: 0, delta, finish_reason: finish }]
      })}\n\n`;
    const fetchMock = vi.fn(
      async () =>
        new Response(
          [
            chunk({ content: '' }),
            chunk({ reasoning_content: 'pondering' }),
            chunk({ content: 'pong from sidecar' }),
            chunk({}, 'stop'),
            'data: [DONE]\n\n'
          ].join(''),
          { status: 200, headers: { 'content-type': 'text/event-stream' } }
        )
    );
    vi.stubGlobal('fetch', fetchMock);
    const app = buildZaiWebServer();

    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { authorization: 'Bearer local-key' },
      payload: {
        model: 'zai-web/glm-5.2',
        stream: true,
        messages: [{ role: 'user', content: 'Reply with the single word: pong' }]
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/event-stream');
    expect(response.body).toContain('pong from sidecar');
    expect(response.body).toContain('data: [DONE]');
    // Native streaming forwards stream:true to the sidecar instead of
    // falling back to a buffered chat completion.
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual(
      expect.objectContaining({ model: 'glm-5.2', stream: true })
    );
  });

  it('serves Anthropic-compatible messages for zai-web models through the sidecar', async () => {
    const fetchMock = stubSidecarFetch();
    vi.stubGlobal('fetch', fetchMock);
    const app = buildZaiWebServer();

    const response = await app.inject({
      method: 'POST',
      url: '/v1/messages',
      headers: { authorization: 'Bearer local-key', 'anthropic-version': '2023-06-01' },
      payload: {
        model: 'zai-web/glm-5.2',
        max_tokens: 64,
        system: 'Be terse.',
        messages: [{ role: 'user', content: 'hello' }]
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(
      expect.objectContaining({
        type: 'message',
        role: 'assistant',
        content: [{ type: 'text', text: 'pong from sidecar' }],
        stop_reason: 'end_turn'
      })
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:9099/v1/chat/completions',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ authorization: 'Bearer sidecar-key' })
      })
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'glm-5.2',
      max_completion_tokens: 64,
      messages: [
        { role: 'system', content: 'Be terse.' },
        { role: 'user', content: 'hello' }
      ],
      stream: false
    });
  });

  it('emulates /v1/responses for zai-web models through the sidecar chat endpoint', async () => {
    const fetchMock = stubSidecarFetch();
    vi.stubGlobal('fetch', fetchMock);
    const app = buildZaiWebServer();

    const response = await app.inject({
      method: 'POST',
      url: '/v1/responses',
      headers: { authorization: 'Bearer local-key' },
      payload: { model: 'zai-web/glm-5.2', input: 'Reply with the single word: pong' }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(
      expect.objectContaining({
        object: 'response',
        model: 'glm-5.2',
        output_text: 'pong from sidecar'
      })
    );
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:9099/v1/chat/completions',
      expect.objectContaining({ method: 'POST' })
    );
  });

  it('returns Anthropic-shaped errors on /v1/messages', async () => {
    const app = buildServer({ gatewayApiKeys: ['local-key'] });

    const unauthorized = await app.inject({
      method: 'POST',
      url: '/v1/messages',
      headers: { 'x-api-key': 'wrong-key' },
      payload: {
        model: 'zai-web/glm-5.2',
        max_tokens: 8,
        messages: [{ role: 'user', content: 'x' }]
      }
    });
    expect(unauthorized.statusCode).toBe(401);
    expect(unauthorized.json()).toEqual({
      type: 'error',
      error: expect.objectContaining({ type: 'authentication_error' })
    });

    const notFound = await app.inject({
      method: 'POST',
      url: '/v1/messages',
      headers: { 'x-api-key': 'local-key' },
      payload: {
        model: 'nope/nope',
        max_tokens: 8,
        messages: [{ role: 'user', content: 'x' }]
      }
    });
    expect(notFound.statusCode).toBe(404);
    expect(notFound.json()).toEqual({
      type: 'error',
      error: expect.objectContaining({ type: 'not_found_error', message: 'Model not found: nope/nope' })
    });
  });

  it('lists zai-web in the unified provider catalog when enabled', async () => {
    const app = buildZaiWebServer();

    const enabled = await app.inject({
      method: 'GET',
      url: '/v1/ai/providers',
      headers: { authorization: 'Bearer local-key' }
    });

    expect(enabled.statusCode).toBe(200);
    const enabledById = Object.fromEntries(
      enabled.json().providers.map((provider: { id: string }) => [provider.id, provider])
    );
    expect(enabledById['zai-web'].enabled).toBe(true);
    expect(enabledById['zai-web'].auth).toMatchObject({ preferred: 'api-key' });
    expect(
      enabledById['zai-web'].models.map((model: { id: string }) => model.id)
    ).toEqual(expect.arrayContaining(['zai-web/glm-5.3', 'zai-web/glm-5.2']));

    const disabled = await buildServer({ gatewayApiKeys: ['local-key'] }).inject({
      method: 'GET',
      url: '/v1/ai/providers',
      headers: { authorization: 'Bearer local-key' }
    });
    const disabledById = Object.fromEntries(
      disabled.json().providers.map((provider: { id: string }) => [provider.id, provider])
    );
    expect(disabledById['zai-web'].enabled).toBe(false);
  });
});

describe('server unified /v1/ai endpoints', () => {
  function buildUnifiedServer() {
    return buildServer({
      gatewayApiKeys: ['local-key'],
      enableZaiSubscriptionProvider: true,
      providers: {
        'zai-subscription': {
          id: 'zai-fake',
          chatCompletion: async (request) => ({
            id: 'uni_1',
            model: request.providerModel,
            content: `echo ${request.messages.at(-1)?.content ?? ''}`,
            usage: { inputTokens: 3, outputTokens: 4 }
          }),
          streamChatCompletion: async function* (request) {
            yield {
              type: 'chat.completion.chunk',
              data: { choices: [{ delta: { content: `echo ${request.messages.at(-1)?.content ?? ''}` } }] }
            };
            yield {
              type: 'chat.completion.chunk',
              data: {
                choices: [{ delta: {}, finish_reason: 'stop' }],
                usage: { prompt_tokens: 3, completion_tokens: 4 }
              }
            };
          }
        }
      },
      registry: [{ id: 'zai/glm-test', provider: 'zai-subscription', providerModel: 'glm-test' }],
      runtimeCredentials: { env: {} as NodeJS.ProcessEnv },
      fallbackCredentialStore: { getCredential: () => undefined }
    });
  }

  it('serves the schema document behind gateway auth', async () => {
    const app = buildUnifiedServer();

    const denied = await app.inject({ method: 'GET', url: '/v1/ai/schema' });
    expect(denied.statusCode).toBe(401);

    const response = await app.inject({
      method: 'GET',
      url: '/v1/ai/schema',
      headers: { authorization: 'Bearer local-key' }
    });

    expect(response.statusCode).toBe(200);
    const document = response.json();
    expect(document.name).toBe('miaw-token');
    expect(document.endpoints.map((endpoint: { method: string; path: string }) => `${endpoint.method} ${endpoint.path}`)).toEqual(
      expect.arrayContaining(['POST /v1/ai/generate', 'PUT /v1/ai/credentials/{provider}'])
    );
    expect(document.models.map((model: { id: string }) => model.id)).toContain('zai/glm-test');
  });

  it('lists providers with auth requirements', async () => {
    const app = buildUnifiedServer();

    const response = await app.inject({
      method: 'GET',
      url: '/v1/ai/providers',
      headers: { authorization: 'Bearer local-key' }
    });

    expect(response.statusCode).toBe(200);
    const byId = Object.fromEntries(
      response.json().providers.map((provider: { id: string }) => [provider.id, provider])
    );
    expect(byId['zai-subscription'].enabled).toBe(true);
    expect(byId['zai-subscription'].auth).toMatchObject({ preferred: 'api-key' });
    expect(byId.anthropic.auth).toMatchObject({ preferred: 'oauth' });
    expect(byId['zai-subscription'].models.map((model: { id: string }) => model.id)).toContain('zai/glm-test');
  });

  it('lists models with a provider filter', async () => {
    const app = buildUnifiedServer();

    const response = await app.inject({
      method: 'GET',
      url: '/v1/ai/models?provider=zai-subscription',
      headers: { authorization: 'Bearer local-key' }
    });

    expect(response.statusCode).toBe(200);
    const models = response.json().models;
    expect(models).toHaveLength(1);
    expect(models[0]).toMatchObject({ id: 'zai/glm-test', provider: 'zai-subscription' });
  });

  it('generates through the unified endpoint', async () => {
    const app = buildUnifiedServer();

    const response = await app.inject({
      method: 'POST',
      url: '/v1/ai/generate',
      headers: { authorization: 'Bearer local-key' },
      payload: { model: 'zai/glm-test', prompt: 'hi' }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      object: 'ai.generation',
      model: 'zai/glm-test',
      provider: 'zai-subscription',
      content: 'echo hi',
      usage: { inputTokens: 3, outputTokens: 4 },
      finishReason: 'stop'
    });
  });

  it('validates unified generate requests', async () => {
    const app = buildUnifiedServer();

    const mismatch = await app.inject({
      method: 'POST',
      url: '/v1/ai/generate',
      headers: { authorization: 'Bearer local-key' },
      payload: { model: 'zai/glm-test', provider: 'openai', prompt: 'hi' }
    });
    expect(mismatch.statusCode).toBe(400);
    expect(mismatch.json().error.code).toBe('invalid_request');

    const bothInputs = await app.inject({
      method: 'POST',
      url: '/v1/ai/generate',
      headers: { authorization: 'Bearer local-key' },
      payload: { model: 'zai/glm-test', prompt: 'hi', messages: [{ role: 'user', content: 'hi' }] }
    });
    expect(bothInputs.statusCode).toBe(400);
  });

  it('streams unified generate requests as SSE', async () => {
    const app = buildUnifiedServer();

    const response = await app.inject({
      method: 'POST',
      url: '/v1/ai/generate',
      headers: { authorization: 'Bearer local-key' },
      payload: { model: 'zai/glm-test', prompt: 'hi', stream: true }
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/event-stream');
    expect(response.body).toContain('data: {"type":"delta","text":"echo hi"}');
    const doneLine = response.body
      .split('\n')
      .find((line) => line.startsWith('data: ') && line.includes('"done"'));
    expect(doneLine).toBeDefined();
    expect(JSON.parse(doneLine!.slice(6))).toMatchObject({
      type: 'done',
      usage: { inputTokens: 3, outputTokens: 4 },
      finishReason: 'stop'
    });
    expect(response.body.trim().endsWith('data: [DONE]')).toBe(true);
  });

  it('manages credentials via the API with masked values', async () => {
    const app = buildUnifiedServer();

    const put = await app.inject({
      method: 'PUT',
      url: '/v1/ai/credentials/zai-subscription',
      headers: { authorization: 'Bearer local-key' },
      payload: { type: 'api-key', value: 'sk-zai-http-secret' }
    });
    expect(put.statusCode).toBe(200);
    expect(put.json()).toMatchObject({
      provider: 'zai-subscription',
      configured: true,
      type: 'api-key',
      hint: '***cret',
      source: 'api'
    });

    const list = await app.inject({
      method: 'GET',
      url: '/v1/ai/credentials',
      headers: { authorization: 'Bearer local-key' }
    });
    expect(list.statusCode).toBe(200);
    expect(JSON.stringify(list.json())).not.toContain('sk-zai-http-secret');
    expect(list.json().credentials.find((entry: { provider: string }) => entry.provider === 'zai-subscription')).toMatchObject(
      { configured: true, source: 'api' }
    );
    expect(list.json().persistence).toMatchObject({ persistent: false });

    const remove = await app.inject({
      method: 'DELETE',
      url: '/v1/ai/credentials/zai-subscription',
      headers: { authorization: 'Bearer local-key' }
    });
    expect(remove.statusCode).toBe(204);
  });

  it('reports encrypted runtime persistence when a passphrase is configured', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'miaw-server-'));
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      runtimeCredentials: {
        encryptionPassphrase: 'test-passphrase',
        databasePath: join(directory, 'credentials.db'),
        env: {}
      }
    });

    try {
      const response = await app.inject({
        method: 'GET',
        url: '/v1/ai/credentials',
        headers: { authorization: 'Bearer local-key' }
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().persistence).toEqual({
        persistent: true,
        databasePath: join(directory, 'credentials.db')
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
      await app.close();
    }
  });

  it('rejects invalid credential payloads', async () => {
    const app = buildUnifiedServer();

    const badType = await app.inject({
      method: 'PUT',
      url: '/v1/ai/credentials/openai',
      headers: { authorization: 'Bearer local-key' },
      payload: { type: 'basic', value: 'sk-x' }
    });
    expect(badType.statusCode).toBe(400);

    const emptyValue = await app.inject({
      method: 'PUT',
      url: '/v1/ai/credentials/openai',
      headers: { authorization: 'Bearer local-key' },
      payload: { type: 'api-key', value: '' }
    });
    expect(emptyValue.statusCode).toBe(400);
  });

  it('rejects login for providers without a browser OAuth flow', async () => {
    const app = buildUnifiedServer();

    const response = await app.inject({
      method: 'POST',
      url: '/v1/ai/providers/zai-subscription/login',
      headers: { authorization: 'Bearer local-key' }
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().error.message).toContain('ZAI_SUBSCRIPTION_API_KEY');
  });

  it('rejects browser login for providers without a browser OAuth flow', async () => {
    const app = buildUnifiedServer();

    const response = await app.inject({
      method: 'POST',
      url: '/v1/ai/providers/codex/browser-login',
      headers: { authorization: 'Bearer local-key' }
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().error.message).toContain('codex login');
  });

  it('starts a full browser login with the registered localhost redirect', async () => {
    const openedUrls: string[] = [];
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      browserLogin: {
        ports: [2455, 2457],
        openBrowser: (url) => {
          openedUrls.push(url);
          // End the flow immediately; the route logs the failure and cleans up.
          throw new Error('stop the flow here');
        }
      }
    });

    try {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/ai/providers/openai-subscription/browser-login',
        headers: { authorization: 'Bearer local-key' }
      });

      expect(response.statusCode).toBe(202);
      expect(response.json()).toEqual({ status: 'started' });

      await new Promise((resolve) => setTimeout(resolve, 250));
      expect(openedUrls).toHaveLength(1);
      const loginUrl = new URL(openedUrls[0]);
      expect(loginUrl.origin).toBe('https://auth.openai.com');
      expect(loginUrl.searchParams.get('redirect_uri')).toBe('http://localhost:2455/auth/callback');
    } finally {
      await app.close();
    }
  });

  it('returns the login URL when the caller opens the browser itself', async () => {
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      browserLogin: { ports: [2459, 2461], openBrowser: () => {} }
    });

    try {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/ai/providers/openai-subscription/browser-login',
        headers: { authorization: 'Bearer local-key' },
        payload: { open: false }
      });

      expect(response.statusCode).toBe(202);
      const body = response.json();
      expect(body.status).toBe('started');
      expect(body.loginUrl).toContain('auth.openai.com');
      expect(new URL(body.loginUrl).searchParams.get('redirect_uri')).toBe(
        'http://localhost:2459/auth/callback'
      );

      // Settle the background flow (error callback) so its server closes.
      await fetch('http://localhost:2459/auth/callback?error=access_denied').catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 250));
    } finally {
      await app.close();
    }
  });

  it('starts an OAuth login and completes it at the callback', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'miaw-server-'));
    const previousCredentialsPath = process.env.OPENAI_SUBSCRIPTION_CREDENTIALS_PATH;
    process.env.OPENAI_SUBSCRIPTION_CREDENTIALS_PATH = join(directory, 'openai-subscription.json');
    const idToken = `header.${Buffer.from(
      JSON.stringify({ chatgpt_account_id: 'acct-7', email: 'user@example.com' })
    ).toString('base64url')}.signature`;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            access_token: 'access-token-http',
            refresh_token: 'refresh-token-http',
            expires_in: 3600,
            id_token: idToken
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      )
    );

    try {
      const app = buildUnifiedServer();

      const login = await app.inject({
        method: 'POST',
        url: '/v1/ai/providers/openai-subscription/login',
        headers: { authorization: 'Bearer local-key', host: 'localhost:3000' }
      });
      expect(login.statusCode).toBe(200);
      const { loginUrl, redirectUri } = login.json();
      expect(loginUrl).toContain('auth.openai.com');
      expect(redirectUri).toBe('http://localhost:3000/v1/ai/auth/callback');

      const state = new URL(loginUrl).searchParams.get('state');
      const callback = await app.inject({
        method: 'GET',
        url: `/v1/ai/auth/callback?code=auth-code&state=${encodeURIComponent(state!)}`
      });
      expect(callback.statusCode).toBe(200);
      expect(callback.body).toContain('user@example.com');

      const stored = JSON.parse(
        await readFile(process.env.OPENAI_SUBSCRIPTION_CREDENTIALS_PATH, 'utf8')
      );
      expect(JSON.stringify(stored)).toContain('access-token-http');

      const replay = await app.inject({
        method: 'GET',
        url: `/v1/ai/auth/callback?code=auth-code&state=${encodeURIComponent(state!)}`
      });
      expect(replay.statusCode).toBe(400);
    } finally {
      vi.unstubAllGlobals();
      if (previousCredentialsPath === undefined) {
        delete process.env.OPENAI_SUBSCRIPTION_CREDENTIALS_PATH;
      } else {
        process.env.OPENAI_SUBSCRIPTION_CREDENTIALS_PATH = previousCredentialsPath;
      }
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe('openai-compatible env wiring', () => {
  const noEndpoints = () => [];

  it('enables the provider by default and reads the single-endpoint env pair', () => {
    const options = readServerOptionsFromEnv(
      {
        AGGREGATOR_API_KEYS: 'local-key',
        OPENAI_COMPATIBLE_BASE_URL: 'https://api.groq.com/openai/v1'
      },
      { readOpenAICompatibleEndpointsFile: noEndpoints }
    );

    expect(options).toMatchObject({
      enableOpenaiCompatibleProvider: true,
      openaiCompatibleBaseUrl: 'https://api.groq.com/openai/v1',
      openaiCompatibleEndpoints: []
    });
  });

  it('opts out with ENABLE_OPENAI_COMPATIBLE_PROVIDER=false', () => {
    const options = readServerOptionsFromEnv(
      { AGGREGATOR_API_KEYS: 'local-key', ENABLE_OPENAI_COMPATIBLE_PROVIDER: 'false' },
      { readOpenAICompatibleEndpointsFile: noEndpoints }
    );

    expect(options.enableOpenaiCompatibleProvider).toBe(false);
  });

  it('loads config-file endpoints through the injected reader', () => {
    const options = readServerOptionsFromEnv(
      { AGGREGATOR_API_KEYS: 'local-key' },
      {
        readOpenAICompatibleEndpointsFile: () => [
          { name: 'groq', keyEnv: 'GROQ_API_KEY' },
          { name: 'work-vllm', baseUrl: 'http://10.0.0.5:8000/v1' }
        ]
      }
    );

    expect(options.openaiCompatibleEndpoints).toEqual([
      { name: 'groq', keyEnv: 'GROQ_API_KEY' },
      { name: 'work-vllm', baseUrl: 'http://10.0.0.5:8000/v1' }
    ]);
  });
});

describe('server streaming flush contracts', () => {
  function buildStreamingServer(
    streamChatCompletion: NonNullable<ProviderAdapter['streamChatCompletion']>
  ) {
    return buildServer({
      gatewayApiKeys: ['local-key'],
      providers: {
        openai: {
          id: 'openai',
          streamChatCompletion
        }
      }
    });
  }

  function injectStreamingChat(app: FastifyInstance) {
    return app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { authorization: 'Bearer local-key' },
      payload: {
        model: 'coding-fast',
        stream: true,
        messages: [{ role: 'user', content: 'hello' }]
      }
    });
  }

  it('flushes chat completion SSE frames as produced, not as one buffered blast', async () => {
    // The generator parks on this gate after chunk A. If the route buffered
    // the whole body (the old `await encodeSse(...)` behavior), the client's
    // first read could only resolve after the generator finished — i.e. after
    // the gate released. Reading "first" while the gate is still shut is the
    // whole point of this test.
    let releaseGate: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    const app = buildStreamingServer(async function* () {
      yield {
        type: 'chat.completion.chunk',
        data: {
          id: 'chunk_gate',
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: { content: 'first' }, finish_reason: null }]
        }
      };
      await gate;
      yield {
        type: 'chat.completion.chunk',
        data: {
          id: 'chunk_gate',
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: { content: 'second' }, finish_reason: null }]
        }
      };
    });

    // Real socket, not inject — inject consumes the full body before the
    // assertion runs, which would hide the flush timing entirely.
    try {
      await app.listen({ host: '127.0.0.1', port: 0 });
      const port = (app.server.address() as AddressInfo).port;
      const response = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
        method: 'POST',
        headers: { authorization: 'Bearer local-key', 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'coding-fast',
          stream: true,
          messages: [{ role: 'user', content: 'hello' }]
        })
      });
      expect(response.status).toBe(200);

      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      const first = await reader.read();
      expect(first.done).toBe(false);
      expect(decoder.decode(first.value)).toContain('"first"');

      // Only now let the generator produce chunk B and drain the rest.
      releaseGate();
      let rest = '';
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) {
          break;
        }
        rest += decoder.decode(chunk.value, { stream: true });
      }
      rest += decoder.decode();
      expect(rest).toContain('"second"');
      expect(rest.trim().endsWith('data: [DONE]')).toBe(true);
    } finally {
      releaseGate();
      await app.close();
    }
  }, 10_000);

  it('sends SSE headers, one data frame per chunk in order, and the [DONE] terminator', async () => {
    const app = buildStreamingServer(async function* () {
      for (const [id, text] of [
        ['chunk_1', 'alpha'],
        ['chunk_2', 'beta'],
        ['chunk_3', 'gamma']
      ] as const) {
        yield {
          type: 'chat.completion.chunk',
          data: {
            id,
            object: 'chat.completion.chunk',
            choices: [{ index: 0, delta: { content: text }, finish_reason: null }]
          }
        };
      }
      yield {
        type: 'chat.completion.chunk',
        data: {
          id: 'chunk_finish',
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 2, completion_tokens: 6 }
        }
      };
    });

    const response = await injectStreamingChat(app);

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/event-stream');
    expect(response.headers['cache-control']).toBe('no-cache');

    const body = response.body;
    const firstFrame = body.indexOf('data: {"id":"chunk_1"');
    const secondFrame = body.indexOf('data: {"id":"chunk_2"');
    const thirdFrame = body.indexOf('data: {"id":"chunk_3"');
    const finishFrame = body.indexOf('data: {"id":"chunk_finish"');
    const done = body.indexOf('data: [DONE]');
    expect(firstFrame).toBeGreaterThanOrEqual(0);
    expect(secondFrame).toBeGreaterThan(firstFrame);
    expect(thirdFrame).toBeGreaterThan(secondFrame);
    expect(finishFrame).toBeGreaterThan(thirdFrame);
    expect(done).toBeGreaterThan(finishFrame);
    expect(body.trim().endsWith('data: [DONE]')).toBe(true);
    expect(body).toContain('"content":"alpha"');
    expect(body).toContain('"content":"beta"');
    expect(body).toContain('"content":"gamma"');
    expect(body).toContain('"completion_tokens":6');
  });

  it('answers a zero-event chat stream with exactly the [DONE] terminator', async () => {
    const app = buildStreamingServer(async function* () {
      // Yields nothing — the route must still answer a well-formed SSE body.
    });

    const response = await injectStreamingChat(app);

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/event-stream');
    expect(response.body).toBe('data: [DONE]\n\n');
  });

  it('keeps the JSON error envelope for pre-flight failures on streaming /v1/chat/completions', async () => {
    const app = buildServer({ gatewayApiKeys: ['local-key'] });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { authorization: 'Bearer local-key' },
      payload: {
        model: 'no-such-provider/no-such-model',
        stream: true,
        messages: [{ role: 'user', content: 'hello' }]
      }
    });

    // The unknown model fails on the route's first-frame pre-pull, BEFORE any
    // SSE header is committed — the JSON error handler must still own it.
    expect(response.statusCode).toBe(404);
    expect(response.headers['content-type']).not.toContain('text/event-stream');
    const envelope = response.json();
    expect(envelope.error.message).toContain('no-such-provider/no-such-model');
    expect(envelope.error.type).toBe('invalid_request_error');
  });

  it('delivers mid-stream chat failures as in-band OpenAI error frames', async () => {
    const app = buildStreamingServer(async function* () {
      yield {
        type: 'chat.completion.chunk',
        data: {
          id: 'chunk_then_boom',
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: { content: 'so far' }, finish_reason: null }]
        }
      };
      throw new Error('upstream exploded mid-chat');
    });

    const response = await injectStreamingChat(app);

    // After the first frame the 200 + SSE headers are committed, so the
    // failure rides in-band and the event stream still terminates.
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/event-stream');

    const body = response.body;
    const firstFrame = body.indexOf('data: {"id":"chunk_then_boom"');
    const errorFrame = body.indexOf('data: {"error":');
    const done = body.indexOf('data: [DONE]');
    expect(firstFrame).toBeGreaterThanOrEqual(0);
    expect(errorFrame).toBeGreaterThan(firstFrame);
    expect(done).toBeGreaterThan(errorFrame);
    expect(body.trim().endsWith('data: [DONE]')).toBe(true);

    const errorLine = body
      .slice(errorFrame)
      .split('\n')
      .find((line) => line.startsWith('data: '));
    expect(JSON.parse(errorLine!.slice('data: '.length))).toEqual({
      error: {
        message: 'upstream exploded mid-chat',
        type: 'server_error',
        code: 'internal_error'
      }
    });
  });

  it('streams /v1/messages through the translator for a chat-only provider', async () => {
    // ONLY streamChatCompletion — no messages(), no streamMessages() — so
    // streamAnthropicMessage must take the openaiChunksToAnthropicEvents
    // branch instead of the native passthrough or the buffered fallback.
    const app = buildStreamingServer(async function* () {
      yield {
        type: 'chat.completion.chunk',
        data: {
          id: 'chunk_tr',
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }]
        }
      };
      yield {
        type: 'chat.completion.chunk',
        data: {
          id: 'chunk_tr',
          object: 'chat.completion.chunk',
          choices: [
            { index: 0, delta: { reasoning_content: 'ponder' }, finish_reason: null }
          ]
        }
      };
      yield {
        type: 'chat.completion.chunk',
        data: {
          id: 'chunk_tr',
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: { content: 'Hel' }, finish_reason: null }]
        }
      };
      yield {
        type: 'chat.completion.chunk',
        data: {
          id: 'chunk_tr',
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: { content: 'lo' }, finish_reason: null }]
        }
      };
      yield {
        type: 'chat.completion.chunk',
        data: {
          id: 'chunk_tr',
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          usage: { completion_tokens: 4 }
        }
      };
    });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/messages',
      headers: { authorization: 'Bearer local-key' },
      payload: {
        model: 'coding-fast',
        max_tokens: 64,
        stream: true,
        messages: [{ role: 'user', content: 'hello' }]
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/event-stream');

    const body = response.body;
    const messageStart = body.indexOf('event: message_start');
    const thinkingStart = body.indexOf(
      'data: {"index":0,"content_block":{"type":"thinking","thinking":""}}'
    );
    const thinkingDelta = body.indexOf('"type":"thinking_delta","thinking":"ponder"');
    const textStart = body.indexOf(
      'data: {"index":1,"content_block":{"type":"text","text":""}}'
    );
    const helDelta = body.indexOf('"type":"text_delta","text":"Hel"');
    const loDelta = body.indexOf('"type":"text_delta","text":"lo"');
    const thinkingStop = body.indexOf('data: {"index":0}');
    const textStop = body.indexOf('data: {"index":1}');
    const messageDelta = body.indexOf('event: message_delta');
    const messageStop = body.indexOf('event: message_stop');

    // message_start opens the lifecycle before any content delta.
    expect(messageStart).toBeGreaterThanOrEqual(0);
    expect(thinkingStart).toBeGreaterThan(messageStart);
    expect(thinkingDelta).toBeGreaterThan(thinkingStart);
    // Reasoning → text kind switch: the thinking block closes at index 0 and
    // the text block reopens at index 1 before the first text delta.
    expect(thinkingStop).toBeGreaterThan(thinkingDelta);
    expect(textStart).toBeGreaterThan(thinkingStop);
    expect(helDelta).toBeGreaterThan(textStart);
    // TWO distinct text_delta frames — the buffered fallback would merge
    // 'Hel'+'lo' into a single delta.
    expect(loDelta).toBeGreaterThan(helDelta);
    // Closing sequence: the open text block stops, then message_delta, then
    // message_stop last.
    expect(textStop).toBeGreaterThan(loDelta);
    expect(messageDelta).toBeGreaterThan(textStop);
    expect(messageStop).toBeGreaterThan(messageDelta);
    expect(body.slice(messageDelta)).toContain('"stop_reason":"end_turn"');
    expect(body.slice(messageDelta)).toContain('"output_tokens":4');
    // message_stop is the last lifecycle frame.
    expect(body.trim().endsWith('data: {"type":"message_stop"}')).toBe(true);
  });
});

describe('server /v1/responses streaming surface', () => {
  const headers = { authorization: 'Bearer local-key' };

  // The provider request/response types are not exported from the core index,
  // so derive them from the adapter (the tools-describe precedent).
  type ResponsesFn = NonNullable<ProviderAdapter['responses']>;
  type ResponsesRequest = Parameters<ResponsesFn>[0];
  type StreamResponsesFn = NonNullable<ProviderAdapter['streamResponses']>;
  type ChatCompletionFn = NonNullable<ProviderAdapter['chatCompletion']>;
  type ChatRequest = Parameters<ChatCompletionFn>[0];
  type TextResult = Awaited<ReturnType<ChatCompletionFn>>;

  /** The `coding-fast` alias resolves to the openai provider (default registry),
   *  so an injected openai stub owns the whole /v1/responses surface. */
  function buildResponsesServer(adapter: ProviderAdapter) {
    return buildServer({
      gatewayApiKeys: ['local-key'],
      providers: { openai: adapter }
    });
  }

  function injectStreamingResponse(
    app: FastifyInstance,
    payload: Record<string, unknown> = { model: 'coding-fast', stream: true, input: 'hi' }
  ) {
    return app.inject({
      method: 'POST',
      url: '/v1/responses',
      headers,
      payload
    });
  }

  /** Named-event frames (`event: X\ndata: {...}`) as { event, data } pairs. */
  function parseNamedSseFrames(body: string): Array<{ event: string; data: any }> {
    return body
      .split('\n\n')
      .filter((frame) => frame.trim().length > 0)
      .map((frame) => {
        const lines = frame.split('\n');
        const eventLine = lines.find((line) => line.startsWith('event: '));
        const dataLine = lines.find((line) => line.startsWith('data: '));
        return {
          event: eventLine!.slice('event: '.length),
          data: JSON.parse(dataLine!.slice('data: '.length))
        };
      });
  }

  function chatChunk(
    delta: ProviderChatCompletionChunk['choices'][number]['delta'],
    finish: ProviderChatCompletionChunk['choices'][number]['finish_reason'],
    usage?: { prompt_tokens: number; completion_tokens: number }
  ): ProviderStreamEvent {
    return {
      type: 'chat.completion.chunk',
      data: {
        id: 'chunk_resp_tr',
        object: 'chat.completion.chunk',
        created: 1_700_000_000,
        model: 'gpt-6.1-sol',
        choices: [{ index: 0, delta, finish_reason: finish }],
        ...(usage ? { usage } : {})
      }
    };
  }

  it('passes a native streamResponses stream through verbatim with no [DONE]', async () => {
    const created = {
      type: 'response.created',
      response: {
        id: 'resp_native_1',
        object: 'response',
        created_at: 1_700_000_000,
        status: 'in_progress',
        model: 'gpt-6.1-sol',
        output: [],
        usage: null
      }
    };
    const delta = {
      type: 'response.output_text.delta',
      item_id: 'msg_native_1',
      output_index: 0,
      content_index: 0,
      delta: 'Hi'
    };
    const completed = {
      type: 'response.completed',
      response: {
        id: 'resp_native_1',
        object: 'response',
        created_at: 1_700_000_000,
        status: 'completed',
        model: 'gpt-6.1-sol',
        output: [],
        usage: { input_tokens: 4, output_tokens: 1 }
      }
    };
    const app = buildResponsesServer({
      id: 'openai',
      async *streamResponses(): AsyncGenerator<ProviderStreamEvent> {
        yield { type: 'response.created', data: created };
        yield { type: 'response.output_text.delta', data: delta };
        yield { type: 'response.completed', data: completed };
      }
    });

    const response = await injectStreamingResponse(app);

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/event-stream');
    const frames = parseNamedSseFrames(response.body);
    expect(frames.map((frame) => frame.event)).toEqual([
      'response.created',
      'response.output_text.delta',
      'response.completed'
    ]);
    // The native payloads ride through verbatim — no reshaping.
    expect(frames[0].data).toEqual(created);
    expect(frames[1].data).toEqual(delta);
    expect(frames[2].data).toEqual(completed);
    // Responses streams end on response.completed — no [DONE] sentinel.
    expect(response.body.includes('[DONE]')).toBe(false);
  });

  it('translates a chat-only streamChatCompletion into the Responses event lifecycle', async () => {
    // ONLY streamChatCompletion — no streamResponses, no responses() — so
    // streamResponse must take the chatChunksToResponsesEvents branch.
    const app = buildResponsesServer({
      id: 'openai',
      async *streamChatCompletion(): AsyncGenerator<ProviderStreamEvent> {
        yield chatChunk({ role: 'assistant' }, null);
        yield chatChunk({ content: 'Hello' }, null);
        yield chatChunk({ content: '!' }, null);
        yield chatChunk({}, 'stop', { prompt_tokens: 5, completion_tokens: 2 });
      }
    });

    const response = await injectStreamingResponse(app);

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/event-stream');
    const frames = parseNamedSseFrames(response.body);
    expect(frames.map((frame) => frame.event)).toEqual([
      'response.created',
      'response.output_item.added',
      'response.content_part.added',
      'response.output_text.delta',
      'response.output_text.delta',
      'response.output_text.done',
      'response.content_part.done',
      'response.output_item.done',
      'response.completed'
    ]);
    // Chat usage maps onto the Responses usage shape on the completed frame.
    const completed = frames.at(-1)!.data as { response: { usage: unknown } };
    expect(completed.response.usage).toEqual({ input_tokens: 5, output_tokens: 2 });
    // The two text deltas concatenate to the full answer.
    const text = frames
      .filter((frame) => frame.event === 'response.output_text.delta')
      .map((frame) => (frame.data as { delta: string }).delta)
      .join('');
    expect(text).toBe('Hello!');
    expect(response.body.includes('[DONE]')).toBe(false);
  });

  it('replays a buffered responses() result as the created → delta → completed lifecycle', async () => {
    const responses: ResponsesFn = vi.fn(async (_request: ResponsesRequest) => ({
      id: 'resp_x',
      model: 'coding-fast',
      content: 'Done.',
      usage: { inputTokens: 3, outputTokens: 1 }
    }));
    const app = buildResponsesServer({ id: 'openai', responses });

    const response = await injectStreamingResponse(app);

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/event-stream');
    const frames = parseNamedSseFrames(response.body);
    // Exactly three events; the completed frame is the terminal frame.
    expect(frames.map((frame) => frame.event)).toEqual([
      'response.created',
      'response.output_text.delta',
      'response.completed'
    ]);
    expect(frames[0].data).toMatchObject({
      response: { id: 'resp_x', status: 'in_progress', output: [], usage: null }
    });
    expect(frames[1].data).toMatchObject({ delta: 'Done.' });
    expect(frames[2].data).toMatchObject({
      response: {
        id: 'resp_x',
        status: 'completed',
        output: [{ type: 'message', role: 'assistant', content: 'Done.' }],
        usage: { input_tokens: 3, output_tokens: 1 }
      }
    });
    expect(response.body.includes('[DONE]')).toBe(false);
  });

  it('forwards Responses tool history, tools, and tool_choice verbatim to a native streamResponses', async () => {
    const input = [
      { type: 'message', role: 'user', content: 'weather in Tokyo?' },
      { type: 'function_call', call_id: 'call_1', name: 'get_weather', arguments: '{"city":"Tokyo"}' },
      { type: 'function_call_output', call_id: 'call_1', output: '{"temp_c":18}' }
    ];
    const tools = [
      {
        type: 'function',
        name: 'get_weather',
        parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] }
      }
    ];
    const streamResponses: StreamResponsesFn = vi.fn(
      async function* (): AsyncGenerator<ProviderStreamEvent> {
        yield {
          type: 'response.created',
          data: { type: 'response.created', response: { id: 'resp_tool_loop', status: 'in_progress' } }
        };
        yield {
          type: 'response.completed',
          data: { type: 'response.completed', response: { id: 'resp_tool_loop', status: 'completed' } }
        };
      }
    );
    const app = buildResponsesServer({ id: 'openai', supportsTools: true, streamResponses });

    const response = await injectStreamingResponse(app, {
      model: 'coding-fast',
      stream: true,
      input,
      tools,
      tool_choice: 'auto'
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/event-stream');
    // The SSE response streams whatever the stub yields.
    const frames = parseNamedSseFrames(response.body);
    expect(frames.map((frame) => frame.event)).toEqual(['response.created', 'response.completed']);

    // The tool loop reached the native provider verbatim: flat Responses tools,
    // the 'auto' choice, and the function_call/function_call_output history.
    const received = vi.mocked(streamResponses).mock.calls[0][0];
    expect(received.input).toEqual(input);
    expect(received.tools).toEqual(tools);
    expect(received.toolChoice).toBe('auto');
  });

  it('maps a chat tool call to one function_call output item on non-stream /v1/responses', async () => {
    const chatCompletion: ChatCompletionFn = vi.fn(
      async (request: ChatRequest): Promise<TextResult> => ({
        id: 'chatcmpl_resp_tools',
        model: request.model,
        content: '',
        toolCalls: [
          { id: 'call_9', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Tokyo"}' } }
        ],
        usage: { inputTokens: 9, outputTokens: 4 }
      })
    );
    const app = buildResponsesServer({ id: 'openai', supportsTools: true, chatCompletion });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/responses',
      headers,
      payload: {
        model: 'coding-fast',
        input: [
          { type: 'message', role: 'user', content: 'weather in Tokyo?' },
          { type: 'function_call', call_id: 'call_1', name: 'get_weather', arguments: '{"city":"Tokyo"}' },
          { type: 'function_call_output', call_id: 'call_1', output: '{"temp_c":18}' }
        ],
        tools: [
          {
            type: 'function',
            name: 'get_weather',
            parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] }
          }
        ],
        tool_choice: 'auto'
      }
    });

    expect(response.statusCode).toBe(200);
    // Exactly one function_call item — the empty content emits NO message item.
    expect(response.json()).toMatchObject({
      object: 'response',
      status: 'completed',
      output_text: '',
      output: [
        { type: 'function_call', call_id: 'call_9', name: 'get_weather', arguments: '{"city":"Tokyo"}' }
      ],
      usage: { input_tokens: 9, output_tokens: 4 }
    });

    // The chat request carried the nested chat tools and the normalized
    // history: function_call → assistant tool_calls, function_call_output →
    // role:'tool' with its tool_call_id.
    const received = vi.mocked(chatCompletion).mock.calls[0][0];
    expect(received.tools).toEqual([
      {
        type: 'function',
        function: {
          name: 'get_weather',
          parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] }
        }
      }
    ]);
    expect(received.messages).toEqual([
      { role: 'user', content: 'weather in Tokyo?' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          { id: 'call_1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Tokyo"}' } }
        ]
      },
      { role: 'tool', tool_call_id: 'call_1', content: '{"temp_c":18}' }
    ]);
  });

  it('keeps the JSON error envelope for an unknown model on streaming /v1/responses', async () => {
    const app = buildResponsesServer({
      id: 'openai',
      async *streamResponses(): AsyncGenerator<ProviderStreamEvent> {}
    });

    const response = await injectStreamingResponse(app, {
      model: 'nope/does-not-exist',
      stream: true,
      input: 'hi'
    });

    // The unknown model fails on the route's first-frame pre-pull, BEFORE any
    // SSE header is committed — the JSON error handler must still own it.
    expect(response.statusCode).toBe(404);
    expect(response.headers['content-type']).not.toContain('text/event-stream');
    const envelope = response.json();
    expect(envelope.error.message).toContain('nope/does-not-exist');
    expect(envelope.error.type).toBe('invalid_request_error');
  });

  it('rejects streaming tools on a provider without supportsTools with the honest 400', async () => {
    const streamResponses: StreamResponsesFn = vi.fn(
      async function* (): AsyncGenerator<ProviderStreamEvent> {}
    );
    const app = buildResponsesServer({ id: 'openai', streamResponses });

    const response = await injectStreamingResponse(app, {
      model: 'coding-fast',
      stream: true,
      input: 'weather in Tokyo?',
      tools: [
        {
          type: 'function',
          name: 'get_weather',
          parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] }
        }
      ]
    });

    // The gate fires on the route's first-frame pre-pull, so the honest 400
    // stays a normal JSON error envelope — not a half-open SSE stream.
    expect(response.statusCode).toBe(400);
    expect(response.headers['content-type']).not.toContain('text/event-stream');
    expect(response.json()).toEqual({
      error: {
        message: 'Unsupported operation: responses.tools',
        type: 'invalid_request_error',
        code: 'unsupported_operation'
      }
    });
    // The gate fires BEFORE the provider: the stub was never reached.
    expect(vi.mocked(streamResponses).mock.calls).toHaveLength(0);
  });

  it('delivers mid-stream responses failures as an in-band named error event', async () => {
    const app = buildResponsesServer({
      id: 'openai',
      async *streamResponses(): AsyncGenerator<ProviderStreamEvent> {
        yield {
          type: 'response.created',
          data: { type: 'response.created', response: { id: 'resp_then_boom', status: 'in_progress' } }
        };
        throw new Error('vendor exploded');
      }
    });

    const response = await injectStreamingResponse(app);

    // After the first frame the 200 + SSE headers are committed, so the
    // failure rides in-band as a named `error` event.
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/event-stream');

    const frames = parseNamedSseFrames(response.body);
    expect(frames.map((frame) => frame.event)).toEqual(['response.created', 'error']);
    expect(frames[1].data).toEqual({
      type: 'error',
      code: 'internal_error',
      message: 'vendor exploded'
    });
    // The error frame terminates the stream — nothing follows, no [DONE].
    expect(response.body.includes('[DONE]')).toBe(false);
    expect(response.body.endsWith('\n\n')).toBe(true);
  });
});

describe('server tools end-to-end (mocked providers)', () => {
  // The get_weather fixture — readable names and arguments make the
  // round-trip assertions scannable.
  const WEATHER_TOOL_OPENAI = [
    {
      type: 'function',
      function: {
        name: 'get_weather',
        description: 'Get current weather for a city',
        parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] }
      }
    }
  ];
  const WEATHER_TOOL_ANTHROPIC = [
    {
      name: 'get_weather',
      description: 'Get current weather for a city',
      input_schema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] }
    }
  ];
  const TOOL_CALL = {
    id: 'call_weather_1',
    type: 'function' as const,
    function: { name: 'get_weather', arguments: '{"city":"Tokyo"}' }
  };
  const TOOL_RESULT = '{"temperature":18,"condition":"rain"}';

  // The provider request/response types are not exported from the core index,
  // so derive them from the adapter (the buildStreamingServer precedent).
  type ChatCompletionFn = NonNullable<ProviderAdapter['chatCompletion']>;
  type ChatRequest = Parameters<ChatCompletionFn>[0];
  type TextResult = Awaited<ReturnType<ChatCompletionFn>>;
  type StreamChatFn = NonNullable<ProviderAdapter['streamChatCompletion']>;
  type NativeMessagesFn = NonNullable<ProviderAdapter['messages']>;
  type NativeMessagesRequest = Parameters<NativeMessagesFn>[0];
  type StreamMessagesFn = NonNullable<ProviderAdapter['streamMessages']>;

  const headers = { authorization: 'Bearer local-key' };

  /** One data frame per provider chunk, [DONE] excluded (the file's SSE helper pattern). */
  function parseOpenAiSseFrames(body: string): unknown[] {
    return body
      .split('\n\n')
      .filter((frame) => frame.startsWith('data: ') && !frame.includes('[DONE]'))
      .map((frame) => JSON.parse(frame.slice('data: '.length)));
  }

  /** Named-event frames (`event: X\ndata: {...}`) as { event, data } pairs. */
  function parseAnthropicSseFrames(body: string): Array<{ event?: string; data: any }> {
    return body
      .split('\n\n')
      .filter((frame) => frame.trim().length > 0)
      .map((frame) => {
        const lines = frame.split('\n');
        const eventLine = lines.find((line) => line.startsWith('event: '));
        const dataLine = lines.find((line) => line.startsWith('data: '));
        return {
          event: eventLine?.slice('event: '.length),
          data: dataLine ? JSON.parse(dataLine.slice('data: '.length)) : undefined
        };
      });
  }

  /** Hermetic gateway: the injected mock is the only provider; the registry
   *  entry routes one model id at it. No credentials, no network. */
  function buildToolsServer(adapter: ProviderAdapter, modelId: string) {
    return buildServer({
      gatewayApiKeys: ['local-key'],
      providers: { [adapter.id]: adapter },
      registry: [{ id: modelId, provider: adapter.id, providerModel: 'fixture-upstream-model' }]
    });
  }

  function buildChatChunk(
    delta: ProviderChatCompletionChunk['choices'][number]['delta'],
    finish: ProviderChatCompletionChunk['choices'][number]['finish_reason']
  ): ProviderStreamEvent {
    return {
      type: 'chat.completion.chunk',
      data: {
        id: 'chunk_tools',
        object: 'chat.completion.chunk',
        created: 1_700_000_000,
        model: 'fixture-upstream-model',
        choices: [{ index: 0, delta, finish_reason: finish }]
      }
    };
  }

  it('serves tool calls on /v1/chat/completions and carries the tool-message history back (two-step loop)', async () => {
    const chatCompletion: ChatCompletionFn = vi.fn(
      async (request: ChatRequest): Promise<TextResult> =>
        request.messages.length === 1
          ? {
              id: 'chatcmpl_tools_1',
              model: request.model,
              content: '',
              toolCalls: [TOOL_CALL],
              finishReason: 'tool_calls'
            }
          : {
              id: 'chatcmpl_tools_2',
              model: request.model,
              content: 'It is raining and 18°C in Tokyo.',
              finishReason: 'stop'
            }
    );
    const app = buildToolsServer(
      { id: 'tools-chat', supportsTools: true, chatCompletion },
      'tools/chat'
    );

    const first = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers,
      payload: {
        model: 'tools/chat',
        messages: [{ role: 'user', content: 'What is the weather in Tokyo?' }],
        tools: WEATHER_TOOL_OPENAI
      }
    });

    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({
      object: 'chat.completion',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: '', tool_calls: [TOOL_CALL] },
          finish_reason: 'tool_calls'
        }
      ]
    });
    // The OpenAI-shaped tool definitions reach the provider verbatim.
    expect(vi.mocked(chatCompletion).mock.calls[0][0].tools).toEqual(WEATHER_TOOL_OPENAI);

    // Step 2: the client answers the call and replays the history.
    const second = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers,
      payload: {
        model: 'tools/chat',
        messages: [
          { role: 'user', content: 'What is the weather in Tokyo?' },
          { role: 'assistant', content: null, tool_calls: [TOOL_CALL] },
          { role: 'tool', tool_call_id: 'call_weather_1', content: TOOL_RESULT }
        ],
        tools: WEATHER_TOOL_OPENAI
      }
    });

    expect(second.statusCode).toBe(200);
    expect(second.json()).toMatchObject({
      choices: [{ message: { content: 'It is raining and 18°C in Tokyo.' }, finish_reason: 'stop' }]
    });

    // The mock received the tool history verbatim: content:null normalized to
    // '', the tool_calls array intact, and the role:'tool' reply with its id.
    const followUp = vi.mocked(chatCompletion).mock.calls[1][0];
    expect(followUp.messages[1]).toEqual({
      role: 'assistant',
      content: '',
      tool_calls: [TOOL_CALL]
    });
    expect(followUp.messages[2]).toEqual({
      role: 'tool',
      tool_call_id: 'call_weather_1',
      content: TOOL_RESULT
    });
  });

  it('streams fragmented delta.tool_calls on /v1/chat/completions and finishes with tool_calls', async () => {
    const streamChatCompletion: StreamChatFn = vi.fn(async function* (
      request: ChatRequest
    ): AsyncGenerator<ProviderStreamEvent> {
      void request;
      yield buildChatChunk(
        {
          tool_calls: [
            { index: 0, id: 'call_weather_1', type: 'function', function: { name: 'get_weather', arguments: '' } }
          ]
        },
        null
      );
      yield buildChatChunk({ tool_calls: [{ index: 0, function: { arguments: '{"city":' } }] }, null);
      yield buildChatChunk({ tool_calls: [{ index: 0, function: { arguments: '"Tokyo"}' } }] }, null);
      yield buildChatChunk({}, 'tool_calls');
    });
    const app = buildToolsServer(
      { id: 'tools-chat', supportsTools: true, streamChatCompletion },
      'tools/chat'
    );

    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers,
      payload: {
        model: 'tools/chat',
        stream: true,
        messages: [{ role: 'user', content: 'What is the weather in Tokyo?' }],
        tools: WEATHER_TOOL_OPENAI
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/event-stream');

    const frames = parseOpenAiSseFrames(response.body);
    expect(frames).toHaveLength(4);
    // Seed fragment: id + name arrive first.
    expect(frames[0]).toMatchObject({
      choices: [
        {
          delta: {
            tool_calls: [
              { index: 0, id: 'call_weather_1', function: { name: 'get_weather' } }
            ]
          },
          finish_reason: null
        }
      ]
    });
    // The argument slices ride their own frames, in order.
    expect(frames[1]).toMatchObject({
      choices: [{ delta: { tool_calls: [{ function: { arguments: '{"city":' } }] } }]
    });
    expect(frames[2]).toMatchObject({
      choices: [{ delta: { tool_calls: [{ function: { arguments: '"Tokyo"}' } }] } }]
    });
    // The finish closes the stream; [DONE] still terminates the body.
    expect(frames[3]).toMatchObject({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] });
    expect(response.body.trim().endsWith('data: [DONE]')).toBe(true);

    // The OpenAI-shaped tools reached the streaming provider too.
    expect(vi.mocked(streamChatCompletion).mock.calls[0][0].tools).toEqual(WEATHER_TOOL_OPENAI);
  });

  it('maps a native provider tool result to a tool_use block on /v1/messages (non-stream)', async () => {
    const messages: NativeMessagesFn = vi.fn(
      async (request: NativeMessagesRequest): Promise<TextResult> => ({
        id: 'msg_tools_native',
        model: request.model,
        content: '',
        toolCalls: [
          { id: 'call_native_1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Tokyo"}' } }
        ],
        finishReason: 'tool_calls',
        usage: { inputTokens: 9, outputTokens: 3 }
      })
    );
    const app = buildToolsServer(
      { id: 'tools-native', supportsTools: true, messages },
      'tools/native'
    );

    const response = await app.inject({
      method: 'POST',
      url: '/v1/messages',
      headers,
      payload: {
        model: 'tools/native',
        max_tokens: 256,
        messages: [{ role: 'user', content: 'What is the weather in Tokyo?' }],
        tools: WEATHER_TOOL_ANTHROPIC
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      id: 'msg_tools_native',
      type: 'message',
      stop_reason: 'tool_use',
      usage: { input_tokens: 9, output_tokens: 3 },
      // The arguments string is parsed back into the tool_use input object.
      content: [
        { type: 'text', text: '' },
        { type: 'tool_use', id: 'call_native_1', name: 'get_weather', input: { city: 'Tokyo' } }
      ]
    });
    // The Anthropic-shaped tool definitions reached the native provider verbatim.
    expect(vi.mocked(messages).mock.calls[0][0].tools).toEqual(WEATHER_TOOL_ANTHROPIC);
  });

  it('frames a native provider tool lifecycle through as named SSE events on streaming /v1/messages', async () => {
    const streamMessages: StreamMessagesFn = vi.fn(
      async function* (): AsyncGenerator<ProviderStreamEvent> {
        yield {
          type: 'content_block_start',
          data: { index: 0, content_block: { type: 'tool_use', id: 'call_native_2', name: 'get_weather', input: {} } }
        };
        yield {
          type: 'content_block_delta',
          data: { index: 0, delta: { type: 'input_json_delta', partial_json: '{"city":"Tokyo"}' } }
        };
        yield { type: 'content_block_stop', data: { index: 0 } };
        yield {
          type: 'message_delta',
          data: { delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 5 } }
        };
        yield { type: 'message_stop', data: { type: 'message_stop' } };
      }
    );
    const app = buildToolsServer(
      { id: 'tools-native', supportsTools: true, streamMessages },
      'tools/native'
    );

    const response = await app.inject({
      method: 'POST',
      url: '/v1/messages',
      headers,
      payload: {
        model: 'tools/native',
        max_tokens: 256,
        stream: true,
        messages: [{ role: 'user', content: 'What is the weather in Tokyo?' }],
        tools: WEATHER_TOOL_ANTHROPIC
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/event-stream');

    const frames = parseAnthropicSseFrames(response.body);
    expect(frames.map((frame) => frame.event)).toEqual([
      'content_block_start',
      'content_block_delta',
      'content_block_stop',
      'message_delta',
      'message_stop'
    ]);
    expect(frames[0].data).toEqual({
      index: 0,
      content_block: { type: 'tool_use', id: 'call_native_2', name: 'get_weather', input: {} }
    });
    expect(frames[1].data).toEqual({
      index: 0,
      delta: { type: 'input_json_delta', partial_json: '{"city":"Tokyo"}' }
    });
    expect(frames[2].data).toEqual({ index: 0 });
    expect(frames[3].data).toEqual({
      delta: { stop_reason: 'tool_use', stop_sequence: null },
      usage: { output_tokens: 5 }
    });
  });

  it('converts Anthropic tools and tool history for a chat-only provider and maps the reply to tool_use (non-stream)', async () => {
    const chatCompletion: ChatCompletionFn = vi.fn(
      async (request: ChatRequest): Promise<TextResult> => ({
        id: 'chatcmpl_bridge_tool',
        model: request.model,
        content: '',
        toolCalls: [
          { id: 'call_bridge_next', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Osaka"}' } }
        ],
        finishReason: 'tool_calls'
      })
    );
    const app = buildToolsServer(
      { id: 'tools-bridge', supportsTools: true, chatCompletion },
      'tools/bridge'
    );

    const response = await app.inject({
      method: 'POST',
      url: '/v1/messages',
      headers,
      payload: {
        model: 'tools/bridge',
        max_tokens: 256,
        messages: [
          { role: 'user', content: 'What is the weather in Tokyo? Call the tool.' },
          {
            role: 'assistant',
            content: [{ type: 'tool_use', id: 'call_weather_1', name: 'get_weather', input: { city: 'Tokyo' } }]
          },
          {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: 'call_weather_1', content: TOOL_RESULT }]
          }
        ],
        tools: WEATHER_TOOL_ANTHROPIC
      }
    });

    expect(response.statusCode).toBe(200);
    // The reply's arguments string arrives as a parsed tool_use input object.
    expect(response.json()).toMatchObject({
      type: 'message',
      stop_reason: 'tool_use',
      content: [
        { type: 'text', text: '' },
        { type: 'tool_use', id: 'call_bridge_next', name: 'get_weather', input: { city: 'Osaka' } }
      ]
    });

    // The mock saw OpenAI-shaped tools and the converted history: the
    // tool_use block became assistant tool_calls, the tool_result block
    // became a role:'tool' message with its tool_call_id.
    const received = vi.mocked(chatCompletion).mock.calls[0][0];
    expect(received.tools).toEqual(WEATHER_TOOL_OPENAI);
    expect(received.maxTokens).toBe(256);
    expect(received.messages).toEqual([
      { role: 'user', content: 'What is the weather in Tokyo? Call the tool.' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          { id: 'call_weather_1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Tokyo"}' } }
        ]
      },
      { role: 'tool', tool_call_id: 'call_weather_1', content: TOOL_RESULT }
    ]);
  });

  it('accumulates fragmented delta.tool_calls into one tool_use lifecycle for a chat-only provider (stream)', async () => {
    const streamChatCompletion: StreamChatFn = vi.fn(async function* (
      request: ChatRequest
    ): AsyncGenerator<ProviderStreamEvent> {
      void request;
      yield buildChatChunk(
        {
          tool_calls: [
            { index: 0, id: 'call_stream_1', type: 'function', function: { name: 'get_weather', arguments: '' } }
          ]
        },
        null
      );
      yield buildChatChunk({ tool_calls: [{ index: 0, function: { arguments: '{"city":' } }] }, null);
      yield buildChatChunk({ tool_calls: [{ index: 0, function: { arguments: '"Tokyo"}' } }] }, null);
      yield buildChatChunk({}, 'tool_calls');
    });
    const app = buildToolsServer(
      { id: 'tools-bridge', supportsTools: true, streamChatCompletion },
      'tools/bridge'
    );

    const response = await app.inject({
      method: 'POST',
      url: '/v1/messages',
      headers,
      payload: {
        model: 'tools/bridge',
        max_tokens: 256,
        stream: true,
        messages: [
          { role: 'user', content: 'What is the weather in Tokyo? Call the tool.' },
          {
            role: 'assistant',
            content: [{ type: 'tool_use', id: 'call_weather_1', name: 'get_weather', input: { city: 'Tokyo' } }]
          },
          {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: 'call_weather_1', content: TOOL_RESULT }]
          }
        ],
        tools: WEATHER_TOOL_ANTHROPIC
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/event-stream');

    // The complete Claude-Code-client lifecycle: the fragments accumulate and
    // the FULL arguments JSON rides ONE input_json_delta.
    const frames = parseAnthropicSseFrames(response.body);
    expect(frames.map((frame) => frame.event)).toEqual([
      'message_start',
      'content_block_start',
      'content_block_delta',
      'content_block_stop',
      'message_delta',
      'message_stop'
    ]);
    expect(frames[0].data).toEqual({
      message: {
        id: 'chunk_tools',
        type: 'message',
        role: 'assistant',
        model: 'fixture-upstream-model',
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: 0 }
      }
    });
    expect(frames[1].data).toEqual({
      index: 0,
      content_block: { type: 'tool_use', id: 'call_stream_1', name: 'get_weather', input: {} }
    });
    const jsonDeltas = frames.filter((frame) => frame.event === 'content_block_delta');
    expect(jsonDeltas).toHaveLength(1);
    expect(jsonDeltas[0].data).toEqual({
      index: 0,
      delta: { type: 'input_json_delta', partial_json: '{"city":"Tokyo"}' }
    });
    expect(frames[3].data).toEqual({ index: 0 });
    expect(frames[4].data).toEqual({
      delta: { stop_reason: 'tool_use', stop_sequence: null },
      usage: { output_tokens: 0 }
    });
    expect(frames[5].data).toEqual({ type: 'message_stop' });

    // The converted history and OpenAI-shaped tools reached the stream too.
    const received = vi.mocked(streamChatCompletion).mock.calls[0][0];
    expect(received.tools).toEqual(WEATHER_TOOL_OPENAI);
    expect(received.messages).toEqual([
      { role: 'user', content: 'What is the weather in Tokyo? Call the tool.' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          { id: 'call_weather_1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Tokyo"}' } }
        ]
      },
      { role: 'tool', tool_call_id: 'call_weather_1', content: TOOL_RESULT }
    ]);
  });

  describe('honest 400s for tools on providers without supportsTools', () => {
    // Web-bridge shape: chat-only, no supportsTools flag — the tool gate must
    // fire before the provider ever sees the request.
    function buildPlainBridgeServer(
      chat: ChatCompletionFn,
      stream: StreamChatFn
    ) {
      return buildServer({
        gatewayApiKeys: ['local-key'],
        providers: { 'web-bridge': { id: 'web-bridge', chatCompletion: chat, streamChatCompletion: stream } },
        registry: [{ id: 'web-bridge/plain', provider: 'web-bridge', providerModel: 'plain-upstream' }]
      });
    }

    it('rejects tools on /v1/chat/completions with the honest OpenAI 400 envelope', async () => {
      const chat: ChatCompletionFn = vi.fn(
        async (request: ChatRequest): Promise<TextResult> => ({
          id: 'chatcmpl_plain',
          model: request.model,
          content: 'plain ok'
        })
      );
      const stream: StreamChatFn = vi.fn(
        async function* (): AsyncGenerator<ProviderStreamEvent> {}
      );
      const app = buildPlainBridgeServer(chat, stream);

      const response = await app.inject({
        method: 'POST',
        url: '/v1/chat/completions',
        headers,
        payload: {
          model: 'web-bridge/plain',
          messages: [{ role: 'user', content: 'What is the weather in Tokyo?' }],
          tools: WEATHER_TOOL_OPENAI
        }
      });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({
        error: {
          message: 'Unsupported operation: tools',
          type: 'invalid_request_error',
          code: 'unsupported_operation'
        }
      });
      // The gate fires BEFORE the provider: tools are never silently dropped.
      expect(vi.mocked(chat).mock.calls).toHaveLength(0);
    });

    it('rejects tools on /v1/messages with the honest Anthropic 400 envelope', async () => {
      const chat: ChatCompletionFn = vi.fn(
        async (request: ChatRequest): Promise<TextResult> => ({
          id: 'chatcmpl_plain',
          model: request.model,
          content: 'plain ok'
        })
      );
      const stream: StreamChatFn = vi.fn(
        async function* (): AsyncGenerator<ProviderStreamEvent> {}
      );
      const app = buildPlainBridgeServer(chat, stream);

      const response = await app.inject({
        method: 'POST',
        url: '/v1/messages',
        headers,
        payload: {
          model: 'web-bridge/plain',
          max_tokens: 256,
          messages: [{ role: 'user', content: 'What is the weather in Tokyo?' }],
          tools: WEATHER_TOOL_ANTHROPIC
        }
      });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({
        type: 'error',
        error: { type: 'invalid_request_error', message: 'Unsupported operation: tools' }
      });
      expect(vi.mocked(chat).mock.calls).toHaveLength(0);
    });

    it('answers streaming tools requests with the JSON 400, not a half-open SSE stream', async () => {
      const chat: ChatCompletionFn = vi.fn(
        async (request: ChatRequest): Promise<TextResult> => ({
          id: 'chatcmpl_plain',
          model: request.model,
          content: 'plain ok'
        })
      );
      const stream: StreamChatFn = vi.fn(
        async function* (): AsyncGenerator<ProviderStreamEvent> {}
      );
      const app = buildPlainBridgeServer(chat, stream);

      const chatResponse = await app.inject({
        method: 'POST',
        url: '/v1/chat/completions',
        headers,
        payload: {
          model: 'web-bridge/plain',
          stream: true,
          messages: [{ role: 'user', content: 'What is the weather in Tokyo?' }],
          tools: WEATHER_TOOL_OPENAI
        }
      });
      expect(chatResponse.statusCode).toBe(400);
      expect(chatResponse.headers['content-type']).not.toContain('text/event-stream');
      expect(chatResponse.json()).toEqual({
        error: {
          message: 'Unsupported operation: tools',
          type: 'invalid_request_error',
          code: 'unsupported_operation'
        }
      });

      const messagesResponse = await app.inject({
        method: 'POST',
        url: '/v1/messages',
        headers,
        payload: {
          model: 'web-bridge/plain',
          max_tokens: 256,
          stream: true,
          messages: [{ role: 'user', content: 'What is the weather in Tokyo?' }],
          tools: WEATHER_TOOL_ANTHROPIC
        }
      });
      expect(messagesResponse.statusCode).toBe(400);
      expect(messagesResponse.headers['content-type']).not.toContain('text/event-stream');
      expect(messagesResponse.json()).toEqual({
        type: 'error',
        error: { type: 'invalid_request_error', message: 'Unsupported operation: tools' }
      });
      // Neither streaming provider entry point was reached.
      expect(vi.mocked(stream).mock.calls).toHaveLength(0);
    });

    it('still serves plain-text requests on the same provider (the gate fires only with tools)', async () => {
      const chat: ChatCompletionFn = vi.fn(
        async (request: ChatRequest): Promise<TextResult> => ({
          id: 'chatcmpl_plain',
          model: request.model,
          content: 'plain ok'
        })
      );
      const stream: StreamChatFn = vi.fn(async function* (): AsyncGenerator<ProviderStreamEvent> {
        yield buildChatChunk({ content: 'plain stream ok' }, 'stop');
      });
      const app = buildPlainBridgeServer(chat, stream);

      const chatPlain = await app.inject({
        method: 'POST',
        url: '/v1/chat/completions',
        headers,
        payload: { model: 'web-bridge/plain', messages: [{ role: 'user', content: 'hello' }] }
      });
      expect(chatPlain.statusCode).toBe(200);
      expect(chatPlain.json()).toMatchObject({
        choices: [{ message: { content: 'plain ok' } }]
      });

      const messagesPlain = await app.inject({
        method: 'POST',
        url: '/v1/messages',
        headers,
        payload: {
          model: 'web-bridge/plain',
          max_tokens: 256,
          messages: [{ role: 'user', content: 'hello' }]
        }
      });
      expect(messagesPlain.statusCode).toBe(200);
      expect(messagesPlain.json()).toMatchObject({
        type: 'message',
        content: [{ type: 'text', text: 'plain ok' }]
      });

      const chatStream = await app.inject({
        method: 'POST',
        url: '/v1/chat/completions',
        headers,
        payload: {
          model: 'web-bridge/plain',
          stream: true,
          messages: [{ role: 'user', content: 'hello' }]
        }
      });
      expect(chatStream.statusCode).toBe(200);
      expect(chatStream.headers['content-type']).toContain('text/event-stream');
      expect(chatStream.body).toContain('"plain stream ok"');

      const messagesStream = await app.inject({
        method: 'POST',
        url: '/v1/messages',
        headers,
        payload: {
          model: 'web-bridge/plain',
          max_tokens: 256,
          stream: true,
          messages: [{ role: 'user', content: 'hello' }]
        }
      });
      expect(messagesStream.statusCode).toBe(200);
      expect(messagesStream.headers['content-type']).toContain('text/event-stream');
      expect(messagesStream.body).toContain('"plain stream ok"');
    });
  });

  it('passes block-array content with tool_use and tool_result history through Fastify validation', async () => {
    // The exact body a Claude-Code-style client sends on a tool loop: block
    // arrays instead of plain strings. Validation must let it reach the mock.
    const history = [
      { role: 'user', content: [{ type: 'text', text: 'What is the weather in Tokyo?' }] },
      {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'call_weather_1', name: 'get_weather', input: { city: 'Tokyo' } }]
      },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'call_weather_1', content: [{ type: 'text', text: TOOL_RESULT }] }
        ]
      }
    ];
    const messages: NativeMessagesFn = vi.fn(
      async (request: NativeMessagesRequest): Promise<TextResult> => ({
        id: 'msg_validation',
        model: request.model,
        content: 'ok'
      })
    );
    const app = buildToolsServer(
      { id: 'tools-native', supportsTools: true, messages },
      'tools/native'
    );

    const response = await app.inject({
      method: 'POST',
      url: '/v1/messages',
      headers,
      payload: { model: 'tools/native', max_tokens: 256, messages: history }
    });

    // NOT a Fastify 400: the block-array body reached the provider verbatim.
    expect(response.statusCode).toBe(200);
    expect(vi.mocked(messages).mock.calls[0][0].messages).toEqual(history);
  });
});

describe('server per-request params passthrough (service_tier + provider_options)', () => {
  const headers = { authorization: 'Bearer local-key' };

  // The provider request/response types are not exported from the core index,
  // so derive them from the adapter (the tools-describe precedent).
  type ChatCompletionFn = NonNullable<ProviderAdapter['chatCompletion']>;
  type ChatRequest = Parameters<ChatCompletionFn>[0];
  type TextResult = Awaited<ReturnType<ChatCompletionFn>>;

  /** OpenAI chat.completion JSON every fixture provider's parser accepts. */
  function stubChatJson(model: string): Response {
    return new Response(
      JSON.stringify({
        id: 'chatcmpl_params_fixture',
        object: 'chat.completion',
        created: 1_700_000_000,
        model,
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: 'params ok' },
            finish_reason: 'stop'
          }
        ],
        usage: { prompt_tokens: 3, completion_tokens: 2 }
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }

  it('accepts service_tier + provider_options through route validation and hands them to the provider', async () => {
    const chatCompletion: ChatCompletionFn = vi.fn(
      async (request: ChatRequest): Promise<TextResult> => ({
        id: 'chatcmpl_params_1',
        model: request.model,
        content: 'params ok'
      })
    );
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      providers: { 'params-stub': { id: 'params-stub', chatCompletion } },
      registry: [
        { id: 'params-stub/params-model', provider: 'params-stub', providerModel: 'params-upstream' }
      ]
    });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers,
      payload: {
        model: 'params-stub/params-model',
        messages: [{ role: 'user', content: 'hello' }],
        service_tier: 'priority',
        provider_options: { order: ['DeepInfra'] }
      }
    });

    // Both fields survive the OpenAIChatCompletionRequest schema and reach
    // the provider under their internal names — not a Fastify 400.
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ object: 'chat.completion', model: 'params-upstream' });
    const received = vi.mocked(chatCompletion).mock.calls[0][0];
    expect(received.serviceTier).toBe('priority');
    expect(received.providerOptions).toEqual({ order: ['DeepInfra'] });
  });

  it('forwards service_tier in the real minimax upstream body', async () => {
    const fetchMock = vi.fn(async () => stubChatJson('MiniMax-M3'));
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      // Static catalogs only — the constructor's dynamic-model sync would
      // otherwise race this fetch mock with a GET /models call.
      dynamicModelProviders: [],
      // Lib-tier credential (anthropic bridge precedent): hermetic, never
      // consults process env or the OS keychain.
      credentials: {
        minimax: { provider: 'minimax', type: 'api-key', value: 'minimax-fixture-key' }
      },
      providers: {
        minimax: new MinimaxProvider({ fetch: fetchMock, now: () => 1_700_000_000_000 })
      },
      registry: [{ id: 'minimax/MiniMax-M3', provider: 'minimax', providerModel: 'MiniMax-M3' }]
    });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers,
      payload: {
        model: 'minimax/MiniMax-M3',
        messages: [{ role: 'user', content: 'hello' }],
        service_tier: 'priority'
      }
    });

    expect(response.statusCode).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.minimax.io/v1/chat/completions',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ authorization: 'Bearer minimax-fixture-key' })
      })
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    // Live-probed 2026-10-09: priority 200s and the upstream echoes it
    // (1.5× billing) — the gateway passes the tier through verbatim.
    expect(JSON.parse(String(init.body)).service_tier).toBe('priority');
  });

  it('merges provider_options into the real openrouter provider routing object with the deny default winning', async () => {
    const fetchMock = vi.fn(async () => stubChatJson('deepseek/deepseek-v4.1-flash'));
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      dynamicModelProviders: [],
      credentials: {
        openrouter: { provider: 'openrouter', type: 'api-key', value: 'or-fixture-key' }
      },
      providers: {
        openrouter: new OpenrouterProvider({ fetch: fetchMock, now: () => 1_700_000_000_000 })
      },
      registry: [
        {
          id: 'openrouter/test-model',
          provider: 'openrouter',
          providerModel: 'deepseek/deepseek-v4.1-flash'
        }
      ]
    });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers,
      payload: {
        model: 'openrouter/test-model',
        messages: [{ role: 'user', content: 'hello' }],
        provider_options: { order: ['DeepInfra'], data_collection: 'allow' }
      }
    });

    expect(response.statusCode).toBe(200);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    // The request's routing prefs ride into the upstream `provider` object;
    // the request-level data_collection:'allow' does NOT — the gateway's
    // deny literal merges last, so it can never be relaxed per-request.
    expect(JSON.parse(String(init.body)).provider).toEqual({
      order: ['DeepInfra'],
      data_collection: 'deny'
    });
  });

  it('merges provider_options into the openai-compatible body with the gateway blocklist holding', async () => {
    const fetchMock = vi.fn(async () => stubChatJson('test-upstream-model'));
    const app = buildServer({
      gatewayApiKeys: ['local-key'],
      dynamicModelProviders: [],
      credentials: {
        'openai-compatible:test': {
          provider: 'openai-compatible:test',
          type: 'api-key',
          value: 'compat-fixture-key'
        }
      },
      providers: {
        'openai-compatible:test': new OpenAICompatibleProvider({
          id: 'openai-compatible:test',
          baseUrl: 'https://compat.test/v1',
          fetch: fetchMock
        })
      },
      registry: [
        {
          id: 'openai-compatible:test/test-model',
          provider: 'openai-compatible:test',
          providerModel: 'test-upstream-model'
        }
      ]
    });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers,
      payload: {
        model: 'openai-compatible:test/test-model',
        messages: [{ role: 'user', content: 'hello' }],
        provider_options: { top_k: 7, custom_flag: true, model: 'evil-override-model' }
      }
    });

    expect(response.statusCode).toBe(200);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://compat.test/v1/chat/completions',
      expect.objectContaining({ method: 'POST' })
    );
    const body = JSON.parse(
      String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body)
    ) as Record<string, unknown>;
    // Benign extension keys merge into the top-level upstream body…
    expect(body.top_k).toBe(7);
    expect(body.custom_flag).toBe(true);
    // …but a blocked core key never does — the registry's providerModel wins.
    expect(body.model).toBe('test-upstream-model');
  });
});

// --- Audio content-parts lane over HTTP (audio roadmap Part C, C-1) ---------
//
// The gateway-boundary contract end to end: Fastify validation accepts the
// parts shapes (so OUR named 400s fire, not ajv's), the PC-4 gate and PC-1
// surface pins speak through the OpenAI error envelope, and the PC-10
// audio-token meter surfaces in the response usage.
describe('server audio content-parts (Part C)', () => {
  const B64 = 'AAEC';

  function audioChatBody(content: unknown, model = 'coding-fast') {
    return { model, messages: [{ role: 'user', content }] };
  }

  function buildAudioServer(provider: ProviderAdapter) {
    return buildServer({
      gatewayApiKeys: ['local-key'],
      registry: [{ id: 'coding-fast', provider: provider.id, providerModel: 'stub-model', target: 'stub/model' }],
      providers: { [provider.id]: provider }
    });
  }

  const audioCapableProvider: ProviderAdapter = {
    id: 'openai',
    supportsAudioInput: true,
    async chatCompletion(request) {
      return {
        id: 'chatcmpl_audio_http',
        model: request.providerModel,
        content: 'The secret phrase is marigold 72.',
        usage: { inputTokens: 50, outputTokens: 8, audioInputTokens: 35 }
      };
    }
  };

  const textOnlyProvider: ProviderAdapter = {
    id: 'openai',
    async chatCompletion() {
      return { id: 'chatcmpl_never', model: 'stub-model', content: 'should not get here' };
    }
  };

  it('accepts input_audio parts on /v1/chat/completions and meters audio tokens (PC-10)', async () => {
    const app = buildAudioServer(audioCapableProvider);

    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { authorization: 'Bearer local-key' },
      payload: audioChatBody([
        { type: 'text', text: 'Describe everything you can hear in this audio clip.' },
        { type: 'input_audio', input_audio: { data: B64, format: 'wav' } }
      ])
    });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.choices[0].message.content).toContain('marigold');
    expect(body.usage).toEqual({
      prompt_tokens: 50,
      completion_tokens: 8,
      prompt_tokens_details: { audio_tokens: 35 }
    });
  });

  it('accepts the audio_url data-URL shape through the same lane', async () => {
    const app = buildAudioServer(audioCapableProvider);

    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { authorization: 'Bearer local-key' },
      payload: audioChatBody([
        { type: 'audio_url', audio_url: { url: `data:audio/mpeg;base64,${B64}` } }
      ])
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().usage.prompt_tokens_details).toEqual({ audio_tokens: 35 });
  });

  it('honest-400s audio parts on a provider without the dialect, naming the audio-input connectors (PC-4)', async () => {
    const app = buildAudioServer(textOnlyProvider);

    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { authorization: 'Bearer local-key' },
      payload: audioChatBody([{ type: 'input_audio', input_audio: { data: B64, format: 'wav' } }])
    });

    expect(response.statusCode).toBe(400);
    const body = response.json();
    expect(body.error.code).toBe('unsupported_operation');
    expect(body.error.message).toMatch(/openai, openrouter, mistral/);
  });

  it('honest-400s boundary violations with named errors (format enum, http URL, image parts, bogus b64)', async () => {
    const app = buildAudioServer(audioCapableProvider);

    const cases: Array<{ payload: unknown; match: RegExp }> = [
      {
        payload: audioChatBody([{ type: 'input_audio', input_audio: { data: B64, format: 'flac' } }]),
        match: /wav.*mp3|mp3.*wav/
      },
      {
        payload: audioChatBody([{ type: 'audio_url', audio_url: { url: 'https://cdn.example.com/a.wav' } }]),
        match: /http\(s\) URL/
      },
      {
        payload: audioChatBody([{ type: 'image_url', image_url: { url: 'data:image/png;base64,AAEC' } }]),
        match: /image part/
      },
      {
        payload: audioChatBody([{ type: 'input_audio', input_audio: { data: '%%%', format: 'wav' } }]),
        match: /base64/
      }
    ];

    for (const testCase of cases) {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/chat/completions',
        headers: { authorization: 'Bearer local-key' },
        payload: testCase.payload as Record<string, unknown>
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().error.message).toMatch(testCase.match);
    }
  });

  it('honest-400s the audio-OUTPUT request keys (modalities, audio — PC-7)', async () => {
    const app = buildAudioServer(audioCapableProvider);

    for (const extra of [{ modalities: ['text', 'audio'] }, { audio: { voice: 'alloy' } }]) {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/chat/completions',
        headers: { authorization: 'Bearer local-key' },
        payload: { ...audioChatBody('hello'), ...extra }
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().error.message).toMatch(/Audio OUTPUT chat is not supported/);
    }
  });

  it('honest-400s audio parts on /v1/responses naming /v1/chat/completions (PC-1 parity pin)', async () => {
    const app = buildAudioServer(audioCapableProvider);

    const response = await app.inject({
      method: 'POST',
      url: '/v1/responses',
      headers: { authorization: 'Bearer local-key' },
      payload: {
        model: 'coding-fast',
        input: [
          { role: 'user', content: [{ type: 'input_audio', input_audio: { data: B64, format: 'wav' } }] }
        ]
      }
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().error.message).toMatch(/not available on \/v1\/responses[\s\S]*\/v1\/chat\/completions/);
  });

  it('honest-400s audio blocks on /v1/messages naming /v1/chat/completions (PC-1)', async () => {
    const app = buildAudioServer(audioCapableProvider);

    const response = await app.inject({
      method: 'POST',
      url: '/v1/messages',
      headers: { authorization: 'Bearer local-key', 'x-api-key': 'local-key' },
      payload: {
        model: 'coding-fast',
        max_tokens: 64,
        messages: [{ role: 'user', content: [{ type: 'audio', source: { type: 'base64' } }] }]
      }
    });

    expect(response.statusCode).toBe(400);
    // Anthropic-shaped error envelope on this surface.
    const body = response.json();
    expect(body.type).toBe('error');
    expect(body.error.message).toMatch(/not supported on \/v1\/messages[\s\S]*\/v1\/chat\/completions/);
  });

  it('streams audio-input chat as plain text SSE (PC-8: audio in, text out)', async () => {
    const streamingProvider: ProviderAdapter = {
      id: 'openai',
      supportsAudioInput: true,
      async *streamChatCompletion(request) {
        expect(request.messages[0]?.content).toEqual([
          { type: 'text', text: 'transcribe' },
          { type: 'audio', data: B64, format: 'wav' }
        ]);
        yield {
          type: 'chat.completion.chunk',
          data: {
            id: 'chatcmpl_audio_sse',
            object: 'chat.completion.chunk',
            created: 1,
            model: request.providerModel,
            choices: [{ index: 0, delta: { role: 'assistant', content: 'marigold 72' }, finish_reason: null }]
          }
        };
        yield {
          type: 'chat.completion.chunk',
          data: {
            id: 'chatcmpl_audio_sse',
            object: 'chat.completion.chunk',
            created: 1,
            model: request.providerModel,
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 9, completion_tokens: 2, prompt_tokens_details: { audio_tokens: 22 } }
          }
        };
      }
    };
    const app = buildAudioServer(streamingProvider);

    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { authorization: 'Bearer local-key' },
      payload: {
        model: 'coding-fast',
        stream: true,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'transcribe' },
              { type: 'input_audio', input_audio: { data: B64, format: 'wav' } }
            ]
          }
        ]
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('marigold 72');
    expect(response.body).toContain('"audio_tokens":22');
    expect(response.body.trimEnd().endsWith('data: [DONE]')).toBe(true);
  });

  it('lists the gpt-audio statics on /v1/models (kind chat — the TTS/ASR statics stay the audio surface)', async () => {
    const app = buildServer({ gatewayApiKeys: ['local-key'] });

    const response = await app.inject({
      method: 'GET',
      url: '/v1/models',
      headers: { authorization: 'Bearer local-key' }
    });

    const ids = (response.json().data as Array<{ id: string }>).map((model) => model.id);
    expect(ids).toContain('openai/gpt-audio-1.5');
    expect(ids).toContain('openai/gpt-audio-mini');
  });
});
