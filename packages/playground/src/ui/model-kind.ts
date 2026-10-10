import type { ModelInfo } from '@miaw-token/ai';

/**
 * Chat vs image generation (image-roadmap decision #7): curated statics carry
 * an explicit `kind` from the registry — authoritative when present. The
 * id-pattern remains the fallback for dynamic-sync ids (openrouter image
 * families) whose sync carries no modality data yet.
 */
export function modelKind(model: ModelInfo): 'chat' | 'image' {
  if (model.kind === 'image') return 'image';
  if (model.kind === 'chat') return 'chat';
  return model.id.includes('image') ? 'image' : 'chat';
}
