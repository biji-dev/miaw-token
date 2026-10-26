import type { ModelInfo } from '@miaw-token/ai';

/**
 * Chat vs image vs audio (image-roadmap decision #7, reused by the audio
 * campaign): curated statics carry an explicit `kind` from the registry —
 * authoritative when present. The id-pattern remains the fallback for
 * dynamic-sync ids whose sync carries no modality data yet.
 */
export function modelKind(model: ModelInfo): 'chat' | 'image' | 'audio' {
  if (model.kind === 'image') return 'image';
  if (model.kind === 'audio') return 'audio';
  if (model.kind === 'chat') return 'chat';
  if (model.id.includes('image')) return 'image';
  // Audio statics always carry kind; the pattern fallback only rescues
  // hypothetical untyped tts/whisper/transcribe ids.
  if (/(^|[\/-])(tts|asr)-|whisper|transcrib/.test(model.id)) return 'audio';
  return 'chat';
}
