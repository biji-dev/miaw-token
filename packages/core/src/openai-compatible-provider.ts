import { InvalidRequestError, ProviderCredentialMissingError } from './errors.js';
import {
  chatMessagesToAudioUrlDialect,
  chatMessagesToOpenAiAudioDialect
} from './chat-content-parts.js';
import {
  normalizeChatFinishReason,
  parseOpenAiChatSse,
  toProviderToolCalls
} from './openai-chat-sse.js';
import type {
  OpenAITranscriptionResponse,
  OpenAIImageData,
  OpenAIImagesResponse,
  ProviderAdapter,
  ProviderChatCompletionRequest,
  ProviderCredential,
  ProviderImageEditRequest,
  ProviderImageGenerationRequest,
  ProviderModelListRequest,
  ProviderSpeechRequest,
  ProviderSpeechResult,
  ProviderStreamEvent,
  ProviderTextResult,
  ProviderTranscriptionRequest
} from './types.js';

export const OPENAI_COMPATIBLE_PROVIDER_ID = 'openai-compatible';
export const OPENAI_COMPATIBLE_KEY_ENV = 'OPENAI_COMPATIBLE_API_KEY';
/** Env var pointing at the multi-endpoint config file (gitignored JSON). */
export const OPENAI_COMPATIBLE_ENDPOINTS_FILE_ENV = 'OPENAI_COMPATIBLE_ENDPOINTS_FILE';
/** Default config-file location relative to the gateway working directory. */
export const OPENAI_COMPATIBLE_DEFAULT_ENDPOINTS_FILE = '.miaw/openai-compatible.json';

/** Provider id for a named config-file endpoint: `openai-compatible:<name>`. */
export function openAICompatibleEndpointProviderId(name: string): string {
  return `${OPENAI_COMPATIBLE_PROVIDER_ID}:${name}`;
}

export function isOpenAICompatibleProviderId(providerId: string): boolean {
  return (
    providerId === OPENAI_COMPATIBLE_PROVIDER_ID ||
    providerId.startsWith(`${OPENAI_COMPATIBLE_PROVIDER_ID}:`)
  );
}

/**
 * A known OpenAI-compatible host. Presets only carry defaults + display
 * metadata — the user always supplies the key. Curated model ids were
 * re-verified against each host's public catalog / model docs on
 * 2026-10-26 (the preset-pack round): Novita/DeepInfra/Chutes/SambaNova
 * via their PUBLIC /models endpoints, the rest via first-party docs
 * pages; the casing differs per host, which is exactly why each preset
 * pins its own spellings.
 */
export interface OpenAICompatiblePreset {
  id: string;
  label: string;
  baseUrl: string;
  keyEnv: string;
  signupUrl: string;
  /** 2-3 verified chat ids so the sidebar works before the first live sync. */
  models: string[];
  /** Curated image-generation ids (kind image statics; empty = no image surface known). */
  imageModels?: string[];
  /**
   * Curated audio ids — TTS + ASR together, the openai trio precedent
   * (kind audio statics; empty = no audio surface known). Audio-capable
   * presets were doc-verified + (where a public /models exists) id-verified
   * 2026-10-27, audio roadmap spec #10.
   */
  audioModels?: string[];
  /**
   * Curated audio-INPUT chat ids (Part C C-3, hermetic 2026-10-28): kind
   * stays 'chat' + the audioInput signal (PC-5); empty = no audio-input
   * dialect on the host. deepinfra ids verified against its PUBLIC /models
   * (with in-catalog per-second audio pricing); siliconflow ids docs-derived
   * (api /models stays auth-walled).
   */
  audioChatModels?: string[];
  notes: string;
}

export const OPENAI_COMPATIBLE_PRESETS: OpenAICompatiblePreset[] = [
  {
    id: 'groq',
    label: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    keyEnv: 'GROQ_API_KEY',
    signupUrl: 'https://console.groq.com/keys',
    models: ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'qwen/qwen3.8-27b'],
    // Audio (roadmap spec #10, live on our key 2026-10-26): orpheus TTS
    // (wav-only, 200-char input, 6+6 voices) + the whisper ASR pair.
    audioModels: [
      'canopylabs/orpheus-v1-english',
      'canopylabs/orpheus-arabic-saudi',
      'whisper-large-v3',
      'whisper-large-v3-turbo'
    ],
    notes: 'Free tier with per-model TPM/RPD caps; raw speed.'
  },
  {
    id: 'cerebras',
    label: 'Cerebras',
    baseUrl: 'https://api.cerebras.ai/v1',
    keyEnv: 'CEREBRAS_API_KEY',
    signupUrl: 'https://cloud.cerebras.ai',
    models: ['gpt-oss-120b', 'qwen-3.8-27b'],
    notes: '$5 promo credit (30-day expiry after adding a payment method); wafer-scale throughput.'
  },
  {
    id: 'together',
    label: 'Together',
    baseUrl: 'https://api.together.ai/v1',
    keyEnv: 'TOGETHER_API_KEY',
    signupUrl: 'https://api.together.ai',
    models: ['deepseek-ai/DeepSeek-V4.1-Flash', 'zai-org/GLM-5.3', 'moonshotai/Kimi-K3'],
    imageModels: ['black-forest-labs/FLUX.1-schnell-Free', 'black-forest-labs/FLUX.2-dev'],
    notes: 'No free trial — prepaid, min $15 initial credit ($5 after); large open-weight catalog.'
  },
  {
    id: 'fireworks',
    label: 'Fireworks',
    baseUrl: 'https://api.fireworks.ai/inference/v1',
    keyEnv: 'FIREWORKS_API_KEY',
    signupUrl: 'https://fireworks.ai',
    models: [
      'accounts/fireworks/models/kimi-k3',
      'accounts/fireworks/models/glm-5p3',
      'accounts/fireworks/models/gpt-oss-120b'
    ],
    notes: 'Fireworks-optimized serving; ids carry the accounts/fireworks/models/ prefix.'
  },
  {
    id: 'deepinfra',
    label: 'DeepInfra',
    baseUrl: 'https://api.deepinfra.com/v1/openai',
    keyEnv: 'DEEPINFRA_API_KEY',
    signupUrl: 'https://deepinfra.com',
    models: ['deepseek-ai/DeepSeek-V4.1-Flash', 'zai-org/GLM-5.3', 'moonshotai/Kimi-K2.6'],
    // Audio (roadmap spec #10, public-/models id-verified 2026-10-27): the
    // OpenAI-shaped audio plane lives on /v1 (NOT the chat preset's
    // /v1/openai) — see the dialect table's audioBaseUrl override.
    audioModels: [
      'hexgrad/Kokoro-82M',
      'Qwen/Qwen3-TTS',
      'openai/whisper-large-v3',
      'openai/whisper-large-v3-turbo'
    ],
    // Audio-INPUT chat (Part C C-3, hermetic — no key by choice): the two
    // Voxtral chat models, id-verified on the public /models 2026-10-28 with
    // in-catalog pricing (input_seconds $1.67e-5 Mini / $5e-5 Small per
    // second = $0.001/$0.003 per audio minute); vLLM-style serving → the
    // verbatim input_audio dialect (⚠ pin live when a key ever lands).
    audioChatModels: ['mistralai/Voxtral-Mini-3B-2507', 'mistralai/Voxtral-Small-24B-2507'],
    notes: 'Cheapest open-weight host; note the /v1/openai path suffix; Kimi-K3 left the catalog 2026-10 (K2.6 is the Kimi on-host).'
  },
  {
    id: 'novita',
    label: 'Novita',
    baseUrl: 'https://api.novita.ai/v3/openai',
    keyEnv: 'NOVITA_API_KEY',
    signupUrl: 'https://novita.ai',
    models: ['deepseek/deepseek-v4.1-flash', 'zai-org/glm-5.3', 'moonshotai/kimi-k3'],
    imageModels: ['ming-image-0.1-design'],
    notes: 'Public /models (121 ids live-fetched 2026-10-06); path drifts — /openai/v1 also answers.'
  },
  {
    id: 'siliconflow',
    label: 'SiliconFlow',
    baseUrl: 'https://api.siliconflow.com/v1',
    keyEnv: 'SILICONFLOW_API_KEY',
    signupUrl: 'https://cloud.siliconflow.com',
    models: ['Qwen/Qwen3.8-2.4T-A95B', 'zai-org/GLM-5.3', 'deepseek-ai/DeepSeek-V4.1-Flash'],
    imageModels: ['black-forest-labs/FLUX.1-schnell', 'black-forest-labs/FLUX.1-dev', 'black-forest-labs/FLUX.1-Kontext-dev'],
    // Audio (roadmap spec #10, docs-verified 2026-10-27): TTS only — the
    // voice id format is `model:voice` (CosyVoice2 system presets).
    audioModels: ['FunAudioLLM/CosyVoice2-0.5B'],
    // Audio-INPUT chat (Part C C-3, hermetic — docs-derived, the api /models
    // stays auth-walled): the restored docs.siliconflow.com chat-completions
    // reference names `audio_url` content parts for the Qwen3-Omni series
    // ("Recommend videos and audio within 30 seconds"); the public models
    // page lists the 30B-A3B trio — Instruct + Thinking curated (the
    // Captioner sibling is a captioning specialist, left un-curated); the
    // omni family drops from live /models sync so these statics are the only
    // catalog path (PC-5). Dialect: audio_url re-type (⚠ data-URL shape
    // unpinned — pin live when a key ever lands).
    audioChatModels: ['Qwen/Qwen3-Omni-30B-A3B-Instruct', 'Qwen/Qwen3-Omni-30B-A3B-Thinking'],
    notes: 'Cheapest Qwen/GLM/DeepSeek serving; .cn twin at api.siliconflow.cn/v1.'
  },
  {
    id: 'chutes',
    label: 'Chutes',
    baseUrl: 'https://llm.chutes.ai/v1',
    keyEnv: 'CHUTES_API_KEY',
    signupUrl: 'https://chutes.ai',
    models: ['moonshotai/Kimi-K3-TEE', 'Qwen/Qwen3.8-27B-TEE', 'zai-org/GLM-5.2-TEE'],
    notes: 'Free tier discontinued (Feb 2026); ids carry the -TEE suffix on the default deployments.'
  },
  {
    id: 'sambanova',
    label: 'SambaNova',
    baseUrl: 'https://api.sambanova.ai/v1',
    keyEnv: 'SAMBANOVA_API_KEY',
    signupUrl: 'https://cloud.sambanova.ai/apis',
    // 2026-11-04 (M4 sweep, public /models): DeepSeek-V3.1 died upstream —
    // replaced by the two live newcomers (MiniMax-M3.1-Flash, gemma-4-31B-it;
    // CamelCase like the survivors).
    models: ['MiniMax-M3.1-Flash', 'gemma-4-31B-it', 'Meta-Llama-3.3-70B-Instruct', 'gpt-oss-120b'],
    notes: 'Fast lane (published ~435 t/s); public /models (no key); no free tier since Aug 2026 — pay-as-you-go credits; un-namespaced CamelCase ids; no ASR id since Whisper-Large-V3 left the catalog (2026-11-04 — audioModels + the ASR dialect entry retired with it).'
  },
  {
    id: 'nebius',
    label: 'Nebius Token Factory',
    baseUrl: 'https://api.tokenfactory.nebius.com/v1',
    keyEnv: 'NEBIUS_API_KEY',
    signupUrl: 'https://tokenfactory.nebius.com/project/api-keys',
    models: ['deepseek-ai/DeepSeek-V4-Pro', 'moonshotai/Kimi-K3', 'MiniMaxAI/MiniMax-M3'],
    notes: '$1 trial credit (30 days, card required); AI Studio rebranded Token Factory; case-sensitive org-prefixed ids; frequent deprecation waves.'
  },
  {
    id: 'baseten',
    label: 'Baseten',
    baseUrl: 'https://inference.baseten.co/v1',
    keyEnv: 'BASETEN_API_KEY',
    signupUrl: 'https://app.baseten.co/settings/api_keys',
    models: ['zai-org/GLM-5.3', 'deepseek-ai/DeepSeek-V4-Pro', 'moonshotai/Kimi-K3'],
    notes: 'New accounts start with credits; org-prefixed slugs; /models needs auth (statics carry cold start); also serves an Anthropic-compatible /messages (unwired).'
  },
  {
    id: 'hyperbolic',
    label: 'Hyperbolic',
    baseUrl: 'https://api.hyperbolic.ai/inference/v1',
    keyEnv: 'HYPERBOLIC_API_KEY',
    signupUrl: 'https://app.hyperbolic.ai/settings/api-keys',
    models: ['glm-5.3', 'kimi-k3', 'deepseek-v4.1-flash'],
    notes: 'Prepaid balance — inference needs a $5+ deposit, no free calls; lowercase un-prefixed ids; api.hyperbolic.xyz decommissioned 2026-06-02, /inference/v1 is the current path; sk_live_ keys only.'
  }
];

