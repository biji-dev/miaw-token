import { describe, expect, it } from 'vitest';
import { parseArgs, USAGE } from './args.js';

describe('parseArgs', () => {
  it('defaults to the full setup wizard', () => {
    expect(parseArgs([])).toEqual({ command: { kind: 'setup', target: 'all' } });
    expect(parseArgs(['setup'])).toEqual({ command: { kind: 'setup', target: 'all' } });
  });

  it('accepts each setup target', () => {
    for (const target of ['claude', 'chatgpt', 'zai', 'zai-web', 'perplexity', 'openai', 'codex'] as const) {
      expect(parseArgs(['setup', target])).toEqual({ command: { kind: 'setup', target } });
    }
  });

  it('parses status, help, and version', () => {
    expect(parseArgs(['status'])).toEqual({ command: { kind: 'status' } });
    expect(parseArgs(['--help'])).toEqual({ command: { kind: 'help' } });
    expect(parseArgs(['-h'])).toEqual({ command: { kind: 'help' } });
    expect(parseArgs(['--version'])).toEqual({ command: { kind: 'version' } });
    expect(parseArgs(['-v'])).toEqual({ command: { kind: 'version' } });
  });

  it('rejects unknown commands, targets, and extra arguments', () => {
    expect(parseArgs(['dance']).error).toContain('Unknown command: dance');
    expect(parseArgs(['setup', 'gpt5']).error).toContain('Unknown setup target: gpt5');
    expect(parseArgs(['status', 'extra']).error).toContain('Unexpected argument');
    expect(parseArgs(['--help', 'extra']).error).toContain('Unexpected argument');
  });

  it('always keeps usage renderable', () => {
    expect(USAGE).toContain('miaw-token setup');
    expect(USAGE).toContain('npm run setup:status');
  });
});
