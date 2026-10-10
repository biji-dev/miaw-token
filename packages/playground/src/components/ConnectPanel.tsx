import { useEffect, useMemo, useRef, useState } from 'react';
import type { CredentialInfo, ProviderId, ProviderInfo } from '@miaw-token/ai';
import { GatewayClient, type CredentialsPersistence, type ProviderKeyStatus } from '../api/client';
import { CompanyIcon } from '../ui/brand-icons';
import { modelKind } from '../ui/model-kind';
import { providerCompany, type Company } from '../ui/providers';
import { ProviderCard, type TestState } from './ProviderCard';

const CONNECT_COLLAPSED_STORAGE = 'miaw.playground.connectCollapsed';

/** Providers whose Test action also reports per-key credit/quota status. */
const KEY_STATUS_PROVIDERS = new Set(['openrouter', 'minimax-token-plan']);

/** localStorage is absent under SSR render tests. */
function peekStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function readCollapsedCompanies(): Set<string> {
  try {
    const stored = JSON.parse(peekStored(CONNECT_COLLAPSED_STORAGE) ?? 'null');
    return Array.isArray(stored)
      ? new Set(stored.filter((id): id is string => typeof id === 'string'))
      : new Set();
  } catch {
    return new Set();
  }
}

export interface ConnectPanelProps {
  client: GatewayClient;
  providers: ProviderInfo[];
  credentials: CredentialInfo[];
  persistence: CredentialsPersistence;
  onClose: () => void;
  onRefresh: () => void | Promise<void>;
}

/**
 * Provider connection drawer: one card per provider (see ProviderCard) —
 * set up (key input, OAuth sign-in, CLI command, provider page) or manage
 * (test it, change the key) — with the local-persistence status of keys set
 * here.
 */
