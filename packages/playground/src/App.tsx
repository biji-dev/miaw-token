import { useCallback, useMemo, useRef, useState } from 'react';
import { GatewayClient } from './api/client';
import { buildThreadMessages, runComparison, runSingleModel } from './comparison/runner';
import type { ComparisonTurn } from './comparison/runner';
import { ConnectPanel } from './components/ConnectPanel';
import { ModelSidebar } from './components/ModelSidebar';
import { PromptComposer } from './components/PromptComposer';
import { TopBar } from './components/TopBar';
import { TurnView } from './components/TurnView';
import { useGateway } from './hooks/useGateway';
import { useSelection } from './hooks/useSelection';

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
  const [connectOpen, setConnectOpen] = useState(false);
  const turnSeq = useRef(0);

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
    async (prompt: string, system: string | undefined) => {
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
            system: turn.system
          }),
          (request) => client.generate(request),
          (run) => applyRun(turn.id, run)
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

      applyRun(turnId, { modelId, status: 'running', startedAt: Date.now() });
      const run = await runSingleModel(
        {
          model: modelId,
          messages: [
            ...buildThreadMessages(priorTurns, modelId),
            { role: 'user', content: turn.prompt }
          ],
          system: turn.system
        },
        (request) => client.generate(request)
      );
      applyRun(turnId, run);
    },
    [turns, running, client, applyRun]
  );

  const selectAll = useCallback(() => {
    setSelected(
      gateway.providers
        .filter((provider) => provider.enabled)
        .flatMap((provider) => provider.models.map((model) => model.id))
    );
  }, [gateway.providers, setSelected]);

  const unauthorized = gateway.unauthorized;
  const selectedChips = selected.map((modelId) => ({
    modelId,
    provider: modelsById.get(modelId) ?? modelId.split('/')[0]
  }));
  const unconfiguredCount = gateway.providers.filter(
    (provider) => provider.enabled && !provider.credentialConfigured
  ).length;

  return (
    <div className="flex h-screen flex-col overflow-hidden">
      <TopBar
        sidebarOpen={sidebarOpen}
        onToggleSidebar={() => setSidebarOpen((open) => !open)}
        selected={selectedChips}
        onRemoveModel={toggleModel}
        onOpenConnect={() => setConnectOpen(true)}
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
        <p className="bg-red-500/10 px-4 py-2 text-center text-xs text-red-300">
          Could not reach the gateway: {gateway.loadError}
        </p>
      )}

      <div className="flex min-h-0 flex-1">
        {sidebarOpen && (
          <ModelSidebar
            providers={gateway.providers}
            selected={selected}
            onToggleModel={toggleModel}
            onSelectAll={selectAll}
            onClear={() => setSelected([])}
          />
        )}

        <main className="flex min-w-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6">
            <div className="mx-auto max-w-[100rem] space-y-10">
              {turns.length === 0 ? (
                <EmptyState
                  loading={gateway.loading}
                  hasProviders={gateway.providers.length > 0}
                  unconfiguredCount={unconfiguredCount}
                  onOpenConnect={() => setConnectOpen(true)}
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
            onRun={(prompt, system) => void runPrompt(prompt, system)}
            onNewComparison={() => setTurns([])}
          />
        </main>
      </div>

      {connectOpen && (
        <ConnectPanel
          client={client}
          providers={gateway.providers}
          credentials={gateway.credentials}
          persistence={gateway.persistence}
          onClose={() => setConnectOpen(false)}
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
      className="flex items-center gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs text-amber-200"
    >
      <span>This gateway requires a key (AGGREGATOR_API_KEYS is configured).</span>
      <input
        type="password"
        value={key}
        onChange={(event) => setKey(event.target.value)}
        placeholder="Gateway key"
        className="ml-auto w-56 rounded-md border border-amber-500/30 bg-zinc-950 px-2 py-1 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-amber-400/60 focus:outline-none"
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
  unconfiguredCount,
  onOpenConnect
}: {
  loading: boolean;
  hasProviders: boolean;
  unconfiguredCount: number;
  onOpenConnect: () => void;
}) {
  return (
    <div className="flex min-h-[50vh] flex-col items-center justify-center gap-4 text-center">
      <div className="rounded-2xl border border-zinc-800 bg-zinc-900/60 px-8 py-10">
        <h2 className="text-lg font-semibold tracking-tight text-zinc-100">
          Compare models side by side
        </h2>
        {loading ? (
          <p className="mt-2 max-w-md text-sm text-zinc-400">Loading providers…</p>
        ) : (
          <ol className="mt-4 space-y-1.5 text-left text-sm text-zinc-400">
            <li>1. Pick models in the sidebar — across OpenAI, Claude, Z.AI and more.</li>
            <li>2. Type one prompt below; it runs on every selected model in parallel.</li>
            <li>3. Compare answers, response time, and token throughput per column.</li>
          </ol>
        )}
        {!loading && unconfiguredCount > 0 && (
          <button
            type="button"
            onClick={onOpenConnect}
            className="mt-4 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs font-medium text-amber-200 transition hover:bg-amber-500/20"
          >
            Connect providers · {unconfiguredCount} missing credential{unconfiguredCount === 1 ? '' : 's'}
          </button>
        )}
        {!hasProviders && !loading && (
          <p className="mt-4 max-w-md text-xs text-zinc-500">
            No providers are configured yet — see the{' '}
            <a href="/docs/keys-and-tokens" target="_blank" rel="noreferrer" className="underline hover:text-zinc-300">
              keys &amp; tokens guide
            </a>{' '}
            to set up OpenAI, Claude, or Z.AI credentials.
          </p>
        )}
      </div>
    </div>
  );
}
