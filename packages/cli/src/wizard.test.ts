import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClaudeCodeCredentialPayload, ClaudeCodeCredentialSource } from '@miaw-token/core';
import { runClaudeBrowserLogin, runOpenAISubscriptionBrowserLogin, openUrlInBrowser } from '@miaw-token/ai';
import { runSetup } from './wizard.js';
import type { Prompts } from './prompts.js';
import { readEnvFile } from './env-file.js';

/** Obvious-fake pasted values the flows under test write into .env. */
const pastedAnthropicKey = 'test-anthropic-key';
const pastedZaiKey = 'test-coding-key';
const pastedSidecarKey = 'test-sidecar-key';
const pastedDeepseekKey = 'test-deepseek-key';
const pastedMimoKey = 'mimo-env-key-fixture';
const pastedOpenrouterKey = 'openrouter-env-key-fixture';
const pastedGrokKey = 'xai-env-key-fixture';
const pastedKimiKey = 'kimi-env-key-fixture';
const pastedHunyuanKey = 'hunyuan-env-key-fixture';
const pastedPerplexityKey = 'perplexity-env-key-fixture';

vi.mock('@miaw-token/ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@miaw-token/ai')>();
  return {
    ...actual,
    runOpenAISubscriptionBrowserLogin: vi.fn(async () => ({ email: 'user@example.com' })),
    runClaudeBrowserLogin: vi.fn(async () => ({})),
    openUrlInBrowser: vi.fn()
  };
});

function fakePrompts(): Prompts & {
  confirm: ReturnType<typeof vi.fn>;
  select: ReturnType<typeof vi.fn>;
  text: ReturnType<typeof vi.fn>;
  password: ReturnType<typeof vi.fn>;
} {
  return {
    confirm: vi.fn(async () => true),
    select: vi.fn(async () => 'skip'),
    text: vi.fn(async () => 'value'),
    password: vi.fn(async () => 'secret'),
    close: vi.fn()
  };
}

function memoryClaudeSource(initial?: ClaudeCodeCredentialPayload): ClaudeCodeCredentialSource {
  let value = initial;
  return {
    read: async () => value,
    write: async (next) => {
      value = next;
    }
  };
}

function memorySubscriptionSource() {
  let stored: { accessToken: string; refreshToken: string; expiresAtMs: number; accountId?: string; email?: string } | undefined;
  return {
    read: async () => stored,
    write: async (credentials: NonNullable<typeof stored>) => {
      stored = credentials;
    },
    delete: async () => {
      stored = undefined;
    }
  };
}

async function createWorkspace() {
  const dir = await mkdtemp(join(tmpdir(), 'miaw-cli-wizard-'));
  return {
    dir,
    envFilePath: join(dir, '.env'),
    logs: [] as string[],
    prompts: fakePrompts()
  };
}

const baseOverrides = () => ({
  claudeCodeSource: memoryClaudeSource(),
  claudeOAuthSource: memoryClaudeSource(),
  openAISubscriptionSource: memorySubscriptionSource(),
  detect: async () => false,
  runCommand: async () => 0,
  fetch: (async () => {
    throw new Error('sidecar down');
  }) as unknown as typeof fetch,
  extractorScriptPath: undefined as string | undefined,
  generateKey: () => 'miaw-generated-key'
});

beforeEach(() => {
  vi.mocked(runClaudeBrowserLogin).mockClear();
  vi.mocked(runOpenAISubscriptionBrowserLogin).mockClear();
  vi.mocked(openUrlInBrowser).mockClear();
});

describe('runSetup preflight', () => {
  it('creates the env file and generates a gateway key when missing', async () => {
    const ws = await createWorkspace();
    ws.prompts.confirm.mockResolvedValueOnce(true); // create .env
    await runSetup('openai', {
      ...baseOverrides(),
      cwd: ws.dir,
      prompts: ws.prompts,
      log: (line) => ws.logs.push(line)
    });

    const values = await readEnvFile(ws.envFilePath);
    expect(values.AGGREGATOR_API_KEYS).toBe('miaw-generated-key');
    expect(ws.logs.some((line) => line.includes('miaw-generated-key'))).toBe(true);
  });

  it('keeps an existing gateway key', async () => {
    const ws = await createWorkspace();
    await runSetup('openai', {
      ...baseOverrides(),
      cwd: ws.dir,
      envFilePath: ws.envFilePath,
      prompts: ws.prompts,
      log: () => {}
    });
    // Second run must not replace the key the first run generated.
    await runSetup('openai', {
      ...baseOverrides(),
      cwd: ws.dir,
      prompts: ws.prompts,
      log: () => {}
    });

    const values = await readEnvFile(ws.envFilePath);
    expect(values.AGGREGATOR_API_KEYS).toBe('miaw-generated-key');
  });
});

