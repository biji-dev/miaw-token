import {
  resolveOpenAICompatibleEndpoints,
  type OpenAICompatibleEndpointConfig
} from './openai-compatible-provider.js';
import type { ModelDefinition, ModelRegistry } from './types.js';

export class StaticModelRegistry implements ModelRegistry {
  private readonly models: ModelDefinition[];

  constructor(models: ModelDefinition[]) {
    this.models = models;
  }

  list(): ModelDefinition[] {
    return [...this.models];
  }

  resolve(model: string): ModelDefinition | undefined {
    // Exact ids win over alias targets so the entry the caller named is the
    // one resolved and echoed back (`openai/gpt-5.5` must not resolve to the
    // `coding-fast` alias that targets it).
    return (
      this.models.find((definition) => definition.id === model) ??
      this.models.find((definition) => definition.target === model)
    );
  }
}

export function createDefaultModelRegistry(
  options: {
    enableCodexProvider?: boolean;
    enableOpenAISubscriptionProvider?: boolean;
    enableOpenAISubscriptionImageProvider?: boolean;
    enableZaiSubscriptionProvider?: boolean;
    enableZaiWebProvider?: boolean;
    enableQwenWebProvider?: boolean;
    enableChatgptWebProvider?: boolean;
    enableGeminiWebProvider?: boolean;
    enableQwencloudProvider?: boolean;
    enableQwencloudWebProvider?: boolean;
    enableDeepseekProvider?: boolean;
    enableDeepseekWebProvider?: boolean;
    enableMimoProvider?: boolean;
    enableMimoWebProvider?: boolean;
    enableOpenrouterProvider?: boolean;
    enableGrokProvider?: boolean;
    enableGrokWebProvider?: boolean;
    enableKimiProvider?: boolean;
    enableKimiWebProvider?: boolean;
    enableQoderProvider?: boolean;
    enableQoderWebProvider?: boolean;
    enableHunyuanProvider?: boolean;
    enableMinimaxProvider?: boolean;
    enableMinimaxTokenPlanProvider?: boolean;
    enableMinimaxWebProvider?: boolean;
    enableMistralProvider?: boolean;
    enableCohereProvider?: boolean;
    enablePerplexityProvider?: boolean;
    enableNvidiaProvider?: boolean;
    enableGeminiProvider?: boolean;
    enableZaiProvider?: boolean;
    enableOpenaiCompatibleProvider?: boolean;
    openaiCompatibleBaseUrl?: string;
    openaiCompatibleEndpoints?: OpenAICompatibleEndpointConfig[];
  } = {}
): ModelRegistry {
  const models: ModelDefinition[] = [
    {
      id: 'coding-fast',
      provider: 'openai',
      providerModel: 'gpt-6.1-sol',
      target: 'openai/gpt-6.1-sol',
      displayName: 'Coding Fast'
    },
    {
      id: 'openai/gpt-6-astra',
      provider: 'openai',
      providerModel: 'gpt-6-astra',
      displayName: 'GPT 6 Astra'
    },
    {
      id: 'openai/gpt-6.1-sol',
      provider: 'openai',
      providerModel: 'gpt-6.1-sol',
      displayName: 'GPT 6.1 Sol'
    },
    {
      id: 'image-fast',
      provider: 'openai',
      providerModel: 'gpt-image-1-mini',
      target: 'openai/gpt-image-1-mini',
      displayName: 'Image Fast',
      kind: 'image' as const
    },
    {
      id: 'openai/gpt-image-1-mini',
      provider: 'openai',
      providerModel: 'gpt-image-1-mini',
      displayName: 'GPT Image 1 Mini',
      kind: 'image' as const
    },
    {
      id: 'openai/gpt-image-2.5-flare',
      provider: 'openai',
      providerModel: 'gpt-image-2.5-flare',
      displayName: 'GPT Image 2.5 Flare',
      kind: 'image' as const
    },
    {
      id: 'openai/gpt-image-2.5-sunburst',
      provider: 'openai',
      providerModel: 'gpt-image-2.5-sunburst',
      displayName: 'GPT Image 2.5 Sunburst',
      kind: 'image' as const
    },
    // Audio statics (audio roadmap Phase 0, spec #1): the TTS trio + the ASR
    // quartet's documented three — curated statics only, never dynamic sync
    // (isChatOrImageModelId keeps tts/whisper/transcribe ids filtered; the
    // newer gpt-transcribe / gpt-live-transcribe ids stay out until live-probed).
    {
      id: 'openai/tts-1',
      provider: 'openai',
      providerModel: 'tts-1',
      displayName: 'TTS 1',
      kind: 'audio' as const
    },
    {
      id: 'openai/tts-1-hd',
      provider: 'openai',
      providerModel: 'tts-1-hd',
      displayName: 'TTS 1 HD',
      kind: 'audio' as const
    },
    {
      id: 'openai/gpt-4o-mini-tts',
      provider: 'openai',
      providerModel: 'gpt-4o-mini-tts',
      displayName: 'GPT 4o Mini TTS',
      kind: 'audio' as const
    },
    {
      id: 'openai/whisper-1',
      provider: 'openai',
      providerModel: 'whisper-1',
      displayName: 'Whisper 1',
      kind: 'audio' as const
    },
    {
      id: 'openai/gpt-4o-transcribe',
      provider: 'openai',
      providerModel: 'gpt-4o-transcribe',
      displayName: 'GPT 4o Transcribe',
      kind: 'audio' as const
    },
    {
      id: 'openai/gpt-4o-mini-transcribe',
      provider: 'openai',
      providerModel: 'gpt-4o-mini-transcribe',
      displayName: 'GPT 4o Mini Transcribe',
      kind: 'audio' as const
    },
    // Chat-audio-input statics (audio roadmap Part C, C-1 — 2026-10-27): the
    // gpt-audio pair takes input_audio content parts on chat/completions
    // (dialect live-pinned on the marigold fixture; /v1/responses live-400s
    // audio even upstream). kind stays 'chat' — the TTS/ASR statics above
    // are the kind:'audio' surface. Dynamic sync never carries these ids
    // (isChatOrImageModelId drops the 'audio' family) — statics only (PC-5).
    {
      id: 'openai/gpt-audio-1.5',
      provider: 'openai',
      providerModel: 'gpt-audio-1.5',
      displayName: 'GPT Audio 1.5',
      kind: 'chat' as const,
      audioInput: true as const
    },
    {
      id: 'openai/gpt-audio-mini',
      provider: 'openai',
      providerModel: 'gpt-audio-mini',
      displayName: 'GPT Audio Mini',
      kind: 'chat' as const,
      audioInput: true as const
    },
    {
      id: 'anthropic/claude-fable-5-1',
      provider: 'anthropic',
      providerModel: 'claude-fable-5-1',
      displayName: 'Claude Fable 5.1'
    },
    {
      id: 'anthropic/claude-opus-5-5',
      provider: 'anthropic',
      providerModel: 'claude-opus-5-5',
      displayName: 'Claude Opus 5.5'
    },
    {
      id: 'anthropic/claude-sonnet-5-5',
      provider: 'anthropic',
      providerModel: 'claude-sonnet-5-5',
      displayName: 'Claude Sonnet 5.5'
    },
    {
      id: 'anthropic/claude-haiku-5-5',
      provider: 'anthropic',
      providerModel: 'claude-haiku-5-5',
      displayName: 'Claude Haiku 5.5'
      // Haiku 4.5 retired ~Oct 2026: the rolling id left /models (only the
      // dated -20251001 snapshot lingers) and 5.5 replaced it at tiered
      // $0.10/$0.50 up to 100K prompt tokens, $0.50/$2.50 above.
    }
  ];

  if (options.enableCodexProvider) {
    models.push(
      {
        id: 'coding-fast-subscription',
        provider: 'codex',
        providerModel: 'gpt-6.1-sol',
        target: 'codex/gpt-6.1-sol',
        displayName: 'Coding Fast Subscription'
      },
      {
        id: 'codex/gpt-6.1-sol',
        provider: 'codex',
        providerModel: 'gpt-6.1-sol',
        displayName: 'GPT 6.1 Sol via Codex'
      }
    );
  }

  if (options.enableOpenAISubscriptionProvider) {
    models.push(
      {
        id: 'coding-fast-direct-subscription',
        provider: 'openai-subscription',
        providerModel: 'gpt-6.1-sol',
        target: 'chatgpt/gpt-6.1-sol',
        displayName: 'Coding Fast Direct Subscription'
      },
      {
        id: 'chatgpt/gpt-6.1-sol',
        provider: 'openai-subscription',
        providerModel: 'gpt-6.1-sol',
        displayName: 'GPT 6.1 Sol via ChatGPT Subscription'
      }
    );
  }

  if (options.enableOpenAISubscriptionImageProvider) {
    models.push({
      id: 'chatgpt-image-subscription',
      provider: 'openai-subscription',
      providerModel: 'gpt-6.1-sol',
      target: 'chatgpt/image-generation',
      displayName: 'ChatGPT Image Subscription',
      kind: 'image' as const
    });
  }

  if (options.enableZaiSubscriptionProvider) {
    models.push(
      {
        id: 'coding-fast-glm',
        provider: 'zai-subscription',
        providerModel: 'glm-5.3',
        target: 'zai/glm-5.3',
        displayName: 'Coding Fast GLM'
      },
      {
        id: 'zai/glm-5.3',
        provider: 'zai-subscription',
        providerModel: 'glm-5.3',
        displayName: 'GLM 5.3 via Z.AI Coding Plan'
      },
      {
        id: 'zai/glm-5.3-flash',
        provider: 'zai-subscription',
        providerModel: 'glm-5.3-flash',
        displayName: 'GLM 5.3 Flash via Z.AI Coding Plan'
      },
      {
        id: 'zai/glm-5.3-flashx',
        provider: 'zai-subscription',
        providerModel: 'glm-5.3-flashx',
        displayName: 'GLM 5.3 FlashX via Z.AI Coding Plan'
      },
      {
        id: 'zai/glm-5.2',
        provider: 'zai-subscription',
        providerModel: 'glm-5.2',
        displayName: 'GLM 5.2 via Z.AI Coding Plan (routed to GLM 5.3)'
      },
      {
        id: 'zai/glm-4.7',
        provider: 'zai-subscription',
        providerModel: 'glm-4.7',
        displayName: 'GLM 4.7 via Z.AI Coding Plan (routed to GLM 5.3 Flash)'
      }
    );
  }

  if (options.enableZaiWebProvider) {
    // The image round (2026-10-10) adds image.z.ai's "Z-Image" as a curated
    // static + `image-fast-free` alias alongside the chat trio; upstream
    // takes no model id, so providerModel is decorative (echo-only, the
    // minimax identity-assert precedent — the bridge ignores it).
    // `image-fast-free` is verified collision-free (existing image aliases:
    // `image-fast` openai, `imagine-fast` grok, `image-fast-mm` minimax).
    models.push(
      {
        id: 'zai-web/glm-5.3',
        provider: 'zai-web',
        providerModel: 'glm-5.3',
        displayName: 'GLM 5.3 via Z.AI Web Chat'
      },
      {
        id: 'zai-web/glm-5.3-flash',
        provider: 'zai-web',
        providerModel: 'x-preview-l',
        displayName: 'GLM 5.3 Flash via Z.AI Web Chat'
      },
      {
        id: 'zai-web/glm-5.2',
        provider: 'zai-web',
        providerModel: 'glm-5.2',
        displayName: 'GLM 5.2 via Z.AI Web Chat'
      },
      {
        id: 'zai-web/z-image',
        provider: 'zai-web',
        providerModel: 'z-image',
        displayName: 'Z-Image via image.z.ai (free)',
        kind: 'image' as const
      },
      {
        id: 'image-fast-free',
        provider: 'zai-web',
        providerModel: 'z-image',
        target: 'zai-web/z-image',
        displayName: 'Image Fast (free)',
        kind: 'image' as const
      }
    );
  }

  if (options.enableQwenWebProvider) {
    models.push(
      {
        id: 'qwen-web/qwen3.8-max',
        provider: 'qwen-web',
        providerModel: 'qwen3.8-max',
        displayName: 'Qwen3.8 Max via Qwen Web Chat'
      },
      {
        id: 'qwen-web/qwen3.7-max',
        provider: 'qwen-web',
        providerModel: 'qwen3.7-max',
        displayName: 'Qwen3.7 Max via Qwen Web Chat'
      },
      {
        id: 'qwen-web/qwen3.7-plus',
        provider: 'qwen-web',
        providerModel: 'qwen3.7-plus',
        displayName: 'Qwen3.7 Plus via Qwen Web Chat'
      }
    );
    // Image generation rides the same chat.qwen.ai session in its t2i mode
    // (2026-10-11 image round, roadmap spec #11): size maps to the mode's
    // aspect ratios, sequential n up to 4. No alias — the image-fast-* family
    // is API-tier only and `image-fast-zai` already exists.
    models.push({
      id: 'qwen-web/qwen-image',
      provider: 'qwen-web',
      providerModel: 'qwen-image-2.0-pro',
      displayName: 'Qwen Image via Qwen Web Chat',
      kind: 'image' as const
    });
  }

  if (options.enableChatgptWebProvider) {
    // Only verified-live slugs: chatgpt.com silently aliases unknown model
    // strings to the account default (a dot-slug like "gpt-5.5" looks like it
    // works but never was a real model).
    models.push(
      {
        id: 'chatgpt-web/auto',
        provider: 'chatgpt-web',
        providerModel: 'auto',
        displayName: 'ChatGPT Auto via ChatGPT Web'
      },
      {
        id: 'chatgpt-web/gpt-5-6',
        provider: 'chatgpt-web',
        providerModel: 'gpt-5-6',
        displayName: 'GPT 5.6 via ChatGPT Web'
      }
    );
  }

  if (options.enableGeminiWebProvider) {
    // `auto` routes to the account default without the model header; named
    // models resolve through the account's dynamic model registry
    // (rpcid otAQ7b). The named entries below were verified live 2026-09-24
    // on a free-tier account (registry ids are stable, versions roll).
    models.push(
      {
        id: 'gemini-web/auto',
        provider: 'gemini-web',
        providerModel: 'auto',
        displayName: 'Gemini Auto via Gemini Web'
      },
      {
        id: 'gemini-web/pro',
        provider: 'gemini-web',
        providerModel: 'pro',
        displayName: 'Gemini Pro via Gemini Web'
      },
      {
        id: 'gemini-web/flash',
        provider: 'gemini-web',
        providerModel: 'flash',
        displayName: 'Gemini Flash via Gemini Web'
      },
      {
        id: 'gemini-web/flash-lite',
        provider: 'gemini-web',
        providerModel: 'flash-lite',
        displayName: 'Gemini Flash-Lite via Gemini Web'
      }
    );
    // Image generation is DEFAULT-ON across the UI's tiers (captured
    // 2026-10-11 — the model dropdown lists only Flash-Lite/Flash/Pro plus
    // thinking levels, no image entry), so this is ONE static routing the
    // account-default tier. `nano-banana` never resolves through the account
    // registry (the image path bypasses resolveModelEntry — see the
    // provider) and the dynamic otAQ7b sync lists only chat names, so the
    // static is its only path. No alias: the image-fast-* family is
    // API-tier only and nothing collides.
    models.push({
      id: 'gemini-web/nano-banana',
      provider: 'gemini-web',
      providerModel: 'nano-banana',
      displayName: 'Nano Banana via Gemini Web',
      kind: 'image' as const
    });
  }

  if (options.enableQwencloudProvider) {
    models.push(
      {
        id: 'qwen-fast',
        provider: 'qwencloud',
        providerModel: 'qwen3.8-flash',
        target: 'qwencloud/qwen3.8-flash',
        displayName: 'Qwen Fast (QwenCloud)'
      },
      {
        id: 'qwencloud/qwen3.8-max',
        provider: 'qwencloud',
        providerModel: 'qwen3.8-max',
        displayName: 'Qwen3.8 Max via QwenCloud API'
      },
      {
        id: 'qwencloud/qwen3.8-flash',
        provider: 'qwencloud',
        providerModel: 'qwen3.8-flash',
        displayName: 'Qwen3.8 Flash via QwenCloud API'
      },
      {
        id: 'qwencloud/qwen3.7-max',
        provider: 'qwencloud',
        providerModel: 'qwen3.7-max',
        displayName: 'Qwen3.7 Max via QwenCloud API'
      },
      {
        id: 'qwencloud/deepseek-v4-pro',
        provider: 'qwencloud',
        providerModel: 'deepseek-v4-pro',
        displayName: 'DeepSeek V4 Pro via QwenCloud API'
      }
    );
    // Image family rides the DashScope-native multimodal endpoint (2026-10-24
    // image round, roadmap spec #13): flagship 3.0-pro (edit lane verified,
    // 1K/2K tiers), wan2.7-image (n up to 12, token-billed), z-image-turbo
    // (fast/cheap, snaps sizes to 1024*1024, n=1 only). Other listed ids
    // (qwen-image-2.0[-pro][+dated], qwen-image-3.0, wan2.7-image-pro) work
    // through <provider>/<id> on-the-spot resolution.
    models.push(
      {
        id: 'qwencloud/qwen-image-3.0-pro',
        provider: 'qwencloud',
        providerModel: 'qwen-image-3.0-pro',
        displayName: 'Qwen Image 3.0 Pro via QwenCloud API',
        kind: 'image' as const
      },
      {
        id: 'qwencloud/wan2.7-image',
        provider: 'qwencloud',
        providerModel: 'wan2.7-image',
        displayName: 'Wan 2.7 Image via QwenCloud API',
        kind: 'image' as const
      },
      {
        id: 'qwencloud/z-image-turbo',
        provider: 'qwencloud',
        providerModel: 'z-image-turbo',
        displayName: 'Z Image Turbo via QwenCloud API',
        kind: 'image' as const
      },
      // Audio statics (2026-10-27 audio Phase 2, roadmap spec #8): TTS on
      // the same multimodal-generation path family (qwen3-tts-flash, the
      // route live-proven at intake) + ASR on the chat lane (qwen3-asr-flash
      // — live-proven 2026-10-27 with the data-URL input_audio dialect).
      // 2026-11-04 (M4 sweep): compatible-mode /models stopped listing
      // qwen3-asr-flash (only -realtime + qwen-audio-3.0-asr-flash) — NOT
      // dropped: the ASR lane rides the DashScope-native surface, which
      // /models does not describe, and the re-pin attempt that day was
      // quota-blocked account-side (AllocationQuota.FreeTierOnly on the
      // PAYG key — not a model-side rejection). The static + native-pin
      // stand; re-probe on a funded key. The realtime/filetrans variants
      // are non-goals; dynamic sync stays filtered (audio|tts|realtime).
      {
        id: 'qwencloud/qwen3-tts-flash',
        provider: 'qwencloud',
        providerModel: 'qwen3-tts-flash',
        displayName: 'Qwen3 TTS Flash via QwenCloud API',
        kind: 'audio' as const
      },
      {
        id: 'qwencloud/qwen3-asr-flash',
        provider: 'qwencloud',
        providerModel: 'qwen3-asr-flash',
        displayName: 'Qwen3 ASR Flash via QwenCloud API',
        kind: 'audio' as const
      },
      // Chat-audio-input statics (audio roadmap Part C, C-2 — 2026-10-28): the
      // omni family takes input_audio content parts on chat/completions with
      // the data-URL-in-data dialect (dialect live-pinned 2026-10-27 on
      // qwen3.5-omni-flash: audio_tokens 23, transcript verbatim). kind stays
      // 'chat'. The dynamic /models sync drops omni ids (PC-5: curated
      // statics ONLY) — qwen3-omni-flash (the oldest generation) stays
      // un-curated per the newest-generation rule and routes on-the-spot.
      {
        id: 'qwencloud/qwen3.5-omni-flash',
        provider: 'qwencloud',
        providerModel: 'qwen3.5-omni-flash',
        displayName: 'Qwen3.5 Omni Flash via QwenCloud API',
        kind: 'chat' as const,
        audioInput: true as const
      },
      {
        id: 'qwencloud/qwen3.5-omni-plus',
        provider: 'qwencloud',
        providerModel: 'qwen3.5-omni-plus',
        displayName: 'Qwen3.5 Omni Plus via QwenCloud API',
        kind: 'chat' as const,
        audioInput: true as const
      },
      {
        id: 'qwencloud/qwen3.8-omni-flash',
        provider: 'qwencloud',
        providerModel: 'qwen3.8-omni-flash',
        displayName: 'Qwen3.8 Omni Flash via QwenCloud API',
        kind: 'chat' as const,
        audioInput: true as const
      }
    );
  }

  if (options.enableDeepseekProvider) {
    // Curated exactly to DeepSeek's current model ids — deepseek-chat /
    // deepseek-reasoner are retired legacy names and must not be aliased.
    models.push(
      {
        id: 'deepseek/deepseek-flash',
        provider: 'deepseek',
        providerModel: 'deepseek-flash',
        displayName: 'DeepSeek V4.1 Flash via DeepSeek API'
      },
      {
        id: 'deepseek/deepseek-v4-pro',
        provider: 'deepseek',
        providerModel: 'deepseek-v4-pro',
        displayName: 'DeepSeek V4 Pro via DeepSeek API'
      }
    );
  }

  if (options.enableDeepseekWebProvider) {
    // The web surface exposes one live model_type ("default", verified
    // 2026-10-04); thinking is a request flag, so the two curated entries
    // differ only by the :thinking providerModel suffix the provider strips.
    models.push(
      {
        id: 'deepseek-web/deepseek-chat',
        provider: 'deepseek-web',
        providerModel: 'default',
        displayName: 'DeepSeek Chat via DeepSeek Web'
      },
      {
        id: 'deepseek-web/deepseek-reasoner',
        provider: 'deepseek-web',
        providerModel: 'default:thinking',
        displayName: 'DeepSeek Reasoner via DeepSeek Web'
      }
    );
  }

  if (options.enableGrokWebProvider) {
    // Curated to what the signed-in account's tier actually reaches
    // (live-verified 2026-10-04: a free account completes `fast` AND `auto`
    // turns with content — the roadmap's "free = fast only" was outdated;
    // expert/heavy answer status "incomplete" and stay out). Thinking rides
    // the :thinking providerModel suffix the provider strips upstream.
    models.push(
      {
        id: 'grok-web/grok-chat-fast',
        provider: 'grok-web',
        providerModel: 'fast',
        displayName: 'Grok Chat Fast via Grok Web'
      },
      {
        id: 'grok-web/grok-chat-fast-thinking',
        provider: 'grok-web',
        providerModel: 'fast:thinking',
        displayName: 'Grok Chat Fast Thinking via Grok Web'
      },
      {
        id: 'grok-web/grok-chat-auto',
        provider: 'grok-web',
        providerModel: 'auto',
        displayName: 'Grok Chat Auto via Grok Web'
      },
      {
        id: 'grok-web/grok-chat-auto-thinking',
        provider: 'grok-web',
        providerModel: 'auto:thinking',
        displayName: 'Grok Chat Auto Thinking via Grok Web'
      }
    );
    // Image generation rides the dedicated /ws/imagine/listen socket, not the
    // chat mgw gateway (captured 2026-10-11): the free "Basic" tier generates
    // (roadmap open question #4 resolved), imagine-2.0/enable_pro stays above
    // the tier (the free model picker shows a SuperGrok upsell only), so this
    // ONE static serves imagine-x-1 with native n (num_generations) and
    // size→aspect_ratio snapping.
    models.push({
      id: 'grok-web/grok-imagine-image',
      provider: 'grok-web',
      providerModel: 'grok-imagine-image',
      displayName: 'Grok Imagine Image via Grok Web',
      kind: 'image' as const
    });
  }

  if (options.enableMimoProvider) {
    // Curated exactly to MiMo's current V2.6 ids — the V2.5 series is marked
    // "Offline Soon" upstream and stale ids must not be curated or aliased.
    // Part C C-2 (2026-10-28): the V2.6 chat trio is natively audio-capable
    // (verbatim input_audio, live-pinned on mimo-v2.6-flash 2026-10-27 —
    // V2.6 un-retires the family for chat audio; the V2.5 tts/asr flag
    // stands separately). ⚠ RETIREMENT WATCH: if the family flips offline,
    // park the audioInput signals with the lane.
    models.push(
      {
        id: 'mimo/mimo-v2.6-flash',
        provider: 'mimo',
        providerModel: 'mimo-v2.6-flash',
        displayName: 'MiMo V2.6 Flash via Xiaomi MiMo API',
        audioInput: true as const
      },
      {
        id: 'mimo/mimo-v2.6-pro',
        provider: 'mimo',
        providerModel: 'mimo-v2.6-pro',
        displayName: 'MiMo V2.6 Pro via Xiaomi MiMo API',
        audioInput: true as const
      },
      {
        id: 'mimo/mimo-v2.6-pro-ultraspeed',
        provider: 'mimo',
        providerModel: 'mimo-v2.6-pro-ultraspeed',
        displayName: 'MiMo V2.6 Pro UltraSpeed via Xiaomi MiMo API',
        audioInput: true as const
      },
      // Audio statics (2026-10-27 audio Phase 2, roadmap spec #7): the WHOLE
      // audio family rides the retirement-flagged V2.5 series — the four ids
      // still served at wiring (live /models 2026-10-27) but the V2.5 text
      // models died 2026-10-21, so re-verify before relying on these. The
      // voiceclone/voicedesign variants are non-goals (named voices only).
      {
        id: 'mimo/mimo-v2.5-tts',
        provider: 'mimo',
        providerModel: 'mimo-v2.5-tts',
        displayName: 'MiMo V2.5 TTS',
        kind: 'audio' as const
      },
      {
        id: 'mimo/mimo-v2.5-asr',
        provider: 'mimo',
        providerModel: 'mimo-v2.5-asr',
        displayName: 'MiMo V2.5 ASR',
        kind: 'audio' as const
      }
    );
  }

  if (options.enableMimoWebProvider) {
    // Wire ids pinned from the live bot/config listing + live completions
    // on the signed-in free tier (2026-10-04): flash and pro both complete
    // free. The listed mimo-v2.6-pro-ultraspeed-studio answers in-stream
    // 模型名称错误 and stays un-curated, and old model versions risk
    // account bans — never curate or alias stale ids.
    models.push(
      {
        id: 'mimo-web/mimo-v2.6-flash',
        provider: 'mimo-web',
        providerModel: 'mimo-v2.6-flash',
        displayName: 'MiMo V2.6 Flash via MiMo Web'
      },
      {
        id: 'mimo-web/mimo-v2.6-pro',
        provider: 'mimo-web',
        providerModel: 'mimo-v2.6-pro',
        displayName: 'MiMo V2.6 Pro via MiMo Web'
      }
    );
  }

  if (options.enableGrokProvider) {
    // Curated to xAI's current flagship per docs.x.ai (checked 2026-10-01);
    // the id map stays swappable for Grok 5. A fast/coding variant is added
    // only once the live /models listing confirms its exact id. The Imagine
    // image model enters as a curated static + `imagine-fast` alias riding
    // alongside the chat flagship (2026-10-09 image round); the dynamic
    // /models sync keeps filtering imagine ids by design. Audio statics
    // (2026-10-26 audio Phase 1): /v1/tts + /v1/stt are model-less endpoint
    // APIs invisible to /models — `grok-tts` is OUR named id for the TTS
    // lane (zai-web/z-image naming precedent) and `grok-voice-transcribe-2.0`
    // is the real STT model id from the caps docs.
    models.push(
      {
        id: 'grok/grok-4.7',
        provider: 'grok',
        providerModel: 'grok-4.7',
        displayName: 'Grok 4.7 via xAI API'
      },
      {
        id: 'grok/grok-imagine-image-2.0',
        provider: 'grok',
        providerModel: 'grok-imagine-image-2.0',
        displayName: 'Grok Imagine Image 2.0 via xAI API',
        kind: 'image' as const
      },
      {
        id: 'imagine-fast',
        provider: 'grok',
        providerModel: 'grok-imagine-image-2.0',
        target: 'grok/grok-imagine-image-2.0',
        displayName: 'Imagine Fast',
        kind: 'image' as const
      },
      {
        id: 'grok/grok-tts',
        provider: 'grok',
        providerModel: 'grok-tts',
        displayName: 'Grok TTS',
        kind: 'audio' as const
      },
      {
        id: 'grok/grok-voice-transcribe-2.0',
        provider: 'grok',
        providerModel: 'grok-voice-transcribe-2.0',
        displayName: 'Grok Voice Transcribe 2.0',
        kind: 'audio' as const
      }
    );
  }

  if (options.enableKimiProvider) {
    // Curated to Moonshot's current kimi chat ids per platform.kimi.ai
    // (checked 2026-10-01; kimi-k3.1-pro added 2026-11-04 — the M4 sweep
    // found it live in the 5-id catalog and chat-pinned it green: exact
    // reply over 39 reasoning tokens). kimi-k3.1-pro is a thinking model
    // AND rejects temperature≠1 upstream ("only 1 is allowed for this
    // model", live 2026-11-04) — clients hitting that get the honest
    // passthrough 400; the live catalog's un-curated kimi-k2.6 and any
    // legacy ids stay out, and the dynamic sync allowlists the same set.
    models.push(
      {
        id: 'kimi/kimi-k3',
        provider: 'kimi',
        providerModel: 'kimi-k3',
        displayName: 'Kimi K3 via Moonshot API'
      },
      {
        id: 'kimi/kimi-k3.1-pro',
        provider: 'kimi',
        providerModel: 'kimi-k3.1-pro',
        displayName: 'Kimi K3.1 Pro via Moonshot API'
      },
      {
        id: 'kimi/kimi-k2.7-code',
        provider: 'kimi',
        providerModel: 'kimi-k2.7-code',
        displayName: 'Kimi K2.7 Code via Moonshot API'
      },
      {
        id: 'kimi/kimi-k2.7-code-highspeed',
        provider: 'kimi',
        providerModel: 'kimi-k2.7-code-highspeed',
        displayName: 'Kimi K2.7 Code HighSpeed via Moonshot API'
      }
    );
  }

  if (options.enableKimiWebProvider) {
    // Wire ids pinned from the live GetAvailableModels listing on the
    // signed-in free (Adagio) account (2026-10-04): the web serves exactly
    // k2d6-chat ("Instant") and k3-agent (K3) for it — both verified
    // completing live. k28-agent-preview answers resource_exhausted on the
    // free tier and stays un-curated; thinking rides the :thinking
    // providerModel suffix the provider strips upstream (K3 is
    // thinking-only either way).
    models.push(
      {
        id: 'kimi-web/kimi-chat',
        provider: 'kimi-web',
        providerModel: 'k2d6-chat',
        displayName: 'Kimi Chat via Kimi Web'
      },
      {
        id: 'kimi-web/kimi-chat-thinking',
        provider: 'kimi-web',
        providerModel: 'k2d6-chat:thinking',
        displayName: 'Kimi Chat Thinking via Kimi Web'
      },
      {
        id: 'kimi-web/kimi-k3',
        provider: 'kimi-web',
        providerModel: 'k3-agent',
        displayName: 'Kimi K3 via Kimi Web'
      }
    );
  }

  if (options.enableQoderProvider) {
    // Hermetic-first tier keys (roadmap Part B §13): Qoder's own docs use
    // tier-keyed model values (`model: "ultimate"` in the Cloud Agents
    // quickstart; auto/ultimate/performance/efficient confirmed by the
    // pi-provider reference — the `lite` MODEL tier was removed upstream).
    // The live /models probe widens or corrects the set once a PAT lands.
    models.push(
      {
        id: 'qoder/auto',
        provider: 'qoder',
        providerModel: 'auto',
        displayName: 'Qoder Auto (router)'
      },
      {
        id: 'qoder/ultimate',
        provider: 'qoder',
        providerModel: 'ultimate',
        displayName: 'Qoder Ultimate'
      },
      {
        id: 'qoder/performance',
        provider: 'qoder',
        providerModel: 'performance',
        displayName: 'Qoder Performance'
      },
      {
        id: 'qoder/efficient',
        provider: 'qoder',
        providerModel: 'efficient',
        displayName: 'Qoder Efficient'
      }
    );
  }

  if (options.enableQoderWebProvider) {
    // Wire keys live-verified 2026-10-21 against api3.qoder.sh /model/list
    // (display names + reasoning flags from the live metadata; `performance`
    // and `qmodel_latest` are absent from the chat list — performance lives
    // only under `inline` — and `mmodel` is MiniMax-M3.1-Flash).
    models.push(
      {
        id: 'qoder-web/auto',
        provider: 'qoder-web',
        providerModel: 'auto',
        displayName: 'Qoder Auto via Client Protocol'
      },
      {
        id: 'qoder-web/ultimate',
        provider: 'qoder-web',
        providerModel: 'ultimate',
        displayName: 'Qoder Ultimate via Client Protocol'
      },
      {
        id: 'qoder-web/efficient',
        provider: 'qoder-web',
        providerModel: 'efficient',
        displayName: 'Qoder Efficient via Client Protocol'
      },
      {
        id: 'qoder-web/qwen3.8-max',
        provider: 'qoder-web',
        providerModel: 'qmodel_38max',
        displayName: 'Qwen3.8 Max via Qoder'
      },
      {
        id: 'qoder-web/qwen3.8-flash',
        provider: 'qoder-web',
        providerModel: 'qfmodel',
        displayName: 'Qwen3.8 Flash via Qoder'
      },
      {
        id: 'qoder-web/qwen3.7-plus',
        provider: 'qoder-web',
        providerModel: 'qmodel',
        displayName: 'Qwen3.7 Plus via Qoder'
      },
      {
        id: 'qoder-web/deepseek-v4-pro',
        provider: 'qoder-web',
        providerModel: 'dmodel',
        displayName: 'DeepSeek V4 Pro via Qoder'
      },
      {
        id: 'qoder-web/deepseek-flash',
        provider: 'qoder-web',
        providerModel: 'dfmodel',
        displayName: 'DeepSeek Flash via Qoder'
      },
      {
        id: 'qoder-web/glm-5.3',
        provider: 'qoder-web',
        providerModel: 'gmodel',
        displayName: 'GLM 5.3 via Qoder'
      },
      {
        id: 'qoder-web/glm-5.3-flash',
        provider: 'qoder-web',
        providerModel: 'gfmodel',
        displayName: 'GLM 5.3 Flash via Qoder'
      },
      {
        id: 'qoder-web/kimi-k3',
        provider: 'qoder-web',
        providerModel: 'kmodel_latest',
        displayName: 'Kimi K3 via Qoder'
      },
      {
        id: 'qoder-web/kimi-k2.8-preview',
        provider: 'qoder-web',
        providerModel: 'kmodel',
        displayName: 'Kimi K2.8 Preview via Qoder'
      },
      {
        id: 'qoder-web/minimax-m3.1-flash',
        provider: 'qoder-web',
        providerModel: 'mmodel',
        displayName: 'MiniMax M3.1 Flash via Qoder'
      }
    );
  }

  if (options.enableHunyuanProvider) {
    // Curated to the international TokenHub Hy API Guide
    // (tencentcloud.com/document/product/1300/80695) — and confirmed by the
    // live /models listing (re-probed 2026-11-04: 98 ids; the hy* chat set
    // is hy3 + hy4 + hy4-preview — hy3-preview is gone intl-side and left
    // the dynamic-sync allowlist with it; translation-only hy-mt2-* and
    // roleplay hy-role ids stay out either way). hy4 went GA beside
    // hy4-preview but is NOT curated: the chat pin hit 401006 (model not in
    // this account's Online-Inference-Service console list), so serving is
    // unproven on our key — the hy4-preview static stays the flagship. The
    // hy-image-v3 image model enters as a curated static + `image-fast-hy`
    // alias (2026-10-10 image round, roadmap spec #4); the dynamic-sync
    // allowlist keeps hy-image ids out by design — the same
    // statics-not-loosening rule as grok/minimax/zai-web.
    models.push(
      {
        id: 'hunyuan/hy4-preview',
        provider: 'hunyuan',
        providerModel: 'hy4-preview',
        displayName: 'Tencent Hy4 Preview via Hunyuan API'
      },
      {
        id: 'hunyuan/hy3',
        provider: 'hunyuan',
        providerModel: 'hy3',
        displayName: 'Tencent Hy3 via Hunyuan API'
      },
      {
        id: 'hunyuan/hy-image-v3',
        provider: 'hunyuan',
        providerModel: 'hy-image-v3',
        displayName: 'Tencent Hy-Image 3.0 via Hunyuan API',
        kind: 'image' as const
      },
      {
        // E4 edit round (live-pinned 2026-10-24): the v3.5 chat-protocol lane
        // on /v35-generation — agentic upstream, ≤20 refs, 4K sizes, 15,000
        // tokens flat. Serves both generation and editing.
        id: 'hunyuan/hy-image-v3.5-preview',
        provider: 'hunyuan',
        providerModel: 'hy-image-v3.5-preview',
        displayName: 'Tencent Hy-Image 3.5 Preview via Hunyuan API',
        kind: 'image' as const
      },
      {
        id: 'image-fast-hy',
        provider: 'hunyuan',
        providerModel: 'hy-image-v3',
        target: 'hunyuan/hy-image-v3',
        displayName: 'Image Fast HY',
        kind: 'image' as const
      }
    );
  }

  if (options.enableMinimaxProvider) {
    // Curated to MiniMax's current M-series chat ids — live /models verified
    // 2026-10-02 (8-id catalog, canonical ids capitalized): MiniMax-M3 is the
    // thinking flagship, MiniMax-M2.7 the previous-gen pair partner. The
    // dynamic /models sync allowlists the same two exact-cased ids, so the
    // still-listed M2/M2.1/M2.5 generations (and the highspeed variants —
    // widen the allowlist to serve them) never route. The chat endpoint
    // accepts ids case-insensitively but the gateway id mirrors the canonical
    // casing the dynamic sync generates. The image-01 image model enters as a
    // curated static + `image-fast-mm` alias riding alongside the chat pair
    // (2026-10-10 image round); the dynamic sync allowlist keeps image-01 out
    // by design — the same statics-not-loosening rule as grok.
    models.push(
      {
        id: 'minimax/MiniMax-M3',
        provider: 'minimax',
        providerModel: 'MiniMax-M3',
        displayName: 'MiniMax M3 via MiniMax API'
      },
      {
        id: 'minimax/MiniMax-M2.7',
        provider: 'minimax',
        providerModel: 'MiniMax-M2.7',
        displayName: 'MiniMax M2.7 via MiniMax API'
      },
      {
        id: 'minimax/image-01',
        provider: 'minimax',
        providerModel: 'image-01',
        displayName: 'MiniMax Image 01 via MiniMax API',
        kind: 'image' as const
      },
      {
        id: 'image-fast-mm',
        provider: 'minimax',
        providerModel: 'image-01',
        target: 'minimax/image-01',
        displayName: 'Image Fast MM',
        kind: 'image' as const
      },
      // Audio statics (2026-10-26 audio Phase 1): t2a_v2 — the model enum
      // accepts the documented 8-id set (speech-2.8-hd live-verified; 2.6/02
      // generations also pass); curated to the newest 2.8 generation. ASR is
      // a permanent non-goal (live 404 upstream).
      {
        id: 'minimax/speech-2.8-hd',
        provider: 'minimax',
        providerModel: 'speech-2.8-hd',
        displayName: 'MiniMax Speech 2.8 HD via MiniMax API',
        kind: 'audio' as const
      },
      {
        id: 'minimax/speech-2.8-turbo',
        provider: 'minimax',
        providerModel: 'speech-2.8-turbo',
        displayName: 'MiniMax Speech 2.8 Turbo via MiniMax API',
        kind: 'audio' as const
      }
    );
  }

  if (options.enableMinimaxTokenPlanProvider) {
    // Subscription-Key twin of the minimax catalog (live 2026-10-06,
    // docs/MINIMAX-TOKEN-PLAN-RESEARCH.md): the curated PAYG pair plus the
    // flash id. Curated 2026-10-06 as the Token-Plan-ONLY
    // MiniMax-M3.1-Flash-Preview (never on /models, appended by the
    // provider's listModels); upstream renamed it — since the 2026-11-04 M4
    // sweep the stable MiniMax-M3.1-Flash lists on BOTH plans' /models and
    // the append is retired, the aggregator allowlist keeps exactly these
    // three chat ids.
    models.push(
      {
        id: 'minimax-token-plan/MiniMax-M3',
        provider: 'minimax-token-plan',
        providerModel: 'MiniMax-M3',
        displayName: 'MiniMax M3 via MiniMax Token Plan'
      },
      {
        id: 'minimax-token-plan/MiniMax-M2.7',
        provider: 'minimax-token-plan',
        providerModel: 'MiniMax-M2.7',
        displayName: 'MiniMax M2.7 via MiniMax Token Plan'
      },
      {
        id: 'minimax-token-plan/MiniMax-M3.1-Flash',
        provider: 'minimax-token-plan',
        providerModel: 'MiniMax-M3.1-Flash',
        displayName: 'MiniMax M3.1 Flash via MiniMax Token Plan'
      },
      // Image twin of the PAYG static (2026-10-12): the Subscription Key is
      // ACCEPTED on /v1/image_generation (re-verified live — 200 + real image),
      // and the token-plan quota meter shows NO draw from image turns (remains
      // 0-usage/99% both windows right after a generation), so images bill
      // outside the plan windows — attribution to the PAYG balance is
      // console-only. No alias here: image-fast-mm already targets the PAYG
      // twin, and a second alias would be ambiguous.
      {
        id: 'minimax-token-plan/image-01',
        provider: 'minimax-token-plan',
        providerModel: 'image-01',
        displayName: 'MiniMax Image 01 via MiniMax Token Plan',
        kind: 'image' as const
      },
      // Audio twins (2026-10-26 audio Phase 1, the image-twin precedent):
      // t2a_v2 ACCEPTS the Subscription Key (live-verified full synthesis),
      // and the quota meter shows NO draw from TTS turns (0-usage both
      // windows right after) — same console-only attribution posture.
      {
        id: 'minimax-token-plan/speech-2.8-hd',
        provider: 'minimax-token-plan',
        providerModel: 'speech-2.8-hd',
        displayName: 'MiniMax Speech 2.8 HD via MiniMax Token Plan',
        kind: 'audio' as const
      },
      {
        id: 'minimax-token-plan/speech-2.8-turbo',
        provider: 'minimax-token-plan',
        providerModel: 'speech-2.8-turbo',
        displayName: 'MiniMax Speech 2.8 Turbo via MiniMax Token Plan',
        kind: 'audio' as const
      }
    );
  }

  if (options.enableMinimaxWebProvider) {
    // Curated to the MiniMax Agent (agent.minimax.io) web surface — every
    // id live-verified completing on the signed-in free (Go) tier
    // (docs/MINIMAX-WEB-RESEARCH.md). Re-pinned 2026-10-22: the account's
    // config now lists exactly MiniMax-M3.1-Flash (graduated from
    // -Preview) + MiniMax-M3 — the M2.7 pair answers "explicit model is
    // not registered" and is dropped. The `:thinking` providerModel
    // suffix (kimi-web convention) switches M3's reasoning flag; M3.1
    // Flash takes an effort ladder but never streams visible thinking.
    models.push(
      {
        id: 'minimax-web/minimax-m3.1-flash',
        provider: 'minimax-web',
        providerModel: 'minimax-m3.1-flash',
        displayName: 'MiniMax M3.1 Flash via MiniMax Agent'
      },
      {
        id: 'minimax-web/minimax-m3',
        provider: 'minimax-web',
        providerModel: 'minimax-m3',
        displayName: 'MiniMax M3 via MiniMax Agent'
      },
      {
        id: 'minimax-web/minimax-m3-thinking',
        provider: 'minimax-web',
        providerModel: 'minimax-m3:thinking',
        displayName: 'MiniMax M3 Thinking via MiniMax Agent'
      }
    );
    // Image generation rides the same signed chat bridge as an agentic tool
    // loop (2026-10-12 image round, roadmap spec #16): the chat model infers
    // image intent from the prompt, calls the connector__matrix__generate_image
    // tool in its workspace, and the turn's SSE frames carry success_items
    // node ids; the drive download-url API resolves each to a pre-signed
    // PUBLIC Aliyun OSS asset (container upstream-decided per render — JPEG
    // and PNG both live-observed 2026-10-26). size maps to aspect_ratio
    // (6 enums) + resolution
    // (1K/2K/4K long-side ladder), n batches in one turn (cap 4). The upstream
    // image model id is connector-hidden — 'image-01' is our own naming,
    // aligned with the PAYG lane's family. Watermark quirk: every GENERATION
    // render carries a baked "Generated by MiniMax AI" stamp (bottom-center);
    // edit renders (E7, 2026-10-26: input_urls i2i on the same static) came
    // back unwatermarked.
    models.push({
      id: 'minimax-web/image-01',
      provider: 'minimax-web',
      providerModel: 'image-01',
      displayName: 'MiniMax Image via MiniMax Agent',
      kind: 'image' as const
    });
  }

  if (options.enableMistralProvider) {
    // Curated to Mistral's current generalist pair — the Large 4 flagship was
    // released 2026-10-06 and both curated ids were live-verified on our key
    // 2026-10-07. `mistral-medium-3.5` is listed verbatim with the dot;
    // `-latest`/`-3-5`/`-2604`/`-3` are aliases. Magistral/Devstral/Pixtral
    // are deprecated upstream and stay un-curated, as do the
    // embed/ocr/voxtral/moderation/codestral/ministral/labs entries. The
    // dynamic /models sync allowlists the same MISTRAL_CURATED_MODELS ids,
    // so aliases and un-curated entries never route.
    models.push(
      {
        id: 'mistral/mistral-large-4',
        provider: 'mistral',
        providerModel: 'mistral-large-4',
        displayName: 'Mistral Large 4 via Mistral API'
      },
      {
        id: 'mistral/mistral-medium-3.5',
        provider: 'mistral',
        providerModel: 'mistral-medium-3.5',
        displayName: 'Mistral Medium 3.5 via Mistral API'
      },
      // Audio statics (2026-10-26 audio Phase 1): the Voxtral TTS pair +
      // both transcribe tiers, all live-verified on our key. Voices are the
      // six en_paul_* ivc presets only (GET /v1/audio/voices; the pvc
      // voice_* presets 400 on speech v1 with code 3051).
      {
        id: 'mistral/voxtral-mini-tts-latest',
        provider: 'mistral',
        providerModel: 'voxtral-mini-tts-latest',
        displayName: 'Voxtral Mini TTS via Mistral API',
        kind: 'audio' as const
      },
      {
        id: 'mistral/voxtral-mini-tts-3',
        provider: 'mistral',
        providerModel: 'voxtral-mini-tts-3',
        displayName: 'Voxtral Mini TTS 3 via Mistral API',
        kind: 'audio' as const
      },
      {
        id: 'mistral/voxtral-mini-transcribe-3',
        provider: 'mistral',
        providerModel: 'voxtral-mini-transcribe-3',
        displayName: 'Voxtral Mini Transcribe 3 via Mistral API',
        kind: 'audio' as const
      },
      {
        id: 'mistral/voxtral-small-transcribe-3',
        provider: 'mistral',
        providerModel: 'voxtral-small-transcribe-3',
        displayName: 'Voxtral Small Transcribe 3 via Mistral API',
        kind: 'audio' as const
      },
      // Chat-audio-input static (audio roadmap Part C, C-1): voxtral-small
      // takes input_audio content parts verbatim (live-pinned on the
      // marigold fixture 2026-10-27 AND live-verified through the gateway
      // 2026-10-28: audio_tokens 375, transcript verbatim). The docs-derived
      // voxtral-mini-latest twin is a live-round DROP: upstream 400
      // "Invalid model: voxtral-mini-latest" (code 1500) — the id does not
      // exist on La Plateforme. kind stays 'chat' — the tts/transcribe
      // statics above are the kind:'audio' surface.
      // MISTRAL_CURATED_MODELS allowlists the same id for dynamic sync.
      {
        id: 'mistral/voxtral-small-latest',
        provider: 'mistral',
        providerModel: 'voxtral-small-latest',
        displayName: 'Voxtral Small via Mistral API',
        kind: 'chat' as const,
        audioInput: true as const
      }
    );
  }

  if (options.enableCohereProvider) {
    // Curated to the post-2025-09-wave Command A family — the classic
    // Generate API and every pre-Command-A model died in that deprecation
    // wave, so nothing older is curated. Ids are docs.cohere.com-derived
    // (checked 2026-10-26): command-a-plus-05-2026 is the May 2026 MoE
    // flagship (218B-total/25B-active, 128k ctx / 64k out),
    // command-a-03-2025 the 256k generalist, command-a-reasoning-08-2025
    // the think-first variant. The authed /models listing could not be
    // probed at curation time (no COHERE_API_KEY on hand) — re-pin against
    // the live listing when a key lands. Specialist siblings
    // (vision/translate), the r7b small, the r/r-plus pair and every
    // embed/rerank/parse/transcribe entry stay un-curated (chat connector
    // only). The dynamic /models sync allowlists the same
    // COHERE_CURATED_MODELS ids, so un-curated ids never route.
    models.push(
      {
        id: 'cohere/command-a-plus-05-2026',
        provider: 'cohere',
        providerModel: 'command-a-plus-05-2026',
        displayName: 'Command A+ via Cohere API'
      },
      {
        id: 'cohere/command-a-03-2025',
        provider: 'cohere',
        providerModel: 'command-a-03-2025',
        displayName: 'Command A via Cohere API'
      },
      {
        id: 'cohere/command-a-reasoning-08-2025',
        provider: 'cohere',
        providerModel: 'command-a-reasoning-08-2025',
        displayName: 'Command A Reasoning via Cohere API'
      }
    );
  }

  if (options.enablePerplexityProvider) {
    // Curated to Perplexity's Agent-API-hosted open-weight quartet (live
    // /models re-verified 2026-11-04; slugs are `perplexity/<name>` on every
    // endpoint). The catalog also hosts cross-vendor slugs (anthropic/*,
    // openai/*, …) plus perplexity/deepseek-v4-pro-0813 and perplexity/sonar —
    // all stay un-curated. The dynamic /models sync allowlists the same
    // PERPLEXITY_CURATED_MODELS slugs. 2026-11-04 (M4 sweep):
    // nemotron-3-ultra-550b-a55b died upstream and swapped for
    // nemotron-3.5-super-120b-a12b (live /v1/responses pin, exact reply).
    // Registry ids carry the double `perplexity/` prefix (provider namespace
    // + upstream slug), the openrouter/nim precedent.
    models.push(
      {
        id: 'perplexity/perplexity/kimi-k3',
        provider: 'perplexity',
        providerModel: 'perplexity/kimi-k3',
        displayName: 'Kimi K3 via Perplexity API'
      },
      {
        id: 'perplexity/perplexity/glm-5.3',
        provider: 'perplexity',
        providerModel: 'perplexity/glm-5.3',
        displayName: 'GLM 5.3 via Perplexity API'
      },
      {
        id: 'perplexity/perplexity/glm-5.3-flash',
        provider: 'perplexity',
        providerModel: 'perplexity/glm-5.3-flash',
        displayName: 'GLM 5.3 Flash via Perplexity API'
      },
      {
        id: 'perplexity/perplexity/nemotron-3.5-super-120b-a12b',
        provider: 'perplexity',
        providerModel: 'perplexity/nemotron-3.5-super-120b-a12b',
        displayName: 'Nemotron 3.5 Super 120B via Perplexity API'
      }
    );
  }

  if (options.enableNvidiaProvider) {
    // Curated to NVIDIA's Nemotron chat pair — LIVE /models verified
    // 2026-10-04: the roadmap's `nvidia/nemotron-3-ultra` does not exist
    // verbatim; the live flagship carries the size suffix
    // `nvidia/nemotron-3-ultra-550b-a55b` (same id as OpenRouter's gateway),
    // plus the newer-gen fast companion `nvidia/nemotron-3.5-lightning-30b-a3b`
    // (chat-verified the same day). The rest of the ~80-id public catalog
    // (guard models, embedders, the omni reasoning nano, legacy
    // llama-nemotron generations) stays un-curated. The dynamic /models sync
    // allowlists the same NVIDIA_CURATED_MODELS ids, so non-chat ids never
    // route. Hosted-FLUX image statics enter as curated statics (2026-10-10
    // image round, roadmap spec #5) — the ids are not on chat's /models
    // listing and the dynamic sync allowlists only NVIDIA_CURATED_MODELS, so
    // the statics are the only catalog path; `kind: 'image'` is decision #7
    // (playground classification). No alias this round: the image-fast-*
    // family is taken by other providers and FLUX's own names are clear.
    models.push(
      {
        id: 'nim/nvidia/nemotron-3-ultra-550b-a55b',
        provider: 'nim',
        providerModel: 'nvidia/nemotron-3-ultra-550b-a55b',
        displayName: 'Nemotron 3 Ultra via NVIDIA NIM API'
      },
      {
        id: 'nim/nvidia/nemotron-3.5-lightning-30b-a3b',
        provider: 'nim',
        providerModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
        displayName: 'Nemotron 3.5 Lightning via NVIDIA NIM API'
      },
      // Chat-audio-input static (audio roadmap Part C, C-2 — 2026-10-28): the
      // omni reasoning nano takes audio content parts on chat/completions in
      // the audio_url data-URL dialect (input_audio silently dropped
      // upstream — spec #12; dialect live-pinned 2026-10-27, transcript
      // verbatim on the marigold fixture). kind stays 'chat'.
      {
        id: 'nim/nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
        provider: 'nim',
        providerModel: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
        displayName: 'Nemotron 3 Nano Omni via NVIDIA NIM API',
        kind: 'chat' as const,
        audioInput: true as const
      },
      {
        id: 'nim/flux.1-schnell',
        provider: 'nim',
        providerModel: 'flux.1-schnell',
        displayName: 'FLUX.1 Schnell via NVIDIA NIM API',
        kind: 'image' as const
      },
      {
        id: 'nim/flux.1-dev',
        provider: 'nim',
        providerModel: 'flux.1-dev',
        displayName: 'FLUX.1 Dev via NVIDIA NIM API',
        kind: 'image' as const
      }
    );
  }

  if (options.enableGeminiProvider) {
    // Gemini direct image statics (2026-10-11 image round, roadmap spec #7):
    // the connector is image-first (Interactions API /v1beta/interactions, no
    // chat this round), so the statics are the whole catalog. Curated statics
    // only because the provider's listModels filters the dynamic sync to
    // exactly these ids — the other 5 upstream image ids stay un-curated
    // (nano-banana-pro-preview carries no "image" substring and would
    // misclassify under the playground's id-pattern fallback — decision
    // #6/#7, statics not filter loosening). The `image-fast-gm` alias is
    // verified collision-free (existing: image-fast, imagine-fast,
    // image-fast-mm, image-fast-free, image-fast-hy); `kind: 'image'` is
    // decision #7 (playground classification).
    models.push(
      {
        id: 'gemini/gemini-nano-banana-2.1',
        provider: 'gemini',
        providerModel: 'gemini-nano-banana-2.1',
        displayName: 'Nano Banana 2.1 via Gemini API',
        kind: 'image' as const
      },
      {
        id: 'gemini/gemini-3-pro-image',
        provider: 'gemini',
        providerModel: 'gemini-3-pro-image',
        displayName: 'Nano Banana Pro via Gemini API',
        kind: 'image' as const
      },
      {
        id: 'gemini/gemini-3.1-flash-lite-image',
        provider: 'gemini',
        providerModel: 'gemini-3.1-flash-lite-image',
        displayName: 'Nano Banana 2 Lite via Gemini API',
        kind: 'image' as const
      },
      {
        id: 'image-fast-gm',
        provider: 'gemini',
        providerModel: 'gemini-nano-banana-2.1',
        target: 'gemini/gemini-nano-banana-2.1',
        displayName: 'Image Fast GM',
        kind: 'image' as const
      },
      // Audio statics (2026-10-27 audio Phase 2, roadmap spec #6): TTS rides
      // the SAME /v1beta/interactions connector — the 3.8 generation pair
      // (live on upstream /models; voice design/replication variants are
      // non-goals, 3.1-preview/2.5 stay un-curated like the image lane's
      // older tiers). kind:'audio' per decision #7.
      {
        id: 'gemini/gemini-3.8-flash-tts',
        provider: 'gemini',
        providerModel: 'gemini-3.8-flash-tts',
        displayName: 'Gemini 3.8 Flash TTS',
        kind: 'audio' as const
      },
      {
        id: 'gemini/gemini-3.8-flash-lite-tts',
        provider: 'gemini',
        providerModel: 'gemini-3.8-flash-lite-tts',
        displayName: 'Gemini 3.8 Flash Lite TTS',
        kind: 'audio' as const
      }
    );
  }

  if (options.enableZaiProvider) {
    // Z.AI PAYG image statics (2026-10-11 image round, roadmap spec #8 — the
    // final Phase 2 round): an image-only connector on api.z.ai
    // /api/paas/v4/images/generations — no chat methods and NO dynamic sync
    // (the upstream /api/paas/v4/models lists only the chat fleet, so the
    // statics are the whole catalog). The `zai/` id prefix is shared with
    // zai-subscription's chat statics (prefix ≠ provider is an in-tree
    // pattern — exact-id resolution is unaffected). The `image-fast-zai`
    // alias is verified collision-free (existing: image-fast, imagine-fast,
    // image-fast-mm, image-fast-free, image-fast-hy, image-fast-gm);
    // `kind: 'image'` is decision #7.
    models.push(
      {
        id: 'zai/glm-image',
        provider: 'zai',
        providerModel: 'glm-image',
        displayName: 'GLM Image via Z.AI API',
        kind: 'image' as const
      },
      {
        id: 'zai/cogview-4-250304',
        provider: 'zai',
        providerModel: 'cogview-4-250304',
        displayName: 'CogView 4 via Z.AI API',
        kind: 'image' as const
      },
      {
        id: 'image-fast-zai',
        provider: 'zai',
        providerModel: 'glm-image',
        target: 'zai/glm-image',
        displayName: 'Image Fast ZAI',
        kind: 'image' as const
      },
      // Audio static (2026-10-27 audio Phase 2, roadmap spec #9): ASR only —
      // glm-asr-2512 on /api/paas/v4/audio/transcriptions. NOT in upstream
      // /models (like the image statics — statics are the catalog). No
      // hosted TTS exists on api.z.ai (GLM-TTS is open-weights only).
      {
        id: 'zai/glm-asr-2512',
        provider: 'zai',
        providerModel: 'glm-asr-2512',
        displayName: 'GLM ASR 2512 via Z.AI API',
        kind: 'audio' as const
      }
    );
  }

  if (options.enableOpenaiCompatibleProvider) {
    // Curated statics come from the per-preset verified ids (or an explicit
    // "models" array in the config file) so the sidebar works before the
    // first live /models sync; custom self-hosted endpoints have no statics
    // and rely on live sync + the <providerId>/<any-id> prefix fallback.
    // Upstream ids are already vendor-namespaced and host-cased, so they are
    // surfaced verbatim as display names. Image statics are curated
    // per-preset doc-verified ids (together FLUX.1-schnell-Free + FLUX.2-dev,
    // siliconflow FLUX.1-schnell + FLUX.1-dev, novita ming-image-0.1-design —
    // verified 2026-10-10, roadmap spec #6); custom config-file endpoints
    // curate their own via "imageModels"; the dynamic sync's non-chat filter
    // keeps image families out of live sync by design — statics are the only
    // catalog path (grok/minimax/nim precedent).
    for (const endpoint of resolveOpenAICompatibleEndpoints({
      baseUrl: options.openaiCompatibleBaseUrl,
      endpoints: options.openaiCompatibleEndpoints
    })) {
      for (const providerModel of endpoint.models) {
        models.push({
          id: `${endpoint.providerId}/${providerModel}`,
          provider: endpoint.providerId,
          providerModel,
          displayName: providerModel
        });
      }
      for (const providerModel of endpoint.imageModels ?? []) {
        models.push({
          id: `${endpoint.providerId}/${providerModel}`,
          provider: endpoint.providerId,
          providerModel,
          displayName: providerModel,
          kind: 'image' as const
        });
      }
      // Audio statics (audio roadmap Phase 3, spec #10): curated per-preset
      // doc-verified ids — TTS + ASR together in one list, the openai trio
      // precedent (groq orpheus pair + whisper pair, deepinfra Kokoro/Qwen
      // TTS + whisper pair, siliconflow CosyVoice2, sambanova
      // Whisper-Large-v3); custom config-file endpoints curate their own
      // via "audioModels". The dynamic sync's non-chat filter keeps audio
      // families out of live sync by design — statics are the only catalog
      // path (the image statics' rule).
      for (const providerModel of endpoint.audioModels ?? []) {
        models.push({
          id: `${endpoint.providerId}/${providerModel}`,
          provider: endpoint.providerId,
          providerModel,
          displayName: providerModel,
          kind: 'audio' as const
        });
      }
      // Audio-INPUT chat statics (audio roadmap Part C C-3): kind stays
      // 'chat' (PC-5 — these are chat models; kind:'audio' is the TTS/ASR
      // surface) and the audioInput signal rides along, the C-1 statics'
      // convention. deepinfra's Voxtral pair is public-/models id-verified,
      // siliconflow's Qwen3-Omni pair docs-derived (its api /models is
      // auth-walled); custom config-file endpoints curate their own via
      // "audioChatModels". The dynamic sync's non-chat filter drops the
      // voxtral/omni/asr families by design — these statics are the only
      // catalog path.
      for (const providerModel of endpoint.audioChatModels ?? []) {
        models.push({
          id: `${endpoint.providerId}/${providerModel}`,
          provider: endpoint.providerId,
          providerModel,
          displayName: providerModel,
          kind: 'chat' as const,
          audioInput: true as const
        });
      }
    }
  }

  if (options.enableOpenrouterProvider) {
    // Curated chat ids from the live openrouter.ai catalog (verified
    // 2026-10-07, refreshed 2026-11-04 — curation refresh #2) — the
    // weekly-token leaders from the provider roadmap plus the big-vendor
    // flagships — plus the nano-banana image flagship (image generation
    // round, 2026-10-09), so the sidebar works before the dynamic /models
    // sync lands. providerModel is the full vendor/model id OpenRouter
    // routes on.
    models.push(
      {
        id: 'openrouter/deepseek/deepseek-v4.1-flash',
        provider: 'openrouter',
        providerModel: 'deepseek/deepseek-v4.1-flash',
        displayName: 'DeepSeek V4.1 Flash via OpenRouter'
      },
      {
        id: 'openrouter/deepseek/deepseek-v4-pro',
        provider: 'openrouter',
        providerModel: 'deepseek/deepseek-v4-pro',
        displayName: 'DeepSeek V4 Pro via OpenRouter'
      },
      {
        id: 'openrouter/z-ai/glm-5.3-flash',
        provider: 'openrouter',
        providerModel: 'z-ai/glm-5.3-flash',
        displayName: 'Z.AI GLM 5.3 Flash via OpenRouter'
      },
      {
        id: 'openrouter/tencent/hy4-preview',
        provider: 'openrouter',
        providerModel: 'tencent/hy4-preview',
        displayName: 'Tencent Hy4 Preview via OpenRouter'
      },
      {
        id: 'openrouter/z-ai/glm-5.3-prime',
        provider: 'openrouter',
        providerModel: 'z-ai/glm-5.3-prime',
        displayName: 'Z.AI GLM 5.3 Prime via OpenRouter'
      },
      {
        id: 'openrouter/openai/gpt-6-luna',
        provider: 'openrouter',
        providerModel: 'openai/gpt-6-luna',
        displayName: 'OpenAI GPT 6 Luna via OpenRouter'
      },
      {
        id: 'openrouter/anthropic/claude-opus-5.5',
        provider: 'openrouter',
        providerModel: 'anthropic/claude-opus-5.5',
        displayName: 'Anthropic Claude Opus 5.5 via OpenRouter'
      },
      {
        id: 'openrouter/anthropic/claude-sonnet-5.5',
        provider: 'openrouter',
        providerModel: 'anthropic/claude-sonnet-5.5',
        displayName: 'Anthropic Claude Sonnet 5.5 via OpenRouter'
      },
      {
        id: 'openrouter/google/gemini-3.8-flash',
        provider: 'openrouter',
        providerModel: 'google/gemini-3.8-flash',
        displayName: 'Google Gemini 3.8 Flash via OpenRouter'
      },
      {
        id: 'openrouter/nvidia/nemotron-3-ultra-550b-a55b:free',
        provider: 'openrouter',
        providerModel: 'nvidia/nemotron-3-ultra-550b-a55b:free',
        displayName: 'NVIDIA Nemotron 3 Ultra Free via OpenRouter'
      },
      {
        id: 'openrouter/xiaomi/mimo-v2.6-flash',
        provider: 'openrouter',
        providerModel: 'xiaomi/mimo-v2.6-flash',
        displayName: 'Xiaomi MiMo V2.6 Flash via OpenRouter'
      },
      {
        id: 'openrouter/xiaomi/mimo-v2.6-pro',
        provider: 'openrouter',
        providerModel: 'xiaomi/mimo-v2.6-pro',
        displayName: 'Xiaomi MiMo V2.6 Pro via OpenRouter'
      },
      {
        id: 'openrouter/moonshotai/kimi-k3',
        provider: 'openrouter',
        providerModel: 'moonshotai/kimi-k3',
        displayName: 'Moonshot Kimi K3 via OpenRouter'
      },
      {
        id: 'openrouter/qwen/qwen3.8-max-prime',
        provider: 'openrouter',
        providerModel: 'qwen/qwen3.8-max-prime',
        displayName: 'Qwen3.8 Max via OpenRouter'
      },
      {
        id: 'openrouter/x-ai/grok-4.7',
        provider: 'openrouter',
        providerModel: 'x-ai/grok-4.7',
        displayName: 'xAI Grok 4.7 via OpenRouter'
      },
      {
        id: 'openrouter/minimax/minimax-m3',
        provider: 'openrouter',
        providerModel: 'minimax/minimax-m3',
        displayName: 'MiniMax M3 via OpenRouter'
      },
      {
        id: 'openrouter/mistralai/mistral-large-4-0',
        provider: 'openrouter',
        providerModel: 'mistralai/mistral-large-4-0',
        displayName: 'Mistral Large 4 via OpenRouter'
      },
      {
        id: 'openrouter/openai/gpt-6.1-sol',
        provider: 'openrouter',
        providerModel: 'openai/gpt-6.1-sol',
        displayName: 'OpenAI GPT 6.1 Sol via OpenRouter'
      },
      // Curation refresh #2 (2026-11-04 M4 sweep): five curated ids died
      // upstream — bytedance-seed/seedream-5-0-flash +
      // black-forest-labs/flux.2-klein-4b (both vendors departed OpenRouter
      // entirely; zero flux ids and the bytedance line continues as seed-*),
      // and google/gemini-3.1-flash-tts-preview + openai/whisper-large-v3 +
      // google/chirp-3 (OR dropped its WHOLE TTS/ASR lane — the 453-id
      // catalog carries zero tts/whisper/chirp ids; native connectors cover
      // TTS/ASR now). Replacements, each verified with a real generation
      // before curation (the Phase-4-cheap-batch rule): gemini-4-argon —
      // Gemini 4's arrival, exact reply $0.000206; gpt-6.1-terra-pro —
      // exact reply, 1451 prompt tokens (reasoning-billed) $0.001741;
      // kimi-k3.1-pro — exact reply over reasoning, $0.00206.
      {
        id: 'openrouter/google/gemini-4-argon',
        provider: 'openrouter',
        providerModel: 'google/gemini-4-argon',
        displayName: 'Google Gemini 4 Argon via OpenRouter'
      },
      {
        id: 'openrouter/openai/gpt-6.1-terra-pro',
        provider: 'openrouter',
        providerModel: 'openai/gpt-6.1-terra-pro',
        displayName: 'OpenAI GPT 6.1 Terra Pro via OpenRouter'
      },
      {
        id: 'openrouter/moonshotai/kimi-k3.1-pro',
        provider: 'openrouter',
        providerModel: 'moonshotai/kimi-k3.1-pro',
        displayName: 'Moonshot Kimi K3.1 Pro via OpenRouter'
      },
      {
        id: 'openrouter/google/gemini-nano-banana-2.1',
        provider: 'openrouter',
        providerModel: 'google/gemini-nano-banana-2.1',
        displayName: 'Google Nano Banana 2.1 via OpenRouter',
        kind: 'image' as const
      },
      // Chat-audio-input statics (audio roadmap Part C, C-1 — live-verified
      // 2026-10-28 through the gateway on the marigold fixture): a curated
      // shortlist of OpenRouter's ~20-id audio-input chat set, verbatim
      // input_audio passthrough. qwen3.8-omni-flash transcribes verbatim,
      // openai/gpt-audio(-mini) meter audio_tokens 35 (the openai/* 401
      // images-lane trap does NOT extend to audio chat), voxtral-small-24b
      // transcribes verbatim. Two live-round DROPS, pinned:
      // thinkingmachines/inkling (Together's audio pipeline rejects BOTH
      // OpenAI-TTS wav — "Ill-formed WAVE file" — and mp3 — "only WAV is
      // supported") and nvidia/nemotron-3-nano-omni-…:free (404 "No
      // endpoints found matching your data policy (Free model training)" —
      // structurally incompatible with the gateway's immutable
      // data_collection:'deny'). Statics only; the dynamic /models sync
      // filters the audio-marketed families (PC-5: curated statics ONLY).
      {
        id: 'openrouter/qwen/qwen3.8-omni-flash',
        provider: 'openrouter',
        providerModel: 'qwen/qwen3.8-omni-flash',
        displayName: 'Qwen3.8 Omni Flash via OpenRouter',
        kind: 'chat' as const,
        audioInput: true as const
      },
      {
        id: 'openrouter/openai/gpt-audio',
        provider: 'openrouter',
        providerModel: 'openai/gpt-audio',
        displayName: 'OpenAI GPT Audio via OpenRouter',
        kind: 'chat' as const,
        audioInput: true as const
      },
      {
        id: 'openrouter/openai/gpt-audio-mini',
        provider: 'openrouter',
        providerModel: 'openai/gpt-audio-mini',
        displayName: 'OpenAI GPT Audio Mini via OpenRouter',
        kind: 'chat' as const,
        audioInput: true as const
      },
      {
        id: 'openrouter/mistralai/voxtral-small-24b-2507',
        provider: 'openrouter',
        providerModel: 'mistralai/voxtral-small-24b-2507',
        displayName: 'Voxtral Small 24B via OpenRouter',
        kind: 'chat' as const,
        audioInput: true as const
      }
    );
  }

  if (options.enableQwencloudWebProvider) {
    // Only verified-live models: the playground's qwen3.7-max route is broken
    // upstream (InvokeError "url error") and answers with an error envelope.
    models.push(
      {
        id: 'qwencloud-web/qwen3.8-max',
        provider: 'qwencloud-web',
        providerModel: 'qwen3.8-max',
        displayName: 'Qwen3.8 Max via QwenCloud Web'
      },
      {
        id: 'qwencloud-web/qwen3.8-flash',
        provider: 'qwencloud-web',
        providerModel: 'qwen3.8-flash',
        displayName: 'Qwen3.8 Flash via QwenCloud Web'
      },
      {
        id: 'qwencloud-web/qwen3.7-plus',
        provider: 'qwencloud-web',
        providerModel: 'qwen3.7-plus',
        displayName: 'Qwen3.7 Plus via QwenCloud Web'
      }
    );
    // Image generation rides the /try-ai Image Generation scene as a zelda
    // async task (2026-10-11 image round, roadmap spec #11): size maps to the
    // scene's W*H grids (auto default), native n up to 6.
    models.push({
      id: 'qwencloud-web/qwen-image-3.0-pro',
      provider: 'qwencloud-web',
      providerModel: 'qwen-image-3.0-pro',
      displayName: 'Qwen Image 3.0 Pro via QwenCloud Try AI',
      kind: 'image' as const
    });
  }

  return new StaticModelRegistry(models);
}
