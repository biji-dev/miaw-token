import type { ProviderId, ProviderKind } from '@miaw-token/ai';

/**
 * Two grouping axes: MODEL PROVIDER companies (OpenAI, Claude, Z.AI, Qwen,
 * Google) are the stable top-level grouping — platforms (API, web bridges,
 * CLI…) multiply under them — and each platform carries a billing class for
 * filtering. Distinct hues belong to companies. Class strings are static
 * literals so Tailwind can see them.
 */
export type ProviderHue =
  | 'emerald'
  | 'orange'
  | 'violet'
  | 'cyan'
  | 'blue'
  | 'indigo'
  | 'xiaomi'
  | 'openrouter'
  | 'xai'
  | 'moonshot'
  | 'tencent'
  | 'minimax'
  | 'mistral'
  | 'cohere'
  | 'nvidia'
  | 'perplexity'
  | 'qoder'
  | 'compat';
export type ProviderBilling = 'subs' | 'metered' | 'both';

interface CompanyMeta {
  displayName: string;
  monogram: string;
  hue: ProviderHue;
}

const COMPANIES: Record<string, CompanyMeta> = {
  openai: { displayName: 'OpenAI', monogram: 'OA', hue: 'emerald' },
  anthropic: { displayName: 'Claude', monogram: 'CL', hue: 'orange' },
  zai: { displayName: 'Z.AI', monogram: 'ZA', hue: 'violet' },
  qwen: { displayName: 'Qwen', monogram: 'QW', hue: 'cyan' },
  google: { displayName: 'Google', monogram: 'GO', hue: 'blue' },
  deepseek: { displayName: 'DeepSeek', monogram: 'DS', hue: 'indigo' },
  xiaomi: { displayName: 'Xiaomi', monogram: 'MI', hue: 'xiaomi' },
  // OpenRouter is its own group: it's an aggregator, not a model vendor.
  openrouter: { displayName: 'OpenRouter', monogram: 'OR', hue: 'openrouter' },
  xai: { displayName: 'xAI', monogram: 'X', hue: 'xai' },
  moonshot: { displayName: 'Moonshot AI', monogram: 'K', hue: 'moonshot' },
  tencent: { displayName: 'Tencent', monogram: 'T', hue: 'tencent' },
  minimax: { displayName: 'MiniMax', monogram: 'MX', hue: 'minimax' },
  mistral: { displayName: 'Mistral', monogram: 'M', hue: 'mistral' },
  cohere: { displayName: 'Cohere', monogram: 'C', hue: 'cohere' },
  nvidia: { displayName: 'NVIDIA', monogram: 'NV', hue: 'nvidia' },
  perplexity: { displayName: 'Perplexity', monogram: 'P', hue: 'perplexity' },
  // Qoder is its own group like OpenRouter: an Alibaba product, but its
  // credits serve a multi-vendor lineup (Qwen, DeepSeek, GLM, Kimi, MiniMax).
  qoder: { displayName: 'Qoder', monogram: 'QD', hue: 'qoder' },
  // Generic OpenAI-compatible endpoints (host presets + self-hosted) share
  // one teal company group; each configured endpoint renders as its own card.
  'openai-compatible': { displayName: 'OpenAI-compatible', monogram: 'OC', hue: 'compat' }
};

interface PlatformMeta {
  displayName: string;
  company: string;
  billing: ProviderBilling;
  monogram: string;
}

