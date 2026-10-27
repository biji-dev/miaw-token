import {
  ProviderAdapter,
  ProviderAnthropicMessageRequest,
  ProviderChatCompletionRequest,
  ProviderImageEditRequest,
  ProviderImageGenerationRequest,
  ProviderModelListRequest,
  ProviderResponseRequest,
  ProviderCredential,
  ProviderSpeechRequest,
  ProviderSpeechResult,
  ProviderStreamEvent,
  ProviderTextResult,
  ProviderToolCall,
  ProviderTranscriptionRequest,
  QwenBaxiaTokenSource,
  OpenAITranscriptionResponse
} from './types.js';
import { InvalidRequestError } from './errors.js';
import { chatMessagesToOpenAiAudioDialect } from './chat-content-parts.js';
import {
  parseAnthropicSseStream,
  toProviderTextResult,
  type VendorAnthropicMessageResponse
} from './anthropic-sse.js';
import { anthropicSseToChatChunks, openAiChatRequestToAnthropic } from './anthropic-chat-bridge.js';
import {
  normalizeChatFinishReason,
  parseOpenAiChatSse,
  toProviderToolCalls
} from './openai-chat-sse.js';
import { parseResponsesSseFrames } from './responses-events.js';
import { CodexCliProvider } from './codex-provider.js';
import { ChatgptWebProvider, CHATGPT_WEB_PROVIDER_ID } from './chatgpt-web-provider.js';
import { DeepseekProvider, DEEPSEEK_PROVIDER_ID } from './deepseek-provider.js';
import {
  DeepseekWebProvider,
  DEEPSEEK_WEB_PROVIDER_ID
} from './deepseek-web-provider.js';
import { MimoProvider, MIMO_PROVIDER_ID } from './mimo-provider.js';
import { MimoWebProvider, MIMO_WEB_PROVIDER_ID, type MimoWebSession } from './mimo-web-provider.js';
import {
  MinimaxWebProvider,
  MINIMAX_WEB_PROVIDER_ID,
  type MinimaxWebSession
} from './minimax-web-provider.js';
import { OpenrouterProvider, OPENROUTER_PROVIDER_ID } from './openrouter-provider.js';
import { GrokProvider, GROK_PROVIDER_ID } from './grok-provider.js';
import { GrokWebProvider, GROK_WEB_PROVIDER_ID } from './grok-web-provider.js';
import { KimiProvider, KIMI_PROVIDER_ID } from './kimi-provider.js';
import { KimiWebProvider, KIMI_WEB_PROVIDER_ID } from './kimi-web-provider.js';
import { QoderProvider, QODER_PROVIDER_ID } from './qoder-provider.js';
import { QoderWebProvider, QODER_WEB_PROVIDER_ID } from './qoder-web-provider.js';
import { HunyuanProvider, HUNYUAN_PROVIDER_ID } from './hunyuan-provider.js';
import { MinimaxProvider, MINIMAX_PROVIDER_ID } from './minimax-provider.js';
import {
  MinimaxTokenPlanProvider,
  MINIMAX_TOKEN_PLAN_PROVIDER_ID
} from './minimax-token-plan-provider.js';
import { MistralProvider, MISTRAL_PROVIDER_ID } from './mistral-provider.js';
import { CohereProvider, COHERE_PROVIDER_ID } from './cohere-provider.js';
import { PerplexityProvider, PERPLEXITY_PROVIDER_ID } from './perplexity-provider.js';
import { NimProvider, NIM_PROVIDER_ID } from './nim-provider.js';
import {
  OpenAICompatibleProvider,
  resolveOpenAICompatibleEndpoints,
  type OpenAICompatibleEndpointConfig
} from './openai-compatible-provider.js';
import { GeminiWebProvider, GEMINI_WEB_PROVIDER_ID } from './gemini-web-provider.js';
import { GeminiProvider, GEMINI_PROVIDER_ID } from './gemini-provider.js';
import { ZaiProvider, ZAI_PROVIDER_ID } from './zai-provider.js';
import { OpenAIChatGPTSubscriptionProvider } from './openai-subscription-provider.js';
import { QwenWebProvider, QWEN_WEB_PROVIDER_ID } from './qwen-web-provider.js';
import { QwencloudProvider, QWENCLOUD_PROVIDER_ID } from './qwencloud-provider.js';
import { QwencloudWebProvider, QWENCLOUD_WEB_PROVIDER_ID } from './qwencloud-web-provider.js';
import { ZaiSubscriptionProvider } from './zai-subscription-provider.js';
import { createZaiWebImageGeneration } from './zai-web-image.js';

const CLAUDE_CODE_SYSTEM_PREFIX = "You are Claude Code, Anthropic's official CLI for Claude.";
const OAUTH_BETA_HEADERS = 'claude-code-20250219,oauth-2025-04-20';

async function readProviderError(response: Response): Promise<Error> {
  const text = await response.text();
  return new Error(`Provider request failed (${response.status}): ${text}`);
}

export class OpenAIProvider implements ProviderAdapter {
  readonly id = 'openai';
  // Not `readonly`: createDefaultProviders flips sidecar instances (zai-web)
  // to false, mirroring the `responses` hiding below.
  supportsTools = true;
  // Chat-audio-input dialect (audio roadmap Part C, C-1): openai IS the
  // reference — the hub's internal audio part maps verbatim onto OpenAI's
  // input_audio shape. Mutable for the same zai-web flip reason.
  supportsAudioInput = true;
  private readonly baseUrl: string;
  readonly streamIncludeUsage: boolean;

