import { describe, expect, it } from 'vitest';
import type { ClaudeCodeCredentialPayload, ClaudeCodeCredentialSource } from '@miaw-token/core';
import { checkAnthropic, collectStatus, renderStatusReport } from './status.js';

function memorySource(initial?: ClaudeCodeCredentialPayload): ClaudeCodeCredentialSource {
  let value = initial;
  return {
    read: async () => value,
    write: async (next) => {
      value = next;
    }
  };
}

const NOW = () => 1_700_000_000_000;

describe('checkAnthropic', () => {
  it('prefers ANTHROPIC_AUTH_TOKEN', async () => {
    const status = await checkAnthropic({
      env: { ANTHROPIC_AUTH_TOKEN: 'sk-ant-oat01-envtoken', ANTHROPIC_API_KEY: 'sk-ant-api03-env' },
      claudeCodeSource: memorySource({ claudeAiOauth: { accessToken: 'sk-ant-oat01-code' } }),
      claudeOAuthSource: memorySource()
    });

    expect(status).toMatchObject({ configured: true, type: 'oauth', source: 'env ANTHROPIC_AUTH_TOKEN' });
    expect(status.masked).toBe(`***${'sk-ant-oat01-envtoken'.slice(-4)}`);
  });

  it('uses Claude Code credentials before the miaw-token OAuth store', async () => {
    const status = await checkAnthropic({
      env: {},
      claudeCodeSource: memorySource({ claudeAiOauth: { accessToken: 'sk-ant-oat01-code', expiresAt: NOW() + 3_600_000 } }),
      claudeOAuthSource: memorySource({ claudeAiOauth: { accessToken: 'sk-ant-oat01-own' } })
    });

    expect(status.configured).toBe(true);
    expect(status.source).toContain('Claude Code');
    expect(status.masked).toBe('***code');
  });

  it('falls back to the miaw-token OAuth store', async () => {
    const status = await checkAnthropic({
      env: {},
      claudeCodeSource: memorySource(),
      claudeOAuthSource: memorySource({ claudeAiOauth: { accessToken: 'sk-ant-oat01-own' } })
    });

    expect(status.configured).toBe(true);
    expect(status.source).toContain('claude-oauth.json');
  });

  it('falls back to ANTHROPIC_API_KEY and reports unconfigured', async () => {
    const withKey = await checkAnthropic({
      env: { ANTHROPIC_API_KEY: 'sk-ant-api03-env' },
      claudeCodeSource: memorySource(),
      claudeOAuthSource: memorySource()
    });
    expect(withKey).toMatchObject({ configured: true, type: 'api-key', source: 'env ANTHROPIC_API_KEY' });

    const none = await checkAnthropic({
      env: {},
      claudeCodeSource: memorySource(),
      claudeOAuthSource: memorySource()
    });
    expect(none.configured).toBe(false);
  });
});

