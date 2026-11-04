import { join } from 'node:path';
import {
  OPENAI_COMPATIBLE_DEFAULT_ENDPOINTS_FILE,
  OPENAI_COMPATIBLE_ENDPOINTS_FILE_ENV,
  OPENAI_COMPATIBLE_PRESETS,
  findOpenAICompatiblePresetById,
  resolveClaudeOAuthCredentialsPath,
  resolveOpenAISubscriptionCredentialsPath,
  ZAI_WEB_DEFAULT_BASE_URL,
  type ClaudeCodeCredentialSource,
  type OpenAISubscriptionCredentialSource
} from '@miaw-token/core';
import { runClaudeBrowserLogin, runOpenAISubscriptionBrowserLogin } from '@miaw-token/ai';
import { readEnvFile, updateEnvFile } from './env-file.js';
import type { Prompts } from './prompts.js';
import { checkAnthropic } from './status.js';
import { probeSidecar } from './tools.js';

export const ZAI_SUBSCRIBE_URL = 'https://z.ai/subscribe';
export const ZAI_API_KEYS_URL = 'https://z.ai/manage-apikey/apikey-list';
export const ZAI_QUICK_START_URL = 'https://docs.z.ai/devpack/quick-start';
export const GLM_FREE_API_URL = 'https://github.com/izaart95-jpg/GLM-Free-API';

export interface FlowDeps {
  prompts: Prompts;
  /** Path of the .env file the flows read from and write to. */
  envFilePath: string;
  log: (line: string) => void;
  openBrowser: (url: string) => void;
  fetch?: typeof fetch;
  now?: () => number;
  claudeCodeSource: ClaudeCodeCredentialSource;
  claudeOAuthSource: ClaudeCodeCredentialSource;
  openAISubscriptionSource: OpenAISubscriptionCredentialSource;
  runCommand: (command: string, args: string[]) => Promise<number>;
  detect: (command: string) => Promise<boolean>;
  /** Absolute path of scripts/extract-zai-web-token.py, when this checkout has it. */
  extractorScriptPath?: string;
  /** Absolute path of scripts/extract-qwen-web-token.py, when this checkout has it. */
  qwenExtractorScriptPath?: string;
  /** Absolute path of scripts/extract-chatgpt-web-token.mjs, when this checkout has it. */
  chatgptExtractorScriptPath?: string;
}

/** Reads the env file merged with process env (shell vars win, like dotenv). */
async function readMergedEnv(deps: FlowDeps): Promise<Record<string, string>> {
  const fromFile = await readEnvFile(deps.envFilePath);
  const shell: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) {
      shell[key] = value;
    }
  }
  return { ...fromFile, ...shell };
}

function describeAnthropicStatus(masked?: string, expiresAt?: number): string {
  const parts = [masked];
  if (expiresAt !== undefined) {
    parts.push(
      Date.now() >= expiresAt ? 'token expired' : `expires ${new Date(expiresAt).toISOString().slice(0, 10)}`
    );
  }
  return parts.filter(Boolean).join(', ');
}

export async function setupClaude(deps: FlowDeps): Promise<void> {
  const env = await readMergedEnv(deps);
  const status = await checkAnthropic({
    env,
    claudeCodeSource: deps.claudeCodeSource,
    claudeOAuthSource: deps.claudeOAuthSource
  });

  if (status.configured) {
    deps.log(`Claude is already configured via ${status.source} (${describeAnthropicStatus(status.masked, status.expiresAt)}).`);
    if (!(await deps.prompts.confirm('Set up Claude again anyway?', { default: false }))) {
      return;
    }
  } else {
    deps.log('Claude is not configured yet. miaw-token prefers an OAuth session over an API key.');
  }

  const action = await deps.prompts.select('How do you want to sign in to Claude?', [
    {
      value: 'browser',
      label: 'Browser sign-in (recommended)',
      hint: 'Anthropic OAuth; tokens refresh automatically and are stored in ~/.miaw-token/claude-oauth.json'
    },
    {
      value: 'claude-code',
      label: 'Reuse a Claude Code login',
      hint: 'runs the Claude Code CLI login; miaw-token reads its stored credentials'
    },
    {
      value: 'paste',
      label: 'Paste a token manually',
      hint: 'ANTHROPIC_AUTH_TOKEN (OAuth) or ANTHROPIC_API_KEY into .env'
    },
    { value: 'skip', label: 'Skip Claude setup' }
  ]);

  if (action === 'skip') {
    return;
  }

  if (action === 'browser') {
    deps.log('Starting Anthropic OAuth sign-in. Complete it in the opened browser window.');
    await runClaudeBrowserLogin({
      onStatus: deps.log,
      openBrowser: deps.openBrowser,
      claudeCredentialsSource: deps.claudeOAuthSource,
      fetch: deps.fetch
    });
    deps.log(`Saved Claude OAuth credentials to ${resolveClaudeOAuthCredentialsPath(env)}.`);
    deps.log('Claude Code\u2019s own keychain entry is never touched; tokens refresh automatically.');
    return;
  }

  if (action === 'claude-code') {
    if (!(await deps.detect('claude'))) {
      deps.log('The Claude Code CLI (`claude`) was not found on your PATH.');
      deps.log('Install it from https://claude.com/claude-code, then run `claude auth login`, or pick another option.');
      return;
    }
    deps.log('Running Claude Code login. Complete it inside the CLI; setup continues afterwards.');
    const code = await deps.runCommand('claude', ['auth', 'login']);
    const after = await checkAnthropic({
      env: await readMergedEnv(deps),
      claudeCodeSource: deps.claudeCodeSource,
      claudeOAuthSource: deps.claudeOAuthSource
    });
    if (code === 0 && after.configured) {
      deps.log(`Claude Code login detected (${after.source}).`);
    } else {
      deps.log('Claude Code credentials were not found afterwards. Try the browser sign-in instead.');
    }
    return;
  }

  const kind = await deps.prompts.select('Which credential do you have?', [
    {
      value: 'ANTHROPIC_AUTH_TOKEN',
      label: 'ANTHROPIC_AUTH_TOKEN',
      hint: 'OAuth token (sk-ant-oat01-…); expires, must be replaced manually'
    },
    {
      value: 'ANTHROPIC_API_KEY',
      label: 'ANTHROPIC_API_KEY',
      hint: 'console API key (sk-ant-api03-…)'
    }
  ]);
  const value = await deps.prompts.password(`Paste ${kind}`);
  await updateEnvFile(deps.envFilePath, { [kind]: value });
  deps.log(`Saved ${kind} to ${deps.envFilePath}.`);
  deps.log('Tip: the browser sign-in refreshes tokens for you; a pasted ANTHROPIC_AUTH_TOKEN does not.');
}

export async function setupChatgpt(deps: FlowDeps): Promise<void> {
  const env = await readMergedEnv(deps);
  const credentials = await deps.openAISubscriptionSource.read().catch(() => undefined);

  if (credentials?.accessToken) {
    const expiry =
      Date.now() >= credentials.expiresAtMs
        ? 'expired'
        : `expires ${new Date(credentials.expiresAtMs).toISOString().slice(0, 10)}`;
    deps.log(
      `ChatGPT subscription is already signed in${credentials.email ? ` as ${credentials.email}` : ''} (${expiry}).`
    );
    if (!(await deps.prompts.confirm('Sign in again anyway?', { default: false }))) {
      if (env.ENABLE_OPENAI_SUBSCRIPTION_PROVIDER !== 'true') {
        await updateEnvFile(deps.envFilePath, { ENABLE_OPENAI_SUBSCRIPTION_PROVIDER: 'true' });
        deps.log('Enabled ENABLE_OPENAI_SUBSCRIPTION_PROVIDER in .env.');
      }
      return;
    }
  } else {
    deps.log('ChatGPT subscription is not signed in yet.');
  }

  if (
    !(await deps.prompts.confirm(
      'Start the ChatGPT sign-in now? A browser window will open (auth.openai.com).',
      { default: true }
    ))
  ) {
    return;
  }

  await runOpenAISubscriptionBrowserLogin({
    onStatus: deps.log,
    openBrowser: deps.openBrowser,
    credentialsSource: deps.openAISubscriptionSource,
    fetch: deps.fetch
  });
  await updateEnvFile(deps.envFilePath, { ENABLE_OPENAI_SUBSCRIPTION_PROVIDER: 'true' });
  deps.log(`Saved ChatGPT subscription credentials to ${resolveOpenAISubscriptionCredentialsPath(env)}.`);
  deps.log('Enabled ENABLE_OPENAI_SUBSCRIPTION_PROVIDER=true in .env. No tokens were printed.');
}

export async function setupZaiApiKey(deps: FlowDeps): Promise<void> {
  const env = await readMergedEnv(deps);

  if (env.ZAI_SUBSCRIPTION_API_KEY) {
    deps.log(`A Z.AI Coding Plan API key is already set (${maskKey(env.ZAI_SUBSCRIPTION_API_KEY)}).`);
    if (!(await deps.prompts.confirm('Replace it?', { default: false }))) {
      return;
    }
  }

  deps.log('How to get a Z.AI GLM Coding Plan API key:');
  deps.log(`  1. Subscribe to a GLM Coding Plan (Lite/Pro/Max) at ${ZAI_SUBSCRIBE_URL}`);
  deps.log(`     Plans start around $18/month — ${ZAI_QUICK_START_URL}`);
  deps.log(`  2. Create a Coding Plan API key at ${ZAI_API_KEYS_URL}`);
  deps.log('  3. Copy the key and paste it below.');

  if (await deps.prompts.confirm('Open the Z.AI API keys page in your browser now?', { default: true })) {
    deps.openBrowser(ZAI_API_KEYS_URL);
    deps.log(`If nothing opens, visit ${ZAI_API_KEYS_URL} manually.`);
  }

  const key = await deps.prompts.password('Paste your Coding Plan API key');
  await updateEnvFile(deps.envFilePath, {
    ZAI_SUBSCRIPTION_API_KEY: key,
    ENABLE_ZAI_SUBSCRIPTION_PROVIDER: 'true'
  });
  deps.log(`Saved ZAI_SUBSCRIPTION_API_KEY and ENABLE_ZAI_SUBSCRIPTION_PROVIDER=true to ${deps.envFilePath}.`);
  deps.log('Coding Plan usage is metered against your plan quota, not pay-as-you-go billing.');
}

export const QWENCLOUD_URL = 'https://www.qwencloud.com';
export const QWENCLOUD_API_KEYS_URL = 'https://home.qwencloud.com/api-keys';
export const QWENCLOUD_TOKEN_PLAN_URL = 'https://www.qwencloud.com/pricing/token-plan';

