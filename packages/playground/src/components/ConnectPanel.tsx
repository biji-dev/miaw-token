import { useEffect, useRef, useState } from 'react';
import type { CredentialInfo, ProviderId, ProviderInfo } from '@miaw-token/ai';
import { GatewayClient, type CredentialsPersistence } from '../api/client';
import { ProviderCard, type TestState } from './ProviderCard';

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

  /** Runs a tiny real generation through the provider and reports the outcome. */
  const runTest = async (provider: ProviderInfo) => {
    const model = provider.models.find((candidate) => !candidate.id.includes('image'));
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

        <div className="space-y-3 p-4">
          {providers.map((provider) => (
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
      </div>
    </div>
  );
}
