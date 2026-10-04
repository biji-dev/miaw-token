import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CredentialInfo, ProviderInfo } from '@miaw-token/ai';
import { GatewayClient } from '../api/client';
import { ConnectPanel } from './ConnectPanel';

const providers: ProviderInfo[] = [
  {
    id: 'anthropic',
    displayName: 'Anthropic (Claude)',
    description: 'Anthropic Messages API.',
    enabled: true,
    auth: {
      methods: ['oauth', 'api-key'],
      preferred: 'oauth',
      oauth: { flow: 'authorization-code-pkce', note: 'Sign in through the browser.' }
    },
    capabilities: ['chat'],
    credentialConfigured: true,
    models: [{ id: 'anthropic/claude-sonnet-4-6', provider: 'anthropic', providerModel: 'x', aliases: [] }]
  },
  {
    id: 'zai-subscription',
    displayName: 'Z.AI GLM Coding Plan',
    description: 'Z.AI GLM Coding Plan endpoints.',
    enabled: true,
    auth: { methods: ['api-key'], preferred: 'api-key', envVars: ['ZAI_SUBSCRIPTION_API_KEY'] },
    capabilities: ['chat'],
    credentialConfigured: false,
    models: []
  },
  {
    id: 'zai-web',
    displayName: 'Z.AI Web Chat (sidecar)',
    description: 'chat.z.ai session through the sidecar.',
    enabled: false,
    auth: { methods: ['api-key'], preferred: 'api-key', envVars: ['ZAI_WEB_API_KEY'] },
    capabilities: ['chat'],
    credentialConfigured: false,
    models: []
  },
  {
    id: 'codex',
    displayName: 'Codex CLI',
    description: 'Shells out to the local Codex CLI.',
    enabled: true,
    auth: {
      methods: ['external'],
      preferred: 'external',
      oauth: { flow: 'external', note: 'Run codex login to authenticate.' }
    },
    capabilities: ['chat'],
    credentialConfigured: true,
    models: [{ id: 'codex/gpt-5.5', provider: 'codex', providerModel: 'x', aliases: [] }]
  },
  {
    id: 'openai-subscription',
    displayName: 'ChatGPT Subscription',
    description: 'ChatGPT subscription via the Codex backend.',
    enabled: true,
    auth: {
      methods: ['oauth'],
      preferred: 'oauth',
      oauth: { flow: 'authorization-code-pkce', note: 'Sign in through the browser.' }
    },
    capabilities: ['chat'],
    credentialConfigured: true,
    models: [{ id: 'chatgpt/gpt-5.5', provider: 'openai-subscription', providerModel: 'x', aliases: [] }]
  },
  {
    id: 'mimo',
    displayName: 'MiMo API',
    description: 'Xiaomi MiMo official API.',
    enabled: true,
    auth: { methods: ['api-key'], preferred: 'api-key', envVars: ['MIMO_API_KEY'] },
    capabilities: ['chat'],
    credentialConfigured: false,
    models: []
  },
  {
    id: 'mimo-web',
    displayName: 'MiMo Web',
    description: 'MiMo AI Studio web chat bridge.',
    enabled: true,
    auth: { methods: ['api-key'], preferred: 'api-key', envVars: ['MIMO_WEB_TOKEN'] },
    capabilities: ['chat'],
    credentialConfigured: true,
    models: [{ id: 'mimo-web/mimo-v2.6-flash', provider: 'mimo-web', providerModel: 'x', aliases: [] }]
  }
];

const credentials: CredentialInfo[] = [
  { provider: 'anthropic', configured: true, type: 'oauth', hint: '***abcd', source: 'env' }
];

function client() {
  return new GatewayClient(async () => new Response('{}', { status: 200 }));
}

function panel(creds: CredentialInfo[], persistent: boolean) {
  return renderToString(
    <ConnectPanel
      client={client()}
      providers={providers}
      credentials={creds}
      persistence={{ persistent, databasePath: '/tmp/credentials.db' }}
      onClose={() => undefined}
      onRefresh={() => undefined}
    />
  );
}

describe('ConnectPanel render', () => {
  it('shows setup paths for unconfigured providers and persistence state', () => {
    const html = panel([], false);

    // Z.AI Coding Plan: key input + console link + CLI chip.
    expect(html).toContain('ZAI_SUBSCRIPTION_API_KEY value');
    expect(html).toContain('npm run setup zai');
    expect(html).toContain('https://z.ai/manage-apikey/apikey-list');
    // The persistence warning surfaces in the header.
    expect(html).toContain('MIAW_CREDENTIALS_DB_PASSPHRASE');
    // Method badges.
    expect(html).toContain('OAuth · subs');
    expect(html).toContain('Web · session');
    expect(html).toContain('CLI · subs');
    // Disabled provider carries its flag hint.
    expect(html).toContain('ENABLE_ZAI_WEB_PROVIDER');
  });

  it('shows the encrypted-saved note when persistence is configured', () => {
    const html = panel([], true);
    expect(html).toContain('saved encrypted on this machine');
  });

  it('offers Test and key management for configured providers', () => {
    const html = panel(credentials, true);

    expect(html).toContain('>Test</button>');
    expect(html).toContain('sign in ↗');
    expect(html).toContain('***abcd');
    expect(html).toContain('owned by CLI');
    expect(html).toContain('npm run setup codex');
    expect(html).toContain('auth:openai-subscription');
  });

  it('groups platform cards under model-provider companies with roll-up counts', () => {
    const html = panel(credentials, true);

    // Company section headers from the shared company meta.
    expect(html).toContain('>OpenAI</h3>');
    expect(html).toContain('>Claude</h3>');
    expect(html).toContain('>Z.AI</h3>');
    // The mimo-web card joins the existing xiaomi group with the
    // web-transport badge and its guide link.
    expect(html).toContain('>Xiaomi</h3>');
    expect(html).toContain('>MiMo Web</h3>');
    expect(html).toContain('Web · session');
    expect(html).toContain('href="/docs/mimo-web"');
    // Roll-up counts: OpenAI company = codex only (1/1 enabled+configured);
    // Z.AI = zai-subscription unconfigured + zai-web disabled (0/1);
    // Xiaomi = mimo unconfigured + mimo-web configured (1/2).
    expect(html).toContain('>1/1</span>');
    expect(html).toContain('>0/1</span>');
    expect(html).toContain('>1/2</span>');
  });

  it('shows the connected-platforms summary line', () => {
    const html = panel(credentials, true);
    // 4 providers, all enabled; 2 configured (anthropic + codex via catalog).
    expect(html).toContain('platforms connected');
  });
});