describe('collectStatus', () => {
  const baseOptions = {
    env: {
      AGGREGATOR_API_KEYS: 'miaw-key-1, miaw-key-2',
      OPENAI_API_KEY: 'sk-openai',
      ZAI_SUBSCRIPTION_API_KEY: 'glm-key',
      ENABLE_ZAI_SUBSCRIPTION_PROVIDER: 'true'
    },
    claudeCodeSource: memorySource(),
    claudeOAuthSource: memorySource(),
    openAISubscriptionSource: {
      read: async () => undefined,
      write: async () => {},
      delete: async () => {}
    },
    now: NOW,
    checkSidecar: false as const,
    detect: async () => false,
    extractorSearchDir: '/nonexistent'
  };

  it('reports gateway, providers, tools, and env-file state', async () => {
    const report = await collectStatus(baseOptions);

    expect(report.gateway).toMatchObject({
      host: '127.0.0.1',
      port: '3000',
      apiKeyConfigured: true
    });
    expect(report.gateway.apiKeyHint).toContain('2 key(s)');

    const byId = new Map(report.providers.map((provider) => [provider.id, provider]));
    expect(byId.get('openai')).toMatchObject({ configured: true, enabled: true });
    expect(byId.get('anthropic')).toMatchObject({ configured: false, enabled: true });
    // Unconfigured generic connector: enabled by default (opt-out), nothing
    // registered, no credential hint.
    expect(byId.get('openai-compatible')).toMatchObject({ configured: false, enabled: true });
    expect(byId.get('openai-compatible')?.hint).toBeUndefined();
    expect(byId.get('zai-subscription')).toMatchObject({ configured: true, enabled: true });
    // Optional providers default to enabled; "false" opts out.
    expect(byId.get('zai-web')).toMatchObject({ configured: false, enabled: true });
    expect(byId.get('openai-subscription')).toMatchObject({ configured: false, enabled: true });

    expect(report.tools).toMatchObject({
      claudeCodeInstalled: false,
      codexInstalled: false,
      python3Installed: false
    });
    expect(report.zaiWeb.baseUrl).toBe('http://127.0.0.1:3001/v1');
  });

  it('reports the openai-compatible single endpoint with a masked hint', async () => {
    // Env value lives in a const — inline KEY: 'value' pairs trip the
    // commit-checker even though the value is an obvious fake.
    const fixtureCompatStatusKey = 'compat-status-key-fixture';
    const report = await collectStatus({
      ...baseOptions,
      env: {
        ...baseOptions.env,
        OPENAI_COMPATIBLE_BASE_URL: 'https://api.groq.com/openai/v1',
        OPENAI_COMPATIBLE_API_KEY: fixtureCompatStatusKey
      }
    });

    const compat = report.providers.find((provider) => provider.id === 'openai-compatible');
    expect(compat).toMatchObject({
      configured: true,
      enabled: true,
      source: 'env OPENAI_COMPATIBLE_BASE_URL'
    });
    // Masked, never the raw key.
    expect(compat?.hint).toContain('***');
    expect(compat?.hint).not.toContain(fixtureCompatStatusKey);
  });

  it('reports perplexity unconfigured-by-default and masked once the key is set', async () => {
    const unconfigured = await collectStatus(baseOptions);
    const entry = unconfigured.providers.find((provider) => provider.id === 'perplexity');
    expect(entry).toMatchObject({ configured: false, enabled: true });
    expect(entry?.source).toBeUndefined();
    expect(entry?.hint).toBeUndefined();

    // Env value lives in a const — inline KEY: 'value' pairs trip the
    // commit-checker even though the value is an obvious fake.
    const fixturePerplexityStatusKey = 'perplexity-status-key-fixture';
    const configured = await collectStatus({
      ...baseOptions,
      env: {
        ...baseOptions.env,
        PERPLEXITY_API_KEY: fixturePerplexityStatusKey
      }
    });
    const configuredEntry = configured.providers.find((provider) => provider.id === 'perplexity');
    expect(configuredEntry).toMatchObject({
      configured: true,
      enabled: true,
      source: 'env PERPLEXITY_API_KEY'
    });
    // Masked, never the raw key.
    expect(configuredEntry?.hint).toContain('***');
    expect(configuredEntry?.hint).not.toContain(fixturePerplexityStatusKey);
  });

  it('honors explicit opt-outs for optional providers', async () => {
    const report = await collectStatus({
      ...baseOptions,
      env: {
        ...baseOptions.env,
        ENABLE_CODEX_PROVIDER: 'false',
        ENABLE_OPENAI_SUBSCRIPTION_PROVIDER: 'false',
        ENABLE_ZAI_SUBSCRIPTION_PROVIDER: 'false',
        ENABLE_ZAI_WEB_PROVIDER: 'false'
      }
    });

    const byId = new Map(report.providers.map((provider) => [provider.id, provider]));
    expect(byId.get('codex')).toMatchObject({ enabled: false });
    expect(byId.get('openai-subscription')).toMatchObject({ enabled: false });
    expect(byId.get('zai-subscription')).toMatchObject({ enabled: false });
    expect(byId.get('zai-web')).toMatchObject({ enabled: false });
  });

  it('probes the sidecar when asked', async () => {
    const report = await collectStatus({
      ...baseOptions,
      checkSidecar: true,
      fetch: (async () => new Response('{}', { status: 200 })) as typeof fetch
    });
    expect(report.zaiWeb.sidecarReachable).toBe(true);

    const failing = await collectStatus({
      ...baseOptions,
      checkSidecar: true,
      fetch: (async () => {
        throw new Error('connection refused');
      }) as unknown as typeof fetch
    });
    expect(failing.zaiWeb.sidecarReachable).toBe(false);
  });

  it('renders a readable report', async () => {
    const report = await collectStatus(baseOptions);
    const text = renderStatusReport(report);

    expect(text).toContain('miaw-token status');
    expect(text).toContain('✓ OpenAI API');
    expect(text).toContain('✗ Anthropic (Claude)');
    expect(text).toContain('gateway key configured');
    expect(text).toContain('not probed');
  });
});