export async function setupQwencloudApiKey(deps: FlowDeps): Promise<void> {
  const env = await readMergedEnv(deps);

  if (env.QWENCLOUD_API_KEY) {
    deps.log(`A QwenCloud API key is already set (${maskKey(env.QWENCLOUD_API_KEY)}).`);
    if (!(await deps.prompts.confirm('Replace it?', { default: false }))) {
      return;
    }
  }

  deps.log('How to get a QwenCloud API key:');
  deps.log(`  1. Sign up at ${QWENCLOUD_URL} (email + verification code).`);
  deps.log(`  2. Create an API key at ${QWENCLOUD_API_KEYS_URL}.`);
  deps.log('     Pay-as-you-go keys look like sk-…; Token Plan subscription keys look like sk-sp-…');
  deps.log(`     Token Plans start around $6/month — ${QWENCLOUD_TOKEN_PLAN_URL}.`);
  deps.log('  3. Copy the key and paste it below. The two key types are bound to different endpoints;');
  deps.log('     the gateway routes each one automatically.');

  if (await deps.prompts.confirm('Open the QwenCloud API keys page in your browser now?', { default: true })) {
    deps.openBrowser(QWENCLOUD_API_KEYS_URL);
    deps.log(`If nothing opens, visit ${QWENCLOUD_API_KEYS_URL} manually.`);
  }

  const key = await deps.prompts.password('Paste your QwenCloud API key');
  await updateEnvFile(deps.envFilePath, {
    QWENCLOUD_API_KEY: key,
    ENABLE_QWENCLOUD_PROVIDER: 'true'
  });
  deps.log(`Saved QWENCLOUD_API_KEY and ENABLE_QWENCLOUD_PROVIDER=true to ${deps.envFilePath}.`);
  deps.log(
    key.startsWith('sk-sp-')
      ? 'Token Plan key detected — requests route to token-plan.maas.qwencloudapi.com and draw from your plan credits.'
      : 'Pay-as-you-go key detected — requests are billed per token against your account balance.'
  );
}

export const DEEPSEEK_PLATFORM_URL = 'https://platform.deepseek.com';
export const DEEPSEEK_API_KEYS_URL = 'https://platform.deepseek.com/api_keys';

export async function setupDeepseekApiKey(deps: FlowDeps): Promise<void> {
  const env = await readMergedEnv(deps);

  if (env.DEEPSEEK_API_KEY) {
    deps.log(`A DeepSeek API key is already set (${maskKey(env.DEEPSEEK_API_KEY)}).`);
    if (!(await deps.prompts.confirm('Replace it?', { default: false }))) {
      return;
    }
  }

  deps.log('How to get a DeepSeek API key:');
  deps.log(`  1. Sign up at ${DEEPSEEK_PLATFORM_URL}.`);
  deps.log(`  2. Create an API key at ${DEEPSEEK_API_KEYS_URL}.`);
  deps.log('  3. Top up your account balance — the API is pay-as-you-go and answers 402');
  deps.log('     Insufficient Balance when it runs out; there is no subscription tier.');

  if (await deps.prompts.confirm('Open the DeepSeek API keys page in your browser now?', { default: true })) {
    deps.openBrowser(DEEPSEEK_API_KEYS_URL);
    deps.log(`If nothing opens, visit ${DEEPSEEK_API_KEYS_URL} manually.`);
  }

  const key = await deps.prompts.password('Paste your DeepSeek API key');
  await updateEnvFile(deps.envFilePath, {
    DEEPSEEK_API_KEY: key,
    ENABLE_DEEPSEEK_PROVIDER: 'true'
  });
  deps.log(`Saved DEEPSEEK_API_KEY and ENABLE_DEEPSEEK_PROVIDER=true to ${deps.envFilePath}.`);
  deps.log('Requests are billed per token against your account balance; off-peak windows');
  deps.log('(UTC nights + weekends) discount the same rates by 50%.');
}

export async function setupDeepseekWeb(deps: FlowDeps): Promise<void> {
  const env = await readMergedEnv(deps);

  deps.log('The deepseek-web provider bridges chat.deepseek.com natively — the web chat is');
  deps.log('officially free. A Chrome window opens on a persistent profile, you sign in by');
  deps.log('hand, and the captured userToken lands in .deepseek-web-token.env (mode 0600).');
  deps.log('Each request solves a short Baxia proof-of-work locally (~half a second).');

  if (env.DEEPSEEK_WEB_TOKEN) {
    deps.log('A DEEPSEEK_WEB_TOKEN is already set in the environment.');
    if (!(await deps.prompts.confirm('Capture a fresh session anyway?', { default: false }))) {
      if (env.ENABLE_DEEPSEEK_WEB_PROVIDER !== 'true') {
        await updateEnvFile(deps.envFilePath, { ENABLE_DEEPSEEK_WEB_PROVIDER: 'true' });
        deps.log('Enabled ENABLE_DEEPSEEK_WEB_PROVIDER=true in .env.');
      }
      return;
    }
  }

  const action = await deps.prompts.select('How do you want to capture the DeepSeek web session?', [
    {
      value: 'browser',
      label: 'Browser login capture (recommended)',
      hint: 'runs npm run auth:deepseek-web; sign in inside the opened window, then send one short message'
    },
    {
      value: 'paste',
      label: 'Paste a token manually',
      hint: 'DEEPSEEK_WEB_TOKEN userToken string into .deepseek-web-token.env'
    },
    { value: 'skip', label: 'Skip deepseek-web setup' }
  ]);

  if (action === 'skip') {
    return;
  }

  if (action === 'browser') {
    if (
      await deps.prompts.confirm(
        'Open a Chrome window and sign in to chat.deepseek.com now? (up to 10 minutes)',
        { default: true }
      )
    ) {
      const code = await deps.runCommand('npm', ['run', 'auth:deepseek-web']);
      if (code === 0) {
        deps.log('Token captured into .deepseek-web-token.env; the gateway picks it up on start.');
        await updateEnvFile(deps.envFilePath, { ENABLE_DEEPSEEK_WEB_PROVIDER: 'true' });
        deps.log('Enabled ENABLE_DEEPSEEK_WEB_PROVIDER=true.');
        deps.log('DeepSeek web models appear as deepseek-web/deepseek-chat and');
        deps.log('deepseek-web/deepseek-reasoner (thinking) after restart.');
        return;
      }
      deps.log('Login capture failed. It needs a Chromium binary (DEEPSEEK_BROWSER_PATH helps);');
      deps.log('see docs/DEEPSEEK-WEB-GUIDE.md, or paste below.');
      await pasteDeepseekWebToken(deps);
    }
  } else {
    await pasteDeepseekWebToken(deps);
  }

  await updateEnvFile(deps.envFilePath, { ENABLE_DEEPSEEK_WEB_PROVIDER: 'true' });
  deps.log('Enabled ENABLE_DEEPSEEK_WEB_PROVIDER=true.');
  deps.log('DeepSeek web models appear as deepseek-web/deepseek-chat and');
  deps.log('deepseek-web/deepseek-reasoner (thinking) after restart.');
}

/** Pastes go to the 0600 token file rather than .env: tokens belong in the gitignored store. */
async function pasteDeepseekWebToken(deps: FlowDeps): Promise<void> {
  const pasted = await deps.prompts.password(
    'Paste DEEPSEEK_WEB_TOKEN (the userToken string captured by npm run auth:deepseek-web)'
  );
  const value = pasted.trim();
  if (!value) {
    return;
  }

  const { chmod, writeFile } = await import('node:fs/promises');
  const path = join(deps.envFilePath, '..', '.deepseek-web-token.env');
  await writeFile(path, `DEEPSEEK_WEB_TOKEN=${value}\n`, { mode: 0o600 });
  await chmod(path, 0o600).catch(() => {
    // Some filesystems reject chmod; the write already succeeded.
  });
  deps.log(`Saved to ${path} — the gateway picks it up on start.`);
}

export async function setupKimiWeb(deps: FlowDeps): Promise<void> {
  const env = await readMergedEnv(deps);

  deps.log('The kimi-web provider bridges kimi.com\'s free web chat natively over its');
  deps.log('Connect protocol. A Chrome window opens on a persistent profile, you sign in');
  deps.log('by hand, and the captured session (refresh token + device id) lands in');
  deps.log('.kimi-web-token.env (mode 0600). The refresh token is auto-exchanged for');
  deps.log('access tokens; when the exchange itself fails, re-run the capture.');

  if (env.KIMI_WEB_TOKEN) {
    deps.log('A KIMI_WEB_TOKEN is already set in the environment.');
    if (!(await deps.prompts.confirm('Capture a fresh session anyway?', { default: false }))) {
      if (env.ENABLE_KIMI_WEB_PROVIDER !== 'true') {
        await updateEnvFile(deps.envFilePath, { ENABLE_KIMI_WEB_PROVIDER: 'true' });
        deps.log('Enabled ENABLE_KIMI_WEB_PROVIDER=true in .env.');
      }
      return;
    }
  }

  const action = await deps.prompts.select('How do you want to capture the Kimi web session?', [
    {
      value: 'browser',
      label: 'Browser login capture (recommended)',
      hint: 'runs npm run auth:kimi-web; sign in inside the opened window, then send one short message'
    },
    {
      value: 'paste',
      label: 'Paste a token manually',
      hint: 'KIMI_WEB_TOKEN refresh-token string into .kimi-web-token.env'
    },
    { value: 'skip', label: 'Skip kimi-web setup' }
  ]);

  if (action === 'skip') {
    return;
  }

  if (action === 'browser') {
    if (
      await deps.prompts.confirm(
        'Open a Chrome window and sign in to kimi.com now? (up to 10 minutes)',
        { default: true }
      )
    ) {
      const code = await deps.runCommand('npm', ['run', 'auth:kimi-web']);
      if (code === 0) {
        deps.log('Session captured into .kimi-web-token.env; the gateway picks it up on start.');
        await updateEnvFile(deps.envFilePath, { ENABLE_KIMI_WEB_PROVIDER: 'true' });
        deps.log('Enabled ENABLE_KIMI_WEB_PROVIDER=true.');
        deps.log('Kimi web models appear as kimi-web/kimi-chat, kimi-web/kimi-chat-thinking,');
        deps.log('and kimi-web/kimi-k3 after restart.');
        return;
      }
      deps.log('Login capture failed. It needs a Chromium binary (KIMI_BROWSER_PATH helps);');
      deps.log('see docs/KIMI-WEB-GUIDE.md, or paste below.');
      await pasteKimiWebToken(deps);
    }
  } else {
    await pasteKimiWebToken(deps);
  }

  await updateEnvFile(deps.envFilePath, { ENABLE_KIMI_WEB_PROVIDER: 'true' });
  deps.log('Enabled ENABLE_KIMI_WEB_PROVIDER=true.');
  deps.log('Kimi web models appear as kimi-web/kimi-chat, kimi-web/kimi-chat-thinking,');
  deps.log('and kimi-web/kimi-k3 after restart.');
}

/** Pastes go to the 0600 token file rather than .env: tokens belong in the gitignored store. */
async function pasteKimiWebToken(deps: FlowDeps): Promise<void> {
  const pasted = await deps.prompts.password(
    'Paste KIMI_WEB_TOKEN (the refresh-token string from a signed-in kimi.com browser)'
  );
  const value = pasted.trim();
  if (!value) {
    return;
  }

  const { chmod, writeFile } = await import('node:fs/promises');
  const path = join(deps.envFilePath, '..', '.kimi-web-token.env');
  await writeFile(path, `KIMI_WEB_TOKEN=${value}\n`, { mode: 0o600 });
  await chmod(path, 0o600).catch(() => {
    // Some filesystems reject chmod; the write already succeeded.
  });
  deps.log(`Saved to ${path} — the gateway picks it up on start.`);
}

