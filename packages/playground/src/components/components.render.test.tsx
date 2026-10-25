import { renderToString } from 'react-dom/server';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { ProviderInfo } from '@miaw-token/ai';
import { ResultColumn } from './ResultColumn';
import { TurnView } from './TurnView';
import { PromptComposer, parseParams } from './PromptComposer';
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
  kind: 'api',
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

describe('parseParams', () => {
  it('maps a chosen effort level onto the parsed params', () => {
    expect(parseParams('0.5', '256', 'low')).toEqual({
      temperature: 0.5,
      maxTokens: 256,
      reasoningEffort: 'low'
    });
  });

  it('omits reasoningEffort when the effort select is on Auto', () => {
    expect(parseParams('0.5', '256', '')).toEqual({ temperature: 0.5, maxTokens: 256 });
    expect('reasoningEffort' in parseParams('0.5', '256', '')).toBe(false);
  });

  it('maps each of the five effort levels to itself', () => {
    for (const level of ['minimal', 'low', 'medium', 'high', 'max'] as const) {
      expect(parseParams('1', '16', level).reasoningEffort).toBe(level);
    }
  });
});

describe('PromptComposer render', () => {
  const composerProps = {
    selectedCount: 1,
    running: false,
    hasHistory: false,
    onRun: () => undefined,
    onNewComparison: () => undefined
  };

  it('shows the Effort select with all six options (Auto selected) when supported and params row visible', () => {
    const html = renderToString(
      <PromptComposer {...composerProps} supportsEffort defaultShowParams />
    );

    expect(html).toContain('Effort');
    expect(html).toContain('Auto');
    expect(html).toContain('Minimal');
    expect(html).toContain('Low');
    expect(html).toContain('Medium');
    expect(html).toContain('High');
    expect(html).toContain('Max');
    // Auto is the default: the empty-value option carries the selected marker.
    expect(html).toMatch(/<option[^>]*selected[^>]*>Auto<\/option>/);
  });

  it('hides the Effort select when effort is unsupported (false or absent) but keeps the params row', () => {
    for (const supportsEffort of [false, undefined]) {
      const html = renderToString(
        <PromptComposer {...composerProps} supportsEffort={supportsEffort} defaultShowParams />
      );

      expect(html).not.toContain('Effort');
      expect(html).toContain('Temperature');
      expect(html).toContain('Max tokens');
    }
  });

  it('keeps the params row hidden when defaultShowParams is false', () => {
    const html = renderToString(<PromptComposer {...composerProps} supportsEffort />);

    expect(html).not.toContain('Effort');
    expect(html).not.toContain('Temperature');
    expect(html).not.toContain('Max tokens');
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
