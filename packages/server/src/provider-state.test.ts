import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  loadProviderState,
  resolveProviderStatePath,
  saveProviderState
} from './provider-state.js';

async function tempStatePath(): Promise<string> {
  return join(await mkdtemp(join(tmpdir(), 'miaw-provider-state-')), 'provider-state.json');
}

async function writeRaw(path: string, body: string): Promise<void> {
  await writeFile(path, body, 'utf8');
}

describe('provider-state store', () => {
  it('round-trips overrides through save + load', async () => {
    const path = await tempStatePath();
    try {
      await saveProviderState(path, { deepseek: false, openai: true });

      const raw = JSON.parse(await readFile(path, 'utf8'));
      expect(raw).toEqual({ version: 1, overrides: { deepseek: false, openai: true } });
      expect(loadProviderState(path)).toEqual({ deepseek: false, openai: true });
    } finally {
      await rm(join(path, '..'), { recursive: true, force: true });
    }
  });

  it('treats a missing file as no overrides', async () => {
    const path = await tempStatePath();
    try {
      expect(loadProviderState(path)).toEqual({});
    } finally {
      await rm(join(path, '..'), { recursive: true, force: true });
    }
  });

  it('starts empty on a corrupt file instead of taking the gateway down', async () => {
    const path = await tempStatePath();
    try {
      await writeRaw(path, '{not json');
      expect(loadProviderState(path)).toEqual({});

      await writeRaw(path, JSON.stringify({ version: 1 }));
      expect(loadProviderState(path)).toEqual({});

      await writeRaw(path, JSON.stringify({ version: 1, overrides: { deepseek: 'nope', grok: false } }));
      expect(loadProviderState(path)).toEqual({ grok: false });
    } finally {
      await rm(join(path, '..'), { recursive: true, force: true });
    }
  });

  it('resolves the path from the env override, falling back to the home dir default', () => {
    expect(resolveProviderStatePath({ MIAW_PROVIDER_STATE_PATH: '/tmp/custom.json' })).toBe(
      '/tmp/custom.json'
    );
    const fallback = resolveProviderStatePath({});
    expect(fallback).toMatch(/provider-state\.json$/);
  });
});