export async function setupMimoWeb(deps: FlowDeps): Promise<void> {
  const env = await readMergedEnv(deps);

  deps.log("The mimo-web provider bridges Xiaomi's free MiMo AI Studio web chat");
  deps.log('(aistudio.xiaomimimo.com) over plain JSON + named SSE events. A Chrome window');
  deps.log('opens on a persistent profile, you sign in by hand with the Xiaomi account, and');
  deps.log('the captured cookies + passport land in .mimo-web-token.env (mode 0600). The');
  deps.log('short-lived serviceToken is re-minted from the Xiaomi passport on demand; when the');
  deps.log('passport itself is rejected, re-run the capture.');

  if (env.MIMO_WEB_TOKEN) {
    deps.log('A MIMO_WEB_TOKEN is already set in the environment.');
    if (!(await deps.prompts.confirm('Capture a fresh session anyway?', { default: false }))) {
      if (env.ENABLE_MIMO_WEB_PROVIDER !== 'true') {
        await updateEnvFile(deps.envFilePath, { ENABLE_MIMO_WEB_PROVIDER: 'true' });
        deps.log('Enabled ENABLE_MIMO_WEB_PROVIDER=true in .env.');
      }
      return;
    }
  }

  const action = await deps.prompts.select('How do you want to capture the MiMo web session?', [
    {
      value: 'browser',
      label: 'Browser login capture (recommended)',
      hint: 'runs npm run auth:mimo-web; sign in inside the opened window, the capture phrase is sent automatically'
    },
    {
      value: 'paste',
      label: 'Paste a cookie header manually',
      hint: 'MIMO_WEB_SESSION cookie header into .mimo-web-token.env (no passport: no auto-mint)'
    },
    { value: 'skip', label: 'Skip mimo-web setup' }
  ]);

  if (action === 'skip') {
    return;
  }

  if (action === 'browser') {
    if (
      await deps.prompts.confirm(
        'Open a Chrome window and sign in to aistudio.xiaomimimo.com now? (up to 30 minutes)',
        { default: true }
      )
    ) {
      const code = await deps.runCommand('npm', ['run', 'auth:mimo-web']);
      if (code === 0) {
        deps.log('Session captured into .mimo-web-token.env; the gateway picks it up on start.');
        await updateEnvFile(deps.envFilePath, { ENABLE_MIMO_WEB_PROVIDER: 'true' });
        deps.log('Enabled ENABLE_MIMO_WEB_PROVIDER=true.');
        deps.log('MiMo web models appear as mimo-web/mimo-v2.6-flash and mimo-web/mimo-v2.6-pro');
        deps.log('after restart.');
        return;
      }
      deps.log('Login capture failed. It needs a Chromium binary (MIMO_BROWSER_PATH helps);');
      deps.log('see docs/MIMO-WEB-GUIDE.md, or paste below.');
      await pasteMimoWebToken(deps);
    }
  } else {
    await pasteMimoWebToken(deps);
  }

  await updateEnvFile(deps.envFilePath, { ENABLE_MIMO_WEB_PROVIDER: 'true' });
  deps.log('Enabled ENABLE_MIMO_WEB_PROVIDER=true.');
  deps.log('MiMo web models appear as mimo-web/mimo-v2.6-flash and mimo-web/mimo-v2.6-pro');
  deps.log('after restart.');
}

/** Pastes go to the 0600 token file rather than .env: cookies belong in the gitignored store. */
async function pasteMimoWebToken(deps: FlowDeps): Promise<void> {
  const pasted = await deps.prompts.password(
    'Paste MIMO_WEB_SESSION (the Cookie header from a signed-in aistudio.xiaomimimo.com tab)'
  );
  const value = pasted.trim();
  if (!value) {
    return;
  }

  const { chmod, writeFile } = await import('node:fs/promises');
  const path = join(deps.envFilePath, '..', '.mimo-web-token.env');
  await writeFile(path, `MIMO_WEB_TOKEN=${value}\n`, { mode: 0o600 });
  await chmod(path, 0o600).catch(() => {
    // Some filesystems reject chmod; the write already succeeded.
  });
  deps.log(`Saved to ${path} — the gateway picks it up on start.`);
}

export async function setupMinimaxWeb(deps: FlowDeps): Promise<void> {
  const env = await readMergedEnv(deps);

  deps.log("The minimax-web provider bridges MiniMax's free Agent chat");
  deps.log('(agent.minimax.io — a SEPARATE login from the platform.minimax.io API) over its');
  deps.log('signed-fingerprint HTTP dialect. A Chrome window opens on a persistent profile,');
  deps.log('you sign in by hand, and the captured JWT pair + fingerprint land in');
  deps.log('.minimax-web-token.env (mode 0600). The token pair auto-renews on 401 and is');
  deps.log('written back; when renewal stops working, re-run the capture.');

  if (env.MINIMAX_WEB_TOKEN) {
    deps.log('A MINIMAX_WEB_TOKEN is already set in the environment.');
    if (!(await deps.prompts.confirm('Capture a fresh session anyway?', { default: false }))) {
      if (env.ENABLE_MINIMAX_WEB_PROVIDER !== 'true') {
        await updateEnvFile(deps.envFilePath, { ENABLE_MINIMAX_WEB_PROVIDER: 'true' });
        deps.log('Enabled ENABLE_MINIMAX_WEB_PROVIDER=true in .env.');
      }
      return;
    }
  }

  const action = await deps.prompts.select('How do you want to capture the MiniMax Agent web session?', [
    {
      value: 'browser',
      label: 'Browser login capture (recommended)',
      hint: 'runs npm run auth:minimax-web; sign in inside the opened window, the capture phrase is sent automatically'
    },
    {
      value: 'paste',
      label: 'Paste a JWT manually',
      hint: 'MINIMAX_WEB_TOKEN JWT paste (identity is bootstrapped live; no fingerprint)'
    },
    { value: 'skip', label: 'Skip minimax-web setup' }
  ]);

  if (action === 'skip') {
    return;
  }

  if (action === 'browser') {
    if (
      await deps.prompts.confirm(
        'Open a Chrome window and sign in to agent.minimax.io now? (up to 30 minutes)',
        { default: true }
      )
    ) {
      const code = await deps.runCommand('npm', ['run', 'auth:minimax-web']);
      if (code === 0) {
        deps.log('Session captured into .minimax-web-token.env; the gateway picks it up on start.');
        await updateEnvFile(deps.envFilePath, { ENABLE_MINIMAX_WEB_PROVIDER: 'true' });
        deps.log('Enabled ENABLE_MINIMAX_WEB_PROVIDER=true.');
        deps.log('MiniMax Agent web models appear as minimax-web/minimax-m3.1-flash,');
        deps.log('minimax-web/minimax-m3 and minimax-web/minimax-m3-thinking after restart.');
        return;
      }
      deps.log('Login capture failed. It needs a Chromium binary (MINIMAX_BROWSER_PATH helps);');
      deps.log('see docs/MINIMAX-WEB-GUIDE.md, or paste below.');
      await pasteMinimaxWebToken(deps);
    }
  } else {
    await pasteMinimaxWebToken(deps);
  }

  await updateEnvFile(deps.envFilePath, { ENABLE_MINIMAX_WEB_PROVIDER: 'true' });
  deps.log('Enabled ENABLE_MINIMAX_WEB_PROVIDER=true.');
  deps.log('MiniMax Agent web models appear as minimax-web/minimax-m3.1-flash,');
  deps.log('minimax-web/minimax-m3 and minimax-web/minimax-m3-thinking after restart.');
}

/** Pastes go to the 0600 token file rather than .env: JWTs belong in the gitignored store. */
async function pasteMinimaxWebToken(deps: FlowDeps): Promise<void> {
  const pasted = await deps.prompts.password(
    'Paste MINIMAX_WEB_TOKEN (the JWT from localStorage._token of a signed-in agent.minimax.io tab)'
  );
  const value = pasted.trim();
  if (!value) {
    return;
  }

  const { chmod, writeFile } = await import('node:fs/promises');
  const path = join(deps.envFilePath, '..', '.minimax-web-token.env');
  await writeFile(path, `MINIMAX_WEB_TOKEN=${value}\n`, { mode: 0o600 });
  await chmod(path, 0o600).catch(() => {
    // Some filesystems reject chmod; the write already succeeded.
  });
  deps.log(`Saved to ${path} — the gateway picks it up on start.`);
}

export async function setupGrokWeb(deps: FlowDeps): Promise<void> {
  const env = await readMergedEnv(deps);

  deps.log('The grok-web provider bridges grok.com through a resident Chrome — the web chat is');
  deps.log('officially free. A Chrome window opens on a persistent profile, you sign in by hand,');
  deps.log('and the session lands in .grok-web-token.env (mode 0600); the same profile powers the');
  deps.log('gateway\u2019s resident browser (Cloudflare\u2019s clearance binds to it).');
  deps.log('Models are tier-honest: a free account serves grok-chat-fast and grok-chat-auto; the');
  deps.log('expert/heavy modes stay subscription-gated and are never pretended to be servable.');

  if (env.GROK_WEB_SESSION) {
    deps.log('A GROK_WEB_SESSION is already set in the environment.');
    if (!(await deps.prompts.confirm('Capture a fresh session anyway?', { default: false }))) {
      if (env.ENABLE_GROK_WEB_PROVIDER !== 'true') {
        await updateEnvFile(deps.envFilePath, { ENABLE_GROK_WEB_PROVIDER: 'true' });
        deps.log('Enabled ENABLE_GROK_WEB_PROVIDER=true in .env.');
      }
      return;
    }
  }

  const action = await deps.prompts.select('How do you want to capture the Grok web session?', [
    {
      value: 'browser',
      label: 'Browser login capture (recommended)',
      hint: 'runs npm run auth:grok-web; sign in inside the opened window, then send one short message'
    },
    {
      value: 'paste',
      label: 'Paste a session manually',
      hint: 'GROK_WEB_SESSION blob (or bare sso token) into .grok-web-token.env'
    },
    { value: 'skip', label: 'Skip grok-web setup' }
  ]);

  if (action === 'skip') {
    return;
  }

  if (action === 'browser') {
    if (
      await deps.prompts.confirm(
        'Open a Chrome window and sign in to grok.com now? (up to 10 minutes)',
        { default: true }
      )
    ) {
      const code = await deps.runCommand('npm', ['run', 'auth:grok-web']);
      if (code === 0) {
        deps.log('Session captured into .grok-web-token.env; the gateway picks it up on start.');
        await updateEnvFile(deps.envFilePath, { ENABLE_GROK_WEB_PROVIDER: 'true' });
        deps.log('Enabled ENABLE_GROK_WEB_PROVIDER=true.');
        deps.log('Grok web models appear as grok-web/grok-chat-fast (and -thinking), plus');
        deps.log('grok-web/grok-chat-auto (and -thinking) on free-tier accounts, after restart.');
        return;
      }
      deps.log('Login capture failed. It needs a Chromium binary (GROK_BROWSER_PATH helps);');
      deps.log('see docs/GROK-WEB-GUIDE.md, or paste below.');
      await pasteGrokWebSession(deps);
    }
  } else {
    await pasteGrokWebSession(deps);
  }

  await updateEnvFile(deps.envFilePath, { ENABLE_GROK_WEB_PROVIDER: 'true' });
  deps.log('Enabled ENABLE_GROK_WEB_PROVIDER=true.');
  deps.log('Grok web models appear as grok-web/grok-chat-fast (and -thinking), plus');
  deps.log('grok-web/grok-chat-auto (and -thinking) on free-tier accounts, after restart.');
}

