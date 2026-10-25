import { useEffect, useMemo, useRef, useState } from 'react';
import type { CredentialInfo, ProviderId, ProviderInfo } from '@miaw-token/ai';
import {
  GatewayClient,
  type CredentialsPersistence,
  type ProviderKeyStatus
} from '../api/client';
import { GatewayError } from '../api/client';
import { ProviderLogo } from '../ui/brand-icons';
import { modelKind } from '../ui/model-kind';
import { providerCompany, providerKindLabel } from '../ui/providers';
import { ConnectorDetail, type TestState } from './ConnectorDetail';

const FILTERS_STORAGE = 'miaw.playground.connectFilters';

type KindFilter = 'all' | 'api' | 'web' | 'subscription' | 'compat';
type StatusFilter = 'all' | 'connected' | 'setup' | 'off';

interface StoredFilters {
  kind?: KindFilter;
  status?: StatusFilter;
}

/** localStorage is absent under SSR render tests. */
function peekStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function readStoredFilters(): StoredFilters {
  try {
    return JSON.parse(peekStored(FILTERS_STORAGE) ?? '{}') as StoredFilters;
  } catch {
    return {};
  }
}

function writeStoredFilters(filters: StoredFilters): void {
  try {
    localStorage.setItem(FILTERS_STORAGE, JSON.stringify(filters));
  } catch {
    // Storage unavailable — filters apply for this session only.
  }
}

const KIND_FILTERS: { value: KindFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'api', label: 'API' },
  { value: 'web', label: 'Web' },
  { value: 'subscription', label: 'Plans' },
  { value: 'compat', label: 'Compatible' }
];

const STATUS_FILTERS: { value: StatusFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'connected', label: 'Connected' },
  { value: 'setup', label: 'Needs setup' },
  { value: 'off', label: 'Off' }
];

