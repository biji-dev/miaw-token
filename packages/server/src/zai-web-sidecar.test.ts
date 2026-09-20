import { describe, expect, it, vi } from 'vitest';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { manageZaiWebSidecar } from './zai-web-sidecar.js';

function fakeChild(): ChildProcess {
  const emitter = new EventEmitter() as ChildProcess;
  emitter.pid = 4242;
  emitter.exitCode = null;
  emitter.signalCode = null;
  emitter.kill = vi.fn();
  emitter.stdout = new EventEmitter() as never;
  emitter.stderr = new EventEmitter() as never;
  return emitter;
}

async function harness(overrides: { probeResult?: boolean; exists?: (path: string) => boolean; tokenFile?: string } = {}) {
  const logs: string[] = [];
  const child = fakeChild();
  const spawns: Array<{ command: string; options: { cwd: string; env: NodeJS.ProcessEnv } }> = [];
  const managed = await manageZaiWebSidecar({
    enabled: true,
    baseUrl: 'http://127.0.0.1:3001/v1',
    apiKey: 'sidecar-key',
    sidecarDir: '/fake/sidecar',
    repoRoot: '/fake/root',
    log: (message) => logs.push(message),
    probe: async () => overrides.probeResult ?? false,
    exists: overrides.exists ?? ((path) => !path.includes('missing')),
    readTokenFile: async () => overrides.tokenFile ?? 'ZAI_TOKEN=session-token\n',
    spawnFn: (command, _args, options) => {
      spawns.push({ command, options });
      return child;
    }
  });
  return { logs, child, spawns, managed };
}

describe('manageZaiWebSidecar', () => {
  it('spawns the embedded sidecar with the resolved configuration', async () => {
    const { logs, spawns } = await harness();

    expect(spawns).toHaveLength(1);
    expect(spawns[0].command).toBe('/fake/sidecar/zai-api');
    expect(spawns[0].options.cwd).toBe('/fake/sidecar');
    expect(spawns[0].options.env.HOST).toBe('127.0.0.1');
    expect(spawns[0].options.env.PORT).toBe('3001');
    expect(spawns[0].options.env.AUTH_TOKEN).toBe('sidecar-key');
    expect(spawns[0].options.env.ZAI_TOKEN).toBe('session-token');
    expect(logs.some((line) => line.includes('embedded sidecar started'))).toBe(true);
  });

  it('defers to an already-running external sidecar', async () => {
    const { logs, spawns } = await harness({ probeResult: true });

    expect(spawns).toHaveLength(0);
    expect(logs[0]).toContain('external sidecar already running');
  });

  it('hints at sidecar:build when the binary is missing', async () => {
    const { logs, spawns } = await harness({
      exists: (path) => !path.endsWith('zai-api')
    });

    expect(spawns).toHaveLength(0);
    expect(logs[0]).toContain('npm run sidecar:build');
  });

  it('hints at sidecar:collect when the token pool is missing', async () => {
    const { logs, spawns } = await harness({
      exists: (path) => !path.endsWith('tokens.sqlite')
    });

    expect(spawns).toHaveLength(0);
    expect(logs[0]).toContain('npm run sidecar:collect');
  });

  it('explains when no chat.z.ai session token exists', async () => {
    const { logs, spawns } = await harness({ tokenFile: '' });

    expect(spawns).toHaveLength(0);
    expect(logs[0]).toContain('no chat.z.ai session token');
  });

  it('does nothing when the provider is disabled', async () => {
    const logs: string[] = [];
    const spawns: unknown[] = [];
    await manageZaiWebSidecar({
      enabled: false,
      log: (message) => logs.push(message),
      probe: async () => false,
      spawnFn: ((command: string) => {
        spawns.push(command);
        return fakeChild();
      }) as never
    });

    expect(spawns).toHaveLength(0);
    expect(logs).toHaveLength(0);
  });

  it('kills the child on stop()', async () => {
    const { child, managed } = await harness();

    managed.stop();
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
  });
});
