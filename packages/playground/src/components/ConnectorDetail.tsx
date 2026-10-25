import { useState } from 'react';
import type { CredentialInfo, ProviderInfo } from '@miaw-token/ai';
import { ProviderLogo } from '../ui/brand-icons';
import { providerKindLabel, providerLinks, providerMethodLabel } from '../ui/providers';
import { CommandChip, EnvVarChip } from './CommandChip';
import { Toggle } from './Toggle';

export interface TestState {
  status: 'testing' | 'ok' | 'error';
  message?: string;
  /** Extra success line (e.g. OpenRouter per-key credit status). */
  detail?: string;
  elapsedMs?: number;
}

export interface ConnectorDetailProps {
  provider: ProviderInfo;
  credential: CredentialInfo | undefined;
  busy: boolean;
  toggling: boolean;
  manualLogin: string | undefined;
  test: TestState | undefined;
  error: string | undefined;
  onBack: () => void;
  onStartOAuth: () => void;
  onSaveKey: (value: string) => void;
  onRemoveKey: () => void;
  onTest: () => void;
  onSetEnabled: (enabled: boolean) => void;
  onResetEnabled: () => void;
}

const actionButtonClass =
  'shrink-0 rounded-md border border-edge-strong bg-ink/10 px-2.5 py-1.5 text-xs font-medium text-ink transition hover:border-ink-mute disabled:cursor-wait disabled:opacity-50';

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="shrink-0 w-20 pt-0.5 text-2xs font-semibold uppercase tracking-wide text-ink-faint">
      {children}
    </h3>
  );
}

/**
 * The right pane of the Connect screen: everything about one connector —
 * what it is, how to set it up (key form / OAuth / CLI, with the console
 * link and the .env alternative), its credential status, a live test, and
 * the runtime enable toggle. Sections are stacked label-left/content-right
 * so scanning a long detail stays easy.
 */