const META: Record<string, PlatformMeta> = {
  openai: { displayName: 'OpenAI API', company: 'openai', billing: 'metered', monogram: 'OA' },
  codex: { displayName: 'Codex CLI', company: 'openai', billing: 'subs', monogram: 'CX' },
  'openai-subscription': { displayName: 'ChatGPT', company: 'openai', billing: 'subs', monogram: 'CG' },
  'chatgpt-web': { displayName: 'ChatGPT Web', company: 'openai', billing: 'subs', monogram: 'CW' },
  // The one dual-credential connector: OAuth subscription quota or a
  // pay-as-you-go console API key, both live on this surface.
  anthropic: { displayName: 'Claude', company: 'anthropic', billing: 'both', monogram: 'CL' },
  'zai-subscription': { displayName: 'Z.AI Plan', company: 'zai', billing: 'subs', monogram: 'ZP' },
  'zai-web': { displayName: 'Z.AI Web', company: 'zai', billing: 'subs', monogram: 'ZW' },
  zai: { displayName: 'Z.AI API', company: 'zai', billing: 'metered', monogram: 'ZA' },
  'qwen-web': { displayName: 'Qwen Web', company: 'qwen', billing: 'subs', monogram: 'QW' },
  qwencloud: { displayName: 'QwenCloud', company: 'qwen', billing: 'metered', monogram: 'QC' },
  'qwencloud-web': { displayName: 'QwenCloud Web', company: 'qwen', billing: 'subs', monogram: 'QN' },
  'gemini-web': { displayName: 'Gemini Web', company: 'google', billing: 'subs', monogram: 'GW' },
  gemini: { displayName: 'Gemini API', company: 'google', billing: 'metered', monogram: 'GM' },
  deepseek: { displayName: 'DeepSeek API', company: 'deepseek', billing: 'metered', monogram: 'DS' },
  'deepseek-web': { displayName: 'DeepSeek Web', company: 'deepseek', billing: 'subs', monogram: 'DW' },
  mimo: { displayName: 'MiMo API', company: 'xiaomi', billing: 'metered', monogram: 'MI' },
  'mimo-web': { displayName: 'MiMo Web', company: 'xiaomi', billing: 'subs', monogram: 'MW' },
  openrouter: { displayName: 'OpenRouter', company: 'openrouter', billing: 'metered', monogram: 'OR' },
  grok: { displayName: 'Grok API', company: 'xai', billing: 'metered', monogram: 'GK' },
  'grok-web': { displayName: 'Grok Web', company: 'xai', billing: 'subs', monogram: 'GW' },
  kimi: { displayName: 'Kimi API', company: 'moonshot', billing: 'metered', monogram: 'KM' },
  'kimi-web': { displayName: 'Kimi Web', company: 'moonshot', billing: 'subs', monogram: 'KW' },
  qoder: { displayName: 'Qoder', company: 'qoder', billing: 'subs', monogram: 'QD' },
  'qoder-web': { displayName: 'Qoder Client', company: 'qoder', billing: 'subs', monogram: 'QC' },
  hunyuan: { displayName: 'Hunyuan API', company: 'tencent', billing: 'metered', monogram: 'HY' },
  minimax: { displayName: 'MiniMax API', company: 'minimax', billing: 'metered', monogram: 'MX' },
  'minimax-token-plan': { displayName: 'MiniMax Token Plan', company: 'minimax', billing: 'subs', monogram: 'MT' },
  'minimax-web': { displayName: 'MiniMax Web', company: 'minimax', billing: 'subs', monogram: 'MW' },
  mistral: { displayName: 'Mistral API', company: 'mistral', billing: 'metered', monogram: 'MA' },
  cohere: { displayName: 'Cohere API', company: 'cohere', billing: 'metered', monogram: 'CH' },
  perplexity: {
    displayName: 'Perplexity Agent API',
    company: 'perplexity',
    billing: 'metered',
    monogram: 'P'
  },
  nim: { displayName: 'NVIDIA NIM API', company: 'nvidia', billing: 'metered', monogram: 'NV' },
  'openai-compatible': {
    displayName: 'OpenAI-compatible Endpoint',
    company: 'openai-compatible',
    billing: 'metered',
    monogram: 'OC'
  },
  'openai-compatible:groq': { displayName: 'Groq', company: 'openai-compatible', billing: 'metered', monogram: 'G' },
  'openai-compatible:cerebras': { displayName: 'Cerebras', company: 'openai-compatible', billing: 'metered', monogram: 'CB' },
  'openai-compatible:together': { displayName: 'Together', company: 'openai-compatible', billing: 'metered', monogram: 'T' },
  'openai-compatible:fireworks': { displayName: 'Fireworks', company: 'openai-compatible', billing: 'metered', monogram: 'F' },
  'openai-compatible:deepinfra': { displayName: 'DeepInfra', company: 'openai-compatible', billing: 'metered', monogram: 'DI' },
  'openai-compatible:novita': { displayName: 'Novita', company: 'openai-compatible', billing: 'metered', monogram: 'N' },
  'openai-compatible:siliconflow': { displayName: 'SiliconFlow', company: 'openai-compatible', billing: 'metered', monogram: 'SF' },
  'openai-compatible:chutes': { displayName: 'Chutes', company: 'openai-compatible', billing: 'metered', monogram: 'CH' },
  'openai-compatible:sambanova': { displayName: 'SambaNova', company: 'openai-compatible', billing: 'metered', monogram: 'SN' },
  'openai-compatible:nebius': { displayName: 'Nebius Token Factory', company: 'openai-compatible', billing: 'metered', monogram: 'NB' },
  'openai-compatible:baseten': { displayName: 'Baseten', company: 'openai-compatible', billing: 'metered', monogram: 'B' },
  'openai-compatible:hyperbolic': { displayName: 'Hyperbolic', company: 'openai-compatible', billing: 'metered', monogram: 'HB' }
};