  constructor(options: { baseUrl?: string; streamIncludeUsage?: boolean } = {}) {
    this.baseUrl = options.baseUrl ?? 'https://api.openai.com/v1';
    this.streamIncludeUsage = options.streamIncludeUsage ?? true;
  }

  async chatCompletion(request: ProviderChatCompletionRequest): Promise<ProviderTextResult> {
    const response = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: createOpenAIHeaders(request.credential),
      body: JSON.stringify({
        model: request.providerModel,
        messages: chatMessagesToOpenAiAudioDialect(request.messages),
        temperature: request.temperature,
        // Current OpenAI chat models (gpt-5 family and newer) reject
        // max_tokens; the limit parameter is max_completion_tokens.
        max_completion_tokens: request.maxTokens,
        // OpenAI-legit processing tier (Phase-0 live-probed 2026-10-09: flex
        // on gpt-6.1-sol echoes back with HTTP 200) — forwarded verbatim, no
        // client-side validation.
        ...(request.serviceTier ? { service_tier: request.serviceTier } : {}),
        ...(request.tools ? { tools: request.tools } : {}),
        ...(request.toolChoice !== undefined ? { tool_choice: request.toolChoice } : {}),
        stream: false
      })
    });

    if (!response.ok) {
      throw await readProviderError(response);
    }

    const data = (await response.json()) as {
      id?: string;
      model?: string;
      choices?: Array<{
        message?: { content?: string; tool_calls?: unknown };
        finish_reason?: string | null;
      }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        prompt_tokens_details?: { audio_tokens?: number };
      };
    };

    return {
      id: data.id ?? `chatcmpl_${crypto.randomUUID()}`,
      model: data.model ?? request.providerModel,
      content: data.choices?.[0]?.message?.content ?? '',
      toolCalls: toProviderToolCalls(data.choices?.[0]?.message?.tool_calls),
      finishReason: normalizeChatFinishReason(data.choices?.[0]?.finish_reason),
      ...(data.usage
        ? {
            usage: {
              inputTokens: data.usage.prompt_tokens,
              outputTokens: data.usage.completion_tokens,
              ...(data.usage.prompt_tokens_details?.audio_tokens !== undefined
                ? { audioInputTokens: data.usage.prompt_tokens_details.audio_tokens }
                : {})
            }
          }
        : {})
    };
  }

  async *streamChatCompletion(
    request: ProviderChatCompletionRequest
  ): AsyncIterable<ProviderStreamEvent> {
    const response = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: createOpenAIHeaders(request.credential),
      body: JSON.stringify({
        model: request.providerModel,
        messages: chatMessagesToOpenAiAudioDialect(request.messages),
        temperature: request.temperature,
        // Current OpenAI chat models (gpt-5 family and newer) reject
        // max_tokens; the limit parameter is max_completion_tokens.
        max_completion_tokens: request.maxTokens,
        // Same service_tier rule as chatCompletion — verbatim passthrough.
        ...(request.serviceTier ? { service_tier: request.serviceTier } : {}),
        ...(request.tools ? { tools: request.tools } : {}),
        ...(request.toolChoice !== undefined ? { tool_choice: request.toolChoice } : {}),
        stream: true,
        ...(this.streamIncludeUsage ? { stream_options: { include_usage: true } } : {})
      })
    });

    if (!response.ok) {
      throw await readProviderError(response);
    }

    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType.includes('text/event-stream')) {
      // Some surfaces answer errors as a 200 JSON body instead of an SSE stream.
      throw new Error(`OpenAI stream failed (${response.status}): ${await response.text()}`);
    }

    yield* parseOpenAiChatSse(response, request.providerModel);
  }

  async responses(request: ProviderResponseRequest): Promise<ProviderTextResult> {
    const response = await fetch(`${this.baseUrl}/responses`, {
      method: 'POST',
      headers: createOpenAIHeaders(request.credential),
      body: JSON.stringify({
        model: request.providerModel,
        input: request.input,
        max_output_tokens: request.maxOutputTokens,
        // Flat Responses tool defs ride VERBATIM (OpenAI's native shape).
        ...(request.tools ? { tools: request.tools } : {}),
        ...(request.toolChoice !== undefined ? { tool_choice: request.toolChoice } : {}),
        ...(request.reasoningEffort ? { reasoning: { effort: request.reasoningEffort } } : {})
      })
    });

    if (!response.ok) {
      throw await readProviderError(response);
    }

    const data = (await response.json()) as {
      id?: string;
      model?: string;
      output_text?: string;
      output?: Array<{
        type?: string;
        content?: Array<{
          type?: string;
          text?: string;
        }>;
        call_id?: string;
        name?: string;
        arguments?: string;
      }>;
      usage?: {
        input_tokens?: number;
        output_tokens?: number;
      };
    };

    const toolCalls = extractResponsesToolCalls(data.output);

    return {
      id: data.id ?? `resp_${crypto.randomUUID()}`,
      model: data.model ?? request.providerModel,
      content: data.output_text ?? extractResponsesOutputText(data.output),
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
      ...(data.usage
        ? {
            usage: {
              inputTokens: data.usage.input_tokens,
              outputTokens: data.usage.output_tokens
            }
          }
        : {}),
      ...(toolCalls.length > 0 ? { finishReason: 'tool_calls' as const } : {})
    };
  }

  /**
   * Native Responses streaming path (streamChatCompletion pattern): api.openai.com
   * speaks its own Responses SSE natively, so events pass through VERBATIM —
   * event names and payloads exactly as OpenAI sends them (response.created →
   * response.in_progress → output_item.added → content_part.added →
   * output_text.delta×N → … → response.completed; tool calls add
   * function_call_arguments.delta/done; NO [DONE]). No reshaping, filtering, or
   * synthesized frames here — the generic wire parser does the streaming.
   */
  async *streamResponses(
    request: ProviderResponseRequest
  ): AsyncIterable<ProviderStreamEvent> {
    const response = await fetch(`${this.baseUrl}/responses`, {
      method: 'POST',
      headers: createOpenAIHeaders(request.credential),
      body: JSON.stringify({
        model: request.providerModel,
        input: request.input,
        max_output_tokens: request.maxOutputTokens,
        ...(request.tools ? { tools: request.tools } : {}),
        ...(request.toolChoice !== undefined ? { tool_choice: request.toolChoice } : {}),
        ...(request.reasoningEffort ? { reasoning: { effort: request.reasoningEffort } } : {}),
        stream: true
      })
    });

    if (!response.ok) {
      throw await readProviderError(response);
    }

    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType.includes('text/event-stream')) {
      // Some errors arrive as a 200 JSON body instead of an SSE stream.
      throw new Error(`OpenAI responses stream failed (${response.status}): ${await response.text()}`);
    }

    yield* parseResponsesSseFrames(response);
  }

  async imageGeneration(request: ProviderImageGenerationRequest) {
    const response = await fetch(`${this.baseUrl}/images/generations`, {
      method: 'POST',
      headers: createOpenAIHeaders(request.credential),
      body: JSON.stringify(compactRequestBody({
        model: request.providerModel,
        prompt: request.prompt,
        size: request.size,
        quality: request.quality,
        n: request.n,
        response_format: supportsImageResponseFormat(request.providerModel) ? request.responseFormat : undefined,
        output_format: request.outputFormat
      }))
    });

    if (!response.ok) {
      throw await readProviderError(response);
    }

    return normalizeOpenAIImagesResponse(await response.json());
  }

  async imageEdit(request: ProviderImageEditRequest) {
    const response = await fetch(`${this.baseUrl}/images/edits`, {
      method: 'POST',
      headers: createOpenAIHeaders(request.credential),
      body: JSON.stringify(compactRequestBody({
        model: request.providerModel,
        prompt: request.prompt,
        image: request.image,
        mask: request.mask,
        size: request.size,
        quality: request.quality,
        n: request.n,
        response_format: supportsImageResponseFormat(request.providerModel) ? request.responseFormat : undefined,
        output_format: request.outputFormat
      }))
    });

    if (!response.ok) {
      throw await readProviderError(response);
    }

    return normalizeOpenAIImagesResponse(await response.json());
  }

  /**
   * TTS (audio Phase 0): pure passthrough — openai IS the protocol reference,
   * no dialect. Response currency is raw audio bytes with the upstream
   * content-type (audio-roadmap decision #4); fetch decodes the body via
   * arrayBuffer so nothing JSON-touches the stream.
   */
  async speechGeneration(request: ProviderSpeechRequest): Promise<ProviderSpeechResult> {
    // `instructions` is a gpt-4o-mini-tts-only knob (roadmap decision #3);
    // api.openai.com 400s the argument on tts-1/tts-1-hd, so the honest error
    // fires before the wire.
    if (request.instructions !== undefined && !request.providerModel.startsWith('gpt-4o-mini-tts')) {
      throw new InvalidRequestError(
        `instructions is only supported on gpt-4o-mini-tts models (got ${request.providerModel})`
      );
    }

    const response = await fetch(`${this.baseUrl}/audio/speech`, {
      method: 'POST',
      headers: createOpenAIHeaders(request.credential),
      body: JSON.stringify(compactRequestBody({
        model: request.providerModel,
        input: request.input,
        voice: request.voice,
        response_format: request.responseFormat,
        speed: request.speed,
        instructions: request.instructions
      }))
    });

    if (!response.ok) {
      throw await readProviderError(response);
    }

    return {
      audio: new Uint8Array(await response.arrayBuffer()),
      contentType: response.headers.get('content-type') ?? 'audio/mpeg'
    };
  }

  /**
   * ASR (audio Phase 0): multipart re-wrap — the gateway hands over the
   * parsed upload, OpenAI wants it back as multipart/form-data (file part as
   * a Blob). `json`/`verbose_json` answer JSON; `text`/`srt`/`vtt` answer
   * plain text, wrapped as `{text}` so the gateway envelope stays uniform.
   */
  async speechTranscription(request: ProviderTranscriptionRequest): Promise<OpenAITranscriptionResponse> {
    const form = new FormData();
    form.append('model', request.providerModel);
    form.append(
      'file',
      // Copy-wrapped so the Blob part is Uint8Array<ArrayBuffer> (the
      // hub type's buffer is ArrayBufferLike, which Blob rejects).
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
    if (request.responseFormat !== undefined) {
      form.append('response_format', request.responseFormat);
    }
    if (request.temperature !== undefined) {
      form.append('temperature', String(request.temperature));
    }

    const response = await fetch(`${this.baseUrl}/audio/transcriptions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${request.credential?.value ?? ''}` },
      body: form
    });

    if (!response.ok) {
      throw await readProviderError(response);
    }

    const format = request.responseFormat ?? 'json';
    if (format === 'text' || format === 'srt' || format === 'vtt') {
      return { text: await response.text() };
    }

    const data = (await response.json()) as { text?: unknown };
    if (typeof data.text !== 'string') {
      throw new Error(`OpenAI transcription returned no text: ${JSON.stringify(data)}`);
    }
    return data as OpenAITranscriptionResponse;
  }

  async listModels(request: ProviderModelListRequest): Promise<string[]> {
    if (!request.credential) {
      return [];
    }

    const response = await fetch(`${this.baseUrl}/models`, {
      headers: createOpenAIHeaders(request.credential)
    });

    if (!response.ok) {
      throw await readProviderError(response);
    }

    const data = (await response.json()) as { data?: Array<{ id?: unknown }> };
    return (data.data ?? [])
      .map((model) => model.id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
  }
}