describe('runSetup claude', () => {
  it('signs in through the browser and never touches Claude Code credentials', async () => {
    const ws = await createWorkspace();
    ws.prompts.confirm.mockResolvedValueOnce(true); // create .env
    ws.prompts.select.mockResolvedValueOnce('browser');

    const claudeOAuthSource = memoryClaudeSource();
    await runSetup('claude', {
      ...baseOverrides(),
      claudeOAuthSource,
      cwd: ws.dir,
      prompts: ws.prompts,
      log: (line) => ws.logs.push(line)
    });

    const { runClaudeBrowserLogin } = await import('@miaw-token/ai');
    expect(runClaudeBrowserLogin).toHaveBeenCalledTimes(1);
    expect(ws.logs.some((line) => line.includes('claude-oauth.json'))).toBe(true);
  });

  it('skips reconfiguration when Claude is already configured', async () => {
    const ws = await createWorkspace();
    ws.prompts.confirm.mockResolvedValueOnce(true); // create .env
    ws.prompts.confirm.mockResolvedValueOnce(false); // already configured → stop

    await runSetup('claude', {
      ...baseOverrides(),
      claudeCodeSource: memoryClaudeSource({
        claudeAiOauth: { accessToken: 'sk-ant-oat01-code' }
      }),
      cwd: ws.dir,
      prompts: ws.prompts,
      log: (line) => ws.logs.push(line)
    });

    expect(ws.logs.some((line) => line.includes('already configured'))).toBe(true);
    const { runClaudeBrowserLogin } = await import('@miaw-token/ai');
    expect(runClaudeBrowserLogin).not.toHaveBeenCalled();
  });

  it('writes a pasted ANTHROPIC_API_KEY to the env file', async () => {
    const ws = await createWorkspace();
    ws.prompts.confirm.mockResolvedValueOnce(true); // create .env
    ws.prompts.select.mockResolvedValueOnce('paste');
    ws.prompts.select.mockResolvedValueOnce('ANTHROPIC_API_KEY');
    ws.prompts.password.mockResolvedValueOnce(pastedAnthropicKey);

    await runSetup('claude', {
      ...baseOverrides(),
      cwd: ws.dir,
      prompts: ws.prompts,
      log: () => {}
    });

    expect(await readEnvFile(ws.envFilePath)).toMatchObject({
      ANTHROPIC_API_KEY: pastedAnthropicKey
    });
  });
});

describe('runSetup chatgpt', () => {
  it('runs the browser login and enables the provider', async () => {
    const ws = await createWorkspace();
    ws.prompts.confirm.mockResolvedValueOnce(true); // create .env
    ws.prompts.confirm.mockResolvedValueOnce(true); // start sign-in

    await runSetup('chatgpt', {
      ...baseOverrides(),
      cwd: ws.dir,
      prompts: ws.prompts,
      log: () => {}
    });

    expect(runOpenAISubscriptionBrowserLogin).toHaveBeenCalledTimes(1);
    expect(await readEnvFile(ws.envFilePath)).toMatchObject({
      ENABLE_OPENAI_SUBSCRIPTION_PROVIDER: 'true'
    });
  });

  it('skips a healthy existing sign-in', async () => {
    const ws = await createWorkspace();
    ws.prompts.confirm.mockResolvedValueOnce(true); // create .env
    ws.prompts.confirm.mockResolvedValueOnce(false); // sign in again? no

    await runSetup('chatgpt', {
      ...baseOverrides(),
      openAISubscriptionSource: {
        read: async () => ({
          accessToken: 'chatgpt-token',
          refreshToken: 'chatgpt-refresh',
          expiresAtMs: Date.now() + 3_600_000,
          email: 'user@example.com'
        }),
        write: async () => {},
        delete: async () => {}
      },
      cwd: ws.dir,
      prompts: ws.prompts,
      log: () => {}
    });

    expect(runOpenAISubscriptionBrowserLogin).not.toHaveBeenCalled();
  });
});