const HUE_AVATAR_CLASSES: Record<ProviderHue, string> = {
  emerald: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 ring-emerald-400/30',
  orange: 'bg-orange-500/15 text-orange-700 dark:text-orange-300 ring-orange-400/30',
  violet: 'bg-violet-500/15 text-violet-700 dark:text-violet-300 ring-violet-400/30',
  cyan: 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 ring-cyan-400/30',
  blue: 'bg-blue-500/15 text-blue-700 dark:text-blue-300 ring-blue-400/30',
  indigo: 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 ring-indigo-400/30',
  xiaomi: 'bg-[#ff6900]/15 text-[#c2410c] dark:text-[#ff8a3d] ring-[#ff6900]/30',
  openrouter: 'bg-[#6467f2]/15 text-[#4447d1] dark:text-[#9b9dfa] ring-[#6467f2]/30',
  // xAI's brand is monochrome — near-black ink in light mode, near-white in dark.
  xai: 'bg-[#0f0f0f]/10 text-[#27272a] dark:text-[#e4e4e7] ring-[#0f0f0f]/25',
  // Kimi's brand blue (kimi.com accent).
  moonshot: 'bg-[#0059ff]/15 text-[#0047cc] dark:text-[#6b95ff] ring-[#0059ff]/30',
  // Tencent's QQ sky blue — the corporate #0052D9 sits too close to Kimi's
  // brand blue (#0059ff) to tell apart at chip size.
  tencent: 'bg-[#12b7f5]/15 text-[#0369a1] dark:text-[#7dd3fc] ring-[#12b7f5]/30',
  // MiniMax's coral rose — the leading half of their official brand gradient
  // (#FF3763 → #FF7038, minimax.io/brand-vi); the solid #FF6452 is muddier
  // and #9A0010 is too dark to tint with.
  minimax: 'bg-[#ff3763]/15 text-[#d61f52] dark:text-[#ff7d9d] ring-[#ff3763]/30',
  // Mistral's M-mark gradient runs #FFD800 → #FF8205 → #FA500F → #E10500 →
  // #FA000F; the deep red stop anchors the hue because Claude's Tailwind
  // orange and Xiaomi's #ff6900 already own the orange band and MiniMax's
  // #ff3763 the rose band — the mid #FA500F would read as a third orange.
  mistral: 'bg-[#e10500]/15 text-[#b00500] dark:text-[#ff7066] ring-[#e10500]/30',
  // Cohere's brand pink (#EC8EE0 band) — lighter and warmer than Qoder's
  // fuchsia (#d946ef) and clearly off MiniMax's rose (#ff3763), so the band
  // itself anchors the hue.
  cohere: 'bg-[#ec8ee0]/15 text-[#a1388f] dark:text-[#f5bff0] ring-[#ec8ee0]/30',
  // NVIDIA's eye-green brand mark (#76B900) — the only green hue in the map
  // (Tailwind's emerald-500 #10b981 is a different family), so the brand
  // value itself anchors it.
  nvidia: 'bg-[#76b900]/15 text-[#5a8f00] dark:text-[#a3d94a] ring-[#76b900]/30',
  // Perplexity's brand teal (#20808D) anchors its own band — the compat teal
  // (#14b8a6) sits nearby, so the darker brand value keeps the two apart.
  perplexity: 'bg-[#20808d]/15 text-[#136e7a] dark:text-[#5cc4d1] ring-[#20808d]/30',
  // Qoder's mark is a blue-violet gradient unpinned to a flat brand hex; the
  // fuchsia band keeps it clear of Z.AI's violet, Kimi's blue and MiniMax's
  // rose at chip size.
  qoder: 'bg-[#d946ef]/15 text-[#a21caf] dark:text-[#f0abfc] ring-[#d946ef]/30',
  compat: 'bg-[#14b8a6]/15 text-[#0f766e] dark:text-[#5eead4] ring-[#14b8a6]/30'
};

