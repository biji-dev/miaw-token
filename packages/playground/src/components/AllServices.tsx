import { useMemo, useState } from 'react';
import type { CredentialInfo, ProviderId, ProviderInfo, ProviderKind } from '@miaw-token/ai';
import { CompanyIcon } from '../ui/brand-icons';
import { providerCompany, providerKindBadge, type Company } from '../ui/providers';
import { Toggle } from './Toggle';
import type { TestState } from './CompanyDetail';

export type ConnectionFilter = 'all' | 'connected' | 'needs-key';
export type ActivityFilter = 'all' | 'active' | 'off';
export type TypeFilter = 'all' | ProviderKind;

export interface SurfaceFilters {
  connection: ConnectionFilter;
  activity: ActivityFilter;
  type: TypeFilter;
  query: string;
}

export const DEFAULT_SURFACE_FILTERS: SurfaceFilters = {
  connection: 'all',
  activity: 'all',
  type: 'all',
  query: ''
};

/**
 * The All-services axes are orthogonal: connection looks only at
 * credentials, activity only at the enable state — a disabled surface
 * without a key legitimately matches both "No key" and "Off".
 */
export function filterSurfaces(providers: ProviderInfo[], filters: SurfaceFilters): ProviderInfo[] {
  const query = filters.query.trim().toLowerCase();
  return providers.filter((provider) => {
    if (filters.connection === 'connected' && !provider.credentialConfigured) {
      return false;
    }
    if (filters.connection === 'needs-key' && provider.credentialConfigured) {
      return false;
    }
    if (filters.activity === 'active' && !provider.enabled) {
      return false;
    }
    if (filters.activity === 'off' && provider.enabled) {
      return false;
    }
    if (filters.type !== 'all' && (provider.kind ?? 'api') !== filters.type) {
      return false;
    }
    if (query) {
      const haystack = [
        provider.displayName,
        provider.id,
        providerCompany(provider.id).displayName,
        ...(provider.auth.envVars ?? [])
      ]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(query)) {
        return false;
      }
    }
    return true;
  });
}

export interface AllServicesProps {
  providers: ProviderInfo[];
  credentialFor: (id: ProviderId) => CredentialInfo | undefined;
  busy: Set<string>;
  toggling: Set<string>;
  tests: Record<string, TestState>;
  errors: Record<string, string>;
  onOpenProvider: (companyId: string) => void;
  onTest: (provider: ProviderInfo) => Promise<void>;
  onSetEnabled: (provider: ProviderInfo, enabled: boolean) => Promise<void>;
}

function Chip({
  active,
  count,
  onClick,
  children
}: {
  active: boolean;
  count?: number;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`shrink-0 rounded-full border px-2 py-0.5 text-2xs font-medium transition ${
        active
          ? 'border-ink-mute bg-ink/15 text-ink'
          : 'border-edge bg-transparent text-ink-mute hover:border-edge-strong hover:text-ink-soft'
      }`}
    >
      {children}
      {count !== undefined && <span className="ml-1 tabular-nums opacity-70">{count}</span>}
    </button>
  );
}

function FilterGroup({
  label,
  children
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <span className="flex shrink-0 items-center gap-1.5">
      <span className="text-2xs uppercase tracking-wide text-ink-faint">{label}</span>
      {children}
    </span>
  );
}

/**
 * The "All services" view: every connection surface across providers, grouped
 * by provider in a 2-column grid of compact cards, with scoped filters —
 * connection (credential), active (enable state), and surface type, plus a
 * name/env search. Smaller than the provider rail cards by design: this is
 * the aggregate index; configuring a surface happens in its provider detail
 * (click a card to jump there).
 */