export function findOpenAICompatiblePresetById(id: string): OpenAICompatiblePreset | undefined {
  return OPENAI_COMPATIBLE_PRESETS.find((preset) => preset.id === id);
}

function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '').toLowerCase();
}

/** Matches a configured base URL against the preset table (normalized). */
export function findOpenAICompatiblePresetByBaseUrl(
  baseUrl: string
): OpenAICompatiblePreset | undefined {
  const normalized = normalizeBaseUrl(baseUrl);
  return OPENAI_COMPATIBLE_PRESETS.find((preset) => normalizeBaseUrl(preset.baseUrl) === normalized);
}

/** One entry of the multi-endpoint config file (`.miaw/openai-compatible.json`). */
export interface OpenAICompatibleEndpointConfig {
  /** Map key in the config file; `[a-z0-9-]` only. */
  name: string;
  /** Omitted when the name matches a preset — the preset base applies. */
  baseUrl?: string;
  /** Env var holding the key; defaults to the preset's or OPENAI_COMPATIBLE_<NAME>_API_KEY. */
  keyEnv?: string;
  /** Display label override; defaults to the preset's label or the name. */
  label?: string;
  /** Curated static model ids; defaults to the preset's list (custom hosts: live sync only). */
  models?: string[];
  /** Curated static image-generation ids; defaults to the preset's list (custom hosts: none). */
  imageModels?: string[];
  /** Curated static audio ids (TTS + ASR together); defaults to the preset's list (custom hosts: none). */
  audioModels?: string[];
  /** Curated audio-input chat ids; defaults to the preset's list (custom hosts: none). */
  audioChatModels?: string[];
  /** Whether to send stream_options.include_usage (default true). */
  streamUsage?: boolean;
}

/** A fully resolved endpoint — what providers/models/credentials consume. */
export interface OpenAICompatibleEndpoint {
  /** `openai-compatible` (env single mode) or `openai-compatible:<name>`. */
  providerId: string;
  /** Config-file entry name; '' for the env single endpoint. */
  name: string;
  baseUrl: string;
  /** Set when the name or base URL matched a preset. */
  presetId?: string;
  keyEnv: string;
  label: string;
  models: string[];
  /** Resolved image statics (config curation else the preset's list); omitted when neither resolves — read via `?? []`. */
  imageModels?: string[];
  /** Resolved audio statics (config curation else the preset's list); omitted when neither resolves — read via `?? []`. */
  audioModels?: string[];
  /** Resolved audio-input chat statics (config curation else the preset's list); omitted when neither resolves — read via `?? []`. */
  audioChatModels?: string[];
  streamUsage: boolean;
}

const ENDPOINT_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

/**
 * Parses the config file body (the JSON object mapping endpoint names to
 * entries). Pure: the server layer owns reading the file; this owns shape.
 */
export function parseOpenAICompatibleEndpointsFile(raw: unknown): OpenAICompatibleEndpointConfig[] {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(
      'openai-compatible endpoints file must be a JSON object mapping endpoint names to { baseUrl?, keyEnv?, label?, models?, imageModels?, audioModels?, streamUsage? } entries.'
    );
  }

  const configs: OpenAICompatibleEndpointConfig[] = [];
  for (const [name, value] of Object.entries(raw)) {
    if (!ENDPOINT_NAME_PATTERN.test(name)) {
      throw new Error(
        `openai-compatible endpoint name "${name}" is invalid — use lowercase letters, digits and dashes (e.g. "groq", "work-vllm").`
      );
    }

    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(
        `openai-compatible endpoint "${name}" must be an object with optional baseUrl, keyEnv, label, models, imageModels, audioModels and streamUsage fields.`
      );
    }

    const entry = value as Record<string, unknown>;
    const stringField = (field: string): string | undefined => {
      const fieldValue = entry[field];
      if (fieldValue === undefined) {
        return undefined;
      }
      if (typeof fieldValue !== 'string' || fieldValue.trim().length === 0) {
        throw new Error(`openai-compatible endpoint "${name}": "${field}" must be a non-empty string.`);
      }
      return fieldValue.trim();
    };

    let models: string[] | undefined;
    if (entry.models !== undefined) {
      if (!Array.isArray(entry.models) || entry.models.some((id) => typeof id !== 'string' || id.trim().length === 0)) {
        throw new Error(
          `openai-compatible endpoint "${name}": "models" must be an array of non-empty model id strings.`
        );
      }
      models = entry.models.map((id) => (id as string).trim());
    }

    let imageModels: string[] | undefined;
    if (entry.imageModels !== undefined) {
      if (
        !Array.isArray(entry.imageModels) ||
        entry.imageModels.some((id) => typeof id !== 'string' || id.trim().length === 0)
      ) {
        throw new Error(
          `openai-compatible endpoint "${name}": "imageModels" must be an array of non-empty model id strings.`
        );
      }
      imageModels = entry.imageModels.map((id) => (id as string).trim());
    }

    let audioModels: string[] | undefined;
    if (entry.audioModels !== undefined) {
      if (
        !Array.isArray(entry.audioModels) ||
        entry.audioModels.some((id) => typeof id !== 'string' || id.trim().length === 0)
      ) {
        throw new Error(
          `openai-compatible endpoint "${name}": "audioModels" must be an array of non-empty model id strings.`
        );
      }
      audioModels = entry.audioModels.map((id) => (id as string).trim());
    }

    let audioChatModels: string[] | undefined;
    if (entry.audioChatModels !== undefined) {
      if (
        !Array.isArray(entry.audioChatModels) ||
        entry.audioChatModels.some((id) => typeof id !== 'string' || id.trim().length === 0)
      ) {
        throw new Error(
          `openai-compatible endpoint "${name}": "audioChatModels" must be an array of non-empty model id strings.`
        );
      }
      audioChatModels = entry.audioChatModels.map((id) => (id as string).trim());
    }

    if (entry.streamUsage !== undefined && typeof entry.streamUsage !== 'boolean') {
      throw new Error(`openai-compatible endpoint "${name}": "streamUsage" must be a boolean.`);
    }

    configs.push({
      name,
      baseUrl: stringField('baseUrl'),
      keyEnv: stringField('keyEnv'),
      label: stringField('label'),
      models,
      imageModels,
      audioModels,
      audioChatModels,
      streamUsage: entry.streamUsage as boolean | undefined
    });
  }

  return configs;
}

function defaultKeyEnvForName(name: string): string {
  return `OPENAI_COMPATIBLE_${name.replace(/[^a-z0-9]+/gi, '_').toUpperCase()}_API_KEY`;
}

function hostLabel(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return OPENAI_COMPATIBLE_PROVIDER_ID;
  }
}

export interface OpenAICompatibleEndpointResolution {
  /** Env single mode: OPENAI_COMPATIBLE_BASE_URL. */
  baseUrl?: string;
  /** Config-file entries (already parsed — see parseOpenAICompatibleEndpointsFile). */
  endpoints?: OpenAICompatibleEndpointConfig[];
}

/**
 * Resolves env single mode + config-file entries into concrete endpoints.
 * Empty input ⇒ empty output: nothing configured, nothing registered.
 */
export function resolveOpenAICompatibleEndpoints(
  resolution: OpenAICompatibleEndpointResolution
): OpenAICompatibleEndpoint[] {
  const endpoints: OpenAICompatibleEndpoint[] = [];

  const singleBaseUrl = resolution.baseUrl?.trim().replace(/\/+$/, '');
  if (singleBaseUrl) {
    const preset = findOpenAICompatiblePresetByBaseUrl(singleBaseUrl);
    // Image/audio statics follow the presetId convention: the key is omitted
    // (not an empty array) when nothing resolves, matching the exact-shape
    // contract the endpoint tests pin.
    const imageModels = preset ? [...(preset.imageModels ?? [])] : [];
    const audioModels = preset ? [...(preset.audioModels ?? [])] : [];
    const audioChatModels = preset ? [...(preset.audioChatModels ?? [])] : [];
    endpoints.push({
      providerId: OPENAI_COMPATIBLE_PROVIDER_ID,
      name: '',
      baseUrl: singleBaseUrl,
      ...(preset ? { presetId: preset.id } : {}),
      keyEnv: OPENAI_COMPATIBLE_KEY_ENV,
      label: preset?.label ?? hostLabel(singleBaseUrl),
      models: preset ? [...preset.models] : [],
      ...(imageModels.length > 0 ? { imageModels } : {}),
      ...(audioModels.length > 0 ? { audioModels } : {}),
      ...(audioChatModels.length > 0 ? { audioChatModels } : {}),
      streamUsage: true
    });
  }

  for (const config of resolution.endpoints ?? []) {
    const namePreset = findOpenAICompatiblePresetById(config.name);
    const baseUrl = (config.baseUrl?.trim() || namePreset?.baseUrl || '').replace(/\/+$/, '');
    if (!baseUrl) {
      throw new Error(
        `openai-compatible endpoint "${config.name}" has no baseUrl and its name does not match a known preset — set "baseUrl" or use one of: ${OPENAI_COMPATIBLE_PRESETS.map((preset) => preset.id).join(', ')}.`
      );
    }

    const urlPreset = namePreset ?? findOpenAICompatiblePresetByBaseUrl(baseUrl);
    const preset = namePreset ?? urlPreset;
    const keyEnv =
      config.keyEnv?.trim() || preset?.keyEnv || defaultKeyEnvForName(config.name);
    const imageModels = config.imageModels ?? (preset ? [...(preset.imageModels ?? [])] : []);
    const audioModels = config.audioModels ?? (preset ? [...(preset.audioModels ?? [])] : []);
    const audioChatModels = config.audioChatModels ?? (preset ? [...(preset.audioChatModels ?? [])] : []);

    endpoints.push({
      providerId: openAICompatibleEndpointProviderId(config.name),
      name: config.name,
      baseUrl,
      ...(preset ? { presetId: preset.id } : {}),
      keyEnv,
      label: config.label?.trim() || preset?.label || config.name,
      models: config.models ?? (preset ? [...preset.models] : []),
      ...(imageModels.length > 0 ? { imageModels } : {}),
      ...(audioModels.length > 0 ? { audioModels } : {}),
      ...(audioChatModels.length > 0 ? { audioChatModels } : {}),
      streamUsage: config.streamUsage ?? true
    });
  }

  return endpoints;
}

