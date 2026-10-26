export const SETUP_TARGETS = ['all', 'claude', 'chatgpt', 'chatgpt-web', 'gemini-web', 'gemini', 'zai', 'zai-api', 'zai-web', 'qwen-web', 'qwencloud', 'qwencloud-web', 'deepseek', 'deepseek-web', 'mimo', 'mimo-web', 'openrouter', 'grok', 'grok-web', 'kimi', 'kimi-web', 'qoder', 'qoder-web', 'hunyuan', 'minimax', 'minimax-token-plan', 'minimax-web', 'mistral', 'cohere', 'nim', 'openai-compatible', 'perplexity', 'openai', 'codex'] as const;
export type SetupTarget = (typeof SETUP_TARGETS)[number];

export type CliCommand =
  | { kind: 'setup'; target: SetupTarget }
  | { kind: 'status' }
  | { kind: 'help' }
  | { kind: 'version' };

export interface ParsedArgs {
  command: CliCommand;
  error?: string;
}

export const USAGE = `miaw-token — interactive setup helper for the miaw-token gateway

Usage:
  miaw-token setup [target]    Run the setup wizard (default target: all)
  miaw-token status            Show what is configured and what is missing
  miaw-token --help            Show this help
  miaw-token --version         Show the CLI version

Setup targets:
  all          Gateway key + every provider (skippable prompts)
  claude       Anthropic OAuth session (browser sign-in, Claude Code reuse, or paste)
  chatgpt      ChatGPT subscription OAuth sign-in
  chatgpt-web  ChatGPT web chat, native bridge (browser login capture or paste)
  gemini-web   Gemini web chat, native bridge (Google browser login capture)
  zai          Z.AI GLM Coding Plan API key (opens the Z.AI console)
  zai-web      Z.AI web-chat sidecar (session token extraction + sidecar key)
  qwen-web     Qwen web chat, native bridge (session token extraction)
  qwencloud    QwenCloud API key, pay-as-you-go or Token Plan subscription
  qwencloud-web QwenCloud web chat (/try-ai), native bridge (browser login capture)
  deepseek     DeepSeek API key, pay-as-you-go (opens the DeepSeek platform)
  deepseek-web DeepSeek web chat, free native bridge (browser login capture)
  mimo         Xiaomi MiMo API key, pay-as-you-go (opens the MiMo platform)
  openrouter   OpenRouter API key, usage-based aggregator (opens openrouter.ai/keys)
  grok         xAI Grok API key, pay-per-token flagship (opens console.x.ai)
  grok-web     Grok web chat, free resident-browser bridge (browser login capture)
  kimi         Moonshot Kimi API key, pay-per-token (opens platform.kimi.ai)
  kimi-web     Kimi web chat, free Connect-protocol bridge (browser login capture)
  qoder        Qoder Personal Access Token, subscription credits (opens qoder.com)
  qoder-web    Qoder client-protocol bridge, same PAT (COSY-signed gateway)
  mimo-web     MiMo AI Studio web chat, free SSE bridge (browser login capture)
  hunyuan      Tencent Hunyuan API key, pay-per-token (opens the Hunyuan console)
  minimax      MiniMax API key, pay-as-you-go M3 flagship (opens platform.minimax.io)
  minimax-token-plan  MiniMax Token Plan subscription key, flat-fee with quota windows (opens platform.minimax.io)
  minimax-web  MiniMax Agent web chat, free signed-fingerprint bridge (browser login capture)
  mistral      Mistral API key, La Plateforme pay-as-you-go (opens console.mistral.ai)
  cohere       Cohere API key, pay-as-you-go Command A family (opens dashboard.cohere.com)
  nim          NVIDIA NIM API key, Nemotron family (opens build.nvidia.com)
  openai-compatible  Any OpenAI-compatible endpoint — host preset (Groq, SiliconFlow, …)
               or self-hosted vLLM/ollama (writes .miaw/openai-compatible.json)
  perplexity   Perplexity Agent API key, pay-as-you-go (opens console.perplexity.ai)
  openai       Official OpenAI API key (paste)
  codex        Codex CLI login + provider flag

Also available from the repo root:
  npm run setup            miaw-token setup all
  npm run setup:status     miaw-token status`;

export function parseArgs(argv: readonly string[]): ParsedArgs {
  const [first, second, ...rest] = argv;

  if (rest.length > 0) {
    return { command: { kind: 'help' }, error: `Unexpected argument: ${rest[0]}` };
  }

  if (first === undefined || first === 'setup') {
    const requested = second ?? 'all';
    if (!isSetupTarget(requested)) {
      return {
        command: { kind: 'help' },
        error: `Unknown setup target: ${requested}. Expected one of: ${SETUP_TARGETS.join(', ')}.`
      };
    }
    return { command: { kind: 'setup', target: requested } };
  }

  if (first === 'status') {
    if (second !== undefined) {
      return { command: { kind: 'help' }, error: `Unexpected argument: ${second}` };
    }
    return { command: { kind: 'status' } };
  }

  if (first === '--help' || first === '-h') {
    if (second !== undefined) {
      return { command: { kind: 'help' }, error: `Unexpected argument: ${second}` };
    }
    return { command: { kind: 'help' } };
  }

  if (first === '--version' || first === '-v') {
    if (second !== undefined) {
      return { command: { kind: 'help' }, error: `Unexpected argument: ${second}` };
    }
    return { command: { kind: 'version' } };
  }

  return {
    command: { kind: 'help' },
    error: `Unknown command: ${first}. Run miaw-token --help for usage.`
  };
}

function isSetupTarget(value: string): value is SetupTarget {
  return (SETUP_TARGETS as readonly string[]).includes(value);
}