/** Pastes go to the 0600 token file rather than .env: tokens belong in the gitignored store. */
async function pasteGrokWebSession(deps: FlowDeps): Promise<void> {
  const pasted = await deps.prompts.password(
    'Paste GROK_WEB_SESSION (the session JSON from npm run auth:grok-web, or a bare sso token)'
  );
  const value = pasted.trim();
  if (!value) {
    return;
  }

  // A bare sso token still works: the agent seeds sso + sso-rw cookies from
  // it. The full capture blob (jar + userAgent + userId) is richer.
  const sessionValue = value.startsWith('{')
    ? value
    : JSON.stringify({ ssoToken: value });

  const { chmod, writeFile } = await import('node:fs/promises');
  const path = join(deps.envFilePath, '..', '.grok-web-token.env');
  await writeFile(path, `GROK_WEB_SESSION=${sessionValue}\n`, { mode: 0o600 });
  await chmod(path, 0o600).catch(() => {
    // Some filesystems reject chmod; the write already succeeded.
  });
  deps.log(`Saved to ${path} — the gateway picks it up on start.`);
}

export const MIMO_PLATFORM_URL = 'https://platform.xiaomimimo.com';

export async function setupMimoApiKey(deps: FlowDeps): Promise<void> {
  const env = await readMergedEnv(deps);

  if (env.MIMO_API_KEY) {
    deps.log(`A MiMo API key is already set (${maskKey(env.MIMO_API_KEY)}).`);
    if (!(await deps.prompts.confirm('Replace it?', { default: false }))) {
      return;
    }
  }

  deps.log('How to get a MiMo API key:');
  deps.log(`  1. Sign in at ${MIMO_PLATFORM_URL} with a Xiaomi account.`);
  deps.log('  2. Open the console and create an API key under API Keys.');
  deps.log('  3. New accounts get a small pay-as-you-go credit (~¥10); once it runs');
  deps.log('     out, requests answer 402 Insufficient Balance until you top up.');

  if (await deps.prompts.confirm('Open the MiMo platform in your browser now?', { default: true })) {
    deps.openBrowser(MIMO_PLATFORM_URL);
    deps.log(`If nothing opens, visit ${MIMO_PLATFORM_URL} manually.`);
  }

  const key = await deps.prompts.password('Paste your MiMo API key');
  await updateEnvFile(deps.envFilePath, {
    MIMO_API_KEY: key,
    ENABLE_MIMO_PROVIDER: 'true'
  });
  deps.log(`Saved MIMO_API_KEY and ENABLE_MIMO_PROVIDER=true to ${deps.envFilePath}.`);
  deps.log('Requests are billed per token against your account balance. Curated models:');
  deps.log('mimo-v2.6-flash, mimo-v2.6-pro, mimo-v2.6-pro-ultraspeed (V2.5 is offline soon).');
}

export const OPENROUTER_KEYS_URL = 'https://openrouter.ai/keys';
export const OPENROUTER_CREDITS_URL = 'https://openrouter.ai/credits';

export async function setupOpenrouterApiKey(deps: FlowDeps): Promise<void> {
  const env = await readMergedEnv(deps);

  if (env.OPENROUTER_API_KEY) {
    deps.log(`An OpenRouter API key is already set (${maskKey(env.OPENROUTER_API_KEY)}).`);
    if (!(await deps.prompts.confirm('Replace it?', { default: false }))) {
      return;
    }
  }

  deps.log('How to get an OpenRouter API key:');
  deps.log('  1. Sign in at openrouter.ai and create a key at openrouter.ai/keys.');
  deps.log('  2. Keys are Bearer sk-or-v1-… tokens with optional per-key credit limits');
  deps.log('     (one-time/daily/weekly/monthly caps) you can set or clear per key.');
  deps.log('  3. OpenRouter is usage-based: top up credits at openrouter.ai/credits and');
  deps.log('     spend them on any of the 500+ routed models. Models with a ":free"');
  deps.log('     suffix cost nothing (20 req/min, 50/day; 1000/day after $10 lifetime).');
  deps.log('  4. miaw-token sends attribution headers and defaults to routing');
  deps.log("     { data_collection: 'deny' } — prompts never train upstream models.");

  if (await deps.prompts.confirm('Open the OpenRouter API keys page in your browser now?', { default: true })) {
    deps.openBrowser(OPENROUTER_KEYS_URL);
    deps.log(`If nothing opens, visit ${OPENROUTER_KEYS_URL} manually.`);
  }

  const key = await deps.prompts.password('Paste your OpenRouter API key');
  await updateEnvFile(deps.envFilePath, {
    OPENROUTER_API_KEY: key,
    ENABLE_OPENROUTER_PROVIDER: 'true'
  });
  deps.log(`Saved OPENROUTER_API_KEY and ENABLE_OPENROUTER_PROVIDER=true to ${deps.envFilePath}.`);
  deps.log('Requests are billed per token against your credit balance. Try a ":free"');
  deps.log('model first (e.g. openrouter/dots-studio/dots-3-note-preview:free)');
}

export const XAI_CONSOLE_URL = 'https://console.x.ai';

export async function setupGrokApiKey(deps: FlowDeps): Promise<void> {
  const env = await readMergedEnv(deps);

  if (env.XAI_API_KEY) {
    deps.log(`An xAI API key is already set (${maskKey(env.XAI_API_KEY)}).`);
    if (!(await deps.prompts.confirm('Replace it?', { default: false }))) {
      return;
    }
  }

  deps.log('How to get an xAI API key:');
  deps.log('  1. Sign in at console.x.ai with an X account (or email).');
  deps.log('  2. Create an API key under API Keys — a Bearer token for api.x.ai/v1.');
  deps.log('  3. xAI is pay-per-token with no free tier: grok-4.7 bills $2/$6 per');
  deps.log('     1M tokens (in/out, prompts under 200k). A "fast" variant of the');
  deps.log('     same model costs 2x. New accounts may include trial credits —');
  deps.log('     check the console billing page for your balance.');

  if (await deps.prompts.confirm('Open the xAI console in your browser now?', { default: true })) {
    deps.openBrowser(XAI_CONSOLE_URL);
    deps.log(`If nothing opens, visit ${XAI_CONSOLE_URL} manually.`);
  }

  const key = await deps.prompts.password('Paste your xAI API key');
  await updateEnvFile(deps.envFilePath, {
    XAI_API_KEY: key,
    ENABLE_GROK_PROVIDER: 'true'
  });
  deps.log(`Saved XAI_API_KEY and ENABLE_GROK_PROVIDER=true to ${deps.envFilePath}.`);
  deps.log('Requests are billed per token against your account balance. Curated model:');
  deps.log('grok-4.7 (500k context) — the id map is swappable when Grok 5 lands.');
}

export const KIMI_PLATFORM_URL = 'https://platform.kimi.ai';

export async function setupKimiApiKey(deps: FlowDeps): Promise<void> {
  const env = await readMergedEnv(deps);

  if (env.KIMI_API_KEY) {
    deps.log(`A Kimi API key is already set (${maskKey(env.KIMI_API_KEY)}).`);
    if (!(await deps.prompts.confirm('Replace it?', { default: false }))) {
      return;
    }
  }

  deps.log('How to get a Kimi API key:');
  deps.log(`  1. Sign in at ${KIMI_PLATFORM_URL} (platform.moonshot.ai redirects here).`);
  deps.log('  2. Create an API key under API Keys — a Bearer token for');
  deps.log('     api.moonshot.ai/v1.');
  deps.log('  3. Moonshot is pay-per-token: kimi-k2.7-code bills $0.95/$4 per 1M');
  deps.log('     tokens (in/out), the highspeed variant 2x. Calling the kimi-k3');
  deps.log('     flagship ($3/$15 per 1M) requires a $1 minimum top-up on the');
  deps.log('     account first — kimi-k2.7-code works without one.');

  if (await deps.prompts.confirm('Open the Moonshot platform in your browser now?', { default: true })) {
    deps.openBrowser(KIMI_PLATFORM_URL);
    deps.log(`If nothing opens, visit ${KIMI_PLATFORM_URL} manually.`);
  }

  const key = await deps.prompts.password('Paste your Kimi API key');
  await updateEnvFile(deps.envFilePath, {
    KIMI_API_KEY: key,
    ENABLE_KIMI_PROVIDER: 'true'
  });
  deps.log(`Saved KIMI_API_KEY and ENABLE_KIMI_PROVIDER=true to ${deps.envFilePath}.`);
  deps.log('Requests are billed per token against your account balance. Curated models:');
  deps.log('kimi-k3, kimi-k2.7-code, kimi-k2.7-code-highspeed.');
}

export const QODER_PAT_URL = 'https://qoder.com/account/integrations';

export async function setupQoderPat(deps: FlowDeps): Promise<void> {
  const env = await readMergedEnv(deps);

  if (env.QODER_API_KEY) {
    deps.log(`A Qoder PAT is already set (${maskKey(env.QODER_API_KEY)}).`);
    if (!(await deps.prompts.confirm('Replace it?', { default: false }))) {
      return;
    }
  }

  deps.log('How to get a Qoder Personal Access Token:');
  deps.log(`  1. Sign in at ${QODER_PAT_URL} (also reachable as Settings →`);
  deps.log('     Personal Access Tokens in the Qoder console).');
  deps.log('  2. Create a token — the pt-… value is shown ONCE; copy it now.');
  deps.log('  3. Requests draw your plan credits (Free trial 300 / Lite 1k /');
  deps.log('     Pro 2k / Pro+ 6k / Ultra 20k per month; the full model lineup');
  deps.log('     — Qwen3.8-Max, DeepSeek-V4, GLM-5.3, Kimi-K3, MiniMax — needs');
  deps.log('     Pro or above). Credit packs: $20 per 1,500.');

  if (await deps.prompts.confirm('Open the Qoder integrations page now?', { default: true })) {
    deps.openBrowser(QODER_PAT_URL);
    deps.log(`If nothing opens, visit ${QODER_PAT_URL} manually.`);
  }

  const key = await deps.prompts.password('Paste your Qoder PAT (pt-…)');
  await updateEnvFile(deps.envFilePath, {
    QODER_API_KEY: key,
    ENABLE_QODER_PROVIDER: 'true'
  });
  deps.log(`Saved QODER_API_KEY and ENABLE_QODER_PROVIDER=true to ${deps.envFilePath}.`);
  deps.log('Requests draw plan credits. Curated tier models: qoder/auto,');
  deps.log('qoder/ultimate, qoder/performance, qoder/efficient.');
}

export async function setupQoderWebPat(deps: FlowDeps): Promise<void> {
  const env = await readMergedEnv(deps);

  if (env.QODER_WEB_PAT || env.QODER_API_KEY) {
    const existing = env.QODER_WEB_PAT ?? env.QODER_API_KEY;
    deps.log(`A Qoder PAT is already set for the client bridge (${maskKey(existing)}).`);
    if (!(await deps.prompts.confirm('Replace it?', { default: false }))) {
      return;
    }
  }

  deps.log('The qoder-web provider bridges the client protocol the Qoder IDE/CLI');
  deps.log('speak — the same PAT unlocks it (a pt-… from');
  deps.log(`${QODER_PAT_URL}). The bridge exchanges the PAT for a short-lived`);
  deps.log('job token automatically and signs every request with the COSY header');
  deps.log('suite; no browser login is needed.');

  if (await deps.prompts.confirm('Open the Qoder integrations page now?', { default: true })) {
    deps.openBrowser(QODER_PAT_URL);
    deps.log(`If nothing opens, visit ${QODER_PAT_URL} manually.`);
  }

  const key = await deps.prompts.password('Paste your Qoder PAT (pt-…)');
  await updateEnvFile(deps.envFilePath, {
    QODER_WEB_PAT: key,
    ENABLE_QODER_WEB_PROVIDER: 'true'
  });
  deps.log(`Saved QODER_WEB_PAT and ENABLE_QODER_WEB_PROVIDER=true to ${deps.envFilePath}.`);
  deps.log('Curated models: qoder-web/ultimate, qoder-web/qwen3.8-max,');
  deps.log('qoder-web/deepseek-v4-pro, qoder-web/glm-5.3, qoder-web/kimi-k3.');
}

