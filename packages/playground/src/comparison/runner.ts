import type { AiGenerateRequest, AiGenerateResult, ChatMessage } from '@miaw-token/ai';

export type RunStatus = 'running' | 'done' | 'error';

/** One model's outcome within a comparison turn. */
export interface ModelRun {
  modelId: string;
  status: RunStatus;
  content?: string;
  errorMessage?: string;
  /** Wall-clock request duration in ms (client-measured). */
  elapsedMs?: number;
  /** Wall-clock start (Date.now()) set for optimistic/retry runs; drives the live ticker. */
  startedAt?: number;
  usage?: { inputTokens?: number; outputTokens?: number };
  finishReason?: string | null;
}

/** One prompt broadcast to every selected model. */
export interface ComparisonTurn {
  id: number;
  prompt: string;
  system?: string;
  /** Wall-clock start (Date.now()) used for the live elapsed ticker. */
  startedAt: number;
  runs: ModelRun[];
}

/**
 * A generation call. `onDelta` receives the cumulative response content as it
 * streams in; the returned result carries the final content + usage.
 */
export type GenerateCall = (
  request: AiGenerateRequest,
  onDelta: (content: string) => void
) => Promise<AiGenerateResult>;

export interface RunTiming {
  now(): number;
}

const defaultTiming: RunTiming = { now: () => performance.now() };

/**
 * Runs the request against one model and normalizes success/failure into a
 * ModelRun with client-measured timing. Never rejects. Streaming deltas are
 * forwarded through `onDelta` while the run is in flight.
 */
export async function runSingleModel(
  request: AiGenerateRequest,
  call: GenerateCall,
  timing: RunTiming = defaultTiming,
  onDelta?: (content: string) => void
): Promise<ModelRun> {
  const startedAt = timing.now();
  try {
    const result = await call(request, onDelta ?? (() => undefined));
    return {
      modelId: request.model,
      status: 'done',
      content: result.content,
      elapsedMs: timing.now() - startedAt,
      usage: result.usage
        ? { inputTokens: result.usage.inputTokens, outputTokens: result.usage.outputTokens }
        : undefined,
      finishReason: result.finishReason
    };
  } catch (error) {
    return {
      modelId: request.model,
      status: 'error',
      errorMessage: error instanceof Error ? error.message : String(error),
      elapsedMs: timing.now() - startedAt
    };
  }
}

/**
 * Fans one comparison out to every selected model in parallel — simultaneous
 * dispatch keeps the timing comparison fair. Emits each finished ModelRun
 * through onUpdate and streaming content through onDelta; resolves once every
 * model settled.
 */
export async function runComparison(
  modelIds: string[],
  requestFor: (modelId: string) => AiGenerateRequest,
  call: GenerateCall,
  onUpdate?: (run: ModelRun) => void,
  timing: RunTiming = defaultTiming,
  onDelta?: (modelId: string, content: string) => void
): Promise<ModelRun[]> {
  return Promise.all(
    modelIds.map(async (modelId) => {
      const run = await runSingleModel(
        requestFor(modelId),
        call,
        timing,
        onDelta && ((content: string) => onDelta(modelId, content))
      );
      onUpdate?.(run);
      return run;
    })
  );
}

/** The fastest successful run of a turn, for the summary strip. */
export function fastestRun(runs: ModelRun[]): ModelRun | undefined {
  return runs
    .filter((run) => run.status === 'done' && typeof run.elapsedMs === 'number')
    .reduce<ModelRun | undefined>(
      (fastest, run) =>
        fastest === undefined || (run.elapsedMs ?? Infinity) < (fastest.elapsedMs ?? Infinity)
          ? run
          : fastest,
      undefined
    );
}

/**
 * Rebuilds a model's conversation for the next turn: every earlier prompt plus
 * that model's own successful replies (failed turns stay single-turn).
 */
export function buildThreadMessages(turns: ComparisonTurn[], modelId: string): ChatMessage[] {
  const messages: ChatMessage[] = [];
  for (const turn of turns) {
    messages.push({ role: 'user', content: turn.prompt });
    const run = turn.runs.find((candidate) => candidate.modelId === modelId);
    if (run?.status === 'done' && run.content) {
      messages.push({ role: 'assistant', content: run.content });
    }
  }
  return messages;
}