describe('runSetup zai', () => {
  it('explains the steps, opens the console, and writes the pasted key', async () => {
    const ws = await createWorkspace();
    ws.prompts.confirm.mockResolvedValueOnce(true); // create .env
    ws.prompts.confirm.mockResolvedValueOnce(true); // open browser
    ws.prompts.password.mockResolvedValueOnce(pastedZaiKey);

    await runSetup('zai', {
      ...baseOverrides(),
      cwd: ws.dir,
      prompts: ws.prompts,
      log: (line) => ws.logs.push(line)
    });

    expect(openUrlInBrowser).toHaveBeenCalledWith('https://z.ai/manage-apikey/apikey-list');
    expect(ws.logs.some((line) => line.includes('https://z.ai/subscribe'))).toBe(true);
    expect(await readEnvFile(ws.envFilePath)).toMatchObject({
      ZAI_SUBSCRIPTION_API_KEY: pastedZaiKey,
      ENABLE_ZAI_SUBSCRIPTION_PROVIDER: 'true'
    });
  });
});

describe('runSetup deepseek', () => {
  it('explains the steps, opens the console, and writes the pasted key', async () => {
    const ws = await createWorkspace();
    ws.prompts.confirm.mockResolvedValueOnce(true); // create .env
    ws.prompts.confirm.mockResolvedValueOnce(true); // open browser
    ws.prompts.password.mockResolvedValueOnce(pastedDeepseekKey);

    await runSetup('deepseek', {
      ...baseOverrides(),
      cwd: ws.dir,
      prompts: ws.prompts,
      log: (line) => ws.logs.push(line)
    });

    expect(openUrlInBrowser).toHaveBeenCalledWith('https://platform.deepseek.com/api_keys');
    expect(ws.logs.some((line) => line.includes('Top up your account balance'))).toBe(true);
    expect(await readEnvFile(ws.envFilePath)).toMatchObject({
      DEEPSEEK_API_KEY: pastedDeepseekKey,
      ENABLE_DEEPSEEK_PROVIDER: 'true'
    });
  });
});

describe('runSetup deepseek-web', () => {
  it('runs the browser login capture and enables the provider', async () => {
    const ws = await createWorkspace();
    const runCommand = vi.fn(async () => 0);
    ws.prompts.confirm.mockResolvedValueOnce(true); // create .env
    ws.prompts.select.mockResolvedValueOnce('browser'); // capture mode
    ws.prompts.confirm.mockResolvedValueOnce(true); // open the login window

    await runSetup('deepseek-web', {
      ...baseOverrides(),
      cwd: ws.dir,
      prompts: ws.prompts,
      runCommand,
      log: (line) => ws.logs.push(line)
    });

    expect(runCommand).toHaveBeenCalledWith('npm', ['run', 'auth:deepseek-web']);
    const values = await readEnvFile(ws.envFilePath);
    expect(values.ENABLE_DEEPSEEK_WEB_PROVIDER).toBe('true');
    expect(ws.logs.some((line) => line.includes('deepseek-web/deepseek-chat'))).toBe(true);
  });

  it('pastes a token manually into the 0600 token file', async () => {
    const ws = await createWorkspace();
    const runCommand = vi.fn(async () => 0);
    ws.prompts.confirm.mockResolvedValueOnce(true); // create .env
    ws.prompts.select.mockResolvedValueOnce('paste');
    ws.prompts.password.mockResolvedValueOnce('pasted-user-token');

    await runSetup('deepseek-web', {
      ...baseOverrides(),
      cwd: ws.dir,
      prompts: ws.prompts,
      runCommand,
      log: (line) => ws.logs.push(line)
    });

    expect(runCommand).not.toHaveBeenCalled();
    const { readFile } = await import('node:fs/promises');
    const tokenFile = await readFile(join(ws.dir, '.deepseek-web-token.env'), 'utf8');
    expect(tokenFile).toContain('DEEPSEEK_WEB_TOKEN=pasted-user-token');
    const values = await readEnvFile(ws.envFilePath);
    expect(values.ENABLE_DEEPSEEK_WEB_PROVIDER).toBe('true');
  });
});