export const HUNYUAN_CONSOLE_URL = 'https://console.tencentcloud.com/tokenhub/apikey';

export async function setupHunyuanApiKey(deps: FlowDeps): Promise<void> {
  const env = await readMergedEnv(deps);

  if (env.HUNYUAN_API_KEY) {
    deps.log(`A Hunyuan API key is already set (${maskKey(env.HUNYUAN_API_KEY)}).`);
    if (!(await deps.prompts.confirm('Replace it?', { default: false }))) {
      return;
    }
  }

  deps.log('How to get a Hunyuan API key:');
  deps.log('  1. Sign in at the international console (console.tencentcloud.com) —');
  deps.log('     the CN console (cloud.tencent.com) is a separate account system.');
  deps.log(`  2. Open the TokenHub API Key page — ${HUNYUAN_CONSOLE_URL}`);
  deps.log('     — select your region, click Create a Key, and copy it.');
  deps.log('  3. TokenHub is pay-per-token: hy4-preview is the flagship; reasoning');
  deps.log('     and the answer share max_tokens, so budget requests generously.');
  deps.log('  4. Legacy TC3 keys (hunyuan.tencentcloudapi.com SecretId/SecretKey');
  deps.log('     pairs) do NOT work here — that API decommissions 2026-12-21.');
  deps.log('  5. CN-account alternative: key from console.cloud.tencent.com/hunyuan');
  deps.log('     /api-key plus HUNYUAN_BASE_URL=https://api.hunyuan.cloud.tencent.com/v1.');

  if (await deps.prompts.confirm('Open the TokenHub API Key page in your browser now?', { default: true })) {
    deps.openBrowser(HUNYUAN_CONSOLE_URL);
    deps.log(`If nothing opens, visit ${HUNYUAN_CONSOLE_URL} manually.`);
  }

  const key = await deps.prompts.password('Paste your Hunyuan API key');
  await updateEnvFile(deps.envFilePath, {
    HUNYUAN_API_KEY: key,
    ENABLE_HUNYUAN_PROVIDER: 'true'
  });
  deps.log(`Saved HUNYUAN_API_KEY and ENABLE_HUNYUAN_PROVIDER=true to ${deps.envFilePath}.`);
  deps.log('Requests are billed per token against your Tencent Cloud account. Curated models:');
  deps.log('hy4-preview, hy3 (hy3-preview left the intl catalog 2026-11-04; CN surfaces may still serve it via HUNYUAN_BASE_URL).');
}

export const MINIMAX_PLATFORM_URL = 'https://platform.minimax.io';

export async function setupMinimaxApiKey(deps: FlowDeps): Promise<void> {
  const env = await readMergedEnv(deps);

  if (env.MINIMAX_API_KEY) {
    deps.log(`A MiniMax API key is already set (${maskKey(env.MINIMAX_API_KEY)}).`);
    if (!(await deps.prompts.confirm('Replace it?', { default: false }))) {
      return;
    }
  }

  deps.log('How to get a MiniMax API key:');
  deps.log(`  1. Sign in at ${MINIMAX_PLATFORM_URL} (the international platform —`);
  deps.log('     CN accounts use the minimaxi.com family, a separate system).');
  deps.log('  2. Create an API Key under the user center — the pay-as-you-go');
  deps.log('     key served at api.minimax.io/v1. Do NOT grab the Subscription');
  deps.log('     Key from Billing → Token Plan: that is the seat key for the');
  deps.log('     subscription surfaces, not this connector.');
  deps.log('  3. MiniMax is pay-as-you-go: M3 bills $0.30/$1.20 per 1M tokens');
  deps.log('     (in/out) up to 512k cumulative input, roughly 2x above that.');
  deps.log('  4. M3 is a thinking model — reasoning and the answer share');
  deps.log('     max_tokens, so budget requests generously.');

  if (await deps.prompts.confirm('Open platform.minimax.io in your browser now?', { default: true })) {
    deps.openBrowser(MINIMAX_PLATFORM_URL);
    deps.log(`If nothing opens, visit ${MINIMAX_PLATFORM_URL} manually.`);
  }

  const key = await deps.prompts.password('Paste your MiniMax API key');
  await updateEnvFile(deps.envFilePath, {
    MINIMAX_API_KEY: key,
    ENABLE_MINIMAX_PROVIDER: 'true'
  });
  deps.log(`Saved MINIMAX_API_KEY and ENABLE_MINIMAX_PROVIDER=true to ${deps.envFilePath}.`);
  deps.log('Requests are billed per token against your MiniMax account. Curated models:');
  deps.log('MiniMax-M3, MiniMax-M2.7 (live ids are capitalized; the still-listed');
  deps.log('M2/M2.1/M2.5 generations and the highspeed variants stay un-curated).');
}

export const MINIMAX_TOKEN_PLAN_URL = 'https://platform.minimax.io/user-center/payment/token-plan';

/**
 * Token Plan twin of {@link setupMinimaxApiKey}: reads and writes only
 * MINIMAX_TOKEN_PLAN_* — the PAYG MINIMAX_API_KEY is a different credential
 * and is never touched.
 */
export async function setupMinimaxTokenPlanKey(deps: FlowDeps): Promise<void> {
  const env = await readMergedEnv(deps);

  if (env.MINIMAX_TOKEN_PLAN_API_KEY) {
    deps.log(`A MiniMax Token Plan Subscription Key is already set (${maskKey(env.MINIMAX_TOKEN_PLAN_API_KEY)}).`);
    if (!(await deps.prompts.confirm('Replace it?', { default: false }))) {
      return;
    }
  }

  deps.log('How to get a MiniMax Token Plan Subscription Key:');
  deps.log(`  1. Sign in at ${MINIMAX_PLATFORM_URL} (the international platform —`);
  deps.log('     CN accounts use the minimaxi.com family, a separate system).');
  deps.log('  2. Subscribe to a Token Plan under Account → Billing → Token Plan —');
  deps.log(`     ${MINIMAX_TOKEN_PLAN_URL}`);
  deps.log('     Plus $22 / Max $55 / Ultra $132 per month, flat fee; usage is');
  deps.log('     metered at PAYG-equivalent rates against your plan.');
  deps.log('  3. Copy the Subscription Key (sk-cp-…) and paste it below. This is NOT');
  deps.log('     the pay-as-you-go API key from the user center — the two are not');
  deps.log('     interchangeable.');
  deps.log('  4. The plan meters two quota windows: a 5-hour rolling window and a');
  deps.log('     weekly window. Both start at your first use, reset independently,');
  deps.log('     and unused usage does not carry over.');

  if (await deps.prompts.confirm('Open platform.minimax.io in your browser now?', { default: true })) {
    deps.openBrowser(MINIMAX_PLATFORM_URL);
    deps.log(`If nothing opens, visit ${MINIMAX_TOKEN_PLAN_URL} manually.`);
  }

  const key = await deps.prompts.password('Paste your MiniMax Token Plan Subscription Key');
  await updateEnvFile(deps.envFilePath, {
    MINIMAX_TOKEN_PLAN_API_KEY: key,
    ENABLE_MINIMAX_TOKEN_PLAN_PROVIDER: 'true'
  });
  deps.log(`Saved MINIMAX_TOKEN_PLAN_API_KEY and ENABLE_MINIMAX_TOKEN_PLAN_PROVIDER=true to ${deps.envFilePath}.`);
  deps.log('The plan serves M3 and M2.7, plus MiniMax-M3.1-Flash (listed on both plans since the 2026-11-04 rename).');
  deps.log('Curated models: minimax-token-plan/MiniMax-M3.1-Flash,');
  deps.log('minimax-token-plan/MiniMax-M3, minimax-token-plan/MiniMax-M2.7.');
}

export const MISTRAL_PLATFORM_URL = 'https://console.mistral.ai';

export async function setupMistralApiKey(deps: FlowDeps): Promise<void> {
  const env = await readMergedEnv(deps);

  if (env.MISTRAL_API_KEY) {
    deps.log(`A Mistral API key is already set (${maskKey(env.MISTRAL_API_KEY)}).`);
    if (!(await deps.prompts.confirm('Replace it?', { default: false }))) {
      return;
    }
  }

  deps.log('How to get a Mistral API key:');
  deps.log(`  1. Sign in at ${MISTRAL_PLATFORM_URL} (La Plateforme —`);
  deps.log('     the same account powers the Vibe consumer app).');
  deps.log('  2. Create a key under API Keys (the "api" kind, served at');
  deps.log('     api.mistral.ai/v1).');
  deps.log('  3. Mistral is pay-as-you-go: Large 3 bills $0.50/$1.50 per 1M');
  deps.log('     tokens (in/out), Medium 3.5 $1.50/$7.50. A Vibe Pro');
  deps.log('     subscription ($14.99/mo) includes $30/month of API credits');
  deps.log('     that spend from this same key.');
  deps.log('  4. The catalog is curated to the current generalist pair — the');
  deps.log('     deprecated Magistral/Devstral/Pixtral families stay out.');

  if (await deps.prompts.confirm('Open console.mistral.ai in your browser now?', { default: true })) {
    deps.openBrowser(MISTRAL_PLATFORM_URL);
    deps.log(`If nothing opens, visit ${MISTRAL_PLATFORM_URL} manually.`);
  }

  const key = await deps.prompts.password('Paste your Mistral API key');
  await updateEnvFile(deps.envFilePath, {
    MISTRAL_API_KEY: key,
    ENABLE_MISTRAL_PROVIDER: 'true'
  });
  deps.log(`Saved MISTRAL_API_KEY and ENABLE_MISTRAL_PROVIDER=true to ${deps.envFilePath}.`);
  deps.log('Requests are billed per token against your La Plateforme account');
  deps.log('(or your Vibe credits). Curated models: mistral-large-4,');
  deps.log('mistral-medium-3.5.');
}

export const COHERE_DASHBOARD_URL = 'https://dashboard.cohere.com';

export async function setupCohereApiKey(deps: FlowDeps): Promise<void> {
  const env = await readMergedEnv(deps);

  if (env.COHERE_API_KEY) {
    deps.log(`A Cohere API key is already set (${maskKey(env.COHERE_API_KEY)}).`);
    if (!(await deps.prompts.confirm('Replace it?', { default: false }))) {
      return;
    }
  }

  deps.log('How to get a Cohere API key:');
  deps.log(`  1. Sign in at ${COHERE_DASHBOARD_URL}.`);
  deps.log('  2. Create a key under API keys (trial keys are self-serve;');
  deps.log('     production keys are pay-as-you-go per token).');
  deps.log('  3. The catalog is curated to the post-2025-09-wave Command A');
  deps.log('     family — command-a-plus-05-2026 (the May 2026 MoE flagship),');
  deps.log('     command-a-03-2025 and command-a-reasoning-08-2025. Everything');
  deps.log('     older died in the 2025-09 deprecation wave and stays out, as');
  deps.log('     do the embed/rerank families (chat connector only).');

  if (await deps.prompts.confirm('Open dashboard.cohere.com in your browser now?', { default: true })) {
    deps.openBrowser(COHERE_DASHBOARD_URL);
    deps.log(`If nothing opens, visit ${COHERE_DASHBOARD_URL} manually.`);
  }

  const key = await deps.prompts.password('Paste your Cohere API key');
  await updateEnvFile(deps.envFilePath, {
    COHERE_API_KEY: key,
    ENABLE_COHERE_PROVIDER: 'true'
  });
  deps.log(`Saved COHERE_API_KEY and ENABLE_COHERE_PROVIDER=true to ${deps.envFilePath}.`);
  deps.log('Requests bill per token against your Cohere account (trial keys');
  deps.log('are rate-limited). Curated models: command-a-plus-05-2026,');
  deps.log('command-a-03-2025, command-a-reasoning-08-2025.');
}