/**
 * Narrows api.openai.com's /models firehose to ids this gateway can actually
 * serve — chat and image generation families — dropping embeddings, audio,
 * moderation, and legacy models. Only applied to the OpenAI platform provider
 * (other OpenAI-protocol endpoints, like the zai-web sidecar, curate their
 * own lists).
 */
export function isChatOrImageModelId(id: string): boolean {
  const excluded = [
    'embedding',
    'davinci',
    'whisper',
    'tts',
    'audio',
    'transcribe',
    'moderation',
    'realtime',
    'dall-e-2',
    'gpt-3.5',
    'search',
    'computer-use',
    'code-interpreter'
  ];
  const lower = id.toLowerCase();
  if (excluded.some((needle) => lower.includes(needle))) {
    return false;
  }
  // Dated snapshots (e.g. gpt-4.1-2025-04-14, claude dated builds) duplicate
  // the rolling ids.
  if (/-(\d{8}|\d{4}-\d{2}-\d{2})$/.test(id)) {
    return false;
  }
  return /^(gpt|o\d|chatgpt|gpt-image|dall-e-3)/i.test(id);
}

export class AnthropicProvider implements ProviderAdapter {
  readonly id = 'anthropic';
  readonly supportsTools = true;
  private readonly baseUrl: string;

