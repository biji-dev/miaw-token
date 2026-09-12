import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ProviderInfo } from '@miaw-token/ai';
import { ModelSidebar } from './ModelSidebar';

function provider(overrides: Partial<ProviderInfo> & { id: string }): ProviderInfo {
  return {
    displayName: overrides.id,
    description: '',
    enabled: true,
    auth: { methods: ['api-key'], preferred: 'api-key' },
    capabilities: ['chat'],
    credentialConfigured: false,
    models: [
      { id: `${overrides.id}/model-a`, provider: overrides.id as never, providerModel: 'a', aliases: [] }
    ],
    ...overrides
  } as ProviderInfo;
}

const providers: ProviderInfo[] = [
  provider({ id: 'openai', credentialConfigured: true }),
  provider({ id: 'zai-subscription' }),
  provider({ id: 'zai-web', credentialConfigured: true, enabled: true })
];

function renderSidebar(list: ProviderInfo[] = providers) {
  return renderToString(
    <ModelSidebar
      providers={list}
      selected={[]}
      onToggleModel={() => undefined}
      onSelectModels={() => undefined}
      onClear={() => undefined}
    />
  );
}

describe('ModelSidebar render', () => {
  it('hides unconnected providers by default and shows connected ones', () => {
    const html = renderSidebar();

    expect(html).toContain('openai/model-a');
    expect(html).toContain('zai-web/model-a');
    expect(html).not.toContain('zai-subscription/model-a');
    expect(html).toContain('Show unconnected (<!-- -->1<!-- -->)');
    expect(html).toContain('Real API');
    expect(html).toContain('>Web</button>');
    expect(html).toContain('Web · session');
  });

  it('shows everything when every provider is connected', () => {
    const html = renderSidebar(providers.map((p) => ({ ...p, credentialConfigured: true })));

    expect(html).toContain('openai/model-a');
    expect(html).toContain('zai-subscription/model-a');
    expect(html).toContain('Show unconnected (<!-- -->0<!-- -->)');
  });

  it('renders the empty state with a reveal hint when nothing is connected', () => {
    const html = renderSidebar(providers.map((p) => ({ ...p, credentialConfigured: false })));

    expect(html).toContain('No providers match the filters.');
    expect(html).toContain('Show unconnected providers</button>');
    expect(html).not.toContain('openai/model-a');
  });
});
