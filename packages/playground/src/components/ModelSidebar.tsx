import { useEffect, useMemo, useRef, useState } from 'react';
import type { ModelInfo, ProviderInfo } from '@miaw-token/ai';
import { humanizeModelName, modelFamily } from '../ui/humanize';
import { CompanyIcon } from '../ui/brand-icons';
import {
  providerAvatarClass,
  providerBilling,
  providerCompany,
  providerEnableVar,
  providerMethodLabel,
  providerMonogram,
  providerTransport,
  type Company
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

type KindFilter = 'chat' | 'image';
type TypeFilter = 'api' | 'web';
type BillingFilter = 'subs' | 'metered';

const COLLAPSED_STORAGE = 'miaw.playground.collapsedProviders';
const FAVORITES_STORAGE = 'miaw.playground.favoriteModels';
/** Above this many connected model-provider companies, first-run starts collapsed. */
const AUTO_COLLAPSE_THRESHOLD = 4;

/** Chat vs image generation — dynamic ids from upstream carry the same names. */
function modelKind(modelId: string): 'chat' | 'image' {
  return modelId.includes('image') ? 'image' : 'chat';
}

/**
 * Collapse-state key for a platform. Namespaced because single-platform
 * companies share their platform's id (openai/openai, anthropic/anthropic) —
 * an unnamespaced key would fold the company whenever its first platform
 * folds.
 */
function platformKey(providerId: string): string {
  return `platform:${providerId}`;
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

function companyDotClass(platforms: ProviderInfo[]): string | undefined {
  const dots = platforms.map(statusDotClass);
  if (dots.every((dot) => dot === 'bg-zinc-600')) {
    return 'bg-zinc-600';
  }
  return dots.some((dot) => dot !== undefined) ? 'bg-amber-500' : undefined;
}

/** True when the model (or its platform/company) contains the query. */
function matchesQuery(model: ModelInfo, provider: ProviderInfo, query: string): boolean {
  if (!query) {
    return true;
  }
  if (provider.displayName.toLowerCase().includes(query)) {
    return true;
  }
  if (providerCompany(provider.id).displayName.toLowerCase().includes(query)) {
    return true;
  }
  if (modelFamily(model.id).toLowerCase().includes(query)) {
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
  title,
  ariaLabel,
  children
}: {
  active: boolean;
  onClick: () => void;
  title?: string;
  ariaLabel?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-label={ariaLabel}
      className={`shrink-0 rounded-full border px-2 py-0.5 text-xs font-medium transition ${
        active
          ? 'border-ink-mute bg-ink/15 text-ink'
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
 * Model picker grouped by MODEL PROVIDER company (OpenAI, Claude, Z.AI, …);
 * platforms (API, web bridge, CLI) are nested collapsible children with the
 * auth·billing label, and models nest under their platform — guide lines
 * keep every level aligned with its parent. Search narrows across
 * everything; favorites pin frequently used models; filters narrow by model
 * provider, transport (real API vs web bridge), billing (subscription vs
 * metered/PAYG), and kind (chat vs image); unconnected providers live in a
 * "Not connected" section; company and platform sections both collapse
 * (first run auto-collapses companies the selection doesn't touch).
 */
/**
 * Inclusive multi-select filters: every chip toggles independently, a
 * selected chip means "show these", and an empty selection shows everything.
 * Dimensions (kind, transport, billing) combine with AND.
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
  const [familyFilter, setFamilyFilter] = useState<string | null>(null);
  const [familyPickerOpen, setFamilyPickerOpen] = useState(false);
  const [familyQuery, setFamilyQuery] = useState('');
  const familyPickerRef = useRef<HTMLDivElement>(null);
  const [kindFilter, setKindFilter] = useState<Set<KindFilter>>(new Set());
  const [typeFilter, setTypeFilter] = useState<Set<TypeFilter>>(new Set());
  const [billingFilter, setBillingFilter] = useState<Set<BillingFilter>>(new Set());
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

  // Connected platforms grouped under their model-provider company, in
  // registry order. Companies are the stable axis — platforms multiply.
  const companies = useMemo(() => {
    const map = new Map<string, { company: Company; platforms: ProviderInfo[] }>();
    for (const provider of connected) {
      const company = providerCompany(provider.id);
      const entry = map.get(company.id);
      if (entry) {
        entry.platforms.push(provider);
      } else {
        map.set(company.id, { company, platforms: [provider] });
      }
    }
    return [...map.values()];
  }, [connected]);

  useEffect(() => {
    if (!familyPickerOpen) {
      return;
    }
    const onPointerDown = (event: PointerEvent) => {
      if (familyPickerRef.current && !familyPickerRef.current.contains(event.target as Node)) {
        setFamilyPickerOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setFamilyPickerOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [familyPickerOpen]);

  // First run with several connected companies: collapse the ones the current
  // selection doesn't touch, so the sidebar opens scannable. Explicit stored
  // state always wins.
  const [autoCollapseDone, setAutoCollapseDone] = useState(false);
  useEffect(() => {
    if (storedCollapseExisted || autoCollapseDone || companies.length <= AUTO_COLLAPSE_THRESHOLD) {
      return;
    }
    setAutoCollapseDone(true);
    setCollapsed(
      new Set(
        companies
          .filter(
            ({ platforms }) =>
              !platforms.some((provider) =>
                provider.models.some((model) => selected.includes(model.id))
              )
          )
          .map(({ company }) => company.id)
      )
    );
  }, [storedCollapseExisted, autoCollapseDone, companies, selected]);

  const toggleFilterValue = <T,>(
    set: Set<T>,
    value: T,
    replace: (next: Set<T>) => void
  ): void => {
    const next = new Set(set);
    if (next.has(value)) {
      next.delete(value);
    } else {
      next.add(value);
    }
    replace(next);
  };

  const matchesFilters = (provider: ProviderInfo) =>
    (typeFilter.size === 0 || typeFilter.has(providerTransport(provider.id))) &&
    (billingFilter.size === 0 || billingFilter.has(providerBilling(provider.id)));

  const matchesKind = (model: ModelInfo) =>
    kindFilter.size === 0 || kindFilter.has(modelKind(model.id));

  const matchesFamily = (model: ModelInfo) =>
    familyFilter === null || modelFamily(model.id) === familyFilter;

  const visibleModelsFor = (provider: ProviderInfo) =>
    provider.models.filter(
      (model) =>
        matchesKind(model) && matchesFamily(model) && matchesQuery(model, provider, trimmedQuery)
    );

  // Unique model families across all connected platforms, alphabetically,
  // with per-family model counts for the picker.
  const families = useMemo(() => {
    const map = new Map<string, number>();
    for (const provider of connected) {
      for (const model of provider.models) {
        const family = modelFamily(model.id);
        map.set(family, (map.get(family) ?? 0) + 1);
      }
    }
    return [...map.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  }, [connected]);

  const visibleModelIds = connected
    .filter(matchesFilters)
    .flatMap((provider) => visibleModelsFor(provider).map((model) => model.id));

  const favoriteModels = useMemo(() => {
    const entries: { model: ModelInfo; providerId: string; enabled: boolean }[] = [];
    for (const provider of connected) {
      for (const model of provider.models) {
        if (favorites.has(model.id) && matchesQuery(model, provider, trimmedQuery)) {
          entries.push({ model, providerId: provider.id, enabled: provider.enabled });
        }
      }
    }
    return entries;
  }, [connected, favorites, trimmedQuery]);

  const toggleCollapsed = (companyId: string) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(companyId)) {
        next.delete(companyId);
      } else {
        next.add(companyId);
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

  // Company sections: platforms filtered by transport/billing, models by
  // kind/search. Platforms and companies without matching models drop out
  // entirely — an empty parent is never shown.
  const visibleCompanies = companies
    .map(({ company, platforms }) => {
      const visible = platforms
        .filter(matchesFilters)
        .map((provider) => ({ provider, models: visibleModelsFor(provider) }))
        .filter(({ models }) => models.length > 0);
      return { company, platforms, visible };
    })
    .filter(({ visible }) => visible.length > 0);

  // Search and family filtering force sections open so matches always surface.
  const forceOpen = trimmedQuery !== '' || familyFilter !== null;

  // Search mode: group matching models by their provider-independent display
  // name, so the same model served by several platforms appears once — each
  // platform instance is listed underneath, individually selectable.
  const searchGroups = useMemo(() => {
    if (trimmedQuery === '') {
      return [];
    }
    const groups = new Map<string, { name: string; entries: { model: ModelInfo; provider: ProviderInfo }[] }>();
    for (const provider of connected.filter(matchesFilters)) {
      for (const model of provider.models) {
        if (!matchesKind(model) || !matchesFamily(model) || !matchesQuery(model, provider, trimmedQuery)) {
          continue;
        }
        const name = humanizeModelName(model.id);
        const group = groups.get(name);
        if (group) {
          group.entries.push({ model, provider });
        } else {
          groups.set(name, { name, entries: [{ model, provider }] });
        }
      }
    }
    return [...groups.values()].sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { numeric: true })
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected, trimmedQuery, kindFilter, typeFilter, billingFilter]);

  return (
    <aside className="flex w-84 shrink-0 flex-col border-r border-edge bg-panel/40 max-lg:absolute max-lg:inset-y-0 max-lg:left-0 max-lg:z-30 max-lg:bg-panel max-lg:shadow-2xl">
      {/* h-14 keeps this row level with the top header to its right. */}
      <div className="flex h-14 shrink-0 items-center justify-between border-b border-edge px-3">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-ink-mute">Models</h2>
        <div className="flex items-center gap-1 text-xs">
          <button
            type="button"
            title="Collapse all"
            aria-label="Collapse all providers and platforms"
            onClick={() => {
              const all = new Set<string>(['__not_connected__']);
              for (const { company, platforms } of companies) {
                all.add(company.id);
                for (const platform of platforms) {
                  all.add(platformKey(platform.id));
                }
              }
              setCollapsed(all);
              writeStringSet(COLLAPSED_STORAGE, all);
            }}
            className="rounded p-1 text-ink-faint transition hover:bg-ink/5 hover:text-ink"
          >
            <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 4.5 12 10l6-5.5M6 19.5 12 14l6 5.5" />
            </svg>
          </button>
          <button
            type="button"
            title="Expand all"
            aria-label="Expand all providers and platforms"
            onClick={() => {
              setCollapsed(new Set());
              writeStringSet(COLLAPSED_STORAGE, new Set());
            }}
            className="rounded p-1 text-ink-faint transition hover:bg-ink/5 hover:text-ink"
          >
            <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 9.5 12 4l6 5.5M6 14.5 12 20l6-5.5" />
            </svg>
          </button>
          <span className="mx-0.5 h-4 w-px bg-edge" />
          <button
            type="button"
            onClick={() => onSelectModels(visibleModelIds)}
            disabled={visibleModelIds.length === 0}
            className="rounded px-1.5 py-0.5 text-ink-mute transition hover:bg-ink/5 hover:text-ink disabled:opacity-40"
          >
            All
          </button>
          <button
            type="button"
            onClick={onClear}
            className="rounded px-1.5 py-0.5 text-ink-mute transition hover:bg-ink/5 hover:text-ink"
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

      <div className="px-3 pb-2">
        <div className="relative" ref={familyPickerRef}>
          <button
            type="button"
            onClick={() => setFamilyPickerOpen((open) => !open)}
            aria-expanded={familyPickerOpen}
            aria-label="Filter by model family"
            className={`flex w-full items-center gap-1.5 rounded-md border bg-canvas px-2.5 py-1.5 text-left text-xs transition hover:border-edge-strong ${
              familyFilter ? 'border-edge-strong text-ink' : 'border-edge text-ink-mute'
            }`}
          >
            <svg className="h-3.5 w-3.5 shrink-0 text-ink-faint" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 3 3 8l9 5 9-5-9-5zM3 13l9 5 9-5M3 17.5l9 5 9-5" />
            </svg>
            <span className={`min-w-0 flex-1 truncate ${familyFilter ? 'text-ink' : ''}`}>
              {familyFilter ?? 'All model families'}
            </span>
            <Chevron open={familyPickerOpen} />
          </button>

          {familyPickerOpen && (
            <div className="absolute left-0 right-0 top-full z-40 mt-1 overflow-hidden rounded-lg border border-edge bg-panel shadow-2xl">
              <input
                type="text"
                value={familyQuery}
                onChange={(event) => setFamilyQuery(event.target.value)}
                placeholder="Filter families…"
                aria-label="Filter families"
                className="w-full border-b border-edge bg-transparent px-3 py-2 text-xs text-ink placeholder:text-ink-faint"
              />
              <div className="max-h-60 overflow-y-auto p-1">
                <button
                  type="button"
                  onClick={() => {
                    setFamilyFilter(null);
                    setFamilyPickerOpen(false);
                  }}
                  className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-13 transition hover:bg-ink/5 ${
                    familyFilter === null ? 'text-ink' : 'text-ink-mute'
                  }`}
                >
                  All families
                  <span className="text-2xs tabular-nums text-ink-faint">
                    {connected.reduce((total, provider) => total + provider.models.length, 0)}
                  </span>
                </button>
                {families
                  .filter((family) => family.name.toLowerCase().includes(familyQuery.trim().toLowerCase()))
                  .map((family) => (
                    <button
                      key={family.name}
                      type="button"
                      onClick={() => {
                        setFamilyFilter(family.name);
                        setFamilyPickerOpen(false);
                      }}
                      className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-13 transition hover:bg-ink/5 ${
                        familyFilter === family.name ? 'bg-ink/10 text-ink' : 'text-ink-soft'
                      }`}
                    >
                      <span className="min-w-0 truncate">{family.name}</span>
                      <span className="ml-2 shrink-0 text-2xs tabular-nums text-ink-faint">
                        {family.count}
                      </span>
                    </button>
                  ))}
                {families.filter((family) => family.name.toLowerCase().includes(familyQuery.trim().toLowerCase())).length === 0 && (
                  <p className="px-2 py-3 text-center text-xs text-ink-faint">No families match.</p>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="space-y-1.5 border-b border-edge/70 px-3 pb-2">
        <div className="flex flex-wrap items-center gap-1" title="Selected chips show their models; none selected shows everything">
          <FilterChip
            active={kindFilter.has('chat')}
            onClick={() => toggleFilterValue(kindFilter, 'chat', setKindFilter)}
            title="Show chat models"
            ariaLabel="Show chat models"
          >
            <svg className="h-3 w-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
            </svg>
          </FilterChip>
          {hasImageModels && (
            <FilterChip
              active={kindFilter.has('image')}
              onClick={() => toggleFilterValue(kindFilter, 'image', setKindFilter)}
              title="Show image models"
              ariaLabel="Show image models"
            >
              <svg className="h-3 w-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <rect x="3" y="3" width="18" height="18" rx="2" />
                <circle cx="8.5" cy="8.5" r="1.5" />
                <path strokeLinecap="round" strokeLinejoin="round" d="M21 15l-5-5L5 21" />
              </svg>
            </FilterChip>
          )}
          <span className="mx-0.5 w-px self-stretch bg-edge" />
          <FilterChip
            active={typeFilter.has('api')}
            onClick={() => toggleFilterValue(typeFilter, 'api', setTypeFilter)}
            title="Show real-API platforms"
          >
            API
          </FilterChip>
          <FilterChip
            active={typeFilter.has('web')}
            onClick={() => toggleFilterValue(typeFilter, 'web', setTypeFilter)}
            title="Show web-bridge platforms"
          >
            Web
          </FilterChip>
          <span className="mx-0.5 w-px self-stretch bg-edge" />
          <FilterChip
            active={billingFilter.has('subs')}
            onClick={() => toggleFilterValue(billingFilter, 'subs', setBillingFilter)}
            title="Show subscription / plan platforms"
          >
            Subs
          </FilterChip>
          <FilterChip
            active={billingFilter.has('metered')}
            onClick={() => toggleFilterValue(billingFilter, 'metered', setBillingFilter)}
            title="Show metered / pay-as-you-go platforms"
          >
            Metered
          </FilterChip>
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-2 py-3">
        {trimmedQuery !== '' &&
          (searchGroups.length === 0 ? (
            <p className="px-2 py-4 text-center text-xs text-ink-faint">
              No models match “{query.trim()}”.
            </p>
          ) : (
            <>
              <p className="px-2 pt-1 text-2xs uppercase tracking-wide text-ink-faint">
                {searchGroups.length} unique model{searchGroups.length === 1 ? '' : 's'} — pick a platform under each
              </p>
              {searchGroups.map((group) => (
                <section
                  key={group.name}
                  className="rounded-lg border border-edge/60 bg-canvas/40 p-1.5"
                >
                  <div className="px-1 py-0.5 text-13 font-medium text-ink">{group.name}</div>
                  <div className="space-y-0.5">
                    {group.entries.map(({ model, provider }) => (
                      <SearchModelRow
                        key={model.id}
                        model={model}
                        provider={provider}
                        checked={selected.includes(model.id)}
                        favorite={favorites.has(model.id)}
                        onToggle={() => onToggleModel(model.id)}
                        onToggleFavorite={() => toggleFavorite(model.id)}
                      />
                    ))}
                  </div>
                </section>
              ))}
            </>
          ))}

        {trimmedQuery === '' && favoriteModels.length > 0 && (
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
                  showProviderIcon
                  onToggle={() => onToggleModel(model.id)}
                  onToggleFavorite={() => toggleFavorite(model.id)}
                />
              ))}
            </div>
          </section>
        )}

        {trimmedQuery === '' && visibleCompanies.map(({ company, platforms, visible }) => {
          const open = forceOpen || !collapsed.has(company.id);
          const dot = companyDotClass(platforms);
          const modelCount = visible.reduce((total, { models }) => total + models.length, 0);
          return (
            <section key={company.id}>
              <div
                className="flex cursor-pointer select-none items-center gap-2 px-2 py-1"
                title={platforms
                  .map((provider) => `${provider.displayName}: ${statusHint(provider)}`)
                  .join('\n')}
                onClick={() => toggleCollapsed(company.id)}
              >
                <Chevron open={open} />
                <CompanyIcon company={company.id} className="h-4 w-4 shrink-0 text-ink-soft" />
                <h3 className="truncate text-13 font-medium text-ink-soft">
                  {company.displayName}
                </h3>
                {dot && <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dot}`} />}
                <span className="ml-auto shrink-0 text-2xs tabular-nums text-ink-faint">
                  {modelCount}
                </span>
              </div>
              {open && (
                <div className="ml-4 mt-0.5 space-y-1 border-l border-edge/70 pl-1.5">
                  {visible.map(({ provider, models }) => {
                    const platformDot = statusDotClass(provider);
                    // While searching, platforms open regardless of stored state.
                    const platformOpen =
                      forceOpen || !collapsed.has(platformKey(provider.id));
                    // Favorited models stay in the tree with a pinned star —
                    // the Favorites section is a shortcut, not a move.
                    return (
                      <div key={provider.id}>
                        <div
                          className="flex cursor-pointer select-none items-center gap-1.5 rounded px-1.5 py-1 transition hover:bg-ink/5"
                          title={statusHint(provider)}
                          onClick={() => toggleCollapsed(platformKey(provider.id))}
                        >
                          <Chevron open={platformOpen} />
                          <span className="truncate text-xs font-medium text-ink-mute">
                            {provider.displayName}
                          </span>
                          {platformDot && (
                            <span
                              className={`h-1.5 w-1.5 shrink-0 rounded-full ${platformDot}`}
                            />
                          )}
                          <span className="ml-auto shrink-0 text-2xs uppercase tracking-wide text-ink-faint">
                            {providerMethodLabel(provider)}
                          </span>
                          <span className="shrink-0 text-2xs tabular-nums text-ink-faint">
                            {models.length}
                          </span>
                        </div>
                        {platformOpen && (
                          <div className="ml-4 space-y-0.5 border-l border-edge/60 pl-1">
                            {models.map((model) => (
                              <ModelRow
                                key={model.id}
                                model={model}
                                providerId={provider.id}
                                checked={selected.includes(model.id)}
                                disabled={!provider.enabled}
                                favorite={favorites.has(model.id)}
                                onToggle={() => onToggleModel(model.id)}
                                onToggleFavorite={() => toggleFavorite(model.id)}
                              />
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          );
        })}

        {trimmedQuery === '' && visibleModelIds.length === 0 && favoriteModels.length === 0 && (
          <p className="px-2 py-4 text-center text-xs text-ink-faint">
            {providers.length === 0
              ? 'No providers loaded yet. Start the gateway and reload.'
              : 'No connected providers match the filters.'}
          </p>
        )}

        {trimmedQuery === '' && notConnected.length > 0 && (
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

/** One platform instance of a unique model inside search results. */
function SearchModelRow({
  model,
  provider,
  checked,
  favorite,
  onToggle,
  onToggleFavorite
}: {
  model: ModelInfo;
  provider: ProviderInfo;
  checked: boolean;
  favorite: boolean;
  onToggle: () => void;
  onToggleFavorite: () => void;
}) {
  const alias = model.aliases[0];
  const title = alias ? `${model.id} · alias: ${alias}` : model.id;
  return (
    <div
      className="group flex items-center gap-2 rounded-md px-1.5 py-1 transition hover:bg-ink/5"
      title={title}
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={!provider.enabled}
        onChange={onToggle}
        className="h-3.5 w-3.5 accent-ink-mute"
      />
      <MonogramAvatar providerId={provider.id} size="sm" />
      <span className="min-w-0 flex-1 truncate text-xs text-ink-soft">
        {provider.displayName}
      </span>
      <span className="hidden shrink-0 text-2xs uppercase tracking-wide text-ink-faint group-hover:inline">
        {providerMethodLabel(provider)}
      </span>
      <button
        type="button"
        aria-label={favorite ? `Remove ${model.id} from favorites` : `Add ${model.id} to favorites`}
        onClick={onToggleFavorite}
        className={`shrink-0 rounded p-0.5 transition ${
          favorite ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
        } hover:bg-ink/10`}
      >
        <StarIcon active={favorite} />
      </button>
    </div>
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
  showProviderIcon,
  onToggle,
  onToggleFavorite
}: {
  model: ModelInfo;
  providerId: string;
  checked: boolean;
  disabled: boolean;
  favorite: boolean;
  /** Favorites rows need the provider logo; tree rows sit under it already. */
  showProviderIcon?: boolean;
  onToggle: () => void;
  onToggleFavorite: () => void;
}) {
  const alias = model.aliases[0];
  const title = alias ? `${model.id} · alias: ${alias}` : model.id;
  return (
    <div
      className={`group flex items-center gap-1 rounded-md px-2 py-1.5 transition hover:bg-ink/5 ${
        disabled ? 'cursor-not-allowed opacity-45 hover:bg-transparent' : ''
      }`}
      title={disabled ? undefined : title}
    >
      {showProviderIcon && (
        <CompanyIcon
          company={providerCompany(providerId).id}
          className="h-4 w-4 shrink-0 text-ink-soft"
        />
      )}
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
          className="h-3.5 w-3.5 accent-ink-mute"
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
        } hover:bg-ink/10`}
      >
        <StarIcon active={favorite} />
      </button>
    </div>
  );
}