/** providerId → keyEnv pairs for EnvCredentialStore (bare id is handled statically). */
export interface OpenAICompatibleKeyBinding {
  providerId: string;
  keyEnv: string;
}

export function openAICompatibleKeyBindings(
  resolution: OpenAICompatibleEndpointResolution
): OpenAICompatibleKeyBinding[] {
  return resolveOpenAICompatibleEndpoints(resolution)
    .filter((endpoint) => endpoint.name !== '')
    .map((endpoint) => ({ providerId: endpoint.providerId, keyEnv: endpoint.keyEnv }));
}

/**
 * Non-chat id families seen across preset catalogs (embedders, rerankers,
 * speech, image/video generation, moderation guards). Used to filter live
 * /models sync; curated statics bypass it. Mirrors the openrouter filter's
 * bring-your-catalog philosophy — permissive, not an allowlist. The Part C
 * C-3 additions (asr/voxtral/omni) keep audio-input chat ids out of live
 * sync too — they enter as curated audioChatModels statics ONLY, carrying
 * the audioInput signal (PC-5, the openrouter filter's rule).
 */
const OPENAI_COMPATIBLE_NON_CHAT_MODEL_PATTERN =
  /audio|tts|asr|realtime|embedding|video|whisper|rerank|moderation|guard|ocr|image|flux|sdxl|stable-diffusion|speaker|voice|speech|bge|orpheus|playai|kokoro|cosyvoice|higgs|sense|voxtral|omni/i;

export function filterOpenAICompatibleModelIds(ids: string[]): string[] {
  return [...new Set(ids.map((id) => id.trim()))]
    .filter((id) => id.length > 0)
    .filter((id) => !OPENAI_COMPATIBLE_NON_CHAT_MODEL_PATTERN.test(id));
}

/**
 * Per-preset image-generation dialect (roadmap spec #6, doc-verified against
 * each host's CURRENT docs 2026-10-10 — future rounds re-verify). One
 * `/images/generations` POST per call surface, translated per host: the
 * table carries only what a host's own docs actually document, and the
 * passthrough below serves everything the table doesn't.
 */
export interface OpenAICompatibleImageDialect {
  /** Image-route base override when the host splits chat/image planes (novita). */
  imageBaseUrl?: string;
  /** How gateway `size` translates. */
  size:
    | { kind: 'width-height' } // together → width + height ints; omitted → 1024×1024 explicit
    | { kind: 'image-size-preset'; presets: readonly string[] } // siliconflow → image_size snap; omitted → '1024x1024'
    | { kind: 'openai-size' }; // novita + passthrough → size string passes through verbatim when present
  /** Name of the steps param the dialect sends (omitted = none). */
  stepsParam?: 'steps' | 'num_inference_steps';
  /** Per-model-id steps provider constants; models absent here send no steps. */
  steps?: Record<string, number>;
  /** n handling: native (forward), batch-size (translate), loop (sequential server-side), forward (passthrough verbatim). */
  n: 'native' | 'batch-size' | 'loop' | 'forward';
  /** Honest-400 ceiling for n when native/batch-size/loop (documented host max); forward has none. */
  nMax?: number;
  /** response_format handling: 'openai' forward verbatim | 'together' b64_json→base64 | 'never' omit (upstream URL-only). */
  responseFormat: 'openai' | 'together' | 'never';
  /** Whether output_format forwards (host documents the param). */
  outputFormat: boolean;
}

/**
 * Doc-verified 2026-10-10 host facts behind each entry:
 *
 * - together: `POST {base}/images/generations`; width/height ints (their
 *   documented 1024×1024 default sent explicit); per-model steps constants
 *   (FLUX.1-schnell 4, FLUX.2-dev 20); native `n` (compat table: 1–4);
 *   response_format is Together's OWN enum — `"base64" | "url"`, NOT
 *   b64_json; output_format (`jpeg | png`) documented. Returned CDN urls
 *   REQUIRE a non-empty User-Agent to download (blank UA → 403; node fetch
 *   sends none) — the gateway's b64 normalization sets one.
 * - siliconflow: `image_size` is REQUIRED — a 6-value WxH enum, snapped by
 *   minimal squared distance in (ln W, ln H) space; `batch_size` carries n
 *   (max 4); NO response_format param documented (upstream is URL-only and
 *   urls expire ~1h) — b64 answers are produced by downloading; their own
 *   `{images:[{url}], timings, seed}` envelope is mapped onto OpenAI
 *   `data[]`.
 * - novita: the image lane lives on a DIFFERENT path base from chat
 *   (`/openai/v1` vs the chat preset's `/v3/openai`), same Bearer key;
 *   OpenAI-standard `size` + `response_format` (default b64_json, urls
 *   valid 24h); single image per call → n served by sequential calls
 *   (nim precedent: partial results kept in order, never padded).
 */
export const OPENAI_COMPATIBLE_IMAGE_DIALECTS: Record<string, OpenAICompatibleImageDialect> = {
  together: {
    size: { kind: 'width-height' },
    stepsParam: 'steps',
    steps: {
      'black-forest-labs/FLUX.1-schnell-Free': 4,
      'black-forest-labs/FLUX.1-schnell': 4,
      'black-forest-labs/FLUX.2-dev': 20
    },
    n: 'native',
    nMax: 4,
    responseFormat: 'together',
    outputFormat: true
  },
  siliconflow: {
    size: {
      kind: 'image-size-preset',
      presets: ['1024x1024', '512x1024', '768x512', '768x1024', '1024x576', '576x1024']
    },
    stepsParam: 'num_inference_steps',
    steps: { 'black-forest-labs/FLUX.1-dev': 20 },
    n: 'batch-size',
    nMax: 4,
    responseFormat: 'never',
    outputFormat: false
  },
  novita: {
    imageBaseUrl: 'https://api.novita.ai/openai/v1',
    size: { kind: 'openai-size' },
    n: 'loop',
    nMax: 4,
    responseFormat: 'openai',
    outputFormat: true
  }
};

/** Dialect for endpoints without a table entry (custom/self-hosted hosts). */
export const OPENAI_COMPATIBLE_IMAGE_PASSTHROUGH_DIALECT: OpenAICompatibleImageDialect = {
  size: { kind: 'openai-size' },
  n: 'forward',
  responseFormat: 'openai',
  outputFormat: false
};

/** Catalog/UI signal: does this endpoint claim the image surface? Custom hosts (presetId undefined) do — the passthrough serves any host that implements the route. */
export function openAICompatibleEndpointSupportsImages(presetId: string | undefined): boolean {
  return presetId === undefined || presetId in OPENAI_COMPATIBLE_IMAGE_DIALECTS;
}

/**
 * Per-model edit dialect: which upstream field carries the reference image
 * and how gateway `image` values translate into it (edit-campaign E5,
 * doc/spec-verified 2026-10-13 — see the table below for the host facts).
 */
export interface OpenAICompatibleImageEditModelDialect {
  /** Upstream body key for the reference image ('image' siliconflow Kontext-dev/Qwen-Image-Edit, 'input_image' siliconflow Kontext-max/pro, 'image_url' together). */
  imageParam: string;
  /**
   * 'data-url' — the host's upload schema takes base64 data-URLs ONLY
   * (siliconflow upload_image): bare b64 wraps into a data: URL (mime
   * sniffed from magic bytes, default image/png), data: URLs pass verbatim,
   * http(s) URLs → honest 400 (no URL form documented).
   * 'url-or-data' — the documented form is an image URL (together
   * image_url): http(s) URLs pass verbatim; bare b64 wraps into a data:
   * URL (grok precedent — live-pending verification at the preset-key
   * round); data: URLs pass verbatim.
   */
  input: 'data-url' | 'url-or-data';
  /** true = the upstream schema REQUIRES the image (edit-only model — generation on it 400s honestly). */
  editOnly?: boolean;
}

export interface OpenAICompatibleImageEditDialect {
  /** Per-model-id entries; models absent here have no edit lane on the host. */
  models: Record<string, OpenAICompatibleImageEditModelDialect>;
  /**
   * 'reject' — the host's edit schema has NO size field (siliconflow
   * Kontext: edits match the reference image's dimensions) → gateway `size`
   * is an honest 400. 'width-height' — size "WxH" translates to width +
   * height ints (together); an omitted size omits the keys (the edit
   * default matches the reference, unlike generation's explicit 1024×1024).
   */
  size: 'reject' | 'width-height';
  /** n: 'loop' sequential single-image calls (no batch param on the edit schema) | 'native' forwarded. */
  n: 'loop' | 'native';
  /** Documented host cap for n. */
  nMax?: number;
  /** response_format: 'never' (URL-only upstream; the gateway downloads for b64 clients) | 'together' (the host's own url|base64 enum). */
  responseFormat: 'never' | 'together';
}

