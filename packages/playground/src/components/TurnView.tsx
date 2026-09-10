import type { CSSProperties } from 'react';
import type { ProviderInfo } from '@miaw-token/ai';
import { formatDuration } from '../comparison/format';
import type { ComparisonTurn } from '../comparison/runner';
import { fastestRun } from '../comparison/runner';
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
      <div className="mx-auto max-w-3xl rounded-2xl border border-zinc-800 bg-zinc-900/60 px-4 py-2.5">
        <p className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">Prompt</p>
        <p className="whitespace-pre-wrap text-sm leading-relaxed text-zinc-100">{turn.prompt}</p>
        {turn.system && (
          <p className="mt-1.5 truncate text-[11px] text-zinc-500" title={turn.system}>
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
        <p className="text-center text-[11px] text-zinc-500">
          {fastest ? (
            <>
              Fastest: <span className="font-mono text-emerald-400">{fastest.modelId}</span>
              {' · '}
              {formatDuration(fastest.elapsedMs)}
            </>
          ) : (
            'All runs failed.'
          )}
          {failed > 0 && <span className="text-red-400/80"> · {failed} failed</span>}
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
