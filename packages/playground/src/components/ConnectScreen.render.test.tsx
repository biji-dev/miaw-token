import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CredentialInfo, ProviderInfo } from '@miaw-token/ai';
import { GatewayClient } from '../api/client';
import { ConnectScreen } from './ConnectScreen';
import { ConnectorDetail } from './ConnectorDetail';

// SSR smoke tests following the package's renderToString pattern: they run
// the real component code (list building, filtering, sorting, section
// rendering) and assert the emitted HTML. localStorage/history are absent
// here — the components guard those.

function providerFixture(overrides: Partial<ProviderInfo> & Pick<ProviderInfo, 'id'>): ProviderInfo {
  return {
    displayName: overrides.id,
    description: '',
    kind: 'api',
    enabled: true,
    auth: { methods: ['api-key'], preferred: 'api-key' },
    capabilities: ['chat'],
    credentialConfigured: false,
    models: [],
    ...overrides
  };
}

const providers: ProviderInfo[] = [
  providerFixture({
    id: 'deepseek',
    displayName: 'DeepSeek API',
    description: "DeepSeek's official API. Set DEEPSEEK_API_KEY.",
    credentialConfigured: true,
    auth: { methods: ['api-key'], preferred: 'api-key', envVars: ['DEEPSEEK_API_KEY'] },
    enableEnvVar: 'ENABLE_DEEPSEEK_PROVIDER'
  }),
  providerFixture({
    id: 'grok-web',
    displayName: 'Grok Web Chat',
    kind: 'web',
    description: 'The free grok.com web chat.',
    auth: { methods: ['api-key'], preferred: 'api-key', envVars: ['GROK_WEB_SESSION'] }
  }),
  providerFixture({
    id: 'openai-subscription',
    displayName: 'ChatGPT Subscription',
    kind: 'subscription',
    description: 'ChatGPT Codex backend via OAuth.',
    auth: {
      methods: ['oauth'],
      preferred: 'oauth',
      oauth: { flow: 'authorization-code-pkce', note: 'Browser sign-in.' }
    }
  }),
  providerFixture({
    id: 'hunyuan',
    displayName: 'Hunyuan API',
    enabled: false,
    enableEnvVar: 'ENABLE_HUNYUAN_PROVIDER',
    auth: { methods: ['api-key'], preferred: 'api-key', envVars: ['HUNYUAN_API_KEY'] }
  })
];

const credentials: CredentialInfo[] = [
  { provider: 'deepseek', configured: true, type: 'api-key', hint: '***d860', source: 'env' }
];

const screenProps = {
  client: new GatewayClient(async () => new Response(null, { status: 204 })),
  providers,
  credentials,
  persistence: { persistent: false },
  onClose: () => undefined,
  onRefresh: () => undefined
};

describe('ConnectScreen render', () => {
  it('renders the master list with search, both filter groups, and the summary', () => {
    const html = renderToString(<ConnectScreen {...screenProps} />);

    expect(html).toContain('Connectors');
    expect(html).toContain('Search connectors');
    expect(html).toContain('Needs setup');
    expect(html).toContain('Compatible');
    // React SSR separates dynamic text nodes with comment markers.
    expect(html).toMatch(/1<!-- --> of <!-- -->4<!-- --> connected/);
  });

  it('sorts needs-setup ahead of connected and disabled rows', () => {
    const html = renderToString(<ConnectScreen {...screenProps} />);

    const grokWeb = html.indexOf('Grok Web Chat');
    const deepseek = html.indexOf('DeepSeek API');
    const hunyuan = html.indexOf('Hunyuan API');
    expect(grokWeb).toBeGreaterThan(-1);
    expect(deepseek).toBeGreaterThan(-1);
    expect(hunyuan).toBeGreaterThan(-1);
    expect(grokWeb).toBeLessThan(deepseek);
    expect(deepseek).toBeLessThan(hunyuan);
  });

  it('deep-links to the requested provider and renders its detail pane', () => {
    const html = renderToString(<ConnectScreen {...screenProps} initialProvider="deepseek" />);

    expect(html).toContain('Set DEEPSEEK_API_KEY');
    expect(html).toContain('DEEPSEEK_API_KEY'); // env-var alternative chip section
    expect(html).toContain('Test connection');
    expect(html).toContain('***d860');
    expect(html).toContain('Enabled');
  });

  it('shows the empty-detail hint when the list is empty', () => {
    const html = renderToString(
      <ConnectScreen {...screenProps} initialProvider={undefined} providers={[]} />
    );
    expect(html).toContain('Pick a connector');
  });
});

describe('ConnectorDetail render variants', () => {
  const detailProps = {
    credential: undefined,
    busy: false,
    toggling: false,
    manualLogin: undefined,
    test: undefined,
    error: undefined,
    onBack: () => undefined,
    onStartOAuth: () => undefined,
    onSaveKey: () => undefined,
    onRemoveKey: () => undefined,
    onTest: () => undefined,
    onSetEnabled: () => undefined,
    onResetEnabled: () => undefined
  };

  it('api-key providers get a masked key input, setup link, and interactive toggle', () => {
    const html = renderToString(
      <ConnectorDetail provider={providers[0]} {...detailProps} credential={credentials[0]} />
    );

    expect(html).toContain('type="password"');
    expect(html).toContain('Create a DeepSeek API key');
    expect(html).toContain('connected');
    expect(html).toContain('Following the .env default');
  });

  it('OAuth providers get the sign-in button and no key input', () => {
    const html = renderToString(<ConnectorDetail provider={providers[2]} {...detailProps} />);

    expect(html).toContain('Sign in with ChatGPT Subscription');
    expect(html).not.toContain('type="password"');
  });

  it('env-opted-out providers disable the toggle and show the env guidance', () => {
    const html = renderToString(<ConnectorDetail provider={providers[3]} {...detailProps} />);

    expect(html).toContain('Construction opted out in .env');
    expect(html).toContain('ENABLE_HUNYUAN_PROVIDER');
    // The switch renders in its off, non-interactive form.
    expect(html).toMatch(/<button[^>]*role="switch"[^>]*disabled/);
  });

  it('shows the per-provider error inline', () => {
    const html = renderToString(
      <ConnectorDetail
        provider={providers[1]}
        {...detailProps}
        error='Could not save the Grok Web Chat key.'
      />
    );

    expect(html).toContain('Could not save the Grok Web Chat key.');
  });
});