export const OPENAI_COMPATIBLE_IMAGE_EDIT_DIALECTS: Record<string, OpenAICompatibleImageEditDialect> = {
  // Spec-pinned 2026-10-13 (docs.siliconflow.com openapi.yaml): no
  // /images/edits route exists — edits ride /images/generations with a
  // per-model image field. Kontext-dev's schema REQUIRES `image`
  // (upload_image = base64 data-URL) and has NO image_size/batch_size/steps
  // — edits match the reference dimensions and n loops sequentially.
  // Kontext-max/pro use `input_image`; Qwen-Image-Edit rides the Qwen-Image
  // schema with `image`. Uppercase-K casing is the host's own.
  siliconflow: {
    models: {
      'black-forest-labs/FLUX.1-Kontext-dev': { imageParam: 'image', input: 'data-url', editOnly: true },
      'black-forest-labs/FLUX.1-Kontext-max': { imageParam: 'input_image', input: 'data-url' },
      'black-forest-labs/FLUX.1-Kontext-pro': { imageParam: 'input_image', input: 'data-url' },
      'Qwen/Qwen-Image-Edit': { imageParam: 'image', input: 'data-url' }
    },
    size: 'reject',
    n: 'loop',
    nMax: 4,
    responseFormat: 'never'
  },
  // Docs-pinned 2026-10-13 (docs.together.ai quickstart-flux + reference
  // images): Kontext edits via `image_url` ("A single image URL") on the
  // generations route; width/height sizing (or aspect_ratio — not wired);
  // response_format is together's own url|base64 enum; n native 1–4.
  // Lowercase-k casing is the host's own. kontext-dev is NOT in their
  // models table — deliberately absent here too.
  together: {
    models: {
      'black-forest-labs/FLUX.1-kontext-pro': { imageParam: 'image_url', input: 'url-or-data' },
      'black-forest-labs/FLUX.1-kontext-max': { imageParam: 'image_url', input: 'url-or-data' }
    },
    size: 'width-height',
    n: 'native',
    nMax: 4,
    responseFormat: 'together'
  }
};

/** Catalog/UI signal: does this endpoint claim the image-edit surface? Only presets with a doc-verified edit dialect (custom hosts claim nothing — the edit body is per-host, no passthrough). */
export function openAICompatibleEndpointSupportsImageEdits(presetId: string | undefined): boolean {
  return presetId !== undefined && presetId in OPENAI_COMPATIBLE_IMAGE_EDIT_DIALECTS;
}

/**
 * Per-preset TTS dialect (audio roadmap spec #10, doc-verified against each
 * host's CURRENT docs 2026-10-27 — see the table below for the host facts).
 * The two OpenAI-shaped audio routes are forwarded; the table carries only
 * what a host's own docs actually pin, and honest 400s fire for params the
 * host documents nothing about.
 */
export interface OpenAICompatibleAudioTtsDialect {
  /**
   * How the gateway voice maps. The aggregator ALWAYS injects a voice
   * (default 'alloy' — an openai voice no compatible host shares):
   * 'map-alloy' maps exactly that constant to the host's own default voice
   * (the grok eve / gemini Kore / mimo mimo_default precedent); any other
   * voice passes through and an unknown id 400s upstream. 'drop-alloy'
   * omits the key when the voice is the injected default (hosts whose
   * schema documents voice as OPTIONAL — the host default voice applies).
   */
  voice: { kind: 'map-alloy'; alloyVoice: string } | { kind: 'drop-alloy' };
  /** Documented response_format values; anything else is an honest 400 (no transcoding, roadmap decision). */
  responseFormat: readonly string[];
  /** Forwarded with a documented range check, or 'reject' (host documents no speed knob). */
  speed: { min: number; max: number } | 'reject';
  /** Documented input length ceiling (chars), enforced pre-wire; omitted = none documented. */
  inputMaxLength?: number;
}

/** Per-preset ASR dialect — same doc-verified posture as the TTS half. */
export interface OpenAICompatibleAudioAsrDialect {
  /** Documented response_format values; anything else is an honest 400 naming the set. */
  responseFormat: readonly string[];
  /** 'forward' (documented param) | 'reject' (host documents no temperature knob). */
  temperature: 'forward' | 'reject';
}

/**
 * Doc-verified 2026-10-27 host facts behind each entry:
 *
 * - groq: `POST {base}/audio/speech` — orpheus TTS is **wav-only**
 *   (response_format defaults to wav upstream; every other value honest-400s
 *   pre-wire, INCLUDING the gateway's injected mp3 default — the gemini
 *   wav-only posture). Input ceiling **200 chars**; voices english
 *   autumn/diana/hannah (F) + austin/daniel/troy (M), arabic-saudi
 *   abdullah/fahad/sultan/lulwa/noura/aisha; delivery steering rides
 *   bracketed tags in the text (English model only), so `instructions`
 *   honest-400s; no speed knob documented → reject. ASR on
 *   `{base}/audio/transcriptions` (multipart, whisper family): json |
 *   verbose_json | text, temperature documented.
 * - deepinfra: the OpenAI-shaped audio plane lives on `https://api.
 *   deepinfra.com/v1` — NOT the chat preset's `/v1/openai` base (the
 *   api-reference pages pin /v1/audio/speech + /v1/audio/transcriptions),
 *   hence the audioBaseUrl override. TTS: voice OPTIONAL in their schema →
 *   drop-alloy (the injected default omits the key, the host default voice
 *   applies); response_format mp3|opus|flac|wav|pcm (default wav upstream —
 *   the gateway mp3 default is in the enum); speed 0.25–4. ASR: full
 *   OpenAI enum json|verbose_json|text|srt|vtt, temperature documented.
 *   Statics id-verified against their PUBLIC /models 2026-10-27.
 * - siliconflow: `POST {base}/audio/speech` — TTS only (their ASR lane is
 *   not OpenAI-shaped / not doc-confident, not curated). Voice ids are
 *   `model:voice` (system presets alex/benjamin/charles/david (M),
 *   anna/bella/claire/diana (F)) — alloy maps to the CosyVoice2 anna;
 *   response_format mp3|opus|wav|pcm; speed 0.25–4. sample_rate/gain/
 *   references have no gateway knob and are never sent.
 * - sambanova: RETIRED 2026-11-04 (M4 sweep) — Whisper-Large-v3, its only
 *   ASR id, left the public /models catalog, so the preset claims no audio
 *   surface (entry deleted from the table below). Historical dialect for
 *   the record: ASR-only on {base}/audio/transcriptions, CamelCase id,
 *   response_format json|text only, temperature rejected.
 */
export interface OpenAICompatibleAudioDialect {
  /** Audio-route base override when the host splits chat/audio planes (deepinfra). */
  audioBaseUrl?: string;
  /** Present = the host documents a TTS lane; absent = honest 400 (no passthrough — the absence is doc-verified). */
  tts?: OpenAICompatibleAudioTtsDialect;
  /** Present = the host documents an ASR lane; absent = honest 400. */
  asr?: OpenAICompatibleAudioAsrDialect;
}

export const OPENAI_COMPATIBLE_AUDIO_DIALECTS: Record<string, OpenAICompatibleAudioDialect> = {
  groq: {
    tts: {
      voice: { kind: 'map-alloy', alloyVoice: 'troy' },
      responseFormat: ['wav'],
      speed: 'reject',
      inputMaxLength: 200
    },
    asr: {
      responseFormat: ['json', 'verbose_json', 'text'],
      temperature: 'forward'
    }
  },
  deepinfra: {
    audioBaseUrl: 'https://api.deepinfra.com/v1',
    tts: {
      voice: { kind: 'drop-alloy' },
      responseFormat: ['mp3', 'opus', 'flac', 'wav', 'pcm'],
      speed: { min: 0.25, max: 4 }
    },
    asr: {
      responseFormat: ['json', 'verbose_json', 'text', 'srt', 'vtt'],
      temperature: 'forward'
    }
  },
  siliconflow: {
    tts: {
      voice: { kind: 'map-alloy', alloyVoice: 'FunAudioLLM/CosyVoice2-0.5B:anna' },
      responseFormat: ['mp3', 'opus', 'wav', 'pcm'],
      speed: { min: 0.25, max: 4 }
    }
  }
  // sambanova: RETIRED 2026-11-04 (M4 sweep) — its only ASR id
  // Whisper-Large-v3 left the public catalog, so the preset claims no audio
  // surface anymore (openAICompatibleEndpointSupportsTranscription → false).
  // Historical dialect for the record: ASR-only on {base}/audio/
  // transcriptions, CamelCase id, response_format json|text only,
  // temperature rejected.
};

/**
 * Catalog/UI signal: does this endpoint claim the audio surfaces? Custom
 * hosts (presetId undefined) claim both — the passthrough serves any host
 * implementing the routes; known presets claim exactly the halves their
 * dialect table entry documents (never for audio-less hosts — the
 * image-edit capability precedent).
 */
export function openAICompatibleEndpointSupportsSpeech(presetId: string | undefined): boolean {
  return presetId === undefined || Boolean(OPENAI_COMPATIBLE_AUDIO_DIALECTS[presetId]?.tts);
}

export function openAICompatibleEndpointSupportsTranscription(presetId: string | undefined): boolean {
  return presetId === undefined || Boolean(OPENAI_COMPATIBLE_AUDIO_DIALECTS[presetId]?.asr);
}

/**
 * Chat-audio-input dialects (audio roadmap Part C C-3, hermetic 2026-10-28 —
 * the keyless-posture round; both entries are doc/id-verified, never live):
 *
 * - deepinfra: hosts the Voxtral chat pair (public-/models id-verified with
 *   in-catalog per-second audio pricing); vLLM-style serving → the verbatim
 *   OpenAI `input_audio` shape (⚠ presumed — pin live if a key ever lands).
 * - siliconflow: the restored docs name `audio_url` content parts for the
 *   Qwen3-Omni series → the audio_url re-type dialect (⚠ the data-URL shape
 *   is docs-unpinned — same wire family as nim's live-pinned lane).
 *
 * Custom/self-hosted hosts (presetId undefined) claim the verbatim
 * `input_audio` passthrough — any host implementing OpenAI chat completions
 * with audio speaks that shape natively (the speech/TTS passthrough posture).
 */
export type OpenAICompatibleChatAudioDialect = 'input-audio' | 'audio-url';

const OPENAI_COMPATIBLE_CHAT_AUDIO_DIALECTS: Record<string, OpenAICompatibleChatAudioDialect> = {
  deepinfra: 'input-audio',
  siliconflow: 'audio-url'
};

export function openAICompatibleChatAudioDialect(
  presetId: string | undefined
): OpenAICompatibleChatAudioDialect | undefined {
  return presetId === undefined ? 'input-audio' : OPENAI_COMPATIBLE_CHAT_AUDIO_DIALECTS[presetId];
}

/** Catalog/UI signal: does this endpoint accept audio chat content parts? */
export function openAICompatibleEndpointSupportsAudioInput(presetId: string | undefined): boolean {
  return openAICompatibleChatAudioDialect(presetId) !== undefined;
}

type FetchLike = typeof fetch;

