import {
  AuthError,
  InvalidRequestError,
  ModelNotFoundError,
  ProviderDisabledError,
  ProviderUnavailableError,
  UnsupportedOperationError
} from './errors.js';
import { LocalApiKeyAuthenticator } from './auth.js';
import { EnvCredentialStore } from './credentials.js';
import { createDefaultModelRegistry, StaticModelRegistry } from './models.js';
import { ZAI_WEB_PROVIDER_ID, createDefaultProviders, isChatOrImageModelId } from './providers.js';
import { openaiChunksToAnthropicEvents } from './openai-to-anthropic-stream.js';
import {
  anthropicMessagesCarryAudio,
  chatMessagesHaveAudio,
  flattenChatMessagesForTextProviders,
  normalizeChatRequestMessages,
  responsesInputCarriesAudio
} from './chat-content-parts.js';
import {
  anthropicMessagesToChatMessages,
  anthropicToolChoiceToOpenAi,
  anthropicToolsToOpenAiTools,
  toolCallsToAnthropicToolUseBlocks
} from './anthropic-chat-bridge.js';
import {
  chatChunksToResponsesEvents,
  chatToolCallsToResponsesOutputItems,
  responsesInputToChatMessages,
  responsesToolChoiceToChatToolChoice,
  responsesToolsToChatTools
} from './responses-events.js';
import { QWEN_WEB_PROVIDER_ID } from './qwen-web-provider.js';
import { QWENCLOUD_PROVIDER_ID } from './qwencloud-provider.js';
import { QWENCLOUD_WEB_PROVIDER_ID } from './qwencloud-web-provider.js';
import { DEEPSEEK_PROVIDER_ID } from './deepseek-provider.js';
import { MIMO_PROVIDER_ID } from './mimo-provider.js';
import { OPENROUTER_PROVIDER_ID } from './openrouter-provider.js';
import { GROK_PROVIDER_ID } from './grok-provider.js';
import { KIMI_CURATED_MODELS, KIMI_PROVIDER_ID } from './kimi-provider.js';
import { QODER_CURATED_MODELS, QODER_PROVIDER_ID } from './qoder-provider.js';
import { HUNYUAN_CURATED_MODELS, HUNYUAN_PROVIDER_ID } from './hunyuan-provider.js';
import { MINIMAX_CURATED_MODELS, MINIMAX_PROVIDER_ID } from './minimax-provider.js';
import {
  MINIMAX_TOKEN_PLAN_CURATED_MODELS,
  MINIMAX_TOKEN_PLAN_PROVIDER_ID
} from './minimax-token-plan-provider.js';
import { MISTRAL_CURATED_MODELS, MISTRAL_PROVIDER_ID } from './mistral-provider.js';
import { COHERE_CURATED_MODELS, COHERE_PROVIDER_ID } from './cohere-provider.js';
import { PERPLEXITY_CURATED_MODELS, PERPLEXITY_PROVIDER_ID } from './perplexity-provider.js';
import { NVIDIA_CURATED_MODELS, NIM_PROVIDER_ID } from './nim-provider.js';
import {
  filterOpenAICompatibleModelIds,
  isOpenAICompatibleProviderId,
  resolveOpenAICompatibleEndpoints
} from './openai-compatible-provider.js';
import { CHATGPT_WEB_PROVIDER_ID } from './chatgpt-web-provider.js';
import { GEMINI_WEB_PROVIDER_ID } from './gemini-web-provider.js';
import { GeminiProvider, GEMINI_PROVIDER_ID } from './gemini-provider.js';
import { ZaiProvider, ZAI_PROVIDER_ID } from './zai-provider.js';
import type {
  AggregatorOptions,
  AnthropicMessageRequest,
  AnthropicMessageResponse,
  AnthropicSystemPrompt,
  AuthenticatedRequest,
  ChatMessage,
  CredentialStore,
  ModelDefinition,
  ModelRegistry,
  OpenAIChatCompletionRequest,
  OpenAIChatCompletionResponse,
  OpenAIImageEditRequest,
  OpenAIImageGenerationRequest,
  OpenAIImagesResponse,
  OpenAIModelList,
  OpenAIResponseObject,
  OpenAIResponseRequest,
  OpenAISpeechRequest,
  OpenAITranscriptionRequest,
  OpenAITranscriptionResponse,
  ProviderAdapter,
  ProviderChatCompletionRequest,
  ProviderCredential,
  ProviderId,
  ProviderKeyStatus,
  ProviderSpeechResult,
  ProviderTextResult,
  ProviderToolCall,
  GatewayAuthenticator,
  ProviderStreamEvent,
  ResponsesOutputItem
} from './types.js';

const DEFAULT_OPENAI_IMAGE_MODEL = 'openai/gpt-image-1-mini';

// Audio-round defaults (audio roadmap Phase 0): the campaign's DEFAULT_*
// constants land here, the images precedent. Voice `alloy` + format `mp3`
// mirror api.openai.com's own defaults so a body of just `{input}` works.
const DEFAULT_SPEECH_MODEL = 'openai/gpt-4o-mini-tts';
const DEFAULT_SPEECH_VOICE = 'alloy';
const DEFAULT_SPEECH_FORMAT = 'mp3';
const DEFAULT_TRANSCRIPTION_MODEL = 'openai/whisper-1';
const DEFAULT_TRANSCRIPTION_FORMAT = 'json';

/**
 * The chat-completion response message as the gateway emits it: `tool_calls`
 * ride beside `content` when the provider returned any. The served OpenAPI
 * schema documents the field; the core TS interface predates tools, so the
 * extra capability is typed here instead of widening the shared interface.
 */
type GatewayChatResponseMessage = OpenAIChatCompletionResponse['choices'][number]['message'] & {
  tool_calls?: ProviderToolCall[];
};

/**
 * `content_filter` is legal OpenAI protocol that the gateway's response union
 * predates; a provider's content_filter finish passes through verbatim.
 */
type GatewayChatFinishReason = OpenAIChatCompletionResponse['choices'][number]['finish_reason'];

/**
 * Audio-input connectors (Part C PC-4): the gate's error names them so a
 * misdirected audio request points at working lanes. The compat lane is
 * preset-conditional (C-3): its deepinfra + siliconflow presets + custom
 * self-hosted hosts carry dialects; the other ten presets do not.
 */
const AUDIO_INPUT_CONNECTORS =
  'openai, openrouter, mistral, qwencloud, mimo, nim, openai-compatible (deepinfra + siliconflow presets + custom self-hosted hosts)';

function audioInputGateError(providerModel: string): UnsupportedOperationError {
  return new UnsupportedOperationError(
    `audio-input on "${providerModel}" — this connector has no chat-audio dialect, so audio content parts are never ` +
      `forwarded (silently-dropped audio is pre-empted here, not discovered by you). Audio-input connectors today: ` +
      `${AUDIO_INPUT_CONNECTORS}. See docs/AUDIO-ROADMAP.md Part C.`
  );
}

