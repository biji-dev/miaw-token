import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CodexCliProvider,
  formatCodexChatPrompt,
  formatCodexResponsePrompt,
  type CodexCommandRequest
} from './codex-provider.js';

describe('Codex prompt formatting', () => {
  it('formats chat messages into a single Codex prompt', () => {
    expect(
      formatCodexChatPrompt([
        { role: 'system', content: 'Be terse.' },
        { role: 'user', content: 'Say hello.' },
        { role: 'assistant', content: 'Hello.' },
        { role: 'user', content: 'Say bye.' }
      ])
    ).toContain('[SYSTEM]\nBe terse.\n\n[USER]\nSay hello.\n\n[ASSISTANT]\nHello.\n\n[USER]\nSay bye.');
  });

  it('formats Responses string input into a single Codex prompt', () => {
    expect(formatCodexResponsePrompt('Write a haiku.')).toContain('Write a haiku.');
  });

  it('formats Responses message input through the chat prompt formatter', () => {
    expect(formatCodexResponsePrompt([{ role: 'user', content: 'Summarize this.' }])).toContain(
      '[USER]\nSummarize this.'
    );
  });

  it('renders Responses tool items as labeled text instead of dropping them', () => {
    expect(
      formatCodexResponsePrompt([
        { role: 'user', content: 'What is the weather?' },
        { type: 'function_call', call_id: 'call_1', name: 'get_weather', arguments: '{"city":"Oslo"}' },
        { type: 'function_call_output', call_id: 'call_1', output: 'Sunny, 12°C' }
      ])
    ).toContain(
      '[USER]\nWhat is the weather?\n\n' +
        '[FUNCTION_CALL get_weather (call_id call_1)]\n{"city":"Oslo"}\n\n' +
        '[FUNCTION_CALL_OUTPUT (call_id call_1)]\nSunny, 12°C'
    );
  });
});

describe('CodexCliProvider', () => {
  let tempDir: string | undefined;

  afterEach(async () => {
    vi.restoreAllMocks();
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
      tempDir = undefined;
    }
  });

  it('runs codex exec and returns the final output for Responses requests', async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'miaw-codex-test-'));
    const runner = vi.fn(async (request: CodexCommandRequest) => {
      await writeFile(request.outputPath, 'hello from codex\n');
    });
    const provider = new CodexCliProvider({
      runner,
      tempDir,
      randomUUID: () => 'test-id'
    });

    const response = await provider.responses({
      model: 'gpt-5.5',
      providerModel: 'gpt-5.5',
      input: 'Say hello.'
    });

    expect(response).toEqual({
      id: 'codex_test-id',
      model: 'gpt-5.5',
      content: 'hello from codex'
    });
    expect(runner).toHaveBeenCalledWith(
      expect.objectContaining({
        command: 'codex',
        args: expect.arrayContaining([
          'exec',
          '--ephemeral',
          '--sandbox',
          'read-only',
          '--model',
          'gpt-5.5',
          '--output-last-message',
          expect.any(String),
          '-'
        ]),
        input: expect.stringContaining('Say hello.'),
        timeoutMs: 120_000
      })
    );
  });

  it('generates a response id when using the default UUID generator', async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'miaw-codex-test-'));
    const provider = new CodexCliProvider({
      tempDir,
      runner: vi.fn(async (request: CodexCommandRequest) => {
        await writeFile(request.outputPath, 'hello from codex');
      })
    });

    const response = await provider.responses({
      model: 'gpt-5.5',
      providerModel: 'gpt-5.5',
      input: 'hello'
    });

    expect(response.id).toMatch(/^codex_/);
  });

  it('runs codex exec and returns the final output for chat completions', async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'miaw-codex-test-'));
    const runner = vi.fn(async (request: CodexCommandRequest) => {
      await writeFile(request.outputPath, 'chat response');
    });
    const provider = new CodexCliProvider({ runner, tempDir, randomUUID: () => 'chat-id' });

    const response = await provider.chatCompletion({
      model: 'gpt-5.5',
      providerModel: 'gpt-5.5',
      messages: [{ role: 'user', content: 'Reply briefly.' }]
    });

    expect(response.content).toBe('chat response');
    expect(runner.mock.calls[0]?.[0].input).toContain('[USER]\nReply briefly.');
  });

  it('reports a helpful error when codex is missing', async () => {
    const error = Object.assign(new Error('spawn codex ENOENT'), { code: 'ENOENT' });
    const provider = new CodexCliProvider({
      runner: vi.fn(async () => {
        throw error;
      })
    });

    await expect(
      provider.responses({
        model: 'gpt-5.5',
        providerModel: 'gpt-5.5',
        input: 'hello'
      })
    ).rejects.toThrow('Codex CLI executable was not found');
  });

  it('reports a helpful error when codex times out', async () => {
    const error = Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' });
    const provider = new CodexCliProvider({
      runner: vi.fn(async () => {
        throw error;
      })
    });

    await expect(
      provider.responses({
        model: 'gpt-5.5',
        providerModel: 'gpt-5.5',
        input: 'hello'
      })
    ).rejects.toThrow('Codex CLI timed out');
  });

  it('propagates nonzero codex exits', async () => {
    const provider = new CodexCliProvider({
      runner: vi.fn(async () => {
        throw new Error('Codex CLI failed (1): not logged in');
      })
    });

    await expect(
      provider.responses({
        model: 'gpt-5.5',
        providerModel: 'gpt-5.5',
        input: 'hello'
      })
    ).rejects.toThrow('not logged in');
  });

  it('rejects empty final output', async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'miaw-codex-test-'));
    const provider = new CodexCliProvider({
      tempDir,
      runner: vi.fn(async (request: CodexCommandRequest) => {
        await writeFile(request.outputPath, ' \n');
      })
    });

    await expect(
      provider.responses({
        model: 'gpt-5.5',
        providerModel: 'gpt-5.5',
        input: 'hello'
      })
    ).rejects.toThrow('Codex CLI produced an empty response');
  });
});

describe('CodexCliProvider.listModels', () => {
  it('reads slugs from the CLI model cache', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'miaw-codex-models-'));
    const cachePath = join(dir, 'models_cache.json');
    await writeFile(
      cachePath,
      JSON.stringify({ models: [{ slug: 'gpt-6-astra' }, 'gpt-5.5', { slug: 'gpt-6-astra' }] })
    );
    try {
      const provider = new CodexCliProvider({ modelsCachePath: cachePath });
      await expect(provider.listModels({})).resolves.toEqual(['gpt-6-astra', 'gpt-5.5']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('returns an empty list when the cache is missing or malformed', async () => {
    const missing = new CodexCliProvider({
      modelsCachePath: join(tmpdir(), 'miaw-missing-models-cache.json')
    });
    await expect(missing.listModels({})).resolves.toEqual([]);

    const dir = await mkdtemp(join(tmpdir(), 'miaw-codex-models-'));
    const cachePath = join(dir, 'models_cache.json');
    await writeFile(cachePath, 'not json');
    try {
      const broken = new CodexCliProvider({ modelsCachePath: cachePath });
      await expect(broken.listModels({})).resolves.toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