  constructor(options: { baseUrl?: string } = {}) {
    this.baseUrl = options.baseUrl ?? 'https://api.anthropic.com/v1';
  }

  /**
   * OpenAI chat-completions surface (anthropic-chat-bridge): translates the
   * request onto Messages and reuses the native `messages` path, so
   * anthropic/claude-* ids serve /v1/chat/completions without an aggregator
   * translation layer.
   */
  async chatCompletion(request: ProviderChatCompletionRequest): Promise<ProviderTextResult> {
    return this.messages(openAiChatRequestToAnthropic(request));
  }

  async messages(request: ProviderAnthropicMessageRequest): Promise<ProviderTextResult> {
    const response = await fetch(`${this.baseUrl}/messages`, {
      method: 'POST',
      headers: createAnthropicHeaders(request.credential),
      body: JSON.stringify(createAnthropicMessageBody(request))
    });

    if (!response.ok) {
      throw await readProviderError(response);
    }

    const data = (await response.json()) as VendorAnthropicMessageResponse;
    // Shared vendor mapping (anthropic-sse.ts): first text block wins, tool_use
    // blocks collect into toolCalls with finishReason 'tool_calls', and cache
    // tokens fold into inputTokens.
    return toProviderTextResult(data, request.providerModel);
  }

  /**
   * Native streaming Anthropic path (deepseek streamMessages pattern): streams
   * Anthropic's own SSE lifecycle (message_start → content_block_delta →
   * message_stop, ping and thinking deltas included) through verbatim instead
   * of the aggregator's buffered single-delta pseudo-stream. Same OAuth
   * wrap/header rules as `messages`.
   */
  async *streamMessages(
    request: ProviderAnthropicMessageRequest
  ): AsyncIterable<ProviderStreamEvent> {
    const response = await fetch(`${this.baseUrl}/messages`, {
      method: 'POST',
      headers: createAnthropicHeaders(request.credential),
      body: JSON.stringify(createAnthropicMessageBody(request, { stream: true }))
    });

    if (!response.ok) {
      throw await readProviderError(response);
    }

    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType.includes('text/event-stream')) {
      // Some errors arrive as a 200 JSON body instead of an SSE stream.
      throw new Error(`Anthropic message stream failed (${response.status}): ${await response.text()}`);
    }

