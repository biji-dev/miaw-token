import { useState } from 'react';
import { copyText } from '../utils/clipboard';

/** One-click copy chip for a terminal command. */
export function CommandChip({ command, inline }: { command: string; inline?: boolean }) {
  const [copied, setCopied] = useState(false);

  return (
    <button
      type="button"
      title={`Copy: ${command}`}
      onClick={async () => {
        if (await copyText(command)) {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        }
      }}
      className={`group flex min-w-0 items-center gap-2 rounded-md border border-edge bg-canvas px-2.5 py-1.5 text-left transition hover:border-edge-strong ${
        inline ? 'flex-1' : 'w-full'
      }`}
    >
      <span className="select-none font-mono text-2xs text-ink-faint">$</span>
      <code className="min-w-0 flex-1 truncate font-mono text-2xs text-ink-soft">{command}</code>
      <span className="shrink-0 text-2xs text-ink-faint transition group-hover:text-ink-soft">
        {copied ? 'copied ✓' : 'copy'}
      </span>
    </button>
  );
}

/** One-click copy chip for an env var name (no `$` prefix, muted styling). */
export function EnvVarChip({ name }: { name: string }) {
  const [copied, setCopied] = useState(false);

  return (
    <button
      type="button"
      title={`Copy: ${name}`}
      onClick={async () => {
        if (await copyText(name)) {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        }
      }}
      className="inline-flex max-w-full shrink items-center gap-1.5 rounded-md border border-edge bg-canvas px-2 py-1 font-mono text-2xs text-ink-soft transition hover:border-edge-strong"
    >
      <span className="truncate">{name}</span>
      <span className="shrink-0 text-ink-faint">{copied ? '✓' : 'copy'}</span>
    </button>
  );
}
