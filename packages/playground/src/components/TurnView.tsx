import type { CSSProperties } from 'react';
import type { ProviderInfo } from '@miaw-token/ai';
import { formatDuration } from '../comparison/format';
import type { ComparisonTurn } from '../comparison/runner';
import { fastestRun } from '../comparison/runner';
import { humanizeModelName } from '../ui/humanize';
import { ResultColumn } from './ResultColumn';

export interface TurnViewProps {
  turn: ComparisonTurn;
  providersById: Map<string, ProviderInfo>;
  onRetry: (turnId: number, modelId: string) => void;
  retryDisabled: boolean;
}

export function TurnView({ turn, providersById, onRetry, retryDisabled }: TurnViewProps) {
  const settled = turn.runs.every((run) => run.status !== 'running');
  const fastest = settled ? fastestRun(turn.runs) : undefined;
  const failed = settled ? turn.runs.filter((run) => run.status === 'error').length : 0;

  return (
    <section className="space-y-3">
      <div className="mx-auto max-w-3xl rounded-2xl border border-edge bg-panel/60 px-4 py-2.5">
        <p className="text-2xs font-semibold uppercase tracking-wider text-ink-faint">Prompt</p>
        <p className="whitespace-pre-wrap text-sm leading-relaxed text-ink">{turn.prompt}</p>
        {turn.system && (
          <p className="mt-1.5 truncate text-xs text-ink-faint" title={turn.system}>
            system: {turn.system}
          </p>
        )}
      </div>

      <div className="comparison-grid-scroll">
        <div
          className="comparison-grid"
          style={{ '--columns': turn.runs.length } as CSSProperties}
        >
          {turn.runs.map((run) => (
            <ResultColumn
              key={run.modelId}
              run={run}
              provider={resolveProvider(run.modelId, providersById)}
              fallbackStartedAt={turn.startedAt}
              onRetry={() => onRetry(turn.id, run.modelId)}
              retryDisabled={retryDisabled}
            />
          ))}
        </div>
      </div>

      {settled && (
        <p className="text-center text-xs text-ink-faint">
          {fastest ? (
            <>
              Fastest:{' '}
              <span title={fastest.modelId} className="font-medium text-emerald-700 dark:text-emerald-400">
                {humanizeModelName(fastest.modelId)}
              </span>
              {' · '}
              {formatDuration(fastest.elapsedMs)}
            </>
          ) : (
            'All runs failed.'
          )}
          {failed > 0 && <span className="text-red-600/80 dark:text-red-400/80"> · {failed} failed</span>}
        </p>
      )}
    </section>
  );
}

// Model ids are provider-prefixed (e.g. "openai/gpt-5.5"); dynamic zai-web ids
// resolve through the catalog instead of the prefix.
function resolveProvider(
  modelId: string,
  providersById: Map<string, ProviderInfo>
): ProviderInfo | undefined {
  const prefix = modelId.split('/')[0];
  return (
    providersById.get(prefix) ??
    [...providersById.values()].find((provider) =>
      provider.models.some((model) => model.id === modelId)
    )
  );
}
