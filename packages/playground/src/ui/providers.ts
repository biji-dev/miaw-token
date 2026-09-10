import type { ProviderId } from '@miaw-token/ai';

/** Per-provider accent classes; static strings so Tailwind can see them. */
const badgeClasses: Record<string, string> = {
  openai: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
  anthropic: 'border-orange-500/40 bg-orange-500/10 text-orange-300',
  codex: 'border-sky-500/40 bg-sky-500/10 text-sky-300',
  'openai-subscription': 'border-teal-500/40 bg-teal-500/10 text-teal-300',
  'zai-subscription': 'border-violet-500/40 bg-violet-500/10 text-violet-300',
  'zai-web': 'border-fuchsia-500/40 bg-fuchsia-500/10 text-fuchsia-300'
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
    case 'codex':
      return 'Codex';
    default:
      return provider;
  }
}