/**
 * The chat surface's Part C pipeline steps, shared by createChatCompletion
 * and streamChatCompletion: boundary-normalize content parts (three client
 * audio shapes → the internal audio part), honest-400 the audio-OUTPUT
 * request keys (PC-7 — they would otherwise be silently dropped), gate audio
 * on connectors without a dialect (PC-4), and flatten text-parts arrays for
 * dialect-less providers so legacy providers still see plain strings (PC-2).
 */
function prepareChatMessagesForProvider(
  body: OpenAIChatCompletionRequest,
  provider: ProviderAdapter,
  providerModel: string
): ChatMessage[] {
  const extras = body as unknown as Record<string, unknown>;
  if (extras.modalities !== undefined || extras.audio !== undefined) {
    throw new InvalidRequestError(
      'Audio OUTPUT chat is not supported v1 (the `modalities` and `audio` request keys) — the TTS surface ' +
        'POST /v1/audio/speech covers speech generation end-to-end. See docs/AUDIO-ROADMAP.md Part C (decision PC-7).'
    );
  }

  const messages = normalizeChatRequestMessages(body.messages);
  if (chatMessagesHaveAudio(messages) && !provider.supportsAudioInput) {
    throw audioInputGateError(providerModel);
  }
  return provider.supportsAudioInput ? messages : flattenChatMessagesForTextProviders(messages);
}

export const DYNAMIC_MODEL_TTL_MS = 60_000;

export class Aggregator {
  private readonly registry: ModelRegistry;
  private readonly providers: Partial<Record<string, ProviderAdapter>>;
  private readonly credentialStore: CredentialStore;
  private readonly gatewayAuthenticator: GatewayAuthenticator;
  private readonly dynamicModelProviders: ProviderId[];
  private readonly dynamicModelsNow: () => number;
  private dynamicModels: ModelDefinition[] = [];
  /** Last good listing per dynamic provider; a flake keeps the previous entry set. */
  private readonly dynamicModelSnapshots = new Map<ProviderId, ModelDefinition[]>();
  private dynamicModelsFetchedAt = 0;
  private dynamicModelsRefresh?: Promise<void>;
  /** Runtime enable/disable overrides; absent entry = env-flag default. */
  private providerEnabledOverrides: Map<string, boolean>;

