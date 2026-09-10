import type { ModelInfo, ProviderInfo } from '@miaw-token/ai';

export interface ModelSidebarProps {
  providers: ProviderInfo[];
  selected: string[];
  onToggleModel: (modelId: string) => void;
  onSelectAll: () => void;
  onClear: () => void;
}

function statusDotClass(provider: ProviderInfo): string {
  if (!provider.enabled) {
    return 'bg-zinc-600';
  }
  return provider.credentialConfigured ? 'bg-emerald-500' : 'bg-amber-500';
}

function statusHint(provider: ProviderInfo): string {
  if (!provider.enabled) {
    const enableVarName = enableVar(provider);
    return enableVarName
      ? `Disabled — set ${enableVarName}=true to enable`
      : 'Disabled by the gateway configuration';
  }
  if (!provider.credentialConfigured) {
    return 'Enabled — no credential configured yet';
  }
  return 'Ready';
}

function enableVar(provider: ProviderInfo): string {
  return provider.id === 'codex'
    ? 'ENABLE_CODEX_PROVIDER'
    : provider.id === 'openai-subscription'
      ? 'ENABLE_OPENAI_SUBSCRIPTION_PROVIDER'
      : provider.id === 'zai-subscription'
        ? 'ENABLE_ZAI_SUBSCRIPTION_PROVIDER'
        : provider.id === 'zai-web'
          ? 'ENABLE_ZAI_WEB_PROVIDER'
          : '';
}

function modelRow(model: ModelInfo, provider: ProviderInfo, checked: boolean, onToggle: () => void) {
  const disabled = !provider.enabled;
  return (
    <label
      key={model.id}
      className={`flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 transition hover:bg-zinc-800/60 ${disabled ? 'cursor-not-allowed opacity-45 hover:bg-transparent' : ''}`}
      title={disabled ? statusHint(provider) : undefined}
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={onToggle}
        className="h-3.5 w-3.5 accent-zinc-400"
      />
      <span className="min-w-0 flex-1 truncate font-mono text-xs text-zinc-200">{model.id}</span>
      {model.aliases.length > 0 && (
        <span className="shrink-0 truncate font-mono text-[10px] text-zinc-500">{model.aliases[0]}</span>
      )}
    </label>
  );
}

export function ModelSidebar({
  providers,
  selected,
  onToggleModel,
  onSelectAll,
  onClear
}: ModelSidebarProps) {
  const selectableCount = providers
    .filter((provider) => provider.enabled)
    .reduce((count, provider) => count + provider.models.length, 0);

  return (
    <aside className="flex w-72 shrink-0 flex-col border-r border-zinc-800 bg-zinc-900/40">
      <div className="flex items-center justify-between px-3 pb-2 pt-3">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">Models</h2>
        <div className="flex items-center gap-1 text-[11px]">
          <button
            type="button"
            onClick={onSelectAll}
            className="rounded px-1.5 py-0.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
          >
            All
          </button>
          <button
            type="button"
            onClick={onClear}
            className="rounded px-1.5 py-0.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
          >
            Clear
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-2 pb-4">
        {providers.map((provider) => (
          <section key={provider.id}>
            <div className="flex items-center gap-2 px-2 py-1" title={statusHint(provider)}>
              <span className={`h-2 w-2 shrink-0 rounded-full ${statusDotClass(provider)}`} />
              <h3 className="text-xs font-medium text-zinc-300">{provider.displayName}</h3>
              <span className="ml-auto text-[10px] text-zinc-500">{provider.models.length}</span>
            </div>
            <div className="mt-0.5 space-y-0.5">
              {provider.models.map((model) =>
                modelRow(model, provider, selected.includes(model.id), () => onToggleModel(model.id))
              )}
              {provider.enabled && provider.models.length === 0 && (
                <p className="px-2 py-1 text-[11px] text-zinc-500">No models registered.</p>
              )}
            </div>
          </section>
        ))}
        {providers.length === 0 && (
          <p className="px-2 py-4 text-xs text-zinc-500">
            No providers loaded yet. Start the gateway and reload.
          </p>
        )}
      </div>

      {selectableCount > 0 && (
        <p className="border-t border-zinc-800 px-3 py-2 text-[10px] leading-relaxed text-zinc-500">
          <span className="mr-1 inline-block h-2 w-2 rounded-full bg-emerald-500 align-middle" /> credential
          ready
          <span className="mx-1 inline-block h-2 w-2 rounded-full bg-amber-500 align-middle" /> missing
          credential
          <span className="mx-1 inline-block h-2 w-2 rounded-full bg-zinc-600 align-middle" /> disabled
        </p>
      )}
    </aside>
  );
}