describe('runSetup grok-web', () => {
  it('runs the browser login capture and enables the provider', async () => {
    const ws = await createWorkspace();
    const runCommand = vi.fn(async () => 0);
    ws.prompts.confirm.mockResolvedValueOnce(true); // create .env
    ws.prompts.select.mockResolvedValueOnce('browser'); // capture mode
    ws.prompts.confirm.mockResolvedValueOnce(true); // open the login window

    await runSetup('grok-web', {
      ...baseOverrides(),
      cwd: ws.dir,
      prompts: ws.prompts,
      runCommand,
      log: (line) => ws.logs.push(line)
    });

    expect(runCommand).toHaveBeenCalledWith('npm', ['run', 'auth:grok-web']);
    const values = await readEnvFile(ws.envFilePath);
    expect(values.ENABLE_GROK_WEB_PROVIDER).toBe('true');
    expect(ws.logs.some((line) => line.includes('grok-web/grok-chat-fast'))).toBe(true);
  });

  it('pastes a session (or bare sso token) manually into the 0600 token file', async () => {
    const ws = await createWorkspace();
    const runCommand = vi.fn(async () => 0);
    ws.prompts.confirm.mockResolvedValueOnce(true); // create .env
    ws.prompts.select.mockResolvedValueOnce('paste');
    ws.prompts.password.mockResolvedValueOnce('pasted-sso-value');

    await runSetup('grok-web', {
      ...baseOverrides(),
      cwd: ws.dir,
      prompts: ws.prompts,
      runCommand,
      log: (line) => ws.logs.push(line)
    });

    expect(runCommand).not.toHaveBeenCalled();
    const { readFile } = await import('node:fs/promises');
    const tokenFile = await readFile(join(ws.dir, '.grok-web-token.env'), 'utf8');
    expect(tokenFile).toContain('GROK_WEB_SESSION={"ssoToken":"pasted-sso-value"}');
    const values = await readEnvFile(ws.envFilePath);
    expect(values.ENABLE_GROK_WEB_PROVIDER).toBe('true');
  });
});

describe('runSetup kimi-web', () => {
  it('runs the browser login capture and enables the provider', async () => {
    const ws = await createWorkspace();
    const runCommand = vi.fn(async () => 0);
    ws.prompts.confirm.mockResolvedValueOnce(true); // create .env
    ws.prompts.select.mockResolvedValueOnce('browser'); // capture mode
    ws.prompts.confirm.mockResolvedValueOnce(true); // open the login window

    await runSetup('kimi-web', {
      ...baseOverrides(),
      cwd: ws.dir,
      prompts: ws.prompts,
      runCommand,
      log: (line) => ws.logs.push(line)
    });

    expect(runCommand).toHaveBeenCalledWith('npm', ['run', 'auth:kimi-web']);
    const values = await readEnvFile(ws.envFilePath);
    expect(values.ENABLE_KIMI_WEB_PROVIDER).toBe('true');
    expect(ws.logs.some((line) => line.includes('kimi-web/kimi-chat'))).toBe(true);
  });

  it('pastes a refresh token manually into the 0600 token file', async () => {
    const ws = await createWorkspace();
    const runCommand = vi.fn(async () => 0);
    ws.prompts.confirm.mockResolvedValueOnce(true); // create .env
    ws.prompts.select.mockResolvedValueOnce('paste');
    ws.prompts.password.mockResolvedValueOnce('pasted-refresh-value');

    await runSetup('kimi-web', {
      ...baseOverrides(),
      cwd: ws.dir,
      prompts: ws.prompts,
      runCommand,
      log: (line) => ws.logs.push(line)
    });

    expect(runCommand).not.toHaveBeenCalled();
    const { readFile } = await import('node:fs/promises');
    const tokenFile = await readFile(join(ws.dir, '.kimi-web-token.env'), 'utf8');
    expect(tokenFile).toContain('KIMI_WEB_TOKEN=pasted-refresh-value');
    const values = await readEnvFile(ws.envFilePath);
    expect(values.ENABLE_KIMI_WEB_PROVIDER).toBe('true');
  });
});