  constructor(options: AggregatorOptions = {}) {
    this.registry = Array.isArray(options.registry)
      ? new StaticModelRegistry(options.registry)
      : (options.registry ??
        createDefaultModelRegistry({
          enableCodexProvider: options.enableCodexProvider,
          enableOpenAISubscriptionProvider: options.enableOpenAISubscriptionProvider,
          enableOpenAISubscriptionImageProvider: options.enableOpenAISubscriptionImageProvider,
          enableZaiSubscriptionProvider: options.enableZaiSubscriptionProvider,
          enableZaiWebProvider: options.enableZaiWebProvider,
          enableQwenWebProvider: options.enableQwenWebProvider,
          enableChatgptWebProvider: options.enableChatgptWebProvider,
          enableGeminiWebProvider: options.enableGeminiWebProvider,
          enableQwencloudProvider: options.enableQwencloudProvider,
          enableQwencloudWebProvider: options.enableQwencloudWebProvider,
          enableDeepseekProvider: options.enableDeepseekProvider,
          enableDeepseekWebProvider: options.enableDeepseekWebProvider,
          enableMimoProvider: options.enableMimoProvider,
          enableMimoWebProvider: options.enableMimoWebProvider,
          enableOpenrouterProvider: options.enableOpenrouterProvider,
          enableGrokProvider: options.enableGrokProvider,
          enableGrokWebProvider: options.enableGrokWebProvider,
          enableKimiProvider: options.enableKimiProvider,
          enableKimiWebProvider: options.enableKimiWebProvider,
          enableQoderProvider: options.enableQoderProvider,
          enableQoderWebProvider: options.enableQoderWebProvider,
          enableHunyuanProvider: options.enableHunyuanProvider,
          enableMinimaxProvider: options.enableMinimaxProvider,
          enableMinimaxTokenPlanProvider: options.enableMinimaxTokenPlanProvider,
          enableMinimaxWebProvider: options.enableMinimaxWebProvider,
          enableMistralProvider: options.enableMistralProvider,
          enableCohereProvider: options.enableCohereProvider,
          enablePerplexityProvider: options.enablePerplexityProvider,
          enableNvidiaProvider: options.enableNvidiaProvider,
          enableGeminiProvider: options.enableGeminiProvider,
          enableZaiProvider: options.enableZaiProvider,
          enableOpenaiCompatibleProvider: options.enableOpenaiCompatibleProvider,
          openaiCompatibleBaseUrl: options.openaiCompatibleBaseUrl,
          openaiCompatibleEndpoints: options.openaiCompatibleEndpoints
        }));
    this.gatewayAuthenticator =
      options.gatewayAuthenticator ?? new LocalApiKeyAuthenticator(options.gatewayApiKeys);
    this.providers = {
      ...createDefaultProviders({
        enableCodexProvider: options.enableCodexProvider,
        enableOpenAISubscriptionProvider: options.enableOpenAISubscriptionProvider,
        enableOpenAISubscriptionImageProvider: options.enableOpenAISubscriptionImageProvider,
        enableZaiSubscriptionProvider: options.enableZaiSubscriptionProvider,
        enableZaiWebProvider: options.enableZaiWebProvider,
        zaiWebBaseUrl: options.zaiWebBaseUrl,
        zaiWebChatTokenSource: options.zaiWebChatTokenSource,
        enableQwenWebProvider: options.enableQwenWebProvider,
        qwenWebBaseUrl: options.qwenWebBaseUrl,
        qwenWebBaxiaTokenSource: options.qwenWebBaxiaTokenSource,
        enableChatgptWebProvider: options.enableChatgptWebProvider,
        chatgptWebBaseUrl: options.chatgptWebBaseUrl,
        chatgptWebFetch: options.chatgptWebFetch,
        chatgptWebBrowserTransport: options.chatgptWebBrowserTransport,
        chatgptWebBrowserReady: options.chatgptWebBrowserReady,
        chatgptWebUserAgent: options.chatgptWebUserAgent,
        chatgptWebDeviceId: options.chatgptWebDeviceId,
        enableGeminiWebProvider: options.enableGeminiWebProvider,
        geminiWebBaseUrl: options.geminiWebBaseUrl,
        geminiWebFetch: options.geminiWebFetch,
        geminiWebBrowserTransport: options.geminiWebBrowserTransport,
        geminiWebBrowserReady: options.geminiWebBrowserReady,
        geminiWebUserAgent: options.geminiWebUserAgent,
        enableQwencloudProvider: options.enableQwencloudProvider,
        qwencloudOpenaiBaseUrl: options.qwencloudOpenaiBaseUrl,
        qwencloudAnthropicBaseUrl: options.qwencloudAnthropicBaseUrl,
        enableQwencloudWebProvider: options.enableQwencloudWebProvider,
        qwencloudWebBaseUrl: options.qwencloudWebBaseUrl,
        qwencloudWebFetch: options.qwencloudWebFetch,
        qwencloudWebBaxiaTokenSource: options.qwencloudWebBaxiaTokenSource,
        enableDeepseekProvider: options.enableDeepseekProvider,
        deepseekBaseUrl: options.deepseekBaseUrl,
        deepseekAnthropicBaseUrl: options.deepseekAnthropicBaseUrl,
        enableDeepseekWebProvider: options.enableDeepseekWebProvider,
        deepseekWebBaseUrl: options.deepseekWebBaseUrl,
        deepseekWebFetch: options.deepseekWebFetch,
        enableMimoProvider: options.enableMimoProvider,
        mimoBaseUrl: options.mimoBaseUrl,
        enableMimoWebProvider: options.enableMimoWebProvider,
        mimoWebBaseUrl: options.mimoWebBaseUrl,
        mimoWebFetch: options.mimoWebFetch,
        mimoWebOnSessionMinted: options.mimoWebOnSessionMinted,
        enableOpenrouterProvider: options.enableOpenrouterProvider,
        openrouterBaseUrl: options.openrouterBaseUrl,
        enableGrokProvider: options.enableGrokProvider,
        grokBaseUrl: options.grokBaseUrl,
        enableGrokWebProvider: options.enableGrokWebProvider,
        grokWebBaseUrl: options.grokWebBaseUrl,
        grokWebFetch: options.grokWebFetch,
        grokWebBrowserTransport: options.grokWebBrowserTransport,
        grokWebBrowserReady: options.grokWebBrowserReady,
        enableKimiProvider: options.enableKimiProvider,
        kimiBaseUrl: options.kimiBaseUrl,
        kimiAnthropicBaseUrl: options.kimiAnthropicBaseUrl,
        enableKimiWebProvider: options.enableKimiWebProvider,
        kimiWebBaseUrl: options.kimiWebBaseUrl,
        kimiWebFetch: options.kimiWebFetch,
        kimiWebOnTokenRefreshed: options.kimiWebOnTokenRefreshed,
        enableQoderProvider: options.enableQoderProvider,
        qoderBaseUrl: options.qoderBaseUrl,
        enableQoderWebProvider: options.enableQoderWebProvider,
        qoderWebBaseUrl: options.qoderWebBaseUrl,
        qoderWebOpenapiBaseUrl: options.qoderWebOpenapiBaseUrl,
        qoderWebFetch: options.qoderWebFetch,
        enableHunyuanProvider: options.enableHunyuanProvider,
        hunyuanBaseUrl: options.hunyuanBaseUrl,
        enableMinimaxProvider: options.enableMinimaxProvider,
        minimaxBaseUrl: options.minimaxBaseUrl,
        minimaxAnthropicBaseUrl: options.minimaxAnthropicBaseUrl,
        enableMinimaxTokenPlanProvider: options.enableMinimaxTokenPlanProvider,
        minimaxTokenPlanBaseUrl: options.minimaxTokenPlanBaseUrl,
        minimaxTokenPlanAnthropicBaseUrl: options.minimaxTokenPlanAnthropicBaseUrl,
        minimaxTokenPlanRemainsUrl: options.minimaxTokenPlanRemainsUrl,
        enableMinimaxWebProvider: options.enableMinimaxWebProvider,
        minimaxWebBaseUrl: options.minimaxWebBaseUrl,
        minimaxWebFetch: options.minimaxWebFetch,
        minimaxWebOnTokenRefreshed: options.minimaxWebOnTokenRefreshed,
        enableMistralProvider: options.enableMistralProvider,
        mistralBaseUrl: options.mistralBaseUrl,
        enableCohereProvider: options.enableCohereProvider,
        cohereBaseUrl: options.cohereBaseUrl,
        enablePerplexityProvider: options.enablePerplexityProvider,
        perplexityBaseUrl: options.perplexityBaseUrl,
        enableNvidiaProvider: options.enableNvidiaProvider,
        nvidiaBaseUrl: options.nvidiaBaseUrl,
        enableGeminiProvider: options.enableGeminiProvider,
        geminiBaseUrl: options.geminiBaseUrl,
        enableZaiProvider: options.enableZaiProvider,
        zaiBaseUrl: options.zaiBaseUrl,
        enableOpenaiCompatibleProvider: options.enableOpenaiCompatibleProvider,
        openaiCompatibleBaseUrl: options.openaiCompatibleBaseUrl,
        openaiCompatibleEndpoints: options.openaiCompatibleEndpoints
      }),
      ...options.providers
    };
    this.credentialStore = options.credentialStore ?? new EnvCredentialStore();
    this.dynamicModelProviders = options.dynamicModelProviders ?? [
      'openai',
      'anthropic',
      ZAI_WEB_PROVIDER_ID,
      QWEN_WEB_PROVIDER_ID,
      CHATGPT_WEB_PROVIDER_ID,
      GEMINI_WEB_PROVIDER_ID,
      QWENCLOUD_PROVIDER_ID,
      DEEPSEEK_PROVIDER_ID,
      MIMO_PROVIDER_ID,
      OPENROUTER_PROVIDER_ID,
      GROK_PROVIDER_ID,
      KIMI_PROVIDER_ID,
      QODER_PROVIDER_ID,
      // No QODER_WEB_PROVIDER_ID here on purpose (kimi-web precedent): the
      // live-verified wire-key statics are the catalog (live /model/list
      // 2026-10-21 confirmed the set; a dynamic sync would add drift without
      // display-name/reasoning metadata the statics already carry).
      HUNYUAN_PROVIDER_ID,
      MINIMAX_PROVIDER_ID,
      MINIMAX_TOKEN_PLAN_PROVIDER_ID,
      MISTRAL_PROVIDER_ID,
      COHERE_PROVIDER_ID,
      PERPLEXITY_PROVIDER_ID,
      NIM_PROVIDER_ID,
      GEMINI_PROVIDER_ID,
      // No ZAI_PROVIDER_ID here on purpose: the zai connector has no listModels (the upstream /api/paas/v4/models lists only the chat fleet — statics are the catalog), so a dynamic sync has nothing to fetch.
      ...(options.enableOpenaiCompatibleProvider
        ? resolveOpenAICompatibleEndpoints({
            baseUrl: options.openaiCompatibleBaseUrl,
            endpoints: options.openaiCompatibleEndpoints
          }).map((endpoint) => endpoint.providerId)
        : []),
      'codex',
      'openai-subscription'
    ];
    this.dynamicModelsNow = options.now ?? Date.now;
    this.providerEnabledOverrides = new Map(
      Object.entries(options.providerEnabledOverrides ?? {})
    );

    if (this.dynamicModelProviders.length > 0) {
      void this.refreshDynamicModels().catch(() => {});
    }
  }

  listModels(): ModelDefinition[] {
    if (this.dynamicModelProviders.length > 0) {
      void this.refreshDynamicModels().catch(() => {});
    }

    const registryModels = this.registry.list();
    const extras = this.dynamicModels.filter(
      (entry) => !overlapsCuratedModel(registryModels, entry)
    );

    return this.filterDisabledProviders([...registryModels, ...extras]);
  }

