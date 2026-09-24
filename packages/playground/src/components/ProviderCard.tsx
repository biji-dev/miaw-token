import { useState } from 'react';
import type { CredentialInfo, ProviderInfo } from '@miaw-token/ai';
import { copyText } from '../utils/clipboard';
import {
  providerAvatarClass,
  providerEnableVar,
  providerLinks,
  providerMethodLabel,
  providerMonogram
} from '../ui/providers';

export interface TestState {
  status: 'testing' | 'ok' | 'error';
  message?: string;
  elapsedMs?: number;
}

export interface ProviderCardProps {
  provider: ProviderInfo;
  credential: CredentialInfo | undefined;
  busy: boolean;
  manualLogin: string | undefined;
  test: TestState | undefined;
  onStartOAuth: () => void;
  onSaveKey: (value: string) => void;
  onRemoveKey: () => void;
  onTest: () => void;
}

/** One-click copy chip for a terminal command. */
export function CommandChip({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);

  return (
    <button
      type="button"
      title={`Copy: ${command}`}
      onClick={async () => {
        if (await copyText(command)) {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        }
      }}
      className="group flex w-full items-center gap-2 rounded-md border border-edge bg-canvas px-2.5 py-1.5 text-left transition hover:border-edge-strong"
    >
      <span className="select-none font-mono text-2xs text-ink-faint">$</span>
      <code className="min-w-0 flex-1 truncate font-mono text-2xs text-ink-soft">{command}</code>
      <span className="shrink-0 text-2xs text-ink-faint transition group-hover:text-ink-soft">
        {copied ? 'copied ✓' : 'copy'}
      </span>
    </button>
  );
}

/**
 * One provider connection card: status first (what works right now), then the
 * actions. Unconfigured cards show every setup path visibly (OAuth, key
 * input, CLI command, console link); configured cards lead with Test and fold
 * the key/CLI management into a disclosure.
 */
