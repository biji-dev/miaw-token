import { InvalidRequestError } from './errors.js';
import type { AudioInputFormat, ChatContentPart, ChatMessage } from './types.js';

/** A hub message narrowed back to plain-string content (the flattened form
 *  dialect-less providers consume — PC-2). */
export type TextChatMessage = Omit<ChatMessage, 'content'> & { content: string };

/** The OpenAI wire audio part (`input_audio`) — the verbatim dialect the
 *  C-1 trio (openai, openrouter, mistral) speaks upstream. */
export type OpenAiInputAudioWirePart =
  | { type: 'text'; text: string }
  | { type: 'input_audio'; input_audio: { data: string; format: AudioInputFormat } };

export type OpenAiAudioChatMessage = Omit<ChatMessage, 'content'> & {
  content: string | OpenAiInputAudioWirePart[];
};

/**
 * The chat content-parts lane (audio roadmap Part C, decision PC-2): audio
 * enters `/v1/chat/completions` as message content parts, is normalized ONCE
 * at the hub boundary to the canonical internal audio part
 * `{type:'audio', data:<b64>, format:'wav'|'mp3'}`, and each wired provider
 * translates it once to its upstream dialect. Everything in this module is
 * pure — validation errors throw `InvalidRequestError` (HTTP 400).
 *
 * Three client audio shapes are accepted at the boundary (roadmap "Gateway
 * surface" pins):
 *  1. `{type:'input_audio', input_audio:{data:<b64>, format}}` — the OpenAI
 *     reference shape (primary);
 *  2. `{type:'input_audio', input_audio:{data:'data:audio/<mime>;base64,…'}}`
 *     — the qwencloud-ecosystem data-URL-in-data form (normalized on intake,
 *     never forwarded as-is);
 *  3. `{type:'audio_url', audio_url:{url:'data:audio/<mime>;base64,…'}}` —
 *     the de-facto industry shape (the form nim actually serves).
 *
 * Formats are the OpenAI `input_audio` enum — `wav` | `mp3` — with no
 * transcoding (PC-6); http(s) URLs honest-400 (no server-side audio
 * fetching); `image_url` parts honest-400 naming the audio scope (PC-3).
 */

const AUDIO_DATA_URL_PATTERN = /^data:audio\/(wav|wave|mpeg|mp3);base64,([A-Za-z0-9+/=]+)$/;

const MIME_TO_FORMAT: Record<string, AudioInputFormat> = {
  wav: 'wav',
  wave: 'wav',
  mpeg: 'mp3',
  mp3: 'mp3'
};

/** PC-6: mimes derived per format — no transcoding, no client-supplied mime. */
const AUDIO_INPUT_MIME_BY_FORMAT: Record<AudioInputFormat, string> = {
  wav: 'audio/wav',
  mp3: 'audio/mpeg'
};

function audioScopeError(detail: string): InvalidRequestError {
  return new InvalidRequestError(
    `${detail} — the content-parts lane is audio-input only (wav/mp3 base64 via input_audio or audio_url data-URL parts; ` +
      'image_url parts and http(s) audio URLs are out of scope v1; no server-side fetching or transcoding). ' +
      'See docs/AUDIO-ROADMAP.md Part C.'
  );
}

function isValidBase64(value: string): boolean {
  if (value.length === 0 || value.length % 4 !== 0) {
    return false;
  }
  // Node's base64 decoder silently skips invalid characters, so a strict
  // alphabet check (not a decode) is the honest validation.
  return /^[A-Za-z0-9+/]+={0,2}$/.test(value);
}

/** Parses a `data:audio/<mime>;base64,<b64>` URL into {format, b64}. */
function parseAudioDataUrl(url: string, context: string): { format: AudioInputFormat; data: string } {
  const match = AUDIO_DATA_URL_PATTERN.exec(url);
  if (!match) {
    throw audioScopeError(
      `${context} is not a valid audio data-URL — expected data:audio/wav or data:audio/mpeg with base64 payload ` +
        `(got ${url.slice(0, 40)}…)`
    );
  }
  return { format: MIME_TO_FORMAT[match[1]], data: match[2] };
}

function normalizeAudioPartData(
  data: unknown,
  format: unknown,
  context: string
): ChatContentPart {
  if (typeof data !== 'string' || data.length === 0) {
    throw audioScopeError(`${context}.data must be a non-empty base64 string`);
  }

  // data-URL-in-data (the qwencloud-ecosystem form): the mime carries the
  // format; an explicit format field must agree with it.
  if (data.startsWith('data:')) {
    const parsed = parseAudioDataUrl(data, `${context}.data`);
    if (format !== undefined && format !== parsed.format) {
      throw audioScopeError(
        `${context}.data mime (audio/${parsed.format}) and format field ("${String(format)}") disagree`
      );
    }
    return { type: 'audio', data: parsed.data, format: parsed.format };
  }

  if (format !== 'wav' && format !== 'mp3') {
    throw audioScopeError(
      `${context}.format must be "wav" or "mp3" (got ${JSON.stringify(format)}) — no transcoding`
    );
  }
  if (!isValidBase64(data)) {
    throw audioScopeError(`${context}.data is not valid base64`);
  }
  return { type: 'audio', data, format };
}

