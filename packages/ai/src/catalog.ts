import type { ProviderDescriptor } from './types.js';

/**
 * Declarative catalog of every provider miaw-token supports. Each provider
 * uses its best available auth: OAuth where the provider offers it (Claude,
 * ChatGPT sign-in), subscription API keys otherwise (Z.AI, OpenAI API).
 */
export const PROVIDER_CATALOG: ProviderDescriptor[] = [
  {
    id: 'openai',
    displayName: 'OpenAI API',
    kind: 'api',
    summary: 'Pay-as-you-go OpenAI platform API — GPT chat, responses, images, and audio in and out.',
    description:
      'Official OpenAI platform API for chat, responses, images, and audio ' +
      '(text-to-speech on /v1/audio/speech, transcription on /v1/audio/transcriptions, and audio as chat INPUT — ' +
      'input_audio content parts on /v1/chat/completions for the gpt-audio pair).',
    auth: {
      methods: ['api-key'],
      preferred: 'api-key',
      envVars: ['OPENAI_API_KEY']
    },
    capabilities: [
      'chat',
      'stream',
      'responses',
      'image-generation',
      'image-edit',
      'speech-generation',
      'speech-transcription',
      'audio-input',
      'messages'
    ],
    defaultEnabled: true
  },
  {
    id: 'anthropic',
    displayName: 'Anthropic (Claude)',
    kind: 'api',
    summary: 'Claude on the Messages API via OAuth sign-in or a console API key.',
    description:
      'Anthropic Messages API with two credential paths: a console API key (ANTHROPIC_API_KEY, ' +
      'pay-as-you-go) or Claude OAuth (browser sign-in, Claude Code login, or ANTHROPIC_AUTH_TOKEN, ' +
      'subscription quota). An explicitly saved runtime key wins over OAuth until removed; otherwise ' +
      'OAuth sources outrank ANTHROPIC_API_KEY.',
    auth: {
      methods: ['oauth', 'api-key'],
      preferred: 'oauth',
      envVars: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'],
      oauth: {
        flow: 'authorization-code-pkce',
        note:
          'Sign in through the browser login (PKCE with Claude Code\u2019s public OAuth client). ' +
          'miaw-token also reuses Claude Code stored credentials or ANTHROPIC_AUTH_TOKEN. For the ' +
          'direct console tier, paste an API key instead (writes the runtime store; wins over OAuth ' +
          'until removed) or set ANTHROPIC_API_KEY.'
      }
    },
    capabilities: ['chat', 'stream', 'messages'],
    defaultEnabled: true
  },
  {
    id: 'codex',
    displayName: 'Codex CLI',
    kind: 'subscription',
    summary: 'Shells out to the local Codex CLI — `codex login` owns the credentials.',
    description: 'Shells out to the local Codex CLI; authentication is owned by `codex login`.',
    auth: {
      methods: ['external'],
      preferred: 'external',
      oauth: {
        flow: 'external',
        note: 'Run `codex login` to authenticate; credentials stay inside the Codex CLI.'
      }
    },
    capabilities: ['chat', 'stream', 'messages'],
    defaultEnabled: false,
    enableEnvVar: 'ENABLE_CODEX_PROVIDER'
  },
  {
    id: 'openai-subscription',
    displayName: 'ChatGPT Subscription',
    kind: 'subscription',
    summary: 'ChatGPT plan models through the Codex backend via browser sign-in.',
    description: 'Routes through the ChatGPT Codex backend using an OAuth sign-in (PKCE browser flow).',
    auth: {
      methods: ['oauth'],
      preferred: 'oauth',
      envVars: ['OPENAI_SUBSCRIPTION_CREDENTIALS_PATH'],
      oauth: {
        flow: 'authorization-code-pkce',
        note: 'Start the browser sign-in via the login flow; tokens refresh automatically.'
      }
    },
    capabilities: ['chat', 'stream', 'responses', 'image-generation', 'image-edit', 'messages'],
    defaultEnabled: false,
    enableEnvVar: 'ENABLE_OPENAI_SUBSCRIPTION_PROVIDER'
  },
  {
    id: 'zai-subscription',
    displayName: 'Z.AI GLM Coding Plan',
    kind: 'subscription',
    summary: 'GLM models on a Z.AI GLM Coding Plan subscription key.',
    description: 'Z.AI GLM Coding Plan endpoints using a subscription API key.',
    auth: {
      methods: ['api-key'],
      preferred: 'api-key',
      envVars: ['ZAI_SUBSCRIPTION_API_KEY']
    },
    capabilities: ['chat', 'stream', 'messages'],
    defaultEnabled: false,
    enableEnvVar: 'ENABLE_ZAI_SUBSCRIPTION_PROVIDER'
  },
  {
    id: 'zai-web',
    displayName: 'Z.AI Web Chat (sidecar)',
    kind: 'web',
    summary: 'GLM through the chat.z.ai web session via the local sidecar.',
    description:
      'GLM models through the chat.z.ai web session via a local GLM-Free-API sidecar. ' +
      'Set ZAI_WEB_API_KEY to the sidecar AUTH_TOKEN and ZAI_WEB_BASE_URL when the sidecar ' +
      'is not on http://127.0.0.1:3001/v1. See docs/ZAI-WEB-GUIDE.md.',
    auth: {
      methods: ['api-key'],
      preferred: 'api-key',
      envVars: ['ZAI_WEB_API_KEY']
    },
    capabilities: ['chat', 'stream', 'messages', 'image-generation'],
    defaultEnabled: false,
    enableEnvVar: 'ENABLE_ZAI_WEB_PROVIDER'
  },
  {
    id: 'qwen-web',
    displayName: 'Qwen Web Chat',
    kind: 'web',
    summary: 'Qwen through the chat.qwen.ai web session, bridged natively.',
    description:
      'Qwen models through the chat.qwen.ai web session, natively bridged by the gateway ' +
      '(no sidecar). Set QWEN_WEB_TOKEN to the session token from a logged-in browser; ' +
      'anti-bot clearance is harvested automatically from a local headless Chromium. ' +
      'Image generation rides the same chat.qwen.ai session in its t2i mode — model ' +
      'qwen-web/qwen-image, size maps to the mode\u2019s aspect ratios, sequential n up ' +
      'to 4, both b64_json and public cdn.qwenlm.ai URLs are returned. ' +
      'See docs/QWEN-WEB-GUIDE.md.',
    auth: {
      methods: ['api-key'],
      preferred: 'api-key',
      envVars: ['QWEN_WEB_TOKEN']
    },
    capabilities: ['chat', 'stream', 'messages', 'image-generation'],
    defaultEnabled: false,
    enableEnvVar: 'ENABLE_QWEN_WEB_PROVIDER'
  },
  {
    id: 'qwencloud',
    displayName: 'QwenCloud API',
    kind: 'api',
    summary: 'QwenCloud API — pay-as-you-go or Token Plan key, chat + images + audio.',
    description:
      "Alibaba's international QwenCloud platform (qwencloud.com) through its official " +
      'OpenAI-compatible API at maas.qwencloudapi.com — pay-as-you-go (sk-…) and Token Plan ' +
      'subscription (sk-sp-…) keys are both supported and routed to their own base URL ' +
      'automatically. Image generation + reference-image editing ride the DashScope-native ' +
      'multimodal endpoint (qwen-image-3.0-pro flagship, wan2.7-image, z-image-turbo). ' +
      'Audio (2026-10-27, audio Phase 2): qwen3-tts-flash TTS on the same multimodal path ' +
      '(17 system voices, WAV via signed OSS url, ≤600 chars) and qwen3-asr-flash ASR on ' +
      'the chat lane (data-URL input_audio dialect). Chat audio INPUT (2026-10-28, Part C ' +
      'C-2): the omni statics (qwen3.5-omni-flash/-plus, qwen3.8-omni-flash) take ' +
      'input_audio content parts on chat/completions, translated to the data-URL dialect. ' +
      'Set QWENCLOUD_API_KEY to a key from ' +
      'home.qwencloud.com/api-keys. See docs/QWENCLOUD-GUIDE.md.',
    auth: {
      methods: ['api-key'],
      preferred: 'api-key',
      envVars: ['QWENCLOUD_API_KEY']
    },
    capabilities: ['chat', 'stream', 'messages', 'image-generation', 'image-edit', 'speech-generation', 'speech-transcription', 'audio-input'],
    defaultEnabled: false,
    enableEnvVar: 'ENABLE_QWENCLOUD_PROVIDER'
  },
  {
    id: 'chatgpt-web',
    displayName: 'ChatGPT Web',
    kind: 'web',
    summary: 'ChatGPT through the chatgpt.com web session (subscription).',
    description:
      'ChatGPT models through the chatgpt.com web session (subscription), natively bridged ' +
      'by the gateway (no sidecar). Set CHATGPT_WEB_SESSION to the session JSON captured by ' +
      'npm run setup chatgpt-web; the sentinel proof-of-work is solved in-process. ' +
      'See docs/CHATGPT-WEB-GUIDE.md.',
    auth: {
      methods: ['api-key'],
      preferred: 'api-key',
      envVars: ['CHATGPT_WEB_SESSION']
    },
    capabilities: ['chat', 'stream', 'messages'],
    defaultEnabled: false,
    enableEnvVar: 'ENABLE_CHATGPT_WEB_PROVIDER'
  },
  {
    id: 'gemini-web',
    displayName: 'Gemini Web',
    kind: 'web',
    summary: 'Gemini through the gemini.google.com web session.',
    description:
      'Gemini models through the gemini.google.com web session, natively bridged by the ' +
      'gateway (no sidecar). Set GEMINI_WEB_SESSION to the session JSON captured by ' +
      'npm run setup gemini-web; the resident-browser transport keeps Google session ' +
      'cookies alive. See docs/GEMINI-WEB-GUIDE.md.',
    auth: {
      methods: ['api-key'],
      preferred: 'api-key',
      envVars: ['GEMINI_WEB_SESSION']
    },
    capabilities: ['chat', 'stream', 'messages', 'image-generation'],
    defaultEnabled: false,
    enableEnvVar: 'ENABLE_GEMINI_WEB_PROVIDER'
  },
  {
    id: 'qwencloud-web',
    displayName: 'QwenCloud Web',
    kind: 'web',
    summary: 'QwenCloud through the /try-ai web session, bridged natively.',
    description:
      'QwenCloud models through the qwencloud.com /try-ai web session, natively bridged by ' +
      'the gateway (no sidecar). Set QWENCLOUD_WEB_SESSION to the session JSON captured by ' +
      'npm run auth:qwencloud-web; Baxia anti-bot clearance is harvested automatically. ' +
      'Image generation rides the /try-ai Image Generation scene as a zelda async task — ' +
      'model qwencloud-web/qwen-image-3.0-pro, size maps to the scene\u2019s W*H grids ' +
      '(auto default), native n up to 6, both b64_json and public dashscope OSS URLs are ' +
      'returned. See docs/QWENCLOUD-WEB-GUIDE.md.',
    auth: {
      methods: ['api-key'],
      preferred: 'api-key',
      envVars: ['QWENCLOUD_WEB_SESSION']
    },
    capabilities: ['chat', 'stream', 'messages', 'image-generation'],
    defaultEnabled: false,
    enableEnvVar: 'ENABLE_QWENCLOUD_WEB_PROVIDER'
  },
  {
    id: 'deepseek',
    displayName: 'DeepSeek API',
    kind: 'api',
    summary: 'Pay-as-you-go DeepSeek API — flash + v4-pro, 1M-token context.',
    description:
      "DeepSeek's official OpenAI-compatible API at api.deepseek.com — pay-as-you-go keys " +
      'from platform.deepseek.com serve deepseek-flash (V4.1-Flash, vision, thinking on by ' +
      'default) and deepseek-v4-pro, both with 1M-token context. Set DEEPSEEK_API_KEY to a ' +
      'key from platform.deepseek.com. See docs/DEEPSEEK-GUIDE.md.',
    auth: {
      methods: ['api-key'],
      preferred: 'api-key',
      envVars: ['DEEPSEEK_API_KEY']
    },
    capabilities: ['chat', 'stream', 'messages'],
    defaultEnabled: false,
    enableEnvVar: 'ENABLE_DEEPSEEK_PROVIDER'
  },
  {
    id: 'deepseek-web',
    displayName: 'DeepSeek Web Chat',
    kind: 'web',
    summary: 'The free chat.deepseek.com chat, bridged natively.',
    description:
      'The free chat.deepseek.com web chat bridged natively — a hand-signed-in session token ' +
      '(npm run auth:deepseek-web) serves deepseek-chat and deepseek-reasoner (thinking) with ' +
      'per-request Baxia proof-of-work solved locally. Set DEEPSEEK_WEB_TOKEN or run the login ' +
      'capture. See docs/DEEPSEEK-WEB-GUIDE.md.',
    auth: {
      methods: ['api-key'],
      preferred: 'api-key',
      envVars: ['DEEPSEEK_WEB_TOKEN']
    },
    capabilities: ['chat', 'stream', 'messages'],
    defaultEnabled: false,
    enableEnvVar: 'ENABLE_DEEPSEEK_WEB_PROVIDER'
  },
  {
    id: 'grok-web',
    displayName: 'Grok Web Chat',
    kind: 'web',
    summary: 'The free grok.com chat over a resident Chrome session.',
    description:
      'The free grok.com web chat bridged through a resident Chrome — a hand-signed-in ' +
      'session (npm run auth:grok-web) serves the account tier\u2019s modes over the live ' +
      'WebSocket gateway, with the notetaker thinking summary surfaced as reasoning. ' +
      'Models are tier-honest, live-verified per account: a free tier completes grok-chat-fast ' +
      'and grok-chat-auto turns (expert/heavy stay subscription-gated). Image generation ' +
      '(imagine) rides the dedicated imagine listener on the same resident session — free ' +
      'tier included, grok-web/grok-imagine-image, native n up to 4, size maps to aspect ' +
      'ratio, and both b64_json and public imagine-public.x.ai URLs are returned. ' +
      'Set GROK_WEB_SESSION or run the login capture. See docs/GROK-WEB-GUIDE.md ' +
      '("Image generation" section).',
    auth: {
      methods: ['api-key'],
      preferred: 'api-key',
      envVars: ['GROK_WEB_SESSION']
    },
    capabilities: ['chat', 'stream', 'messages', 'image-generation'],
    defaultEnabled: false,
    enableEnvVar: 'ENABLE_GROK_WEB_PROVIDER'
  },
  {
    id: 'kimi-web',
    displayName: 'Kimi Web Chat',
    kind: 'web',
    summary: 'The free kimi.com chat over its Connect protocol.',
    description:
      'The free kimi.com web chat bridged natively over its Connect protocol — a hand-signed-in ' +
      'session (npm run auth:kimi-web) serves the account tier\u2019s live models with the refresh ' +
      'token auto-exchanged for access tokens and written back. Models are tier-honest, ' +
      'live-verified per account: a free (Adagio) tier completes kimi-chat (\u00b1 thinking) and ' +
      'K3 turns (K2.8 Preview stays gated). Set KIMI_WEB_TOKEN or run the login capture. ' +
      'See docs/KIMI-WEB-GUIDE.md.',
    auth: {
      methods: ['api-key'],
      preferred: 'api-key',
      envVars: ['KIMI_WEB_TOKEN']
    },
    capabilities: ['chat', 'stream', 'messages'],
    defaultEnabled: false,
    enableEnvVar: 'ENABLE_KIMI_WEB_PROVIDER'
  },
  {
    id: 'mimo',
    displayName: 'MiMo API',
    kind: 'api',
    summary: "Pay-as-you-go Xiaomi MiMo API — natively audio-capable V2.6 chat + V2.5 TTS/ASR.",
    description:
      "Xiaomi MiMo's official OpenAI-compatible API at api.xiaomimimo.com — pay-as-you-go keys " +
      'from platform.xiaomimimo.com serve the V2.6 series (mimo-v2.6-flash, mimo-v2.6-pro and ' +
      'mimo-v2.6-pro-ultraspeed), all thinking by default. V2.6 landed NATIVELY audio-capable ' +
      'for chat (2026-10-28, Part C C-2): the trio takes input_audio content parts on ' +
      'chat/completions, forwarded verbatim. TTS/ASR ride the chat-completions ' +
      'dialect on the retirement-flagged V2.5 series: mimo-v2.5-tts (text in an assistant-role ' +
      'message, 8 voices + default, WAV) and mimo-v2.5-asr (bare input_audio part, mp3/wav, ' +
      '$0.074/h) — re-verify on every probe round (the V2.5 text models died 2026-10-21). ' +
      'Set MIMO_API_KEY to a key from platform.xiaomimimo.com. See docs/MIMO-GUIDE.md.',
    auth: {
      methods: ['api-key'],
      preferred: 'api-key',
      envVars: ['MIMO_API_KEY']
    },
    capabilities: ['chat', 'stream', 'speech-generation', 'speech-transcription', 'audio-input'],
    defaultEnabled: false,
    enableEnvVar: 'ENABLE_MIMO_PROVIDER'
  },
  {
    id: 'mimo-web',
    displayName: 'MiMo Web Chat',
    kind: 'web',
    summary: 'The free MiMo AI Studio web chat, bridged natively.',
    description:
      'The free MiMo AI Studio web chat (aistudio.xiaomimimo.com) bridged natively — a ' +
      'hand-signed-in Xiaomi session (npm run auth:mimo-web) serves the live V2.6 models ' +
      'over plain JSON + named SSE events, with the short-lived serviceToken re-minted ' +
      'from the Xiaomi passport on 401 and written back. Models are tier-honest, ' +
      'live-verified per account: a free tier completes mimo-v2.6-flash and mimo-v2.6-pro ' +
      'turns (the listed UltraSpeed id is rejected in-stream; old versions risk bans). ' +
      'Set MIMO_WEB_TOKEN (or MIMO_WEB_SESSION) or run the login capture. ' +
      'See docs/MIMO-WEB-GUIDE.md.',
    auth: {
      methods: ['api-key'],
      preferred: 'api-key',
      envVars: ['MIMO_WEB_TOKEN', 'MIMO_WEB_SESSION']
    },
    capabilities: ['chat', 'stream', 'messages'],
    defaultEnabled: false,
    enableEnvVar: 'ENABLE_MIMO_WEB_PROVIDER'
  },
  {
    id: 'openrouter',
    displayName: 'OpenRouter',
    kind: 'api',
    summary: 'One API routing to 500+ models across 60+ vendors.',
    description:
      'The OpenRouter aggregator — one OpenAI-compatible API (openrouter.ai/api/v1) routing to ' +
      '500+ models across 60+ vendors (DeepSeek, Z.AI, OpenAI, Anthropic, Google, Qwen, ' +
      'Moonshot, MiniMax, NVIDIA, Tencent, Meta, the mysterious Stealth lab and the rest of ' +
      "the long tail). Usage-based credits from openrouter.ai/keys with per-key limits; " +
      "':free' model variants make trying it free (50 req/day). Requests send attribution " +
      "headers and default to provider routing { data_collection: 'deny' }. " +
      "Image edits ride the same images endpoint with input_references (per-model reference caps from OpenRouter's images models listing; the prompt addresses each reference in order). " +
      'Audio (2026-11-04, M4 sweep): OpenRouter dropped its whole TTS/ASR lane — zero tts/whisper/chirp ' +
      'ids remain in the public catalog, the audio statics were un-curated and the native connectors ' +
      '(grok/minimax/qwencloud/mimo/zai/openai…) cover TTS/ASR; the speech methods stay as passthrough ' +
      'on explicit ids. ' +
      'Audio as chat INPUT (2026-10-28, Part C): input_audio content parts on chat/completions, ' +
      'verbatim passthrough on a live-verified shortlist (qwen3.8-omni-flash, the openai gpt-audio pair, ' +
      'voxtral-small-24b). ' +
      'Set OPENROUTER_API_KEY to a key from openrouter.ai/keys. See docs/OPENROUTER-GUIDE.md.',
    auth: {
      methods: ['api-key'],
      preferred: 'api-key',
      envVars: ['OPENROUTER_API_KEY']
    },
    capabilities: ['chat', 'stream', 'image-generation', 'image-edit', 'audio-input'],
    defaultEnabled: false,
    enableEnvVar: 'ENABLE_OPENROUTER_PROVIDER'
  },
  {
    id: 'grok',
    displayName: 'Grok API',
    kind: 'api',
    summary: 'Pay-as-you-go xAI API — grok-4.7 flagship + images + audio.',
    description:
      "xAI's official OpenAI-compatible API at api.x.ai/v1 — pay-as-you-go keys from " +
      'console.x.ai serve grok-4.7, the current flagship (500k-token context; a fast ' +
      'variant of the same model costs 2x). The id map stays swappable for Grok 5. ' +
      'Audio (2026-10-26): model-less TTS on POST /v1/tts (28 multilingual voices, ' +
      'mp3/wav/pcm codecs, speed 0.7–1.5) + STT on POST /v1/stt ' +
      '(grok-voice-transcribe-2.0, per-word timestamps) — the grok/grok-tts and ' +
      'grok/grok-voice-transcribe-2.0 statics steer the gateway audio routes. ' +
      'Set XAI_API_KEY to a key from console.x.ai. See docs/GROK-GUIDE.md.',
    auth: {
      methods: ['api-key'],
      preferred: 'api-key',
      envVars: ['XAI_API_KEY']
    },
    capabilities: ['chat', 'stream', 'image-generation', 'image-edit', 'speech-generation', 'speech-transcription'],
    defaultEnabled: false,
    enableEnvVar: 'ENABLE_GROK_PROVIDER'
  },
  {
    id: 'kimi',
    displayName: 'Kimi API',
    kind: 'api',
    summary: 'Pay-as-you-go Moonshot API — kimi-k3.1-pro + kimi-k3 + the k2.7-code pair.',
    description:
      "Moonshot AI's official OpenAI-compatible API at api.moonshot.ai/v1 — pay-as-you-go " +
      'keys from platform.kimi.ai serve kimi-k3.1-pro (the new flagship-tier thinking id, ' +
      'live-pinned 2026-11-04; temperature must stay 1), kimi-k3 (the open-weight flagship; ' +
      'calling it requires a $1 minimum top-up) and the kimi-k2.7-code pair. The ' +
      "catalog is curated to the current kimi ids (the live /models listing also " +
      'carries the previous-gen kimi-k2.6). ' +
      'Set KIMI_API_KEY to a key from platform.kimi.ai. See docs/KIMI-GUIDE.md.',
    auth: {
      methods: ['api-key'],
      preferred: 'api-key',
      envVars: ['KIMI_API_KEY']
    },
    capabilities: ['chat', 'stream', 'messages'],
    defaultEnabled: false,
    enableEnvVar: 'ENABLE_KIMI_PROVIDER'
  },
  {
    id: 'hunyuan',
    displayName: 'Hunyuan API',
    kind: 'api',
    summary: 'Tencent Hunyuan (TokenHub) — hy4-preview chat + v3 images.',
    description:
      "Tencent's official OpenAI-compatible Hunyuan API (TokenHub) — the " +
      'international gateway at tokenhub-intl.tencentcloudmaas.com/v1 serves the ' +
      'hy4-preview flagship and hy3 on pay-as-you-go keys from the TokenHub console ' +
      '(CN-account surfaces exist via HUNYUAN_BASE_URL). The catalog is curated to ' +
      'the current chat ids (translation-only and roleplay families stay out) plus ' +
      'the hy-image-v3 and hy-image-v3.5-preview image models — generation and ' +
      'reference-conditioned editing on the /wand/hunyuan-image/ endpoints. ' +
      'Set HUNYUAN_API_KEY to a key from console.tencentcloud.com/tokenhub/apikey. ' +
      'See docs/HUNYUAN-GUIDE.md.',
    auth: {
      methods: ['api-key'],
      preferred: 'api-key',
      envVars: ['HUNYUAN_API_KEY']
    },
    capabilities: ['chat', 'stream', 'messages', 'image-generation', 'image-edit'],
    defaultEnabled: false,
    enableEnvVar: 'ENABLE_HUNYUAN_PROVIDER'
  },
  {
    id: 'minimax',
    displayName: 'MiniMax API',
    kind: 'api',
    summary: 'Pay-as-you-go MiniMax API — M3 thinking flagship + M2.7.',
    description:
      "MiniMax's official OpenAI-compatible API at api.minimax.io/v1 — pay-as-you-go " +
      'API keys from platform.minimax.io serve the M3 thinking flagship (tiered ' +
      'pricing above and below 512k input tokens) and M2.7. The catalog is curated ' +
      'to the live MiniMax-M3 and MiniMax-M2.7 ids (canonical casing is capitalized; ' +
      'the still-listed M2/M2.1/M2.5 generations and highspeed variants stay out). ' +
      'TTS (2026-10-26): t2a_v2 on the speech-2.8 generation — hex-audio envelope ' +
      'unwrapped to bytes, system voices required (alloy default maps to ' +
      'English_expressive_narrator), speed 0.5–2.0, mp3/wav/pcm/flac/opus; no ASR ' +
      '(upstream 404s). ' +
      'Set MINIMAX_API_KEY to a PAYG API key from platform.minimax.io (not the ' +
      'Token Plan Subscription Key). See docs/MINIMAX-GUIDE.md.',
    auth: {
      methods: ['api-key'],
      preferred: 'api-key',
      envVars: ['MINIMAX_API_KEY']
    },
    capabilities: ['chat', 'stream', 'messages', 'image-generation', 'image-edit', 'speech-generation'],
    defaultEnabled: false,
    enableEnvVar: 'ENABLE_MINIMAX_PROVIDER'
  },
  {
    id: 'minimax-token-plan',
    displayName: 'MiniMax Token Plan',
    kind: 'subscription',
    summary: 'MiniMax Token Plan subscription — flat fee against quota windows.',
    description:
      "MiniMax's Token Plan subscription — one flat fee (Plus $22 / Max $55 / Ultra " +
      '$132 per month) against 5-hour rolling + weekly quota windows, usage metered ' +
      'at PAYG-equivalent rates. The Subscription Key comes from platform.minimax.io ' +
      '→ Account → Billing → Token Plan and is NOT interchangeable with the PAYG API ' +
      'key. Serves the M3/M2.7 pair plus MiniMax-M3.1-Flash (renamed from the ' +
      'Token-Plan-only -Preview id upstream — 2026-11-04 it lists on BOTH plans\u2019 ' +
      '/models) ' +
      'and the image-01 image model (live 2026-10-12: the Subscription Key is accepted ' +
      'on /v1/image_generation, and image turns draw on neither quota window). ' +
      'TTS twin (2026-10-26): t2a_v2 accepts the Subscription Key too — speech-2.8 ' +
      'statics inherited, same draws-on-neither-window posture. ' +
      'See docs/MINIMAX-GUIDE.md.',
    auth: {
      methods: ['api-key'],
      preferred: 'api-key',
      envVars: ['MINIMAX_TOKEN_PLAN_API_KEY']
    },
    capabilities: ['chat', 'stream', 'messages', 'image-generation', 'image-edit', 'speech-generation'],
    defaultEnabled: false,
    enableEnvVar: 'ENABLE_MINIMAX_TOKEN_PLAN_PROVIDER'
  },
  {
    id: 'minimax-web',
    displayName: 'MiniMax Agent Web Chat',
    kind: 'web',
    summary: 'The free MiniMax Agent consumer chat, bridged natively.',
    description:
      'The free MiniMax Agent consumer chat (agent.minimax.io — a SEPARATE login from ' +
      'the platform API) bridged natively over its signed-fingerprint HTTP dialect: a ' +
      'hand-signed-in session (npm run auth:minimax-web) carries TWO rotating JWTs plus ' +
      'per-request MD5 signatures (x-signature, yy) over an ordered fingerprint query. ' +
      'The token pair auto-renews on 401 and is written back; every turn creates and ' +
      'deletes a throwaway chat. Models are tier-honest, live-verified on the free ' +
      '(Go) tier: MiniMax-M3.1-Flash (graduated from -Preview upstream; the M2.7 ' +
      'pair left the free-tier config listing 2026-10-22), M3 (plain + :thinking; ' +
      'thinking rides reasoning_content). Image generation rides ' +
      'the same signed bridge as an agentic tool loop (roadmap spec #16): the ' +
      'minimax-web/image-01 static steers the agent\u2019s connector tool, size maps to ' +
      'aspect ratio + resolution, and every render carries a baked "Generated by ' +
      'MiniMax AI" watermark. Image editing (E7, live 2026-10-26) rides the same ' +
      'loop with the reference URLs steering the tool\u2019s input_urls parameter — ' +
      'public http(s) URLs only (the agent bridges external ones by re-upload), ' +
      'multiple references supported, and edit renders come back unwatermarked. ' +
      'Set MINIMAX_WEB_TOKEN to the ' +
      'session blob or run the login capture. See docs/MINIMAX-WEB-GUIDE.md.',
    auth: {
      methods: ['api-key'],
      preferred: 'api-key',
      envVars: ['MINIMAX_WEB_TOKEN']
    },
    capabilities: ['chat', 'stream', 'messages', 'image-generation', 'image-edit'],
    defaultEnabled: false,
    enableEnvVar: 'ENABLE_MINIMAX_WEB_PROVIDER'
  },
  {
    id: 'mistral',
    displayName: 'Mistral API',
    kind: 'api',
    summary: 'Pay-as-you-go Mistral API — Large 3 flagship + Medium 3.5.',
    description:
      "Mistral AI's official OpenAI-compatible API at api.mistral.ai/v1 (La Plateforme) — " +
      'pay-as-you-go API keys from console.mistral.ai serve the open-weight Large 3 ' +
      'flagship and Medium 3.5. The catalog is curated to the current generalist pair ' +
      '(the deprecated Magistral/Devstral/Pixtral families stay out). A Vibe Pro ' +
      "subscription ($14.99/mo) includes $30/mo of API credits that spend from the same " +
      'key. Audio (2026-10-26): Voxtral TTS on /v1/audio/speech (JSON+b64 envelope, ' +
      'six en_paul_* ivc voices, pcm/wav/mp3/flac/opus, no speed/instructions — strict ' +
      'schema) + transcription on /v1/audio/transcriptions (mistral usage block with ' +
      'audio_tokens; no timestamps — json/text only). ' +
      'Audio as chat INPUT (2026-10-28, Part C): input_audio content parts on chat/completions, ' +
      'verbatim passthrough on voxtral-small-latest chat (audio_tokens metered; the docs-derived mini id does not exist upstream). ' +
      'Set MISTRAL_API_KEY to a key from console.mistral.ai. ' +
      'See docs/MISTRAL-GUIDE.md.',
    auth: {
      methods: ['api-key'],
      preferred: 'api-key',
      envVars: ['MISTRAL_API_KEY']
    },
    capabilities: ['chat', 'stream', 'speech-generation', 'speech-transcription', 'audio-input'],
    defaultEnabled: false,
    enableEnvVar: 'ENABLE_MISTRAL_PROVIDER'
  },
  {
    id: 'cohere',
    displayName: 'Cohere API',
    kind: 'api',
    summary: 'Pay-as-you-go Cohere API — Command A+ flagship + Command A family.',
    description:
      "Cohere's official OpenAI-compatible Chat lane at " +
      'api.cohere.com/compatibility/v1 — pay-as-you-go API keys from ' +
      'dashboard.cohere.com serve the Command A family: command-a-plus-05-2026 ' +
      '(the May 2026 MoE flagship), command-a-03-2025 and ' +
      'command-a-reasoning-08-2025. Everything pre-Command-A died in the ' +
      '2025-09 deprecation wave and stays out, as do the specialist ' +
      'vision/translate siblings and the embed/rerank families (chat connector ' +
      'only). Set COHERE_API_KEY to an API key from dashboard.cohere.com. ' +
      'See docs/COHERE-GUIDE.md.',
    auth: {
      methods: ['api-key'],
      preferred: 'api-key',
      envVars: ['COHERE_API_KEY']
    },
    capabilities: ['chat', 'stream'],
    defaultEnabled: false,
    enableEnvVar: 'ENABLE_COHERE_PROVIDER'
  },
  {
    id: 'perplexity',
    displayName: 'Perplexity Agent API',
    kind: 'api',
    summary: 'Perplexity Agent API — open-weight + cross-vendor model slugs.',
    description:
      "Perplexity's Agent API at api.perplexity.ai/v1 — an OpenAI Responses-protocol " +
      'endpoint hosting open-weight models under vendor-slug ids (the catalog also lists ' +
      'cross-vendor anthropic/openai/google/xai slugs). Pay-as-you-go pplx- keys from ' +
      'console.perplexity.ai serve the curated quartet: Kimi K3, GLM 5.3, GLM 5.3 Flash, ' +
      'Nemotron 3.5 Super (the nemotron-3-ultra static died upstream and swapped ' +
      '2026-11-04 — live-pinned on /v1/responses). Chat and /v1/messages ride the gateway chat translation over ' +
      'Responses. Set PERPLEXITY_API_KEY. See docs/PERPLEXITY-GUIDE.md.',
    auth: {
      methods: ['api-key'],
      preferred: 'api-key',
      envVars: ['PERPLEXITY_API_KEY']
    },
    capabilities: ['chat', 'stream', 'responses'],
    defaultEnabled: false,
    enableEnvVar: 'ENABLE_PERPLEXITY_PROVIDER'
  },
  {
    id: 'nim',
    displayName: 'NVIDIA NIM API',
    kind: 'api',
    summary: 'NVIDIA NIM API — Nemotron chat (audio-capable omni) + FLUX images on nvapi- keys.',
    description:
      "NVIDIA's official NIM API at integrate.api.nvidia.com/v1 — OpenAI-compatible " +
      'chat completions for the Nemotron model family, keyed with nvapi- keys from ' +
      'build.nvidia.com. The catalog is curated to the Nemotron 3 Ultra 550B-A55B ' +
      'flagship, the Nemotron 3.5 Lightning fast companion and the audio-capable ' +
      'Nemotron 3 Nano Omni reasoning model (the ~80-id public catalog mixes in guard ' +
      'models, embedders and legacy generations). Nemotron ' +
      'reasoning is on by default and streams as reasoning_content. Chat audio INPUT ' +
      '(2026-10-28, Part C C-2): the omni static takes audio content parts on ' +
      'chat/completions, translated to the audio_url data-URL dialect (OpenAI ' +
      'input_audio is silently dropped upstream). ' +
      'Hosted FLUX.1-schnell and FLUX.1-dev image generation ride per-model genai endpoints on ai.api.nvidia.com (a different host from chat, same key), returning base64 JPEG. ' +
      'Set NVIDIA_API_KEY to an API key from build.nvidia.com. ' +
      'See docs/NIM-GUIDE.md.',
    auth: {
      methods: ['api-key'],
      preferred: 'api-key',
      envVars: ['NVIDIA_API_KEY']
    },
    capabilities: ['chat', 'stream', 'image-generation', 'audio-input'],
    defaultEnabled: false,
    enableEnvVar: 'ENABLE_NVIDIA_PROVIDER'
  },
  {
    id: 'gemini',
    displayName: 'Gemini API (Google AI)',
    kind: 'api',
    summary: 'Google AI Studio API — the Nano Banana image family and Gemini TTS.',
    description:
      "Google's Generative Language API at generativelanguage.googleapis.com — an image-first " +
      'connector over the Interactions API (/v1beta/interactions) serving the Nano Banana family: ' +
      'gemini-nano-banana-2.1 (workhorse), gemini-3-pro-image (Nano Banana Pro premium) and ' +
      'gemini-3.1-flash-lite-image (cheap 1K-only tier), all returning inline base64 JPEG with a ' +
      'SynthID watermark. size WxH translates to aspect_ratio (snap over 14 ratios) + image_size ' +
      '(1K/2K/4K; the lite tier is 1K-only). Text-to-speech rides the SAME interactions endpoint ' +
      '(gemini-3.8-flash-tts + flash-lite-tts, WAV-only, 30 prebuilt voices) on /v1/audio/speech. Chat on the direct API is future scope — this ' +
      'connector serves /v1/images/generations, reference-image edits on /v1/images/edits (inline base64 references) and /v1/audio/speech. Set GEMINI_API_KEY to an API key from ' +
      'aistudio.google.com (AI Studio). See docs/GEMINI-GUIDE.md.',
    auth: {
      methods: ['api-key'],
      preferred: 'api-key',
      envVars: ['GEMINI_API_KEY']
    },
    capabilities: ['image-generation', 'image-edit', 'speech-generation'],
    defaultEnabled: false,
    enableEnvVar: 'ENABLE_GEMINI_PROVIDER'
  },
  {
    id: 'zai',
    displayName: 'Z.AI API (PAYG Images + ASR)',
    kind: 'api',
    summary: 'Z.AI pay-as-you-go image API — glm-image + cogview, plus glm-asr transcription.',
    description:
      'Z.AI pay-as-you-go open platform at api.z.ai — an image-first connector over ' +
      '/api/paas/v4/images/generations serving glm-image (quality hd/standard forwarded ' +
      'natively — the first connector where the gateway quality parameter is real) and ' +
      'cogview-4-250304. size WxH snaps to each model 7-value preset table; upstream ' +
      'returns 30-day public mfile.z.ai URLs (response_format url honored, b64 via ' +
      'server-side download — bytes are always JPEG behind a .png URL, Z.AI-watermarked); ' +
      'n is sequential capped at 4 (upstream ignores it). Audio (2026-10-27, audio ' +
      'Phase 2): glm-asr-2512 transcription on /v1/audio/transcriptions (multipart, ' +
      '≤30s/≤25MB — no hosted TTS exists on api.z.ai). GLM chat does NOT route here — ' +
      'that stays on zai-subscription/zai-web. Set ZAI_API_KEY to a PAYG key from the ' +
      'Z.AI console and keep the account balance topped up. See docs/ZAI-API-GUIDE.md.',
    auth: {
      methods: ['api-key'],
      preferred: 'api-key',
      envVars: ['ZAI_API_KEY']
    },
    capabilities: ['image-generation', 'speech-transcription'],
    defaultEnabled: false,
    enableEnvVar: 'ENABLE_ZAI_PROVIDER'
  },
  {
    id: 'openai-compatible',
    displayName: 'OpenAI-compatible Endpoint',
    kind: 'compat',
    summary: 'Bring any OpenAI-compatible endpoint — presets or self-hosted.',
    description:
      'Bring any OpenAI-compatible endpoint: Groq, Cerebras, Together, Fireworks, ' +
      'DeepInfra, Novita, SiliconFlow, Chutes (host presets ship built in) or a ' +
      'self-hosted vLLM/ollama server. Single endpoint via OPENAI_COMPATIBLE_BASE_URL ' +
      '+ OPENAI_COMPATIBLE_API_KEY, or several named endpoints via the gitignored ' +
      '.miaw/openai-compatible.json config file (each entry names its own key env, ' +
      'e.g. GROQ_API_KEY). Image generation passes through wherever the host implements ' +
      '/v1/images/generations (together, siliconflow and novita presets ship curated ' +
      'image models); image editing rides the same route for the doc-verified Kontext ' +
      'lanes (siliconflow FLUX.1-Kontext family + together kontext pro/max). Audio ' +
      'rides two lanes: TTS/ASR on /v1/audio/* where the host documents them (groq, ' +
      'deepinfra, siliconflow TTS — the Phase 3 dialect table; sambanova\u2019s ASR entry ' +
      'retired 2026-11-04 when Whisper-Large-V3 left its catalog), and ' +
      'audio as chat INPUT on /v1/chat/completions for the deepinfra Voxtral pair + ' +
      'siliconflow Qwen3-Omni pair (Part C C-3, hermetic — preset keys absent by ' +
      'choice; custom self-hosted hosts get the input_audio passthrough). ' +
      'See docs/OPENAI-COMPATIBLE-GUIDE.md.',
    auth: {
      methods: ['api-key'],
      preferred: 'api-key',
      envVars: ['OPENAI_COMPATIBLE_API_KEY']
    },
    // The bare descriptor claims the surfaces the LANE serves on some
    // preset (or custom host): images (standing convention), speech halves +
    // audio-input (added with Part C C-3 — per-endpoint claims in
    // openai-compatible-endpoints.ts stay the preset-gated truth).
    capabilities: [
      'chat',
      'stream',
      'image-generation',
      'image-edit',
      'speech-generation',
      'speech-transcription',
      'audio-input'
    ],
    defaultEnabled: false,
    enableEnvVar: 'ENABLE_OPENAI_COMPATIBLE_PROVIDER'
  },
  {
    id: 'qoder',
    displayName: 'Qoder Forward API',
    kind: 'subscription',
    summary: 'Qoder Forward API on plan credits via a Personal Access Token.',
    description:
      "Alibaba's agentic coding platform through its official Forward API at " +
      'api.qoder.com/v1 — OpenAI-shaped chat completions that take a Personal ' +
      'Access Token (pt-…) as a plain Bearer and draw subscription-plan credits ' +
      '(Free trial 300 / Lite 1k / Pro 2k / Pro+ 6k / Ultra 20k credits per month; ' +
      'the full multi-vendor lineup — Qwen3.8-Max, DeepSeek-V4, GLM-5.3, Kimi-K3, ' +
      'MiniMax-M2.7 — arrives from Pro up). Catalog ships hermetic-first on the ' +
      'tier keys (auto/ultimate/performance/efficient); the live /models probe ' +
      'widens it once a PAT lands. Set QODER_API_KEY to a PAT from ' +
      'qoder.com/account/integrations. See docs/QODER-GUIDE.md.',
    auth: {
      methods: ['api-key'],
      preferred: 'api-key',
      envVars: ['QODER_API_KEY']
    },
    capabilities: ['chat', 'stream'],
    defaultEnabled: false,
    enableEnvVar: 'ENABLE_QODER_PROVIDER'
  },
  {
    id: 'qoder-web',
    displayName: 'Qoder Client Protocol',
    kind: 'web',
    summary: "Qoder's COSY client protocol on plan credits via a PAT.",
    description:
      'The COSY-signed client-protocol gateway the Qoder IDE/CLI speak ' +
      '(api3.qoder.sh/algo/api/v2/…): a PAT (pt-…) is exchanged for a short-lived ' +
      'job token, every request carries the RSA/AES/MD5 COSY header suite, and the ' +
      'chat SSE rides a double envelope with reasoning deltas and usage snapshots. ' +
      'Live-verified 2026-10-21: 13 wire keys on plan credits (tier keys + ' +
      'Qwen3.8-Max/Flash, Qwen3.7-Plus, DeepSeek-V4-Pro/Flash, GLM-5.3(+Flash), ' +
      'Kimi-K3/K2.8, MiniMax-M3.1-Flash). Set QODER_WEB_PAT to a PAT from ' +
      'qoder.com/account/integrations. See docs/QODER-WEB-GUIDE.md.',
    auth: {
      methods: ['api-key'],
      preferred: 'api-key',
      envVars: ['QODER_WEB_PAT']
    },
    capabilities: ['chat', 'stream'],
    defaultEnabled: false,
    enableEnvVar: 'ENABLE_QODER_WEB_PROVIDER'
  }
];

