import { useState } from 'react';
import type { ModelInfo, ProviderInfo } from '@miaw-token/ai';
import {
  providerBadgeClass,
  providerDisplayName,
  providerEnableVar,
  providerMethodLabel,
  providerTransport
} from '../ui/providers';

export interface ModelSidebarProps {
  providers: ProviderInfo[];
  selected: string[];
  onToggleModel: (modelId: string) => void;
  /** Selects exactly the given models (the "All" quick action). */
  onSelectModels: (modelIds: string[]) => void;
  onClear: () => void;
}

type TypeFilter = 'all' | 'api' | 'web';

function statusDotClass(provider: ProviderInfo): string {
  if (!provider.enabled) {
    return 'bg-zinc-600';
  }
  return provider.credentialConfigured ? 'bg-emerald-500' : 'bg-amber-500';
}

function statusHint(provider: ProviderInfo): string {
  if (!provider.enabled) {
    const enableVarName = providerEnableVar(provider.id);
    return enableVarName
      ? `Disabled in .env (${enableVarName}=false) — set it to true and restart the gateway`
      : 'Disabled by the gateway configuration';
  }
  if (!provider.credentialConfigured) {
    return 'Enabled — no credential configured yet';
  }
  return 'Ready';
}

function FilterChip({
  active,
  onClick,
  children
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-medium transition ${
        active
          ? 'border-zinc-400 bg-zinc-700/70 text-zinc-100'
          : 'border-zinc-800 bg-transparent text-zinc-500 hover:border-zinc-600 hover:text-zinc-300'
      }`}
    >
      {children}
    </button>
  );
}

/**
 * Model picker grouped by provider. Unconnected providers are hidden by
 * default (discovery lives in the Connect panel); filters narrow by transport
 * (real API vs web bridge) and by provider.
 */
export function ModelSidebar({
  providers,
  selected,
  onToggleModel,
  onSelectModels,
  onClear
}: ModelSidebarProps) {
  const [showUnconnected, setShowUnconnected] = useState(false);
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
  const [providerFilter, setProviderFilter] = useState<Set<string>>(new Set());

  const visibleProviders = providers.filter(
    (provider) =>
      (showUnconnected || provider.credentialConfigured) &&
      (typeFilter === 'all' || providerTransport(provider.id) === typeFilter) &&
      (providerFilter.size === 0 || providerFilter.has(provider.id))
  );
  const visibleModelIds = visibleProviders.flatMap((provider) =>
    provider.models.map((model) => model.id)
  );
  const connectedCount = providers.filter((provider) => provider.credentialConfigured).length;
  const hasWebProviders = providers.some((provider) => providerTransport(provider.id) === 'web');

  return (
    <aside className="flex w-72 shrink-0 flex-col border-r border-zinc-800 bg-zinc-900/40">
      <div className="flex items-center justify-between px-3 pb-2 pt-3">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">Models</h2>
        <div className="flex items-center gap-1 text-[11px]">
          <button
            type="button"
            onClick={() => onSelectModels(visibleModelIds)}
            disabled={visibleModelIds.length === 0}
            className="rounded px-1.5 py-0.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-40"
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

      <div className="space-y-1.5 border-b border-zinc-800/70 px-3 pb-2">
        <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-zinc-400">
          <input
            type="checkbox"
            checked={showUnconnected}
            onChange={() => setShowUnconnected((visible) => !visible)}
            className="h-3 w-3 accent-zinc-400"
          />
          Show unconnected ({providers.length - connectedCount})
        </label>
        <div className="flex flex-wrap gap-1">
          <FilterChip active={typeFilter === 'all'} onClick={() => setTypeFilter('all')}>
            All
          </FilterChip>
          <FilterChip active={typeFilter === 'api'} onClick={() => setTypeFilter('api')}>
            Real API
          </FilterChip>
          {hasWebProviders && (
            <FilterChip active={typeFilter === 'web'} onClick={() => setTypeFilter('web')}>
              Web
            </FilterChip>
          )}
        </div>
        {providers.length > 3 && (
          <div className="flex flex-wrap gap-1">
            {providers.map((provider) => {
              const active = providerFilter.has(provider.id);
              return (
                <button
                  key={provider.id}
                  type="button"
                  title={provider.displayName}
                  onClick={() =>
                    setProviderFilter((current) => {
                      const next = new Set(current);
                      if (active) {
                        next.delete(provider.id);
                      } else {
                        next.add(provider.id);
                      }
                      return next;
                    })
                  }
                  className={`rounded-full border px-2 py-0.5 text-[10px] transition ${providerBadgeClass(provider.id)} ${
                    active ? '' : 'opacity-40 hover:opacity-80'
                  }`}
                >
                  {providerDisplayName(provider.id)}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-2 py-3">
        {visibleProviders.map((provider) => (
          <section key={provider.id}>
            <div className="flex items-center gap-2 px-2 py-1" title={statusHint(provider)}>
              <span className={`h-2 w-2 shrink-0 rounded-full ${statusDotClass(provider)}`} />
              <h3 className="text-xs font-medium text-zinc-300">{provider.displayName}</h3>
              <span className="shrink-0 rounded border border-zinc-700/70 bg-zinc-800/60 px-1 py-px text-[9px] font-medium uppercase tracking-wide text-zinc-400">
                {providerMethodLabel(provider)}
              </span>
              <span className="ml-auto text-[10px] text-zinc-500">{provider.models.length}</span>
            </div>
            <div className="mt-0.5 space-y-0.5">
              {provider.models.map((model) => (
                <ModelRow
                  key={model.id}
                  model={model}
                  provider={provider}
                  checked={selected.includes(model.id)}
                  onToggle={() => onToggleModel(model.id)}
                />
              ))}
              {provider.enabled && provider.models.length === 0 && (
                <p className="px-2 py-1 text-[11px] text-zinc-500">No models registered.</p>
              )}
            </div>
          </section>
        ))}
        {visibleProviders.length === 0 && (
          <div className="space-y-2 px-2 py-4 text-center">
            <p className="text-xs text-zinc-500">
              {providers.length === 0
                ? 'No providers loaded yet. Start the gateway and reload.'
                : 'No providers match the filters.'}
            </p>
            {providers.length > 0 && !showUnconnected && (
              <button
                type="button"
                onClick={() => setShowUnconnected(true)}
                className="text-[11px] text-zinc-400 underline underline-offset-2 transition hover:text-zinc-200"
              >
                Show unconnected providers
              </button>
            )}
          </div>
        )}
      </div>

      <p className="border-t border-zinc-800 px-3 py-2 text-[10px] leading-relaxed text-zinc-500">
        <span className="mr-1 inline-block h-2 w-2 rounded-full bg-emerald-500 align-middle" /> credential
        ready
        <span className="mx-1 inline-block h-2 w-2 rounded-full bg-amber-500 align-middle" /> missing
        credential
        <span className="mx-1 inline-block h-2 w-2 rounded-full bg-zinc-600 align-middle" /> disabled
      </p>
    </aside>
  );
}

function ModelRow({
  model,
  provider,
  checked,
  onToggle
}: {
  model: ModelInfo;
  provider: ProviderInfo;
  checked: boolean;
  onToggle: () => void;
}) {
  const disabled = !provider.enabled;
  return (
    <label
      className={`flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 transition hover:bg-zinc-800/60 ${
        disabled ? 'cursor-not-allowed opacity-45 hover:bg-transparent' : ''
      }`}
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
        <span className="shrink-0 truncate font-mono text-[10px] text-zinc-500">
          {model.aliases[0]}
        </span>
      )}
    </label>
  );
}
