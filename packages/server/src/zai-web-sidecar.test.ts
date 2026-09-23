import { afterEach, describe, expect, it, vi } from 'vitest';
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

  describe('crash recovery', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    async function crashHarness() {
      const logs: string[] = [];
      const children: ChildProcess[] = [];
      const managed = await manageZaiWebSidecar({
        enabled: true,
        baseUrl: 'http://127.0.0.1:3001/v1',
        sidecarDir: '/fake/sidecar',
        repoRoot: '/fake/root',
        log: (message) => logs.push(message),
        probe: async () => false,
        exists: () => true,
        readTokenFile: async () => 'ZAI_TOKEN=session-token\n',
        spawnFn: (_command, _args, _options) => {
          const child = fakeChild();
          children.push(child);
          return child;
        }
      });
      return { logs, children, managed };
    }

    it('respawns the child after an unexpected exit', async () => {
      vi.useFakeTimers();
      const { logs, children, managed } = await crashHarness();

      children[0].emit('exit', 1);
      vi.advanceTimersByTime(3_000);

      expect(children).toHaveLength(2);
      expect(logs.some((line) => line.includes('restarting the embedded sidecar'))).toBe(true);
      expect(managed.child).toBe(children[1]);
    });

    it('does not respawn after stop()', async () => {
      vi.useFakeTimers();
      const { children, managed } = await crashHarness();

      managed.stop();
      children[0].emit('exit', 1);
      vi.advanceTimersByTime(3_000);

      expect(children).toHaveLength(1);
    });

    it('gives up after repeated quick crashes', async () => {
      vi.useFakeTimers();
      const { logs, children } = await crashHarness();

      // Three quick crashes: the first two respawn, the third gives up.
      children[0].emit('exit', 1);
      vi.advanceTimersByTime(3_000);
      children[1].emit('exit', 1);
      vi.advanceTimersByTime(3_000);
      children[2].emit('exit', 1);
      vi.advanceTimersByTime(3_000);

      expect(children).toHaveLength(3);
      expect(logs.some((line) => line.includes('supervision gave up'))).toBe(true);
    });

    it('resets the crash counter after a stable run', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(1_000_000);
      const { children } = await crashHarness();

      // Crash, respawn, then run "stably" past the uptime threshold.
      children[0].emit('exit', 1);
      vi.advanceTimersByTime(3_000);
      vi.advanceTimersByTime(61_000);
      children[1].emit('exit', 1);
      vi.advanceTimersByTime(3_000);

      expect(children).toHaveLength(3);
    });
  });
});
