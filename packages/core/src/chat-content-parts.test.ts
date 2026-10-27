import { describe, expect, it } from 'vitest';
import {
  anthropicMessagesCarryAudio,
  chatMessagesHaveAudio,
  chatMessagesToNimAudioDialect,
  chatMessagesToOpenAiAudioDialect,
  chatMessagesToQwencloudAudioDialect,
  flattenChatContentToText,
  flattenChatMessagesForTextProviders,
  normalizeChatContent,
  normalizeChatRequestMessages,
  responsesInputCarriesAudio
} from './chat-content-parts.js';
import { InvalidRequestError } from './errors.js';

// Two bytes of clean base64 (0x00 0x01) — valid alphabet, length % 4 == 0.
const B64 = 'AAEC';
const WAV_DATA_URL = `data:audio/wav;base64,${B64}`;
const MP3_DATA_URL = `data:audio/mpeg;base64,${B64}`;

describe('normalizeChatContent (the Part C boundary)', () => {
  it('passes strings through and normalizes null to the empty string', () => {
    expect(normalizeChatContent('hello')).toBe('hello');
    expect(normalizeChatContent(null)).toBe('');
    expect(normalizeChatContent(undefined)).toBe('');
  });

  it('normalizes the OpenAI reference shape: input_audio with bare b64 + format', () => {
    expect(
      normalizeChatContent([
        { type: 'text', text: 'describe this' },
        { type: 'input_audio', input_audio: { data: B64, format: 'wav' } }
      ])
    ).toEqual([
      { type: 'text', text: 'describe this' },
      { type: 'audio', data: B64, format: 'wav' }
    ]);
  });

  it('normalizes the qwencloud-ecosystem data-URL-in-data form (never forwarded as-is)', () => {
    expect(
      normalizeChatContent([{ type: 'input_audio', input_audio: { data: WAV_DATA_URL, format: 'wav' } }])
    ).toEqual([{ type: 'audio', data: B64, format: 'wav' }]);
  });

  it('derives the format from the data-URL mime when the format field is omitted', () => {
    expect(normalizeChatContent([{ type: 'input_audio', input_audio: { data: MP3_DATA_URL } }])).toEqual([
      { type: 'audio', data: B64, format: 'mp3' }
    ]);
  });

  it('honest-400s a data-URL mime that disagrees with the explicit format', () => {
    expect(() =>
      normalizeChatContent([{ type: 'input_audio', input_audio: { data: WAV_DATA_URL, format: 'mp3' } }])
    ).toThrow(InvalidRequestError);
  });

  it('normalizes the industry audio_url shape from a data-URL (the form nim serves)', () => {
    expect(normalizeChatContent([{ type: 'audio_url', audio_url: { url: WAV_DATA_URL } }])).toEqual([
      { type: 'audio', data: B64, format: 'wav' }
    ]);
    expect(normalizeChatContent([{ type: 'audio_url', audio_url: { url: MP3_DATA_URL } }])).toEqual([
      { type: 'audio', data: B64, format: 'mp3' }
    ]);
  });

  it('honest-400s http(s) audio URLs (no server-side fetching)', () => {
    expect(() =>
      normalizeChatContent([{ type: 'audio_url', audio_url: { url: 'https://cdn.example.com/clip.wav' } }])
    ).toThrow(/http\(s\) URL/);
  });

  it('honest-400s formats outside the wav|mp3 enum (no transcoding)', () => {
    expect(() =>
      normalizeChatContent([{ type: 'input_audio', input_audio: { data: B64, format: 'flac' } }])
    ).toThrow(InvalidRequestError);
    expect(() =>
      normalizeChatContent([{ type: 'input_audio', input_audio: { data: B64 } }])
    ).toThrow(/format/);
  });

  it('honest-400s bogus base64 payloads', () => {
    expect(() =>
      normalizeChatContent([{ type: 'input_audio', input_audio: { data: 'not valid b64!!', format: 'wav' } }])
    ).toThrow(/base64/);
  });

  it('honest-400s non-audio data-URL mimes', () => {
    expect(() =>
      normalizeChatContent([{ type: 'audio_url', audio_url: { url: 'data:audio/ogg;base64,AAEC' } }])
    ).toThrow(InvalidRequestError);
  });

  it('honest-400s image parts naming the audio scope (PC-3)', () => {
    expect(() =>
      normalizeChatContent([{ type: 'image_url', image_url: { url: 'data:image/png;base64,AAEC' } }])
    ).toThrow(/image part/);
  });

  it('honest-400s unknown part types and non-part values', () => {
    expect(() => normalizeChatContent([{ type: 'video', video: {} }])).toThrow(/unknown part type/);
    expect(() => normalizeChatContent([42])).toThrow(/content part/);
    expect(() => normalizeChatContent(42)).toThrow(/string or an array/);
  });

  it('is idempotent: the internal canonical audio part validates and passes through', () => {
    const normalized = normalizeChatContent([
      { type: 'text', text: 'again' },
      { type: 'audio', data: B64, format: 'mp3' }
    ]);
    expect(normalizeChatContent(normalized)).toEqual(normalized);
  });
});

