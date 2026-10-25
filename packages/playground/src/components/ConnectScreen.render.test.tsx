import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CredentialInfo, ProviderInfo } from '@miaw-token/ai';
import { GatewayClient } from '../api/client';
import { ConnectScreen } from './ConnectScreen';
import { AllServices, DEFAULT_SURFACE_FILTERS, filterSurfaces } from './AllServices';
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
  // The dual-credential connector: browser login AND a console API key on
  // one surface (§14).
  providerFixture({
    id: 'anthropic',
    displayName: 'Claude',
    auth: {
      methods: ['oauth', 'api-key'],
      preferred: 'oauth',
      envVars: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'],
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
    // The masked key state lives inside the input placeholder now.
    expect(html).toContain('***U201 · from .env — paste to replace');
    // Short links only; no long setup label as visible text, no env-chip footer.
    expect(html).toContain('Get key ↗');
    expect(html).toContain('Guide ↗');
    expect(html).not.toContain('>Create a');
    expect(html).not.toContain('>env:</span');
    expect(html).not.toContain('title="Copy: ZAI_API_KEY"');
    // React SSR separates dynamic text with comment markers.
    expect(html).toMatch(/surface<!-- -->s/);
    expect(html).toMatch(/1<!-- --> model/);
  });

  it('renders an OAuth sign-in for OAuth surfaces and the copy-env icon for key surfaces', () => {
    const html = renderToString(
      <ConnectScreen {...screenProps} initialProvider="openai-subscription" />
    );

    expect(html).toContain('Sign in');
    expect(html).toContain('ChatGPT Subscription');
    expect(html).toContain('OpenAI API');
    expect(html).toContain('***abcd · saved here — paste to replace');
    expect(html).toContain('aria-label="Copy OPENAI_API_KEY"');
  });

  it('shows both credential paths on the dual-credential anthropic surface', () => {
    const html = renderToString(
      <ConnectScreen {...screenProps} initialProvider="anthropic" />
    );

    // Browser login AND the console-key input render on the one card, with
    // the dual billing label and the console link.
    expect(html).toContain('Sign in');
    expect(html).toContain('ANTHROPIC_API_KEY');
    expect(html).toContain('OAuth/API · subs/PAYG');
    expect(html).toContain('https://console.anthropic.com/settings/keys');
  });
});

