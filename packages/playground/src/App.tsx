import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { GatewayClient } from './api/client';
import { buildThreadMessages, runComparison, runSingleModel } from './comparison/runner';
import type { ComparisonTurn } from './comparison/runner';
import { ConnectScreen } from './components/ConnectScreen';
import { ModelSidebar } from './components/ModelSidebar';
import { PromptComposer, type GenerationParams } from './components/PromptComposer';
import { TopBar } from './components/TopBar';
import { TurnView } from './components/TurnView';
import { useGateway } from './hooks/useGateway';
import { useSelection } from './hooks/useSelection';
import { CompanyIcon } from './ui/brand-icons';
import { companyAvatarClass, providerCompany } from './ui/providers';

/** Providers whose chat endpoints map the reasoning-effort knob. */
function modelSupportsEffort(modelId: string): boolean {
  return (
    modelId.startsWith('deepseek/') ||
    modelId.startsWith('kimi/') ||
    modelId.startsWith('nim/')
  );
}

interface ConnectRoute {
  open: boolean;
  provider?: string;
}

/**
 * The Connect screen is an overlay, but its state lives in the URL
 * (?connect=<provider>) so deep links work ("Connect →" in the sidebar),
 * browser-back closes it, and a refresh keeps it open. Parsing is guarded —
 * history/location are absent under SSR render tests.
 */
function readConnectRoute(): ConnectRoute {
  try {
    const param = new URLSearchParams(window.location.search).get('connect');
    return param === null ? { open: false } : { open: true, provider: param || undefined };
  } catch {
    return { open: false };
  }
}

function hasConnectParam(): boolean {
  try {
    return new URLSearchParams(window.location.search).has('connect');
  } catch {
    return false;
  }
}