export function ProviderCard({
  provider,
  credential,
  busy,
  manualLogin,
  test,
  onStartOAuth,
  onSaveKey,
  onRemoveKey,
  onTest
}: ProviderCardProps) {
  const [keyValue, setKeyValue] = useState('');
  const supportsOAuth = provider.auth.oauth?.flow === 'authorization-code-pkce';
  const supportsApiKey = provider.auth.methods.includes('api-key');
  const runtimeCredential = credential?.source === 'api';
  const { docs, cli, setup } = providerLinks(provider.id);
  // The catalog is the source of truth — external auth (Codex CLI) counts as
  // configured even though nothing sits in the credential chain.
  const configured = provider.credentialConfigured;

  const keyForm = supportsApiKey ? (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (keyValue.trim()) {
          onSaveKey(keyValue.trim());
          setKeyValue('');
        }
      }}
      className="flex gap-2"
    >
      <input
        type="text"
        autoComplete="off"
        spellCheck={false}
        value={keyValue}
        onChange={(event) => setKeyValue(event.target.value)}
        placeholder={provider.auth.envVars?.length ? `${provider.auth.envVars[0]} value` : 'API key'}
        className="min-w-0 flex-1 rounded-lg border border-edge bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink-soft placeholder:text-ink-faint focus:border-edge-strong"
      />
      <button
        type="submit"
        disabled={busy || keyValue.trim().length === 0}
        className="shrink-0 rounded-lg bg-btn px-2.5 py-1.5 text-xs font-semibold text-btn-ink transition hover:bg-btn/90 disabled:cursor-not-allowed disabled:opacity-40"
      >
        Save
      </button>
    </form>
  ) : null;

  return (
    <section className="rounded-xl border border-edge bg-panel/60 p-3.5">
      <header className="flex items-center gap-2">
        <span
          className={`flex h-6 w-6 shrink-0 select-none items-center justify-center rounded-md text-2xs font-semibold ring-1 ring-inset ${providerAvatarClass(provider.id)}`}
        >
          {providerMonogram(provider.id)}
        </span>
        <div className="min-w-0">
          <h3 className="truncate text-13 font-semibold text-ink">{provider.displayName}</h3>
          <p className="text-2xs uppercase tracking-wide text-ink-faint">
            {providerMethodLabel(provider)}
          </p>
        </div>
        {!provider.enabled ? (
          <span
            className="ml-auto shrink-0 rounded-full bg-ink/10 px-2 py-0.5 text-2xs text-ink-mute"
            title={`Set ${providerEnableVar(provider.id)}=true in .env and restart the gateway`}
          >
            disabled
          </span>
        ) : configured ? (
          <span className="ml-auto flex shrink-0 items-center gap-1 text-2xs text-emerald-600 dark:text-emerald-400">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
            {credential?.hint ??
              (provider.auth.preferred === 'external' ? 'owned by CLI' : 'configured')}
            {credential?.source && <span className="text-ink-faint">· {credential.source}</span>}
          </span>
        ) : (
          <span className="ml-auto flex shrink-0 items-center gap-1 text-2xs text-amber-600 dark:text-amber-400">
            <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
            no key
          </span>
        )}
      </header>

      {!provider.enabled ? (
        <p className="mt-3 text-xs leading-relaxed text-ink-faint">
          Opted out via <code className="font-mono">{providerEnableVar(provider.id)}=false</code> in
          .env — flip it to true and restart the gateway to use this provider.
        </p>
      ) : !configured ? (
        <div className="mt-3 space-y-2">
          {supportsOAuth && (
            <button
              type="button"
              onClick={onStartOAuth}
              disabled={busy}
              className="w-full rounded-lg border border-edge-strong bg-ink/10 px-3 py-1.5 text-xs font-semibold text-ink transition hover:border-ink-mute disabled:cursor-wait disabled:opacity-50"
            >
              {busy ? 'Waiting for sign-in…' : `Sign in with ${provider.displayName} ↗`}
            </button>
          )}
          {keyForm}
          {cli && <CommandChip command={cli} />}
          {(setup || docs) && (
            <p className="flex flex-wrap gap-x-3 text-xs">
              {setup && (
                <a
                  href={setup.url}
                  target="_blank"
                  rel="noreferrer"
                  className="text-ink-mute underline-offset-2 transition hover:text-ink hover:underline"
                >
                  {setup.label} ↗
                </a>
              )}
              {docs && (
                <a
                  href={docs}
                  target="_blank"
                  rel="noreferrer"
                  className="text-ink-faint underline-offset-2 transition hover:text-ink-soft hover:underline"
                >
                  guide ↗
                </a>
              )}
            </p>
          )}
        </div>
      ) : (
        <div className="mt-3 space-y-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onTest}
              disabled={test?.status === 'testing'}
              className="rounded-lg border border-edge-strong bg-ink/10 px-3 py-1.5 text-xs font-semibold text-ink transition hover:border-ink-mute disabled:cursor-wait disabled:opacity-50"
            >
              {test?.status === 'testing' ? 'Testing…' : 'Test'}
            </button>
            {supportsOAuth && (
              <button
                type="button"
                onClick={onStartOAuth}
                disabled={busy}
                className="rounded-lg px-2 py-1.5 text-xs text-ink-mute underline-offset-2 transition hover:text-ink hover:underline disabled:cursor-wait disabled:opacity-50"
              >
                {busy ? 'Waiting for sign-in…' : 'sign in again ↗'}
              </button>
            )}
            {test?.status === 'ok' && (
              <span className="min-w-0 flex-1 truncate text-xs text-emerald-600 dark:text-emerald-400" title={test.message}>
                ✓ works · {elapsedText(test.elapsedMs)}
                {test.message ? ` · "${test.message}"` : ''}
              </span>
            )}
            {test?.status === 'error' && (
              <span className="min-w-0 flex-1 truncate text-xs text-red-600 dark:text-red-300" title={test.message}>
                ✗ {test.message}
              </span>
            )}
          </div>
          <details className="group rounded-lg border border-edge/70 bg-canvas/50 px-2.5 py-1.5">
            <summary className="cursor-pointer select-none text-xs text-ink-mute transition hover:text-ink-soft">
              Key &amp; setup
            </summary>
            <div className="mt-2 space-y-2">
              {keyForm}
              {provider.auth.preferred === 'external' && cli && <CommandChip command={cli} />}
              {runtimeCredential && (
                <button
                  type="button"
                  onClick={onRemoveKey}
                  disabled={busy}
                  className="text-xs text-ink-faint underline-offset-2 transition hover:text-red-600 dark:hover:text-red-300 hover:underline"
                >
                  remove saved key
                </button>
              )}
            </div>
          </details>
        </div>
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

function elapsedText(ms: number | undefined): string {
  if (ms === undefined) {
    return '—';
  }
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}
