import { ProviderCredentialMissingError } from './errors.js';
import type {
  ProviderAdapter,
  ProviderChatCompletionRequest,
  ProviderCredential,
  ProviderModelListRequest,
  ProviderStreamEvent,
  ProviderTextResult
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
 * verified against each host's live catalog / model docs on 2026-10-06
 * (Novita's via its public /models; the casing differs per host, which is
 * exactly why each preset pins its own spellings).
 */
export interface OpenAICompatiblePreset {
  id: string;
  label: string;
  baseUrl: string;
  keyEnv: string;
  signupUrl: string;
  /** 2-3 verified chat ids so the sidebar works before the first live sync. */
  models: string[];
  notes: string;
}

export const OPENAI_COMPATIBLE_PRESETS: OpenAICompatiblePreset[] = [
  {
    id: 'groq',
    label: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    keyEnv: 'GROQ_API_KEY',
    signupUrl: 'https://console.groq.com/keys',
    models: ['openai/gpt-oss-120b', 'llama-3.3-70b-versatile', 'llama-3.1-8b-instant'],
    notes: 'Free tier with per-model TPM/RPD caps; raw speed.'
  },
  {
    id: 'cerebras',
    label: 'Cerebras',
    baseUrl: 'https://api.cerebras.ai/v1',
    keyEnv: 'CEREBRAS_API_KEY',
    signupUrl: 'https://cloud.cerebras.ai',
    models: ['gpt-oss-120b', 'qwen-3.8-27b', 'llama-3.3-70b'],
    notes: '$5 trial credit; wafer-scale throughput.'
  },
  {
    id: 'together',
    label: 'Together',
    baseUrl: 'https://api.together.ai/v1',
    keyEnv: 'TOGETHER_API_KEY',
    signupUrl: 'https://api.together.ai',
    models: ['deepseek-ai/DeepSeek-V4.1-Flash', 'zai-org/GLM-5.3', 'moonshotai/Kimi-K3'],
    notes: '$1 signup credit; large open-weight catalog.'
  },
  {
    id: 'fireworks',
    label: 'Fireworks',
    baseUrl: 'https://api.fireworks.ai/inference/v1',
    keyEnv: 'FIREWORKS_API_KEY',
    signupUrl: 'https://fireworks.ai',
    models: [
      'accounts/fireworks/models/kimi-k3',
      'accounts/fireworks/models/glm-5p2',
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
    models: ['deepseek-ai/DeepSeek-V4.1-Flash', 'zai-org/GLM-5.3', 'moonshotai/Kimi-K3'],
    notes: 'Cheapest open-weight host; note the /v1/openai path suffix.'
  },
  {
    id: 'novita',
    label: 'Novita',
    baseUrl: 'https://api.novita.ai/v3/openai',
    keyEnv: 'NOVITA_API_KEY',
    signupUrl: 'https://novita.ai',
    models: ['deepseek/deepseek-v4.1-flash', 'zai-org/glm-5.3', 'moonshotai/kimi-k3'],
    notes: 'Public /models (121 ids live-fetched 2026-10-06); path drifts — /openai/v1 also answers.'
  },
  {
    id: 'siliconflow',
    label: 'SiliconFlow',
    baseUrl: 'https://api.siliconflow.com/v1',
    keyEnv: 'SILICONFLOW_API_KEY',
    signupUrl: 'https://cloud.siliconflow.com',
    models: ['Qwen/Qwen3-235B-A22B-Instruct-2507', 'deepseek-ai/DeepSeek-V3.2', 'zai-org/GLM-4.6'],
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
      'openai-compatible endpoints file must be a JSON object mapping endpoint names to { baseUrl?, keyEnv?, label?, models?, streamUsage? } entries.'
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
        `openai-compatible endpoint "${name}" must be an object with optional baseUrl, keyEnv, label, models and streamUsage fields.`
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

    if (entry.streamUsage !== undefined && typeof entry.streamUsage !== 'boolean') {
      throw new Error(`openai-compatible endpoint "${name}": "streamUsage" must be a boolean.`);
    }

    configs.push({
      name,
      baseUrl: stringField('baseUrl'),
      keyEnv: stringField('keyEnv'),
      label: stringField('label'),
      models,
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
    endpoints.push({
      providerId: OPENAI_COMPATIBLE_PROVIDER_ID,
      name: '',
      baseUrl: singleBaseUrl,
      ...(preset ? { presetId: preset.id } : {}),
      keyEnv: OPENAI_COMPATIBLE_KEY_ENV,
      label: preset?.label ?? hostLabel(singleBaseUrl),
      models: preset ? [...preset.models] : [],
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

    endpoints.push({
      providerId: openAICompatibleEndpointProviderId(config.name),
      name: config.name,
      baseUrl,
      ...(preset ? { presetId: preset.id } : {}),
      keyEnv,
      label: config.label?.trim() || preset?.label || config.name,
      models: config.models ?? (preset ? [...preset.models] : []),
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
 * bring-your-catalog philosophy — permissive, not an allowlist.
 */
const OPENAI_COMPATIBLE_NON_CHAT_MODEL_PATTERN =
  /audio|tts|realtime|embedding|video|whisper|rerank|moderation|guard|ocr|image|flux|sdxl|stable-diffusion|speaker|voice|speech|bge/i;

export function filterOpenAICompatibleModelIds(ids: string[]): string[] {
  return [...new Set(ids.map((id) => id.trim()))]
    .filter((id) => id.length > 0)
    .filter((id) => !OPENAI_COMPATIBLE_NON_CHAT_MODEL_PATTERN.test(id));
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
}

type CompatSseUsage = {
  prompt_tokens?: number;
  completion_tokens?: number;
};

interface CompatChunk {
  id?: string;
  model?: string;
  choices?: Array<{
    delta?: { content?: unknown; reasoning_content?: unknown };
    finish_reason?: string | null;
  }>;
  usage?: CompatSseUsage | null;
}

export class OpenAICompatibleProvider implements ProviderAdapter {
  readonly id: string;
  private readonly baseUrl: string;
  private readonly keyEnv: string;
  private readonly streamUsage: boolean;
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
    this.fetchFn = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
  }

  async chatCompletion(request: ProviderChatCompletionRequest): Promise<ProviderTextResult> {
    const credential = assertOpenAICompatibleCredential(request.credential, this.id, this.keyEnv);
    const response = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: createOpenAICompatibleHeaders(credential),
      body: JSON.stringify(createOpenAICompatibleChatBody(request, false, this.streamUsage))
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
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };

    return {
      id: data.id ?? `chatcmpl_${crypto.randomUUID()}`,
      model: data.model ?? request.providerModel,
      content: data.choices?.[0]?.message?.content ?? '',
      usage: {
        inputTokens: data.usage?.prompt_tokens,
        outputTokens: data.usage?.completion_tokens
      }
    };
  }

  async *streamChatCompletion(
    request: ProviderChatCompletionRequest
  ): AsyncIterable<ProviderStreamEvent> {
    const credential = assertOpenAICompatibleCredential(request.credential, this.id, this.keyEnv);
    const response = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: createOpenAICompatibleHeaders(credential),
      body: JSON.stringify(createOpenAICompatibleChatBody(request, true, this.streamUsage))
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

    yield* this.parseCompatSse(response, request.providerModel);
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

  private async *parseCompatSse(
    response: Response,
    model: string
  ): AsyncIterable<ProviderStreamEvent> {
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    const created = Math.floor(this.now() / 1000);
    const responseId = `chatcmpl-${crypto.randomUUID()}`;
    const baseChunk = { id: responseId, object: 'chat.completion.chunk', created, model };

    let buffer = '';
    let lastUsage: CompatSseUsage | undefined;
    let sentRole = false;
    // Hosts split usage differently (groq/together: trailing choices-empty
    // chunk after finish; mistral-style: inline on the finish chunk; minimax
    // precedent: stream ends without [DONE]). The closing chunk is deferred
    // to [DONE] / end of stream so usage lands either way; the last usage
    // seen wins.
    let finishReason: 'stop' | 'length' | null = null;

    const chunk = (delta: Record<string, unknown>, finish: string | null = null, usage?: unknown) => ({
      type: 'chat.completion.chunk' as const,
      data: {
        ...baseChunk,
        choices: [{ index: 0, delta, finish_reason: finish }],
        ...(usage !== undefined ? { usage } : {})
      }
    });

    const closingChunk = () =>
      chunk(
        {},
        finishReason ?? 'stop',
        lastUsage
          ? {
              prompt_tokens: lastUsage.prompt_tokens,
              completion_tokens: lastUsage.completion_tokens
            }
          : undefined
      );

    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) {
          continue;
        }

        const payload = trimmed.slice(5).trim();
        if (!payload) {
          continue;
        }
        if (payload === '[DONE]') {
          yield closingChunk();
          return;
        }

        let event: CompatChunk;
        try {
          event = JSON.parse(payload) as CompatChunk;
        } catch {
          continue;
        }

        if (event.usage) {
          lastUsage = event.usage;
        }

        const choice = event.choices?.[0];
        const delta = choice?.delta;
        if (!delta && !choice?.finish_reason) {
          continue;
        }

        if (!sentRole) {
          sentRole = true;
          yield chunk({ role: 'assistant', content: '' });
        }

        // Reasoning models on these hosts (DeepSeek-R1 lineage on
        // DeepInfra/Novita, gpt-oss on Groq/Cerebras) stream reasoning as
        // reasoning_content deltas alongside content.
        if (typeof delta?.reasoning_content === 'string' && delta.reasoning_content.length > 0) {
          yield chunk({ reasoning_content: delta.reasoning_content });
        }
        if (typeof delta?.content === 'string' && delta.content.length > 0) {
          yield chunk({ content: delta.content });
        }

        if (choice?.finish_reason === 'stop' || choice?.finish_reason === 'length') {
          finishReason = choice.finish_reason === 'length' ? 'length' : 'stop';
        }
      }
    }

    yield closingChunk();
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

function createOpenAICompatibleChatBody(
  request: ProviderChatCompletionRequest,
  stream: boolean,
  streamUsage: boolean
): Record<string, unknown> {
  return {
    model: request.providerModel,
    messages: request.messages,
    temperature: request.temperature,
    max_tokens: request.maxTokens,
    stream,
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