  /** Replaces the full runtime override map (the caller owns persistence). */
  setProviderEnabledOverrides(overrides: Record<string, boolean>): void {
    this.providerEnabledOverrides = new Map(Object.entries(overrides));
  }

  /** Snapshot of the current runtime overrides, keyed by provider id. */
  getProviderEnabledOverrides(): Record<string, boolean> {
    return Object.fromEntries(this.providerEnabledOverrides);
  }

  /** Whether a provider is switched off at runtime (env-opted-out ≠ this). */
  isProviderRuntimeDisabled(provider: string): boolean {
    return this.providerEnabledOverrides.get(provider) === false;
  }

  private filterDisabledProviders(models: ModelDefinition[]): ModelDefinition[] {
    if (this.providerEnabledOverrides.size === 0) {
      return models;
    }
    return models.filter((model) => !this.isProviderRuntimeDisabled(model.provider));
  }

  findModel(model: string): ModelDefinition | undefined {
    return this.registry.resolve(model) ?? this.resolveDynamicModel(model);
  }

  /**
   * Re-fetches the model catalogs of dynamic providers (e.g. the GLM-Free-API
   * sidecar's live list). Failures keep the previous snapshot; the static
   * registry is always served regardless.
   */
  async refreshDynamicModels(): Promise<void> {
    if (this.dynamicModelsRefresh) {
      return this.dynamicModelsRefresh;
    }

    if (this.dynamicModelsNow() - this.dynamicModelsFetchedAt < DYNAMIC_MODEL_TTL_MS) {
      return;
    }

    this.dynamicModelsRefresh = (async () => {
      for (const providerId of this.dynamicModelProviders) {
        const provider = this.providers[providerId];

        if (!provider?.listModels) {
          continue;
        }

        try {
          const credential = await this.getProviderCredential(providerId);
          let providerModels = await provider.listModels({ credential });

          // api.openai.com's /models includes everything; keep the catalog to
          // chat + image families. Other OpenAI-protocol endpoints (the
          // zai-web sidecar) curate their own lists.
          if (providerId === 'openai') {
            providerModels = providerModels.filter(isChatOrImageModelId);
          }
          // QwenCloud's /models mixes in image/audio/realtime playgrounds
          // this provider cannot serve over chat completions. The omni chat
          // ids drop here too (Part C PC-5: audio-input ids are curated
          // statics ONLY, carrying the audioInput signal).
          if (providerId === QWENCLOUD_PROVIDER_ID) {
            providerModels = providerModels.filter(
              (id) => !/image|audio|tts|realtime|omni|embedding|video/i.test(id)
            );
          }
          // DeepSeek's /models still lists accepted-but-retired legacy ids
          // (deepseek-v4-flash family); they are served by V4.1-Flash anyway,
          // so keep the dynamic catalog to the current names.
          if (providerId === DEEPSEEK_PROVIDER_ID) {
            providerModels = providerModels.filter(
              (id) => !/image|audio|tts|realtime|embedding|video/i.test(id) && !/^deepseek-v4-flash/.test(id)
            );
          }
          // MiMo's /models still lists the V2.5 series ("Offline Soon") plus
          // asr/tts voices; requesting stale ids risks upstream enforcement,
          // so keep the dynamic catalog to the curated V2.6 chat ids.
          if (providerId === MIMO_PROVIDER_ID) {
            providerModels = providerModels.filter((id) =>
              /^(mimo-v2\.6-flash|mimo-v2\.6-pro|mimo-v2\.6-pro-ultraspeed)$/.test(id)
            );
          }
          // OpenRouter's ~460-model catalog rides a single /chat/completions
          // surface, so image-output models (the Gemini "nano banana" family,
          // gpt-5-image) serve through this connector — keep them, like the
          // openai filter keeps image ids; the playground classifies image
          // support from the id. Audio-MARKETED families (audio/tts/realtime
          // plus the Part C audio-input set: omni/voxtral/inkling/muse-/
          // perceptron/jev-router/mimo-v2) stay out of the dynamic catalog —
          // audio-input chat ids are curated statics ONLY (Part C PC-5), so
          // an id advertising audio never routes without a dialect entry.
          // General multimodal fleets that merely ACCEPT audio (google gemini,
          // openrouter/auto) remain in the text catalog.
          if (providerId === OPENROUTER_PROVIDER_ID) {
            providerModels = providerModels.filter(
              (id) =>
                !/audio|tts|realtime|embedding|video|omni|voxtral|inkling|muse-|perceptron|jev-router|mimo-v2/i.test(
                  id
                )
            );
          }
          // xAI's /models mixes in the Imagine image/video and voice families,
          // which this chat-completions connector cannot serve.
          if (providerId === GROK_PROVIDER_ID) {
            providerModels = providerModels.filter(
              (id) => !/imagine|image|voice|audio|tts|realtime|embedding|video/i.test(id)
            );
          }
          // Moonshot's /models also lists the previous-gen kimi-k2.6 next to
          // the curated trio (verified 2026-10-01); keep the dynamic catalog
          // to the curated ids so legacy/un-curated churn never routes.
          if (providerId === KIMI_PROVIDER_ID) {
            providerModels = providerModels.filter((id) => KIMI_CURATED_MODELS.includes(id));
          }
          // Qoder's Forward-API model surface is unprobed hermetic — keep the
          // dynamic catalog to the curated tier keys until a live-verified
          // round widens the set (roadmap Part B §13).
          if (providerId === QODER_PROVIDER_ID) {
            providerModels = providerModels.filter((id) => QODER_CURATED_MODELS.includes(id));
          }
          // TokenHub's /models mixes in translation-only (hy-mt2-*) and
          // roleplay (hy-role / hunyuan-role-*) families; keep the dynamic
          // catalog to the curated chat ids so specialized ids never route.
          if (providerId === HUNYUAN_PROVIDER_ID) {
            providerModels = providerModels.filter((id) => HUNYUAN_CURATED_MODELS.includes(id));
          }
          // MiniMax's /models (live 2026-10-02: 8 ids, canonical casing
          // capitalized) mixes in the still-listed M2/M2.1/M2.5 generations
          // and the highspeed variants; keep the dynamic catalog to the
          // curated exact-cased pair so churn/legacy ids never route.
          if (providerId === MINIMAX_PROVIDER_ID) {
            providerModels = providerModels.filter((id) => MINIMAX_CURATED_MODELS.includes(id));
          }
          // The Token Plan twin keeps the PAYG pair plus MiniMax-M3.1-Flash
          // (curated 2026-10-06 as the Token-Plan-only -Preview id, appended
          // by listModels because /models never listed it; upstream renamed
          // it and the 2026-11-04 M4 sweep found the stable id listed on
          // BOTH plans' /models, so the append retired and the allowlist
          // filters the native listing); every other id from the shared
          // catalog stays on the PAYG connector.
          if (providerId === MINIMAX_TOKEN_PLAN_PROVIDER_ID) {
            providerModels = providerModels.filter((id) =>
              MINIMAX_TOKEN_PLAN_CURATED_MODELS.includes(id)
            );
          }
          // Mistral's /models mixes the current generalist pair with every
          // deprecated generation (Magistral/Devstral/Pixtral families, dated
          // legacy ids); keep the dynamic catalog to the curated chat ids so
          // deprecated/un-curated ids never route.
          if (providerId === MISTRAL_PROVIDER_ID) {
            providerModels = providerModels.filter((id) => MISTRAL_CURATED_MODELS.includes(id));
          }
          // Cohere's /models lists the whole surviving catalog (Command A
          // family + specialist vision/translate siblings, the r7b small,
          // the r/r-plus pair, Aya line, plus every embed/rerank/parse/
          // transcribe entry); keep the dynamic catalog to the curated chat
          // trio so non-chat and un-curated ids never route.
          if (providerId === COHERE_PROVIDER_ID) {
            providerModels = providerModels.filter((id) => COHERE_CURATED_MODELS.includes(id));
          }
          // Perplexity's /models lists 52 cross-vendor slugs (anthropic/*,
          // openai/*, google/*, xai/* plus perplexity/sonar and
          // perplexity/deepseek-v4-pro-0813); keep the dynamic catalog to the
          // curated open-weight quartet.
          if (providerId === PERPLEXITY_PROVIDER_ID) {
            providerModels = providerModels.filter((id) =>
              (PERPLEXITY_CURATED_MODELS as readonly string[]).includes(id)
            );
          }
          // NIM's /models is public and mixes ~80 multi-vendor ids (guard
          // models, embedders, rerankers, video/ocr adapters, legacy
          // generations) with the Nemotron chat pair; keep the dynamic
          // catalog to the curated ids so non-chat ids never route.
          if (providerId === NIM_PROVIDER_ID) {
            providerModels = providerModels.filter((id) => NVIDIA_CURATED_MODELS.includes(id));
          }
          // Generic bring-any-endpoint surface (bare id + every
          // openai-compatible:<name> endpoint): trust the host's live
          // catalog minus non-chat families (embedders, speech, image/video
          // generation, moderation guards) — permissive like openrouter;
          // the preset-curated statics in models.ts are the cold-start.
          if (isOpenAICompatibleProviderId(providerId)) {
            providerModels = filterOpenAICompatibleModelIds(providerModels);
          }

          this.dynamicModelSnapshots.set(
            providerId,
            providerModels.map((providerModel) => ({
              id: `${providerId}/${providerModel}`,
              provider: providerId,
              providerModel
            }))
          );
        } catch {
          // Dynamic catalog is best-effort: a transient listing failure keeps
          // this provider's last good snapshot instead of wiping its models.
        }
      }

      this.dynamicModels = this.dynamicModelProviders.flatMap(
        (providerId) => this.dynamicModelSnapshots.get(providerId) ?? []
      );
      this.dynamicModelsFetchedAt = this.dynamicModelsNow();
    })().finally(() => {
      this.dynamicModelsRefresh = undefined;
    });

    return this.dynamicModelsRefresh;
  }