    yield* parseAnthropicSseStream(response);
  }

  /**
   * OpenAI streaming surface over Anthropic's Messages SSE: same OAuth
   * wrap/header rules as `messages`, with the bridge translating
   * message_start → content_block_delta → message_stop into
   * chat.completion.chunk events (thinking deltas ride reasoning_content).
   */
  async *streamChatCompletion(
    request: ProviderChatCompletionRequest
  ): AsyncIterable<ProviderStreamEvent> {
    const translated = openAiChatRequestToAnthropic(request);
    const isOAuth = request.credential?.type === 'oauth';
    const response = await fetch(`${this.baseUrl}/messages`, {
      method: 'POST',
      headers: createAnthropicHeaders(request.credential),
      body: JSON.stringify({
        model: translated.providerModel,
        max_tokens: translated.maxTokens,
        ...(translated.temperature !== undefined ? { temperature: translated.temperature } : {}),
        ...(translated.thinking !== undefined ? { thinking: translated.thinking } : {}),
        ...(translated.outputConfig !== undefined ? { output_config: translated.outputConfig } : {}),
        ...(translated.tools !== undefined ? { tools: translated.tools } : {}),
        ...(translated.toolChoice !== undefined ? { tool_choice: translated.toolChoice } : {}),
        system: isOAuth ? wrapOAuthSystemPrompt(translated.system) : translated.system,
        messages: translated.messages,
        stream: true
      })
    });

    if (!response.ok) {
      throw await readProviderError(response);
    }

    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType.includes('text/event-stream')) {
      // Some errors arrive as a 200 JSON body instead of an SSE stream.
      throw new Error(`Anthropic chat stream failed (${response.status}): ${await response.text()}`);
    }

    yield* anthropicSseToChatChunks(response, request.providerModel);
  }

  async listModels(request: ProviderModelListRequest): Promise<string[]> {
    if (!request.credential) {
      return [];
    }

    const response = await fetch(`${this.baseUrl}/models`, {
      headers: createAnthropicHeaders(request.credential)
    });

    if (!response.ok) {
      throw await readProviderError(response);
    }

    const data = (await response.json()) as { data?: Array<{ id?: unknown }> };
    return (data.data ?? [])
      .map((model) => model.id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
  }
}

export const ZAI_WEB_PROVIDER_ID = 'zai-web';
export const ZAI_WEB_DEFAULT_BASE_URL = 'http://127.0.0.1:3001/v1';

