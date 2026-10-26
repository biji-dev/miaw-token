/** Acronyms kept uppercase in display names. */
const UPPERCASE = new Set(['gpt', 'glm', 'ai', 'llm', 'wm', 'api']);

/** Multi-word brands rendered with their internal capitalization. */
const BRANDS = new Map([
  ['chatgpt', 'ChatGPT'],
  ['deepseek', 'DeepSeek'],
  ['flashx', 'FlashX'],
  ['minimax', 'MiniMax'],
  ['mimo', 'MiMo'],
  ['ultraspeed', 'UltraSpeed']
]);

/**
 * Vendor slugs from aggregator catalogs (openrouter/vendor/model) rendered
 * with their proper casing; unknown slugs fall back to word capitalization.
 */
const VENDORS = new Map([
  ['openai', 'OpenAI'],
  ['anthropic', 'Anthropic'],
  ['google', 'Google'],
  ['qwen', 'Qwen'],
  ['deepseek', 'DeepSeek'],
  ['z-ai', 'Z.AI'],
  ['x-ai', 'xAI'],
  ['mistralai', 'Mistral AI'],
  ['meta-llama', 'Meta Llama'],
  ['meta', 'Meta'],
  ['moonshotai', 'Moonshot AI'],
  ['minimax', 'MiniMax'],
  ['nvidia', 'NVIDIA'],
  ['tencent', 'Tencent'],
  ['xiaomi', 'Xiaomi'],
  ['cohere', 'Cohere'],
  ['perplexity', 'Perplexity'],
  ['amazon', 'Amazon'],
  ['bytedance-seed', 'ByteDance Seed'],
  ['inclusionai', 'InclusionAI'],
  ['thinkingmachines', 'Thinking Machines'],
  ['poolside', 'Poolside'],
  ['dots-studio', 'Dots Studio'],
  ['liquid', 'Liquid'],
  ['aion-labs', 'Aion Labs'],
  ['stealth', 'Stealth'],
  ['openrouter', 'OpenRouter']
]);

/** Vendor display name from a catalog slug (z-ai → Z.AI, sakana → Sakana). */
function vendorName(slug: string): string {
  const known = VENDORS.get(slug);
  if (known) {
    return known;
  }
  return slug
    .split(/[-_]+/)
    .filter(Boolean)
    .map((word) => (UPPERCASE.has(word) ? word.toUpperCase() : word[0].toUpperCase() + word.slice(1)))
    .join(' ');
}

/**
 * Model family: the display name with version numbers stripped, so every
 * model in a line shares one family — "Claude Opus 4.8" → "Claude Opus",
 * "GPT 6 Astra" → "GPT Astra", "GLM 5.3 Flash" → "GLM Flash". Version-ish
 * tokens (5.3, 6, 4o, 5v, V4) drop out; trailing versions inside a word
 * collapse it (Qwen3.8 → Qwen). Aggregator ids (openrouter/vendor/model)
 * group by their vendor segment instead — one family per vendor keeps a
 * ~500-model catalog usable in the family picker.
 */
export function modelFamily(modelId: string): string {
  const segments = modelId.split('/');
  if (segments.length > 2) {
    return vendorName(segments[1]);
  }

  const humanized = humanizeModelName(modelId);
  const words = humanized
    .split(' ')
    .map((word) => {
      if (/^\d/.test(word)) {
        return null; // version-like: 5.3, 6, 4o, 5v
      }
      if (/^v\d+/i.test(word)) {
        return null; // v4
      }
      const alpha = word.match(/^([a-zA-Z]+)\d+(\.\d+)*$/);
      if (alpha) {
        // Qwen3.8 -> Qwen; a single-letter prefix is just a version marker
        // (Kimi's K3, K2.7) — the brand word already carries the family.
        // Tencent's "Hy" (Hy4/Hy3) is the Hunyuan version marker too.
        if (alpha[1].length === 1 || alpha[1].toLowerCase() === 'hy') {
          return null;
        }
        return alpha[1];
      }
      return word;
    })
    .filter((word): word is string => word !== null && word.length > 0);
  return words.join(' ') || humanized;
}

/**
 * Human-readable model name from a provider-prefixed id: "zai/glm-5.3-flash"
 * → "GLM 5.3 Flash". Snapshot/date suffixes (claude-opus-4-5-20251101) are
 * dropped — the raw id stays available as the row tooltip. Aggregator ids
 * carry a vendor slug (openrouter/deepseek/deepseek-v4.1-flash): a vendor
 * that repeats in the model name ("deepseek/deepseek-…") is dropped, one
 * that doesn't ("z-ai/glm-…") becomes a brand prefix — "Z.AI GLM 5.3 Flash".
 */
export function humanizeModelName(modelId: string): string {
  const raw = modelId.includes('/') ? modelId.slice(modelId.indexOf('/') + 1) : modelId;

  let vendorPrefix = '';
  let body = raw;
  const slash = body.indexOf('/');
  if (slash !== -1) {
    const vendor = body.slice(0, slash);
    const rest = body.slice(slash + 1);
    const compact = (value: string) => value.toLowerCase().replace(/[-_.]/g, '');
    vendorPrefix = compact(rest).startsWith(compact(vendor)) ? '' : `${vendorName(vendor)} `;
    body = rest;
  }

  // Upstream variants ride a ":free"/":nitro" suffix on the model id.
  const variant = /:([a-z]+)$/i.exec(body)?.[1];
  if (variant) {
    body = body.slice(0, body.length - variant.length - 1);
  }

  // Month-year snapshot suffixes (Cohere's command-a-plus-05-2026) drop as a
  // whole — the bare-year rule below would otherwise strand the month ("05").
  body = body.replace(/-\d{2}-\d{4}$/, '');

  const parts = body
    .toLowerCase()
    .split(/[-_]+/)
    .filter(Boolean);
  while (parts.length > 1 && /^\d{3,}$/.test(parts[parts.length - 1])) {
    parts.pop();
  }
  // Nemotron MoE ids carry their parameter counts as trailing size suffixes
  // (nemotron-3-ultra-550b-a55b, nemotron-3.5-lightning-30b-a3b) — drop
  // them so the display name reads like the family ("Nemotron 3 Ultra").
  if (body.startsWith('nemotron')) {
    while (parts.length > 1 && /^(?:[a-z]\d{1,4}b|\d{1,4}b)$/.test(parts[parts.length - 1])) {
      parts.pop();
    }
  }
  const words: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (/^\d$/.test(part) && i + 1 < parts.length && /^\d$/.test(parts[i + 1])) {
      words.push(`${part}.${parts[i + 1]}`);
      i++;
      continue;
    }
    if (UPPERCASE.has(part)) {
      words.push(part.toUpperCase());
      continue;
    }
    if (BRANDS.has(part)) {
      words.push(BRANDS.get(part) as string);
      continue;
    }
    if (/^[a-z]/.test(part)) {
      words.push(part[0].toUpperCase() + part.slice(1));
      continue;
    }
    words.push(part);
  }

  // Direct Hunyuan ids lead with Tencent's bare version marker (hy3/hy4)
  // instead of repeating the brand — restore the "Hunyuan" prefix the way
  // aggregator ids carry their vendor prefix (only when none is present).
  if (!vendorPrefix && /^hy\d/.test(parts[0] ?? '')) {
    vendorPrefix = 'Hunyuan ';
  }

  const label = `${vendorPrefix}${words.join(' ')}${
    variant ? ` ${variant[0].toUpperCase()}${variant.slice(1)}` : ''
  }`;
  return label.trim() || raw;
}
