import { useEffect, useMemo, useRef, useState } from 'react';
import type { CredentialInfo, ProviderId, ProviderInfo } from '@miaw-token/ai';
import {
  GatewayClient,
  GatewayError,
  type CredentialsPersistence,
  type ProviderKeyStatus
} from '../api/client';
import { CompanyIcon } from '../ui/brand-icons';
import { modelKind } from '../ui/model-kind';
import { providerCompany, providerKindBadges, type Company } from '../ui/providers';
import { AllServices } from './AllServices';
import { CompanyDetail, type TestState } from './CompanyDetail';

/** Pseudo-company id for the aggregate view pinned above the provider cards. */
const ALL_SERVICES_ID = '__all__';

type CompanyStatus = 'setup' | 'connected' | 'off';

interface CompanyGroup {
  company: Company;
  platforms: ProviderInfo[];
}

function companyStatus(platforms: ProviderInfo[]): {
  status: CompanyStatus;
  connected: number;
  enabled: number;
} {
  const enabled = platforms.filter((platform) => platform.enabled);
  const connected = enabled.filter((platform) => platform.credentialConfigured).length;
  return {
    status: enabled.length === 0 ? 'off' : connected < enabled.length ? 'setup' : 'connected',
    connected,
    enabled: enabled.length
  };
}

const STATUS_RANK: Record<CompanyStatus, number> = { setup: 0, connected: 1, off: 2 };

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

/** Company to land on when the screen opens: the deep-linked connector's, else the first needing setup. */
function initialSelection(providers: ProviderInfo[], initialProvider?: string): string | undefined {
  if (providers.length === 0) {
    return undefined;
  }
  if (initialProvider) {
    const linked = providers.find((provider) => provider.id === initialProvider);
    if (linked) {
      return providerCompany(linked.id).id;
    }
  }
  const setup = providers.find((provider) => provider.enabled && !provider.credentialConfigured);
  return providerCompany((setup ?? providers[0]).id).id;
}

export interface ConnectScreenProps {
  client: GatewayClient;
  providers: ProviderInfo[];
  credentials: CredentialInfo[];
  persistence: CredentialsPersistence;
  /** Connector id deep-linked from outside (sidebar "Connect →", ?connect=…). */
  initialProvider?: string;
  onClose: () => void;
  onRefresh: () => void | Promise<void>;
}