describe('runSetup mimo', () => {
  it('explains the steps, opens the platform, and writes the pasted key', async () => {
    const ws = await createWorkspace();
    ws.prompts.confirm.mockResolvedValueOnce(true); // create .env
    ws.prompts.confirm.mockResolvedValueOnce(true); // open browser
    ws.prompts.password.mockResolvedValueOnce(pastedMimoKey);

    await runSetup('mimo', {
      ...baseOverrides(),
      cwd: ws.dir,
      prompts: ws.prompts,
      log: (line) => ws.logs.push(line)
    });

    expect(openUrlInBrowser).toHaveBeenCalledWith('https://platform.xiaomimimo.com');
    expect(ws.logs.some((line) => line.includes('API Keys'))).toBe(true);
    expect(await readEnvFile(ws.envFilePath)).toMatchObject({
      MIMO_API_KEY: pastedMimoKey,
      ENABLE_MIMO_PROVIDER: 'true'
    });
  });
});

describe('runSetup openrouter', () => {
  it('explains the steps, opens the keys page, and writes the pasted key', async () => {
    const ws = await createWorkspace();
    ws.prompts.confirm.mockResolvedValueOnce(true); // create .env
    ws.prompts.confirm.mockResolvedValueOnce(true); // open browser
    ws.prompts.password.mockResolvedValueOnce(pastedOpenrouterKey);

    await runSetup('openrouter', {
      ...baseOverrides(),
      cwd: ws.dir,
      prompts: ws.prompts,
      log: (line) => ws.logs.push(line)
    });

    expect(openUrlInBrowser).toHaveBeenCalledWith('https://openrouter.ai/keys');
    expect(ws.logs.some((line) => line.includes('per-key credit limits'))).toBe(true);
    expect(await readEnvFile(ws.envFilePath)).toMatchObject({
      OPENROUTER_API_KEY: pastedOpenrouterKey,
      ENABLE_OPENROUTER_PROVIDER: 'true'
    });
  });
});

describe('runSetup grok', () => {
  it('explains the steps, opens the console, and writes the pasted key', async () => {
    const ws = await createWorkspace();
    ws.prompts.confirm.mockResolvedValueOnce(true); // create .env
    ws.prompts.confirm.mockResolvedValueOnce(true); // open browser
    ws.prompts.password.mockResolvedValueOnce(pastedGrokKey);

    await runSetup('grok', {
      ...baseOverrides(),
      cwd: ws.dir,
      prompts: ws.prompts,
      log: (line) => ws.logs.push(line)
    });

    expect(openUrlInBrowser).toHaveBeenCalledWith('https://console.x.ai');
    expect(ws.logs.some((line) => line.includes('pay-per-token'))).toBe(true);
    expect(await readEnvFile(ws.envFilePath)).toMatchObject({
      XAI_API_KEY: pastedGrokKey,
      ENABLE_GROK_PROVIDER: 'true'
    });
  });
});

describe('runSetup kimi', () => {
  it('explains the steps, opens the platform, and writes the pasted key', async () => {
    const ws = await createWorkspace();
    ws.prompts.confirm.mockResolvedValueOnce(true); // create .env
    ws.prompts.confirm.mockResolvedValueOnce(true); // open browser
    ws.prompts.password.mockResolvedValueOnce(pastedKimiKey);

    await runSetup('kimi', {
      ...baseOverrides(),
      cwd: ws.dir,
      prompts: ws.prompts,
      log: (line) => ws.logs.push(line)
    });

    expect(openUrlInBrowser).toHaveBeenCalledWith('https://platform.kimi.ai');
    expect(ws.logs.some((line) => line.includes('pay-per-token'))).toBe(true);
    expect(ws.logs.some((line) => line.includes('$1 minimum top-up'))).toBe(true);
    expect(await readEnvFile(ws.envFilePath)).toMatchObject({
      KIMI_API_KEY: pastedKimiKey,
      ENABLE_KIMI_PROVIDER: 'true'
    });
  });
});

