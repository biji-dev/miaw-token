import { createInterface } from 'node:readline/promises';
import type { Readable, Writable } from 'node:stream';

export interface PromptStreams {
  input: Readable;
  output: Writable;
}

export interface PromptChoice<T extends string> {
  value: T;
  label: string;
  hint?: string;
}

export interface Prompts {
  confirm(message: string, options?: { default?: boolean }): Promise<boolean>;
  select<T extends string>(message: string, choices: ReadonlyArray<PromptChoice<T>>): Promise<T>;
  text(message: string, options?: { default?: string }): Promise<string>;
  password(message: string): Promise<string>;
}

/**
 * Small readline-based prompt set. All rendering goes through the injected
 * streams so wizard flows can be unit-tested against scripted answers. A
 * fresh readline interface is created per question so raw-mode password reads
 * never compete with a pending prompt.
 */
export function createPrompts(streams: PromptStreams): Prompts {
  return {
    async confirm(message, options = {}) {
      const fallback = options.default ?? true;
      while (true) {
        const suffix = fallback ? 'Y/n' : 'y/N';
        const answer = (await askOnce(streams, `${message} [${suffix}] `)).trim().toLowerCase();
        if (answer === '') {
          return fallback;
        }
        if (answer === 'y' || answer === 'yes') {
          return true;
        }
        if (answer === 'n' || answer === 'no') {
          return false;
        }
      }
    },

    async select<T extends string>(message: string, choices: ReadonlyArray<PromptChoice<T>>): Promise<T> {
      writeLine(streams, message);
      choices.forEach((choice, index) => {
        const hint = choice.hint ? ` — ${choice.hint}` : '';
        writeLine(streams, `  ${index + 1}. ${choice.label}${hint}`);
      });
      while (true) {
        const answer = (await askOnce(streams, 'Select a number: ')).trim();
        const index = Number(answer) - 1;
        if (Number.isInteger(index) && index >= 0 && index < choices.length) {
          return choices[index].value;
        }
        writeLine(streams, `Invalid choice: ${answer}`);
      }
    },

    async text(message, options = {}) {
      const suffix = options.default !== undefined ? ` (default: ${options.default})` : '';
      while (true) {
        const answer = (await askOnce(streams, `${message}${suffix}: `)).trim();
        if (answer !== '') {
          return answer;
        }
        if (options.default !== undefined) {
          return options.default;
        }
      }
    },

    async password(message) {
      if (isHiddenInputSupported(streams)) {
        const value = (await askHidden(streams, message)).trim();
        if (value !== '') {
          return value;
        }
        // Fall through to a visible prompt when the hidden read ends empty.
      }
      while (true) {
        const answer = (await askOnce(streams, `${message} (input will be visible): `)).trim();
        if (answer !== '') {
          return answer;
        }
      }
    }
  };
}

function writeLine(streams: PromptStreams, line: string): void {
  streams.output.write(`${line}\n`);
}

async function askOnce(streams: PromptStreams, query: string): Promise<string> {
  const rl = createInterface({ input: streams.input, output: streams.output });
  try {
    return await rl.question(query);
  } finally {
    rl.close();
  }
}

function isHiddenInputSupported(streams: PromptStreams): boolean {
  const input = streams.input as NodeJS.ReadStream;
  return Boolean(input.isTTY && typeof input.setRawMode === 'function');
}

/** Reads a line without echoing it. Requires a TTY input in raw mode. */
async function askHidden(streams: PromptStreams, message: string): Promise<string> {
  const input = streams.input as NodeJS.ReadStream;
  const chars: Buffer[] = [];
  writeLine(streams, `${message}:`);

  return await new Promise<string>((resolve) => {
    const finish = () => {
      input.off('data', onData);
      input.setRawMode(false);
      input.pause();
      writeLine(streams, '');
      resolve(Buffer.concat(chars).toString('utf8'));
    };

    const onData = (chunk: Buffer) => {
      for (const byte of chunk) {
        // Enter ends the read; Ctrl-C and Ctrl-D abort it.
        if (byte === 0x0d || byte === 0x0a || byte === 0x03 || byte === 0x04) {
          finish();
          return;
        }
        if (byte === 0x7f || byte === 0x08) {
          chars.pop();
          continue;
        }
        chars.push(Buffer.from([byte]));
      }
    };

    input.setRawMode(true);
    input.resume();
    input.on('data', onData);
  });
}