export function ConnectorDetail({
  provider,
  credential,
  busy,
  toggling,
  manualLogin,
  test,
  error,
  onBack,
  onStartOAuth,
  onSaveKey,
  onRemoveKey,
  onTest,
  onSetEnabled,
  onResetEnabled
}: ConnectorDetailProps) {
  const [keyValue, setKeyValue] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const supportsOAuth = provider.auth.oauth?.flow === 'authorization-code-pkce';
  const supportsApiKey = provider.auth.methods.includes('api-key');
  const runtimeCredential = credential?.source === 'api';
  const { docs, cli, setup, refresh } = providerLinks(provider.id);
  // The catalog is the source of truth — external auth (Codex CLI) counts as
  // configured even though nothing sits in the credential chain.
  const configured = provider.credentialConfigured;
  const enableVar = provider.enableEnvVar;
  const envOptedOut = !provider.enabled && !provider.enabledOverridden;
  const primaryEnvVar = provider.auth.envVars?.[0];

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col" data-testid="connector-detail">
      <div className="flex items-center gap-2 border-b border-edge px-4 py-3 lg:px-6">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back to connector list"
          className="rounded-md p-1.5 text-ink-mute transition hover:bg-ink/5 hover:text-ink lg:hidden"
        >
          <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M15 6l-6 6 6 6" />
          </svg>
        </button>
        <ProviderLogo provider={provider.id} box="h-9 w-9 rounded-lg" />
        <div className="min-w-0">
          <h2 className="truncate text-sm font-semibold tracking-tight text-ink">
            {provider.displayName}
          </h2>
          <div className="flex flex-wrap items-center gap-1.5 text-2xs text-ink-faint">
            <span className="rounded-full bg-ink/10 px-1.5 py-0.5 font-medium text-ink-mute">
              {providerKindLabel(provider)}
            </span>
            <span>{providerMethodLabel(provider)}</span>
            <span aria-hidden>·</span>
            <span className="truncate font-mono">{provider.id}</span>
          </div>
        </div>
        <span
          className={`ml-auto flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-2xs font-medium ${
            !provider.enabled
              ? 'border-zinc-500/30 bg-ink/10 text-ink-mute'
              : configured
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
          }`}
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              !provider.enabled ? 'bg-zinc-500' : configured ? 'bg-emerald-500' : 'bg-amber-500'
            }`}
          />
          {!provider.enabled ? 'disabled' : configured ? 'connected' : 'needs setup'}
        </span>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl space-y-5 px-4 py-5 lg:px-6">
          {error && (
            <p className="rounded-md bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300">
              {error}
            </p>
          )}

          {provider.description && (
            <section className="flex gap-4">
              <SectionLabel>About</SectionLabel>
              <p className="min-w-0 flex-1 text-13 leading-relaxed text-ink-mute">
                {provider.description}
              </p>
            </section>
          )}

          <section className="flex gap-4">
            <SectionLabel>Set up</SectionLabel>
            <div className="min-w-0 flex-1 space-y-3">
              {configured && (
                <p className="text-xs leading-relaxed text-ink-faint">
                  Credential configured — paste a new value below to rotate it.
                </p>
              )}

              {supportsApiKey && (
                <div className="space-y-1.5">
                  {setup && (
                    <p className="text-xs">
                      <span className="mr-1.5 inline-flex h-4 w-4 items-center justify-center rounded-full bg-ink/10 text-2xs font-semibold text-ink-mute">
                        1
                      </span>
                      <a
                        href={setup.url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-ink-mute underline-offset-2 transition hover:text-ink hover:underline"
                      >
                        {setup.label} ↗
                      </a>
                    </p>
                  )}
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (keyValue.trim()) {
                        onSaveKey(keyValue.trim());
                        setKeyValue('');
                      }
                    }}
                    className="flex min-w-0 items-center gap-2"
                  >
                    <input
                      type={showKey ? 'text' : 'password'}
                      autoComplete="off"
                      spellCheck={false}
                      value={keyValue}
                      onChange={(event) => setKeyValue(event.target.value)}
                      placeholder={primaryEnvVar ? `${primaryEnvVar} value` : 'API key / session token'}
                      className="min-w-0 flex-1 rounded-md border border-edge bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink-soft placeholder:text-ink-faint focus:border-edge-strong"
                    />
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
                      className="shrink-0 rounded-md bg-btn px-3 py-1.5 text-xs font-semibold text-btn-ink transition hover:bg-btn/90 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      Save
                    </button>
                  </form>
                </div>
              )}

              {supportsOAuth && (
                <button
                  type="button"
                  onClick={onStartOAuth}
                  disabled={busy}
                  className="w-full rounded-lg border border-edge-strong bg-ink/10 px-3 py-2 text-xs font-semibold text-ink transition hover:border-ink-mute disabled:cursor-wait disabled:opacity-50"
                >
                  {busy ? 'Waiting for sign-in…' : `Sign in with ${provider.displayName} ↗`}
                </button>
              )}

              {provider.auth.preferred === 'external' && cli && (
                <div>
                  <p className="pb-0.5 text-2xs text-ink-faint">Login / refresh (credentials stay in the CLI):</p>
                  <CommandChip command={cli} />
                </div>
              )}

              {provider.auth.oauth?.note && supportsOAuth && (
                <p className="text-2xs leading-relaxed text-ink-faint">{provider.auth.oauth.note}</p>
              )}

              {provider.auth.envVars && provider.auth.envVars.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 text-2xs text-ink-faint">
                  <span>or set in .env:</span>
                  {provider.auth.envVars.map((name) => (
                    <EnvVarChip key={name} name={name} />
                  ))}
                </div>
              )}

              {docs && (
                <a
                  href={docs}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-block text-2xs text-ink-faint underline-offset-2 transition hover:text-ink-soft hover:underline"
                >
                  Full setup guide ↗
                </a>
              )}
            </div>
          </section>

          <section className="flex gap-4">
            <SectionLabel>Status</SectionLabel>
            <div className="min-w-0 flex-1 space-y-1.5 text-xs">
              {configured ? (
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-emerald-700 dark:text-emerald-300">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                  {credential?.hint ??
                    (provider.auth.preferred === 'external' ? 'owned by the CLI' : 'configured')}
                  {credential?.source && (
                    <span className="text-ink-faint">
                      · source: {credential.source === 'api' ? 'saved here' : credential.source}
                    </span>
                  )}
                </p>
              ) : provider.enabled ? (
                <p className="flex items-center gap-2 text-amber-700 dark:text-amber-300">
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                  no credential configured yet
                </p>
              ) : (
                <p className="flex items-center gap-2 text-ink-faint">
                  <span className="h-1.5 w-1.5 rounded-full bg-zinc-500" />
                  disabled — enable it to use this connector
                </p>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={onTest}
                  disabled={test?.status === 'testing' || !provider.enabled}
                  title={
                    provider.enabled
                      ? 'Runs a tiny real generation through this connector'
                      : 'Enable the connector first'
                  }
                  className={actionButtonClass}
                >
                  {test?.status === 'testing' ? 'Testing…' : 'Test connection'}
                </button>
                {runtimeCredential && (
                  <button
                    type="button"
                    onClick={onRemoveKey}
                    disabled={busy}
                    className="text-2xs text-ink-faint underline-offset-2 transition hover:text-red-600 dark:hover:text-red-300 hover:underline"
                  >
                    remove saved key
                  </button>
                )}
              </div>

              {test?.status === 'ok' && (
                <p className="text-xs text-emerald-600 dark:text-emerald-400" title={test.message}>
                  ✓ works · {elapsedText(test.elapsedMs)}
                  {test.message ? ` · "${test.message}"` : ''}
                </p>
              )}
              {test?.status === 'ok' && test.detail && (
                <p className="text-2xs text-ink-faint" title={test.detail}>
                  {test.detail}
                </p>
              )}
              {test?.status === 'error' && (
                <p className="text-xs leading-relaxed text-red-600 dark:text-red-300">{test.message}</p>
              )}
            </div>
          </section>

          <section className="flex gap-4">
            <SectionLabel>Enabled</SectionLabel>
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="flex items-center gap-2.5">
                <Toggle
                  checked={provider.enabled}
                  disabled={toggling || envOptedOut}
                  onChange={onSetEnabled}
                  label={`${provider.displayName} enabled`}
                />
                <span className="text-xs text-ink-mute">
                  {toggling
                    ? 'applying…'
                    : provider.enabled
                      ? 'on'
                      : envOptedOut
                        ? 'off'
                        : 'off'}
                </span>
                {provider.enabledOverridden && !toggling && (
                  <button
                    type="button"
                    onClick={onResetEnabled}
                    className="text-2xs text-ink-faint underline-offset-2 transition hover:text-ink-soft hover:underline"
                  >
                    reset to .env default
                  </button>
                )}
              </div>
              {envOptedOut ? (
                <p className="text-2xs leading-relaxed text-ink-faint">
                  Construction opted out in .env — the toggle can't override this.{' '}
                  {enableVar && (
                    <>
                      Set <code className="font-mono">{enableVar}=true</code> and restart the gateway.{' '}
                      <EnvVarChip name={`${enableVar}=true`} />
                    </>
                  )}
                </p>
              ) : (
                <p className="text-2xs leading-relaxed text-ink-faint">
                  {provider.enabledOverridden
                    ? 'Set on this gateway (provider-state.json) — no restart needed.'
                    : 'Following the .env default. Switching it off here hides its models and refuses its calls until you switch it back.'}
                </p>
              )}
            </div>
          </section>

          <section className="flex gap-4">
            <SectionLabel>Advanced</SectionLabel>
            <div className="min-w-0 flex-1">
              <button
                type="button"
                onClick={() => setAdvancedOpen((open) => !open)}
                className="flex items-center gap-1 text-2xs text-ink-faint transition hover:text-ink-soft"
              >
                <svg
                  className={`h-3 w-3 transition-transform ${advancedOpen ? '' : '-rotate-90'}`}
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.4"
                >
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 9l6 6 6-6" />
                </svg>
                {advancedOpen ? 'hide' : 'show'}
              </button>
              {advancedOpen && (
                <dl className="mt-2 space-y-2.5 text-2xs text-ink-mute">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <dt className="text-ink-faint">Capabilities:</dt>
                    {provider.capabilities.map((capability) => (
                      <dd
                        key={capability}
                        className="rounded-full bg-ink/10 px-1.5 py-0.5 font-mono text-2xs"
                      >
                        {capability}
                      </dd>
                    ))}
                  </div>
                  <div className="flex flex-wrap items-baseline gap-1.5">
                    <dt className="text-ink-faint">Models:</dt>
                    <dd>
                      {provider.models.length} registered{' '}
                      {provider.models.length > 0 && (
                        <span className="text-ink-faint">
                          ({provider.models[0].id}
                          {provider.models.length > 1 ? ' …' : ''})
                        </span>
                      )}
                    </dd>
                  </div>
                  {enableVar && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <dt className="text-ink-faint">Env gate:</dt>
                      <dd>
                        <EnvVarChip name={enableVar} />
                      </dd>
                    </div>
                  )}
                  {cli && provider.auth.preferred !== 'external' && (
                    <div className="flex flex-col gap-1">
                      <dt className="text-ink-faint">Terminal equivalent:</dt>
                      <dd>
                        <CommandChip command={cli} />
                      </dd>
                    </div>
                  )}
                  {refresh && configured && (
                    <div className="flex flex-col gap-1">
                      <dt className="text-ink-faint">Refresh the token:</dt>
                      <dd>
                        <CommandChip command={refresh} />
                      </dd>
                    </div>
                  )}
                </dl>
              )}
            </div>
          </section>

          {manualLogin && (
            <p className="rounded-md bg-amber-500/10 px-3 py-2 text-xs leading-relaxed text-amber-800 dark:text-amber-200">
              Your browser blocked the automatic tab.{' '}
              <a href={manualLogin} target="_blank" rel="noreferrer" className="underline underline-offset-2">
                Open the {provider.displayName} sign-in page ↗
              </a>
            </p>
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