  getProvider(id: string): ProviderAdapter | undefined {
    return this.providers[id];
  }

  /**
   * Per-key credit/usage snapshot for providers that expose one (OpenRouter's
   * GET /api/v1/key). Undefined when the provider has no key-status surface.
   */
  async keyStatus(providerId: string): Promise<ProviderKeyStatus | undefined> {
    const provider = this.providers[providerId];
    if (!provider?.keyStatus) {
      return undefined;
    }

    const credential = await this.getProviderCredential(providerId);
    return provider.keyStatus({ credential });
  }

  listOpenAIModels(): OpenAIModelList {
    return {
      object: 'list',
      data: this.listModels().map((model) => ({
        id: model.id,
        object: 'model',
        created: 0,
        owned_by: model.provider
      }))
    };
  }

  async createChatCompletion(
    request: AuthenticatedRequest<OpenAIChatCompletionRequest>
  ): Promise<OpenAIChatCompletionResponse> {
    await this.assertAuthenticated(request.authToken);
    const model = this.resolveModel(request.body.model);
    const provider = this.resolveProvider(model);

    // Capability gate, before any mapping: providers without end-to-end tool
    // support get an honest 400 instead of silently dropped tools.
    if ((request.body.tools?.length ?? 0) > 0 && !provider.supportsTools) {
      throw new UnsupportedOperationError('tools');
    }

    if (!provider.chatCompletion) {
      throw new UnsupportedOperationError('chat.completions');
    }

    const result = await provider.chatCompletion({
      model: model.providerModel,
      providerModel: model.providerModel,
      credential: await this.getProviderCredential(model.provider),
      messages: prepareChatMessagesForProvider(request.body, provider, model.providerModel),
      temperature: request.body.temperature,
      maxTokens: request.body.max_tokens,
      reasoningEffort: request.body.reasoning_effort,
      serviceTier: request.body.service_tier,
      providerOptions: request.body.provider_options,
      tools: request.body.tools,
      toolChoice: request.body.tool_choice
    });

    const message: GatewayChatResponseMessage = {
      role: 'assistant',
      content: result.content,
      ...(result.toolCalls ? { tool_calls: result.toolCalls } : {})
    };

    return {
      id: result.id,
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: result.model,
      choices: [
        {
          index: 0,
          message,
          finish_reason: (result.finishReason ?? 'stop') as GatewayChatFinishReason
        }
      ],
      ...(result.usage
        ? {
            usage: {
              prompt_tokens: result.usage.inputTokens,
              completion_tokens: result.usage.outputTokens,
              // Audio-input metering (PC-10): providers that upstream-meter
              // audio tokens surface them in OpenAI's detail block.
              ...(result.usage.audioInputTokens !== undefined
                ? { prompt_tokens_details: { audio_tokens: result.usage.audioInputTokens } }
                : {})
            }
          }
        : {})
    };
  }

  async *streamChatCompletion(
    request: AuthenticatedRequest<OpenAIChatCompletionRequest>
  ): AsyncIterable<ProviderStreamEvent> {
    await this.assertAuthenticated(request.authToken);
    const model = this.resolveModel(request.body.model);
    const provider = this.resolveProvider(model);

    // Same capability gate as createChatCompletion, on every branch.
    if ((request.body.tools?.length ?? 0) > 0 && !provider.supportsTools) {
      throw new UnsupportedOperationError('tools');
    }

    if (provider.streamChatCompletion) {
      yield* provider.streamChatCompletion({
        model: model.providerModel,
        providerModel: model.providerModel,
        credential: await this.getProviderCredential(model.provider),
        messages: prepareChatMessagesForProvider(request.body, provider, model.providerModel),
        temperature: request.body.temperature,
        maxTokens: request.body.max_tokens,
        reasoningEffort: request.body.reasoning_effort,
        serviceTier: request.body.service_tier,
        providerOptions: request.body.provider_options,
        tools: request.body.tools,
        toolChoice: request.body.tool_choice
      });
      return;
    }

    if (!provider.chatCompletion) {
      throw new UnsupportedOperationError('chat.completions.stream');
    }

    const response = await this.createChatCompletion(request);
    yield {
      type: 'chat.completion.chunk',
      data: {
        id: response.id,
        object: 'chat.completion.chunk',
        created: response.created,
        model: response.model,
        choices: response.choices.map((choice) => {
          const message = choice.message as GatewayChatResponseMessage;
          return {
            index: choice.index,
            delta: {
              role: message.role,
              content: message.content,
              ...(message.tool_calls ? { tool_calls: message.tool_calls } : {})
            },
            finish_reason: choice.finish_reason
          };
        }),
        ...(response.usage ? { usage: response.usage } : {})
      }
    };
  }

