import { useEffect, useState } from 'react';
import type { ProviderInfo } from '@miaw-token/ai';
import { formatDuration, formatTokens, formatTokensPerSecond } from '../comparison/format';
import type { ModelRun } from '../comparison/runner';
import { Markdown } from './Markdown';
import { providerBadgeClass, providerDisplayName } from '../ui/providers';

export interface ResultColumnProps {
  run: ModelRun;
  provider: ProviderInfo | undefined;
  fallbackStartedAt: number;
  onRetry: () => void;
  retryDisabled: boolean;
}

/** Ticks every 100ms while active, for the live elapsed counter. */
function useElapsedMs(startedAt: number, active: boolean): number {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!active) {
      return;
    }
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 100);
    return () => window.clearInterval(timer);
  }, [startedAt, active]);

  return active ? now - startedAt : 0;
}

function CopyButton({ content }: { content: string }) {
  const [copied, setCopied] = useState(false);

  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(content);
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        } catch {
          // Clipboard unavailable (insecure context); ignore.
        }
      }}
      className="rounded px-1.5 py-0.5 text-[11px] text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
    >
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}

export function ResultColumn({
  run,
  provider,
  fallbackStartedAt,
  onRetry,
  retryDisabled
}: ResultColumnProps) {
  const tickerStartedAt = run.startedAt ?? fallbackStartedAt;
  const elapsed = useElapsedMs(tickerStartedAt, run.status === 'running');
  const badge = providerBadgeClass(provider?.id ?? run.modelId);

  return (
    <article
      className={`flex min-h-0 flex-col overflow-hidden rounded-xl border bg-zinc-900/70 ${
        run.status === 'error' ? 'border-red-500/40' : 'border-zinc-800'
      }`}
    >
      <header className="flex items-center gap-2 border-b border-zinc-800 px-3 py-2">
        <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${badge}`}>
          {providerDisplayName(provider?.id ?? '')}
        </span>
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-zinc-300" title={run.modelId}>
          {run.modelId}
        </span>
        {run.status === 'running' && (
          <svg className="h-4 w-4 animate-spin text-zinc-400" viewBox="0 0 24 24" fill="none">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
            <path className="opacity-90" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
          </svg>
        )}
        {run.status === 'done' && (
          <svg className="h-4 w-4 text-emerald-500" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4">
            <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
          </svg>
        )}
        {run.status === 'error' && (
          <svg className="h-4 w-4 text-red-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path strokeLinecap="round" d="M12 8v5m0 3h.01M10.3 3.9L1.8 18a2 2 0 001.7 3h17a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0z" />
          </svg>
        )}
      </header>

      {run.status === 'running' && (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4 py-10">
          <div className="flex items-center gap-1.5">
            {[0, 1, 2].map((dot) => (
              <span
                key={dot}
                className="h-1.5 w-1.5 animate-pulse rounded-full bg-zinc-500"
                style={{ animationDelay: `${dot * 200}ms` }}
              />
            ))}
          </div>
          <p className="font-mono text-xs text-zinc-500">
            {(elapsed / 1000).toFixed(1)} s elapsed
          </p>
        </div>
      )}

      {run.status === 'error' && (
        <div className="flex flex-1 flex-col gap-3 px-4 py-5">
          <p className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded-md bg-red-500/5 px-3 py-2 font-mono text-xs leading-relaxed text-red-300">
            {run.errorMessage}
          </p>
          <button
            type="button"
            onClick={onRetry}
            disabled={retryDisabled}
            className="self-start rounded-md border border-zinc-700 px-2.5 py-1 text-xs text-zinc-200 transition hover:border-zinc-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Retry {run.modelId}
          </button>
        </div>
      )}

      {run.status === 'done' && (
        <>
          <div className="max-h-[34rem] min-h-0 flex-1 overflow-y-auto px-4 py-3">
            {run.content ? (
              <Markdown content={run.content} />
            ) : (
              <p className="text-sm italic text-zinc-500">(empty response)</p>
            )}
          </div>
          <footer className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-zinc-800 px-3 py-1.5 text-[11px] text-zinc-500">
            <span className="font-mono text-emerald-400">{formatDuration(run.elapsedMs)}</span>
            <span className="font-mono">{formatTokens(run.usage?.outputTokens)} out</span>
            <span className="font-mono">{formatTokensPerSecond(run.usage?.outputTokens, run.elapsedMs)}</span>
            {run.finishReason && run.finishReason !== 'stop' && (
              <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-zinc-400">{run.finishReason}</span>
            )}
            {run.content && <CopyButton content={run.content} />}
          </footer>
        </>
      )}
    </article>
  );
}
