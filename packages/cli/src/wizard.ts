import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  createDefaultClaudeCodeCredentialSource,
  FileClaudeOAuthCredentialSource,
  FileOpenAISubscriptionCredentialSource,
  resolveClaudeOAuthCredentialsPath,
  resolveOpenAISubscriptionCredentialsPath,
  type ClaudeCodeCredentialSource,
  type OpenAISubscriptionCredentialSource
} from '@miaw-token/core';
import { openUrlInBrowser } from '@miaw-token/ai';
import type { SetupTarget } from './args.js';
import { ensureEnvFile, findEnvFile, readEnvFile, updateEnvFile } from './env-file.js';
import { PromptClosedError, type Prompts } from './prompts.js';
import type { FlowDeps } from './flows.js';
import {
  setupChatgpt,
  setupChatgptWeb,
  setupClaude,
  setupCodex,
  setupDeepseekApiKey,
  setupDeepseekWeb,
  setupGrokWeb,
  setupKimiWeb,
  setupMimoWeb,
  setupMinimaxWeb,
  setupGeminiWeb,
  setupGeminiApiKey,
  setupGrokApiKey,
  setupHunyuanApiKey,
  setupKimiApiKey,
  setupMinimaxApiKey,
  setupMinimaxTokenPlanKey,
  setupMistralApiKey,
  setupCohereApiKey,
  setupNvidiaApiKey, setupOpenAICompatible,
  setupPerplexityApiKey,
  setupQoderPat,
  setupQoderWebPat,
  setupMimoApiKey,
  setupOpenAiKey,
  setupOpenrouterApiKey,
  setupQwenWeb,
  setupQwencloudApiKey,
  setupQwencloudWeb,
  setupZaiApiKey,
  setupZaiPaygApiKey,
  setupZaiWeb
} from './flows.js';
import { collectStatus, renderStatusReport } from './status.js';
import {
  defaultExtractorSearchDir,
  detectCommand,
  findChatgptExtractorScript,
  findExtractorScript,
  findQwenExtractorScript,
  generateGatewayApiKey,
  runCommandInherit
} from './tools.js';

export interface WizardOptions {
  prompts: Prompts;
  cwd?: string;
  envFilePath?: string;
  log?: (line: string) => void;
  openBrowser?: (url: string) => void;
  fetch?: typeof fetch;
  now?: () => number;
  platform?: NodeJS.Platform;
  homeDir?: string;
  claudeCodeSource?: ClaudeCodeCredentialSource;
  claudeOAuthSource?: ClaudeCodeCredentialSource;
  openAISubscriptionSource?: OpenAISubscriptionCredentialSource;
  runCommand?: (command: string, args: string[]) => Promise<number>;
  detect?: (command: string) => Promise<boolean>;
  extractorScriptPath?: string;
  qwenExtractorScriptPath?: string;
  chatgptExtractorScriptPath?: string;
  generateKey?: () => string;
}