  async createResponse(
    request: AuthenticatedRequest<OpenAIResponseRequest>
  ): Promise<OpenAIResponseObject> {
    await this.assertAuthenticated(request.authToken);
    const model = this.resolveModel(request.body.model);
    const provider = this.resolveProvider(model);

    // Part C surface pin (PC-1): audio input is chat/completions-only —
    // OpenAI's own /v1/responses live-400s input_audio ("Audio input is not
    // available", 2026-10-27); no gateway invention ahead of upstream.
    if (responsesInputCarriesAudio(request.body.input)) {
      throw new InvalidRequestError(
        'Audio input is not available on /v1/responses (OpenAI\'s own Responses API rejects input_audio) — send ' +
          'audio content parts on POST /v1/chat/completions instead. See docs/AUDIO-ROADMAP.md Part C.'
      );
    }

    // Capability gate, before any mapping: providers without end-to-end tool
    // support get an honest 400 instead of silently dropped tools.
    if ((request.body.tools?.length ?? 0) > 0 && !provider.supportsTools) {
      throw new UnsupportedOperationError('responses.tools');
    }

    const result = provider.responses
      ? await provider.responses({
          model: model.providerModel,
          providerModel: model.providerModel,
          credential: await this.getProviderCredential(model.provider),
          input: request.body.input,
          maxOutputTokens: request.body.max_output_tokens,
          tools: request.body.tools,
          toolChoice: request.body.tool_choice,
          reasoningEffort: request.body.reasoning?.effort
        })
      : await this.createResponseViaChat(model, provider, request.body);

    // Shared result mapping for both branches: content leads as one assistant
    // message item, provider tool calls follow as flat function_call items
    // (correlated by call_id — the id clients echo back). The legacy
    // output_text/status fields stay for pre-tools clients.
    const output: ResponsesOutputItem[] = [];
    if (result.content.length > 0) {
      output.push({ type: 'message', role: 'assistant', content: result.content });
    }
    output.push(...chatToolCallsToResponsesOutputItems(result.toolCalls ?? []));

    return {
      id: result.id,
      object: 'response',
      created_at: Math.floor(Date.now() / 1000),
      model: result.model,
      output_text: result.content,
      status: 'completed',
      ...(output.length > 0 ? { output } : {}),
      ...(result.usage
        ? {
            usage: {
              input_tokens: result.usage.inputTokens,
              output_tokens: result.usage.outputTokens
            }
          }
        : {})
    };
  }

  /**
   * Streams `/v1/responses` in three honest branches: native streamResponses
   * passthrough, the spec-101 translated chat-chunk stream for chat-only
   * providers, and — for responses()/chatCompletion()-only providers (codex,
   * openai-subscription) — the buffered result replayed as one minimal
   * created → full-text delta → completed lifecycle. No provider is left
   * without a valid Responses stream.
   */
  async *streamResponse(
    request: AuthenticatedRequest<OpenAIResponseRequest>
  ): AsyncIterable<ProviderStreamEvent> {
    await this.assertAuthenticated(request.authToken);
    const model = this.resolveModel(request.body.model);
    const provider = this.resolveProvider(model);

    // Same audio surface pin as createResponse, before any branch.
    if (responsesInputCarriesAudio(request.body.input)) {
      throw new InvalidRequestError(
        'Audio input is not available on /v1/responses (OpenAI\'s own Responses API rejects input_audio) — send ' +
          'audio content parts on POST /v1/chat/completions instead. See docs/AUDIO-ROADMAP.md Part C.'
      );
    }

    // Same capability gate as createResponse, on every branch.
    if ((request.body.tools?.length ?? 0) > 0 && !provider.supportsTools) {
      throw new UnsupportedOperationError('responses.tools');
    }

    if (provider.streamResponses) {
      yield* provider.streamResponses({
        model: model.providerModel,
        providerModel: model.providerModel,
        credential: await this.getProviderCredential(model.provider),
        input: request.body.input,
        maxOutputTokens: request.body.max_output_tokens,
        tools: request.body.tools,
        toolChoice: request.body.tool_choice,
        reasoningEffort: request.body.reasoning?.effort
      });
      return;
    }

    if (provider.streamChatCompletion) {
      yield* chatChunksToResponsesEvents(
        provider.streamChatCompletion(
          this.buildResponseViaChatRequest(
            model,
            request.body,
            await this.getProviderCredential(model.provider)
          )
        ),
        { model: model.providerModel }
      );
      return;
    }

    if (!provider.responses && !provider.chatCompletion) {
      throw new UnsupportedOperationError('responses.stream');
    }

    const result = await this.createResponse(request);
    yield {
      type: 'response.created',
      data: {
        type: 'response.created',
        response: {
          id: result.id,
          object: 'response',
          created_at: result.created_at,
          status: 'in_progress',
          model: result.model,
          output: [],
          usage: null
        }
      }
    };
    if (result.output_text.length > 0) {
      yield {
        type: 'response.output_text.delta',
        data: {
          type: 'response.output_text.delta',
          item_id: `msg_${crypto.randomUUID()}`,
          output_index: 0,
          content_index: 0,
          delta: result.output_text
        }
      };
    }
    yield {
      type: 'response.completed',
      data: {
        type: 'response.completed',
        response: {
          id: result.id,
          object: 'response',
          created_at: result.created_at,
          status: 'completed',
          model: result.model,
          output: result.output ?? [],
          usage: result.usage ?? null
        }
      }
    };
  }

  async createImageGeneration(
    request: AuthenticatedRequest<OpenAIImageGenerationRequest>
  ): Promise<OpenAIImagesResponse> {
    await this.assertAuthenticated(request.authToken);
    const model = this.resolveModel(request.body.model ?? DEFAULT_OPENAI_IMAGE_MODEL);
    const provider = this.resolveProvider(model);

    if (!provider.imageGeneration) {
      throw new UnsupportedOperationError('images.generations');
    }

    return provider.imageGeneration({
      model: model.providerModel,
      providerModel: model.providerModel,
      credential: await this.getProviderCredential(model.provider),
      prompt: request.body.prompt,
      n: request.body.n,
      size: request.body.size,
      quality: request.body.quality,
      responseFormat: request.body.response_format ?? 'b64_json',
      outputFormat: request.body.output_format
    });
  }