export const NVIDIA_BUILD_URL = 'https://build.nvidia.com';

export async function setupNvidiaApiKey(deps: FlowDeps): Promise<void> {
  const env = await readMergedEnv(deps);

  if (env.NVIDIA_API_KEY) {
    deps.log(`An NVIDIA API key is already set (${maskKey(env.NVIDIA_API_KEY)}).`);
    if (!(await deps.prompts.confirm('Replace it?', { default: false }))) {
      return;
    }
  }

  deps.log('How to get an NVIDIA NIM API key:');
  deps.log(`  1. Sign in at ${NVIDIA_BUILD_URL} (free NVIDIA account).`);
  deps.log('  2. Pick a model (e.g. Nemotron 3 Ultra) and press "Get API');
  deps.log('     Key" — keys are prefixed nvapi- and served at');
  deps.log('     integrate.api.nvidia.com/v1.');
  deps.log('  3. New accounts historically get free trial credits; NVIDIA has');
  deps.log('     been migrating the catalog to pay-as-you-go, so check the');
  deps.log('     current terms on the model page.');
  deps.log('  4. The gateway curates the Nemotron chat pair (Ultra 550B-A55B');
  deps.log('     flagship + 3.5 Lightning fast companion); the ~80-id public');
  deps.log('     catalog mixes in guard models and embedders.');

  if (await deps.prompts.confirm('Open build.nvidia.com in your browser now?', { default: true })) {
    deps.openBrowser(NVIDIA_BUILD_URL);
    deps.log(`If nothing opens, visit ${NVIDIA_BUILD_URL} manually.`);
  }

  const key = await deps.prompts.password('Paste your NVIDIA API key');
  await updateEnvFile(deps.envFilePath, {
    NVIDIA_API_KEY: key,
    ENABLE_NVIDIA_PROVIDER: 'true'
  });
  deps.log(`Saved NVIDIA_API_KEY and ENABLE_NVIDIA_PROVIDER=true to ${deps.envFilePath}.`);
  deps.log('Requests bill against your NVIDIA account credits. Curated models:');
  deps.log('nvidia/nemotron-3-ultra-550b-a55b, nvidia/nemotron-3.5-lightning-30b-a3b.');
}

export const GEMINI_AISTUDIO_URL = 'https://aistudio.google.com';

export async function setupGeminiApiKey(deps: FlowDeps): Promise<void> {
  const env = await readMergedEnv(deps);

  if (env.GEMINI_API_KEY) {
    deps.log(`A Gemini API key is already set (${maskKey(env.GEMINI_API_KEY)}).`);
    if (!(await deps.prompts.confirm('Replace it?', { default: false }))) {
      return;
    }
  }

  deps.log('How to get a Gemini API key:');
  deps.log(`  1. Sign in at ${GEMINI_AISTUDIO_URL} (free Google account).`);
  deps.log('  2. Create an API key — keys serve at');
  deps.log('     generativelanguage.googleapis.com.');
  deps.log('  3. Image generation bills per output image token — no free');
  deps.log('     tier on the image models.');
  deps.log('  4. The connector curates the Nano Banana trio — chat is');
  deps.log('     future scope.');

  if (await deps.prompts.confirm('Open aistudio.google.com in your browser now?', { default: true })) {
    deps.openBrowser(GEMINI_AISTUDIO_URL);
    deps.log(`If nothing opens, visit ${GEMINI_AISTUDIO_URL} manually.`);
  }

  const key = await deps.prompts.password('Paste your Gemini API key');
  await updateEnvFile(deps.envFilePath, {
    GEMINI_API_KEY: key,
    ENABLE_GEMINI_PROVIDER: 'true'
  });
  deps.log(`Saved GEMINI_API_KEY and ENABLE_GEMINI_PROVIDER=true to ${deps.envFilePath}.`);
  deps.log('Requests bill per output image token against your Google account.');
  deps.log('Curated models: gemini/gemini-nano-banana-2.1, gemini/gemini-3-pro-image,');
  deps.log('gemini/gemini-3.1-flash-lite-image.');
}

export async function setupZaiPaygApiKey(deps: FlowDeps): Promise<void> {
  const env = await readMergedEnv(deps);

  if (env.ZAI_API_KEY) {
    deps.log(`A Z.AI API key is already set (${maskKey(env.ZAI_API_KEY)}).`);
    if (!(await deps.prompts.confirm('Replace it?', { default: false }))) {
      return;
    }
  }

  deps.log('How to get a Z.AI API key (PAYG open platform):');
  deps.log(`  1. Sign in at z.ai and open the API-key console (${ZAI_API_KEYS_URL}).`);
  deps.log('  2. Create an API key — this is the PAYG open-platform key, NOT a');
  deps.log('     Coding Plan key (that one configures the zai target).');
  deps.log('  3. Image generation bills per image — glm-image $0.015, cogview-4');
  deps.log('     $0.01 — and the account balance must be positive or every call');
  deps.log('     429s with code 1113 "Insufficient balance or no resource package.');
  deps.log('     Please recharge."');
  deps.log('  4. The connector is image-only — GLM chat stays on the coding-plan/');
  deps.log('     web bridges.');

  if (await deps.prompts.confirm('Open the Z.AI API keys page in your browser now?', { default: true })) {
    deps.openBrowser(ZAI_API_KEYS_URL);
    deps.log(`If nothing opens, visit ${ZAI_API_KEYS_URL} manually.`);
  }

  const key = await deps.prompts.password('Paste your Z.AI API key');
  await updateEnvFile(deps.envFilePath, {
    ZAI_API_KEY: key,
    ENABLE_ZAI_PROVIDER: 'true'
  });
  deps.log(`Saved ZAI_API_KEY and ENABLE_ZAI_PROVIDER=true to ${deps.envFilePath}.`);
  deps.log('Requests bill per image against your Z.AI account balance. Curated models:');
  deps.log('zai/glm-image, zai/cogview-4-250304.');
}

export const PERPLEXITY_CONSOLE_URL = 'https://console.perplexity.ai';

export async function setupPerplexityApiKey(deps: FlowDeps): Promise<void> {
  const env = await readMergedEnv(deps);

  if (env.PERPLEXITY_API_KEY) {
    deps.log(`A Perplexity API key is already set (${maskKey(env.PERPLEXITY_API_KEY)}).`);
    if (!(await deps.prompts.confirm('Replace it?', { default: false }))) {
      return;
    }
  }

  deps.log('How to get a Perplexity API key:');
  deps.log(`  1. Sign in at ${PERPLEXITY_CONSOLE_URL}.`);
  deps.log('  2. Create an API key (pplx-…) under API Keys — it serves the Agent');
  deps.log('     API at api.perplexity.ai/v1 (OpenAI Responses protocol).');
  deps.log('  3. Pay-as-you-go USD per 1M: kimi-k3 $3/$15, glm-5.3 $1.40/$4.40,');
  deps.log('     glm-5.3-flash $0.15/$0.50, nemotron-3-ultra-550b-a55b $0.25/$2.50.');
  deps.log('  4. Note: the separate Router API (/router/v1, chat+Anthropic Messages');
  deps.log('     protocols) is limited-preview (api@perplexity.ai) — this connector');
  deps.log('     uses the generally-available Agent API.');

  if (await deps.prompts.confirm('Open console.perplexity.ai in your browser now?', { default: true })) {
    deps.openBrowser(PERPLEXITY_CONSOLE_URL);
    deps.log(`If nothing opens, visit ${PERPLEXITY_CONSOLE_URL} manually.`);
  }

  const key = await deps.prompts.password('Paste your Perplexity API key');
  await updateEnvFile(deps.envFilePath, {
    PERPLEXITY_API_KEY: key,
    ENABLE_PERPLEXITY_PROVIDER: 'true'
  });
  deps.log(`Saved PERPLEXITY_API_KEY and ENABLE_PERPLEXITY_PROVIDER=true to ${deps.envFilePath}.`);
  deps.log('Requests are billed per token against your Perplexity account. Curated models:');
  deps.log('kimi-k3, glm-5.3, glm-5.3-flash, nemotron-3-ultra-550b-a55b.');
}

export async function setupQwencloudWeb(deps: FlowDeps): Promise<void> {
  const env = await readMergedEnv(deps);

  deps.log('The qwencloud-web provider bridges qwencloud.com /try-ai natively — no sidecar needed.');
  deps.log('It captures a logged-in QwenCloud browser session: a Chrome window opens on a');
  deps.log('persistent profile, you sign in by hand (email + verification code), and the session');
  deps.log('is stored in .qwencloud-web-token.env (mode 0600) next to your .env.');

  if (env.QWENCLOUD_WEB_SESSION) {
    deps.log('A QWENCLOUD_WEB_SESSION is already set in the environment.');
    if (!(await deps.prompts.confirm('Capture a fresh session anyway?', { default: false }))) {
      if (env.ENABLE_QWENCLOUD_WEB_PROVIDER !== 'true') {
        await updateEnvFile(deps.envFilePath, { ENABLE_QWENCLOUD_WEB_PROVIDER: 'true' });
        deps.log('Enabled ENABLE_QWENCLOUD_WEB_PROVIDER=true in .env.');
      }
      return;
    }
  }

  const action = await deps.prompts.select('How do you want to capture the QwenCloud web session?', [
    {
      value: 'browser',
      label: 'Browser login capture (recommended)',
      hint: 'runs npm run auth:qwencloud-web; sign in inside the opened window'
    },
    {
      value: 'paste',
      label: 'Paste a session manually',
      hint: 'QWENCLOUD_WEB_SESSION JSON blob, raw Cookie header, or "cookie=…; bx-ua=…; bx-umidtoken=…" from DevTools'
    },
    { value: 'skip', label: 'Skip qwencloud-web setup' }
  ]);

  if (action === 'skip') {
    return;
  }

  if (action === 'browser') {
    if (
      await deps.prompts.confirm(
        'Open a Chrome window and sign in to qwencloud.com now? (up to 10 minutes)',
        { default: true }
      )
    ) {
      const code = await deps.runCommand('npm', ['run', 'auth:qwencloud-web']);
      if (code === 0) {
        deps.log('Session captured into .qwencloud-web-token.env; the gateway picks it up on start.');
        await updateEnvFile(deps.envFilePath, { ENABLE_QWENCLOUD_WEB_PROVIDER: 'true' });
        deps.log('Enabled ENABLE_QWENCLOUD_WEB_PROVIDER=true.');
        deps.log('QwenCloud web models appear as qwencloud-web/<model-id> after restart.');
        return;
      }
      deps.log('Login capture failed. It needs a Chromium binary (QWENCLOUD_BROWSER_PATH helps);');
      deps.log('see docs/QWENCLOUD-WEB-GUIDE.md, or paste below.');
      await pasteQwencloudSession(deps);
    }
  } else {
    await pasteQwencloudSession(deps);
  }

  await updateEnvFile(deps.envFilePath, { ENABLE_QWENCLOUD_WEB_PROVIDER: 'true' });
  deps.log('Enabled ENABLE_QWENCLOUD_WEB_PROVIDER=true.');
  deps.log('QwenCloud web models appear as qwencloud-web/<model-id> after restart.');
}