export function createDefaultProviders(
  options: {
    enableCodexProvider?: boolean;
    enableOpenAISubscriptionProvider?: boolean;
    enableOpenAISubscriptionImageProvider?: boolean;
    enableZaiSubscriptionProvider?: boolean;
    enableZaiWebProvider?: boolean;
    zaiWebBaseUrl?: string;
    /** chat.z.ai bearer source for the direct image.z.ai image bridge (env ZAI_TOKEN or .zai-web-token.env). */
    zaiWebChatTokenSource?: () => Promise<string | undefined>;
    enableQwenWebProvider?: boolean;
    qwenWebBaseUrl?: string;
    qwenWebBaxiaTokenSource?: QwenBaxiaTokenSource;
    enableChatgptWebProvider?: boolean;
    chatgptWebBaseUrl?: string;
    chatgptWebFetch?: typeof fetch;
    chatgptWebBrowserTransport?: boolean;
    chatgptWebBrowserReady?: () => boolean;
    chatgptWebUserAgent?: string;
    chatgptWebDeviceId?: string;
    enableGeminiWebProvider?: boolean;
    geminiWebBaseUrl?: string;
    geminiWebFetch?: typeof fetch;
    geminiWebBrowserTransport?: boolean;
    geminiWebBrowserReady?: () => boolean;
    geminiWebUserAgent?: string;
    enableQwencloudProvider?: boolean;
    qwencloudOpenaiBaseUrl?: string;
    qwencloudAnthropicBaseUrl?: string;
    enableQwencloudWebProvider?: boolean;
    qwencloudWebBaseUrl?: string;
    qwencloudWebFetch?: typeof fetch;
    qwencloudWebBaxiaTokenSource?: QwenBaxiaTokenSource;
    enableDeepseekProvider?: boolean;
    deepseekBaseUrl?: string;
    deepseekAnthropicBaseUrl?: string;
    enableDeepseekWebProvider?: boolean;
    deepseekWebBaseUrl?: string;
    deepseekWebFetch?: typeof fetch;
    enableMimoProvider?: boolean;
    mimoBaseUrl?: string;
    enableMimoWebProvider?: boolean;
    mimoWebBaseUrl?: string;
    mimoWebFetch?: typeof fetch;
    /** Notified when the mimo-web mint produces fresh cookies (token-file write-back). */
    mimoWebOnSessionMinted?: (session: MimoWebSession) => void;
    enableOpenrouterProvider?: boolean;
    openrouterBaseUrl?: string;
    enableGrokProvider?: boolean;
    grokBaseUrl?: string;
    enableGrokWebProvider?: boolean;
    grokWebBaseUrl?: string;
    grokWebFetch?: typeof fetch;
    grokWebBrowserTransport?: boolean;
    grokWebBrowserReady?: () => boolean;
    enableKimiProvider?: boolean;
    kimiBaseUrl?: string;
    kimiAnthropicBaseUrl?: string;
    enableKimiWebProvider?: boolean;
    kimiWebBaseUrl?: string;
    kimiWebFetch?: typeof fetch;
    kimiWebOnTokenRefreshed?: (accessToken: string) => void;
    enableQoderProvider?: boolean;
    qoderBaseUrl?: string;
    enableQoderWebProvider?: boolean;
    qoderWebBaseUrl?: string;
    qoderWebOpenapiBaseUrl?: string;
    qoderWebFetch?: typeof fetch;
    enableHunyuanProvider?: boolean;
    hunyuanBaseUrl?: string;
    enableMinimaxProvider?: boolean;
    minimaxBaseUrl?: string;
    minimaxAnthropicBaseUrl?: string;
    enableMinimaxTokenPlanProvider?: boolean;
    minimaxTokenPlanBaseUrl?: string;
    minimaxTokenPlanAnthropicBaseUrl?: string;
    minimaxTokenPlanRemainsUrl?: string;
    enableMinimaxWebProvider?: boolean;
    minimaxWebBaseUrl?: string;
    minimaxWebFetch?: typeof fetch;
    /** Notified when the minimax-web renewal mints a fresh token pair (token-file write-back). */
    minimaxWebOnTokenRefreshed?: (session: MinimaxWebSession) => void;
    enableMistralProvider?: boolean;
    mistralBaseUrl?: string;
    enableCohereProvider?: boolean;
    cohereBaseUrl?: string;
    enablePerplexityProvider?: boolean;
    perplexityBaseUrl?: string;
    enableNvidiaProvider?: boolean;
    nvidiaBaseUrl?: string;
    enableGeminiProvider?: boolean;
    geminiBaseUrl?: string;
    enableZaiProvider?: boolean;
    zaiBaseUrl?: string;
    enableOpenaiCompatibleProvider?: boolean;
    openaiCompatibleBaseUrl?: string;
    openaiCompatibleEndpoints?: OpenAICompatibleEndpointConfig[];
  } = {}
): Partial<Record<string, ProviderAdapter>> {
  const providers: Partial<Record<string, ProviderAdapter>> = {
    openai: new OpenAIProvider(),
    anthropic: new AnthropicProvider()
  };

  if (options.enableCodexProvider) {
    providers.codex = new CodexCliProvider();
  }

  if (options.enableOpenAISubscriptionProvider || options.enableOpenAISubscriptionImageProvider) {
    providers['openai-subscription'] = new OpenAIChatGPTSubscriptionProvider();
  }

  if (options.enableZaiSubscriptionProvider) {
    providers['zai-subscription'] = new ZaiSubscriptionProvider();
  }

  if (options.enableZaiWebProvider) {
    const zaiWeb = new OpenAIProvider({
      baseUrl: options.zaiWebBaseUrl ?? ZAI_WEB_DEFAULT_BASE_URL
    });
    // The GLM-Free-API sidecar serves chat completions only; hiding
    // `responses` makes the aggregator emulate /v1/responses through chat.
    (zaiWeb as Partial<Pick<OpenAIProvider, 'responses'>>).responses = undefined;
    // Sidecar tool support is unknown; keep the aggregator's tools gate closed.
    (zaiWeb as Partial<Pick<OpenAIProvider, 'supportsTools'>>).supportsTools = false;
    // The sidecar is a text-only chat bridge (chat.z.ai) — keep the Part C
    // audio-input gate closed for zai-web ids instead of forwarding parts.
    (zaiWeb as Partial<Pick<OpenAIProvider, 'supportsAudioInput'>>).supportsAudioInput = false;
    // image.z.ai bridge (2026-10-10 image round): overrides the inherited
    // OpenAIProvider.imageGeneration (which would POST the chat sidecar) with the
    // direct image.z.ai implementation; edits stay a follow-up round, so the
    // aggregator's structural gate keeps honest-400-ing them.
    (zaiWeb as Partial<Pick<ProviderAdapter, 'imageEdit'>>).imageEdit = undefined;
    // Audio (2026-10-26 audio round): the sidecar serves chat only — hide the
    // inherited OpenAI audio methods so the aggregator's gate honest-400s
    // /v1/audio/* for zai-web ids instead of POSTing the chat sidecar.
    (zaiWeb as Partial<Pick<ProviderAdapter, 'speechGeneration'>>).speechGeneration = undefined;
    (zaiWeb as Partial<Pick<ProviderAdapter, 'speechTranscription'>>).speechTranscription = undefined;
    (zaiWeb as Partial<Pick<ProviderAdapter, 'imageGeneration'>>).imageGeneration =
      createZaiWebImageGeneration({
        tokenSource: options.zaiWebChatTokenSource ?? (async () => undefined)
      });
    providers[ZAI_WEB_PROVIDER_ID] = zaiWeb;
  }

  if (options.enableQwenWebProvider) {
    providers[QWEN_WEB_PROVIDER_ID] = new QwenWebProvider({
      baseUrl: options.qwenWebBaseUrl,
      baxiaTokenSource: options.qwenWebBaxiaTokenSource
    });
  }

  if (options.enableQwencloudProvider) {
    providers[QWENCLOUD_PROVIDER_ID] = new QwencloudProvider({
      openaiBaseUrl: options.qwencloudOpenaiBaseUrl,
      anthropicBaseUrl: options.qwencloudAnthropicBaseUrl
    });
  }

  if (options.enableQwencloudWebProvider) {
    providers[QWENCLOUD_WEB_PROVIDER_ID] = new QwencloudWebProvider({
      baseUrl: options.qwencloudWebBaseUrl,
      fetch: options.qwencloudWebFetch,
      baxiaTokenSource: options.qwencloudWebBaxiaTokenSource
    });
  }

  if (options.enableDeepseekProvider) {
    providers[DEEPSEEK_PROVIDER_ID] = new DeepseekProvider({
      baseUrl: options.deepseekBaseUrl,
      anthropicBaseUrl: options.deepseekAnthropicBaseUrl
    });
  }

  if (options.enableDeepseekWebProvider) {
    providers[DEEPSEEK_WEB_PROVIDER_ID] = new DeepseekWebProvider({
      baseUrl: options.deepseekWebBaseUrl,
      fetch: options.deepseekWebFetch
    });
  }

  if (options.enableMimoProvider) {
    providers[MIMO_PROVIDER_ID] = new MimoProvider({
      baseUrl: options.mimoBaseUrl
    });
  }

  if (options.enableMimoWebProvider) {
    providers[MIMO_WEB_PROVIDER_ID] = new MimoWebProvider({
      baseUrl: options.mimoWebBaseUrl,
      fetch: options.mimoWebFetch,
      onSessionMinted: options.mimoWebOnSessionMinted
    });
  }

  if (options.enableOpenrouterProvider) {
    providers[OPENROUTER_PROVIDER_ID] = new OpenrouterProvider({
      baseUrl: options.openrouterBaseUrl
    });
  }

  if (options.enableGrokProvider) {
    providers[GROK_PROVIDER_ID] = new GrokProvider({
      baseUrl: options.grokBaseUrl
    });
  }

  if (options.enableGrokWebProvider) {
    providers[GROK_WEB_PROVIDER_ID] = new GrokWebProvider({
      baseUrl: options.grokWebBaseUrl,
      fetch: options.grokWebFetch,
      browserTransport: options.grokWebBrowserTransport,
      browserReady: options.grokWebBrowserReady
    });
  }

  if (options.enableKimiProvider) {
    providers[KIMI_PROVIDER_ID] = new KimiProvider({
      baseUrl: options.kimiBaseUrl,
      anthropicBaseUrl: options.kimiAnthropicBaseUrl
    });
  }

  if (options.enableKimiWebProvider) {
    providers[KIMI_WEB_PROVIDER_ID] = new KimiWebProvider({
      baseUrl: options.kimiWebBaseUrl,
      fetch: options.kimiWebFetch,
      onTokenRefreshed: options.kimiWebOnTokenRefreshed
    });
  }

  if (options.enableQoderProvider) {
    providers[QODER_PROVIDER_ID] = new QoderProvider({
      baseUrl: options.qoderBaseUrl
    });
  }

  if (options.enableQoderWebProvider) {
    providers[QODER_WEB_PROVIDER_ID] = new QoderWebProvider({
      baseUrl: options.qoderWebBaseUrl,
      openapiBaseUrl: options.qoderWebOpenapiBaseUrl,
      fetch: options.qoderWebFetch
    });
  }

  if (options.enableHunyuanProvider) {
    providers[HUNYUAN_PROVIDER_ID] = new HunyuanProvider({
      baseUrl: options.hunyuanBaseUrl
    });
  }

  if (options.enableMinimaxProvider) {
    providers[MINIMAX_PROVIDER_ID] = new MinimaxProvider({
      baseUrl: options.minimaxBaseUrl,
      anthropicBaseUrl: options.minimaxAnthropicBaseUrl
    });
  }

  if (options.enableMinimaxTokenPlanProvider) {
    providers[MINIMAX_TOKEN_PLAN_PROVIDER_ID] = new MinimaxTokenPlanProvider({
      baseUrl: options.minimaxTokenPlanBaseUrl,
      anthropicBaseUrl: options.minimaxTokenPlanAnthropicBaseUrl,
      remainsUrl: options.minimaxTokenPlanRemainsUrl
    });
  }

  if (options.enableMinimaxWebProvider) {
    providers[MINIMAX_WEB_PROVIDER_ID] = new MinimaxWebProvider({
      baseUrl: options.minimaxWebBaseUrl,
      fetch: options.minimaxWebFetch,
      onTokenRefreshed: options.minimaxWebOnTokenRefreshed
    });
  }

  if (options.enableMistralProvider) {
    providers[MISTRAL_PROVIDER_ID] = new MistralProvider({
      baseUrl: options.mistralBaseUrl
    });
  }

  if (options.enableCohereProvider) {
    providers[COHERE_PROVIDER_ID] = new CohereProvider({
      baseUrl: options.cohereBaseUrl
    });
  }

  if (options.enablePerplexityProvider) {
    providers[PERPLEXITY_PROVIDER_ID] = new PerplexityProvider({
      baseUrl: options.perplexityBaseUrl
    });
  }

  if (options.enableNvidiaProvider) {
    providers[NIM_PROVIDER_ID] = new NimProvider({
      baseUrl: options.nvidiaBaseUrl
    });
  }

  if (options.enableGeminiProvider) {
    providers[GEMINI_PROVIDER_ID] = new GeminiProvider({
      baseUrl: options.geminiBaseUrl
    });
  }

  if (options.enableZaiProvider) {
    providers[ZAI_PROVIDER_ID] = new ZaiProvider({
      baseUrl: options.zaiBaseUrl
    });
  }

  if (options.enableOpenaiCompatibleProvider) {
    // One class, N provider ids: the env single endpoint answers as the bare
    // `openai-compatible` id, each config-file entry as
    // `openai-compatible:<name>`. Nothing configured ⇒ nothing registered.
    for (const endpoint of resolveOpenAICompatibleEndpoints({
      baseUrl: options.openaiCompatibleBaseUrl,
      endpoints: options.openaiCompatibleEndpoints
    })) {
      providers[endpoint.providerId] = new OpenAICompatibleProvider({
        id: endpoint.providerId,
        baseUrl: endpoint.baseUrl,
        keyEnv: endpoint.keyEnv,
        streamUsage: endpoint.streamUsage,
        presetId: endpoint.presetId
      });
    }
  }

  if (options.enableChatgptWebProvider) {
    providers[CHATGPT_WEB_PROVIDER_ID] = new ChatgptWebProvider({
      baseUrl: options.chatgptWebBaseUrl,
      fetch: options.chatgptWebFetch,
      browserTransport: options.chatgptWebBrowserTransport,
      browserReady: options.chatgptWebBrowserReady,
      userAgent: options.chatgptWebUserAgent,
      deviceId: options.chatgptWebDeviceId
    });
  }

  if (options.enableGeminiWebProvider) {
    providers[GEMINI_WEB_PROVIDER_ID] = new GeminiWebProvider({
      baseUrl: options.geminiWebBaseUrl,
      fetch: options.geminiWebFetch,
      browserTransport: options.geminiWebBrowserTransport,
      browserReady: options.geminiWebBrowserReady,
      userAgent: options.geminiWebUserAgent
    });
  }

  return providers;
}

