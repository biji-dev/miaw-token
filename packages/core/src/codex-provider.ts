import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import type {
  ChatMessage,
  ProviderAdapter,
  ProviderChatCompletionRequest,
  ProviderModelListRequest,
  ProviderResponseRequest,
  ProviderTextResult,
  ResponsesInputItem
} from './types.js';

const DEFAULT_CODEX_TIMEOUT_MS = 120_000;
/** The CLI keeps the backend's model catalog here, refreshed on every run. */
const DEFAULT_MODELS_CACHE_PATH = join(homedir(), '.codex', 'models_cache.json');

export interface CodexCommandRequest {
  command: string;
  args: string[];
  input: string;
  outputPath: string;
  cwd: string;
  timeoutMs: number;
}

export type CodexCommandRunner = (request: CodexCommandRequest) => Promise<void>;

export interface CodexCliProviderOptions {
  command?: string;
  cwd?: string;
  timeoutMs?: number;
  tempDir?: string;
  runner?: CodexCommandRunner;
  randomUUID?: () => string;
  modelsCachePath?: string;
}

export class CodexCliProvider implements ProviderAdapter {
  readonly id = 'codex';
  private readonly command: string;
  private readonly cwd: string;
  private readonly timeoutMs: number;
  private readonly tempDir: string;
  private readonly runner: CodexCommandRunner;
  private readonly randomUUID: () => string;
  private readonly modelsCachePath: string;

  constructor(options: CodexCliProviderOptions = {}) {
    this.command = options.command ?? 'codex';
    this.cwd = options.cwd ?? process.cwd();
    this.timeoutMs = options.timeoutMs ?? DEFAULT_CODEX_TIMEOUT_MS;
    this.tempDir = options.tempDir ?? tmpdir();
    this.runner = options.runner ?? runCodexCommand;
    this.randomUUID = options.randomUUID ?? (() => crypto.randomUUID());
    this.modelsCachePath = options.modelsCachePath ?? DEFAULT_MODELS_CACHE_PATH;
  }

  /**
   * Model slugs from the CLI's cached backend catalog (~/.codex/
   * models_cache.json, refreshed by every codex run) — the same set the
   * Codex backend serves this account. Missing cache yields an empty list;
   * the static registry entries still apply.
   */
  async listModels(_request: ProviderModelListRequest): Promise<string[]> {
    return readCodexModelsCache(this.modelsCachePath);
  }

  async chatCompletion(request: ProviderChatCompletionRequest): Promise<ProviderTextResult> {
    return this.runCodex({
      providerModel: request.providerModel,
      prompt: formatCodexChatPrompt(request.messages)
    });
  }

  async responses(request: ProviderResponseRequest): Promise<ProviderTextResult> {
    return this.runCodex({
      providerModel: request.providerModel,
      prompt: formatCodexResponsePrompt(request.input)
    });
  }

  private async runCodex(request: { providerModel: string; prompt: string }): Promise<ProviderTextResult> {
    const directory = await mkdtemp(join(this.tempDir, 'miaw-codex-'));
    const outputPath = join(directory, 'last-message.txt');

    try {
      const args = [
        'exec',
        '--ephemeral',
        '--sandbox',
        'read-only',
        '--model',
        request.providerModel,
        '--output-last-message',
        outputPath,
        '-'
      ];

      await this.runner({
        command: this.command,
        args,
        input: request.prompt,
        outputPath,
        cwd: this.cwd,
        timeoutMs: this.timeoutMs
      }).catch((error: unknown) => {
        throw normalizeCodexError(error);
      });

      const content = (await readFile(outputPath, 'utf8')).trim();
      if (!content) {
        throw new Error('Codex CLI produced an empty response');
      }

      return {
        id: `codex_${this.randomUUID()}`,
        model: request.providerModel,
        content
      };
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
}

export function formatCodexChatPrompt(messages: ChatMessage[]): string {
  return formatCodexConversationPrompt(messages);
}

export function formatCodexResponsePrompt(input: ProviderResponseRequest['input']): string {
  if (Array.isArray(input)) {
    return formatCodexConversationPrompt(input);
  }

  return [
    'You are being called through a local OpenAI-compatible gateway.',
    'Return only the response content for this request.',
    '',
    input
  ].join('\n');
}

/**
 * The Codex adapter is a plain-text bridge with no tool support, so tool
 * traffic from Responses input items is rendered as labeled text instead of
 * being dropped.
 */
function formatCodexConversationPrompt(items: Array<ChatMessage | ResponsesInputItem>): string {
  return [
    'You are being called through a local OpenAI-compatible gateway.',
    'Respond to the conversation below. Return only the assistant response content.',
    '',
    'Conversation:',
    items.map(formatCodexInputItem).join('\n\n')
  ].join('\n');
}

function formatCodexInputItem(item: ChatMessage | ResponsesInputItem): string {
  if ('role' in item && 'content' in item) {
    return `[${item.role.toUpperCase()}]\n${item.content}`;
  }

  if (item.type === 'function_call') {
    return `[FUNCTION_CALL ${item.name} (call_id ${item.call_id})]\n${item.arguments}`;
  }

  return `[FUNCTION_CALL_OUTPUT (call_id ${item.call_id})]\n${item.output}`;
}

async function runCodexCommand(request: CodexCommandRequest): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(request.command, request.args, {
      cwd: request.cwd,
      stdio: ['pipe', 'ignore', 'pipe']
    });
    let stderr = '';
    let settled = false;
    const timeout = setTimeout(() => {
      settled = true;
      child.kill('SIGTERM');
      reject(Object.assign(new Error('Codex CLI timed out'), { code: 'ETIMEDOUT' }));
    }, request.timeoutMs);

    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (error) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      reject(error);
    });

    child.on('close', (code) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      if (code === 0) {
        resolve();
        return;
      }

      reject(new Error(`Codex CLI failed (${code ?? 'unknown'}): ${stderr.trim()}`));
    });

    child.stdin.end(request.input);
  });
}

function normalizeCodexError(error: unknown): Error {
  if (isNodeError(error) && error.code === 'ENOENT') {
    return new Error('Codex CLI executable was not found. Install Codex and run `codex login` first.');
  }

  if (isNodeError(error) && error.code === 'ETIMEDOUT') {
    return new Error('Codex CLI timed out before producing a response.');
  }

  return error instanceof Error ? error : new Error('Codex CLI failed');
}

function isNodeError(error: unknown): error is Error & { code: string } {
  return error instanceof Error && 'code' in error && typeof error.code === 'string';
}

/**
 * Reads the Codex CLI's cached backend model catalog
 * (~/.codex/models_cache.json): { models: string[] | { slug: string }[] }.
 * Missing or malformed cache yields an empty list — callers keep their
 * static registry entries.
 */
export async function readCodexModelsCache(path: string): Promise<string[]> {
  let raw: string;
  try {
    raw = await readFile(path, 'utf8');
  } catch {
    return [];
  }
  try {
    const parsed = JSON.parse(raw) as { models?: unknown };
    if (!Array.isArray(parsed.models)) {
      return [];
    }
    const slugs = parsed.models
      .map((entry) => (typeof entry === 'string' ? entry : (entry as { slug?: string }).slug))
      .filter((slug): slug is string => typeof slug === 'string' && slug.length > 0);
    return [...new Set(slugs)];
  } catch {
    return [];
  }
}
