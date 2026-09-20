import { renderToString } from 'react-dom/server';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { ProviderInfo } from '@miaw-token/ai';
import { ResultColumn } from './ResultColumn';
import { TurnView } from './TurnView';
import type { ComparisonTurn } from '../comparison/runner';

// The hoisted react-markdown resolves a different React copy than this package
// under vitest; these tests target our components, so stub the markdown stage.
vi.mock('react-markdown', () => ({
  default: ({ children }: { children: ReactNode }) => <>{children}</>
}));

// Component render smoke tests via ReactDOM server rendering: they execute the
// real component code paths (no browser needed) and assert the rendered HTML.

const provider: ProviderInfo = {
  id: 'openai',
  displayName: 'OpenAI API',
  description: '',
  enabled: true,
  auth: { methods: ['api-key'], preferred: 'api-key' },
  capabilities: ['chat'],
  credentialConfigured: true,
  models: []
};

describe('ResultColumn render', () => {
  it('renders the running state with the live elapsed label', () => {
    const html = renderToString(
      <ResultColumn
        run={{ modelId: 'openai/gpt-5.5', status: 'running', startedAt: Date.now() }}
        provider={provider}
        fallbackStartedAt={Date.now()}
        onRetry={() => undefined}
        retryDisabled
      />
    );

    expect(html).toContain('openai/gpt-5.5');
    expect(html).toContain('elapsed');
  });

  it('renders the done state with content and metric footer', () => {
    const html = renderToString(
      <ResultColumn
        run={{
          modelId: 'openai/gpt-5.5',
          status: 'done',
          content: 'The capital is **Paris**.',
          elapsedMs: 1840,
          usage: { inputTokens: 12, outputTokens: 37 },
          finishReason: 'stop'
        }}
        provider={provider}
        fallbackStartedAt={0}
        onRetry={() => undefined}
        retryDisabled={false}
      />
    );

    expect(html).toContain('The capital is');
    expect(html).toContain('Paris');
    expect(html).toContain('1.84 s');
    expect(html).toContain('37<!-- --> out');
    expect(html).toContain('20.1 tok/s');
    expect(html).toContain('Copy');
  });

  it('renders the error state with the message and retry button', () => {
    const html = renderToString(
      <ResultColumn
        run={{ modelId: 'zai/glm-5.3', status: 'error', errorMessage: 'no credential configured' }}
        provider={undefined}
        fallbackStartedAt={0}
        onRetry={() => undefined}
        retryDisabled={false}
      />
    );

    expect(html).toContain('no credential configured');
    expect(html).toContain('Retry');
    expect(html).toContain('zai/glm-5.3');
  });
});

describe('TurnView render', () => {
  const turn: ComparisonTurn = {
    id: 1,
    prompt: 'hello',
    startedAt: 0,
    runs: [
      {
        modelId: 'openai/gpt-5.5',
        status: 'done',
        content: 'hi',
        elapsedMs: 500,
        usage: { outputTokens: 2 }
      },
      { modelId: 'anthropic/claude-sonnet-4-6', status: 'done', content: 'hello', elapsedMs: 900 }
    ]
  };

  it('renders the prompt, one column per model, and the fastest summary', () => {
    const html = renderToString(
      <TurnView
        turn={turn}
        providersById={new Map([[provider.id, provider]])}
        onRetry={() => undefined}
        retryDisabled={false}
      />
    );

    expect(html).toContain('hello');
    expect(html).toContain('openai/gpt-5.5');
    expect(html).toContain('anthropic/claude-sonnet-4-6');
    expect(html).toContain('Fastest');
    expect(html).toContain('500 ms');
  });

  it('renders the all-failed summary without a fastest run', () => {
    const failed: ComparisonTurn = {
      ...turn,
      runs: [{ modelId: 'openai/gpt-5.5', status: 'error', errorMessage: 'boom' }]
    };

    const html = renderToString(
      <TurnView turn={failed} providersById={new Map()} onRetry={() => undefined} retryDisabled={false} />
    );

    expect(html).toContain('All runs failed');
    expect(html).not.toContain('Fastest');
  });
});
