#!/usr/bin/env node
import process from 'node:process';
import { parseArgs, USAGE } from './args.js';
import { loadEnv, findEnvFile } from './env-file.js';
import { createPrompts } from './prompts.js';
import { collectStatus, renderStatusReport } from './status.js';
import { CLI_VERSION } from './version.js';
import { runSetup } from './wizard.js';

const { command, error } = parseArgs(process.argv.slice(2));

if (error) {
  console.error(error);
  console.error('');
}

try {
  switch (command.kind) {
    case 'help': {
      console.log(USAGE);
      process.exitCode = error ? 1 : 0;
      break;
    }

    case 'version': {
      console.log(CLI_VERSION);
      break;
    }

    case 'status': {
      loadEnv();
      const report = await collectStatus({ envFilePath: findEnvFile(process.cwd()) });
      console.log(renderStatusReport(report));
      break;
    }

    case 'setup': {
      loadEnv();
      const prompts = createPrompts({ input: process.stdin, output: process.stdout });
      try {
        await runSetup(command.target, { prompts });
      } finally {
        prompts.close();
      }
      break;
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