const FLOW_ORDER: Array<{ target: Exclude<SetupTarget, 'all'>; title: string; run: (deps: FlowDeps) => Promise<void> }> = [
  { target: 'claude', title: 'Claude (Anthropic OAuth)', run: setupClaude },
  { target: 'chatgpt', title: 'ChatGPT subscription sign-in', run: setupChatgpt },
  { target: 'chatgpt-web', title: 'ChatGPT web chat (native bridge)', run: setupChatgptWeb },
  { target: 'gemini-web', title: 'Gemini web chat (native bridge)', run: setupGeminiWeb },
  { target: 'zai', title: 'Z.AI GLM Coding Plan API key', run: setupZaiApiKey },
  { target: 'zai-web', title: 'Z.AI web-chat sidecar', run: setupZaiWeb },
  { target: 'qwen-web', title: 'Qwen web chat (native bridge)', run: setupQwenWeb },
  { target: 'qwencloud', title: 'QwenCloud API key (pay-as-you-go or Token Plan)', run: setupQwencloudApiKey },
  { target: 'qwencloud-web', title: 'QwenCloud web chat (native bridge)', run: setupQwencloudWeb },
  { target: 'deepseek', title: 'DeepSeek API key (pay-as-you-go)', run: setupDeepseekApiKey },
  { target: 'deepseek-web', title: 'DeepSeek web chat (native bridge)', run: setupDeepseekWeb },
  { target: 'mimo', title: 'Xiaomi MiMo API key (pay-as-you-go)', run: setupMimoApiKey },
  { target: 'openrouter', title: 'OpenRouter API key (usage-based aggregator)', run: setupOpenrouterApiKey },
  { target: 'grok', title: 'xAI Grok API key (pay-per-token flagship)', run: setupGrokApiKey },
  { target: 'grok-web', title: 'Grok web chat (resident-browser bridge)', run: setupGrokWeb },
  { target: 'kimi', title: 'Kimi API key (Moonshot, pay-per-token)', run: setupKimiApiKey },
  { target: 'kimi-web', title: 'Kimi web chat (native Connect bridge)', run: setupKimiWeb },
  { target: 'qoder', title: 'Qoder Personal Access Token (Forward API, plan credits)', run: setupQoderPat },
  { target: 'qoder-web', title: 'Qoder client-protocol bridge (same PAT, COSY gateway)', run: setupQoderWebPat },
  { target: 'mimo-web', title: 'MiMo AI Studio web chat (native SSE bridge)', run: setupMimoWeb },
  { target: 'hunyuan', title: 'Hunyuan API key (Tencent TokenHub, pay-per-token)', run: setupHunyuanApiKey },
  { target: 'minimax', title: 'MiniMax API key (pay-as-you-go M3 flagship)', run: setupMinimaxApiKey },
  { target: 'minimax-token-plan', title: 'MiniMax Token Plan (flat-fee Subscription Key)', run: setupMinimaxTokenPlanKey },
  { target: 'minimax-web', title: 'MiniMax Agent web chat (signed-fingerprint bridge)', run: setupMinimaxWeb },
  { target: 'mistral', title: 'Mistral API key (La Plateforme, pay-as-you-go)', run: setupMistralApiKey },
  { target: 'cohere', title: 'Cohere API key (Command A family, pay-as-you-go)', run: setupCohereApiKey },
  { target: 'nim', title: 'NVIDIA NIM API key (Nemotron family)', run: setupNvidiaApiKey },
  { target: 'gemini', title: 'Gemini API key (Google AI Studio, Nano Banana images)', run: setupGeminiApiKey },
  { target: 'zai-api', title: 'Z.AI API key (PAYG, image generation)', run: setupZaiPaygApiKey },
  { target: 'openai-compatible', title: 'OpenAI-compatible endpoint (host preset or self-hosted)', run: setupOpenAICompatible },
  { target: 'perplexity', title: 'Perplexity Agent API key (pay-as-you-go)', run: setupPerplexityApiKey },
  { target: 'openai', title: 'OpenAI API key', run: setupOpenAiKey },
  { target: 'codex', title: 'Codex CLI', run: setupCodex }
];

/** Setup target names to provider ids in the status report. */
const TARGET_TO_PROVIDER: Record<Exclude<SetupTarget, 'all'>, string> = {
  claude: 'anthropic',
  chatgpt: 'openai-subscription',
  'chatgpt-web': 'chatgpt-web',
  'gemini-web': 'gemini-web',
  zai: 'zai-subscription',
  'zai-web': 'zai-web',
  'qwen-web': 'qwen-web',
  qwencloud: 'qwencloud',
  'qwencloud-web': 'qwencloud-web',
  deepseek: 'deepseek',
  'deepseek-web': 'deepseek-web',
  mimo: 'mimo',
  openrouter: 'openrouter',
  grok: 'grok',
  'grok-web': 'grok-web',
  kimi: 'kimi',
  'kimi-web': 'kimi-web',
  qoder: 'qoder',
  'qoder-web': 'qoder-web',
  'mimo-web': 'mimo-web',
  hunyuan: 'hunyuan',
  minimax: 'minimax',
  'minimax-token-plan': 'minimax-token-plan',
  'minimax-web': 'minimax-web',
  mistral: 'mistral',
  cohere: 'cohere',
  nim: 'nim',
  gemini: 'gemini',
  'zai-api': 'zai',
  'openai-compatible': 'openai-compatible',
  perplexity: 'perplexity',
  openai: 'openai',
  codex: 'codex'
};

