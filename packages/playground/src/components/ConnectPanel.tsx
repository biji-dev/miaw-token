import { useEffect, useRef, useState } from 'react';
import type { CredentialInfo, ProviderId, ProviderInfo } from '@miaw-token/ai';
import { GatewayClient } from '../api/client';
import { copyText } from '../utils/clipboard';
import { providerBadgeClass, providerEnableVar, providerMethodLabel } from '../ui/providers';

export interface ConnectPanelProps {
  client: GatewayClient;
  providers: ProviderInfo[];
  credentials: CredentialInfo[];
  onClose: () => void;
  onRefresh: () => void | Promise<void>;
}

const DOCS_LINKS: Record<string, string> = {
  openai: '/docs/keys-and-tokens',
  anthropic: '/docs/claude-oauth',
  codex: '/docs/codex-subscription',
  'openai-subscription': '/docs/openai-chatgpt-subscription',
  'zai-subscription': '/docs/zai-subscription',
  'zai-web': '/docs/zai-web'
};

/** Terminal equivalents of the panel actions, for anything the browser can't finish. */
const CLI_COMMANDS: Record<string, string> = {
  openai: 'npm run setup openai',
  anthropic: 'npm run setup claude',
  'openai-subscription': 'npm run setup chatgpt',
  'zai-subscription': 'npm run setup zai',
  'zai-web': 'npm run setup zai-web',
  codex: 'codex login'
};

/** Where the credential itself comes from, when it's a console or repo. */
const SETUP_LINKS: Record<string, { label: string; url: string }> = {
  openai: { label: 'Get an OpenAI API key', url: 'https://platform.openai.com/api-keys' },
  'zai-subscription': {
    label: 'Create a Coding Plan key',
    url: 'https://z.ai/manage-apikey/apikey-list'
  },
  'zai-web': {
    label: 'GLM-Free-API sidecar',
    url: 'https://github.com/izaart95-jpg/GLM-Free-API'
  }
};

/**
 * Provider connection panel: one card per provider with its live credential
 * status and the fastest way to obtain a credential — a browser OAuth sign-in
 * where the gateway supports it, an API-key form otherwise, and setup notes
 * for external credentials (codex CLI, zai-web sidecar).
 */