const HUE_CHIP_CLASSES: Record<ProviderHue, string> = {
  emerald: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  orange: 'border-orange-500/40 bg-orange-500/10 text-orange-700 dark:text-orange-300',
  violet: 'border-violet-500/40 bg-violet-500/10 text-violet-700 dark:text-violet-300',
  cyan: 'border-cyan-500/40 bg-cyan-500/10 text-cyan-700 dark:text-cyan-300',
  blue: 'border-blue-500/40 bg-blue-500/10 text-blue-700 dark:text-blue-300',
  indigo: 'border-indigo-500/40 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300',
  xiaomi: 'border-[#ff6900]/40 bg-[#ff6900]/10 text-[#c2410c] dark:text-[#ff8a3d]',
  openrouter: 'border-[#6467f2]/40 bg-[#6467f2]/10 text-[#4447d1] dark:text-[#9b9dfa]',
  xai: 'border-[#0f0f0f]/30 bg-[#0f0f0f]/10 text-[#27272a] dark:text-[#e4e4e7]',
  moonshot: 'border-[#0059ff]/40 bg-[#0059ff]/10 text-[#0047cc] dark:text-[#6b95ff]',
  tencent: 'border-[#12b7f5]/40 bg-[#12b7f5]/10 text-[#0369a1] dark:text-[#7dd3fc]',
  minimax: 'border-[#ff3763]/40 bg-[#ff3763]/10 text-[#d61f52] dark:text-[#ff7d9d]',
  mistral: 'border-[#e10500]/40 bg-[#e10500]/10 text-[#b00500] dark:text-[#ff7066]',
  cohere: 'border-[#ec8ee0]/40 bg-[#ec8ee0]/10 text-[#a1388f] dark:text-[#f5bff0]',
  nvidia: 'border-[#76b900]/40 bg-[#76b900]/10 text-[#5a8f00] dark:text-[#a3d94a]',
  perplexity: 'border-[#20808d]/40 bg-[#20808d]/10 text-[#136e7a] dark:text-[#5cc4d1]',
  qoder: 'border-[#d946ef]/40 bg-[#d946ef]/10 text-[#a21caf] dark:text-[#f0abfc]',
  compat: 'border-[#14b8a6]/40 bg-[#14b8a6]/10 text-[#0f766e] dark:text-[#5eead4]'
};

const fallbackPlatform = (id: string): PlatformMeta => ({
  displayName: id,
  // Unknown platforms get their own company group until modeled.
  company: `platform:${id}`,
  billing: 'metered',
  monogram: (id.replace(/[^a-z]/gi, '').slice(0, 2) || '??').toUpperCase()
});

function platformMeta(provider: ProviderId | string): PlatformMeta {
  const id = String(provider);
  if (id.startsWith('openai-compatible:')) {
    // Config-file endpoints beyond the preset table (custom/self-hosted)
    // still belong to the shared company group.
    return (
      META[id] ?? {
        displayName: id.slice('openai-compatible:'.length),
        company: 'openai-compatible',
        billing: 'metered',
        monogram: (id.replace(/[^a-z]/gi, '').slice(0, 2) || '??').toUpperCase()
      }
    );
  }
  return META[id] ?? fallbackPlatform(id);
}

export interface Company {
  id: string;
  displayName: string;
  monogram: string;
  hue: ProviderHue;
}

