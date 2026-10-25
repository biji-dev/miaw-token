import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CredentialInfo, ProviderInfo } from '@miaw-token/ai';
import { GatewayClient } from '../api/client';
import { ConnectScreen } from './ConnectScreen';
import { CompanyDetail } from './CompanyDetail';

// SSR smoke tests following the package's renderToString pattern: they run
// the real component code (grouping, sorting, card rendering) and assert the
// emitted HTML. localStorage/history are absent here — the components guard
// those.

function providerFixture(overrides: Partial<ProviderInfo> & Pick<ProviderInfo, 'id'>): ProviderInfo {
  return {
    displayName: overrides.id,
    description: '',
    summary: `${overrides.id} one-liner.`,
    kind: 'api',
    enabled: true,
    auth: { methods: ['api-key'], preferred: 'api-key' },
    capabilities: ['chat'],
    credentialConfigured: false,
    models: [],
    ...overrides
  };
}

// Z.AI carries one connected surface and one needing setup; OpenAI carries a
// connected API surface and an OAuth subscription; Hunyuan is env-opted-out.
const providers: ProviderInfo[] = [
  providerFixture({
    id: 'zai',
    displayName: 'Z.AI API (PAYG Images)',
    kind: 'api',
    credentialConfigured: true,
    summary: 'Z.AI pay-as-you-go image API — glm-image + cogview.',
    auth: { methods: ['api-key'], preferred: 'api-key', envVars: ['ZAI_API_KEY'] },
    models: [
      { id: 'zai/glm-image', provider: 'zai', providerModel: 'glm-image', aliases: [] }
    ]
  }),
  providerFixture({
    id: 'zai-subscription',
    displayName: 'Z.AI GLM Coding Plan',
    kind: 'subscription',
    summary: 'GLM models on a Z.AI GLM Coding Plan subscription key.',
    auth: { methods: ['api-key'], preferred: 'api-key', envVars: ['ZAI_SUBSCRIPTION_API_KEY'] }
  }),
  providerFixture({
    id: 'openai',
    displayName: 'OpenAI API',
    kind: 'api',
    credentialConfigured: true,
    auth: { methods: ['api-key'], preferred: 'api-key', envVars: ['OPENAI_API_KEY'] }
  }),
  providerFixture({
    id: 'openai-subscription',
    displayName: 'ChatGPT Subscription',
    kind: 'subscription',
    credentialConfigured: true,
    auth: {
      methods: ['oauth'],
      preferred: 'oauth',
      oauth: { flow: 'authorization-code-pkce', note: 'Browser sign-in.' }
    }
  }),
  providerFixture({
    id: 'hunyuan',
    displayName: 'Hunyuan API',
    kind: 'api',
    enabled: false,
    enableEnvVar: 'ENABLE_HUNYUAN_PROVIDER',
    auth: { methods: ['api-key'], preferred: 'api-key', envVars: ['HUNYUAN_API_KEY'] }
  })
];