describe('gate + flatten helpers (PC-2 / PC-4)', () => {
  const audioMessages = [
    {
      role: 'user' as const,
      content: [
        { type: 'text' as const, text: 'what do you hear?' },
        { type: 'audio' as const, data: B64, format: 'wav' as const }
      ]
    }
  ];

  it('chatMessagesHaveAudio detects audio parts and ignores text-only traffic', () => {
    expect(chatMessagesHaveAudio(audioMessages)).toBe(true);
    expect(chatMessagesHaveAudio([{ role: 'user', content: 'plain' }])).toBe(false);
    expect(
      chatMessagesHaveAudio([{ role: 'user', content: [{ type: 'text', text: 'parts but no audio' }] }])
    ).toBe(false);
  });

  it('flattenChatContentToText joins text parts with the mistral join precedent', () => {
    expect(flattenChatContentToText('plain')).toBe('plain');
    expect(flattenChatContentToText([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }])).toBe('ab');
  });

  it('flattenChatMessagesForTextProviders returns string-content messages (back-compat absolute)', () => {
    const flattened = flattenChatMessagesForTextProviders([
      ...audioMessages,
      { role: 'user', content: 'untouched' }
    ]);
    expect(flattened[0]?.content).toBe('what do you hear?');
    expect(flattened[1]?.content).toBe('untouched');
  });

  it('normalizeChatRequestMessages normalizes every message and null content', () => {
    expect(
      normalizeChatRequestMessages([
        { role: 'assistant', content: null, tool_calls: [] },
        { role: 'user', content: [{ type: 'input_audio', input_audio: { data: B64, format: 'mp3' } }] }
      ] as never)
    ).toEqual([
      { role: 'assistant', content: '', tool_calls: [] },
      { role: 'user', content: [{ type: 'audio', data: B64, format: 'mp3' }] }
    ]);
  });
});

describe('chatMessagesToOpenAiAudioDialect (the C-1 verbatim trio dialect)', () => {
  it('maps the internal audio part onto input_audio {data, format} verbatim', () => {
    const wire = chatMessagesToOpenAiAudioDialect([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'describe everything you can hear' },
          { type: 'audio', data: B64, format: 'wav' }
        ]
      }
    ]);
    expect(wire[0]?.content).toEqual([
      { type: 'text', text: 'describe everything you can hear' },
      { type: 'input_audio', input_audio: { data: B64, format: 'wav' } }
    ]);
  });

  it('leaves plain-string content untouched (legacy traffic byte-identical)', () => {
    const wire = chatMessagesToOpenAiAudioDialect([{ role: 'user', content: 'hello' }]);
    expect(wire[0]?.content).toBe('hello');
  });
});