describe('runSetup hunyuan', () => {
  it('explains the steps, opens the console, and writes the pasted key', async () => {
    const ws = await createWorkspace();
    ws.prompts.confirm.mockResolvedValueOnce(true); // create .env
    ws.prompts.confirm.mockResolvedValueOnce(true); // open browser
    ws.prompts.password.mockResolvedValueOnce(pastedHunyuanKey);

    await runSetup('hunyuan', {
      ...baseOverrides(),
      cwd: ws.dir,
      prompts: ws.prompts,
      log: (line) => ws.logs.push(line)
    });

    expect(openUrlInBrowser).toHaveBeenCalledWith(
      'https://console.tencentcloud.com/tokenhub/apikey'
    );
    expect(ws.logs.some((line) => line.includes('pay-per-token'))).toBe(true);
    expect(ws.logs.some((line) => line.includes('2026-12-21'))).toBe(true);
    expect(await readEnvFile(ws.envFilePath)).toMatchObject({
      HUNYUAN_API_KEY: pastedHunyuanKey,
      ENABLE_HUNYUAN_PROVIDER: 'true'
    });
  });
});

describe('runSetup perplexity', () => {
  it('explains the steps, opens the console, and writes the pasted key', async () => {
    const ws = await createWorkspace();
    ws.prompts.confirm.mockResolvedValueOnce(true); // create .env
    ws.prompts.confirm.mockResolvedValueOnce(true); // open browser
    ws.prompts.password.mockResolvedValueOnce(pastedPerplexityKey);

    await runSetup('perplexity', {
      ...baseOverrides(),
      cwd: ws.dir,
      prompts: ws.prompts,
      log: (line) => ws.logs.push(line)
    });

    expect(openUrlInBrowser).toHaveBeenCalledWith('https://console.perplexity.ai');
    expect(ws.logs.some((line) => line.includes('api.perplexity.ai/v1'))).toBe(true);
    expect(ws.logs.some((line) => line.includes('Pay-as-you-go'))).toBe(true);
    expect(await readEnvFile(ws.envFilePath)).toMatchObject({
      PERPLEXITY_API_KEY: pastedPerplexityKey,
      ENABLE_PERPLEXITY_PROVIDER: 'true'
    });
  });
});