/** The model-provider company a platform belongs to (OpenAI, Qwen, …). */
export function providerCompany(provider: ProviderId | string): Company {
  const meta = platformMeta(provider);
  const known = COMPANIES[meta.company];
  if (known) {
    return { id: meta.company, ...known };
  }
  return { id: meta.company, displayName: meta.displayName, monogram: meta.monogram, hue: 'cyan' };
}

export function providerBilling(provider: ProviderId | string): ProviderBilling {
  return platformMeta(provider).billing;
}

export function providerDisplayName(provider: ProviderId | string): string {
  return platformMeta(provider).displayName;
}

export function providerMonogram(provider: ProviderId | string): string {
  return platformMeta(provider).monogram;
}

/** Classes for the small square monogram avatar of a platform. */
export function providerAvatarClass(provider: ProviderId | string): string {
  return HUE_AVATAR_CLASSES[providerCompany(provider).hue];
}

/** Classes for company-level avatars and filter chips. */
export function companyAvatarClass(company: Company): string {
  return HUE_AVATAR_CLASSES[company.hue];
}

/** Classes for the bordered accent chip (used sparingly — filters, popovers). */
export function providerBadgeClass(provider: ProviderId | string): string {
  return HUE_CHIP_CLASSES[providerCompany(provider).hue];
}

/** Short category labels for provider cards (from the server-side kind). */
const KIND_LABELS: Record<ProviderKind, string> = {
  api: 'API',
  web: 'Web',
  subscription: 'Plan',
  compat: 'Compat'
};

const KIND_ORDER: ProviderKind[] = ['api', 'subscription', 'web', 'compat'];

/** Short category label for a single surface card (from the server-side kind). */
export function providerKindBadge(provider: { kind?: ProviderKind }): string {
  return KIND_LABELS[provider.kind ?? 'api'];
}

/**
 * Deduped surface badges for a provider card — e.g. Z.AI's three connectors
 * (API, Coding Plan, Web chat) collapse to "API Plan Web".
 */
export function providerKindBadges(
  platforms: Array<{ kind?: ProviderKind }>
): string[] {
  const kinds = new Set(platforms.map((platform) => platform.kind ?? 'api'));
  return KIND_ORDER.filter((kind) => kinds.has(kind)).map((kind) => KIND_LABELS[kind]);
}

/**
 * How a provider bills and talks upstream — "auth · billing":
 * real API calls with a metered key, an OAuth/subscription quota, a Coding
 * Plan key, the Codex CLI, or a web-chat bridge like chat.z.ai / chat.qwen.ai
 * (not a real API).
 */
export function providerMethodLabel(provider: {
  id: ProviderId | string;
  kind?: ProviderKind;
  auth: { preferred: 'oauth' | 'api-key' | 'external' };
}): string {
  if (provider.kind === 'web') {
    return 'Web · session';
  }
  if (provider.auth.preferred === 'external') {
    return 'CLI · subs';
  }
  // The anthropic connector is dual-credential: OAuth subscription quota or
  // a pay-as-you-go console key on the same surface.
  if (provider.id === 'anthropic') {
    return 'OAuth/API · subs/PAYG';
  }
  if (provider.auth.preferred === 'oauth') {
    return 'OAuth · subs';
  }
  // QwenCloud keys are either Token Plan subscription (sk-sp-…) or
  // pay-as-you-go; both ride the same provider.
  if (provider.id === 'qwencloud') {
    return 'API · plan/PAYG';
  }
  return provider.kind === 'subscription' ? 'API · plan' : 'API · metered';
}

export interface ProviderLinks {
  /** Repo docs page for this provider. */
  docs?: string;
  /** Terminal equivalent of the panel actions, for anything the browser can't finish. */
  cli?: string;
  /** Where the credential itself comes from, when it's a console or a login page. */
  setup?: { label: string; url: string };
  /** Command that refreshes an existing credential without redoing setup. */
  refresh?: string;
}