  async createImageEdit(request: AuthenticatedRequest<OpenAIImageEditRequest>): Promise<OpenAIImagesResponse> {
    await this.assertAuthenticated(request.authToken);
    const model = this.resolveModel(request.body.model ?? DEFAULT_OPENAI_IMAGE_MODEL);
    const provider = this.resolveProvider(model);

    if (!provider.imageEdit) {
      throw new UnsupportedOperationError('images.edits');
    }

    return provider.imageEdit({
      model: model.providerModel,
      providerModel: model.providerModel,
      credential: await this.getProviderCredential(model.provider),
      prompt: request.body.prompt,
      image: request.body.image,
      mask: request.body.mask,
      n: request.body.n,
      size: request.body.size,
      quality: request.body.quality,
      responseFormat: request.body.response_format ?? 'b64_json',
      outputFormat: request.body.output_format
    });
  }

  /**
   * TTS dispatch (audio roadmap Part A): raw audio bytes out (decision #4) —
   * the provider returns bytes + content-type and the route streams them with
   * that content-type. Structural gate identical to images: providers without
   * `speechGeneration` get an honest 400.
   */
  async createSpeechGeneration(
    request: AuthenticatedRequest<OpenAISpeechRequest>
  ): Promise<ProviderSpeechResult> {
    await this.assertAuthenticated(request.authToken);
    if (typeof request.body.input !== 'string' || request.body.input.length === 0) {
      throw new InvalidRequestError('input is required and must be a non-empty string');
    }
    const model = this.resolveModel(request.body.model ?? DEFAULT_SPEECH_MODEL);
    const provider = this.resolveProvider(model);

    if (!provider.speechGeneration) {
      throw new UnsupportedOperationError('audio.speech');
    }

    return provider.speechGeneration({
      model: model.providerModel,
      providerModel: model.providerModel,
      credential: await this.getProviderCredential(model.provider),
      input: request.body.input,
      voice: request.body.voice ?? DEFAULT_SPEECH_VOICE,
      responseFormat: request.body.response_format ?? DEFAULT_SPEECH_FORMAT,
      speed: request.body.speed,
      instructions: request.body.instructions
    });
  }

  /**
   * ASR dispatch: JSON out (decision #4), `{text}` minimum. The route parses
   * the multipart upload; the provider re-encodes to its dialect (openai
   * re-wraps multipart, later natives translate).
   */
  async createSpeechTranscription(
    request: AuthenticatedRequest<OpenAITranscriptionRequest>
  ): Promise<OpenAITranscriptionResponse> {
    await this.assertAuthenticated(request.authToken);
    const model = this.resolveModel(request.body.model ?? DEFAULT_TRANSCRIPTION_MODEL);
    const provider = this.resolveProvider(model);

    if (!provider.speechTranscription) {
      throw new UnsupportedOperationError('audio.transcriptions');
    }

    return provider.speechTranscription({
      model: model.providerModel,
      providerModel: model.providerModel,
      credential: await this.getProviderCredential(model.provider),
      file: request.body.file,
      language: request.body.language,
      prompt: request.body.prompt,
      responseFormat: request.body.response_format ?? DEFAULT_TRANSCRIPTION_FORMAT,
      temperature: request.body.temperature
    });
  }

  async createAnthropicMessage(
    request: AuthenticatedRequest<AnthropicMessageRequest>
  ): Promise<AnthropicMessageResponse> {
    await this.assertAuthenticated(request.authToken);
    const model = this.resolveModel(request.body.model);
    const provider = this.resolveProvider(model);

    // Part C surface pin (PC-1): no Anthropic audio content block is served
    // v1 — the error names the audio-capable surface instead.
    if (anthropicMessagesCarryAudio(request.body.messages)) {
      throw new InvalidRequestError(
        'Audio content blocks are not supported on /v1/messages — the gateway serves no Anthropic audio block shape ' +
          'v1. Send audio content parts on POST /v1/chat/completions instead. See docs/AUDIO-ROADMAP.md Part C.'
      );
    }

    // Capability gate, before any mapping, on both branches (native and
    // via-chat emulation share it).
    if ((request.body.tools?.length ?? 0) > 0 && !provider.supportsTools) {
      throw new UnsupportedOperationError('tools');
    }

    const credential = await this.getProviderCredential(model.provider);

    const result = provider.messages
      ? await provider.messages({
          model: model.providerModel,
          providerModel: model.providerModel,
          credential,
          maxTokens: request.body.max_tokens,
          messages: request.body.messages,
          system: request.body.system,
          tools: request.body.tools,
          toolChoice: request.body.tool_choice,
          ...(request.body.thinking !== undefined ? { thinking: request.body.thinking } : {}),
          ...(request.body.output_config !== undefined
            ? { outputConfig: request.body.output_config }
            : {})
        })
      : await this.createAnthropicMessageViaChat(model, provider, request.body, credential);

    // Shared response mapping for both branches: tool calls become tool_use
    // blocks after the text block, and a tool-turn finish maps to tool_use.
    const toolUseBlocks = toolCallsToAnthropicToolUseBlocks(result.toolCalls);
    const stopReason =
      result.finishReason === 'tool_calls' || toolUseBlocks.length > 0
        ? 'tool_use'
        : result.finishReason === 'length'
          ? 'max_tokens'
          : 'end_turn';

    return {
      id: result.id,
      type: 'message',
      role: 'assistant',
      model: result.model,
      content: [{ type: 'text', text: result.content }, ...toolUseBlocks],
      stop_reason: stopReason,
      stop_sequence: null,
      usage: {
        input_tokens: result.usage?.inputTokens ?? 0,
        output_tokens: result.usage?.outputTokens ?? 0
      }
    };
  }