export default function App() {
  const client = useMemo(() => new GatewayClient(), []);
  const gateway = useGateway(client);

  const availableModelIds = useMemo(
    () => gateway.providers.flatMap((provider) => provider.models.map((model) => model.id)),
    [gateway.providers]
  );
  const providersById = useMemo(
    () => new Map(gateway.providers.map((provider) => [provider.id, provider])),
    [gateway.providers]
  );
  const modelsById = useMemo(() => {
    const map = new Map<string, string>();
    for (const provider of gateway.providers) {
      for (const model of provider.models) {
        map.set(model.id, provider.id);
      }
    }
    return map;
  }, [gateway.providers]);

  const [selected, toggleModel, setSelected] = useSelection(availableModelIds);
  const [turns, setTurns] = useState<ComparisonTurn[]>([]);
  const [running, setRunning] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [connect, setConnect] = useState<ConnectRoute>(readConnectRoute);
  const turnSeq = useRef(0);

  const openConnect = useCallback((provider?: string) => {
    try {
      window.history.pushState(null, '', provider ? `?connect=${encodeURIComponent(provider)}` : '?connect');
    } catch {
      // No history (SSR tests) — the overlay still opens for this render.
    }
    setConnect({ open: true, provider });
  }, []);

  const closeConnect = useCallback(() => {
    setConnect({ open: false });
    try {
      if (hasConnectParam()) {
        // Replace (not push) so forward can't resurrect the overlay.
        window.history.replaceState(null, '', window.location.pathname);
      }
    } catch {
      // No history — nothing to clean up.
    }
  }, []);

  // Browser-back/forward while the overlay is open syncs it with the URL.
  useEffect(() => {
    const onPopState = () => setConnect(readConnectRoute());
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const applyRun = useCallback((turnId: number, run: ComparisonTurn['runs'][number]) => {
    setTurns((current) =>
      current.map((turn) =>
        turn.id === turnId
          ? {
              ...turn,
              runs: turn.runs.map((candidate) =>
                candidate.modelId === run.modelId ? run : candidate
              )
            }
          : turn
      )
    );
  }, []);

  const runPrompt = useCallback(
    async (prompt: string, system: string | undefined, params: GenerationParams) => {
      if (running || selected.length === 0 || !prompt.trim()) {
        return;
      }

      const priorTurns = turns;
      const turn: ComparisonTurn = {
        id: ++turnSeq.current,
        prompt: prompt.trim(),
        system,
        startedAt: Date.now(),
        runs: selected.map((modelId) => ({
          modelId,
          status: 'running' as const,
          startedAt: Date.now()
        }))
      };
      setTurns([...priorTurns, turn]);
      setRunning(true);

      try {
        await runComparison(
          selected,
          (modelId) => ({
            model: modelId,
            messages: [
              ...buildThreadMessages(priorTurns, modelId),
              { role: 'user', content: turn.prompt }
            ],
            system: turn.system,
            temperature: params.temperature,
            maxTokens: params.maxTokens,
            // Only models whose provider maps the knob carry the field; Auto
            // (empty selection) leaves `reasoningEffort` off every request.
            ...(modelSupportsEffort(modelId) && params.reasoningEffort
              ? { reasoningEffort: params.reasoningEffort }
              : {})
          }),
          (request, onDelta) => client.streamGenerate(request, onDelta),
          (run) => applyRun(turn.id, run),
          undefined,
          (modelId, content) =>
            applyRun(turn.id, {
              modelId,
              status: 'running' as const,
              startedAt: turn.startedAt,
              content
            })
        );
      } finally {
        setRunning(false);
      }
    },
    [turns, selected, running, client, applyRun]
  );

  const retryRun = useCallback(
    async (turnId: number, modelId: string) => {
      const turnIndex = turns.findIndex((turn) => turn.id === turnId);
      if (turnIndex === -1 || running) {
        return;
      }
      const turn = turns[turnIndex];
      const priorTurns = turns.slice(0, turnIndex);
      const startedAt = Date.now();

      applyRun(turnId, { modelId, status: 'running', startedAt });
      const run = await runSingleModel(
        {
          model: modelId,
          messages: [
            ...buildThreadMessages(priorTurns, modelId),
            { role: 'user', content: turn.prompt }
          ],
          system: turn.system
        },
        (request, onDelta) =>
          client.streamGenerate(request, (content) => {
            applyRun(turnId, { modelId, status: 'running', startedAt, content });
            onDelta(content);
          })
      );
      applyRun(turnId, run);
    },
    [turns, running, client, applyRun]
  );

  const selectVisible = useCallback((modelIds: string[]) => {
    setSelected(modelIds);
  }, [setSelected]);

  const unauthorized = gateway.unauthorized;
  const selectedChips = selected.map((modelId) => ({
    modelId,
    provider: modelsById.get(modelId) ?? modelId.split('/')[0]
  }));
  const unconfiguredCount = gateway.providers.filter(
    (provider) => provider.enabled && !provider.credentialConfigured
  ).length;

  return (
    // App shell: the sidebar is a full-height left column — when expanded it
    // runs alongside the top header, which spans only the content area.
    <div className="relative flex h-screen overflow-hidden">
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-20 bg-black/50 lg:hidden"
          aria-hidden
          onClick={() => setSidebarOpen(false)}
        />
      )}
      {sidebarOpen && (
        <ModelSidebar
          providers={gateway.providers}
          selected={selected}
          onToggleModel={toggleModel}
          onSelectModels={selectVisible}
          onClear={() => setSelected([])}
          onOpenConnect={openConnect}
        />
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar
          sidebarOpen={sidebarOpen}
          onToggleSidebar={() => setSidebarOpen((open) => !open)}
          selected={selectedChips}
          onRemoveModel={toggleModel}
          onClearModels={() => setSelected([])}
          onOpenConnect={() => openConnect()}
          unconfiguredCount={unconfiguredCount}
        />

        {unauthorized && (
          <GatewayKeyBanner
            gatewayKey={gateway.gatewayKey}
            onSave={(key) => {
              gateway.setGatewayKey(key);
              void gateway.refresh();
            }}
          />
        )}

        {!unauthorized && gateway.loadError && (
          <p className="bg-red-500/10 px-4 py-2 text-center text-xs text-red-700 dark:text-red-300">
            Could not reach the gateway: {gateway.loadError}
          </p>
        )}

        <div className="relative flex min-h-0 flex-1">
          <main className="flex min-w-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6">
            <div className="mx-auto max-w-[100rem] space-y-10">
              {turns.length === 0 ? (
                <EmptyState
                  loading={gateway.loading}
                  hasProviders={gateway.providers.length > 0}
                  providers={gateway.providers.filter((provider) => provider.credentialConfigured)}
                  unconfiguredCount={unconfiguredCount}
                  onOpenConnect={() => openConnect()}
                />
              ) : (
                turns.map((turn) => (
                  <TurnView
                    key={turn.id}
                    turn={turn}
                    providersById={providersById}
                    onRetry={retryRun}
                    retryDisabled={running}
                  />
                ))
              )}
            </div>
          </div>

          <PromptComposer
            selectedCount={selected.length}
            running={running}
            hasHistory={turns.length > 0}
            supportsEffort={selected.some(modelSupportsEffort)}
            onRun={(prompt, system, params) => void runPrompt(prompt, system, params)}
            onNewComparison={() => setTurns([])}
          />
        </main>
        </div>
      </div>

      {connect.open && (
        <ConnectScreen
          client={client}
          providers={gateway.providers}
          credentials={gateway.credentials}
          persistence={gateway.persistence}
          initialProvider={connect.provider}
          onClose={closeConnect}
          onRefresh={() => gateway.refresh()}
        />
      )}
    </div>
  );
}

function GatewayKeyBanner({
  gatewayKey,
  onSave
}: {
  gatewayKey: string;
  onSave: (key: string) => void;
}) {
  const [key, setKey] = useState(gatewayKey);

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onSave(key.trim());
      }}
      className="flex items-center gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs text-amber-800 dark:text-amber-200"
    >
      <span>This gateway requires a key (AGGREGATOR_API_KEYS is configured).</span>
      <input
        type="text"
        value={key}
        onChange={(event) => setKey(event.target.value)}
        placeholder="Gateway key"
        className="ml-auto w-56 rounded-md border border-amber-500/30 bg-canvas px-2 py-1 font-mono text-xs text-ink placeholder:text-ink-faint focus:border-amber-400/60"
      />
      <button
        type="submit"
        className="rounded-md bg-amber-400/90 px-2.5 py-1 font-semibold text-zinc-900 transition hover:bg-amber-300"
      >
        Save
      </button>
    </form>
  );
}