describe('runSetup zai-web', () => {
  it('reports the unreachable sidecar, writes the sidecar key, and enables the provider', async () => {
    const ws = await createWorkspace();
    ws.prompts.confirm.mockResolvedValueOnce(true); // create .env
    ws.prompts.confirm.mockResolvedValueOnce(false); // skip token extraction
    ws.prompts.text.mockResolvedValueOnce(pastedSidecarKey);
    ws.prompts.text.mockResolvedValueOnce('http://127.0.0.1:3001/v1');

    await runSetup('zai-web', {
      ...baseOverrides(),
      cwd: ws.dir,
      prompts: ws.prompts,
      log: (line) => ws.logs.push(line)
    });

    expect(ws.logs.some((line) => line.includes('not reachable'))).toBe(true);
    expect(ws.logs.some((line) => line.includes('GLM-Free-API'))).toBe(true);
    expect(await readEnvFile(ws.envFilePath)).toMatchObject({
      ZAI_WEB_API_KEY: pastedSidecarKey,
      ZAI_WEB_BASE_URL: 'http://127.0.0.1:3001/v1',
      ENABLE_ZAI_WEB_PROVIDER: 'true'
    });
  });

  it('runs the extractor script when python3 and the script are available', async () => {
    const ws = await createWorkspace();
    const runCommand = vi.fn(async () => 0);
    ws.prompts.confirm.mockResolvedValueOnce(true); // create .env
    ws.prompts.confirm.mockResolvedValueOnce(true); // extract token
    ws.prompts.text.mockResolvedValueOnce(pastedSidecarKey);
    ws.prompts.text.mockResolvedValueOnce('http://127.0.0.1:3001/v1');

    await runSetup('zai-web', {
      ...baseOverrides(),
      cwd: ws.dir,
      prompts: ws.prompts,
      runCommand,
      detect: async (command: string) => command === 'python3',
      extractorScriptPath: '/repo/scripts/extract-zai-web-token.py',
      log: (line) => ws.logs.push(line)
    });

    expect(runCommand).toHaveBeenCalledWith('python3', [
      '/repo/scripts/extract-zai-web-token.py',
      '--check',
      '--write',
      join(ws.dir, '.zai-web-token.env')
    ]);
    expect(ws.logs.some((line) => line.includes('.zai-web-token.env'))).toBe(true);
  });

  it('qwen-web: runs the extractor and enables the provider', async () => {
    const ws = await createWorkspace();
    const runCommand = vi.fn(async () => 0);
    ws.prompts.confirm.mockResolvedValueOnce(true); // create .env
    ws.prompts.confirm.mockResolvedValueOnce(true); // extract token
    ws.prompts.password.mockResolvedValueOnce('');

    await runSetup('qwen-web', {
      ...baseOverrides(),
      cwd: ws.dir,
      prompts: ws.prompts,
      runCommand,
      detect: async (command: string) => command === 'python3',
      qwenExtractorScriptPath: '/repo/scripts/extract-qwen-web-token.py',
      log: (line) => ws.logs.push(line)
    });

    expect(runCommand).toHaveBeenCalledWith('python3', [
      '/repo/scripts/extract-qwen-web-token.py',
      '--check',
      '--write',
      join(ws.dir, '.qwen-web-token.env')
    ]);
    expect(ws.logs.some((line) => line.includes('.qwen-web-token.env'))).toBe(true);
    const values = await readEnvFile(ws.envFilePath);
    expect(values.ENABLE_QWEN_WEB_PROVIDER).toBe('true');
  });

  it('chatgpt-web: runs the browser login capture and enables the provider', async () => {
    const ws = await createWorkspace();
    const runCommand = vi.fn(async () => 0);
    ws.prompts.confirm.mockResolvedValueOnce(true); // create .env
    ws.prompts.select.mockResolvedValueOnce('browser'); // capture mode
    ws.prompts.confirm.mockResolvedValueOnce(true); // open the login window

    await runSetup('chatgpt-web', {
      ...baseOverrides(),
      cwd: ws.dir,
      prompts: ws.prompts,
      runCommand,
      log: (line) => ws.logs.push(line)
    });

    expect(runCommand).toHaveBeenCalledWith('npm', ['run', 'auth:chatgpt-web']);
    const values = await readEnvFile(ws.envFilePath);
    expect(values.ENABLE_CHATGPT_WEB_PROVIDER).toBe('true');
  });

  it('chatgpt-web: pastes a session manually when the capture is declined', async () => {
    const ws = await createWorkspace();
    const runCommand = vi.fn(async () => 0);
    ws.prompts.confirm.mockResolvedValueOnce(true); // create .env
    ws.prompts.select.mockResolvedValueOnce('paste');
    ws.prompts.password.mockResolvedValueOnce('{"sessionToken":"s","userAgent":"ua"}');

    await runSetup('chatgpt-web', {
      ...baseOverrides(),
      cwd: ws.dir,
      prompts: ws.prompts,
      runCommand,
      log: (line) => ws.logs.push(line)
    });

    expect(runCommand).not.toHaveBeenCalled();
    const { readFile } = await import('node:fs/promises');
    const tokenFile = await readFile(join(ws.dir, '.chatgpt-web-token.env'), 'utf8');
    expect(tokenFile).toContain('CHATGPT_WEB_SESSION={"sessionToken":"s","userAgent":"ua"}');
    const values = await readEnvFile(ws.envFilePath);
    expect(values.ENABLE_CHATGPT_WEB_PROVIDER).toBe('true');
  });
});

describe('runSetup all', () => {
  it('walks every flow with per-flow confirmation and prints a summary', async () => {
    const ws = await createWorkspace();
    ws.prompts.confirm.mockResolvedValueOnce(true); // create .env
    // All six flow confirmations default to "no" (configured default true → we reject).
    ws.prompts.confirm.mockResolvedValue(false);
    ws.prompts.select.mockResolvedValue('skip');
    ws.prompts.text.mockResolvedValue('unused');
    ws.prompts.password.mockResolvedValue('unused');

    await runSetup('all', {
      ...baseOverrides(),
      cwd: ws.dir,
      prompts: ws.prompts,
      log: (line) => ws.logs.push(line)
    });

    // create .env + 33 flow confirmations (deepseek-web, grok-web, kimi-web,
    // mimo-web, minimax-token-plan, openai-compatible, perplexity, gemini,
    // zai-api, qoder, qoder-web and cohere added their own)
    expect(ws.prompts.confirm.mock.calls.length).toBe(34);
    expect(ws.logs.some((line) => line.includes('Claude (Anthropic OAuth)'))).toBe(true);
    expect(ws.logs.some((line) => line.includes('Setup summary'))).toBe(true);
    expect(ws.logs.some((line) => line.includes('miaw-token status'))).toBe(true);
    expect(runOpenAISubscriptionBrowserLogin).not.toHaveBeenCalled();

    const values = await readEnvFile(ws.envFilePath);
    expect(values.AGGREGATOR_API_KEYS).toBe('miaw-generated-key');
  });

  it('continues after a flow failure', async () => {
    const ws = await createWorkspace();
    ws.prompts.confirm.mockResolvedValueOnce(true); // create .env
    ws.prompts.confirm.mockResolvedValueOnce(true); // claude → configure
    ws.prompts.select.mockResolvedValueOnce('browser');
    const { runClaudeBrowserLogin } = await import('@miaw-token/ai');
    vi.mocked(runClaudeBrowserLogin).mockRejectedValueOnce(new Error('user cancelled'));
    ws.prompts.confirm.mockResolvedValue(false); // remaining flows → skip

    await runSetup('all', {
      ...baseOverrides(),
      cwd: ws.dir,
      prompts: ws.prompts,
      log: (line) => ws.logs.push(line)
    });

    expect(ws.logs.some((line) => line.includes('Setup failed: user cancelled'))).toBe(true);
    expect(ws.logs.some((line) => line.includes('Setup summary'))).toBe(true);
  });
});