function extractResponsesOutputText(output: Array<{ content?: Array<{ type?: string; text?: string }> }> = []): string {
  return output
    .flatMap((item) => item.content ?? [])
    .filter((content) => content.type === 'output_text' && content.text)
    .map((content) => content.text)
    .join('');
}

/**
 * Responses `function_call` output items → hub toolCalls (OpenAI chat shape,
 * correlated by `call_id` — the id clients echo back). Missing name/arguments
 * degrade to empty strings so downstream consumers never see undefined.
 */
function extractResponsesToolCalls(
  output: Array<{ type?: string; call_id?: string; name?: string; arguments?: string }> = []
): ProviderToolCall[] {
  return output
    .filter((item) => item.type === 'function_call')
    .map((item) => ({
      id: item.call_id ?? '',
      type: 'function' as const,
      function: { name: item.name ?? '', arguments: item.arguments ?? '' }
    }));
}

function compactRequestBody(body: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(body).filter(([, value]) => value !== undefined));
}

function supportsImageResponseFormat(model: string): boolean {
  return !model.startsWith('gpt-image-') && model !== 'chatgpt-image-latest';
}

function normalizeOpenAIImagesResponse(data: unknown) {
  const value = isRecord(data) ? data : {};
  const images = Array.isArray(value.data) ? value.data : [];

  return {
    created: typeof value.created === 'number' ? value.created : Math.floor(Date.now() / 1000),
    data: images
      .filter(isRecord)
      .map((image) => ({
        ...(typeof image.url === 'string' ? { url: image.url } : {}),
        ...(typeof image.b64_json === 'string' ? { b64_json: image.b64_json } : {}),
        ...(typeof image.revised_prompt === 'string' ? { revised_prompt: image.revised_prompt } : {})
      }))
  };
}

