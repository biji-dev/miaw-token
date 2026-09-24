import type { ProviderId } from '@miaw-token/ai';

/**
 * Per-provider presentation metadata. Distinct hues belong to companies, not
 * individual providers — eleven similar accents read as noise, five hue
 * families plus monograms stay scannable. Class strings are static literals
 * so Tailwind can see them.
 */
export type ProviderHue = 'emerald' | 'orange' | 'violet' | 'cyan' | 'blue';

interface ProviderMeta {
  displayName: string;
  hue: ProviderHue;
  /** Two-letter monogram shown wherever a logo would go. */
  monogram: string;
}

const META: Record<string, ProviderMeta> = {
  openai: { displayName: 'OpenAI API', hue: 'emerald', monogram: 'OA' },
  codex: { displayName: 'Codex CLI', hue: 'emerald', monogram: 'CX' },
  'openai-subscription': { displayName: 'ChatGPT', hue: 'emerald', monogram: 'CG' },
  'chatgpt-web': { displayName: 'ChatGPT Web', hue: 'emerald', monogram: 'CW' },
  anthropic: { displayName: 'Claude', hue: 'orange', monogram: 'CL' },
  'zai-subscription': { displayName: 'Z.AI Plan', hue: 'violet', monogram: 'ZP' },
  'zai-web': { displayName: 'Z.AI Web', hue: 'violet', monogram: 'ZW' },
  'qwen-web': { displayName: 'Qwen Web', hue: 'cyan', monogram: 'QW' },
  qwencloud: { displayName: 'QwenCloud', hue: 'cyan', monogram: 'QC' },
  'qwencloud-web': { displayName: 'QwenCloud Web', hue: 'cyan', monogram: 'QN' },
  'gemini-web': { displayName: 'Gemini Web', hue: 'blue', monogram: 'GW' }
};

const fallbackMeta = (id: string): ProviderMeta => ({
  displayName: id,
  hue: 'cyan',
  monogram: (id.replace(/[^a-z]/gi, '').slice(0, 2) || '??').toUpperCase()
});

export function providerMeta(provider: ProviderId | string): ProviderMeta {
  return META[provider] ?? fallbackMeta(String(provider));
}

export function providerDisplayName(provider: ProviderId | string): string {
  return META[provider]?.displayName ?? fallbackMeta(String(provider)).displayName;
}

export function providerMonogram(provider: ProviderId | string): string {
  return META[provider]?.monogram ?? fallbackMeta(String(provider)).monogram;
}

const AVATAR_CLASSES: Record<ProviderHue, string> = {
  emerald: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 ring-emerald-400/30',
  orange: 'bg-orange-500/15 text-orange-700 dark:text-orange-300 ring-orange-400/30',
  violet: 'bg-violet-500/15 text-violet-700 dark:text-violet-300 ring-violet-400/30',
  cyan: 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 ring-cyan-400/30',
  blue: 'bg-blue-500/15 text-blue-700 dark:text-blue-300 ring-blue-400/30'
};

const CHIP_CLASSES: Record<ProviderHue, string> = {
  emerald: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  orange: 'border-orange-500/40 bg-orange-500/10 text-orange-700 dark:text-orange-300',
  violet: 'border-violet-500/40 bg-violet-500/10 text-violet-700 dark:text-violet-300',
  cyan: 'border-cyan-500/40 bg-cyan-500/10 text-cyan-700 dark:text-cyan-300',
  blue: 'border-blue-500/40 bg-blue-500/10 text-blue-700 dark:text-blue-300'
};

/** Classes for the small square monogram avatar. */
export function providerAvatarClass(provider: ProviderId | string): string {
  return AVATAR_CLASSES[providerMeta(provider).hue];
}

/** Classes for the bordered accent chip (used sparingly — filters, popovers). */
export function providerBadgeClass(provider: ProviderId | string): string {
  return CHIP_CLASSES[providerMeta(provider).hue];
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

export interface ProviderLinks {
  /** Repo docs page for this provider. */
  docs?: string;
  /** Terminal equivalent of the panel actions, for anything the browser can't finish. */
  cli?: string;
  /** Where the credential itself comes from, when it's a console or a login page. */
  setup?: { label: string; url: string };
}

const LINKS: Record<string, ProviderLinks> = {
  openai: {
    docs: '/docs/keys-and-tokens',
    cli: 'npm run setup openai',
    setup: { label: 'Get an OpenAI API key', url: 'https://platform.openai.com/api-keys' }
  },
  anthropic: { docs: '/docs/claude-oauth', cli: 'npm run setup claude' },
  codex: { docs: '/docs/codex-subscription', cli: 'codex login' },
  'openai-subscription': {
    docs: '/docs/openai-chatgpt-subscription',
    cli: 'npm run setup chatgpt'
  },
  'zai-subscription': {
    docs: '/docs/zai-subscription',
    cli: 'npm run setup zai',
    setup: { label: 'Create a Coding Plan key', url: 'https://z.ai/manage-apikey/apikey-list' }
  },
  'zai-web': {
    docs: '/docs/zai-web',
    cli: 'npm run setup zai-web',
    setup: { label: 'GLM-Free-API sidecar', url: 'https://github.com/izaart95-jpg/GLM-Free-API' }
  },
  'qwen-web': {
    docs: '/docs/qwen-web',
    cli: 'npm run setup qwen-web',
    setup: { label: 'Log in to Qwen Chat', url: 'https://chat.qwen.ai' }
  },
  'chatgpt-web': {
    docs: '/docs/chatgpt-web',
    cli: 'npm run setup chatgpt-web',
    setup: { label: 'Log in to ChatGPT', url: 'https://chatgpt.com' }
  },
  'gemini-web': {
    docs: '/docs/gemini-web',
    cli: 'npm run setup gemini-web',
    setup: { label: 'Log in to Gemini', url: 'https://gemini.google.com' }
  },
  qwencloud: {
    docs: '/docs/qwencloud',
    cli: 'npm run setup qwencloud',
    setup: { label: 'Create a QwenCloud API key', url: 'https://home.qwencloud.com/api-keys' }
  },
  'qwencloud-web': {
    docs: '/docs/qwencloud-web',
    cli: 'npm run setup qwencloud-web',
    setup: { label: 'Log in to QwenCloud', url: 'https://home.qwencloud.com' }
  }
};

export function providerLinks(provider: ProviderId | string): ProviderLinks {
  return LINKS[provider] ?? {};
}
