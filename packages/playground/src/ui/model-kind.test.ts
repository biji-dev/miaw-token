import { describe, expect, it } from 'vitest';
import type { ModelInfo } from '@miaw-token/ai';
import { modelKind } from './model-kind';

function model(id: string, kind?: ModelInfo['kind']): ModelInfo {
  return {
    id,
    provider: id.split('/')[0] as ModelInfo['provider'],
    providerModel: id.split('/').at(-1) ?? id,
    aliases: [],
    ...(kind ? { kind } : {})
  };
}

describe('modelKind', () => {
  it('trusts an explicit image kind even without an "image" id substring', () => {
    // The decisive regression: openrouter's nano-banana static carries
    // kind: 'image' but no "image" substring — pre-fix it rendered as chat.
    expect(modelKind(model('openrouter/google/gemini-nano-banana-2.1', 'image'))).toBe('image');
  });

  it('trusts an explicit audio kind (audio Phase 0 statics)', () => {
    expect(modelKind(model('openai/gpt-4o-mini-tts', 'audio'))).toBe('audio');
    expect(modelKind(model('openai/whisper-1', 'audio'))).toBe('audio');
  });

  it('lets metadata beat the id pattern in both directions', () => {
    expect(modelKind(model('anything', 'image'))).toBe('image');
    expect(modelKind(model('openai/gpt-image-understand', 'chat'))).toBe('chat');
    // An explicit chat kind beats the audio id pattern.
    expect(modelKind(model('openai/tts-chat-hybrid', 'chat'))).toBe('chat');
  });

  it('falls back to the id pattern for dynamic-sync ids without a kind', () => {
    expect(modelKind(model('grok/grok-imagine-image-2.0'))).toBe('image');
    expect(modelKind(model('openai/gpt-5.6'))).toBe('chat');
    expect(modelKind(model('openai/gpt-4o-transcribe'))).toBe('audio');
  });
});