export function ConnectPanel({ client, providers, credentials, onClose, onRefresh }: ConnectPanelProps) {
  const [busyProvider, setBusyProvider] = useState<string>();
  const [error, setError] = useState<string>();
  // When the browser blocks the sign-in popup, the URL is surfaced as a link.
  const [manualLogin, setManualLogin] = useState<{ provider: string; url: string }>();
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
          const fresh = await client.listCredentials();
          const configured = fresh.some((entry) => entry.provider === provider.id && entry.configured);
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

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end bg-black/60"
      role="dialog"
      aria-label="Connect providers"
      onClick={onClose}
    >
      <div
        className="h-full w-full max-w-md overflow-y-auto border-l border-zinc-800 bg-zinc-950 shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-zinc-800 bg-zinc-950/95 px-4 py-3 backdrop-blur">
          <div>
            <h2 className="text-sm font-semibold tracking-tight">Connect providers</h2>
            <p className="text-[11px] text-zinc-500">
              Sign in or paste keys — then run comparisons across every provider.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close connect panel"
            className="rounded-md p-1.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
          >
            <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path strokeLinecap="round" d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>

        {error && (
          <p className="mx-4 mt-3 rounded-md bg-red-500/10 px-3 py-2 text-xs text-red-300">{error}</p>
        )}

        <div className="space-y-3 p-4">
          {providers.map((provider) => (
            <ProviderCard
              key={provider.id}
              provider={provider}
              credential={credentialFor(provider.id)}
              busy={busyProvider === provider.id}
              manualLogin={manualLogin?.provider === provider.id ? manualLogin.url : undefined}
              onStartOAuth={() => void startOAuth(provider)}
              onSaveKey={(value) => void saveApiKey(provider, value)}
              onRemoveKey={() => void removeApiKey(provider.id)}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

interface ProviderCardProps {
  provider: ProviderInfo;
  credential: CredentialInfo | undefined;
  busy: boolean;
  manualLogin: string | undefined;
  onStartOAuth: () => void;
  onSaveKey: (value: string) => void;
  onRemoveKey: () => void;
}

/** One-click copy chip for a terminal command. */
function CommandChip({ command }: { command: string }) {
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
      className="group flex w-full items-center gap-2 rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-left transition hover:border-zinc-600"
    >
      <span className="select-none font-mono text-[11px] text-zinc-600">$</span>
      <code className="min-w-0 flex-1 truncate font-mono text-[11px] text-zinc-300">{command}</code>
      <span className="shrink-0 text-[10px] text-zinc-500 transition group-hover:text-zinc-200">
        {copied ? 'copied ✓' : 'copy'}
      </span>
    </button>
  );
}

function ProviderCard({
  provider,
  credential,
  busy,
  manualLogin,
  onStartOAuth,
  onSaveKey,
  onRemoveKey
}: ProviderCardProps) {
  const [keyValue, setKeyValue] = useState('');
  const supportsOAuth = provider.auth.oauth?.flow === 'authorization-code-pkce';
  const supportsApiKey = provider.auth.methods.includes('api-key');
  const runtimeCredential = credential?.source === 'api';
  const docsLink = DOCS_LINKS[provider.id];
  const cliCommand = CLI_COMMANDS[provider.id];
  const setupLink = SETUP_LINKS[provider.id];

  return (
    <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-3.5">
      <header className="flex items-center gap-2">
        <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${providerBadgeClass(provider.id)}`}>
          {provider.displayName}
        </span>
        <span className="shrink-0 rounded border border-zinc-700/70 bg-zinc-800/60 px-1 py-px text-[9px] font-medium uppercase tracking-wide text-zinc-400">
          {providerMethodLabel(provider)}
        </span>
        {!provider.enabled ? (
          <span className="ml-auto rounded-full bg-zinc-800 px-2 py-0.5 text-[10px] text-zinc-400">
            disabled
          </span>
        ) : provider.credentialConfigured ? (
          <span className="ml-auto flex items-center gap-1 text-[10px] text-emerald-400">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
            {credential?.hint ??
              (provider.auth.preferred === 'external' ? 'owned by CLI' : 'configured')}
            {credential?.source && <span className="text-zinc-500">· {credential.source}</span>}
          </span>
        ) : (
          <span className="ml-auto flex items-center gap-1 text-[10px] text-amber-400">
            <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
            no credential
          </span>
        )}
      </header>

      <p className="mt-2 text-xs leading-relaxed text-zinc-400">{provider.description}</p>

      {!provider.enabled && provider.id !== 'openai' && provider.id !== 'anthropic' && (
        <p className="mt-2 rounded-md bg-zinc-800/60 px-2.5 py-1.5 text-[11px] text-zinc-400">
          Disabled in <code className="font-mono">.env</code> ({providerEnableVar(provider.id)}=false). Set it
          to <code className="font-mono">true</code> (or remove the line) and restart the gateway.
        </p>
      )}

      <div className="mt-3 space-y-2">
        {supportsOAuth && (
          <div className="space-y-1.5">
            <button
              type="button"
              onClick={onStartOAuth}
              disabled={busy}
              className="w-full rounded-lg border border-zinc-600 bg-zinc-800/70 px-3 py-1.5 text-xs font-semibold text-zinc-100 transition hover:border-zinc-400 disabled:cursor-wait disabled:opacity-50"
            >
              {busy ? 'Waiting for sign-in…' : `Sign in with ${provider.displayName} ↗`}
            </button>
            {busy && (
              <p className="text-[10px] leading-relaxed text-zinc-500">
                A sign-in tab opened in your browser. Complete it there — this page refreshes the
                status automatically.
              </p>
            )}
            {manualLogin && (
              <p className="text-[11px] leading-relaxed text-amber-300">
                Your browser blocked the automatic tab.{' '}
                <a
                  href={manualLogin}
                  target="_blank"
                  rel="noreferrer"
                  className="underline underline-offset-2"
                >
                  Open the {provider.displayName} sign-in page ↗
                </a>
              </p>
            )}
          </div>
        )}

        {supportsApiKey && (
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
              placeholder={
                provider.auth.envVars?.length
                  ? `${provider.auth.envVars[0]} value`
                  : 'API key'
              }
              className="min-w-0 flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 font-mono text-xs text-zinc-200 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none"
            />
            <button
              type="submit"
              disabled={busy || keyValue.trim().length === 0}
              className="shrink-0 rounded-lg bg-zinc-100 px-2.5 py-1.5 text-xs font-semibold text-zinc-900 transition hover:bg-white disabled:cursor-not-allowed disabled:opacity-40"
            >
              Save
            </button>
          </form>
        )}

        {supportsApiKey && (
          <div className="flex items-center justify-between text-[10px] leading-relaxed text-zinc-500">
            <span>
              {runtimeCredential
                ? 'Runtime credential — remove to fall back to env/OS sources.'
                : 'Env alternative: ' + (provider.auth.envVars?.join(', ') ?? '—') + '.'}
            </span>
            {runtimeCredential && (
              <button
                type="button"
                onClick={onRemoveKey}
                disabled={busy}
                className="shrink-0 rounded px-1.5 py-0.5 text-zinc-400 underline-offset-2 transition hover:text-red-300 hover:underline"
              >
                remove
              </button>
            )}
          </div>
        )}

        {provider.id === 'codex' && (
          <p className="rounded-md bg-zinc-800/60 px-2.5 py-1.5 text-[11px] leading-relaxed text-zinc-400">
            Authentication lives inside the Codex CLI — run <code className="font-mono">codex login</code> in a
            terminal; miaw-token picks it up automatically.
          </p>
        )}

        {provider.id === 'zai-web' && (
          <p className="rounded-md bg-zinc-800/60 px-2.5 py-1.5 text-[11px] leading-relaxed text-zinc-400">
            Needs the local GLM-Free-API sidecar plus your chat.z.ai session — the setup wizard (
            <code className="font-mono">npm run setup zai-web</code>) configures both.
          </p>
        )}

        {(cliCommand || setupLink) && (
          <div className="space-y-1.5 pt-0.5">
            {setupLink && (
              <a
                href={setupLink.url}
                target="_blank"
                rel="noreferrer"
                className="block text-[11px] text-zinc-400 underline-offset-2 transition hover:text-zinc-200 hover:underline"
              >
                {setupLink.label} ↗
              </a>
            )}
            {cliCommand && (
              <>
                <p className="text-[10px] uppercase tracking-wider text-zinc-600">
                  {provider.id === 'zai-web' || provider.id === 'codex'
                    ? 'set up in a terminal'
                    : 'or set up in a terminal'}
                </p>
                <CommandChip command={cliCommand} />
              </>
            )}
          </div>
        )}
      </div>

      {docsLink && (
        <a
          href={docsLink}
          target="_blank"
          rel="noreferrer"
          className="mt-2.5 inline-block text-[11px] text-zinc-500 underline-offset-2 transition hover:text-zinc-300 hover:underline"
        >
          Setup guide ↗
        </a>
      )}
    </section>
  );
}
