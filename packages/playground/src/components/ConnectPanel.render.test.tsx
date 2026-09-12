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
    models: []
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
    models: []
  }
];

const credentials: CredentialInfo[] = [
  { provider: 'anthropic', configured: true, type: 'oauth', hint: '***abcd', source: 'env' }
];

describe('ConnectPanel render', () => {
  it('offers browser sign-in for OAuth providers and key forms for API-key providers', () => {
    const html = renderToString(
      <ConnectPanel
        client={new GatewayClient(async () => new Response('{}', { status: 200 }))}
        providers={providers}
        credentials={credentials}
        onClose={() => undefined}
        onRefresh={() => undefined}
      />
    );

    expect(html).toContain('Sign in with Anthropic (Claude)');
    expect(html).toContain('***abcd');
    expect(html).toContain('OAuth · subs');
    expect(html).toContain('Web · session');
    expect(html).toContain('API · plan');
    expect(html).toContain('CLI · subs');
    expect(html).toContain('owned by CLI');
    expect(html).toContain('ZAI_SUBSCRIPTION_API_KEY value');
    expect(html).toContain('npm run setup zai-web');
    expect(html).toContain('/docs/claude-oauth');
    expect(html).toContain('/docs/zai-subscription');
    expect(html).toContain('disabled');
  });

  it('shows copyable terminal commands and credential links per provider', () => {
    const html = renderToString(
      <ConnectPanel
        client={new GatewayClient(async () => new Response('{}', { status: 200 }))}
        providers={providers}
        credentials={[]}
        onClose={() => undefined}
        onRefresh={() => undefined}
      />
    );

    expect(html).toContain('npm run setup claude');
    expect(html).toContain('npm run setup zai');
    expect(html).toContain('npm run setup zai-web');
    expect(html).toContain('codex login');
    expect(html).toContain('https://z.ai/manage-apikey/apikey-list');
    expect(html).toContain('https://github.com/izaart95-jpg/GLM-Free-API');
    expect(html).toContain('set up in a terminal');
  });
});