/**
 * Boundary normalization for ONE message content: strings pass through,
 * `null` normalizes to `''` (the pre-existing hub convention for tool-call
 * turns), and part arrays map the three client audio shapes onto the internal
 * audio part. Idempotent — already-internal `{type:'audio'}` parts validate
 * and pass through, so re-normalizing a normalized request is a no-op.
 */
export function normalizeChatContent(
  content: unknown,
  context = 'content'
): string | ChatContentPart[] {
  if (content === null || content === undefined) {
    return '';
  }
  if (typeof content === 'string') {
    return content;
  }
  if (!Array.isArray(content)) {
    throw new InvalidRequestError(
      `${context} must be a string or an array of content parts (got ${typeof content})`
    );
  }

  return content.map((part, index) => {
    const where = `${context}[${index}]`;
    if (part === null || typeof part !== 'object' || typeof (part as { type?: unknown }).type !== 'string') {
      throw audioScopeError(`${where} is not a content part (missing string "type")`);
    }
    const typed = part as { type: string; text?: unknown; input_audio?: unknown; audio_url?: unknown; data?: unknown; format?: unknown };

    if (typed.type === 'text') {
      if (typeof typed.text !== 'string') {
        throw new InvalidRequestError(`${where}.text must be a string`);
      }
      return { type: 'text' as const, text: typed.text };
    }

    if (typed.type === 'audio') {
      // The internal canonical form — validate and pass through (idempotency).
      return normalizeAudioPartData(typed.data, typed.format, where);
    }

    if (typed.type === 'input_audio') {
      const inputAudio = typed.input_audio;
      if (inputAudio === null || typeof inputAudio !== 'object') {
        throw audioScopeError(`${where}.input_audio must be an object {data, format}`);
      }
      const { data, format } = inputAudio as { data?: unknown; format?: unknown };
      return normalizeAudioPartData(data, format, `${where}.input_audio`);
    }

    if (typed.type === 'audio_url') {
      const audioUrl = typed.audio_url;
      if (audioUrl === null || typeof audioUrl !== 'object') {
        throw audioScopeError(`${where}.audio_url must be an object {url}`);
      }
      const url = (audioUrl as { url?: unknown }).url;
      if (typeof url !== 'string' || url.length === 0) {
        throw audioScopeError(`${where}.audio_url.url must be a non-empty string`);
      }
      if (url.startsWith('http://') || url.startsWith('https://')) {
        throw audioScopeError(
          `${where}.audio_url.url is an http(s) URL — the gateway does not fetch remote audio ` +
            '(pass base64 data-URLs; the multipart /v1/audio/transcriptions route serves big clips)'
        );
      }
      const parsed = parseAudioDataUrl(url, `${where}.audio_url.url`);
      return { type: 'audio', data: parsed.data, format: parsed.format };
    }

    if (typed.type === 'image_url' || typed.type === 'input_image' || typed.type === 'image') {
      throw audioScopeError(`${where} is an image part — vision content parts are not part of the audio-input lane`);
    }

    throw audioScopeError(`${where} has unknown part type "${typed.type}"`);
  });
}

/** Normalizes a full request's messages (the aggregator's boundary step). */
export function normalizeChatRequestMessages(messages: ChatMessage[]): ChatMessage[] {
  return messages.map((message) => ({
    ...message,
    content: normalizeChatContent(message.content, `messages[${message.role}]`)
  }));
}

/** Whether any message carries an audio part (the PC-4 gate predicate). */
export function chatMessagesHaveAudio(messages: ChatMessage[]): boolean {
  return messages.some(
    (message) => Array.isArray(message.content) && message.content.some((part) => part.type === 'audio')
  );
}

/**
 * Flattens part-array content to plain strings for providers without an
 * audio dialect entry (PC-2): text parts join with '' (the mistral
 * content-array precedent). Audio parts can never reach here — the
 * aggregator's gate rejects them before dispatch.
 */
export function flattenChatContentToText(content: string | ChatContentPart[]): string {
  if (typeof content === 'string') {
    return content;
  }
  return content.map((part) => (part.type === 'text' ? part.text : '')).join('');
}

export function flattenChatMessagesForTextProviders(messages: ChatMessage[]): TextChatMessage[] {
  return messages.map((message) => ({
    ...message,
    content: typeof message.content === 'string' ? message.content : flattenChatContentToText(message.content)
  }));
}

