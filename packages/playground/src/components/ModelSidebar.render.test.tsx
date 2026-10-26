import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ModelInfo, ProviderInfo } from '@miaw-token/ai';
import { ModelSidebar } from './ModelSidebar';

function model(id: string, provider: string, kind?: 'chat' | 'image' | 'audio'): ModelInfo {
  return {
    id,
    provider: provider as never,
    providerModel: id.split('/').at(-1) ?? id,
    aliases: [],
    ...(kind ? { kind } : {})
  };
}

function provider(overrides: Partial<ProviderInfo> & { id: string }): ProviderInfo {
  return {
    displayName: overrides.id,
    description: '',
    enabled: true,
    auth: { methods: ['api-key'], preferred: 'api-key' },
    capabilities: ['chat'],
    credentialConfigured: false,
    models: [model(`${overrides.id}/model-a`, overrides.id)],
    ...overrides
  } as ProviderInfo;
}

const providers: ProviderInfo[] = [
  provider({
    id: 'openai',
    credentialConfigured: true,
    models: [model('openai/gpt-5.6', 'openai'), model('openai/gpt-image-2', 'openai')]
  }),
  provider({ id: 'zai-subscription', kind: 'subscription' }),
  provider({
    id: 'zai-web',
    kind: 'web',
    credentialConfigured: true,
    models: [model('zai-web/glm-5.3', 'zai-web')]
  })
];

function renderSidebar(list: ProviderInfo[] = providers) {
  return renderToString(
    <ModelSidebar
      providers={list}
      selected={[]}
      onToggleModel={() => undefined}
      onSelectModels={() => undefined}
      onClear={() => undefined}
      onOpenConnect={() => undefined}
    />
  );
}

describe('ModelSidebar render', () => {
  it('hides unconnected providers by default and lists them in the Not connected section', () => {
    const html = renderSidebar();

    expect(html).toContain('openai/gpt-5.6');
    expect(html).toContain('zai-web/glm-5.3');
    expect(html).not.toContain('zai-subscription/model-a');
    expect(html).toContain('Not connected');
    expect(html).toContain('Connect →');
    expect(html).toContain('API · plan');
  });

  it('renders kind, transport, and billing filter chips as multi-select toggles', () => {
    const html = renderSidebar();

    // Kind chips are icon-only with accessible labels.
    expect(html).toContain('aria-label="Show chat models"');
    expect(html).toContain('aria-label="Show image models"');
    expect(html).toContain('>API</button>');
    expect(html).toContain('>Web</button>');
    expect(html).toContain('>Subs</button>');
    expect(html).toContain('>Metered</button>');
    // The old exclusive-group labels are gone.
    expect(html).not.toContain('API+Web');
    expect(html).not.toContain('Real API');
  });

  it('renders provider headers with collapse chevrons and method badges', () => {
    const html = renderSidebar();

    expect(html).toContain('Web · session');
    expect(html).toContain('API · metered');
    expect((html.match(/M6 9l6 6 6-6/g) ?? []).length).toBeGreaterThanOrEqual(
      providers.filter((p) => p.credentialConfigured).length
    );
  });

  it('omits the image chip when no image models exist', () => {
    const html = renderSidebar(
      providers.map((p) => ({
        ...p,
        models: p.models.filter((m) => !m.id.includes('image'))
      }))
    );

    expect(html).not.toContain('aria-label="Show image models"');
    expect(html).toContain('aria-label="Show chat models"');
  });

  it('shows the image chip for a kind:image static even without an "image" id substring', () => {
    // The nano-banana regression: openrouter's curated image static has no
    // "image" substring — pre-fix the chip was missing and the model read chat.
    const html = renderSidebar([
      provider({
        id: 'openrouter',
        credentialConfigured: true,
        models: [model('openrouter/google/gemini-nano-banana-2.1', 'openrouter', 'image')]
      })
    ]);

    expect(html).toContain('aria-label="Show image models"');
    expect(html).toContain('aria-label="Show chat models"');
  });

  it('shows the image chip for an untyped id containing "image" (fallback preserved)', () => {
    // Dynamic-sync ids carry no kind — the id pattern stays the fallback.
    const html = renderSidebar([
      provider({
        id: 'openai',
        credentialConfigured: true,
        models: [model('openai/gpt-image-2', 'openai')]
      })
    ]);

    expect(html).toContain('aria-label="Show image models"');
    expect(html).toContain('aria-label="Show chat models"');
  });

  it('shows the audio chip for a kind:audio static and omits it without audio models', () => {
    // Audio Phase 0 (2026-10-26): the openai tts/whisper statics carry
    // kind:'audio' end-to-end into the sidebar's kind chips.
    const withAudio = renderSidebar([
      provider({
        id: 'openai',
        credentialConfigured: true,
        models: [
          model('openai/gpt-5.6', 'openai'),
          model('openai/gpt-4o-mini-tts', 'openai', 'audio'),
          model('openai/whisper-1', 'openai', 'audio')
        ]
      })
    ]);
    expect(withAudio).toContain('aria-label="Show audio models"');
    expect(withAudio).toContain('aria-label="Show chat models"');

    // No audio statics anywhere — the chip stays hidden (the default fixture).
    expect(renderSidebar()).not.toContain('aria-label="Show audio models"');
  });

  it('renders the search box and humanized model names with raw ids as tooltips', () => {
    const html = renderSidebar();

    expect(html).toContain('Search models');
    expect(html).toContain('GLM 5.3');
    expect(html).toContain('title="zai-web/glm-5.3"');
  });

  it('groups connected platforms under company sections with platform sub-headers', () => {
    const html = renderSidebar();

    // Company sections, not platform sections.
    expect(html).toContain('>OpenAI</h3>');
    expect(html).toContain('>Z.AI</h3>');
    // Platform sub-headers keep the auth·billing label.
    expect(html).toContain('>openai</span>');
    expect(html).toContain('API · metered');
    // Billing filter chips exist.
    expect(html).toContain('>Subs</button>');
    expect(html).toContain('>Metered</button>');
  });
});
