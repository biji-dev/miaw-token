import { useEffect, useRef, useState } from 'react';
import { humanizeModelName } from '../ui/humanize';
import {
  providerAvatarClass,
  providerBadgeClass,
  providerDisplayName,
  providerMonogram
} from '../ui/providers';

export interface TopBarProps {
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  selected: { modelId: string; provider: string }[];
  onRemoveModel: (modelId: string) => void;
  onClearModels: () => void;
  onOpenConnect: () => void;
  unconfiguredCount: number;
}

function Monogram({ provider, size = 'h-4 w-4 text-[8px]' }: { provider: string; size?: string }) {
  return (
    <span
      className={`flex shrink-0 select-none items-center justify-center rounded-[4px] font-semibold ring-1 ring-inset ${size} ${providerAvatarClass(provider)}`}
    >
      {providerMonogram(provider)}
    </span>
  );
}

/** Collapses the selection into one popover once it outgrows inline chips. */
function SelectionPopover({
  selected,
  onRemoveModel,
  onClearModels
}: {
  selected: { modelId: string; provider: string }[];
  onRemoveModel: (modelId: string) => void;
  onClearModels: () => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex shrink-0 items-center gap-2 rounded-full border border-edge bg-panel px-2.5 py-1 text-xs font-medium text-ink-soft transition hover:border-edge-strong hover:text-ink"
      >
        <span className="flex items-center">
          {selected.slice(0, 4).map(({ modelId, provider }) => (
            <span key={modelId} className="-ml-1 first:ml-0 rounded-[4px] ring-2 ring-canvas">
              <Monogram provider={provider} size="h-4.5 w-4.5 text-[8px]" />
            </span>
          ))}
        </span>
        {selected.length} models
        <svg
          className={`h-3 w-3 text-ink-faint transition-transform ${open ? 'rotate-180' : ''}`}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.4"
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="M6 9l6 6 6-6" />
        </svg>
      </button>

      {open && (
        <div className="absolute right-0 top-full z-50 mt-2 w-80 overflow-hidden rounded-xl border border-edge bg-panel shadow-2xl">
          <div className="flex items-center justify-between border-b border-edge px-3 py-2">
            <p className="text-xs font-semibold text-ink-soft">
              Selected models · {selected.length}
            </p>
            <button
              type="button"
              onClick={() => {
                onClearModels();
                setOpen(false);
              }}
              className="rounded px-1.5 py-0.5 text-xs text-ink-mute transition hover:bg-ink/5 hover:text-ink"
            >
              Clear all
            </button>
          </div>
          <div className="max-h-80 overflow-y-auto p-1">
            {selected.map(({ modelId, provider }) => (
              <div
                key={modelId}
                className="flex items-center gap-2 rounded-md px-2 py-1.5 transition hover:bg-ink/5"
                title={modelId}
              >
                <Monogram provider={provider} />
                <span className="min-w-0 flex-1 truncate text-13 text-ink-soft">
                  {humanizeModelName(modelId)}
                </span>
                <span className="hidden shrink-0 font-mono text-2xs text-ink-faint sm:block">
                  {providerDisplayName(provider)}
                </span>
                <button
                  type="button"
                  aria-label={`Remove ${modelId}`}
                  onClick={() => onRemoveModel(modelId)}
                  className="shrink-0 rounded-full p-0.5 text-ink-faint transition hover:bg-ink/10 hover:text-ink"
                >
                  <svg
                    className="h-3 w-3"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.4"
                  >
                    <path strokeLinecap="round" d="M6 6l12 12M18 6L6 18" />
                  </svg>
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function TopBar({
  sidebarOpen,
  onToggleSidebar,
  selected,
  onRemoveModel,
  onClearModels,
  onOpenConnect,
  unconfiguredCount
}: TopBarProps) {
  // z-40 lifts the header's stacking context (backdrop-blur creates one)
  // above the relative content wrapper, so the selection popover — which
  // lives inside this header — paints over the sidebar and canvas.
  return (
    <header className="z-40 flex h-14 shrink-0 items-center gap-3 border-b border-edge bg-panel/60 px-4 backdrop-blur">
      <button
        type="button"
        onClick={onToggleSidebar}
        aria-label={sidebarOpen ? 'Hide model sidebar' : 'Show model sidebar'}
        className="rounded-md p-1.5 text-ink-mute transition hover:bg-ink/5 hover:text-ink"
      >
        <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
          <path strokeLinecap="round" d="M4 6h16M4 12h16M4 18h16" />
        </svg>
      </button>

      <h1 className="flex items-center gap-2 text-sm font-semibold tracking-tight">
        <span className="rounded-md bg-ink/10 px-1.5 py-0.5 font-mono text-xs text-ink-mute">Miaw Token</span>
        playground
      </h1>

      {/* No overflow container here: the selection popover is absolutely
          positioned inside this row and would be clipped by one. */}
      <div className="mx-2 hidden min-w-0 flex-1 items-center gap-1.5 md:flex">
        {selected.length > 3 ? (
          <SelectionPopover selected={selected} onRemoveModel={onRemoveModel} onClearModels={onClearModels} />
        ) : (
          <>
            {selected.map(({ modelId, provider }) => (
              <span
                key={modelId}
                title={modelId}
                className={`flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${providerBadgeClass(provider)}`}
              >
                <Monogram provider={provider} />
                {humanizeModelName(modelId)}
                <button
                  type="button"
                  aria-label={`Remove ${modelId}`}
                  onClick={() => onRemoveModel(modelId)}
                  className="-mr-1 ml-0.5 rounded-full p-0.5 opacity-70 transition hover:bg-ink/10 hover:opacity-100"
                >
                  <svg
                    className="h-3 w-3"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.4"
                  >
                    <path strokeLinecap="round" d="M6 6l12 12M18 6L6 18" />
                  </svg>
                </button>
              </span>
            ))}
          </>
        )}
        {selected.length === 0 && (
          <span className="text-xs text-ink-faint">No models selected — pick some in the sidebar.</span>
        )}
      </div>

      <button
        type="button"
        onClick={onOpenConnect}
        className={`shrink-0 rounded-md px-2.5 py-1.5 text-xs font-medium transition hover:bg-ink/5 ${
          unconfiguredCount > 0 ? 'text-amber-600 dark:text-amber-300' : 'text-ink-mute hover:text-ink'
        }`}
      >
        Connect providers{unconfiguredCount > 0 ? ` · ${unconfiguredCount}` : ''}
      </button>

      <ThemeToggle />

      <a
        href="/docs/"
        target="_blank"
        rel="noreferrer"
        className="shrink-0 rounded-md px-2.5 py-1.5 text-xs text-ink-mute transition hover:bg-ink/5 hover:text-ink"
      >
        Guides ↗
      </a>
    </header>
  );
}

const THEME_STORAGE = 'miaw.playground.theme';

function currentTheme(): 'dark' | 'light' {
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

/** Light/dark switch; index.html applies the saved theme before first paint. */
function ThemeToggle() {
  const [theme, setTheme] = useState<'dark' | 'light'>(() =>
    typeof document === 'undefined' ? 'dark' : currentTheme()
  );

  const toggle = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem(THEME_STORAGE, next);
    } catch {
      // Storage unavailable — theme still applies for this session.
    }
    setTheme(next);
  };

  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
      title={theme === 'dark' ? 'Light theme' : 'Dark theme'}
      className="shrink-0 rounded-md p-1.5 text-ink-mute transition hover:bg-ink/5 hover:text-ink"
    >
      {theme === 'dark' ? (
        <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
          <circle cx="12" cy="12" r="4.2" />
          <path
            strokeLinecap="round"
            d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.5 1.5M17.2 17.2l1.5 1.5M18.7 5.3l-1.5 1.5M6.8 17.2l-1.5 1.5"
          />
        </svg>
      ) : (
        <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M20.5 14.5A8.5 8.5 0 019.5 3.5a8.5 8.5 0 1011 11z"
          />
        </svg>
      )}
    </button>
  );
}
