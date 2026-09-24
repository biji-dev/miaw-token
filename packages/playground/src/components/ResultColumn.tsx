import { useEffect, useRef, useState } from 'react';
import type { ProviderInfo } from '@miaw-token/ai';
import { formatDuration, formatTokens, formatTokensPerSecond } from '../comparison/format';
import type { ModelRun } from '../comparison/runner';
import { copyText } from '../utils/clipboard';
import { humanizeModelName } from '../ui/humanize';
import { providerAvatarClass, providerMonogram } from '../ui/providers';
import { Markdown } from './Markdown';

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
        if (await copyText(content)) {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        }
      }}
      className="rounded px-1.5 py-0.5 text-xs text-ink-mute transition hover:bg-ink/5 hover:text-ink"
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
  const providerId = provider?.id ?? run.modelId.split('/')[0];
  const bodyRef = useRef<HTMLDivElement>(null);

  // While a stream is in flight, keep the growing content pinned to its bottom.
  useEffect(() => {
    if (run.status === 'running' && bodyRef.current) {
      bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
    }
  }, [run.content, run.status]);

  return (
    <article
      className={`flex min-h-0 flex-col overflow-hidden rounded-xl border bg-panel/70 ${
        run.status === 'error' ? 'border-red-500/40' : 'border-edge'
      }`}
    >
      <header
        className="flex items-center gap-2 border-b border-edge px-3 py-2"
        title={run.modelId}
      >
        <span
          className={`flex h-5 w-5 shrink-0 select-none items-center justify-center rounded-[5px] text-2xs font-semibold ring-1 ring-inset ${providerAvatarClass(providerId)}`}
        >
          {providerMonogram(providerId)}
        </span>
        <span className="min-w-0 flex-1 truncate text-13 font-medium text-ink">
          {humanizeModelName(run.modelId)}
        </span>
        {run.status === 'running' && (
          <svg className="h-4 w-4 animate-spin text-ink-mute" viewBox="0 0 24 24" fill="none">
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
          <svg className="h-4 w-4 text-red-600 dark:text-red-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path strokeLinecap="round" d="M12 8v5m0 3h.01M10.3 3.9L1.8 18a2 2 0 001.7 3h17a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0z" />
          </svg>
        )}
      </header>

      {run.status === 'running' && (
        <div className="flex min-h-0 flex-1 flex-col">
          {run.content ? (
            <div ref={bodyRef} className="max-h-[34rem] min-h-0 flex-1 overflow-y-auto px-4 py-3">
              <Markdown content={run.content} />
            </div>
          ) : (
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
            </div>
          )}
          <div className="flex items-center gap-1.5 border-t border-edge px-3 py-1.5">
            <div className="flex items-center gap-1">
              {[0, 1, 2].map((dot) => (
                <span
                  key={dot}
                  className="h-1 w-1 animate-pulse rounded-full bg-zinc-500"
                  style={{ animationDelay: `${dot * 200}ms` }}
                />
              ))}
            </div>
            <p className="font-mono text-xs tabular-nums text-ink-faint">
              {(elapsed / 1000).toFixed(1)} s elapsed
            </p>
          </div>
        </div>
      )}

      {run.status === 'error' && (
        <div className="flex flex-1 flex-col gap-3 px-4 py-5">
          <p className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded-md bg-red-500/5 px-3 py-2 font-mono text-xs leading-relaxed text-red-700 dark:text-red-300">
            {run.errorMessage}
          </p>
          <button
            type="button"
            onClick={onRetry}
            disabled={retryDisabled}
            className="self-start rounded-md border border-edge-strong px-2.5 py-1 text-xs text-ink-soft transition hover:border-ink-mute disabled:cursor-not-allowed disabled:opacity-50"
          >
            Retry {humanizeModelName(run.modelId)}
          </button>
        </div>
      )}

      {run.status === 'done' && (
        <>
          <div className="max-h-[34rem] min-h-0 flex-1 overflow-y-auto px-4 py-3">
            {run.content ? (
              <Markdown content={run.content} />
            ) : (
              <p className="text-sm italic text-ink-faint">(empty response)</p>
            )}
          </div>
          <footer className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-edge px-3 py-1.5 text-xs tabular-nums text-ink-faint">
            <span className="font-mono text-emerald-700 dark:text-emerald-400">{formatDuration(run.elapsedMs)}</span>
            <span className="font-mono">{formatTokens(run.usage?.outputTokens)} out</span>
            <span className="font-mono">{formatTokensPerSecond(run.usage?.outputTokens, run.elapsedMs)}</span>
            {run.finishReason && run.finishReason !== 'stop' && (
              <span className="rounded bg-ink/10 px-1.5 py-0.5 text-ink-mute">{run.finishReason}</span>
            )}
            {run.content && <CopyButton content={run.content} />}
          </footer>
        </>
      )}
    </article>
  );
}