function EmptyState({
  loading,
  hasProviders,
  providers,
  unconfiguredCount,
  onOpenConnect
}: {
  loading: boolean;
  hasProviders: boolean;
  providers: { id: string }[];
  unconfiguredCount: number;
  onOpenConnect: () => void;
}) {
  return (
    <div className="flex min-h-[55vh] flex-col items-center justify-center gap-5 text-center">
      {providers.length > 0 && (
        <div className="flex items-center -space-x-1.5">
          {[...new Map(providers.map((provider) => {
            const company = providerCompany(provider.id);
            return [company.id, company];
          })).values()].map((company) => (
            <span
              key={company.id}
              title={company.displayName}
              className={`flex h-8 w-8 select-none items-center justify-center rounded-lg ring-2 ring-canvas ${companyAvatarClass(company)}`}
            >
              <CompanyIcon company={company.id} className="h-4 w-4" />
            </span>
          ))}
        </div>
      )}
      <div>
        <h2 className="text-xl font-semibold tracking-tight text-ink">
          Compare models side by side
        </h2>
        {loading ? (
          <p className="mt-2 text-sm text-ink-mute">Loading providers…</p>
        ) : (
          <ol className="mt-3 space-y-1 text-sm text-ink-mute">
            <li>Pick models in the sidebar — search, filter, or star favorites.</li>
            <li>Type one prompt below; it runs on every selected model in parallel.</li>
            <li>Compare answers, response time, and token throughput per column.</li>
          </ol>
        )}
      </div>
      {!loading && unconfiguredCount > 0 && (
        <button
          type="button"
          onClick={onOpenConnect}
          className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2 text-xs font-medium text-amber-800 dark:text-amber-200 transition hover:bg-amber-500/20"
        >
          Connect providers · {unconfiguredCount} missing credential{unconfiguredCount === 1 ? '' : 's'}
        </button>
      )}
      {!hasProviders && !loading && (
        <p className="max-w-md text-xs text-ink-faint">
          No providers are configured yet — see the{' '}
          <a href="/docs/keys-and-tokens" target="_blank" rel="noreferrer" className="underline hover:text-ink-soft">
            keys &amp; tokens guide
          </a>{' '}
          to set up OpenAI, Claude, or Z.AI credentials.
        </p>
      )}
    </div>
  );
}