const LINKS: Record<string, ProviderLinks> = {
  openai: {
    docs: '/docs/keys-and-tokens',
    cli: 'npm run setup openai',
    setup: { label: 'Get an OpenAI API key', url: 'https://platform.openai.com/api-keys' }
  },
  anthropic: {
    docs: '/docs/claude-oauth',
    cli: 'npm run setup claude',
    setup: { label: 'Create a console API key', url: 'https://console.anthropic.com/settings/keys' }
  },
  codex: { docs: '/docs/codex-subscription', cli: 'npm run setup codex' },
  'openai-subscription': {
    docs: '/docs/openai-chatgpt-subscription',
    cli: 'npm run setup chatgpt',
    refresh: 'npm run auth:openai-subscription'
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
  zai: {
    docs: '/docs/zai-api',
    cli: 'npm run setup zai-api',
    setup: { label: 'Create a Z.AI API key (PAYG)', url: 'https://z.ai/manage-apikey/apikey-list' }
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
  gemini: {
    docs: '/docs/gemini',
    cli: 'npm run setup gemini',
    setup: { label: 'Create a Google AI Studio API key', url: 'https://aistudio.google.com/apikey' }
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
  },
  deepseek: {
    docs: '/docs/deepseek',
    cli: 'npm run setup deepseek',
    setup: { label: 'Create a DeepSeek API key', url: 'https://platform.deepseek.com/api_keys' }
  },
  'deepseek-web': {
    docs: '/docs/deepseek-web',
    cli: 'npm run setup deepseek-web',
    setup: { label: 'Log in to DeepSeek', url: 'https://chat.deepseek.com' }
  },
  mimo: {
    docs: '/docs/mimo',
    cli: 'npm run setup mimo',
    setup: { label: 'Create a MiMo API key', url: 'https://platform.xiaomimimo.com' }
  },
  openrouter: {
    docs: '/docs/openrouter',
    cli: 'npm run setup openrouter',
    setup: { label: 'Create an OpenRouter API key', url: 'https://openrouter.ai/keys' }
  },
  grok: {
    docs: '/docs/grok',
    cli: 'npm run setup grok',
    setup: { label: 'Create an xAI API key', url: 'https://console.x.ai' }
  },
  'grok-web': {
    docs: '/docs/grok-web',
    cli: 'npm run setup grok-web',
    setup: { label: 'Log in to Grok', url: 'https://grok.com' }
  },
  kimi: {
    docs: '/docs/kimi',
    cli: 'npm run setup kimi',
    setup: { label: 'Create a Moonshot API key', url: 'https://platform.kimi.ai' }
  },
  'kimi-web': {
    docs: '/docs/kimi-web',
    cli: 'npm run setup kimi-web',
    setup: { label: 'Log in to Kimi', url: 'https://www.kimi.com' }
  },
  qoder: {
    docs: '/docs/qoder',
    cli: 'npm run setup qoder',
    setup: { label: 'Create a Qoder PAT', url: 'https://qoder.com/account/integrations' }
  },
  'qoder-web': {
    docs: '/docs/qoder-web',
    cli: 'npm run setup qoder-web',
    setup: { label: 'Create a Qoder PAT', url: 'https://qoder.com/account/integrations' }
  },
  'mimo-web': {
    docs: '/docs/mimo-web',
    cli: 'npm run setup mimo-web',
    setup: { label: 'Log in to MiMo AI Studio', url: 'https://aistudio.xiaomimimo.com' }
  },
  'minimax-web': {
    docs: '/docs/minimax-web',
    cli: 'npm run setup minimax-web',
    setup: { label: 'Log in to MiniMax Agent', url: 'https://agent.minimax.io' }
  },
  hunyuan: {
    docs: '/docs/hunyuan',
    cli: 'npm run setup hunyuan',
    setup: {
      label: 'Create a TokenHub API key (Tencent Cloud)',
      url: 'https://console.tencentcloud.com/tokenhub/apikey'
    }
  },
  minimax: {
    docs: '/docs/minimax',
    cli: 'npm run setup minimax',
    setup: { label: 'Create a MiniMax API key (PAYG)', url: 'https://platform.minimax.io' }
  },
  'minimax-token-plan': {
    docs: '/docs/minimax',
    cli: 'npm run setup minimax-token-plan',
    setup: {
      label: 'Get the Token Plan Subscription Key',
      url: 'https://platform.minimax.io/user-center/payment/token-plan'
    }
  },
  mistral: {
    docs: '/docs/mistral',
    cli: 'npm run setup mistral',
    setup: { label: 'Create a Mistral API key (La Plateforme)', url: 'https://console.mistral.ai' }
  },
  cohere: {
    docs: '/docs/cohere',
    cli: 'npm run setup cohere',
    setup: { label: 'Create a Cohere API key', url: 'https://dashboard.cohere.com/api-keys' }
  },
  perplexity: {
    docs: '/docs/perplexity',
    cli: 'npm run setup perplexity',
    setup: { label: 'Create a Perplexity API key', url: 'https://console.perplexity.ai' }
  },
  nim: {
    docs: '/docs/nim',
    cli: 'npm run setup nim',
    setup: { label: 'Create an NVIDIA API key (build.nvidia.com)', url: 'https://build.nvidia.com' }
  },
  'openai-compatible': {
    docs: '/docs/openai-compatible',
    cli: 'npm run setup openai-compatible'
  },
  'openai-compatible:groq': {
    docs: '/docs/openai-compatible',
    cli: 'npm run setup openai-compatible',
    setup: { label: 'Create a Groq API key (free tier)', url: 'https://console.groq.com/keys' }
  },
  'openai-compatible:cerebras': {
    docs: '/docs/openai-compatible',
    cli: 'npm run setup openai-compatible',
    setup: { label: 'Create a Cerebras API key ($5 promo credit)', url: 'https://cloud.cerebras.ai' }
  },
  'openai-compatible:together': {
    docs: '/docs/openai-compatible',
    cli: 'npm run setup openai-compatible',
    setup: { label: 'Create a Together API key (prepaid, $15 min)', url: 'https://api.together.ai' }
  },
  'openai-compatible:fireworks': {
    docs: '/docs/openai-compatible',
    cli: 'npm run setup openai-compatible',
    setup: { label: 'Create a Fireworks API key', url: 'https://fireworks.ai' }
  },
  'openai-compatible:deepinfra': {
    docs: '/docs/openai-compatible',
    cli: 'npm run setup openai-compatible',
    setup: { label: 'Create a DeepInfra API key', url: 'https://deepinfra.com' }
  },
  'openai-compatible:novita': {
    docs: '/docs/openai-compatible',
    cli: 'npm run setup openai-compatible',
    setup: { label: 'Create a Novita API key', url: 'https://novita.ai' }
  },
  'openai-compatible:siliconflow': {
    docs: '/docs/openai-compatible',
    cli: 'npm run setup openai-compatible',
    setup: { label: 'Create a SiliconFlow API key', url: 'https://cloud.siliconflow.com' }
  },
  'openai-compatible:chutes': {
    docs: '/docs/openai-compatible',
    cli: 'npm run setup openai-compatible',
    setup: { label: 'Create a Chutes API key (PAYG since Feb 2026)', url: 'https://chutes.ai' }
  },
  'openai-compatible:sambanova': {
    docs: '/docs/openai-compatible',
    cli: 'npm run setup openai-compatible',
    setup: { label: 'Create a SambaNova API key (pay-as-you-go credits)', url: 'https://cloud.sambanova.ai/apis' }
  },
  'openai-compatible:nebius': {
    docs: '/docs/openai-compatible',
    cli: 'npm run setup openai-compatible',
    setup: { label: 'Create a Nebius Token Factory API key ($1 trial credit)', url: 'https://tokenfactory.nebius.com/project/api-keys' }
  },
  'openai-compatible:baseten': {
    docs: '/docs/openai-compatible',
    cli: 'npm run setup openai-compatible',
    setup: { label: 'Create a Baseten API key (signup credits)', url: 'https://app.baseten.co/settings/api_keys' }
  },
  'openai-compatible:hyperbolic': {
    docs: '/docs/openai-compatible',
    cli: 'npm run setup openai-compatible',
    setup: { label: 'Create a Hyperbolic API key (prepaid, $5 min deposit)', url: 'https://app.hyperbolic.ai/settings/api-keys' }
  }
};

export function providerLinks(provider: ProviderId | string): ProviderLinks {
  const id = String(provider);
  return (
    LINKS[id] ??
    (id.startsWith('openai-compatible:')
      ? { docs: '/docs/openai-compatible', cli: 'npm run setup openai-compatible' }
      : {})
  );
}