export interface OpenAICompatibleProviderOptions {
  /** Provider id this instance answers as (bare or openai-compatible:<name>). */
  id?: string;
  /** Endpoint base URL, e.g. https://api.groq.com/openai/v1 — required. */
  baseUrl: string;
  /** Env var named in the credential-missing error (default OPENAI_COMPATIBLE_API_KEY). */
  keyEnv?: string;
  fetch?: FetchLike;
  now?: () => number;
  /** Send stream_options.include_usage (default true; disable for hosts that reject it). */
  streamUsage?: boolean;
  /** Preset id the endpoint resolved to (together/siliconflow/novita/...) — keys the image dialect table; absent (custom hosts) → the OpenAI passthrough dialect. */
  presetId?: string;
}

export class OpenAICompatibleProvider implements ProviderAdapter {
  readonly id: string;
  readonly supportsTools = true;
  // Chat-audio-input dialect (Part C C-3): preset-gated — deepinfra (verbatim
  // input_audio) + siliconflow (audio_url re-type) + custom-host passthrough;
  // audio-less presets stay false so the aggregator's PC-4 gate honest-400s
  // audio parts instead of forwarding them into a silent drop.
  readonly supportsAudioInput: boolean;
  private readonly baseUrl: string;
  private readonly keyEnv: string;
  private readonly streamUsage: boolean;
  private readonly presetId: string | undefined;
  private readonly chatAudioDialect: OpenAICompatibleChatAudioDialect | undefined;
  private readonly fetchFn: FetchLike;
  private readonly now: () => number;

  constructor(options: OpenAICompatibleProviderOptions) {
    const baseUrl = options.baseUrl?.trim();
    if (!baseUrl) {
      throw new Error('OpenAICompatibleProvider requires a baseUrl (OPENAI_COMPATIBLE_BASE_URL or a config-file entry).');
    }
    this.id = options.id ?? OPENAI_COMPATIBLE_PROVIDER_ID;
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.keyEnv = options.keyEnv ?? OPENAI_COMPATIBLE_KEY_ENV;
    this.streamUsage = options.streamUsage ?? true;
    this.presetId = options.presetId;
    this.chatAudioDialect = openAICompatibleChatAudioDialect(this.presetId);
    this.fetchFn = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
    this.supportsAudioInput = this.chatAudioDialect !== undefined;
  }

