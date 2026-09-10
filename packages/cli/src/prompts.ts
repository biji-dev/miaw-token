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
  /** Detaches from stdin; call once prompting is done. */
  close(): void;
}

/** Thrown when stdin closes while a prompt is still waiting for an answer. */
export class PromptClosedError extends Error {
  constructor() {
    super('Standard input closed before the prompt was answered.');
  }
}

/**
 * Prompt set over a hand-rolled line queue. Unlike readline questions — which
 * discard lines arriving between questions — the queue buffers piped input
 * (`printf 'y\nkey\n' | miaw-token setup …`) and answers each question in
 * order. TTY input works the same way (the terminal driver delivers lines).
 */
export function createPrompts(streams: PromptStreams): Prompts {
  const lines = createLineQueue(streams.input);

  const ask = async (query: string): Promise<string> => {
    streams.output.write(query);
    return await lines.next();
  };

  return {
    async confirm(message, options = {}) {
      const fallback = options.default ?? true;
      while (true) {
        const suffix = fallback ? 'Y/n' : 'y/N';
        const answer = (await ask(`${message} [${suffix}] `)).trim().toLowerCase();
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
        const answer = (await ask('Select a number: ')).trim();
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
        const answer = (await ask(`${message}${suffix}: `)).trim();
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
        lines.suspend();
        try {
          const value = (await askHidden(streams, message)).trim();
          if (value !== '') {
            return value;
          }
        } finally {
          lines.resume();
        }
        // Fall through to a visible prompt when the hidden read ends empty.
      }
      while (true) {
        const answer = (await ask(`${message} (input will be visible): `)).trim();
        if (answer !== '') {
          return answer;
        }
      }
    },

    close() {
      lines.close();
    }
  };
}

function writeLine(streams: PromptStreams, line: string): void {
  streams.output.write(`${line}\n`);
}

interface LineQueue {
  next(): Promise<string>;
  /** Stops the queue from consuming input (used during raw-mode reads). */
  suspend(): void;
  resume(): void;
  close(): void;
}

function createLineQueue(input: Readable): LineQueue {
  const buffered: string[] = [];
  const waiters: Array<{ resolve: (line: string) => void; reject: (error: Error) => void }> = [];
  let pending = '';
  let ended = false;
  let listening = true;

  const onData = (chunk: Buffer | string): void => {
    pending += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    let newline: number;
    while ((newline = pending.indexOf('\n')) !== -1) {
      const line = pending.slice(0, newline).replace(/\r$/, '');
      pending = pending.slice(newline + 1);
      deliver(line);
    }
  };

  const onEnd = (): void => {
    ended = true;
    if (pending !== '') {
      deliver(pending.replace(/\r$/, ''));
      pending = '';
    }
    const stuck = waiters.splice(0);
    for (const waiter of stuck) {
      waiter.reject(new PromptClosedError());
    }
  };

  const deliver = (line: string): void => {
    const waiter = waiters.shift();
    if (waiter) {
      waiter.resolve(line);
    } else {
      buffered.push(line);
    }
  };

  input.on('data', onData);
  input.on('end', onEnd);

  return {
    next() {
      const line = buffered.shift();
      if (line !== undefined) {
        return Promise.resolve(line);
      }
      if (ended) {
        return Promise.reject(new PromptClosedError());
      }
      return new Promise<string>((resolve, reject) => {
        waiters.push({ resolve, reject });
      });
    },
    suspend() {
      if (listening) {
        input.off('data', onData);
        listening = false;
      }
    },
    resume() {
      if (!listening && !ended) {
        input.on('data', onData);
        listening = true;
      }
    },
    close() {
      input.off('data', onData);
      input.off('end', onEnd);
      listening = false;
    }
  };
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

    const finish = () => {
      input.off('data', onData);
      input.setRawMode(false);
      input.pause();
      writeLine(streams, '');
      resolve(Buffer.concat(chars).toString('utf8'));
    };

    input.setRawMode(true);
    input.resume();
    input.on('data', onData);
  });
}