export async function runSetup(target: SetupTarget, options: WizardOptions): Promise<void> {
  const log = options.log ?? ((line: string) => console.log(line));
  const cwd = options.cwd ?? process.cwd();
  const envFilePath = options.envFilePath ?? findEnvFile(cwd) ?? join(cwd, '.env');

  log('miaw-token setup');
  log('');
  await preflight(options, envFilePath, log);

  const deps = await createFlowDeps(options, envFilePath);

  if (target === 'all') {
    const status = await collectStatus({
      env: await readEnvFile(envFilePath),
      envFilePath,
      claudeCodeSource: deps.claudeCodeSource,
      claudeOAuthSource: deps.claudeOAuthSource,
      openAISubscriptionSource: deps.openAISubscriptionSource,
      checkSidecar: false,
      detect: () => Promise.resolve(false)
    });
    const configured = new Map(status.providers.map((provider) => [provider.id, provider.configured]));

    for (const flow of FLOW_ORDER) {
      log('');
      log(`── ${flow.title} ──`);
      const already = configured.get(TARGET_TO_PROVIDER[flow.target]);
      const proceed = await options.prompts.confirm(
        already ? `${flow.title} is already configured. Configure again?` : `Configure ${flow.title}?`,
        { default: !already }
      );
      if (!proceed) {
        log('Skipped.');
        continue;
      }
      try {
        await flow.run(deps);
      } catch (error) {
        if (error instanceof PromptClosedError) {
          throw error;
        }
        log(`Setup failed: ${error instanceof Error ? error.message : String(error)}`);
        log('Continuing with the remaining providers.');
      }
    }
  } else {
    const flow = FLOW_ORDER.find((entry) => entry.target === target);
    if (!flow) {
      throw new Error(`Unknown setup target: ${target}`);
    }
    log(`── ${flow.title} ──`);
    await flow.run(deps);
  }

  log('');
  log('Setup summary');
  log('');
  const report = await collectStatus({
    env: await readEnvFile(envFilePath),
    envFilePath,
    claudeCodeSource: deps.claudeCodeSource,
    claudeOAuthSource: deps.claudeOAuthSource,
    openAISubscriptionSource: deps.openAISubscriptionSource,
    checkSidecar: true,
    detect: options.detect ?? ((command: string) => detectCommand(command)),
    fetch: options.fetch
  });
  log(renderStatusReport(report));
}

async function preflight(options: WizardOptions, envFilePath: string, log: (line: string) => void): Promise<void> {
  const existing = findEnvFile(options.cwd ?? process.cwd());

  if (!existing && envFilePath === join(options.cwd ?? process.cwd(), '.env')) {
    const create = await options.prompts.confirm(`No .env file found. Create one at ${envFilePath}?`, {
      default: true
    });
    if (!create) {
      throw new Error('Setup needs a .env file to write credentials into. Re-run setup and allow creating it.');
    }
  }

  await ensureEnvFile(envFilePath);

  const env = await readEnvFile(envFilePath);
  if (!env.AGGREGATOR_API_KEYS) {
    const key = (options.generateKey ?? generateGatewayApiKey)();
    await updateEnvFile(envFilePath, { AGGREGATOR_API_KEYS: key });
    log(`Generated a gateway API key: ${key}`);
    log('Clients must send it as "Authorization: Bearer <key>" or "x-api-key: <key>".');
    log(`It is stored in ${envFilePath} (AGGREGATOR_API_KEYS).`);
  } else {
    log(`Using existing gateway key from AGGREGATOR_API_KEYS (${envFilePath}).`);
  }
}

async function createFlowDeps(options: WizardOptions, envFilePath: string): Promise<FlowDeps> {
  const homeDir = options.homeDir ?? homedir();
  const env = { ...(process.env as Record<string, string | undefined>) };

  return {
    prompts: options.prompts,
    envFilePath,
    log: options.log ?? ((line: string) => console.log(line)),
    openBrowser: options.openBrowser ?? openUrlInBrowser,
    fetch: options.fetch,
    now: options.now,
    claudeCodeSource:
      options.claudeCodeSource ??
      createDefaultClaudeCodeCredentialSource({ platform: options.platform ?? process.platform, homeDir }),
    claudeOAuthSource:
      options.claudeOAuthSource ?? new FileClaudeOAuthCredentialSource(resolveClaudeOAuthCredentialsPath(env, homeDir)),
    openAISubscriptionSource:
      options.openAISubscriptionSource ??
      new FileOpenAISubscriptionCredentialSource(resolveOpenAISubscriptionCredentialsPath(env, homeDir)),
    runCommand: options.runCommand ?? runCommandInherit,
    detect: options.detect ?? ((command: string) => detectCommand(command)),
    extractorScriptPath:
      options.extractorScriptPath ?? findExtractorScript(options.cwd ?? defaultExtractorSearchDir()),
    qwenExtractorScriptPath:
      options.qwenExtractorScriptPath ??
      findQwenExtractorScript(options.cwd ?? defaultExtractorSearchDir()),
    chatgptExtractorScriptPath:
      options.chatgptExtractorScriptPath ??
      findChatgptExtractorScript(options.cwd ?? defaultExtractorSearchDir())
  };
}