describe('AllServices view', () => {
  const allProps = {
    credentialFor: (id: string) => credentials.find((entry) => entry.provider === id),
    busy: new Set<string>(),
    toggling: new Set<string>(),
    tests: {},
    errors: {},
    manualLogin: undefined,
    onOpenProvider: () => undefined,
    onStartOAuth: () => Promise.resolve(),
    onSaveKey: () => Promise.resolve(),
    onRemoveKey: () => Promise.resolve(),
    onTest: () => Promise.resolve(),
    onSetEnabled: () => Promise.resolve(),
    onResetEnabled: () => Promise.resolve()
  };

  it('the rail pins an All-services card with the surface summary', () => {
    const html = renderToString(<ConnectScreen {...screenProps} />);

    expect(html).toContain('All services');
    expect(html).toMatch(/6<!-- --> surfaces/);
    expect(html).toMatch(/3<!-- -->\/<!-- -->5<!-- --> connected/);
  });

  it('renders providers grouped alphabetically in a 2-column grid of full config cards', () => {
    const html = renderToString(<AllServices providers={providers} {...allProps} />);

    expect(html).toContain('All services');
    // Alphabetical: OpenAI < Tencent < Z.AI.
    const openai = html.indexOf('>OpenAI<');
    const zai = html.indexOf('>Z.AI<');
    const tencent = html.indexOf('>Tencent<');
    expect(openai).toBeGreaterThan(-1);
    expect(openai).toBeLessThan(tencent);
    expect(tencent).toBeLessThan(zai);
    expect(html).toContain('lg:grid-cols-2');
    // Every surface renders as a full card: Test + toggle + key form…
    expect((html.match(/data-surface="/g) ?? []).length).toBe(6);
    expect((html.match(/>Test</g) ?? []).length).toBe(6);
    expect((html.match(/role="switch"/g) ?? []).length).toBe(6);
    expect((html.match(/type="password"/g) ?? []).length).toBe(5);
    // …OAuth sign-in for the ChatGPT surface, short key links everywhere.
    expect(html).toContain('Sign in');
    expect(html).toContain('Get key ↗');
    expect(html).toContain('aria-label="Copy ZAI_SUBSCRIPTION_API_KEY"');
    // The env-chip footer is gone.
    expect(html).not.toContain('>env:</span');
    // The one-line summary is deliberately hidden in this view.
    expect(html).not.toContain('GLM models on a Z.AI GLM Coding Plan subscription key.');
    // Filter bar: three labeled axes with counts.
    expect(html).toContain('Connection');
    expect(html).toContain('Connected');
    expect(html).toContain('No key');
    expect(html).toContain('Status');
    expect(html).toContain('Active');
    expect(html).toContain('Off');
    expect(html).toContain('Type');
    expect(html).toContain('Plan');
    expect(html).toContain('Filter surfaces');
  });

  it('env-opted-out surfaces get a disabled toggle in the grid too', () => {
    const html = renderToString(<AllServices providers={providers} {...allProps} />);

    expect(html).toMatch(/<button[^>]*role="switch"[^>]*disabled/);
  });
});

describe('filterSurfaces', () => {
  it('connection axis splits on credentialConfigured regardless of enable state', () => {
    const connected = filterSurfaces(providers, {
      ...DEFAULT_SURFACE_FILTERS,
      connection: 'connected'
    });
    const needsKey = filterSurfaces(providers, {
      ...DEFAULT_SURFACE_FILTERS,
      connection: 'needs-key'
    });

    expect(connected.map((p) => p.id).sort()).toEqual(['openai', 'openai-subscription', 'zai']);
    // Includes the disabled, keyless hunyuan — axes are orthogonal — and the
    // dual-credential anthropic surface awaiting either of its two paths.
    expect(needsKey.map((p) => p.id).sort()).toEqual(['anthropic', 'hunyuan', 'zai-subscription']);
  });

  it('activity axis splits on enabled, including env-opted-out surfaces', () => {
    const off = filterSurfaces(providers, { ...DEFAULT_SURFACE_FILTERS, activity: 'off' });
    const active = filterSurfaces(providers, { ...DEFAULT_SURFACE_FILTERS, activity: 'active' });

    expect(off.map((p) => p.id)).toEqual(['hunyuan']);
    expect(active).toHaveLength(5);
  });

  it('type axis filters by kind and filters combine conjunctively', () => {
    const plans = filterSurfaces(providers, { ...DEFAULT_SURFACE_FILTERS, type: 'subscription' });
    expect(plans.map((p) => p.id).sort()).toEqual(['openai-subscription', 'zai-subscription']);

    const activePlans = filterSurfaces(providers, {
      ...DEFAULT_SURFACE_FILTERS,
      activity: 'active',
      type: 'subscription'
    });
    expect(activePlans.map((p) => p.id).sort()).toEqual(['openai-subscription', 'zai-subscription']);

    const connectedPlans = filterSurfaces(providers, {
      ...DEFAULT_SURFACE_FILTERS,
      connection: 'connected',
      type: 'subscription'
    });
    expect(connectedPlans.map((p) => p.id)).toEqual(['openai-subscription']);
  });

  it('query matches name, connector id, provider, and env vars', () => {
    const byEnvVar = filterSurfaces(providers, {
      ...DEFAULT_SURFACE_FILTERS,
      query: 'ZAI_SUBSCRIPTION_API_KEY'
    });
    expect(byEnvVar.map((p) => p.id)).toEqual(['zai-subscription']);

    const byCompany = filterSurfaces(providers, { ...DEFAULT_SURFACE_FILTERS, query: 'z.ai' });
    expect(byCompany.map((p) => p.id).sort()).toEqual(['zai', 'zai-subscription']);

    expect(filterSurfaces(providers, { ...DEFAULT_SURFACE_FILTERS, query: 'no-such-thing' })).toEqual([]);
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
    const hunyuan = providers.find((provider) => provider.id === 'hunyuan');
    if (!hunyuan) {
      throw new Error('hunyuan fixture missing');
    }
    const html = renderToString(<CompanyDetail company={tencent} platforms={[hunyuan]} {...detailProps} />);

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
