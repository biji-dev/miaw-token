import type { ProviderId } from '@miaw-token/ai';

/** Per-provider accent classes; static strings so Tailwind can see them. */
const badgeClasses: Record<string, string> = {
  openai: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
  anthropic: 'border-orange-500/40 bg-orange-500/10 text-orange-300',
  codex: 'border-sky-500/40 bg-sky-500/10 text-sky-300',
  'openai-subscription': 'border-teal-500/40 bg-teal-500/10 text-teal-300',
  'zai-subscription': 'border-violet-500/40 bg-violet-500/10 text-violet-300',
  'zai-web': 'border-fuchsia-500/40 bg-fuchsia-500/10 text-fuchsia-300',
  'qwen-web': 'border-indigo-500/40 bg-indigo-500/10 text-indigo-300',
  'chatgpt-web': 'border-cyan-500/40 bg-cyan-500/10 text-cyan-300',
  'gemini-web': 'border-blue-500/40 bg-blue-500/10 text-blue-300',
  qwencloud: 'border-purple-500/40 bg-purple-500/10 text-purple-300',
  'qwencloud-web': 'border-rose-500/40 bg-rose-500/10 text-rose-300'
};

const fallbackBadge = 'border-zinc-500/40 bg-zinc-500/10 text-zinc-300';

export function providerBadgeClass(provider: ProviderId | string): string {
  return badgeClasses[provider] ?? fallbackBadge;
}

export function providerDisplayName(provider: ProviderId | string): string {
  switch (provider) {
    case 'openai':
      return 'OpenAI';
    case 'anthropic':
      return 'Claude';
    case 'openai-subscription':
      return 'ChatGPT';
    case 'zai-subscription':
      return 'Z.AI Plan';
    case 'zai-web':
      return 'Z.AI Web';
    case 'qwen-web':
      return 'Qwen Web';
    case 'chatgpt-web':
      return 'ChatGPT Web';
    case 'gemini-web':
      return 'Gemini Web';
    case 'qwencloud':
      return 'QwenCloud';
    case 'qwencloud-web':
      return 'QwenCloud Web';
    case 'codex':
      return 'Codex';
    default:
      return provider;
  }
}

/** The .env flag that opts a provider out (providers are enabled by default). */
export function providerEnableVar(provider: ProviderId | string): string {
  switch (provider) {
    case 'codex':
      return 'ENABLE_CODEX_PROVIDER';
    case 'openai-subscription':
      return 'ENABLE_OPENAI_SUBSCRIPTION_PROVIDER';
    case 'zai-subscription':
      return 'ENABLE_ZAI_SUBSCRIPTION_PROVIDER';
    case 'zai-web':
      return 'ENABLE_ZAI_WEB_PROVIDER';
    case 'qwen-web':
      return 'ENABLE_QWEN_WEB_PROVIDER';
    case 'chatgpt-web':
      return 'ENABLE_CHATGPT_WEB_PROVIDER';
    case 'gemini-web':
      return 'ENABLE_GEMINI_WEB_PROVIDER';
    case 'qwencloud':
      return 'ENABLE_QWENCLOUD_PROVIDER';
    case 'qwencloud-web':
      return 'ENABLE_QWENCLOUD_WEB_PROVIDER';
    default:
      return '';
  }
}

/**
 * How a provider bills and talks upstream — "auth · billing":
 * real API calls with a metered key, an OAuth/subscription quota, a Coding
 * Plan key, the Codex CLI, or a web-chat bridge like chat.z.ai / chat.qwen.ai
 * (not a real API).
 */
export function providerMethodLabel(provider: {
  id: ProviderId | string;
  auth: { preferred: 'oauth' | 'api-key' | 'external' };
}): string {
  if (
    provider.id === 'zai-web' ||
    provider.id === 'qwen-web' ||
    provider.id === 'chatgpt-web' ||
    provider.id === 'gemini-web' ||
    provider.id === 'qwencloud-web'
  ) {
    return 'Web · session';
  }
  if (provider.auth.preferred === 'external') {
    return 'CLI · subs';
  }
  if (provider.auth.preferred === 'oauth') {
    return 'OAuth · subs';
  }
  // QwenCloud keys are either Token Plan subscription (sk-sp-…) or
  // pay-as-you-go; both ride the same provider.
  if (provider.id === 'qwencloud') {
    return 'API · plan/PAYG';
  }
  return provider.id === 'zai-subscription' ? 'API · plan' : 'API · metered';
}

/** Transport behind a provider: real API call vs web-chat bridge. */
export function providerTransport(provider: ProviderId | string): 'api' | 'web' {
  return provider === 'zai-web' ||
    provider === 'qwen-web' ||
    provider === 'chatgpt-web' ||
    provider === 'gemini-web' ||
    provider === 'qwencloud-web'
    ? 'web'
    : 'api';
}
