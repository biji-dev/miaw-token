/** Formats a duration for the per-model metric strips. */
export function formatDuration(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms)) {
    return '—';
  }
  if (ms < 1000) {
    return `${Math.round(ms)} ms`;
  }
  if (ms < 60_000) {
    return `${(ms / 1000).toFixed(2)} s`;
  }
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes}m ${seconds}s`;
}

/** Formats a live elapsed counter (always ms precision while ticking). */
export function formatElapsed(ms: number): string {
  if (ms < 1000) {
    return `${Math.round(ms)} ms`;
  }
  return `${(ms / 1000).toFixed(1)} s`;
}

export function formatTokens(tokens: number | undefined): string {
  if (tokens === undefined || !Number.isFinite(tokens)) {
    return '—';
  }
  return tokens.toLocaleString('en-US');
}

export function formatTokensPerSecond(
  outputTokens: number | undefined,
  elapsedMs: number | undefined
): string {
  if (!outputTokens || !elapsedMs || elapsedMs <= 0) {
    return '—';
  }
  return `${(outputTokens / (elapsedMs / 1000)).toFixed(1)} tok/s`;
}
