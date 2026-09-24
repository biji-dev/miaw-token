import { useEffect, useMemo, useState } from 'react';
import type { ModelInfo, ProviderInfo } from '@miaw-token/ai';
import { humanizeModelName } from '../ui/humanize';
import {
  providerAvatarClass,
  providerEnableVar,
  providerMethodLabel,
  providerMonogram,
  providerTransport
} from '../ui/providers';

export interface ModelSidebarProps {
  providers: ProviderInfo[];
  selected: string[];
  onToggleModel: (modelId: string) => void;
  /** Selects exactly the given models (the "All" quick action). */
  onSelectModels: (modelIds: string[]) => void;
  onClear: () => void;
  onOpenConnect: () => void;
}

type TypeFilter = 'all' | 'api' | 'web';
type KindFilter = 'all' | 'chat' | 'image';

const COLLAPSED_STORAGE = 'miaw.playground.collapsedProviders';
const FAVORITES_STORAGE = 'miaw.playground.favoriteModels';
/** Above this many connected providers, first-run starts collapsed per provider. */
const AUTO_COLLAPSE_THRESHOLD = 4;

/** Chat vs image generation — dynamic ids from upstream carry the same names. */
function modelKind(modelId: string): 'chat' | 'image' {
  return modelId.includes('image') ? 'image' : 'chat';
}

function readStringSet(key: string): Set<string> | null {
  try {
    const stored = JSON.parse(peekStored(key) ?? 'null');
    return Array.isArray(stored)
      ? new Set(stored.filter((id): id is string => typeof id === 'string'))
      : null;
  } catch {
    return null;
  }
}

/** localStorage is absent under SSR render tests. */
function peekStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStringSet(key: string, value: Set<string>): void {
  localStorage.setItem(key, JSON.stringify([...value]));
}

function statusDotClass(provider: ProviderInfo): string | undefined {
  if (!provider.enabled) {
    return 'bg-zinc-600';
  }
  return provider.credentialConfigured ? undefined : 'bg-amber-500';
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

/** True when the model's id, alias, or display name contains the query. */
function matchesQuery(model: ModelInfo, query: string): boolean {
  if (!query) {
    return true;
  }
  return (
    model.id.toLowerCase().includes(query) ||
    model.aliases.some((alias) => alias.toLowerCase().includes(query)) ||
    humanizeModelName(model.id).toLowerCase().includes(query)
  );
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
      className={`shrink-0 rounded-full border px-2 py-0.5 text-xs font-medium transition ${
        active
          ? 'border-zinc-400 bg-zinc-700/70 text-zinc-100'
          : 'border-edge bg-transparent text-ink-mute hover:border-edge-strong hover:text-ink-soft'
      }`}
    >
      {children}
    </button>
  );
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      className={`h-3 w-3 shrink-0 text-ink-faint transition-transform ${open ? '' : '-rotate-90'}`}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
    >
      <path strokeLinecap="round" strokeLinejoin="round" d="M6 9l6 6 6-6" />
    </svg>
  );
}