  async *streamAnthropicMessage(
    request: AuthenticatedRequest<AnthropicMessageRequest>
  ): AsyncIterable<ProviderStreamEvent> {
    await this.assertAuthenticated(request.authToken);
    const model = this.resolveModel(request.body.model);
    const provider = this.resolveProvider(model);

    // Same audio surface pin as createAnthropicMessage, before any branch.
    if (anthropicMessagesCarryAudio(request.body.messages)) {
      throw new InvalidRequestError(
        'Audio content blocks are not supported on /v1/messages — the gateway serves no Anthropic audio block shape ' +
          'v1. Send audio content parts on POST /v1/chat/completions instead. See docs/AUDIO-ROADMAP.md Part C.'
      );
    }

    // Capability gate, before any mapping, on ALL branches (native,
    // translated-stream, and buffered replay).
    if ((request.body.tools?.length ?? 0) > 0 && !provider.supportsTools) {
      throw new UnsupportedOperationError('tools');
    }

    if (provider.streamMessages) {
      yield* provider.streamMessages({
        model: model.providerModel,
        providerModel: model.providerModel,
        credential: await this.getProviderCredential(model.provider),
        maxTokens: request.body.max_tokens,
        messages: request.body.messages,
        system: request.body.system,
        tools: request.body.tools,
        toolChoice: request.body.tool_choice,
        ...(request.body.thinking !== undefined ? { thinking: request.body.thinking } : {}),
        ...(request.body.output_config !== undefined
          ? { outputConfig: request.body.output_config }
          : {})
      });
      return;
    }

    if (provider.streamChatCompletion && !provider.messages) {
      yield* openaiChunksToAnthropicEvents(
        provider.streamChatCompletion(
          this.buildAnthropicViaChatRequest(
            model,
            request.body,
            await this.getProviderCredential(model.provider)
          )
        )
      );
      return;
    }

    if (!provider.messages && !provider.chatCompletion) {
      throw new UnsupportedOperationError('messages.stream');
    }

    const response = await this.createAnthropicMessage(request);

    // Full Anthropic stream lifecycle; clients like Claude Code expect the
    // complete event sequence, not just the content delta. Tool_use blocks get
    // their own three-event lifecycle with the input delivered as one
    // input_json_delta frame (same shape openaiChunksToAnthropicEvents emits).
    yield { type: 'message_start', data: { message: response } };
    let blockIndex = 0;
    for (const block of response.content) {
      if (block.type === 'text') {
        yield {
          type: 'content_block_start',
          data: { index: blockIndex, content_block: { type: 'text', text: '' } }
        };
        yield {
          type: 'content_block_delta',
          data: {
            index: blockIndex,
            delta: { type: 'text_delta', text: block.text }
          }
        };
      } else {
        yield {
          type: 'content_block_start',
          data: {
            index: blockIndex,
            content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} }
          }
        };
        yield {
          type: 'content_block_delta',
          data: {
            index: blockIndex,
            delta: {
              type: 'input_json_delta',
              partial_json: JSON.stringify(block.input)
            }
          }
        };
      }
      yield { type: 'content_block_stop', data: { index: blockIndex } };
      blockIndex += 1;
    }
    yield {
      type: 'message_delta',
      data: {
        delta: { stop_reason: response.stop_reason, stop_sequence: response.stop_sequence },
        usage: { output_tokens: response.usage.output_tokens }
      }
    };
    yield { type: 'message_stop', data: { type: 'message_stop' } };
  }

  async assertAuthenticated(authToken?: string): Promise<void> {
    if (!(await this.gatewayAuthenticator.authenticate(authToken))) {
      throw new AuthError();
    }
  }

  private resolveModel(model: string): ModelDefinition {
    const definition = this.registry.resolve(model) ?? this.resolveDynamicModel(model);

    if (!definition) {
      throw new ModelNotFoundError(model);
    }

    return definition;
  }

  private resolveDynamicModel(model: string): ModelDefinition | undefined {
    const dynamic = this.dynamicModels.find(
      (entry) => entry.id === model || entry.target === model
    );

    if (dynamic) {
      return dynamic;
    }

    // Prefix fallback: any <dynamic-provider>/<upstream-id> resolves on the
    // spot, so brand-new upstream models work before a sync even runs.
    for (const providerId of this.dynamicModelProviders) {
      const prefix = `${providerId}/`;

      if (model.startsWith(prefix) && this.providers[providerId]) {
        return { id: model, provider: providerId, providerModel: model.slice(prefix.length) };
      }
    }

    return undefined;
  }

  private resolveProvider(model: ModelDefinition): ProviderAdapter {
    if (this.isProviderRuntimeDisabled(model.provider)) {
      throw new ProviderDisabledError(model.provider);
    }

    const provider = this.providers[model.provider];

    if (!provider) {
      throw new ProviderUnavailableError(model.provider);
    }

    return provider;
  }

  private async createResponseViaChat(
    model: ModelDefinition,
    provider: ProviderAdapter,
    request: OpenAIResponseRequest
  ) {
    if (!provider.chatCompletion) {
      throw new UnsupportedOperationError('responses');
    }

    return provider.chatCompletion(
      this.buildResponseViaChatRequest(
        model,
        request,
        await this.getProviderCredential(model.provider)
      )
    );
  }

  /**
   * Builds the chat-completions request for chat-only providers serving
   * `/v1/responses` — shared by the buffered emulation
   * (`createResponseViaChat`) and the incremental translated stream branch
   * (`streamResponse`). Responses input/tools/tool_choice convert through the
   * shared spec-101 helpers (responses-events.ts); reasoning effort forwards
   * only when the request carries it.
   */
  private buildResponseViaChatRequest(
    model: ModelDefinition,
    request: OpenAIResponseRequest,
    credential: ProviderCredential | undefined
  ): ProviderChatCompletionRequest {
    const tools = responsesToolsToChatTools(request.tools);
    const toolChoice = responsesToolChoiceToChatToolChoice(request.tool_choice);

    return {
      model: model.providerModel,
      providerModel: model.providerModel,
      credential,
      messages: responsesInputToChatMessages(request.input),
      maxTokens: request.max_output_tokens,
      ...(tools !== undefined ? { tools } : {}),
      ...(toolChoice !== undefined ? { toolChoice } : {}),
      ...(request.reasoning !== undefined ? { reasoningEffort: request.reasoning.effort } : {})
    };
  }

  private async createAnthropicMessageViaChat(
    model: ModelDefinition,
    provider: ProviderAdapter,
    request: AnthropicMessageRequest,
    credential: ProviderCredential | undefined
  ): Promise<ProviderTextResult> {
    if (!provider.chatCompletion) {
      throw new UnsupportedOperationError('messages');
    }

    return provider.chatCompletion(this.buildAnthropicViaChatRequest(model, request, credential));
  }

  /**
   * Builds the chat-completions request for chat-only providers serving
   * `/v1/messages` — shared by the buffered emulation
   * (`createAnthropicMessageViaChat`) and the incremental translated stream
   * branch. Anthropic history/tools/tool_choice convert through the shared
   * task-71 bridge helpers; the system prompt still flattens into one leading
   * system message. A `tool_choice: 'none'` conversion suppresses BOTH fields
   * (mirror of openAiChatRequestToAnthropic — no "tools present but unusable"
   * representation exists).
   */
  private buildAnthropicViaChatRequest(
    model: ModelDefinition,
    request: AnthropicMessageRequest,
    credential: ProviderCredential | undefined
  ): ProviderChatCompletionRequest {
    const system = flattenAnthropicSystem(request.system);
    const history = anthropicMessagesToChatMessages(request.messages);
    const toolChoice = anthropicToolChoiceToOpenAi(request.tool_choice);
    const tools = toolChoice === 'none' ? undefined : anthropicToolsToOpenAiTools(request.tools);

    return {
      model: model.providerModel,
      providerModel: model.providerModel,
      credential,
      maxTokens: request.max_tokens,
      messages: system ? [{ role: 'system', content: system }, ...history] : history,
      ...(tools !== undefined ? { tools } : {}),
      ...(toolChoice !== undefined ? { toolChoice } : {})
    };
  }

  private async getProviderCredential(provider: string) {
    return await Promise.resolve(this.credentialStore.getCredential(provider));
  }
}

function flattenAnthropicSystem(system: AnthropicSystemPrompt | undefined): string {
  if (system === undefined || system === null) {
    return '';
  }

  if (typeof system === 'string') {
    return system;
  }

  return system
    .map((block) => block.text.trim())
    .filter(Boolean)
    .join('\n\n');
}

function overlapsCuratedModel(curated: ModelDefinition[], entry: ModelDefinition): boolean {
  return curated.some(
    (model) =>
      model.id === entry.id ||
      (model.provider === entry.provider && model.providerModel === entry.providerModel)
  );
}
