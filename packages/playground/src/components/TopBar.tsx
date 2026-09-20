import { providerBadgeClass, providerDisplayName } from '../ui/providers';

export interface TopBarProps {
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  selected: { modelId: string; provider: string }[];
  onRemoveModel: (modelId: string) => void;
  onOpenConnect: () => void;
  unconfiguredCount: number;
}

export function TopBar({
  sidebarOpen,
  onToggleSidebar,
  selected,
  onRemoveModel,
  onOpenConnect,
  unconfiguredCount
}: TopBarProps) {
  return (
    <header className="flex h-14 shrink-0 items-center gap-3 border-b border-zinc-800 bg-zinc-900/60 px-4 backdrop-blur">
      <button
        type="button"
        onClick={onToggleSidebar}
        aria-label={sidebarOpen ? 'Hide model sidebar' : 'Show model sidebar'}
        className="rounded-md p-1.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
      >
        <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
          <path strokeLinecap="round" d="M4 6h16M4 12h16M4 18h16" />
        </svg>
      </button>

      <h1 className="flex items-center gap-2 text-sm font-semibold tracking-tight">
        <span className="rounded-md bg-zinc-800 px-1.5 py-0.5 font-mono text-xs text-zinc-400">miaw</span>
        playground
      </h1>

      <div className="mx-2 hidden min-w-0 flex-1 items-center gap-1.5 overflow-x-auto md:flex">
        {selected.map(({ modelId, provider }) => (
          <span
            key={modelId}
            className={`flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${providerBadgeClass(provider)}`}
          >
            {providerDisplayName(provider)}
            <span className="font-mono opacity-80">{modelId}</span>
            <button
              type="button"
              aria-label={`Remove ${modelId}`}
              onClick={() => onRemoveModel(modelId)}
              className="ml-0.5 rounded-full opacity-60 transition hover:opacity-100"
            >
              <svg className="h-3 w-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4">
                <path strokeLinecap="round" d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          </span>
        ))}
        {selected.length === 0 && (
          <span className="text-xs text-zinc-500">No models selected — pick some in the sidebar.</span>
        )}
      </div>

      <button
        type="button"
        onClick={onOpenConnect}
        className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition hover:bg-zinc-800 ${
          unconfiguredCount > 0 ? 'text-amber-300' : 'text-zinc-400 hover:text-zinc-100'
        }`}
      >
        Connect providers{unconfiguredCount > 0 ? ` · ${unconfiguredCount}` : ''}
      </button>

      <a
        href="/docs/"
        target="_blank"
        rel="noreferrer"
        className="rounded-md px-2.5 py-1.5 text-xs text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
      >
        Guides ↗
      </a>
    </header>
  );
}