/**
 * Full-screen connector settings: one big card per provider (company) on the
 * left, and on the right every connection surface that provider offers —
 * API key, subscription/OAuth plan, CLI or web bridge — as compact config
 * cards. No search or filters: 17 unique provider names don't need them.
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
  const [selectedCompanyId, setSelectedCompanyId] = useState<string | undefined>(() =>
    initialSelection(providers, initialProvider)
  );
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [toggling, setToggling] = useState<Set<string>>(new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});
  // When the browser blocks the sign-in popup, the URL is surfaced as a link.
  const [manualLogin, setManualLogin] = useState<{ provider: string; url: string }>();
  const [tests, setTests] = useState<Record<string, TestState>>({});
  const pollRef = useRef<number | undefined>(undefined);
  // The deep-link mount races the provider fetch; this once-only effect
  // picks the company when the list lands (later refreshes must not re-select
  // after the user deliberately went back to the bare list).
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

  // Providers grouped under their company, in registry order.
  const companies = useMemo(() => {
    const map = new Map<string, CompanyGroup>();
    for (const provider of providers) {
      const company = providerCompany(provider.id);
      const entry = map.get(company.id);
      if (entry) {
        entry.platforms.push(provider);
      } else {
        map.set(company.id, { company, platforms: [provider] });
      }
    }
    return [...map.values()];
  }, [providers]);

  // Providers that need attention sort ahead of settled ones.
  const sortedCompanies = useMemo(
    () =>
      [...companies].sort(
        (a, b) =>
          STATUS_RANK[companyStatus(a.platforms).status] -
            STATUS_RANK[companyStatus(b.platforms).status] ||
          a.company.displayName.localeCompare(b.company.displayName)
      ),
    [companies]
  );

  useEffect(() => {
    if (initialPickDone.current || companies.length === 0) {
      return;
    }
    initialPickDone.current = true;
    if (selectedCompanyId !== undefined) {
      return;
    }
    const linked = initialProvider
      ? companies.find((group) => group.platforms.some((platform) => platform.id === initialProvider))
      : undefined;
    const pick =
      linked ??
      companies.find((group) => companyStatus(group.platforms).status === 'setup') ??
      companies[0];
    if (pick) {
      setSelectedCompanyId(pick.company.id);
    }
  }, [companies, selectedCompanyId, initialProvider]);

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
      failFor(provider, failure, `Could not start the ${provider.displayName} sign-in.`);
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

  const selected = companies.find((group) => group.company.id === selectedCompanyId);
  const connectedTotal = providers.filter((p) => p.enabled && p.credentialConfigured).length;
  const enabledTotal = providers.filter((p) => p.enabled).length;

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
            {connectedTotal} of {enabledTotal} connected ·{' '}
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
          className={`w-full shrink-0 overflow-y-auto border-b border-edge p-3 lg:w-80 lg:border-b-0 lg:border-r ${
            selectedCompanyId !== undefined ? 'hidden lg:block' : 'block'
          }`}
          aria-label="Providers"
        >
          <div className="space-y-2" data-testid="connector-list">
            <button
              type="button"
              onClick={() => setSelectedCompanyId(ALL_SERVICES_ID)}
              aria-current={selectedCompanyId === ALL_SERVICES_ID ? 'true' : undefined}
              className={`flex w-full items-center gap-3 rounded-xl border p-3 text-left transition ${
                selectedCompanyId === ALL_SERVICES_ID
                  ? 'border-ink-mute bg-ink/10'
                  : 'border-edge bg-panel/40 hover:border-edge-strong hover:bg-ink/5'
              }`}
            >
              <svg
                className="h-7 w-7 shrink-0 text-ink-soft"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
              >
                <rect x="3.5" y="3.5" width="7" height="7" rx="1.5" />
                <rect x="13.5" y="3.5" width="7" height="7" rx="1.5" />
                <rect x="3.5" y="13.5" width="7" height="7" rx="1.5" />
                <rect x="13.5" y="13.5" width="7" height="7" rx="1.5" />
              </svg>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-13 font-semibold text-ink">
                  All services
                </span>
                <span className="mt-1 block text-2xs text-ink-faint">
                  {providers.length} surfaces · {connectedTotal}/{enabledTotal} connected
                </span>
              </span>
            </button>
            <div className="h-px bg-edge" aria-hidden />
            {sortedCompanies.map(({ company, platforms }) => {
              const { status, connected, enabled } = companyStatus(platforms);
              const selectedCard = company.id === selectedCompanyId;
              const countClass =
                status === 'setup'
                  ? 'text-amber-600 dark:text-amber-400'
                  : status === 'connected'
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-ink-faint';
              return (
                <button
                  key={company.id}
                  type="button"
                  onClick={() => setSelectedCompanyId(company.id)}
                  aria-current={selectedCard ? 'true' : undefined}
                  className={`flex w-full items-center gap-3 rounded-xl border p-3 text-left transition ${
                    selectedCard
                      ? 'border-ink-mute bg-ink/10'
                      : 'border-edge bg-panel/40 hover:border-edge-strong hover:bg-ink/5'
                  }`}
                >
                  <CompanyIcon company={company.id} className="h-8 w-8 shrink-0 text-ink-soft" />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline gap-2">
                      <span className="truncate text-13 font-semibold text-ink">
                        {company.displayName}
                      </span>
                      <span className={`ml-auto shrink-0 text-2xs font-medium tabular-nums ${countClass}`}>
                        {status === 'off' ? 'off' : `${connected}/${enabled}`}
                      </span>
                    </span>
                    <span className="mt-1 flex flex-wrap items-center gap-1">
                      {providerKindBadges(platforms).map((badge) => (
                        <span
                          key={badge}
                          className="rounded-full bg-ink/10 px-1.5 py-px text-2xs font-medium text-ink-mute"
                        >
                          {badge}
                        </span>
                      ))}
                      {status === 'setup' && (
                        <span className="text-2xs font-medium text-amber-600 dark:text-amber-400">
                          needs setup
                        </span>
                      )}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        </aside>

        {selectedCompanyId === ALL_SERVICES_ID ? (
          <AllServices
            providers={providers}
            credentialFor={credentialFor}
            busy={busy}
            toggling={toggling}
            tests={tests}
            errors={errors}
            manualLogin={manualLogin}
            onOpenProvider={setSelectedCompanyId}
            onStartOAuth={startOAuth}
            onSaveKey={saveApiKey}
            onRemoveKey={removeApiKey}
            onTest={runTest}
            onSetEnabled={setEnabled}
            onResetEnabled={resetEnabled}
          />
        ) : selected ? (
          <CompanyDetail
            company={selected.company}
            platforms={selected.platforms}
            credentialFor={credentialFor}
            busy={busy}
            toggling={toggling}
            tests={tests}
            errors={errors}
            manualLogin={manualLogin}
            onBack={() => setSelectedCompanyId(undefined)}
            onStartOAuth={startOAuth}
            onSaveKey={saveApiKey}
            onRemoveKey={removeApiKey}
            onTest={runTest}
            onSetEnabled={setEnabled}
            onResetEnabled={resetEnabled}
          />
        ) : (
          <div className="hidden min-w-0 flex-1 items-center justify-center lg:flex">
            <div className="max-w-sm space-y-2 text-center">
              <p className="text-sm font-medium text-ink-mute">Pick a provider</p>
              <p className="text-xs leading-relaxed text-ink-faint">
                Every connection surface it offers — API key, plan, web session — is configured
                on the right.
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