  async chatCompletion(request: ProviderChatCompletionRequest): Promise<ProviderTextResult> {
    const credential = assertOpenAICompatibleCredential(request.credential, this.id, this.keyEnv);
    const response = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: createOpenAICompatibleHeaders(credential),
      body: JSON.stringify(
        createOpenAICompatibleChatBody(request, false, this.streamUsage, this.chatAudioDialect)
      )
    });

    if (!response.ok) {
      // Error envelopes are host-specific (groq's error object, chutes'
      // FastAPI detail, siliconflow's code envelope, fireworks' request_id
      // wrapper — all live-probed 2026-10-06), so the body surfaces verbatim.
      throw new Error(
        `OpenAI-compatible request failed [${this.id}] (${response.status}): ${await response.text()}`
      );
    }

    const data = (await response.json()) as {
      id?: string;
      model?: string;
      choices?: Array<{
        message?: { content?: string; tool_calls?: unknown };
        finish_reason?: string | null;
      }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };

    return {
      id: data.id ?? `chatcmpl_${crypto.randomUUID()}`,
      model: data.model ?? request.providerModel,
      content: data.choices?.[0]?.message?.content ?? '',
      usage: {
        inputTokens: data.usage?.prompt_tokens,
        outputTokens: data.usage?.completion_tokens
      },
      // Not probed this round — treated as documented OpenAI-style
      // (tools / tool_choice / delta.tool_calls / finish_reason:'tool_calls').
      // The shared helper tolerates the known vendor quirks and returns
      // undefined when the array is absent/incomplete.
      toolCalls: toProviderToolCalls(data.choices?.[0]?.message?.tool_calls),
      finishReason: normalizeChatFinishReason(data.choices?.[0]?.finish_reason)
    };
  }

  async *streamChatCompletion(
    request: ProviderChatCompletionRequest
  ): AsyncIterable<ProviderStreamEvent> {
    const credential = assertOpenAICompatibleCredential(request.credential, this.id, this.keyEnv);
    const response = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: createOpenAICompatibleHeaders(credential),
      body: JSON.stringify(
        createOpenAICompatibleChatBody(request, true, this.streamUsage, this.chatAudioDialect)
      )
    });

    const contentType = response.headers.get('content-type') ?? '';

    if (!response.ok) {
      throw new Error(
        `OpenAI-compatible request failed [${this.id}] (${response.status}): ${await response.text()}`
      );
    }

    if (!contentType.includes('text/event-stream')) {
      // Some self-hosted surfaces answer errors as a 200 JSON body.
      throw new Error(
        `OpenAI-compatible stream failed [${this.id}] (${response.status}): ${await response.text()}`
      );
    }

    yield* parseOpenAiChatSse(response, request.providerModel, { now: this.now });
  }

  async listModels(request: ProviderModelListRequest): Promise<string[]> {
    if (!request.credential) {
      return [];
    }

    const response = await this.fetchFn(`${this.baseUrl}/models`, {
      headers: createOpenAICompatibleHeaders(request.credential)
    });

    if (!response.ok) {
      throw new Error(
        `OpenAI-compatible model list failed [${this.id}] (${response.status}): ${await response.text()}`
      );
    }

    const data = (await response.json()) as { data?: Array<{ id?: unknown }> };
    return (data.data ?? [])
      .map((model) => model.id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
  }

  /**
   * Image generation over the OpenAI-compatible `/images/generations` lane —
   * ONE method, per-preset dialects (doc-verified 2026-10-10, roadmap spec
   * #6; see the dialect table above for the per-host constants):
   *
   * - together / siliconflow / novita: the dialect table translates
   *   size/n/steps/response_format into each host's own documented params —
   *   including novita's split image-plane base URL and siliconflow's
   *   non-OpenAI `{images:[{url}]}` envelope, which is mapped onto the
   *   gateway's OpenAI-shaped `data[]`.
   * - custom/self-hosted endpoints (no presetId): the passthrough dialect
   *   forwards size/n/response_format verbatim, uncapped; a host without the
   *   route answers its own 404/error, surfaced verbatim (the chat-surface
   *   precedent) — honest, no gateway-invented fallback.
   *
   * `quality` is rejected everywhere (no OpenAI-compatible image host
   * exposes a quality knob). A client asking b64_json (the gateway default)
   * gets upstream urls DOWNLOADED inline — with an explicit User-Agent,
   * which together's CDN requires (node fetch sends none) — so every
   * dialect can answer the OpenAI shape. Every upstream error keeps the
   * endpoint id + verbatim body.
   */
  async imageGeneration(request: ProviderImageGenerationRequest): Promise<OpenAIImagesResponse> {
    const credential = assertOpenAICompatibleCredential(request.credential, this.id, this.keyEnv);
    const dialect = this.presetId
      ? (OPENAI_COMPATIBLE_IMAGE_DIALECTS[this.presetId] ?? OPENAI_COMPATIBLE_IMAGE_PASSTHROUGH_DIALECT)
      : OPENAI_COMPATIBLE_IMAGE_PASSTHROUGH_DIALECT;

    // Edit-only guard (E5): a model whose edit dialect marks the image field
    // REQUIRED has no text-to-image lane — siliconflow's Kontext-dev schema
    // is `image`-mandatory, so a generation POST would 400 upstream.
    const editDialect = this.presetId ? OPENAI_COMPATIBLE_IMAGE_EDIT_DIALECTS[this.presetId] : undefined;
    if (editDialect?.models[request.providerModel]?.editOnly) {
      throw new InvalidRequestError(
        `"${request.providerModel}" is an edit-only image lane on [${this.id}] — the upstream schema REQUIRES the ` +
          'reference image, so text-to-image generation is not supported; call /v1/images/edits with an "image" ' +
          'reference — see docs/OPENAI-COMPATIBLE-GUIDE.md#image-editing.'
      );
    }

    if (request.quality !== undefined) {
      throw new InvalidRequestError(
        `OpenAI-compatible image generation [${this.id}] does not support the "quality" parameter — ` +
          'OpenAI-compatible image hosts expose no quality knob (dialects translate size, n and ' +
          'steps instead) — see docs/OPENAI-COMPATIBLE-GUIDE.md#image-generation.'
      );
    }

    const count = request.n ?? 1;
    if (dialect.n !== 'forward') {
      const cap = dialect.nMax;
      const serving =
        dialect.n === 'native'
          ? 'n is forwarded as the native `n` parameter'
          : dialect.n === 'batch-size'
            ? 'n maps to `batch_size`'
            : 'n is served by sequential calls';
      if (cap === undefined || !Number.isInteger(count) || count < 1 || count > cap) {
        throw new InvalidRequestError(
          `Invalid n ${request.n} for OpenAI-compatible image generation [${this.id}] — ` +
            `${serving}, capped at ${cap} — see docs/OPENAI-COMPATIBLE-GUIDE.md#image-generation.`
        );
      }
    }

    const sizeKeys = this.translateOpenAICompatibleImageSize(dialect, request.size);

    // Steps are per-model provider constants (never client-set): only ids the
    // dialect table pins send a steps param, keyed by the host's own name.
    const steps = dialect.steps?.[request.providerModel];
    // b64_json is the gateway default; 'together' dialects map it to THEIR
    // enum value "base64" (b64_json is not a together spelling).
    const wantsB64 = (request.responseFormat ?? 'b64_json') === 'b64_json';

    let responseFormatKeys: Record<string, unknown>;
    if (dialect.responseFormat === 'openai') {
      responseFormatKeys = { response_format: request.responseFormat ?? 'b64_json' };
    } else if (dialect.responseFormat === 'together') {
      responseFormatKeys = { response_format: wantsB64 ? 'base64' : 'url' };
    } else {
      // 'never' — siliconflow documents no response_format param; the
      // upstream is URL-only and the gateway downloads for b64 clients.
      responseFormatKeys = {};
    }

    // n per dialect: native `n` (together), `batch_size` (siliconflow), or
    // verbatim ONLY when the client set it (passthrough — the host governs
    // its own caps). 'loop' (novita, one image per call) never carries n.
    let nKeys: Record<string, unknown>;
    if (dialect.n === 'native') {
      nKeys = { n: count };
    } else if (dialect.n === 'batch-size') {
      nKeys = { batch_size: count };
    } else if (dialect.n === 'forward') {
      nKeys = request.n !== undefined ? { n: request.n } : {};
    } else {
      nKeys = {};
    }

    const body: Record<string, unknown> = {
      model: request.providerModel,
      prompt: request.prompt,
      ...sizeKeys,
      ...(steps !== undefined && dialect.stepsParam ? { [dialect.stepsParam]: steps } : {}),
      ...nKeys,
      ...responseFormatKeys,
      ...(dialect.outputFormat && request.outputFormat ? { output_format: request.outputFormat } : {})
    };

    const imageBase = dialect.imageBaseUrl ?? this.baseUrl;
    const images: OpenAIImageData[] = [];
    let lastError: Error | undefined;
    let created: number | undefined;

    // 'loop' dialects serve n by SEQUENTIAL single-image calls (nim
    // precedent: keep successes in order, never pad; a per-call failure
    // records lastError and the loop continues). Every other dialect carries
    // n upstream in ONE call.
    const calls = dialect.n === 'loop' ? count : 1;
    for (let i = 0; i < calls; i++) {
      try {
        const result = await this.requestOpenAICompatibleImages(credential, imageBase, body);
        images.push(...result.items);
        created = result.created;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
      }
    }

    // Partial-result precedent: keep earlier successes, never pad; nothing
    // succeeded → surface the LAST recorded error (single-call dialects
    // rethrow the original error verbatim).
    if (images.length === 0 && lastError) {
      throw lastError;
    }

    // URL normalization across ALL collected items: a client asking b64_json
    // gets upstream urls DOWNLOADED inline — with an explicit User-Agent,
    // REQUIRED for together's CDN (blank UA → 403; node fetch sends none)
    // and harmless elsewhere; siliconflow urls expire ~1h and novita's 24h,
    // so inline bytes are the durable answer. The reverse (client asked url,
    // upstream shipped b64) keeps b64 — no URL can be invented.
    if (wantsB64) {
      await this.downloadImagesInline(images, 'generation');
    }

    // Upstream `created` epoch when the host ships one (novita does,
    // together doesn't document it) — synthesized locally otherwise.
    return {
      created: created ?? Math.floor(this.now() / 1000),
      data: images
    };
  }

  /**
   * Reference-image editing on the SAME `POST {base}/images/generations`
   * endpoint as generation (edit-campaign E5 — doc/spec-pinned 2026-10-13;
   * see OPENAI_COMPATIBLE_IMAGE_EDIT_DIALECTS for the host facts). There is
   * NO `/v1/images/edits` route on any covered host: edits ride the
   * generation lane with a per-host image-input field (`image` /
   * `input_image` on siliconflow, `image_url` on together). Exactly ONE
   * reference is accepted — hosted Kontext is single-image in-context
   * editing, the prompt transforms the one reference. siliconflow's
   * upload_image schema takes base64 data-URLs ONLY (bare b64 is sniffed +
   * wrapped, http(s) 400s honestly — no URL form documented) while
   * together's documented `image_url` form passes http(s) URLs verbatim;
   * together's bare-b64 data-URL wrap follows the grok precedent and is
   * LIVE-PENDING — base64 image_url support is not documented by together
   * and is verified at the preset-key round. quality/mask 400 everywhere
   * (no host documents either knob). size follows the dialect: 'reject'
   * (siliconflow — the edit schema has no size field, edits match the
   * reference's dimensions) 400s any size; 'width-height' (together)
   * parses "WxH" into width + height ints, and an omitted size omits the
   * keys (the edit default matches the reference, unlike generation's
   * explicit 1024×1024). n is sequential single-image calls ('loop',
   * siliconflow — no batch param on the edit schema) or native (together,
   * 1–4). The body carries ONLY what the curated edit schemas document —
   * NO steps, NO output_format, NO seed. Custom/self-hosted endpoints
   * (no presetId) have NO edit lane — the edit body is per-host dialect,
   * not an OpenAI standard — an honest 400, no passthrough.
   */
  async imageEdit(request: ProviderImageEditRequest): Promise<OpenAIImagesResponse> {
    const credential = assertOpenAICompatibleCredential(request.credential, this.id, this.keyEnv);

    const editDialect = this.presetId ? OPENAI_COMPATIBLE_IMAGE_EDIT_DIALECTS[this.presetId] : undefined;
    const modelDialect = editDialect?.models[request.providerModel];
    if (!editDialect || !modelDialect) {
      throw new InvalidRequestError(
        `OpenAI-compatible image editing [${this.id}] has no edit lane for model "${request.providerModel}" ` +
          'on this endpoint — edit lanes are per-preset doc-verified dialects (siliconflow: the ' +
          'FLUX.1-Kontext family + Qwen-Image-Edit; together: FLUX.1-kontext pro/max); custom/self-hosted ' +
          'endpoints have none — see docs/OPENAI-COMPATIBLE-GUIDE.md#image-editing.'
      );
    }

    if (request.quality !== undefined) {
      throw new InvalidRequestError(
        `OpenAI-compatible image editing [${this.id}] does not support the "quality" parameter — ` +
          'OpenAI-compatible image hosts expose no quality knob (the edit dialects translate the reference ' +
          'image, size and n only) — see docs/OPENAI-COMPATIBLE-GUIDE.md#image-editing.'
      );
    }

    if (request.mask !== undefined) {
      throw new InvalidRequestError(
        `OpenAI-compatible image editing [${this.id}] does not support the "mask" parameter — no ` +
          'OpenAI-compatible image host documents region masks; hosted Kontext editing is prompt-driven ' +
          'over the single reference image — see docs/OPENAI-COMPATIBLE-GUIDE.md#image-editing.'
      );
    }

    const references = typeof request.image === 'string' ? [request.image] : request.image;
    if (references.length === 0) {
      throw new InvalidRequestError(
        `OpenAI-compatible image editing [${this.id}] needs exactly one reference image — "image" was empty. ` +
          `Pass base64 image data, a "data:" URL, or an https URL where the host's dialect documents one — ` +
          'see docs/OPENAI-COMPATIBLE-GUIDE.md#image-editing.'
      );
    }
    if (references.length > 1) {
      throw new InvalidRequestError(
        `Too many image references for OpenAI-compatible image editing [${this.id}] — ` +
          `${references.length} provided, at most 1 accepted: the hosted Kontext family is single-image ` +
          'in-context editing (the prompt transforms the one reference) — see ' +
          'docs/OPENAI-COMPATIBLE-GUIDE.md#image-editing.'
      );
    }
    const reference = normalizeOpenAICompatibleEditReference(
      references[0],
      0,
      modelDialect.input,
      this.id
    );

    // Size policy per dialect (malformed 'width-height' sizes keep the shared
    // parser's existing message verbatim — it is pinned as-is).
    let sizeKeys: Record<string, unknown> = {};
    if (editDialect.size === 'reject') {
      if (request.size !== undefined) {
        throw new InvalidRequestError(
          `OpenAI-compatible image editing [${this.id}] does not support the "size" parameter — the upstream ` +
            "edit schema has no size knob: edits match the reference image's dimensions (Kontext in-context " +
            'editing). Omit "size" — see docs/OPENAI-COMPATIBLE-GUIDE.md#image-editing.'
        );
      }
    } else if (request.size !== undefined) {
      const { width, height } = parseOpenAICompatibleImageSize(
        request.size,
        '"WxH" — two integer pixel dimensions, e.g. "1024x1024"'
      );
      sizeKeys = { width, height };
    }

    const count = request.n ?? 1;
    const cap = editDialect.nMax;
    if (cap === undefined || !Number.isInteger(count) || count < 1 || count > cap) {
      const serving =
        editDialect.n === 'native'
          ? 'n is forwarded as the native n parameter'
          : 'n is served by sequential calls';
      throw new InvalidRequestError(
        `Invalid n ${request.n} for OpenAI-compatible image editing [${this.id}] — ` +
          `${serving}, capped at ${editDialect.nMax} — see docs/OPENAI-COMPATIBLE-GUIDE.md#image-editing.`
      );
    }

    // b64_json is the gateway default; the together dialect maps it to THEIR
    // enum value "base64" (b64_json is not a together spelling).
    const wantsB64 = (request.responseFormat ?? 'b64_json') === 'b64_json';

    const body: Record<string, unknown> = {
      model: request.providerModel,
      prompt: request.prompt,
      [modelDialect.imageParam]: reference,
      ...sizeKeys,
      ...(editDialect.n === 'native' ? { n: count } : {}),
      ...(editDialect.responseFormat === 'together'
        ? { response_format: wantsB64 ? 'base64' : 'url' }
        : {})
    };

    const images: OpenAIImageData[] = [];
    let lastError: Error | undefined;
    let created: number | undefined;

    // 'loop' dialects serve n by SEQUENTIAL single-image calls (nim
    // precedent: keep successes in order, never pad; a per-call failure
    // records lastError and the loop continues). 'native' dialects carry n
    // upstream in ONE call.
    const calls = editDialect.n === 'loop' ? count : 1;
    for (let i = 0; i < calls; i++) {
      try {
        const result = await this.requestOpenAICompatibleImages(credential, this.baseUrl, body, 'editing');
        images.push(...result.items);
        created = result.created;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
      }
    }

    // Partial-result precedent: keep earlier successes, never pad; nothing
    // succeeded → surface the LAST recorded error (single-call dialects
    // rethrow the original error verbatim).
    if (images.length === 0 && lastError) {
      throw lastError;
    }

    // b64 clients get upstream urls downloaded inline (the shared helper —
    // siliconflow urls expire ~1h, together's CDN requires a User-Agent).
    if (wantsB64) {
      await this.downloadImagesInline(images, 'editing');
    }

    // Upstream `created` epoch when the host ships one — synthesized locally
    // otherwise (neither edit lane documents one).
    return {
      created: created ?? Math.floor(this.now() / 1000),
      data: images
    };
  }

  /**
   * TTS (audio Phase 3, roadmap spec #10) over the OpenAI-shaped
   * `POST {base}/audio/speech` lane — the image passthrough replays:
   *
   * - groq / deepinfra / siliconflow: the dialect table translates the
   *   always-injected gateway voice + validates response_format/speed/
   *   input-length against what the host documents (honest 400s, no
   *   clamping — the gemini wav-only posture); deepinfra's audio plane
   *   rides its own base override.
   * - sambanova (dialect entry, no tts): honest 400 — the host documents
   *   no TTS endpoint.
   * - presets with NO table entry (together/cerebras/…) and custom/
   *   self-hosted endpoints: passthrough — every param forwards verbatim
   *   and a host without the route answers its own error verbatim (the
   *   image-lane rule).
   *
   * Response currency is raw audio bytes + the upstream content-type
   * (audio-roadmap decision #4).
   */
  async speechGeneration(request: ProviderSpeechRequest): Promise<ProviderSpeechResult> {
    const credential = assertOpenAICompatibleCredential(request.credential, this.id, this.keyEnv);
    const dialect =
      this.presetId !== undefined ? OPENAI_COMPATIBLE_AUDIO_DIALECTS[this.presetId] : undefined;
    const tts = dialect?.tts;

    if (dialect && !tts) {
      throw new InvalidRequestError(
        `OpenAI-compatible speech generation [${this.id}] has no TTS lane — this endpoint's dialect ` +
          "covers transcription only (an ASR-only preset — the sambanova precedent, retired 2026-11-04) — see docs/OPENAI-COMPATIBLE-GUIDE.md#audio-tts--asr."
      );
    }

    let body: Record<string, unknown>;
    if (tts) {
      // The aggregator injects its mp3 default before dispatch; a direct
      // provider call without a format gets the same default.
      const format = request.responseFormat ?? 'mp3';
      if (!tts.responseFormat.includes(format)) {
        throw new InvalidRequestError(
          `Invalid response_format "${format}" for OpenAI-compatible speech [${this.id}] — ` +
            `the host documents exactly ${tts.responseFormat.join(' | ')} and the gateway does not transcode ` +
            '(note the route default is mp3 — request the host format explicitly) — see ' +
            'docs/OPENAI-COMPATIBLE-GUIDE.md#audio-tts--asr.'
        );
      }

      if (
        tts.inputMaxLength !== undefined &&
        [...request.input].length > tts.inputMaxLength
      ) {
        throw new InvalidRequestError(
          `OpenAI-compatible speech input too long [${this.id}] — ${[...request.input].length} chars, the host caps ` +
            `${tts.inputMaxLength} (split the text across requests) — see docs/OPENAI-COMPATIBLE-GUIDE.md#audio-tts--asr.`
        );
      }

      if (request.instructions !== undefined) {
        throw new InvalidRequestError(
          `OpenAI-compatible speech [${this.id}] does not support the "instructions" parameter — no audio-capable ` +
            'preset documents a delivery-steering knob (steer delivery inside the text itself where the host ' +
            'supports it, e.g. groq orpheus bracketed tags) — see docs/OPENAI-COMPATIBLE-GUIDE.md#audio-tts--asr.'
        );
      }

      if (request.speed !== undefined) {
        if (tts.speed === 'reject') {
          throw new InvalidRequestError(
            `OpenAI-compatible speech [${this.id}] does not support the "speed" parameter — the host documents ` +
              'no speed knob on the TTS lane — see docs/OPENAI-COMPATIBLE-GUIDE.md#audio-tts--asr.'
          );
        }
        if (request.speed < tts.speed.min || request.speed > tts.speed.max) {
          throw new InvalidRequestError(
            `Invalid speed ${request.speed} for OpenAI-compatible speech [${this.id}] — the host accepts ` +
              `${tts.speed.min}–${tts.speed.max} (no clamping; re-request within the range) — see ` +
              'docs/OPENAI-COMPATIBLE-GUIDE.md#audio-tts--asr.'
          );
        }
      }

      // The aggregator ALWAYS injects a voice (default 'alloy' — an openai
      // voice no compatible host shares): map exactly that constant to the
      // host's own default (grok eve / gemini Kore precedent), or omit it on
      // hosts whose schema documents voice as optional. Any other voice
      // passes through and an unknown id 400s upstream.
      let voice: string | undefined = request.voice;
      if (voice === 'alloy') {
        voice = tts.voice.kind === 'map-alloy' ? tts.voice.alloyVoice : undefined;
      }

      body = {
        model: request.providerModel,
        input: request.input,
        ...(voice !== undefined ? { voice } : {}),
        response_format: format,
        ...(request.speed !== undefined ? { speed: request.speed } : {})
      };
    } else {
      // Passthrough — the host governs its own params.
      body = {
        model: request.providerModel,
        input: request.input,
        voice: request.voice,
        response_format: request.responseFormat ?? 'mp3',
        ...(request.speed !== undefined ? { speed: request.speed } : {}),
        ...(request.instructions !== undefined ? { instructions: request.instructions } : {})
      };
    }

    const audioBase = dialect?.audioBaseUrl ?? this.baseUrl;
    const response = await this.fetchFn(`${audioBase}/audio/speech`, {
      method: 'POST',
      headers: createOpenAICompatibleHeaders(credential),
      body: JSON.stringify(body)
    });

    if (!response.ok) {
      // Error envelopes are host-specific, so the body surfaces verbatim.
      throw new Error(
        `OpenAI-compatible speech failed [${this.id}] (${response.status}): ${await response.text()}`
      );
    }

    return {
      audio: new Uint8Array(await response.arrayBuffer()),
      contentType: response.headers.get('content-type') ?? 'audio/mpeg'
    };
  }

  /**
   * ASR (audio Phase 3, roadmap spec #10) over the OpenAI-shaped multipart
   * `POST {base}/audio/transcriptions` lane — the openai provider's
   * multipart re-wrap with the per-preset dialect's response_format /
   * temperature validation (groq whisper pair, deepinfra whisper pair;
   * siliconflow's dialect covers TTS only → honest 400; sambanova's entry
   * retired 2026-11-04 — Whisper-Large-V3 left its catalog). Presets with
   * no table entry and custom hosts get the raw passthrough — a host
   * without the route answers its own error verbatim.
   * `json`/`verbose_json` answer JSON (`{text}` minimum, envelope kept);
   * `text`/`srt`/`vtt` answer plain text wrapped as `{text}` (decision #4).
   */
  async speechTranscription(request: ProviderTranscriptionRequest): Promise<OpenAITranscriptionResponse> {
    const credential = assertOpenAICompatibleCredential(request.credential, this.id, this.keyEnv);
    const dialect =
      this.presetId !== undefined ? OPENAI_COMPATIBLE_AUDIO_DIALECTS[this.presetId] : undefined;
    const asr = dialect?.asr;

    if (dialect && !asr) {
      throw new InvalidRequestError(
        `OpenAI-compatible transcription [${this.id}] has no ASR lane — this endpoint's dialect covers ` +
          'speech generation only (SiliconFlow: CosyVoice2 TTS) — see docs/OPENAI-COMPATIBLE-GUIDE.md#audio-tts--asr.'
      );
    }

    if (asr && !asr.responseFormat.includes(request.responseFormat ?? 'json')) {
      throw new InvalidRequestError(
        `Invalid response_format "${request.responseFormat}" for OpenAI-compatible transcription [${this.id}] — ` +
          `the host documents exactly ${asr.responseFormat.join(' | ')} (requesting the others would answer a ` +
          'wrong-shaped body) — see docs/OPENAI-COMPATIBLE-GUIDE.md#audio-tts--asr.'
      );
    }

    if (request.temperature !== undefined && asr?.temperature === 'reject') {
      throw new InvalidRequestError(
        `OpenAI-compatible transcription [${this.id}] does not support the "temperature" parameter — the host ` +
          'documents no sampling knob on the ASR lane — see docs/OPENAI-COMPATIBLE-GUIDE.md#audio-tts--asr.'
      );
    }

    const form = new FormData();
    form.append('model', request.providerModel);
    // Copy-wrapped so the Blob part is Uint8Array<ArrayBuffer> (the hub
    // type's buffer is ArrayBufferLike, which Blob rejects).
    form.append(
      'file',
      new Blob([new Uint8Array(request.file.data)], {
        type: request.file.contentType ?? 'application/octet-stream'
      }),
      request.file.filename ?? 'audio'
    );
    if (request.language !== undefined) {
      form.append('language', request.language);
    }
    if (request.prompt !== undefined) {
      form.append('prompt', request.prompt);
    }
    form.append('response_format', request.responseFormat ?? 'json');
    if (request.temperature !== undefined) {
      form.append('temperature', String(request.temperature));
    }

    const audioBase = dialect?.audioBaseUrl ?? this.baseUrl;
    const response = await this.fetchFn(`${audioBase}/audio/transcriptions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${credential.value}` },
      body: form
    });

    if (!response.ok) {
      throw new Error(
        `OpenAI-compatible transcription failed [${this.id}] (${response.status}): ${await response.text()}`
      );
    }

    const format = request.responseFormat ?? 'json';
    if (format === 'text' || format === 'srt' || format === 'vtt') {
      return { text: await response.text() };
    }

    const text = await response.text();
    let data: OpenAITranscriptionResponse;
    try {
      data = JSON.parse(text) as OpenAITranscriptionResponse;
    } catch {
      throw new Error(
        `OpenAI-compatible transcription returned a non-JSON body [${this.id}]: ${text.slice(0, 200)}`
      );
    }
    if (typeof data.text !== 'string') {
      throw new Error(
        `OpenAI-compatible transcription returned no text [${this.id}]: ${text.slice(0, 200)}`
      );
    }
    return data;
  }

  /** Per-dialect `size` translation into upstream body keys (see the dialect table). */
  private translateOpenAICompatibleImageSize(
    dialect: OpenAICompatibleImageDialect,
    requestSize: string | undefined
  ): Record<string, unknown> {
    if (dialect.size.kind === 'width-height') {
      // together: width/height ints; omitted → their documented 1024×1024
      // default, sent explicit.
      const { width, height } = requestSize
        ? parseOpenAICompatibleImageSize(requestSize, '"WxH" — two integer pixel dimensions, e.g. "1024x1024"')
        : { width: 1024, height: 1024 };
      return { width, height };
    }

    if (dialect.size.kind === 'image-size-preset') {
      // siliconflow: image_size is REQUIRED upstream — an omitted gateway
      // size sends their own 1024x1024 default explicitly; anything else
      // snaps to the nearest documented preset.
      const size = requestSize
        ? snapOpenAICompatibleImageSize(
            parseOpenAICompatibleImageSize(
              requestSize,
              `"WxH" — it snaps to the nearest of: ${dialect.size.presets.join(', ')}`
            ),
            dialect.size.presets
          )
        : '1024x1024';
      return { image_size: size };
    }

    // openai-size: any non-empty string passes verbatim ('auto' included);
    // an omitted size leaves the key absent (the host's default applies).
    if (requestSize !== undefined && requestSize.trim().length === 0) {
      throw new InvalidRequestError(
        `Invalid size "${requestSize}" for OpenAI-compatible image generation [${this.id}] — ` +
          'size must be a non-empty string (e.g. "1024x1024" or "auto") — see ' +
          'docs/OPENAI-COMPATIBLE-GUIDE.md#image-generation.'
      );
    }
    return requestSize !== undefined ? { size: requestSize } : {};
  }

  /**
   * ONE POST to `{imageBase}/images/generations`, response mapped onto the
   * OpenAI `data[]` shape — shared by generation AND editing (E5: the edit
   * lanes ride the same endpoint; `operation` discriminates their error
   * strings, defaulting to 'generation'). Errors throw (the 'loop' caller
   * records them as per-call lastErrors); bodies surface verbatim with the
   * endpoint id — exactly the chat-surface precedent.
   */
  private async requestOpenAICompatibleImages(
    credential: ProviderCredential,
    imageBase: string,
    body: Record<string, unknown>,
    operation: 'generation' | 'editing' = 'generation'
  ): Promise<{ items: OpenAIImageData[]; created: number | undefined }> {
    let response: Response;
    try {
      response = await this.fetchFn(`${imageBase}/images/generations`, {
        method: 'POST',
        headers: createOpenAICompatibleHeaders(credential),
        body: JSON.stringify(body)
      });
    } catch (error) {
      // Node's undici surfaces network failure as a bare "fetch failed" —
      // unwrap the cause (e.g. HeadersTimeoutError), the nim precedent.
      const cause = error instanceof Error && error.cause instanceof Error ? ` (${error.cause.message})` : '';
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        `OpenAI-compatible image ${operation} request failed [${this.id}]: ${detail}${cause}`
      );
    }

    if (!response.ok) {
      // Error envelopes are host-specific, so the body surfaces verbatim.
      throw new Error(
        `OpenAI-compatible image ${operation} failed [${this.id}] (${response.status}): ${await response.text()}`
      );
    }

    const text = await response.text();
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      throw new Error(
        `OpenAI-compatible image ${operation} returned a non-JSON body [${this.id}]: ${text.slice(0, 200)}`
      );
    }

    // OpenAI shape `data[]`, or siliconflow's own `images[]` envelope —
    // anything else is an honest "missing images" error.
    let rawItems: unknown[];
    if (Array.isArray(data.data)) {
      rawItems = data.data;
    } else if (Array.isArray(data.images)) {
      rawItems = data.images;
    } else {
      throw new Error(
        `OpenAI-compatible image ${operation} response missing images [${this.id}]: ${text.slice(0, 200)}`
      );
    }

    const items: OpenAIImageData[] = [];
    for (const raw of rawItems) {
      const item = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : undefined;
      const b64 = item?.b64_json;
      const url = item?.url;
      const aliasB64 = item?.image_base64;
      if (typeof b64 === 'string' && b64.length > 0) {
        items.push({ b64_json: b64 });
      } else if (typeof url === 'string' && url.length > 0) {
        items.push({ url });
      } else if (typeof aliasB64 === 'string' && aliasB64.length > 0) {
        // Tolerate the `image_base64` alias some hosts ship.
        items.push({ b64_json: aliasB64 });
      } else {
        throw new Error(
          `OpenAI-compatible image ${operation} item missing b64_json/url payload [${this.id}]: ${text.slice(0, 200)}`
        );
      }
    }

    return {
      items,
      created: typeof data.created === 'number' ? data.created : undefined
    };
  }

  /**
   * b64-client URL normalization shared by generation and editing: upstream
   * url items are DOWNLOADED inline — with an explicit User-Agent, REQUIRED
   * for together's CDN (blank UA → 403; node fetch sends none) and harmless
   * elsewhere; siliconflow urls expire ~1h, so inline bytes are the durable
   * answer. `operation` discriminates the download-failure error string.
   */
  private async downloadImagesInline(
    images: OpenAIImageData[],
    operation: 'generation' | 'editing'
  ): Promise<void> {
    for (const item of images) {
      if (!item.url) {
        continue;
      }
      const download = await this.fetchFn(item.url, {
        headers: { 'user-agent': 'miaw-token-gateway' }
      });
      if (!download.ok) {
        throw new Error(
          `OpenAI-compatible image ${operation} download failed [${this.id}] (${download.status}) for ${imageUrlTarget(item.url)}`
        );
      }
      item.b64_json = Buffer.from(await download.arrayBuffer()).toString('base64');
      delete item.url;
    }
  }
}