function StarIcon({ active }: { active: boolean }) {
  return (
    <svg
      className={`h-3.5 w-3.5 ${active ? 'text-amber-400' : 'text-ink-faint group-hover:text-ink-mute'}`}
      viewBox="0 0 24 24"
      fill={active ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth="1.8"
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M11.48 3.5a.56.56 0 011.04 0l2.13 5.11 5.52.44c.5.04.7.66.32.98l-4.2 3.6 1.28 5.38a.56.56 0 01-.84.6L12 16.7l-4.73 2.9a.56.56 0 01-.84-.6l1.28-5.38-4.2-3.6a.56.56 0 01.32-.98l5.52-.44 2.13-5.11z"
      />
    </svg>
  );
}

function MonogramAvatar({
  providerId,
  size = 'md'
}: {
  providerId: string;
  size?: 'sm' | 'md';
}) {
  const sizeClasses = size === 'sm' ? 'h-4 w-4 text-[8px]' : 'h-5 w-5 text-2xs';
  return (
    <span
      className={`flex shrink-0 select-none items-center justify-center rounded-[5px] font-semibold ring-1 ring-inset ${sizeClasses} ${providerAvatarClass(providerId)}`}
    >
      {providerMonogram(providerId)}
    </span>
  );
}

/**
 * Model picker grouped by provider. Search narrows across everything;
 * favorites pin frequently used models to the top; unconnected providers
 * live in a "Not connected" section with a Connect shortcut; sections
 * collapse (first run auto-collapses when many providers are connected);
 * filters narrow by transport (real API vs web bridge), by kind (chat vs
 * image), and by provider.
 */
export function ModelSidebar({
  providers,
  selected,
  onToggleModel,
  onSelectModels,
  onClear,
  onOpenConnect
}: ModelSidebarProps) {
  const [query, setQuery] = useState('');
  const trimmedQuery = query.trim().toLowerCase();
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  const [providerFilter, setProviderFilter] = useState<Set<string>>(new Set());
  const [collapsed, setCollapsed] = useState<Set<string>>(
    () => readStringSet(COLLAPSED_STORAGE) ?? new Set()
  );
  const storedCollapseExisted = useState(() => peekStored(COLLAPSED_STORAGE) !== null)[0];
  const [favorites, setFavorites] = useState<Set<string>>(
    () => readStringSet(FAVORITES_STORAGE) ?? new Set()
  );

  const connected = providers.filter((provider) => provider.credentialConfigured);
  const notConnected = providers.filter((provider) => !provider.credentialConfigured);
  const hasImageModels = providers.some((provider) =>
    provider.models.some((model) => modelKind(model.id) === 'image')
  );

  // First run with many connected providers: collapse everything the current
  // selection doesn't touch, so the sidebar opens scannable instead of a
  // hundred-row wall. Explicit stored state always wins.
  const [autoCollapseDone, setAutoCollapseDone] = useState(false);
  useEffect(() => {
    if (storedCollapseExisted || autoCollapseDone || connected.length <= AUTO_COLLAPSE_THRESHOLD) {
      return;
    }
    setAutoCollapseDone(true);
    setCollapsed(
      new Set(
        connected
          .filter((provider) => !provider.models.some((model) => selected.includes(model.id)))
          .map((provider) => provider.id)
      )
    );
  }, [storedCollapseExisted, autoCollapseDone, connected, selected]);

  const matchesFilters = (provider: ProviderInfo) =>
    (typeFilter === 'all' || providerTransport(provider.id) === typeFilter) &&
    (providerFilter.size === 0 || providerFilter.has(provider.id));

  const visibleModelIds = connected
    .filter(matchesFilters)
    .flatMap((provider) =>
      provider.models
        .filter((model) => kindFilter === 'all' || modelKind(model.id) === kindFilter)
        .filter((model) => matchesQuery(model, trimmedQuery))
        .map((model) => model.id)
    );

  const favoriteModels = useMemo(() => {
    const entries: { model: ModelInfo; providerId: string; enabled: boolean }[] = [];
    for (const provider of connected) {
      for (const model of provider.models) {
        if (favorites.has(model.id) && matchesQuery(model, trimmedQuery)) {
          entries.push({ model, providerId: provider.id, enabled: provider.enabled });
        }
      }
    }
    return entries;
  }, [connected, favorites, trimmedQuery]);

  const toggleCollapsed = (providerId: string) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(providerId)) {
        next.delete(providerId);
      } else {
        next.add(providerId);
      }
      localStorage.setItem(COLLAPSED_STORAGE, JSON.stringify([...next]));
      return next;
    });
  };

  const toggleFavorite = (modelId: string) => {
    setFavorites((current) => {
      const next = new Set(current);
      if (next.has(modelId)) {
        next.delete(modelId);
      } else {
        next.add(modelId);
      }
      writeStringSet(FAVORITES_STORAGE, next);
      return next;
    });
  };

  const visibleProviders = connected
    .filter(matchesFilters)
    .map((provider) => {
      const models = provider.models
        .filter((model) => kindFilter === 'all' || modelKind(model.id) === kindFilter)
        .filter((model) => matchesQuery(model, trimmedQuery));
      // While searching, matching sections open regardless of collapse state.
      const open = trimmedQuery !== '' || !collapsed.has(provider.id);
      return { provider, models, open };
    })
    // While searching, providers without matches drop out entirely.
    .filter(({ models }) => trimmedQuery === '' || models.length > 0);

  return (
    <aside className="flex w-80 shrink-0 flex-col border-r border-edge bg-panel/40 max-lg:absolute max-lg:inset-y-0 max-lg:left-0 max-lg:z-30 max-lg:bg-panel max-lg:shadow-2xl">
      <div className="flex items-center justify-between px-3 pb-2 pt-3">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-ink-mute">Models</h2>
        <div className="flex items-center gap-1 text-xs">
          <button
            type="button"
            onClick={() => onSelectModels(visibleModelIds)}
            disabled={visibleModelIds.length === 0}
            className="rounded px-1.5 py-0.5 text-ink-mute transition hover:bg-zinc-800 hover:text-ink disabled:opacity-40"
          >
            All
          </button>
          <button
            type="button"
            onClick={onClear}
            className="rounded px-1.5 py-0.5 text-ink-mute transition hover:bg-zinc-800 hover:text-ink"
          >
            Clear
          </button>
        </div>
      </div>

      <div className="px-3 pb-2">
        <div className="relative">
          <svg
            className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-faint"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          >
            <circle cx="11" cy="11" r="7" />
            <path strokeLinecap="round" d="M20 20l-3.5-3.5" />
          </svg>
          <input
            type="text"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search models…"
            aria-label="Search models"
            className="w-full rounded-md border border-edge bg-canvas py-1.5 pl-8 pr-2 text-xs text-ink placeholder:text-ink-faint focus:border-edge-strong"
          />
        </div>
      </div>

      <div className="space-y-1.5 border-b border-edge/70 px-3 pb-2">
        <div className="flex flex-wrap gap-1">
          <FilterChip active={kindFilter === 'all'} onClick={() => setKindFilter('all')}>
            All
          </FilterChip>
          <FilterChip active={kindFilter === 'chat'} onClick={() => setKindFilter('chat')}>
            Chat
          </FilterChip>
          {hasImageModels && (
            <FilterChip active={kindFilter === 'image'} onClick={() => setKindFilter('image')}>
              Image
            </FilterChip>
          )}
          <span className="mx-0.5 w-px self-stretch bg-edge" />
          <FilterChip active={typeFilter === 'all'} onClick={() => setTypeFilter('all')}>
            API+Web
          </FilterChip>
          <FilterChip active={typeFilter === 'api'} onClick={() => setTypeFilter('api')}>
            Real API
          </FilterChip>
          <FilterChip active={typeFilter === 'web'} onClick={() => setTypeFilter('web')}>
            Web
          </FilterChip>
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
                  className={`rounded-full border px-2 py-0.5 text-xs transition ${providerAvatarClass(provider.id)} ${
                    active ? 'ring-1 ring-inset' : 'opacity-40 hover:opacity-80'
                  }`}
                >
                  {providerMonogram(provider.id)}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-2 py-3">
        {favoriteModels.length > 0 && (
          <section>
            <div className="flex items-center gap-2 px-2 py-1">
              <StarIcon active />
              <h3 className="text-xs font-medium text-ink-mute">Favorites</h3>
              <span className="ml-auto text-2xs tabular-nums text-ink-faint">
                {favoriteModels.length}
              </span>
            </div>
            <div className="mt-0.5 space-y-0.5">
              {favoriteModels.map(({ model, providerId, enabled }) => (
                <ModelRow
                  key={model.id}
                  model={model}
                  providerId={providerId}
                  checked={selected.includes(model.id)}
                  disabled={!enabled}
                  favorite
                  onToggle={() => onToggleModel(model.id)}
                  onToggleFavorite={() => toggleFavorite(model.id)}
                />
              ))}
            </div>
          </section>
        )}

        {visibleProviders.map(({ provider, models, open }) => {
          const dot = statusDotClass(provider);
          return (
            <section key={provider.id}>
              <div
                className="flex cursor-pointer select-none items-center gap-2 px-2 py-1"
                title={statusHint(provider)}
                onClick={() => toggleCollapsed(provider.id)}
              >
                <Chevron open={open} />
                <MonogramAvatar providerId={provider.id} />
                <h3 className="truncate text-13 font-medium text-ink-soft">
                  {provider.displayName}
                </h3>
                {dot && <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dot}`} />}
                <span className="ml-auto shrink-0 text-2xs uppercase tracking-wide text-ink-faint">
                  {providerMethodLabel(provider)}
                </span>
                <span className="shrink-0 text-2xs tabular-nums text-ink-faint">
                  {models.length}
                </span>
              </div>
              {open && (
                <div className="mt-0.5 space-y-0.5">
                  {models
                    .filter((model) => !favorites.has(model.id))
                    .map((model) => (
                      <ModelRow
                        key={model.id}
                        model={model}
                        providerId={provider.id}
                        checked={selected.includes(model.id)}
                        disabled={!provider.enabled}
                        favorite={false}
                        onToggle={() => onToggleModel(model.id)}
                        onToggleFavorite={() => toggleFavorite(model.id)}
                      />
                    ))}
                  {provider.enabled && models.length === 0 && (
                    <p className="px-2 py-1 text-xs text-ink-faint">No models match the filter.</p>
                  )}
                </div>
              )}
            </section>
          );
        })}

        {visibleModelIds.length === 0 && favoriteModels.length === 0 && (
          <p className="px-2 py-4 text-center text-xs text-ink-faint">
            {providers.length === 0
              ? 'No providers loaded yet. Start the gateway and reload.'
              : trimmedQuery !== ''
                ? `No models match “${query.trim()}”.`
                : 'No connected providers match the filters.'}
          </p>
        )}

        {notConnected.length > 0 && (
          <NotConnectedSection
            providers={notConnected}
            collapsed={collapsed.has('__not_connected__')}
            onToggle={() => toggleCollapsed('__not_connected__')}
            onOpenConnect={onOpenConnect}
          />
        )}
      </div>
    </aside>
  );
}

function NotConnectedSection({
  providers,
  collapsed,
  onToggle,
  onOpenConnect
}: {
  providers: ProviderInfo[];
  collapsed: boolean;
  onToggle: () => void;
  onOpenConnect: () => void;
}) {
  return (
    <section className="rounded-lg border border-dashed border-edge pb-1">
      <div
        className="flex cursor-pointer select-none items-center gap-2 px-2 py-1.5"
        onClick={onToggle}
      >
        <Chevron open={!collapsed} />
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" />
        <h3 className="text-xs font-medium text-ink-mute">Not connected</h3>
        <span className="ml-auto text-2xs tabular-nums text-ink-faint">{providers.length}</span>
      </div>
      {!collapsed && (
        <div className="space-y-1 px-2 pt-0.5">
          {providers.map((provider) => (
            <div key={provider.id} className="flex items-center gap-2 py-1">
              <MonogramAvatar providerId={provider.id} size="sm" />
              <span className="min-w-0 flex-1 truncate text-xs text-ink-mute">
                {provider.displayName}
              </span>
              <span className="shrink-0 text-2xs uppercase tracking-wide text-ink-faint">
                {providerMethodLabel(provider)}
              </span>
              <button
                type="button"
                onClick={onOpenConnect}
                className="shrink-0 rounded border border-edge-strong px-1.5 py-0.5 text-xs text-ink-soft transition hover:border-ink-mute hover:text-ink"
              >
                Connect →
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function ModelRow({
  model,
  providerId,
  checked,
  disabled,
  favorite,
  onToggle,
  onToggleFavorite
}: {
  model: ModelInfo;
  providerId: string;
  checked: boolean;
  disabled: boolean;
  favorite: boolean;
  onToggle: () => void;
  onToggleFavorite: () => void;
}) {
  const alias = model.aliases[0];
  const title = alias ? `${model.id} · alias: ${alias}` : model.id;
  return (
    <div
      className={`group flex items-center gap-1 rounded-md px-2 py-1.5 transition hover:bg-white/5 ${
        disabled ? 'cursor-not-allowed opacity-45 hover:bg-transparent' : ''
      }`}
      title={disabled ? undefined : title}
    >
      {favorite && <MonogramAvatar providerId={providerId} size="sm" />}
      <label
        className={`flex min-w-0 flex-1 cursor-pointer items-center gap-2 ${
          disabled ? 'cursor-not-allowed' : ''
        }`}
      >
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled}
          onChange={onToggle}
          className="h-3.5 w-3.5 accent-zinc-400"
        />
        <span className="min-w-0 flex-1 truncate text-13 text-ink-soft">
          {humanizeModelName(model.id)}
        </span>
        {alias && (
          <span className="hidden shrink-0 font-mono text-2xs text-ink-faint group-hover:inline">
            {alias}
          </span>
        )}
      </label>
      <button
        type="button"
        aria-label={favorite ? `Remove ${model.id} from favorites` : `Add ${model.id} to favorites`}
        onClick={onToggleFavorite}
        className={`shrink-0 rounded p-0.5 transition ${
          favorite ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
        } hover:bg-white/10`}
      >
        <StarIcon active={favorite} />
      </button>
    </div>
  );
}