describe('openai-compatible flow', () => {
  // Innocuous fixture value — an obviously fake key for the config-file path.
  const fixtureCompatWizardKey = 'compat-wizard-key-fixture';

  it('writes a preset endpoint into .miaw/openai-compatible.json and the key into .env', async () => {
    const ws = await createWorkspace();
    ws.prompts.confirm.mockResolvedValueOnce(true); // create .env
    ws.prompts.select.mockResolvedValueOnce('preset');
    ws.prompts.select.mockResolvedValueOnce('groq');
    ws.prompts.confirm.mockResolvedValueOnce(false); // skip opening the signup page
    ws.prompts.text.mockResolvedValueOnce('GROQ_API_KEY');
    ws.prompts.password.mockResolvedValueOnce(fixtureCompatWizardKey);

    await runSetup('openai-compatible', {
      ...baseOverrides(),
      cwd: ws.dir,
      prompts: ws.prompts,
      log: (line) => ws.logs.push(line)
    });

    const { readFile } = await import('node:fs/promises');
    const configFile = JSON.parse(
      await readFile(join(ws.dir, '.miaw', 'openai-compatible.json'), 'utf8')
    ) as Record<string, { keyEnv?: string }>;
    // Preset entries omit baseUrl — the preset base applies at resolution.
    expect(configFile.groq).toEqual({ keyEnv: 'GROQ_API_KEY' });

    const values = await readEnvFile(ws.envFilePath);
    expect(values.GROQ_API_KEY).toBe(fixtureCompatWizardKey);
    expect(values.ENABLE_OPENAI_COMPATIBLE_PROVIDER).toBe('true');
    expect(ws.logs.some((line) => line.includes('openai-compatible:groq/<upstream-id>'))).toBe(true);
  });

  it('writes a custom self-hosted endpoint with its base URL', async () => {
    const ws = await createWorkspace();
    ws.prompts.confirm.mockResolvedValueOnce(true); // create .env
    ws.prompts.select.mockResolvedValueOnce('custom');
    ws.prompts.text.mockResolvedValueOnce('work-vllm');
    ws.prompts.text.mockResolvedValueOnce('http://10.0.0.5:8000/v1');
    ws.prompts.text.mockResolvedValueOnce('WORK_VLLM_API_KEY');
    ws.prompts.password.mockResolvedValueOnce(fixtureCompatWizardKey);

    await runSetup('openai-compatible', {
      ...baseOverrides(),
      cwd: ws.dir,
      prompts: ws.prompts,
      log: (line) => ws.logs.push(line)
    });

    const { readFile } = await import('node:fs/promises');
    const configFile = JSON.parse(
      await readFile(join(ws.dir, '.miaw', 'openai-compatible.json'), 'utf8')
    ) as Record<string, { baseUrl?: string; keyEnv?: string }>;
    expect(configFile['work-vllm']).toEqual({
      baseUrl: 'http://10.0.0.5:8000/v1',
      keyEnv: 'WORK_VLLM_API_KEY'
    });

    const values = await readEnvFile(ws.envFilePath);
    expect(values.WORK_VLLM_API_KEY).toBe(fixtureCompatWizardKey);
  });
});
