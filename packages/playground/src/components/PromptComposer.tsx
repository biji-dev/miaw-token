import { useRef, useState } from 'react';

export interface GenerationParams {
  temperature?: number;
  maxTokens?: number;
}

export interface PromptComposerProps {
  selectedCount: number;
  running: boolean;
  hasHistory: boolean;
  onRun: (prompt: string, system: string | undefined, params: GenerationParams) => void;
  onNewComparison: () => void;
}

/** Blank inputs mean "provider default" — nothing is sent for them. */
function parseParams(temperature: string, maxTokens: string): GenerationParams {
  const params: GenerationParams = {};
  const temp = Number.parseFloat(temperature);
  if (Number.isFinite(temp)) {
    params.temperature = Math.min(2, Math.max(0, temp));
  }
  const tokens = Number.parseInt(maxTokens, 10);
  if (Number.isFinite(tokens) && tokens > 0) {
    params.maxTokens = tokens;
  }
  return params;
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
  const [showParams, setShowParams] = useState(false);
  const [temperature, setTemperature] = useState('');
  const [maxTokens, setMaxTokens] = useState('');
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const canRun = !running && selectedCount > 0 && prompt.trim().length > 0;

  const submit = () => {
    if (!canRun) {
      return;
    }
    onRun(prompt, system.trim() || undefined, showParams ? parseParams(temperature, maxTokens) : {});
    setPrompt('');
    inputRef.current?.focus();
  };

  return (
    <div className="shrink-0 border-t border-edge bg-panel/60 px-4 py-3 backdrop-blur">
      <div className="mx-auto max-w-4xl space-y-2">
        {showSystem && (
          <input
            type="text"
            value={system}
            onChange={(event) => setSystem(event.target.value)}
            placeholder="System prompt (optional, sent to every model)"
            className="w-full rounded-lg border border-edge bg-canvas px-3 py-1.5 font-mono text-xs text-ink-soft placeholder:text-ink-faint focus:border-edge-strong"
          />
        )}

        {showParams && (
          <div className="flex items-center gap-4 rounded-lg border border-edge bg-canvas px-3 py-1.5">
            <label className="flex items-center gap-2 text-xs text-ink-mute">
              Temperature
              <input
                type="number"
                min={0}
                max={2}
                step={0.1}
                value={temperature}
                onChange={(event) => setTemperature(event.target.value)}
                placeholder="default"
                className="w-20 rounded-md border border-edge bg-transparent px-2 py-1 font-mono text-xs text-ink-soft placeholder:text-ink-faint focus:border-edge-strong"
              />
            </label>
            <label className="flex items-center gap-2 text-xs text-ink-mute">
              Max tokens
              <input
                type="number"
                min={1}
                step={1}
                value={maxTokens}
                onChange={(event) => setMaxTokens(event.target.value)}
                placeholder="default"
                className="w-24 rounded-md border border-edge bg-transparent px-2 py-1 font-mono text-xs text-ink-soft placeholder:text-ink-faint focus:border-edge-strong"
              />
            </label>
            <span className="ml-auto text-2xs text-ink-faint">blank = provider default</span>
          </div>
        )}

        <div className="flex items-end gap-2 rounded-xl border border-edge bg-canvas px-3 py-2 focus-within:border-edge-strong">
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
            className="max-h-40 min-h-11 flex-1 resize-y bg-transparent text-sm leading-relaxed text-ink placeholder:text-ink-faint"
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

        <div className="flex items-center justify-between text-xs text-ink-faint">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setShowSystem((visible) => !visible)}
              className={`rounded px-1.5 py-0.5 transition hover:bg-zinc-800 hover:text-ink-soft ${
                showSystem ? 'text-ink-soft' : ''
              }`}
            >
              {showSystem ? 'Hide system prompt' : 'System prompt'}
            </button>
            <button
              type="button"
              onClick={() => setShowParams((visible) => !visible)}
              className={`rounded px-1.5 py-0.5 transition hover:bg-zinc-800 hover:text-ink-soft ${
                showParams ? 'text-ink-soft' : ''
              }`}
            >
              {showParams ? 'Hide parameters' : 'Parameters'}
            </button>
            <span className="hidden sm:inline">Follow-ups keep each model own thread.</span>
          </div>
          {hasHistory && !running && (
            <button
              type="button"
              onClick={onNewComparison}
              className="rounded px-1.5 py-0.5 transition hover:bg-zinc-800 hover:text-ink-soft"
            >
              New comparison
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
