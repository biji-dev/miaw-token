import { useRef, useState } from 'react';

export interface PromptComposerProps {
  selectedCount: number;
  running: boolean;
  hasHistory: boolean;
  onRun: (prompt: string, system: string | undefined) => void;
  onNewComparison: () => void;
}

export function PromptComposer({
  selectedCount,
  running,
  hasHistory,
  onRun,
  onNewComparison
}: PromptComposerProps) {
  const [prompt, setPrompt] = useState('');
  const [system, setSystem] = useState('');
  const [showSystem, setShowSystem] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const canRun = !running && selectedCount > 0 && prompt.trim().length > 0;

  const submit = () => {
    if (!canRun) {
      return;
    }
    onRun(prompt, system.trim() || undefined);
    setPrompt('');
    inputRef.current?.focus();
  };

  return (
    <div className="shrink-0 border-t border-zinc-800 bg-zinc-900/60 px-4 py-3 backdrop-blur">
      <div className="mx-auto max-w-4xl space-y-2">
        {showSystem && (
          <input
            type="text"
            value={system}
            onChange={(event) => setSystem(event.target.value)}
            placeholder="System prompt (optional, sent to every model)"
            className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 font-mono text-xs text-zinc-200 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none"
          />
        )}

        <div className="flex items-end gap-2 rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 focus-within:border-zinc-600">
          <textarea
            ref={inputRef}
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                submit();
              }
            }}
            rows={2}
            placeholder={
              selectedCount === 0
                ? 'Select at least one model in the sidebar first…'
                : 'Ask every selected model the same prompt… (Enter to run, Shift+Enter for a new line)'
            }
            className="max-h-40 min-h-11 flex-1 resize-y bg-transparent text-sm leading-relaxed text-zinc-100 placeholder:text-zinc-600 focus:outline-none"
          />

          <button
            type="button"
            onClick={submit}
            disabled={!canRun}
            className="shrink-0 rounded-lg bg-zinc-100 px-3.5 py-2 text-xs font-semibold text-zinc-900 transition hover:bg-white disabled:cursor-not-allowed disabled:opacity-40"
          >
            {running ? 'Running…' : `Run · ${selectedCount} model${selectedCount === 1 ? '' : 's'}`}
          </button>
        </div>

        <div className="flex items-center justify-between text-[11px] text-zinc-500">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setShowSystem((visible) => !visible)}
              className="rounded px-1.5 py-0.5 transition hover:bg-zinc-800 hover:text-zinc-200"
            >
              {showSystem ? 'Hide system prompt' : 'System prompt'}
            </button>
            <span>Follow-ups keep each model own thread.</span>
          </div>
          {hasHistory && !running && (
            <button
              type="button"
              onClick={onNewComparison}
              className="rounded px-1.5 py-0.5 transition hover:bg-zinc-800 hover:text-zinc-200"
            >
              New comparison
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
