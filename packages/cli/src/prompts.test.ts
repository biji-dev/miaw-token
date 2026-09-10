import { PassThrough, Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createPrompts } from './prompts.js';

function createStreams() {
  const input = new PassThrough();
  const output = new Writable({ write: (_chunk, _encoding, callback) => callback() });
  return { input, output, prompts: createPrompts({ input, output }) };
}

async function answer(input: PassThrough, line: string): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
  input.write(`${line}\n`);
}

describe('prompts', () => {
  it('confirm accepts y/n and falls back to the default on empty input', async () => {
    {
      const { input, prompts } = createStreams();
      const result = prompts.confirm('Proceed?', { default: true });
      await answer(input, '');
      await expect(result).resolves.toBe(true);
    }
    {
      const { input, prompts } = createStreams();
      const result = prompts.confirm('Proceed?', { default: true });
      await answer(input, 'n');
      await expect(result).resolves.toBe(false);
    }
    {
      const { input, prompts } = createStreams();
      const result = prompts.confirm('Proceed?', { default: false });
      await answer(input, 'YES');
      await expect(result).resolves.toBe(true);
    }
  });

  it('confirm re-asks on invalid input', async () => {
    const { input, prompts } = createStreams();
    const result = prompts.confirm('Proceed?');
    await answer(input, 'maybe');
    await answer(input, 'y');
    await expect(result).resolves.toBe(true);
  });

  it('select maps a number to the choice value and re-asks on bad input', async () => {
    {
      const { input, prompts } = createStreams();
      const result = prompts.select('Pick one', [
        { value: 'browser' as const, label: 'Browser' },
        { value: 'paste' as const, label: 'Paste' }
      ]);
      await answer(input, '2');
      await expect(result).resolves.toBe('paste');
    }
    {
      const { input, prompts } = createStreams();
      const result = prompts.select('Pick one', [
        { value: 'a' as const, label: 'A' },
        { value: 'b' as const, label: 'B' }
      ]);
      await answer(input, '9');
      await answer(input, '1');
      await expect(result).resolves.toBe('a');
    }
  });

  it('text returns the entry or the default on empty input', async () => {
    {
      const { input, prompts } = createStreams();
      const result = prompts.text('Sidecar key', { default: 'miaw-sidecar' });
      await answer(input, '');
      await expect(result).resolves.toBe('miaw-sidecar');
    }
    {
      const { input, prompts } = createStreams();
      const result = prompts.text('Name');
      await answer(input, '  custom  ');
      await expect(result).resolves.toBe('custom');
    }
  });

  it('password falls back to a visible prompt on non-TTY input and rejects empty entries', async () => {
    const { input, prompts } = createStreams();
    const result = prompts.password('Paste key');
    await answer(input, '');
    await answer(input, 'secret-key');
    await expect(result).resolves.toBe('secret-key');
  });

  it('consumes pre-buffered piped answers line by line (regression)', async () => {
    const { input, prompts } = createStreams();

    // All answers arrive before any question is asked, like `printf 'y\nhi\n' | cli`.
    input.write('y\nhi\n');

    const first = prompts.confirm('Proceed?');
    const second = prompts.text('Name');
    await expect(first).resolves.toBe(true);
    await expect(second).resolves.toBe('hi');
    prompts.close();
  });

  it('rejects pending prompts when input closes', async () => {
    const { input, prompts } = createStreams();
    const pending = prompts.text('Name');
    await new Promise((resolve) => setImmediate(resolve));
    input.end();

    await expect(pending).rejects.toThrow('Standard input closed');
    prompts.close();
  });
});