/**
 * The verbatim `input_audio` dialect (openai, openrouter, mistral — Part C
 * translation table rows 1–3): the internal audio part maps straight onto
 * OpenAI's `{type:'input_audio', input_audio:{data, format}}` shape, text
 * parts map 1:1, and plain-string content rides untouched (legacy traffic
 * byte-identical).
 */
export function chatMessagesToOpenAiAudioDialect(messages: ChatMessage[]): OpenAiAudioChatMessage[] {
  return messages.map((message) => ({
    ...message,
    content:
      typeof message.content === 'string'
        ? message.content
        : message.content.map((part) =>
            part.type === 'text'
              ? { type: 'text' as const, text: part.text }
              : {
                  type: 'input_audio' as const,
                  input_audio: { data: part.data, format: part.format }
                }
          )
  }));
}

/**
 * The qwencloud `input_audio` dialect (Part C translation table, C-2): the
 * SAME shape as the verbatim dialect EXCEPT `data` carries the base64 payload
 * wrapped as a `data:audio/<mime>;base64,…` URL — the DashScope-compatible
 * quirk the Phase-2 ASR lane pinned (bare b64 400s upstream). The `format`
 * field rides alongside, as live-pinned on the omni chat lane (2026-10-27).
 */
export function chatMessagesToQwencloudAudioDialect(messages: ChatMessage[]): OpenAiAudioChatMessage[] {
  return messages.map((message) => ({
    ...message,
    content:
      typeof message.content === 'string'
        ? message.content
        : message.content.map((part) =>
            part.type === 'text'
              ? { type: 'text' as const, text: part.text }
              : {
                  type: 'input_audio' as const,
                  input_audio: {
                    data: `data:${AUDIO_INPUT_MIME_BY_FORMAT[part.format]};base64,${part.data}`,
                    format: part.format
                  }
                }
          )
  }));
}

/**
 * The nim `audio_url` dialect (Part C translation table, C-2): the whole audio
 * part is RE-TYPED to `{type:'audio_url', audio_url:{url:'data:…'}}` —
 * integrate.api.nvidia.com SILENTLY DROPS OpenAI `input_audio` parts (200 +
 * "I cannot hear any audio", spec #12), so the verbatim shape must never be
 * forwarded there. Text parts ride as text parts alongside.
 */
export type NimAudioChatMessage = Omit<ChatMessage, 'content'> & {
  content: string | Array<{ type: 'text'; text: string } | { type: 'audio_url'; audio_url: { url: string } }>;
};

export function chatMessagesToNimAudioDialect(messages: ChatMessage[]): NimAudioChatMessage[] {
  return messages.map((message) => ({
    ...message,
    content:
      typeof message.content === 'string'
        ? message.content
        : message.content.map((part) =>
            part.type === 'text'
              ? { type: 'text' as const, text: part.text }
              : {
                  type: 'audio_url' as const,
                  audio_url: {
                    url: `data:${AUDIO_INPUT_MIME_BY_FORMAT[part.format]};base64,${part.data}`
                  }
                }
          )
  }));
}

/**
 * The `audio_url` re-type dialect under its shape name (C-3): siliconflow's
 * docs name `audio_url` content parts for the Qwen3-Omni series — the same
 * wire shape nim serves (where the dialect was live-pinned), so the re-type
 * helper is shared. Alias, not a copy: one dialect, two hosts.
 */
export const chatMessagesToAudioUrlDialect = chatMessagesToNimAudioDialect;

/**
 * Runtime scan for audio-shaped parts in a `/v1/responses` input array (the
 * surface honest-400s audio — PC-1 parity pin). Lenient on purpose: it sees
 * the wire shape before any normalization.
 */
export function responsesInputCarriesAudio(
  input: unknown
): boolean {
  if (typeof input === 'string' || !Array.isArray(input)) {
    return false;
  }
  return input.some((item) => {
    if (item === null || typeof item !== 'object') {
      return false;
    }
    const content = (item as { content?: unknown }).content;
    if (!Array.isArray(content)) {
      return false;
    }
    return content.some(
      (part) =>
        part !== null &&
        typeof part === 'object' &&
        typeof (part as { type?: unknown }).type === 'string' &&
        ['audio', 'input_audio', 'audio_url'].includes((part as { type: string }).type)
    );
  });
}

/**
 * Runtime scan for audio content blocks in an `/v1/messages` body (the
 * surface honest-400s audio — no Anthropic audio block type is served v1).
 */
export function anthropicMessagesCarryAudio(
  messages: unknown
): boolean {
  if (!Array.isArray(messages)) {
    return false;
  }
  return messages.some((message) => {
    const content = message && typeof message === 'object' ? (message as { content?: unknown }).content : undefined;
    if (!Array.isArray(content)) {
      return false;
    }
    return content.some(
      (block) =>
        block !== null &&
        typeof block === 'object' &&
        (block as { type?: unknown }).type === 'audio'
    );
  });
}