function FilterChip({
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
      className={`shrink-0 rounded-full border px-2 py-0.5 text-xs font-medium transition ${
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

type ProviderStatus = 'connected' | 'setup' | 'off';

function statusOf(provider: ProviderInfo): ProviderStatus {
  if (!provider.enabled) {
    return 'off';
  }
  return provider.credentialConfigured ? 'connected' : 'setup';
}

/**
 * Test-state detail line for a per-key credit/usage snapshot; a
 * provider-supplied `detail` (MiniMax Token Plan quota windows) overrides the
 * dollar-credit formatting.
 */
function formatKeyStatus(status: ProviderKeyStatus): string {
  if (typeof status.detail === 'string' && status.detail.length > 0) {
    return status.detail;
  }
  const credits = (value: number) => `$${value.toFixed(2)}`;
  const core =
    status.limit !== undefined
      ? `${credits(Math.max(status.limit - status.usage, 0))} of ${credits(status.limit)} credits left`
      : `${credits(status.usage)} credits used`;
  return status.isFreeTier ? `${core} · free tier` : core;
}

export interface ConnectScreenProps {
  client: GatewayClient;
  providers: ProviderInfo[];
  credentials: CredentialInfo[];
  persistence: CredentialsPersistence;
  /** Provider id deep-linked from outside (sidebar "Connect →", ?connect=…). */
  initialProvider?: string;
  onClose: () => void;
  onRefresh: () => void | Promise<void>;
}

/**
 * Full-screen connector settings: a searchable, filterable list of every
 * connector on the left and the selected connector's detail on the right
 * (setup steps, credential form, live test, runtime enable toggle). Replaces
 * the old right drawer — the width is the point: 40 connectors with real
 * setup guidance don't fit a 448px column.
 */
export function ConnectScreen({
  client,
  providers,
  credentials,
  persistence,
  initialProvider,
  onClose,
  onRefresh
}: ConnectScreenProps) {
  const stored = useMemo(readStoredFilters, []);
  const [query, setQuery] = useState('');
  const [kindFilter, setKindFilter] = useState<KindFilter>(stored.kind ?? 'all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>(stored.status ?? 'all');
  const [selectedId, setSelectedId] = useState<string | undefined>(() => {
    if (initialProvider && providers.some((provider) => provider.id === initialProvider)) {
      return initialProvider;
    }
    // Land on the first thing that needs attention; a fully-connected setup
    // starts on the first connector.
    return providers.find((provider) => statusOf(provider) === 'setup')?.id ?? providers[0]?.id;
  });
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [toggling, setToggling] = useState<Set<string>>(new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});
  // When the browser blocks the sign-in popup, the URL is surfaced as a link.
  const [manualLogin, setManualLogin] = useState<{ provider: string; url: string }>();
  const [tests, setTests] = useState<Record<string, TestState>>({});
  const pollRef = useRef<number | undefined>(undefined);
  // The useState initializer covers the click-in path (providers already
  // loaded); this flag guards the once-only effect below, which covers the
  // ?connect deep-link path where the overlay mounts before the provider
  // fetch resolves and the initializer sees an empty list.
  const initialPickDone = useRef(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => () => window.clearInterval(pollRef.current), []);

  useEffect(() => {
    writeStoredFilters({ kind: kindFilter, status: statusFilter });
  }, [kindFilter, statusFilter]);

  // Apply the initial selection once the provider list has landed (deep-link
  // mount races the fetch; later provider refreshes must not re-select after
  // the user deliberately went back to the bare list).
  useEffect(() => {
    if (initialPickDone.current || providers.length === 0) {
      return;
    }
    initialPickDone.current = true;
    if (selectedId !== undefined) {
      return;
    }
    const target =
      initialProvider && providers.some((provider) => provider.id === initialProvider)
        ? initialProvider
        : (providers.find((provider) => statusOf(provider) === 'setup')?.id ?? providers[0]?.id);
    if (target) {
      setSelectedId(target);
    }
  }, [providers, selectedId, initialProvider]);

  const setBusyFor = (id: string, on: boolean) => {
    setBusy((current) => {
      const next = new Set(current);
      if (on) {
        next.add(id);
      } else {
        next.delete(id);
      }
      return next;
    });
  };

  const failFor = (provider: ProviderInfo, failure: unknown, fallback: string) => {
    const message = failure instanceof Error ? failure.message : fallback;
    setErrors((current) => ({ ...current, [provider.id]: message }));
  };

  const startOAuth = async (provider: ProviderInfo) => {
    setBusyFor(provider.id, true);
    setErrors(({ [provider.id]: _ignored, ...rest }) => rest);
    setManualLogin(undefined);
    // Open the tab synchronously — the user gesture expires across the
    // upcoming await, and window.open after it is silently popup-blocked.
    const popup = window.open('', '_blank');
    try {
      const { status, loginUrl } = await client.startBrowserLogin(provider.id);
      if (status === 'already-running') {
        if (popup && !popup.closed) {
          popup.close();
        }
        setErrors((current) => ({
          ...current,
          [provider.id]: `A ${provider.displayName} sign-in is already in progress — finish it in its tab, or restart the gateway to start over.`
        }));
        setBusyFor(provider.id, false);
        return;
      }
      if (loginUrl) {
        if (popup && !popup.closed) {
          popup.location.href = loginUrl;
        } else {
          setManualLogin({ provider: provider.id, url: loginUrl });
        }
      } else if (popup && !popup.closed) {
        popup.close();
      }

      let attempts = 0;
      window.clearInterval(pollRef.current);
      pollRef.current = window.setInterval(async () => {
        attempts += 1;
        try {
          const report = await client.listCredentials();
          const configured = report.credentials.some(
            (entry) => entry.provider === provider.id && entry.configured
          );
          if (configured) {
            window.clearInterval(pollRef.current);
            await onRefresh();
            setBusyFor(provider.id, false);
          }
        } catch {
          // Transient failure — keep polling.
        }
        if (attempts >= 40) {
          window.clearInterval(pollRef.current);
          setBusyFor(provider.id, false);
        }
      }, 3000);
    } catch (failure) {
      if (popup && !popup.closed) {
        popup.close();
      }
      failFor(
        provider,
        failure,
        `Could not start the ${provider.displayName} sign-in.`
      );
      setBusyFor(provider.id, false);
    }
  };

  const saveApiKey = async (provider: ProviderInfo, value: string) => {
    setBusyFor(provider.id, true);
    setErrors(({ [provider.id]: _ignored, ...rest }) => rest);
    try {
      await client.setCredential(provider.id, value);
      await onRefresh();
    } catch (failure) {
      failFor(provider, failure, `Could not save the ${provider.displayName} key.`);
    } finally {
      setBusyFor(provider.id, false);
    }
  };

  const removeApiKey = async (provider: ProviderInfo) => {
    setBusyFor(provider.id, true);
    setErrors(({ [provider.id]: _ignored, ...rest }) => rest);
    try {
      await client.deleteCredential(provider.id);
      await onRefresh();
    } catch (failure) {
      failFor(provider, failure, 'Could not remove the credential.');
    } finally {
      setBusyFor(provider.id, false);
    }
  };

  /** Runs a tiny real generation through the provider and reports the outcome. */
  const runTest = async (provider: ProviderInfo) => {
    const model = provider.models.find((candidate) => modelKind(candidate) === 'chat');
    if (!model) {
      setTests((current) => ({
        ...current,
        [provider.id]: { status: 'error', message: 'No chat model registered for this provider.' }
      }));
      return;
    }

    setTests((current) => ({ ...current, [provider.id]: { status: 'testing' } }));
    const startedAt = performance.now();
    try {
      // No token cap: reasoning models spend the budget on reasoning first
      // and a one-line reply is cheaper than an empty truncated answer.
      const result = await client.generate({
        model: model.id,
        prompt: 'Reply with exactly: ok'
      });
      setTests((current) => ({
        ...current,
        [provider.id]: {
          status: 'ok',
          elapsedMs: performance.now() - startedAt,
          message: result.content.trim().slice(0, 40) || undefined
        }
      }));
      // Providers without a key-status surface answer 501 — try it and let
      // that pass silently rather than hardcoding an allowlist.
      try {
        const { keyStatus } = await client.getKeyStatus(provider.id);
        setTests((current) => ({
          ...current,
          [provider.id]:
            current[provider.id]?.status === 'ok'
              ? { ...current[provider.id], detail: formatKeyStatus(keyStatus) }
              : current[provider.id]
        }));
      } catch (failure) {
        if (failure instanceof GatewayError && failure.status === 501) {
          return;
        }
        // Transient failure — the chat result stands alone.
      }
    } catch (failure) {
      setTests((current) => ({
        ...current,
        [provider.id]: {
          status: 'error',
          message: failure instanceof Error ? failure.message : String(failure)
        }
      }));
    }
  };

  const setEnabled = async (provider: ProviderInfo, enabled: boolean) => {
    setToggling((current) => new Set(current).add(provider.id));
    setErrors(({ [provider.id]: _ignored, ...rest }) => rest);
    try {
      await client.setProviderEnabled(provider.id, enabled);
      await onRefresh();
    } catch (failure) {
      failFor(provider, failure, 'Could not change the enable state.');
      await onRefresh();
    } finally {
      setToggling((current) => {
        const next = new Set(current);
        next.delete(provider.id);
        return next;
      });
    }
  };

  const resetEnabled = async (provider: ProviderInfo) => {
    setToggling((current) => new Set(current).add(provider.id));
    setErrors(({ [provider.id]: _ignored, ...rest }) => rest);
    try {
      await client.clearProviderEnabled(provider.id);
      await onRefresh();
    } catch (failure) {
      failFor(provider, failure, 'Could not reset the enable state.');
    } finally {
      setToggling((current) => {
        const next = new Set(current);
        next.delete(provider.id);
        return next;
      });
    }
  };

  const credentialFor = (id: ProviderId) => credentials.find((entry) => entry.provider === id);

  const statusCounts = useMemo(() => {
    const counts = { connected: 0, setup: 0, off: 0 };
    for (const provider of providers) {
      counts[statusOf(provider)] += 1;
    }
    return counts;
  }, [providers]);

  const visible = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    const filtered = providers.filter((provider) => {
      if (kindFilter !== 'all' && (provider.kind ?? 'api') !== kindFilter) {
        return false;
      }
      if (statusFilter !== 'all' && statusOf(provider) !== statusFilter) {
        return false;
      }
      if (!normalized) {
        return true;
      }
      const haystack = [
        provider.displayName,
        provider.id,
        providerCompany(provider.id).displayName,
        ...(provider.auth.envVars ?? []),
        ...(provider.enableEnvVar ? [provider.enableEnvVar] : [])
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(normalized);
    });

    const rank: Record<ProviderStatus, number> = { setup: 0, connected: 1, off: 2 };
    return filtered.sort(
      (a, b) =>
        rank[statusOf(a)] - rank[statusOf(b)] ||
        a.displayName.localeCompare(b.displayName)
    );
  }, [providers, query, kindFilter, statusFilter]);

  const selected = providers.find((provider) => provider.id === selectedId);
  const connectedTotal = statusCounts.connected;

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-canvas"
      role="dialog"
      aria-label="Connector settings"
    >
      <header className="flex shrink-0 items-center gap-3 border-b border-edge px-4 py-3">
        <button
          type="button"
          onClick={onClose}
          className="flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium text-ink-mute transition hover:bg-ink/5 hover:text-ink"
        >
          <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M15 6l-6 6 6 6" />
          </svg>
          Back to chat
        </button>
        <div className="min-w-0">
          <h2 className="text-sm font-semibold tracking-tight text-ink">Connectors</h2>
          <p className="truncate text-2xs text-ink-faint">
            {connectedTotal} of {providers.length} connected ·{' '}
            {persistence.persistent
              ? 'keys set here are saved encrypted on this machine'
              : 'keys set here live in memory until MIAW_CREDENTIALS_DB_PASSPHRASE is set'}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close connector settings"
          className="ml-auto shrink-0 rounded-md p-1.5 text-ink-mute transition hover:bg-ink/5 hover:text-ink"
        >
          <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path strokeLinecap="round" d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </header>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <aside
          className={`w-full shrink-0 flex-col border-b border-edge lg:flex lg:w-80 lg:border-b-0 lg:border-r ${
            selected ? 'hidden lg:flex' : 'flex'
          }`}
          aria-label="Connector list"
        >
          <div className="shrink-0 space-y-2 border-b border-edge px-3 py-2.5">
            <div className="relative">
              <svg
                className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-faint"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <path strokeLinecap="round" d="M21 21l-4.5-4.5M17 10.5a6.5 6.5 0 11-13 0 6.5 6.5 0 0113 0z" />
              </svg>
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search connectors, env vars…"
                aria-label="Search connectors"
                className="w-full rounded-md border border-edge bg-panel/60 py-1.5 pl-8 pr-2 text-xs text-ink placeholder:text-ink-faint focus:border-edge-strong"
              />
            </div>
            <div className="flex flex-wrap gap-1" role="group" aria-label="Filter by category">
              {KIND_FILTERS.map((filter) => (
                <FilterChip
                  key={filter.value}
                  active={kindFilter === filter.value}
                  onClick={() => setKindFilter(filter.value)}
                >
                  {filter.label}
                </FilterChip>
              ))}
            </div>
            <div className="flex flex-wrap gap-1" role="group" aria-label="Filter by status">
              {STATUS_FILTERS.map((filter) => (
                <FilterChip
                  key={filter.value}
                  active={statusFilter === filter.value}
                  count={filter.value === 'all' ? undefined : statusCounts[filter.value]}
                  onClick={() => setStatusFilter(filter.value)}
                >
                  {filter.label}
                </FilterChip>
              ))}
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-2" data-testid="connector-list">
            {visible.length === 0 ? (
              <p className="px-2 py-6 text-center text-xs text-ink-faint">
                No connector matches “{query.trim()}” with these filters.
              </p>
            ) : (
              visible.map((provider) => {
                const status = statusOf(provider);
                const selectedRow = provider.id === selectedId;
                return (
                  <button
                    key={provider.id}
                    type="button"
                    onClick={() => setSelectedId(provider.id)}
                    aria-current={selectedRow ? 'true' : undefined}
                    className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition ${
                      selectedRow ? 'bg-ink/10' : 'hover:bg-ink/5'
                    }`}
                  >
                    <ProviderLogo provider={provider.id} box="h-6 w-6 rounded-md" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-13 font-medium text-ink">
                        {provider.displayName}
                      </span>
                      <span className="block truncate text-2xs text-ink-faint">
                        {providerKindLabel(provider)}
                      </span>
                    </span>
                    <span
                      title={status}
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                        status === 'connected'
                          ? 'bg-emerald-500'
                          : status === 'setup'
                            ? 'bg-amber-500'
                            : 'bg-zinc-500'
                      }`}
                    />
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {selected ? (
          <ConnectorDetail
            provider={selected}
            credential={credentialFor(selected.id)}
            busy={busy.has(selected.id)}
            toggling={toggling.has(selected.id)}
            manualLogin={manualLogin?.provider === selected.id ? manualLogin.url : undefined}
            test={tests[selected.id]}
            error={errors[selected.id]}
            onBack={() => setSelectedId(undefined)}
            onStartOAuth={() => void startOAuth(selected)}
            onSaveKey={(value) => void saveApiKey(selected, value)}
            onRemoveKey={() => void removeApiKey(selected)}
            onTest={() => void runTest(selected)}
            onSetEnabled={(enabled) => void setEnabled(selected, enabled)}
            onResetEnabled={() => void resetEnabled(selected)}
          />
        ) : (
          <div className="hidden min-w-0 flex-1 items-center justify-center lg:flex">
            <div className="max-w-sm space-y-2 text-center">
              <p className="text-sm font-medium text-ink-mute">Pick a connector</p>
              <p className="text-xs leading-relaxed text-ink-faint">
                {statusCounts.setup > 0
                  ? `${statusCounts.setup} connector${statusCounts.setup === 1 ? '' : 's'} still need${statusCounts.setup === 1 ? 's' : ''} a credential — they're listed first.`
                  : 'Everything connected. Search or filter the list to review or reconfigure any of them.'}
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