export function createOpenAICompatibleHeaders(
  credential: ProviderCredential
): Record<string, string> {
  return {
    authorization: `Bearer ${credential.value}`,
    'content-type': 'application/json'
  };
}

/** Gateway-managed body keys provider_options can never override. */
export const PROVIDER_OPTION_BLOCKLIST = [
  'model',
  'messages',
  'tools',
  'tool_choice',
  'stream',
  'max_tokens',
  'stream_options'
];

export function sanitizeProviderOptions(
  options: Record<string, unknown> | undefined
): Record<string, unknown> {
  if (!options) {
    return {};
  }
  const copy = { ...options };
  for (const key of PROVIDER_OPTION_BLOCKLIST) {
    delete copy[key];
  }
  return copy;
}

function createOpenAICompatibleChatBody(
  request: ProviderChatCompletionRequest,
  stream: boolean,
  streamUsage: boolean,
  chatAudioDialect: OpenAICompatibleChatAudioDialect | undefined
): Record<string, unknown> {
  return {
    // Per-request extension keys merge in first; the gateway-managed fields
    // below overwrite them, and the blocklist strips the protected core keys
    // outright — un-overridable by construction, twice over.
    ...sanitizeProviderOptions(request.providerOptions),
    model: request.providerModel,
    // Chat-audio-input dialect (Part C C-3): endpoints with a dialect entry
    // translate the hub's internal audio part to their wire shape
    // (input-audio verbatim / audio_url re-type); dialect-less endpoints only
    // ever see flattened strings (the aggregator's PC-4 gate + PC-2 flatten
    // run before dispatch), so messages ride untouched there.
    messages:
      chatAudioDialect === 'input-audio'
        ? chatMessagesToOpenAiAudioDialect(request.messages)
        : chatAudioDialect === 'audio-url'
          ? chatMessagesToAudioUrlDialect(request.messages)
          : request.messages,
    temperature: request.temperature,
    max_tokens: request.maxTokens,
    stream,
    // Assistant tool_calls / role:'tool' messages ride `messages` verbatim —
    // no message transformation. toolChoice 'none' means "do not call tools",
    // so both keys stay off (a tools array without a usable choice is noise).
    // Independent of streamUsage — tools land in BOTH of its branches.
    ...(request.tools && request.toolChoice !== 'none' ? { tools: request.tools } : {}),
    ...(request.toolChoice !== undefined && request.toolChoice !== 'none'
      ? { tool_choice: request.toolChoice }
      : {}),
    // Most hosts omit the usage chunk unless include_usage is requested;
    // hosts that reject the field disable it per-endpoint via streamUsage.
    ...(stream && streamUsage ? { stream_options: { include_usage: true } } : {})
  };
}