function createOpenAIHeaders(credential: ProviderCredential | undefined): Record<string, string> {
  return {
    authorization: `Bearer ${credential?.value ?? ''}`,
    'content-type': 'application/json'
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Body shared by `messages` and `streamMessages` — identical fields and key
 * order, `stream: true` only on the streaming surface. OAuth credentials get
 * the Claude Code system wrap, mirroring `createAnthropicHeaders`'s branch.
 */
function createAnthropicMessageBody(
  request: ProviderAnthropicMessageRequest,
  options: { stream?: boolean } = {}
): Record<string, unknown> {
  const isOAuth = request.credential?.type === 'oauth';
  return {
    model: request.providerModel,
    max_tokens: request.maxTokens,
    ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
    ...(request.thinking !== undefined ? { thinking: request.thinking } : {}),
    ...(request.outputConfig !== undefined ? { output_config: request.outputConfig } : {}),
    ...(request.tools ? { tools: request.tools } : {}),
    ...(request.toolChoice ? { tool_choice: request.toolChoice } : {}),
    system: isOAuth ? wrapOAuthSystemPrompt(request.system) : request.system,
    messages: request.messages,
    ...(options.stream ? { stream: true } : {})
  };
}

function createAnthropicHeaders(credential: ProviderCredential | undefined): Record<string, string> {
  if (credential?.type === 'oauth') {
    return {
      authorization: `Bearer ${credential.value}`,
      'anthropic-version': '2023-06-01',
      'anthropic-beta': OAUTH_BETA_HEADERS,
      accept: 'application/json',
      'content-type': 'application/json',
      'user-agent': 'claude-cli/2.1.75',
      'x-app': 'cli'
    };
  }

  return {
    'x-api-key': credential?.value ?? '',
    'anthropic-version': '2023-06-01',
    'content-type': 'application/json'
  };
}

function wrapOAuthSystemPrompt(system: ProviderAnthropicMessageRequest['system']) {
  const prefix = { type: 'text' as const, text: CLAUDE_CODE_SYSTEM_PREFIX };
  const blocks = Array.isArray(system)
    ? system.filter((block) => block.text.trim().length > 0)
    : system?.trim()
      ? [{ type: 'text' as const, text: system }]
      : [];

  if (blocks[0]?.text === CLAUDE_CODE_SYSTEM_PREFIX) {
    return blocks;
  }

  return [prefix, ...blocks];
}
