import { useEffect, useRef, useState } from 'react';
import type { CredentialInfo, ProviderId, ProviderInfo } from '@miaw-token/ai';
import { GatewayClient, type CredentialsPersistence } from '../api/client';
import { copyText } from '../utils/clipboard';
import { providerBadgeClass, providerEnableVar, providerMethodLabel } from '../ui/providers';

export interface ConnectPanelProps {
  client: GatewayClient;
  providers: ProviderInfo[];
  credentials: CredentialInfo[];
  persistence: CredentialsPersistence;
  onClose: () => void;
  onRefresh: () => void | Promise<void>;
}

const DOCS_LINKS: Record<string, string> = {
  openai: '/docs/keys-and-tokens',
  anthropic: '/docs/claude-oauth',
  codex: '/docs/codex-subscription',
  'openai-subscription': '/docs/openai-chatgpt-subscription',
  'zai-subscription': '/docs/zai-subscription',
  'zai-web': '/docs/zai-web',
  'qwen-web': '/docs/qwen-web',
  'chatgpt-web': '/docs/chatgpt-web',
  'gemini-web': '/docs/gemini-web',
  qwencloud: '/docs/qwencloud',
  'qwencloud-web': '/docs/qwencloud-web'
};

/** Terminal equivalents of the panel actions, for anything the browser can't finish. */
const CLI_COMMANDS: Record<string, string> = {
  openai: 'npm run setup openai',
  anthropic: 'npm run setup claude',
  'openai-subscription': 'npm run setup chatgpt',
  'zai-subscription': 'npm run setup zai',
  'zai-web': 'npm run setup zai-web',
  'qwen-web': 'npm run setup qwen-web',
  'chatgpt-web': 'npm run setup chatgpt-web',
  'gemini-web': 'npm run setup gemini-web',
  qwencloud: 'npm run setup qwencloud',
  'qwencloud-web': 'npm run setup qwencloud-web',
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
  },
  'qwen-web': {
    label: 'Log in to Qwen Chat',
    url: 'https://chat.qwen.ai'
  },
  'chatgpt-web': {
    label: 'Log in to ChatGPT',
    url: 'https://chatgpt.com'
  },
  'gemini-web': {
    label: 'Log in to Gemini',
    url: 'https://gemini.google.com'
  },
  qwencloud: {
    label: 'Create a QwenCloud API key',
    url: 'https://home.qwencloud.com/api-keys'
  },
  'qwencloud-web': {
    label: 'Log in to QwenCloud',
    url: 'https://home.qwencloud.com'
  }
};

interface TestState {
  status: 'testing' | 'ok' | 'error';
  message?: string;
  elapsedMs?: number;
}

/**
 * Provider connection panel: one simple card per provider — set up (key input,
 * OAuth sign-in, CLI command, provider page) or manage (test it, change the
 * key) — with the local-persistence status of keys set here.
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
        className="h-full w-full max-w-md overflow-y-auto border-l border-zinc-800 bg-zinc-950 shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-zinc-800 bg-zinc-950/95 px-4 py-3 backdrop-blur">
          <div>
            <h2 className="text-sm font-semibold tracking-tight">Connect providers</h2>
            <p className="text-[11px] text-zinc-500">
              {persistence.persistent
                ? 'Keys set here are saved encrypted on this machine.'
                : 'Heads up: keys set here live in memory until MIAW_CREDENTIALS_DB_PASSPHRASE is set.'}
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

interface ProviderCardProps {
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

function ProviderCard({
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
  const docsLink = DOCS_LINKS[provider.id];
  const cliCommand = CLI_COMMANDS[provider.id];
  const setupLink = SETUP_LINKS[provider.id];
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
  ) : null;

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
            disabled — {providerEnableVar(provider.id)}=false
          </span>
        ) : configured ? (
          <span className="ml-auto flex items-center gap-1 text-[10px] text-emerald-400">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
            {credential?.hint ??
              (provider.auth.preferred === 'external' ? 'owned by CLI' : 'configured')}
            {credential?.source && <span className="text-zinc-500">· {credential.source}</span>}
          </span>
        ) : (
          <span className="ml-auto flex items-center gap-1 text-[10px] text-amber-400">
            <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
            no key
          </span>
        )}
      </header>

      {!configured && (
        <div className="mt-3 space-y-2">
          {supportsOAuth && (
            <button
              type="button"
              onClick={onStartOAuth}
              disabled={busy}
              className="w-full rounded-lg border border-zinc-600 bg-zinc-800/70 px-3 py-1.5 text-xs font-semibold text-zinc-100 transition hover:border-zinc-400 disabled:cursor-wait disabled:opacity-50"
            >
              {busy ? 'Waiting for sign-in…' : `Sign in with ${provider.displayName} ↗`}
            </button>
          )}
          {keyForm}
          {cliCommand && <CommandChip command={cliCommand} />}
          {(setupLink || docsLink) && (
            <p className="flex flex-wrap gap-x-3 text-[11px]">
              {setupLink && (
                <a
                  href={setupLink.url}
                  target="_blank"
                  rel="noreferrer"
                  className="text-zinc-400 underline-offset-2 transition hover:text-zinc-200 hover:underline"
                >
                  {setupLink.label} ↗
                </a>
              )}
              {docsLink && (
                <a
                  href={docsLink}
                  target="_blank"
                  rel="noreferrer"
                  className="text-zinc-500 underline-offset-2 transition hover:text-zinc-300 hover:underline"
                >
                  guide ↗
                </a>
              )}
            </p>
          )}
        </div>
      )}

      {configured && (
        <div className="mt-3 space-y-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onTest}
              disabled={test?.status === 'testing'}
              className="rounded-lg border border-zinc-600 bg-zinc-800/70 px-3 py-1.5 text-xs font-semibold text-zinc-100 transition hover:border-zinc-400 disabled:cursor-wait disabled:opacity-50"
            >
              {test?.status === 'testing' ? 'Testing…' : 'Test'}
            </button>
            {supportsOAuth && (
              <button
                type="button"
                onClick={onStartOAuth}
                disabled={busy}
                className="rounded-lg px-2 py-1.5 text-xs text-zinc-400 underline-offset-2 transition hover:text-zinc-100 hover:underline disabled:cursor-wait disabled:opacity-50"
              >
                {busy ? 'Waiting for sign-in…' : 'sign in again ↗'}
              </button>
            )}
            {test?.status === 'ok' && (
              <span className="text-[11px] text-emerald-400">
                ✓ works · {elapsedText(test.elapsedMs)}
                {test.message ? ` · "${test.message}"` : ''}
              </span>
            )}
            {test?.status === 'error' && (
              <span className="min-w-0 flex-1 truncate text-[11px] text-red-300" title={test.message}>
                ✗ {test.message}
              </span>
            )}
          </div>
          {keyForm}
          {provider.auth.preferred === 'external' && cliCommand && <CommandChip command={cliCommand} />}
          {runtimeCredential && (
            <button
              type="button"
              onClick={onRemoveKey}
              disabled={busy}
              className="text-[11px] text-zinc-500 underline-offset-2 transition hover:text-red-300 hover:underline"
            >
              remove saved key
            </button>
          )}
        </div>
      )}

      {manualLogin && (
        <p className="mt-2 text-[11px] leading-relaxed text-amber-300">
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