function assertOpenAICompatibleCredential(
  credential: ProviderCredential | undefined,
  providerId: string,
  keyEnv: string
): ProviderCredential {
  if (credential?.type === 'api-key' && credential.value) {
    return credential;
  }

  throw new ProviderCredentialMissingError(
    `OpenAI-compatible credentials are missing for ${providerId}. ` +
      `Set ${keyEnv} to the endpoint's API key (or paste one in the playground ` +
      'Connect drawer) before using this provider ' +
      '(see docs/OPENAI-COMPATIBLE-GUIDE.md).'
  );
}

/** Parses a gateway `size` of the form "WxH" (zero sides rejected, the nim precedent). */
function parseOpenAICompatibleImageSize(
  size: string,
  expected: string
): { width: number; height: number } {
  const match = /^(\d+)x(\d+)$/.exec(size.trim());
  if (!match || Number(match[1]) === 0 || Number(match[2]) === 0) {
    throw new InvalidRequestError(
      `Invalid size "${size}" for OpenAI-compatible image generation — expected ${expected} — ` +
        'see docs/OPENAI-COMPATIBLE-GUIDE.md#image-generation.'
    );
  }
  return { width: Number(match[1]), height: Number(match[2]) };
}

/**
 * Snaps parsed dimensions to the nearest size-preset string, minimizing
 * squared distance in (ln W, ln H) space — log space weighs aspect ratio
 * and absolute scale evenly, so 1024x1024 stays nearer 768x1024 than
 * 1024x576 is. Strict `<` keeps the EARLIER preset on exact ties
 * (deterministic).
 */
function snapOpenAICompatibleImageSize(
  size: { width: number; height: number },
  presets: readonly string[]
): string {
  let best = presets[0];
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const preset of presets) {
    const separator = preset.indexOf('x');
    const presetWidth = Number(preset.slice(0, separator));
    const presetHeight = Number(preset.slice(separator + 1));
    const distance =
      (Math.log(presetWidth) - Math.log(size.width)) ** 2 +
      (Math.log(presetHeight) - Math.log(size.height)) ** 2;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = preset;
    }
  }
  return best;
}

// Magic-byte sniffing from the raw base64 (grok/gemini edit precedent): the
// leading bytes of each format survive base64 as stable prefixes.
function sniffOpenAICompatibleImageMime(base64: string): string {
  if (base64.startsWith('/9j/')) {
    return 'image/jpeg';
  }
  if (base64.startsWith('R0lGO')) {
    return 'image/gif';
  }
  if (base64.startsWith('UklGR')) {
    return 'image/webp';
  }
  // PNG magic and everything unrecognized default to png.
  return 'image/png';
}

// Edit-reference normalization (grok/gemini edit precedent, E5): trim →
// blank 400 → data: URLs validated against `data:<mime>;base64,<payload>`
// (malformed 400; the trimmed form passes verbatim) → http(s) URLs pass
// verbatim on 'url-or-data' dialects (together image_url) and 400
// inline-only on 'data-url' dialects (siliconflow upload_image) → file:
// paths 400 → bare base64 wraps into a sniffed data: URL. 1-based index in
// the messages.
function normalizeOpenAICompatibleEditReference(
  reference: string,
  index: number,
  input: 'data-url' | 'url-or-data',
  providerId: string
): string {
  const trimmed = reference.trim();
  if (trimmed.length === 0) {
    throw new InvalidRequestError(
      `OpenAI-compatible image editing [${providerId}] reference ${index + 1} is empty — pass base64 image ` +
        `data, a "data:" URL, or an https URL per the host's dialect — see ` +
        'docs/OPENAI-COMPATIBLE-GUIDE.md#image-editing.'
    );
  }

  if (trimmed.startsWith('data:')) {
    const match = /^data:([^;,]+);base64,(.+)$/s.exec(trimmed);
    if (!match || match[2].length === 0) {
      throw new InvalidRequestError(
        `OpenAI-compatible image editing [${providerId}] reference ${index + 1} is a malformed data URL — ` +
          'expected "data:<mime>;base64,<payload>" — see docs/OPENAI-COMPATIBLE-GUIDE.md#image-editing.'
      );
    }
    return trimmed;
  }

  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    if (input === 'data-url') {
      throw new InvalidRequestError(
        `OpenAI-compatible image editing [${providerId}] reference ${index + 1} is an http(s) URL — this ` +
          `host's edit dialect is inline-only (the upstream image field takes base64 data-URL uploads; no ` +
          `URL form is documented). Download the image and pass its base64 (or a "data:" URL) — see ` +
          'docs/OPENAI-COMPATIBLE-GUIDE.md#image-editing.'
      );
    }
    return trimmed;
  }

  if (trimmed.startsWith('file:')) {
    throw new InvalidRequestError(
      `OpenAI-compatible image editing [${providerId}] reference ${index + 1} is a file path — pass base64 ` +
        `image data, a "data:" URL, or an https URL per the host's dialect — see ` +
        'docs/OPENAI-COMPATIBLE-GUIDE.md#image-editing.'
    );
  }

  return `data:${sniffOpenAICompatibleImageMime(trimmed)};base64,${trimmed}`;
}

/** `host + path` of a download URL for error messages (raw string as fallback). */
function imageUrlTarget(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.host}${parsed.pathname}`;
  } catch {
    return url;
  }
}
