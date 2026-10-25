import { useState } from 'react';
import type { CredentialInfo, ProviderInfo } from '@miaw-token/ai';
import { copyText } from '../utils/clipboard';
import { providerLinks, providerMethodLabel } from '../ui/providers';
import { CommandChip, EnvVarChip } from './CommandChip';
import { Toggle } from './Toggle';

export interface TestState {
  status: 'testing' | 'ok' | 'error';
  message?: string;
  /** Extra success line (e.g. OpenRouter per-key credit status). */
  detail?: string;
  elapsedMs?: number;
}

/** Where a configured credential comes from, in human words. */
function credentialSourceText(provider: ProviderInfo, credential: CredentialInfo | undefined): string {
  if (provider.auth.preferred === 'external') {
    return 'owned by the CLI';
  }
  if (credential?.source === 'api') {
    return 'saved here';
  }
  if (credential?.source === 'env') {
    return 'from .env';
  }
  return credential?.source ? `from ${credential.source}` : 'configured';
}

function elapsedText(ms: number | undefined): string {
  if (ms === undefined) {
    return '—';
  }
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

const actionButtonClass =
  'shrink-0 rounded-md border border-edge-strong bg-ink/10 px-2.5 py-1.5 text-xs font-medium text-ink transition hover:border-ink-mute disabled:cursor-wait disabled:opacity-50';

export interface SurfaceCardProps {
  provider: ProviderInfo;
  credential: CredentialInfo | undefined;
  busy: boolean;
  toggling: boolean;
  test: TestState | undefined;
  error: string | undefined;
  manualLogin: string | undefined;
  /** Skip the one-line summary + model count (the All-services grid). */
  showSummary?: boolean;
  /** Renders the title as a jump link when provided (All-services grid). */
  onTitleClick?: () => void;
  onStartOAuth: (provider: ProviderInfo) => Promise<void>;
  onSaveKey: (provider: ProviderInfo, value: string) => Promise<void>;
  onRemoveKey: (provider: ProviderInfo) => Promise<void>;
  onTest: (provider: ProviderInfo) => Promise<void>;
  onSetEnabled: (provider: ProviderInfo, enabled: boolean) => Promise<void>;
  onResetEnabled: (provider: ProviderInfo) => Promise<void>;
}

/**
 * One connection surface of a provider (e.g. Z.AI's Coding Plan vs its PAYG
 * API): status and enable toggle first, then the actions — credential input
 * or sign-in, the console link, and a live test. Shared by the provider
 * detail pane and the All-services grid (which hides the summary line and
 * turns the title into a jump link).
 */
export function SurfaceCard({
  provider,
  credential,
  busy,
  toggling,
  test,
  error,
  manualLogin,
  showSummary = true,
  onTitleClick,
  onStartOAuth,
  onSaveKey,
  onRemoveKey,
  onTest,
  onSetEnabled,
  onResetEnabled
}: SurfaceCardProps) {
  const [keyValue, setKeyValue] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [copiedEnv, setCopiedEnv] = useState(false);
  const supportsOAuth = provider.auth.oauth?.flow === 'authorization-code-pkce';
  const supportsApiKey = provider.auth.methods.includes('api-key');
  const runtimeCredential = credential?.source === 'api';
  const { docs, cli, setup } = providerLinks(provider.id);
  // The catalog is the source of truth — external auth (Codex CLI) counts as
  // configured even though nothing sits in the credential chain.
  const configured = provider.credentialConfigured;
  const enableVar = provider.enableEnvVar;
  const envOptedOut = !provider.enabled && !provider.enabledOverridden;
  const primaryEnvVar = provider.auth.envVars?.[0];

  const status = !provider.enabled ? (
    <span className="flex shrink-0 items-center gap-1 text-2xs text-ink-faint">
      <span className="h-1.5 w-1.5 rounded-full bg-zinc-500" />
      off
    </span>
  ) : configured ? (
    // Key surfaces carry the masked hint inside the input; only OAuth/CLI
    // surfaces (no input) keep it here.
    supportsApiKey ? (
      <span className="flex shrink-0 items-center gap-1 text-2xs text-emerald-700 dark:text-emerald-300">
        <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
        connected
      </span>
    ) : (
      <span className="flex min-w-0 items-center gap-1 text-2xs text-emerald-700 dark:text-emerald-300">
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />
        <span className="truncate">
          {credential?.hint ? `${credential.hint} · ` : ''}
          {credentialSourceText(provider, credential)}
        </span>
      </span>
    )
  ) : (
    <span className="flex shrink-0 items-center gap-1 text-2xs text-amber-700 dark:text-amber-300">
      <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
      no key
    </span>
  );

  const title = onTitleClick ? (
    <button
      type="button"
      onClick={onTitleClick}
      title={`Open ${provider.displayName} in its provider detail`}
      className="shrink-0 text-13 font-semibold text-ink underline-offset-2 transition hover:text-ink-soft hover:underline"
    >
      {provider.displayName}
    </button>
  ) : (
    <h3 className="shrink-0 text-13 font-semibold text-ink">{provider.displayName}</h3>
  );

  return (
    <section className="rounded-xl border border-edge bg-panel/40 p-3.5" data-surface={provider.id}>
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
        {title}
        <span className="shrink-0 rounded-full bg-ink/10 px-1.5 py-px text-2xs font-medium uppercase tracking-wide text-ink-mute">
          {providerMethodLabel(provider)}
        </span>
        {status}
        <span className="ml-auto flex shrink-0 items-center gap-2">
          {provider.enabledOverridden && !toggling && (
            <button
              type="button"
              onClick={() => void onResetEnabled(provider)}
              className="text-2xs text-ink-faint underline-offset-2 transition hover:text-ink-soft hover:underline"
            >
              reset
            </button>
          )}
          <Toggle
            checked={provider.enabled}
            disabled={toggling || envOptedOut}
            onChange={(next) => void onSetEnabled(provider, next)}
            label={`${provider.displayName} enabled`}
          />
        </span>
      </div>

      {showSummary && (provider.summary || provider.models.length > 0) && (
        <p className="mt-1.5 text-xs text-ink-mute">
          {provider.summary}
          {provider.models.length > 0 && (
            <span className="text-ink-faint">
              {' '}
              · {provider.models.length} model{provider.models.length === 1 ? '' : 's'}
            </span>
          )}
        </p>
      )}

      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void onTest(provider)}
          disabled={test?.status === 'testing' || !provider.enabled}
          title={
            provider.enabled
              ? 'Runs a tiny real generation through this surface'
              : 'Enable this surface first'
          }
          className={actionButtonClass}
        >
          {test?.status === 'testing' ? 'Testing…' : 'Test'}
        </button>
        {test?.status === 'ok' && (
          <span className="text-xs text-emerald-600 dark:text-emerald-400" title={test.message}>
            ✓ {elapsedText(test.elapsedMs)}
          </span>
        )}
        {supportsApiKey && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (keyValue.trim()) {
                void onSaveKey(provider, keyValue.trim());
                setKeyValue('');
              }
            }}
            className="flex min-w-40 flex-1 items-center gap-1.5"
          >
            <input
              type={showKey ? 'text' : 'password'}
              autoComplete="off"
              spellCheck={false}
              value={keyValue}
              onChange={(event) => setKeyValue(event.target.value)}
              placeholder={
                configured
                  ? `${credential?.hint ?? 'configured'} · ${credentialSourceText(provider, credential)} — paste to replace`
                  : primaryEnvVar
                    ? `${primaryEnvVar} value`
                    : 'API key / session token'
              }
              className="min-w-0 flex-1 rounded-md border border-edge bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink-soft placeholder:text-ink-faint focus:border-edge-strong"
            />
            {primaryEnvVar && (
              <button
                type="button"
                aria-label={`Copy ${primaryEnvVar}`}
                title={`Copy ${primaryEnvVar}`}
                onClick={async () => {
                  if (await copyText(primaryEnvVar)) {
                    setCopiedEnv(true);
                    window.setTimeout(() => setCopiedEnv(false), 1500);
                  }
                }}
                className="shrink-0 rounded-md p-1.5 text-ink-mute transition hover:bg-ink/5 hover:text-ink"
              >
                {copiedEnv ? (
                  <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                  </svg>
                ) : (
                  <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                    <rect x="9" y="9" width="11" height="11" rx="2" />
                    <path strokeLinecap="round" d="M5 15V5a2 2 0 012-2h10" />
                  </svg>
                )}
              </button>
            )}
            <button
              type="button"
              aria-label={showKey ? 'Hide the pasted value' : 'Show the pasted value'}
              onClick={() => setShowKey((visible) => !visible)}
              className="shrink-0 rounded-md p-1.5 text-ink-mute transition hover:bg-ink/5 hover:text-ink"
            >
              {showKey ? (
                <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                  <path strokeLinecap="round" d="M3 3l18 18M10.5 10.7a2.3 2.3 0 003.2 3.2M7.4 7.6C5.2 8.9 3.7 10.8 3 12c1.5 2.6 5 6 9 6 1.6 0 3.1-.5 4.4-1.2m2.3-1.7c.9-.9 1.7-2 2.3-3.1-1.5-2.6-5-6-9-6-.6 0-1.2.1-1.8.2" />
                </svg>
              ) : (
                <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                  <path strokeLinecap="round" d="M3 12c1.5-2.6 5-6 9-6s7.5 3.4 9 6c-1.5 2.6-5 6-9 6s-7.5-3.4-9-6z" />
                  <circle cx="12" cy="12" r="2.3" />
                </svg>
              )}
            </button>
            <button
              type="submit"
              disabled={busy || keyValue.trim().length === 0}
              className="shrink-0 rounded-md bg-btn px-2.5 py-1.5 text-xs font-semibold text-btn-ink transition hover:bg-btn/90 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Save
            </button>
          </form>
        )}
        {supportsOAuth && (
          <button
            type="button"
            onClick={() => void onStartOAuth(provider)}
            disabled={busy}
            className="shrink-0 rounded-md border border-edge-strong bg-ink/10 px-2.5 py-1.5 text-xs font-semibold text-ink transition hover:border-ink-mute disabled:cursor-wait disabled:opacity-50"
          >
            {busy ? 'Waiting for sign-in…' : 'Sign in ↗'}
          </button>
        )}
        {provider.auth.preferred === 'external' && cli && (
          <div className="min-w-40 flex-1">
            <CommandChip command={cli} inline />
          </div>
        )}
        {setup && (
          <a
            href={setup.url}
            target="_blank"
            rel="noreferrer"
            title={setup.label}
            className="shrink-0 text-xs text-ink-mute underline-offset-2 transition hover:text-ink hover:underline"
          >
            Get key ↗
          </a>
        )}
        {docs && (
          <a
            href={docs}
            target="_blank"
            rel="noreferrer"
            title={`${provider.displayName} setup guide`}
            className="shrink-0 text-xs text-ink-mute underline-offset-2 transition hover:text-ink hover:underline"
          >
            Guide ↗
          </a>
        )}
      </div>

      {test?.status === 'ok' && test.detail && (
        <p className="mt-1.5 text-2xs text-ink-faint" title={test.detail}>
          {test.detail}
        </p>
      )}
      {test?.status === 'error' && (
        <p className="mt-1.5 break-words text-xs leading-relaxed text-red-600 dark:text-red-300">
          ✗ {test.message}
        </p>
      )}
      {error && (
        <p className="mt-1.5 break-words text-xs leading-relaxed text-red-600 dark:text-red-300">
          {error}
        </p>
      )}

      {envOptedOut && (
        <p className="mt-2 flex flex-wrap items-center gap-1.5 text-2xs text-ink-faint">
          off in .env{enableVar ? <> · set <EnvVarChip name={`${enableVar}=true`} /> and restart</> : null}
        </p>
      )}

      {runtimeCredential && (
        <button
          type="button"
          onClick={() => void onRemoveKey(provider)}
          disabled={busy}
          className="mt-1.5 text-2xs text-ink-faint underline-offset-2 transition hover:text-red-600 dark:hover:text-red-300 hover:underline"
        >
          remove saved key
        </button>
      )}

      {manualLogin && (
        <p className="mt-2 text-xs leading-relaxed text-amber-700 dark:text-amber-300">
          Your browser blocked the automatic tab.{' '}
          <a href={manualLogin} target="_blank" rel="noreferrer" className="underline underline-offset-2">
            Open the {provider.displayName} sign-in page ↗
          </a>
        </p>
      )}
    </section>
  );
}