/** Pastes go to the 0600 token file rather than .env: JSON blobs belong in the gitignored store. */
async function pasteQwencloudSession(deps: FlowDeps): Promise<void> {
  const pasted = await deps.prompts.password(
    'Paste QWENCLOUD_WEB_SESSION (JSON blob from the login capture, the raw Cookie header, or cookie=…; bx-ua=…; bx-umidtoken=…)'
  );
  const value = pasted.trim();
  if (!value) {
    return;
  }

  const { chmod, writeFile } = await import('node:fs/promises');
  const path = join(deps.envFilePath, '..', '.qwencloud-web-token.env');
  await writeFile(path, `QWENCLOUD_WEB_SESSION=${value}\n`, { mode: 0o600 });
  await chmod(path, 0o600).catch(() => {
    // Some filesystems reject chmod; the write already succeeded.
  });
  deps.log(`Saved to ${path} — the gateway picks it up on start.`);
}

export async function setupZaiWeb(deps: FlowDeps): Promise<void> {
  const env = await readMergedEnv(deps);
  const baseUrl = env.ZAI_WEB_BASE_URL ?? ZAI_WEB_DEFAULT_BASE_URL;
  const fetch = deps.fetch ?? globalThis.fetch;
  const reachable = await probeSidecar(baseUrl, env.ZAI_WEB_API_KEY, fetch);

  deps.log(`GLM-Free-API sidecar at ${baseUrl} — ${reachable ? 'reachable' : 'not reachable'}.`);
  if (!reachable) {
    deps.log('The zai-web provider routes through a local GLM-Free-API sidecar. Quick start:');
    deps.log(`  git clone ${GLM_FREE_API_URL} && cd GLM-Free-API`);
    deps.log('  go run github.com/mxschmitt/playwright-go/cmd/playwright@v0.6201.1 install --with-deps chromium');
    deps.log('  go run ./cmd/token-collector --tokens 12 --batch 2 --parallel 1 --no-tui');
    deps.log('  ZAI_TOKEN=<chat.z.ai session token> AUTH_TOKEN=<sidecar key> go run .');
    deps.log('  Full guide: docs/ZAI-WEB-GUIDE.md (or https://github.com/mdedirudianto/miaw-token/blob/main/docs/ZAI-WEB-GUIDE.md)');
  }

  if (deps.extractorScriptPath) {
    if (await deps.detect('python3')) {
      if (
        await deps.prompts.confirm(
          'Extract your chat.z.ai session token from installed browsers now? (runs scripts/extract-zai-web-token.py)',
          { default: true }
        )
      ) {
        const outputPath = join(deps.envFilePath, '..', '.zai-web-token.env');
        const code = await deps.runCommand('python3', [deps.extractorScriptPath, '--check', '--write', outputPath]);
        if (code === 0) {
          deps.log(`Session token written to ${outputPath} (ZAI_TOKEN=..., masked).`);
          deps.log('Start the sidecar with ZAI_TOKEN from that file: ZAI_TOKEN="$(sed -n \'s/^ZAI_TOKEN=//p\' .zai-web-token.env)".');
        } else {
          deps.log('Extraction failed. Extract the token manually: chat.z.ai → DevTools → Local Storage → `token`.');
        }
      }
    } else {
      deps.log('python3 was not found. Extract the token manually: chat.z.ai → DevTools → Local Storage → `token`.');
    }
  } else {
    deps.log('Extractor script not found in this checkout. Extract the token manually per docs/ZAI-WEB-GUIDE.md.');
  }

  const sidecarKey = await deps.prompts.text('Sidecar AUTH_TOKEN (ZAI_WEB_API_KEY — the key clients present to the sidecar)', {
    default: env.ZAI_WEB_API_KEY ?? `miaw-sidecar-${Math.random().toString(36).slice(2, 10)}`
  });
  const confirmedBase = await deps.prompts.text('Sidecar base URL', { default: baseUrl });

  await updateEnvFile(deps.envFilePath, {
    ZAI_WEB_API_KEY: sidecarKey,
    ZAI_WEB_BASE_URL: confirmedBase,
    ENABLE_ZAI_WEB_PROVIDER: 'true'
  });
  deps.log(`Saved ZAI_WEB_* settings and ENABLE_ZAI_WEB_PROVIDER=true to ${deps.envFilePath}.`);
  deps.log('Start the sidecar with the same AUTH_TOKEN, then restart the gateway.');
}

export async function setupQwenWeb(deps: FlowDeps): Promise<void> {
  const env = await readMergedEnv(deps);

  deps.log('The qwen-web provider bridges chat.qwen.ai natively — no sidecar needed.');
  deps.log('It needs your chat.qwen.ai session token (a ~30-day JWT) and a local Chromium');
  deps.log('for automatic anti-bot clearance (the Playwright cache from the zai sidecar works).');

  if (deps.qwenExtractorScriptPath && (await deps.detect('python3'))) {
    if (
      await deps.prompts.confirm(
        'Extract your chat.qwen.ai session token from installed browsers now? (runs scripts/extract-qwen-web-token.py)',
        { default: true }
      )
    ) {
      const outputPath = join(deps.envFilePath, '..', '.qwen-web-token.env');
      const code = await deps.runCommand('python3', [
        deps.qwenExtractorScriptPath,
        '--check',
        '--write',
        outputPath
      ]);
      if (code === 0) {
        deps.log(`Session token written to ${outputPath} (QWEN_WEB_TOKEN=..., masked).`);
        deps.log('The gateway picks it up from there when QWEN_WEB_TOKEN is unset.');
      } else {
        deps.log('Extraction failed. Log in at https://chat.qwen.ai, then DevTools → Application → Local Storage → `token`.');
      }
    }
  } else {
    deps.log('Extractor unavailable. Log in at https://chat.qwen.ai, then copy the token from');
    deps.log('DevTools → Application → Local Storage → `token` and paste it below.');
  }

  const token = await deps.prompts.password('Paste your chat.qwen.ai session token (blank to keep the file/env value)');
  const updates: Record<string, string> = { ENABLE_QWEN_WEB_PROVIDER: 'true' };

  if (token.trim()) {
    updates.QWEN_WEB_TOKEN = token.trim();
  }

  await updateEnvFile(deps.envFilePath, updates);
  deps.log(`Saved ENABLE_QWEN_WEB_PROVIDER=true${token.trim() ? ' and QWEN_WEB_TOKEN' : ''} to ${deps.envFilePath}.`);
  deps.log('Qwen web models appear as qwen-web/<model> (e.g. qwen-web/qwen3.8-max) after restart.');
}

export async function setupChatgptWeb(deps: FlowDeps): Promise<void> {
  const env = await readMergedEnv(deps);

  deps.log('The chatgpt-web provider bridges chatgpt.com natively — no sidecar needed.');
  deps.log('It captures a logged-in ChatGPT (subscription) browser session: a Chrome window');
  deps.log('opens on a fresh profile, you sign in by hand, and the session cookies are stored');
  deps.log('in .chatgpt-web-token.env (mode 0600) next to your .env.');

  if (env.CHATGPT_WEB_SESSION) {
    deps.log('A CHATGPT_WEB_SESSION is already set in the environment.');
    if (!(await deps.prompts.confirm('Capture a fresh session anyway?', { default: false }))) {
      if (env.ENABLE_CHATGPT_WEB_PROVIDER !== 'true') {
        await updateEnvFile(deps.envFilePath, { ENABLE_CHATGPT_WEB_PROVIDER: 'true' });
        deps.log('Enabled ENABLE_CHATGPT_WEB_PROVIDER=true in .env.');
      }
      return;
    }
  }

  const action = await deps.prompts.select('How do you want to capture the ChatGPT web session?', [
    {
      value: 'extract',
      label: 'Extract from your logged-in browser (recommended)',
      hint: 'reads the chatgpt.com cookies from Chrome — may show one macOS Keychain "Allow" prompt'
    },
    {
      value: 'browser',
      label: 'Browser login capture',
      hint: 'runs npm run auth:chatgpt-web; sign in inside the opened window (fresh profile)'
    },
    {
      value: 'paste',
      label: 'Paste a session manually',
      hint: 'CHATGPT_WEB_SESSION JSON blob (or bare session cookie) into .chatgpt-web-token.env'
    },
    { value: 'skip', label: 'Skip chatgpt-web setup' }
  ]);

  if (action === 'skip') {
    return;
  }

  if (action === 'extract') {
    if (deps.chatgptExtractorScriptPath) {
      const outputPath = join(deps.envFilePath, '..', '.chatgpt-web-token.env');
      const code = await deps.runCommand('node', [
        deps.chatgptExtractorScriptPath,
        '--write',
        outputPath
      ]);
      if (code === 0) {
        deps.log(`Session written to ${outputPath} — the gateway picks it up on start.`);
        await updateEnvFile(deps.envFilePath, { ENABLE_CHATGPT_WEB_PROVIDER: 'true' });
        deps.log('Enabled ENABLE_CHATGPT_WEB_PROVIDER=true.');
        deps.log('The resident Chrome stays hidden (headless) on chatgpt-web requests; it only');
        deps.log('spawns on the first real request. Set CHATGPT_WEB_HEADLESS=false to see the window');
        deps.log('(e.g. to solve a Cloudflare challenge by hand), or CHATGPT_WEB_TRANSPORT=node');
        deps.log('to try plain Node fetch first).');
        return;
      }
      deps.log('Extraction failed. Fall back to the browser login capture or paste below.');
    } else {
      deps.log('Extractor script not found in this checkout; use the browser capture or paste.');
    }
  }

  if (action === 'browser') {
    if (
      await deps.prompts.confirm(
        'Open a Chrome window and sign in to chatgpt.com now? (up to 5 minutes)',
        { default: true }
      )
    ) {
      const code = await deps.runCommand('npm', ['run', 'auth:chatgpt-web']);
      if (code === 0) {
        deps.log('Session captured into .chatgpt-web-token.env; the gateway picks it up on start.');
      } else {
        deps.log('Login capture failed. It needs Node >= 22 and a Chromium binary');
        deps.log('(CHATGPT_BROWSER_PATH helps); see docs/CHATGPT-WEB-GUIDE.md, or paste below.');
        await pasteSession(deps);
      }
    }
  } else {
    await pasteSession(deps);
  }

  await updateEnvFile(deps.envFilePath, { ENABLE_CHATGPT_WEB_PROVIDER: 'true' });
  deps.log('Enabled ENABLE_CHATGPT_WEB_PROVIDER=true.');
  deps.log('ChatGPT web models appear as chatgpt-web/<slug> (e.g. chatgpt-web/auto) after restart.');
}

/**
 * Pastes go to the 0600 token file rather than .env: dotenv's double-quote
 * escaping mangles JSON blobs on the read-back, and the session belongs in
 * the gitignored store anyway.
 */