export function getProviderDescriptor(id: string): ProviderDescriptor | undefined {
  return PROVIDER_CATALOG.find((provider) => provider.id === id);
}

export function isProviderEnabled(
  descriptor: ProviderDescriptor,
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
    enableKimiWebProvider?: boolean;
    enableKimiProvider?: boolean;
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
    enableQoderProvider?: boolean;
    enableQoderWebProvider?: boolean;
  } = {}
): boolean {
  if (descriptor.defaultEnabled) {
    return true;
  }

  switch (descriptor.id) {
    case 'codex':
      return options.enableCodexProvider === true;
    case 'openai-subscription':
      return (
        options.enableOpenAISubscriptionProvider === true ||
        options.enableOpenAISubscriptionImageProvider === true
      );
    case 'zai-subscription':
      return options.enableZaiSubscriptionProvider === true;
    case 'zai-web':
      return options.enableZaiWebProvider === true;
    case 'qwen-web':
      return options.enableQwenWebProvider === true;
    case 'chatgpt-web':
      return options.enableChatgptWebProvider === true;
    case 'gemini-web':
      return options.enableGeminiWebProvider === true;
    case 'qwencloud':
      return options.enableQwencloudProvider === true;
    case 'qwencloud-web':
      return options.enableQwencloudWebProvider === true;
    case 'deepseek':
      return options.enableDeepseekProvider === true;
    case 'deepseek-web':
      return options.enableDeepseekWebProvider === true;
    case 'mimo':
      return options.enableMimoProvider === true;
    case 'mimo-web':
      return options.enableMimoWebProvider === true;
    case 'openrouter':
      return options.enableOpenrouterProvider === true;
    case 'grok':
      return options.enableGrokProvider === true;
    case 'grok-web':
      return options.enableGrokWebProvider === true;
    case 'kimi-web':
      return options.enableKimiWebProvider === true;
    case 'kimi':
      return options.enableKimiProvider === true;
    case 'hunyuan':
      return options.enableHunyuanProvider === true;
    case 'minimax':
      return options.enableMinimaxProvider === true;
    case 'minimax-token-plan':
      return options.enableMinimaxTokenPlanProvider === true;
    case 'minimax-web':
      return options.enableMinimaxWebProvider === true;
    case 'mistral':
      return options.enableMistralProvider === true;
    case 'cohere':
      return options.enableCohereProvider === true;
    case 'perplexity':
      return options.enablePerplexityProvider === true;
    case 'nim':
      return options.enableNvidiaProvider === true;
    case 'gemini':
      return options.enableGeminiProvider === true;
    case 'zai':
      return options.enableZaiProvider === true;
    case 'openai-compatible':
      return options.enableOpenaiCompatibleProvider === true;
    case 'qoder':
      return options.enableQoderProvider === true;
    case 'qoder-web':
      return options.enableQoderWebProvider === true;
    default:
      return false;
  }
}
