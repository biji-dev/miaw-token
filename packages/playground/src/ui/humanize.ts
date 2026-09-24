/** Acronyms kept uppercase in display names. */
const UPPERCASE = new Set(['gpt', 'glm', 'ai', 'llm', 'wm', 'api']);

/** Multi-word brands rendered with their internal capitalization. */
const BRANDS = new Map([['chatgpt', 'ChatGPT'], ['deepseek', 'DeepSeek']]);

/**
 * Human-readable model name from a provider-prefixed id: "zai/glm-5.3-flash"
 * → "GLM 5.3 Flash". Snapshot/date suffixes (claude-opus-4-5-20251101) are
 * dropped — the raw id stays available as the row tooltip.
 */
export function humanizeModelName(modelId: string): string {
  const raw = modelId.includes('/') ? modelId.slice(modelId.indexOf('/') + 1) : modelId;
  const parts = raw
    .toLowerCase()
    .split(/[-_]+/)
    .filter(Boolean);
  while (parts.length > 1 && /^\d{3,}$/.test(parts[parts.length - 1])) {
    parts.pop();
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
  return words.join(' ') || raw;
}