async function pasteSession(deps: FlowDeps): Promise<void> {
  const pasted = await deps.prompts.password(
    'Paste CHATGPT_WEB_SESSION (JSON blob from the login capture, or the bare __Secure-next-auth.session-token cookie)'
  );
  const value = pasted.trim();
  if (!value) {
    return;
  }

  const { chmod, writeFile } = await import('node:fs/promises');
  const path = join(deps.envFilePath, '..', '.chatgpt-web-token.env');
  await writeFile(path, `CHATGPT_WEB_SESSION=${value}\n`, { mode: 0o600 });
  await chmod(path, 0o600).catch(() => {
    // Windows and some filesystems reject chmod; the write already succeeded.
  });
  deps.log(`Saved the session to ${path} (mode 0600); the gateway picks it up on start.`);
  if (!value.startsWith('{')) {
    deps.log('A bare cookie works, but the JSON blob also pins the user agent and device id');
    deps.log('Cloudflare binds the session to — prefer the browser capture when possible.');
  }
}

export async function setupGeminiWeb(deps: FlowDeps): Promise<void> {
  const env = await readMergedEnv(deps);

  deps.log('The gemini-web provider bridges gemini.google.com natively — no sidecar needed.');
  deps.log('It captures a logged-in Google session: a Chrome window opens, you sign in with');
  deps.log('your Google account by hand, and the session cookies are stored in');
  deps.log('.gemini-web-token.env (mode 0600) next to your .env.');

  if (env.GEMINI_WEB_SESSION) {
    deps.log('A GEMINI_WEB_SESSION is already set in the environment.');
    if (!(await deps.prompts.confirm('Capture a fresh session anyway?', { default: false }))) {
      if (env.ENABLE_GEMINI_WEB_PROVIDER !== 'true') {
        await updateEnvFile(deps.envFilePath, { ENABLE_GEMINI_WEB_PROVIDER: 'true' });
        deps.log('Enabled ENABLE_GEMINI_WEB_PROVIDER=true in .env.');
      }
      return;
    }
  }

  const action = await deps.prompts.select('How do you want to capture the Gemini web session?', [
    {
      value: 'browser',
      label: 'Browser login capture (recommended)',
      hint: 'runs npm run auth:gemini-web; sign in inside the opened window (persistent profile)'
    },
    {
      value: 'paste',
      label: 'Paste a session manually',
      hint: 'GEMINI_WEB_SESSION JSON blob (or a raw Cookie header with __Secure-1PSID) into .gemini-web-token.env'
    },
    { value: 'skip', label: 'Skip gemini-web setup' }
  ]);

  if (action === 'skip') {
    return;
  }

  if (action === 'browser') {
    if (
      await deps.prompts.confirm(
        'Open a Chrome window and sign in to gemini.google.com now? (up to 10 minutes)',
        { default: true }
      )
    ) {
      const code = await deps.runCommand('npm', ['run', 'auth:gemini-web']);
      if (code === 0) {
        deps.log('Session captured into .gemini-web-token.env; the gateway picks it up on start.');
      } else {
        deps.log('Login capture failed. It needs Node >= 22 and a Chromium binary');
        deps.log('(GEMINI_BROWSER_PATH helps); see docs/GEMINI-WEB-GUIDE.md, or paste below.');
        await pasteGeminiSession(deps);
      }
    }
  } else {
    await pasteGeminiSession(deps);
  }

  await updateEnvFile(deps.envFilePath, { ENABLE_GEMINI_WEB_PROVIDER: 'true' });
  deps.log('Enabled ENABLE_GEMINI_WEB_PROVIDER=true.');
  deps.log('Gemini web models appear as gemini-web/<name> (e.g. gemini-web/auto) after restart.');
}

/** Pastes go to the 0600 token file rather than .env, like the chatgpt-web flow. */
async function pasteGeminiSession(deps: FlowDeps): Promise<void> {
  const pasted = await deps.prompts.password(
    'Paste GEMINI_WEB_SESSION (JSON blob from the login capture, or a raw gemini.google.com Cookie header)'
  );
  const value = pasted.trim();
  if (!value) {
    return;
  }

  const { chmod, writeFile } = await import('node:fs/promises');
  const path = join(deps.envFilePath, '..', '.gemini-web-token.env');
  await writeFile(path, `GEMINI_WEB_SESSION=${value}\n`, { mode: 0o600 });
  await chmod(path, 0o600).catch(() => {
    // Windows and some filesystems reject chmod; the write already succeeded.
  });
  deps.log(`Saved the session to ${path} (mode 0600); the gateway picks it up on start.`);
  if (!value.startsWith('{')) {
    deps.log('A raw cookie header works, but the JSON blob also pins the user agent Google binds');
    deps.log('the session to — prefer the browser capture when possible.');
  }
}

export async function setupOpenAiKey(deps: FlowDeps): Promise<void> {
  const env = await readMergedEnv(deps);

  if (env.OPENAI_API_KEY) {
    deps.log(`An OpenAI API key is already set (${maskKey(env.OPENAI_API_KEY)}).`);
    if (!(await deps.prompts.confirm('Replace it?', { default: false }))) {
      return;
    }
  } else {
    deps.log('The official OpenAI API key is optional — the ChatGPT subscription sign-in covers chat models.');
  }

  const key = await deps.prompts.password('Paste your OpenAI API key (https://platform.openai.com/api-keys)');
  await updateEnvFile(deps.envFilePath, { OPENAI_API_KEY: key });
  deps.log(`Saved OPENAI_API_KEY to ${deps.envFilePath}.`);
}

export async function setupCodex(deps: FlowDeps): Promise<void> {
  const env = await readMergedEnv(deps);
  const installed = await deps.detect('codex');

  if (!installed) {
    deps.log('The Codex CLI (`codex`) was not found on your PATH.');
    deps.log('Install it from https://developers.openai.com/codex/ and run `codex login`, then re-run this setup.');
    return;
  }

  deps.log('Codex CLI detected. miaw-token shells out to `codex exec`; auth is owned by `codex login`.');
  if (await deps.prompts.confirm('Run `codex login` now?', { default: true })) {
    await deps.runCommand('codex', ['login']);
  }
  if (
    env.ENABLE_CODEX_PROVIDER !== 'true' &&
    (await deps.prompts.confirm('Enable the codex provider in .env?', { default: true }))
  ) {
    await updateEnvFile(deps.envFilePath, { ENABLE_CODEX_PROVIDER: 'true' });
    deps.log('Enabled ENABLE_CODEX_PROVIDER=true in .env.');
  }
}

function maskKey(value: string): string {
  return `***${value.slice(-4)}`;
}

export async function setupOpenAICompatible(deps: FlowDeps): Promise<void> {
  const env = await readMergedEnv(deps);

  deps.log('Connect any OpenAI-compatible endpoint — host presets (Groq,');
  deps.log('Cerebras, Together, Fireworks, DeepInfra, Novita, SiliconFlow,');
  deps.log('Chutes) or a self-hosted vLLM / ollama server. Two modes:');
  deps.log('  - single endpoint: OPENAI_COMPATIBLE_BASE_URL + OPENAI_COMPATIBLE_API_KEY');
  deps.log('  - several endpoints: gitignored .miaw/openai-compatible.json');
  deps.log('See docs/OPENAI-COMPATIBLE-GUIDE.md for the full preset table.');

  const mode = await deps.prompts.select('Configure how?', [
    { value: 'preset', label: 'A host preset (Groq, SiliconFlow, …)' },
    { value: 'custom', label: 'Custom / self-hosted endpoint (vLLM, ollama, …)' },
    { value: 'single', label: 'Single endpoint via .env (OPENAI_COMPATIBLE_*)' }
  ]);

  if (mode !== 'preset' && mode !== 'custom' && mode !== 'single') {
    deps.log('Skipped.');
    return;
  }

  if (mode === 'single') {
    const baseUrl = (
      await deps.prompts.text('Base URL (e.g. https://api.groq.com/openai/v1)')
    ).trim();
    if (!baseUrl) {
      deps.log('No base URL given — nothing written.');
      return;
    }
    const key = await deps.prompts.password(`API key for ${baseUrl}`);
    await updateEnvFile(deps.envFilePath, {
      OPENAI_COMPATIBLE_BASE_URL: baseUrl,
      OPENAI_COMPATIBLE_API_KEY: key,
      ENABLE_OPENAI_COMPATIBLE_PROVIDER: 'true'
    });
    deps.log(`Saved OPENAI_COMPATIBLE_BASE_URL/OPENAI_COMPATIBLE_API_KEY to ${deps.envFilePath}.`);
    deps.log('Models resolve as openai-compatible/<upstream-id>.');
    return;
  }

  let name: string;
  let baseUrl: string | undefined;
  if (mode === 'preset') {
    const presetChoice = await deps.prompts.select(
      'Which host?',
      OPENAI_COMPATIBLE_PRESETS.map((preset) => ({
        value: preset.id,
        label: `${preset.label} — ${preset.baseUrl} (${preset.notes})`
      }))
    );
    const preset = findOpenAICompatiblePresetById(presetChoice);
    if (!preset) {
      deps.log('Skipped.');
      return;
    }
    name = preset.id;
    deps.log(`Key signup page: ${preset.signupUrl}`);
    if (await deps.prompts.confirm('Open the signup page in your browser now?', { default: true })) {
      deps.openBrowser(preset.signupUrl);
    }
  } else {
    name = (await deps.prompts.text('Endpoint name (lowercase letters, digits, dashes)', { default: 'my-endpoint' })).trim();
    baseUrl = (await deps.prompts.text('Base URL (e.g. http://127.0.0.1:8000/v1)')).trim();
  }

  const preset = findOpenAICompatiblePresetById(name);
  const defaultKeyEnv = preset?.keyEnv ?? `OPENAI_COMPATIBLE_${name.replace(/[^a-z0-9]+/gi, '_').toUpperCase()}_API_KEY`;
  const keyEnv = (await deps.prompts.text(`Env var holding the API key`, { default: defaultKeyEnv })).trim();
  const apiKey = await deps.prompts.password(`API key for ${name} (stored in ${keyEnv} in .env)`);

  const { readFile, writeFile, mkdir, chmod } = await import('node:fs/promises');
  const { dirname, isAbsolute, join, resolve } = await import('node:path');
  const override = env[OPENAI_COMPATIBLE_ENDPOINTS_FILE_ENV];
  const configPath = override
    ? isAbsolute(override)
      ? override
      : resolve(process.cwd(), override)
    : join(dirname(deps.envFilePath), OPENAI_COMPATIBLE_DEFAULT_ENDPOINTS_FILE);

  let existing: Record<string, unknown> = {};
  try {
    existing = JSON.parse(await readFile(configPath, 'utf8')) as Record<string, unknown>;
    deps.log(`Merging into existing ${configPath}.`);
  } catch {
    // absent file — start fresh
  }

  const entry: Record<string, unknown> = { keyEnv };
  if (baseUrl) {
    entry.baseUrl = baseUrl;
  }
  existing[name] = entry;

  await mkdir(dirname(configPath), { recursive: true });
  await writeFile(configPath, `${JSON.stringify(existing, null, 2)}\n`);
  await chmod(configPath, 0o600);
  deps.log(`Wrote endpoint "${name}" to ${configPath} (gitignored).`);

  await updateEnvFile(deps.envFilePath, {
    [keyEnv]: apiKey,
    ENABLE_OPENAI_COMPATIBLE_PROVIDER: 'true'
  });
  deps.log(`Saved ${keyEnv} and ENABLE_OPENAI_COMPATIBLE_PROVIDER=true to ${deps.envFilePath}.`);
  deps.log(`Models resolve as openai-compatible:${name}/<upstream-id>.`);
}