describe('native dialects (Part C C-2): qwencloud data-URL + nim audio_url re-type', () => {
  const partsMessage = {
    role: 'user' as const,
    content: [
      { type: 'text' as const, text: 'describe everything you can hear' },
      { type: 'audio' as const, data: B64, format: 'wav' as const }
    ]
  };

  it('qwencloud: wraps b64 as a data-URL inside input_audio.data, format alongside', () => {
    const wire = chatMessagesToQwencloudAudioDialect([partsMessage]);
    expect(wire[0]?.content).toEqual([
      { type: 'text', text: 'describe everything you can hear' },
      { type: 'input_audio', input_audio: { data: WAV_DATA_URL, format: 'wav' } }
    ]);
  });

  it('qwencloud: mp3 mimes derive as audio/mpeg (PC-6)', () => {
    const wire = chatMessagesToQwencloudAudioDialect([
      { role: 'user', content: [{ type: 'audio', data: B64, format: 'mp3' }] }
    ]);
    expect(wire[0]?.content).toEqual([
      { type: 'input_audio', input_audio: { data: MP3_DATA_URL, format: 'mp3' } }
    ]);
  });

  it('qwencloud: plain-string content stays byte-identical', () => {
    const wire = chatMessagesToQwencloudAudioDialect([{ role: 'user', content: 'hello' }]);
    expect(wire[0]?.content).toBe('hello');
  });

  it('nim: re-types the whole audio part to audio_url with a data-URL (input_audio is silently dropped upstream)', () => {
    const wire = chatMessagesToNimAudioDialect([partsMessage]);
    expect(wire[0]?.content).toEqual([
      { type: 'text', text: 'describe everything you can hear' },
      { type: 'audio_url', audio_url: { url: WAV_DATA_URL } }
    ]);
    // The verbatim shape must NOT survive on the nim wire.
    expect(JSON.stringify(wire)).not.toContain('input_audio');
  });

  it('nim: mp3 mimes derive as audio/mpeg; strings untouched', () => {
    const wire = chatMessagesToNimAudioDialect([
      { role: 'user', content: [{ type: 'audio', data: B64, format: 'mp3' }] }
    ]);
    expect(wire[0]?.content).toEqual([{ type: 'audio_url', audio_url: { url: MP3_DATA_URL } }]);
    expect(chatMessagesToNimAudioDialect([{ role: 'user', content: 'hello' }])[0]?.content).toBe('hello');
  });
});

describe('surface pins (PC-1): /v1/responses + /v1/messages scans', () => {
  it('responsesInputCarriesAudio sees every client audio shape, ignores strings and text parts', () => {
    expect(responsesInputCarriesAudio('plain')).toBe(false);
    expect(
      responsesInputCarriesAudio([{ role: 'user', content: [{ type: 'text', text: 'hi' }] }])
    ).toBe(false);
    expect(
      responsesInputCarriesAudio([
        { role: 'user', content: [{ type: 'input_audio', input_audio: { data: B64, format: 'wav' } }] }
      ])
    ).toBe(true);
    expect(responsesInputCarriesAudio([{ role: 'user', content: [{ type: 'audio_url', audio_url: { url: WAV_DATA_URL } }] }])).toBe(true);
    expect(responsesInputCarriesAudio([{ role: 'user', content: [{ type: 'audio', data: B64, format: 'wav' }] }])).toBe(true);
    // function_call items and strings never carry audio.
    expect(responsesInputCarriesAudio([{ type: 'function_call', call_id: 'c', name: 'n', arguments: '{}' }])).toBe(false);
  });

  it('anthropicMessagesCarryAudio sees audio blocks, ignores text and tool blocks', () => {
    expect(
      anthropicMessagesCarryAudio([{ role: 'user', content: [{ type: 'text', text: 'hi' }] }])
    ).toBe(false);
    expect(
      anthropicMessagesCarryAudio([
        { role: 'user', content: [{ type: 'text', text: 'clip:' }, { type: 'audio', source: {} }] }
      ])
    ).toBe(true);
    expect(anthropicMessagesCarryAudio([{ role: 'user', content: 'plain string' }])).toBe(false);
  });
});
