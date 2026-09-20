import { describe, expect, it, vi } from 'vitest';
import type { AiGenerateResult } from '@miaw-token/ai';
import { buildThreadMessages, fastestRun, runComparison, runSingleModel } from './runner';
import type { ComparisonTurn, GenerateCall, ModelRun } from './runner';

function fakeTiming() {
  let now = 0;
  return {
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    }
  };
}

function result(overrides: Partial<AiGenerateResult> = {}): AiGenerateResult {
  return {
    id: 'gen_1',
    object: 'ai.generation',
    created: 1,
    model: 'openai/gpt-5.5',
    provider: 'openai',
    content: 'Hello!',
    usage: { inputTokens: 10, outputTokens: 5 },
    finishReason: 'stop',
    ...overrides
  };
}

describe('runSingleModel', () => {
  it('captures content, usage, and timing on success', async () => {
    const timing = fakeTiming();
    const call = vi.fn(async () => {
      timing.advance(1500);
      return result();
    });

    const run = await runSingleModel({ model: 'openai/gpt-5.5', prompt: 'hi' }, call, timing);

    expect(run).toEqual({
      modelId: 'openai/gpt-5.5',
      status: 'done',
      content: 'Hello!',
      elapsedMs: 1500,
      usage: { inputTokens: 10, outputTokens: 5 },
      finishReason: 'stop'
    });
  });

  it('captures the error message and timing on failure', async () => {
    const timing = fakeTiming();
    const call = vi.fn(async () => {
      timing.advance(40);
      throw new Error('Provider unavailable');
    });

    const run = await runSingleModel({ model: 'zai/glm-5.3', prompt: 'hi' }, call, timing);

    expect(run.status).toBe('error');
    expect(run.errorMessage).toBe('Provider unavailable');
    expect(run.elapsedMs).toBe(40);
  });

  it('stringifies non-error rejections', async () => {
    const call = vi.fn(async () => {
      throw 'plain string failure';
    });

    const run = await runSingleModel({ model: 'm', prompt: 'hi' }, call, fakeTiming());

    expect(run.errorMessage).toBe('plain string failure');
  });
});

describe('runComparison', () => {
  it('runs every model and reports each finished run through onUpdate', async () => {
    const timing = fakeTiming();
    const updates: ModelRun[] = [];
    const call: GenerateCall = async (request) => {
      timing.advance(request.model.length * 100);
      return result({ model: request.model, content: `reply from ${request.model}` });
    };

    const runs = await runComparison(
      ['a-model', 'another-model'],
      (modelId) => ({ model: modelId, prompt: 'hi' }),
      call,
      (run) => updates.push(run),
      timing
    );

    expect(runs.map((run) => run.modelId).sort()).toEqual(['a-model', 'another-model']);
    expect(runs.every((run) => run.status === 'done')).toBe(true);
    expect(updates).toHaveLength(2);
  });

  it('isolates failures to the failing model', async () => {
    const call: GenerateCall = async (request) => {
      if (request.model === 'bad-model') {
        throw new Error('no credential');
      }
      return result({ model: request.model });
    };

    const runs = await runComparison(
      ['good-model', 'bad-model'],
      (modelId) => ({ model: modelId, prompt: 'hi' }),
      call,
      undefined,
      fakeTiming()
    );

    const good = runs.find((run) => run.modelId === 'good-model');
    const bad = runs.find((run) => run.modelId === 'bad-model');
    expect(good?.status).toBe('done');
    expect(bad?.status).toBe('error');
    expect(bad?.errorMessage).toBe('no credential');
  });

  it('builds a per-model request (threads can differ per model)', async () => {
    const seen: string[][] = [];
    const call: GenerateCall = async (request) => {
      seen.push(request.messages?.map((message) => message.role) ?? []);
      return result({ model: request.model });
    };

    await runComparison(
      ['m1', 'm2'],
      (modelId) => ({
        model: modelId,
        messages:
          modelId === 'm1'
            ? [
                { role: 'user', content: 'q' },
                { role: 'assistant', content: 'a' },
                { role: 'user', content: 'next' }
              ]
            : [{ role: 'user', content: 'next' }]
      }),
      call,
      undefined,
      fakeTiming()
    );

    expect(seen).toEqual([
      ['user', 'assistant', 'user'],
      ['user']
    ]);
  });
});

describe('fastestRun', () => {
  it('picks the fastest successful run only', () => {
    const runs: ModelRun[] = [
      { modelId: 'slow', status: 'done', elapsedMs: 3000 },
      { modelId: 'failed-fast', status: 'error', elapsedMs: 10 },
      { modelId: 'fast', status: 'done', elapsedMs: 900 }
    ];

    expect(fastestRun(runs)?.modelId).toBe('fast');
  });

  it('returns undefined without successful runs', () => {
    expect(fastestRun([{ modelId: 'x', status: 'error', elapsedMs: 5 }])).toBeUndefined();
    expect(fastestRun([])).toBeUndefined();
  });
});

describe('buildThreadMessages', () => {
  it('pairs each prompt with the model own successful reply', () => {
    const turns: ComparisonTurn[] = [
      {
        id: 1,
        prompt: 'first',
        startedAt: 0,
        runs: [
          { modelId: 'm1', status: 'done', content: 'r1' },
          { modelId: 'm2', status: 'done', content: 'r2' }
        ]
      },
      {
        id: 2,
        prompt: 'second',
        startedAt: 1,
        runs: [
          { modelId: 'm1', status: 'error', errorMessage: 'boom' },
          { modelId: 'm2', status: 'done', content: 'r2b' }
        ]
      }
    ];

    expect(buildThreadMessages(turns, 'm1')).toEqual([
      { role: 'user', content: 'first' },
      { role: 'assistant', content: 'r1' },
      { role: 'user', content: 'second' }
    ]);
    expect(buildThreadMessages(turns, 'm2')).toEqual([
      { role: 'user', content: 'first' },
      { role: 'assistant', content: 'r2' },
      { role: 'user', content: 'second' },
      { role: 'assistant', content: 'r2b' }
    ]);
  });
});