export function AllServices({
  providers,
  credentialFor,
  busy,
  toggling,
  tests,
  errors,
  onOpenProvider,
  onTest,
  onSetEnabled
}: AllServicesProps) {
  // Not persisted — opening "All" must always show everything rather than a
  // stale filtered subset.
  const [filters, setFilters] = useState<SurfaceFilters>(DEFAULT_SURFACE_FILTERS);

  const counts = useMemo(
    () => ({
      connected: providers.filter((provider) => provider.credentialConfigured).length,
      active: providers.filter((provider) => provider.enabled).length
    }),
    [providers]
  );

  const groups = useMemo(() => {
    const visible = filterSurfaces(providers, filters);
    const totals = new Map<string, number>();
    for (const provider of providers) {
      const companyId = providerCompany(provider.id).id;
      totals.set(companyId, (totals.get(companyId) ?? 0) + 1);
    }
    const map = new Map<string, { company: Company; platforms: ProviderInfo[] }>();
    for (const provider of visible) {
      const company = providerCompany(provider.id);
      const entry = map.get(company.id);
      if (entry) {
        entry.platforms.push(provider);
      } else {
        map.set(company.id, { company, platforms: [provider] });
      }
    }
    // An overview index reads best alphabetically; the task-oriented
    // needs-setup-first ordering lives in the provider rail.
    return [...map.values()]
      .sort((a, b) => a.company.displayName.localeCompare(b.company.displayName))
      .map((group) => ({
        ...group,
        total: totals.get(group.company.id) ?? group.platforms.length
      }));
  }, [providers, filters]);

  const connectedTotal = providers.filter((p) => p.enabled && p.credentialConfigured).length;

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col" data-testid="all-services">
      <div className="flex items-center gap-3 border-b border-edge px-4 py-3 lg:px-6">
        <svg
          className="h-6 w-6 shrink-0 text-ink-soft"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
        >
          <rect x="3.5" y="3.5" width="7" height="7" rx="1.5" />
          <rect x="13.5" y="3.5" width="7" height="7" rx="1.5" />
          <rect x="3.5" y="13.5" width="7" height="7" rx="1.5" />
          <rect x="13.5" y="13.5" width="7" height="7" rx="1.5" />
        </svg>
        <div className="min-w-0">
          <h2 className="truncate text-sm font-semibold tracking-tight text-ink">All services</h2>
          <p className="text-2xs text-ink-faint">
            {connectedTotal} of {providers.filter((p) => p.enabled).length} connected ·{' '}
            {providers.length} surfaces
          </p>
        </div>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-edge px-4 py-2 lg:px-6">
        <FilterGroup label="Connection">
          <Chip
            active={filters.connection === 'all'}
            onClick={() => setFilters((f) => ({ ...f, connection: 'all' }))}
          >
            All
          </Chip>
          <Chip
            active={filters.connection === 'connected'}
            count={counts.connected}
            onClick={() => setFilters((f) => ({ ...f, connection: 'connected' }))}
          >
            Connected
          </Chip>
          <Chip
            active={filters.connection === 'needs-key'}
            count={providers.length - counts.connected}
            onClick={() => setFilters((f) => ({ ...f, connection: 'needs-key' }))}
          >
            No key
          </Chip>
        </FilterGroup>
        <FilterGroup label="Status">
          <Chip
            active={filters.activity === 'all'}
            onClick={() => setFilters((f) => ({ ...f, activity: 'all' }))}
          >
            All
          </Chip>
          <Chip
            active={filters.activity === 'active'}
            count={counts.active}
            onClick={() => setFilters((f) => ({ ...f, activity: 'active' }))}
          >
            Active
          </Chip>
          <Chip
            active={filters.activity === 'off'}
            count={providers.length - counts.active}
            onClick={() => setFilters((f) => ({ ...f, activity: 'off' }))}
          >
            Off
          </Chip>
        </FilterGroup>
        <FilterGroup label="Type">
          <Chip
            active={filters.type === 'all'}
            onClick={() => setFilters((f) => ({ ...f, type: 'all' }))}
          >
            All
          </Chip>
          {(['api', 'subscription', 'web', 'compat'] as const).map((kind) => (
            <Chip
              key={kind}
              active={filters.type === kind}
              count={providers.filter((provider) => (provider.kind ?? 'api') === kind).length}
              onClick={() => setFilters((f) => ({ ...f, type: kind }))}
            >
              {providerKindBadge({ kind })}
            </Chip>
          ))}
        </FilterGroup>
        <input
          type="search"
          value={filters.query}
          onChange={(event) => setFilters((f) => ({ ...f, query: event.target.value }))}
          placeholder="Filter surfaces…"
          aria-label="Filter surfaces"
          className="ml-auto w-40 rounded-md border border-edge bg-canvas px-2 py-1 text-2xs text-ink placeholder:text-ink-faint focus:border-edge-strong"
        />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-4xl space-y-4 px-4 py-4 lg:px-6" data-testid="all-services-list">
          {groups.length === 0 ? (
            <p className="px-2 py-8 text-center text-xs text-ink-faint">
              No surface matches these filters.
            </p>
          ) : (
            groups.map(({ company, platforms, total }) => (
              <section key={company.id}>
                <div className="flex items-center gap-2 px-0.5 pb-1.5">
                  <CompanyIcon company={company.id} className="h-4 w-4 shrink-0 text-ink-soft" />
                  <h3 className="text-2xs font-semibold uppercase tracking-wide text-ink-mute">
                    {company.displayName}
                  </h3>
                  <span className="text-2xs tabular-nums text-ink-faint">
                    {platforms.length === total ? total : `${platforms.length}/${total}`}
                  </span>
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {platforms.map((provider) => (
                    <MiniSurfaceCard
                      key={provider.id}
                      provider={provider}
                      credential={credentialFor(provider.id)}
                      busy={busy.has(provider.id)}
                      toggling={toggling.has(provider.id)}
                      test={tests[provider.id]}
                      error={errors[provider.id]}
                      onOpen={() => onOpenProvider(providerCompany(provider.id).id)}
                      onTest={onTest}
                      onSetEnabled={onSetEnabled}
                    />
                  ))}
                </div>
              </section>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

function elapsedText(ms: number | undefined): string {
  if (ms === undefined) {
    return '—';
  }
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

function MiniSurfaceCard({
  provider,
  credential,
  busy,
  toggling,
  test,
  error,
  onOpen,
  onTest,
  onSetEnabled
}: {
  provider: ProviderInfo;
  credential: CredentialInfo | undefined;
  busy: boolean;
  toggling: boolean;
  test: TestState | undefined;
  error: string | undefined;
  onOpen: () => void;
  onTest: (provider: ProviderInfo) => Promise<void>;
  onSetEnabled: (provider: ProviderInfo, enabled: boolean) => Promise<void>;
}) {
  const envOptedOut = !provider.enabled && !provider.enabledOverridden;

  const status = !provider.enabled ? (
    <span className="flex min-w-0 items-center gap-1 text-2xs text-ink-faint">
      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-zinc-500" />
      off
    </span>
  ) : provider.credentialConfigured ? (
    <span
      className="flex min-w-0 items-center gap-1 text-2xs text-emerald-700 dark:text-emerald-300"
      title={credential ? `${credential.hint ?? 'configured'} · ${credential.source ?? ''}` : 'configured'}
    >
      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />
      <span className="truncate">{credential?.hint ?? 'configured'}</span>
    </span>
  ) : (
    <span className="flex min-w-0 items-center gap-1 text-2xs text-amber-700 dark:text-amber-300">
      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" />
      no key
    </span>
  );

  return (
    <div className="rounded-xl border border-edge bg-panel/40 p-2.5" data-surface={provider.id}>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onOpen}
          title={`Open ${provider.displayName} in its provider detail`}
          className="min-w-0 flex-1 truncate text-left text-xs font-semibold text-ink underline-offset-2 transition hover:text-ink-soft hover:underline"
        >
          {provider.displayName}
        </button>
        <span className="shrink-0 rounded-full bg-ink/10 px-1.5 py-px text-2xs font-medium text-ink-mute">
          {providerKindBadge(provider)}
        </span>
        <Toggle
          checked={provider.enabled}
          disabled={toggling || envOptedOut}
          onChange={(next) => void onSetEnabled(provider, next)}
          label={`${provider.displayName} enabled`}
        />
      </div>
      <div className="mt-1.5 flex min-w-0 items-center gap-2">
        {status}
        <button
          type="button"
          onClick={() => void onTest(provider)}
          disabled={test?.status === 'testing' || !provider.enabled || busy}
          title={
            provider.enabled
              ? 'Runs a tiny real generation through this surface'
              : 'Enable this surface first'
          }
          className="ml-auto shrink-0 rounded-md border border-edge-strong bg-ink/10 px-2 py-0.5 text-2xs font-medium text-ink transition hover:border-ink-mute disabled:cursor-wait disabled:opacity-50"
        >
          {test?.status === 'testing' ? '…' : 'Test'}
        </button>
        {test?.status === 'ok' && (
          <span
            className="shrink-0 text-2xs text-emerald-600 dark:text-emerald-400"
            title={test.message}
          >
            ✓ {elapsedText(test.elapsedMs)}
          </span>
        )}
        {test?.status === 'error' && (
          <span
            className="min-w-0 flex-1 truncate text-2xs text-red-600 dark:text-red-300"
            title={test.message}
          >
            ✗ {test.message}
          </span>
        )}
      </div>
      {error && (
        <p className="mt-1 truncate text-2xs text-red-600 dark:text-red-300" title={error}>
          {error}
        </p>
      )}
    </div>
  );
}