export function ConnectPanel({
  client,
  providers,
  credentials,
  persistence,
  onClose,
  onRefresh
}: ConnectPanelProps) {
  const [busyProvider, setBusyProvider] = useState<string>();
  const [error, setError] = useState<string>();
  // When the browser blocks the sign-in popup, the URL is surfaced as a link.
  const [manualLogin, setManualLogin] = useState<{ provider: string; url: string }>();
  const [tests, setTests] = useState<Record<string, TestState>>({});
  const [collapsedCompanies, setCollapsedCompanies] = useState<Set<string>>(
    () => readCollapsedCompanies()
  );
  const pollRef = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearInterval(pollRef.current), []);

  const credentialFor = (id: ProviderId) => credentials.find((entry) => entry.provider === id);

  const startOAuth = async (provider: ProviderInfo) => {
    setBusyProvider(provider.id);
    setError(undefined);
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
        setError(
          `A ${provider.displayName} sign-in is already in progress — finish it in its tab, or restart the gateway to start over.`
        );
        setBusyProvider(undefined);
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
            setBusyProvider(undefined);
          }
        } catch {
          // Transient failure — keep polling.
        }
        if (attempts >= 40) {
          window.clearInterval(pollRef.current);
          setBusyProvider(undefined);
        }
      }, 3000);
    } catch (failure) {
      if (popup && !popup.closed) {
        popup.close();
      }
      setError(
        failure instanceof Error ? failure.message : `Could not start the ${provider.displayName} sign-in.`
      );
      setBusyProvider(undefined);
    }
  };

  const saveApiKey = async (provider: ProviderInfo, value: string) => {
    setBusyProvider(provider.id);
    setError(undefined);
    try {
      await client.setCredential(provider.id, value);
      await onRefresh();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : `Could not save the ${provider.displayName} key.`);
    } finally {
      setBusyProvider(undefined);
    }
  };

  const removeApiKey = async (provider: ProviderId) => {
    setBusyProvider(provider);
    setError(undefined);
    try {
      await client.deleteCredential(provider);
      await onRefresh();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not remove the credential.');
    } finally {
      setBusyProvider(undefined);
    }
  };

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
      if (KEY_STATUS_PROVIDERS.has(provider.id)) {
        try {
          const { keyStatus } = await client.getKeyStatus(provider.id);
          setTests((current) => ({
            ...current,
            [provider.id]:
              current[provider.id]?.status === 'ok'
                ? { ...current[provider.id], detail: formatKeyStatus(keyStatus) }
                : current[provider.id]
          }));
        } catch {
          // Credit surface unavailable (501/transient) — the chat result stands alone.
        }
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

  // Platforms grouped under their model-provider company (same grouping as
  // the sidebar tree), in registry order.
  const companies = useMemo(() => {
    const map = new Map<string, { company: Company; platforms: ProviderInfo[] }>();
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

  const toggleCompany = (companyId: string) => {
    setCollapsedCompanies((current) => {
      const next = new Set(current);
      if (next.has(companyId)) {
        next.delete(companyId);
      } else {
        next.add(companyId);
      }
      try {
        localStorage.setItem(CONNECT_COLLAPSED_STORAGE, JSON.stringify([...next]));
      } catch {
        // Storage unavailable — collapse state applies for this session only.
      }
      return next;
    });
  };

  const connectedTotal = providers.filter(
    (provider) => provider.enabled && provider.credentialConfigured
  ).length;
  const enabledTotal = providers.filter((provider) => provider.enabled).length;

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end bg-black/60"
      role="dialog"
      aria-label="Connect providers"
      onClick={onClose}
    >
      <div
        className="h-full w-full max-w-md overflow-y-auto border-l border-edge bg-canvas shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-edge bg-canvas/95 px-4 py-3 backdrop-blur">
          <div>
            <h2 className="text-sm font-semibold tracking-tight">Connect providers</h2>
            <p className="text-xs text-ink-faint">
              {persistence.persistent
                ? 'Keys set here are saved encrypted on this machine.'
                : 'Heads up: keys set here live in memory until MIAW_CREDENTIALS_DB_PASSPHRASE is set.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close connect panel"
            className="rounded-md p-1.5 text-ink-mute transition hover:bg-ink/5 hover:text-ink"
          >
            <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path strokeLinecap="round" d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>

        {error && (
          <p className="mx-4 mt-3 rounded-md bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300">{error}</p>
        )}

        <div className="border-b border-edge px-4 py-2.5 text-xs text-ink-faint">
          {enabledTotal > 0 && (
            <span>
              <span className="font-semibold text-ink-soft">{connectedTotal}</span> of{' '}
              <span className="font-semibold text-ink-soft">{enabledTotal}</span> platforms
              connected
            </span>
          )}
        </div>

        <div className="space-y-4 p-4">
          {companies.map(({ company, platforms }) => {
            const enabled = platforms.filter((platform) => platform.enabled);
            const connected = enabled.filter((platform) => platform.credentialConfigured);
            const open = !collapsedCompanies.has(company.id);
            const allDisabled = enabled.length === 0;
            const needsAttention = enabled.some((platform) => !platform.credentialConfigured);
            const dot = allDisabled
              ? 'bg-zinc-600'
              : needsAttention
                ? 'bg-amber-500'
                : 'bg-emerald-500';
            return (
              <section key={company.id}>
                <div
                  className="flex cursor-pointer select-none items-center gap-2 rounded-lg px-2 py-1.5 transition hover:bg-ink/5"
                  title={platforms
                    .map((provider) => `${provider.displayName}: ${provider.credentialConfigured ? 'connected' : provider.enabled ? 'needs setup' : 'disabled'}`)
                    .join('\n')}
                  onClick={() => toggleCompany(company.id)}
                >
                  <svg
                    className={`h-3 w-3 shrink-0 text-ink-faint transition-transform ${open ? '' : '-rotate-90'}`}
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.4"
                  >
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 9l6 6 6-6" />
                  </svg>
                  <CompanyIcon company={company.id} className="h-4 w-4 shrink-0 text-ink-soft" />
                  <h3 className="truncate text-13 font-semibold text-ink">
                    {company.displayName}
                  </h3>
                  <span
                    className={`ml-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${dot}`}
                    aria-hidden
                  />
                  <span className="ml-auto shrink-0 text-2xs tabular-nums text-ink-faint">
                    {allDisabled ? 'disabled' : `${connected.length}/${enabled.length}`}
                  </span>
                </div>
                {open && (
                  <div className="ml-4 mt-1 space-y-3 border-l border-edge/70 pl-2">
                    {platforms.map((provider) => (
                      <ProviderCard
                        key={provider.id}
                        provider={provider}
                        credential={credentialFor(provider.id)}
                        busy={busyProvider === provider.id}
                        manualLogin={manualLogin?.provider === provider.id ? manualLogin.url : undefined}
                        test={tests[provider.id]}
                        onStartOAuth={() => void startOAuth(provider)}
                        onSaveKey={(value) => void saveApiKey(provider, value)}
                        onRemoveKey={() => void removeApiKey(provider.id)}
                        onTest={() => void runTest(provider)}
                      />
                    ))}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
}