const credentials: CredentialInfo[] = [
  { provider: 'zai', configured: true, type: 'api-key', hint: '***U201', source: 'env' },
  { provider: 'openai', configured: true, type: 'api-key', hint: '***abcd', source: 'api' }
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
  it('renders one card per provider company with counts and surface badges', () => {
    const html = renderToString(<ConnectScreen {...screenProps} />);

    // Three companies: Z.AI, OpenAI, Tencent (hunyuan).
    expect(html).toContain('Connectors');
    expect(html).toContain('Z.AI');
    expect(html).toContain('OpenAI');
    expect(html).toContain('Tencent');
    // Z.AI: 1 of 2 connected, surfaces API + Plan.
    expect(html).toContain('1/2');
    expect(html).toContain('needs setup');
    // The connector-level long description never renders.
    expect(html).not.toContain('description');
  });

  it('has no search box and no filter chips', () => {
    const html = renderToString(<ConnectScreen {...screenProps} />);

    expect(html).not.toContain('Search connectors');
    expect(html).not.toContain('aria-pressed');
    expect(html).not.toContain('type="search"');
  });

  it('sorts providers needing setup ahead of settled ones', () => {
    const html = renderToString(<ConnectScreen {...screenProps} />);

    const zaiIndex = html.indexOf('>Z.AI<');
    const openaiIndex = html.indexOf('>OpenAI<');
    const tencentIndex = html.indexOf('>Tencent<');
    expect(zaiIndex).toBeGreaterThan(-1);
    expect(zaiIndex).toBeLessThan(openaiIndex);
    expect(openaiIndex).toBeLessThan(tencentIndex);
  });

  it('deep-links a connector id to its provider and lists every surface', () => {
    const html = renderToString(
      <ConnectScreen {...screenProps} initialProvider="zai-subscription" />
    );

    // Both Z.AI surfaces render in the detail pane with their own cards.
    expect(html).toContain('Z.AI GLM Coding Plan');
    expect(html).toContain('Z.AI API (PAYG Images)');
    expect(html).toContain('GLM models on a Z.AI GLM Coding Plan subscription key.');
    // Connected surface: masked hint with human source phrasing.
    expect(html).toContain('***U201');
    expect(html).toContain('from .env');
    // React SSR separates dynamic text with comment markers.
    expect(html).toMatch(/surface<!-- -->s/);
    expect(html).toMatch(/1<!-- --> model/);
  });

  it('renders an OAuth sign-in for OAuth surfaces and env chips for key surfaces', () => {
    const html = renderToString(
      <ConnectScreen {...screenProps} initialProvider="openai-subscription" />
    );

    expect(html).toContain('Sign in');
    expect(html).toContain('ChatGPT Subscription');
    expect(html).toContain('OpenAI API');
    expect(html).toContain('saved here');
    expect(html).toContain('OPENAI_API_KEY');
  });
});

describe('CompanyDetail render variants', () => {
  const detailProps = {
    credentialFor: (id: string) => credentials.find((entry) => entry.provider === id),
    busy: new Set<string>(),
    toggling: new Set<string>(),
    tests: {},
    errors: {},
    manualLogin: undefined,
    onBack: () => undefined,
    onStartOAuth: () => Promise.resolve(),
    onSaveKey: () => Promise.resolve(),
    onRemoveKey: () => Promise.resolve(),
    onTest: () => Promise.resolve(),
    onSetEnabled: () => Promise.resolve(),
    onResetEnabled: () => Promise.resolve()
  };

  const company = { id: 'zai', displayName: 'Z.AI', monogram: 'ZA', hue: 'violet' as const };
  const tencent = { id: 'tencent', displayName: 'Tencent', monogram: 'T', hue: 'tencent' as const };

  it('renders one compact surface card per connector with test + toggle + key form', () => {
    const html = renderToString(
      <CompanyDetail
        company={company}
        platforms={[providers[0], providers[1]]}
        {...detailProps}
      />
    );

    expect(html).toContain('type="password"');
    expect(html).toContain('>Test<');
    expect(html).toMatch(/<button[^>]*role="switch"[^>]*aria-checked="true"/);
    expect(html).toContain('API · plan');
    expect(html).toContain('no key');
  });

  it('env-opted-out surfaces disable the toggle and name the env flag', () => {
    const html = renderToString(
      <CompanyDetail company={tencent} platforms={[providers[4]]} {...detailProps} />
    );

    expect(html).toContain('off in .env');
    expect(html).toContain('ENABLE_HUNYUAN_PROVIDER=true');
    expect(html).toMatch(/<button[^>]*role="switch"[^>]*disabled/);
  });

  it('shows per-surface errors inline', () => {
    const html = renderToString(
      <CompanyDetail
        company={company}
        platforms={[providers[1]]}
        {...detailProps}
        errors={{ 'zai-subscription': 'Could not save the Z.AI GLM Coding Plan key.' }}
      />
    );

    expect(html).toContain('Could not save the Z.AI GLM Coding Plan key.');
  });
});
