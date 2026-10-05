import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readOpenAICompatibleEndpointsFile } from './openai-compatible-endpoints-file.js';

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'miaw-compat-endpoints-'));
}

describe('readOpenAICompatibleEndpointsFile', () => {
  it('returns no endpoints when the default file is absent', () => {
    expect(readOpenAICompatibleEndpointsFile({}, { cwd: () => tempDir() })).toEqual([]);
  });

  it('parses the default .miaw/openai-compatible.json when present', () => {
    const dir = tempDir();
    mkdirSync(join(dir, '.miaw'), { recursive: true });
    writeFileSync(
      join(dir, '.miaw', 'openai-compatible.json'),
      JSON.stringify({
        groq: { keyEnv: 'GROQ_API_KEY' },
        'work-vllm': { baseUrl: 'http://10.0.0.5:8000/v1' }
      })
    );

    expect(readOpenAICompatibleEndpointsFile({}, { cwd: () => dir })).toEqual([
      {
        name: 'groq',
        baseUrl: undefined,
        keyEnv: 'GROQ_API_KEY',
        label: undefined,
        models: undefined,
        streamUsage: undefined
      },
      {
        name: 'work-vllm',
        baseUrl: 'http://10.0.0.5:8000/v1',
        keyEnv: undefined,
        label: undefined,
        models: undefined,
        streamUsage: undefined
      }
    ]);
  });

  it('walks up parent directories like the .env loader (npm run dev cwd)', () => {
    const root = tempDir();
    const nested = join(root, 'packages', 'server');
    mkdirSync(nested, { recursive: true });
    mkdirSync(join(root, '.miaw'), { recursive: true });
    writeFileSync(
      join(root, '.miaw', 'openai-compatible.json'),
      JSON.stringify({ groq: {} })
    );

    // cwd is packages/server; the config sits next to the repo-root .env.
    expect(readOpenAICompatibleEndpointsFile({}, { cwd: () => nested })).toEqual([
      {
        name: 'groq',
        baseUrl: undefined,
        keyEnv: undefined,
        label: undefined,
        models: undefined,
        streamUsage: undefined
      }
    ]);
  });

  it('follows OPENAI_COMPATIBLE_ENDPOINTS_FILE (relative and absolute)', () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'endpoints.json'), JSON.stringify({ chutes: {} }));

    expect(
      readOpenAICompatibleEndpointsFile(
        { OPENAI_COMPATIBLE_ENDPOINTS_FILE: 'endpoints.json' },
        { cwd: () => dir }
      )
    ).toEqual([
      {
        name: 'chutes',
        baseUrl: undefined,
        keyEnv: undefined,
        label: undefined,
        models: undefined,
        streamUsage: undefined
      }
    ]);

    expect(
      readOpenAICompatibleEndpointsFile(
        { OPENAI_COMPATIBLE_ENDPOINTS_FILE: join(dir, 'endpoints.json') },
        { cwd: () => '/unused' }
      )
    ).toHaveLength(1);
  });

  it('fails loudly when the explicitly configured file is missing', () => {
    expect(() =>
      readOpenAICompatibleEndpointsFile(
        { OPENAI_COMPATIBLE_ENDPOINTS_FILE: 'nope.json' },
        { cwd: () => tempDir() }
      )
    ).toThrow('endpoints file not readable');
  });

  it('fails loudly on invalid JSON with the path', () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'bad.json'), '{not json');

    expect(() =>
      readOpenAICompatibleEndpointsFile(
        { OPENAI_COMPATIBLE_ENDPOINTS_FILE: 'bad.json' },
        { cwd: () => dir }
      )
    ).toThrow(/Failed to parse.*bad\.json/);
  });

  it('fails loudly on an invalid entry shape with the path', () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'bad-shape.json'), JSON.stringify({ 'Bad Name': {} }));

    expect(() =>
      readOpenAICompatibleEndpointsFile(
        { OPENAI_COMPATIBLE_ENDPOINTS_FILE: 'bad-shape.json' },
        { cwd: () => dir }
      )
    ).toThrow(/endpoint name "Bad Name" is invalid.*bad-shape\.json/);
  });
});
