export type ProviderId = 'openai' | 'anthropic' | string;

export type ChatRole = 'system' | 'user' | 'assistant' | 'tool';

/**
 * Audio-input formats on the chat content-parts lane (audio roadmap Part C,
 * PC-6): the OpenAI `input_audio` enum, no transcoding. Mimes derive
 * (`audio/wav`, `audio/mpeg`).
 */
export type AudioInputFormat = 'wav' | 'mp3';

/**
 * Hub content parts (audio roadmap Part C, PC-2): `text` is the plain part;
 * `audio` is the CANONICAL internal form every client audio shape normalizes
 * to at the boundary (`chat-content-parts.ts`) and every wired provider
 * translates from — never sent upstream as-is.
 */
export type ChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'audio'; data: string; format: AudioInputFormat };

// OpenAI-shaped (the internal hub format)
export interface ProviderToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export interface ProviderTool {
  type: 'function';
  function: {
    name: string;
    description?: string;
    parameters?: Record<string, unknown>;
  };
}

export type ProviderToolChoice =
  | 'auto'
  | 'none'
  | 'required'
  | { type: 'function'; function: { name: string } };

/** OpenAI stream fragment shape — fields arrive incrementally, all optional. */
export interface ProviderToolCallDelta {
  index?: number;
  id?: string;
  type?: 'function';
  function?: { name?: string; arguments?: string };
}

export interface ChatMessage {
  role: ChatRole;
  /**
   * Plain text, or content parts on the audio-input lane (Part C): text
   * parts plus the canonical internal audio part. Text-parts arrays flatten
   * back to strings for providers without an audio dialect (PC-2), so
   * string traffic is untouched everywhere.
   */
  content: string | ChatContentPart[];
  /** Assistant tool-call requests (role `'assistant'`). */
  tool_calls?: ProviderToolCall[];
  /** Tool-result correlation id (role `'tool'`). */
  tool_call_id?: string;
}

/** Reasoning-effort levels accepted across the gateway's request surfaces. */
export type ReasoningEffort = 'minimal' | 'low' | 'medium' | 'high' | 'max';

export interface OpenAIChatCompletionRequest {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  max_tokens?: number;
  /** Reasoning-effort hint; providers that support it map it to their native knob. */
  reasoning_effort?: ReasoningEffort;
  /** OpenAI-legit per-request processing tier (e.g. minimax/openai `priority`/`flex`); forwarded verbatim by providers that support it. */
  service_tier?: string;
  /** Per-request provider extension object (e.g. OpenRouter routing prefs). The gateway's own defaults always win: `data_collection: 'deny'` is immutable on openrouter, and core body fields (model, messages, tools, tool_choice, stream, max_tokens, stream_options) can never be overridden through it. */
  provider_options?: Record<string, unknown>;
  tools?: ProviderTool[];
  tool_choice?: ProviderToolChoice;
  stream?: boolean;
}

export interface OpenAIChatCompletionResponse {
  id: string;
  object: 'chat.completion';
  created: number;
  model: string;
  choices: Array<{
    index: number;
    message: {
      role: 'assistant';
      content: string;
    };
    finish_reason: 'stop' | 'length' | 'tool_calls' | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    /** OpenAI detail block; the audio-input lane meters `audio_tokens` here (PC-10). */
    prompt_tokens_details?: {
      audio_tokens?: number;
    };
  };
}

export interface OpenAIModelObject {
  id: string;
  object: 'model';
  created: number;
  owned_by: string;
}

export interface OpenAIModelList {
  object: 'list';
  data: OpenAIModelObject[];
}

export interface ResponsesMessageItem {
  /** Optional on the wire — plain `{role, content}` items are messages too. */
  type?: 'message';
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
}

export interface ResponsesFunctionCallItem {
  type: 'function_call';
  call_id: string;
  name: string;
  arguments: string;
}

export interface ResponsesFunctionCallOutputItem {
  type: 'function_call_output';
  call_id: string;
  output: string;
}

export type ResponsesInputItem =
  | ResponsesMessageItem
  | ResponsesFunctionCallItem
  | ResponsesFunctionCallOutputItem;

/** Flat Responses tool definition (NOT the nested chat shape). */
export interface ResponsesToolDef {
  type: 'function';
  name: string;
  description?: string;
  parameters?: Record<string, unknown>;
  strict?: boolean;
}

export type ResponsesToolChoice =
  | 'auto'
  | 'none'
  | 'required'
  | { type: 'function'; name: string };

export interface OpenAIResponseRequest {
  model: string;
  input: string | ChatMessage[] | ResponsesInputItem[];
  stream?: boolean;
  max_output_tokens?: number;
  tools?: ResponsesToolDef[];
  tool_choice?: ResponsesToolChoice;
  reasoning?: { effort: ReasoningEffort };
}

export interface ResponsesOutputMessageItem {
  type: 'message';
  role: 'assistant';
  content: string;
}

export interface ResponsesOutputFunctionCallItem {
  type: 'function_call';
  call_id: string;
  name: string;
  arguments: string;
}

export type ResponsesOutputItem =
  | ResponsesOutputMessageItem
  | ResponsesOutputFunctionCallItem;

export interface OpenAIResponseObject {
  id: string;
  object: 'response';
  created_at: number;
  model: string;
  output_text: string;
  status: 'completed';
  output?: ResponsesOutputItem[];
  usage?: { input_tokens?: number; output_tokens?: number };
}

export type OpenAIImageResponseFormat = 'url' | 'b64_json';

export interface OpenAIImageGenerationRequest {
  model?: string;
  prompt: string;
  n?: number;
  size?: string;
  quality?: string;
  response_format?: OpenAIImageResponseFormat;
  output_format?: string;
}

export interface OpenAIImageEditRequest extends OpenAIImageGenerationRequest {
  image: string | string[];
  mask?: string;
}

export interface OpenAIImageData {
  url?: string;
  b64_json?: string;
  revised_prompt?: string;
}

export interface OpenAIImagesResponse {
  created: number;
  data: OpenAIImageData[];
}

// Audio (TTS + ASR) — OpenAI-shaped, the audio campaign's protocol reference
// (docs/AUDIO-ROADMAP.md Part A). `model` is `provider/id` everywhere, same
// convention as images.
export interface OpenAISpeechRequest {
  model?: string;
  input: string;
  voice?: string;
  response_format?: string;
  speed?: number;
  /** gpt-4o-mini-tts-only steering; providers without the knob honest-400 it. */
  instructions?: string;
}

/** Uploaded audio as parsed from the multipart body. */
export interface TranscriptionFile {
  data: Uint8Array;
  filename?: string;
  contentType?: string;
}

export interface OpenAITranscriptionRequest {
  model?: string;
  file: TranscriptionFile;
  language?: string;
  prompt?: string;
  /** json (default) | text | srt | verbose_json | vtt. */
  response_format?: string;
  temperature?: number;
}

/**
 * OpenAI-shaped transcription envelope. `text` is the minimum; everything
 * else (duration, language, segments, words, usage) passes through where the
 * upstream provides it (audio-roadmap decision #4: JSON is the ASR currency).
 */
export interface OpenAITranscriptionResponse {
  text: string;
  [key: string]: unknown;
}

// Anthropic-shaped (the /v1/messages surface format)
export interface AnthropicToolDef {
  name: string;
  description?: string;
  input_schema: Record<string, unknown>;
}

export interface AnthropicToolUseBlock {
  type: 'tool_use';
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface AnthropicToolResultBlock {
  type: 'tool_result';
  tool_use_id: string;
  content: string | Array<{ type: 'text'; text: string }>;
  is_error?: boolean;
}

export type AnthropicMessageContent =
  | string
  | Array<{ type: 'text'; text: string } | AnthropicToolUseBlock | AnthropicToolResultBlock>;

export interface AnthropicToolChoice {
  type: 'auto' | 'any' | 'tool';
  name?: string;
  disable_parallel_tool_use?: boolean;
}

export interface AnthropicMessageRequest {
  model: string;
  max_tokens: number;
  messages: Array<{
    role: 'user' | 'assistant';
    content: AnthropicMessageContent;
  }>;
  system?: AnthropicSystemPrompt;
  tools?: AnthropicToolDef[];
  tool_choice?: AnthropicToolChoice;
  stream?: boolean;
  /** Extended thinking. `adaptive` is the only live dialect (2026-10-25+). */
  thinking?: { type: 'enabled'; budget_tokens: number } | { type: 'adaptive' };
  /** Effort knob accompanying adaptive thinking. */
  output_config?: { effort: 'low' | 'medium' | 'high' | 'max' };
}

export interface AnthropicSystemTextBlock {
  type: 'text';
  text: string;
  cache_control?: {
    type: 'ephemeral';
    ttl?: string;
  };
}

export type AnthropicSystemPrompt = string | AnthropicSystemTextBlock[];

export interface AnthropicMessageResponse {
  id: string;
  type: 'message';
  role: 'assistant';
  model: string;
  content: Array<{ type: 'text'; text: string } | AnthropicToolUseBlock>;
  stop_reason: 'end_turn' | 'max_tokens' | 'stop_sequence' | 'tool_use' | null;
  stop_sequence: string | null;
  usage: {
    input_tokens: number;
    output_tokens: number;
  };
}

export interface ProviderTextResult {
  id: string;
  model: string;
  content: string;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    /** Audio input tokens metered by the upstream (`prompt_tokens_details.audio_tokens`). */
    audioInputTokens?: number;
  };
  toolCalls?: ProviderToolCall[];
  finishReason?: 'stop' | 'length' | 'tool_calls' | 'content_filter';
}

export interface ProviderStreamEvent {
  type: string;
  data: unknown;
}

export interface ProviderChatCompletionChunk {
  id: string;
  object: 'chat.completion.chunk';
  created: number;
  model: string;
  choices: Array<{
    index: number;
    delta: {
      role?: 'assistant';
      content?: string;
      /** Extended-thinking text, deepseek/nim convention. */
      reasoning_content?: string;
      /** Incremental tool-call fragments (see ProviderToolCallDelta). */
      tool_calls?: ProviderToolCallDelta[];
    };
    finish_reason: 'stop' | 'length' | 'tool_calls' | 'content_filter' | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: {
      audio_tokens?: number;
    };
  };
}

export interface ProviderRequestBase {
  model: string;
  providerModel: string;
  credential?: ProviderCredential;
}

export interface ProviderModelListRequest {
  credential?: ProviderCredential;
}

export interface ProviderChatCompletionRequest extends ProviderRequestBase {
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  reasoningEffort?: ReasoningEffort;
  serviceTier?: string;
  providerOptions?: Record<string, unknown>;
  tools?: ProviderTool[];
  toolChoice?: ProviderToolChoice;
}

export interface ProviderAnthropicMessageRequest extends ProviderRequestBase {
  messages: AnthropicMessageRequest['messages'];
  system?: AnthropicSystemPrompt;
  maxTokens: number;
  temperature?: number;
  thinking?: { type: 'enabled'; budget_tokens: number } | { type: 'adaptive' };
  /** Companion knob for adaptive thinking (direct API 2026-10-25+). */
  outputConfig?: { effort: 'low' | 'medium' | 'high' | 'max' };
  tools?: AnthropicToolDef[];
  toolChoice?: AnthropicToolChoice;
}

export interface ProviderResponseRequest extends ProviderRequestBase {
  input: OpenAIResponseRequest['input'];
  maxOutputTokens?: number;
  tools?: ResponsesToolDef[];
  toolChoice?: ResponsesToolChoice;
  reasoningEffort?: ReasoningEffort;
}

export interface ProviderImageGenerationRequest extends ProviderRequestBase {
  prompt: string;
  n?: number;
  size?: string;
  quality?: string;
  responseFormat?: OpenAIImageResponseFormat;
  outputFormat?: string;
}

export interface ProviderImageEditRequest extends ProviderImageGenerationRequest {
  image: string | string[];
  mask?: string;
}

export interface ProviderSpeechRequest extends ProviderRequestBase {
  input: string;
  voice: string;
  responseFormat?: string;
  speed?: number;
  instructions?: string;
}

export interface ProviderSpeechResult {
  /** Raw audio bytes — never JSON, never b64 (audio-roadmap decision #4). */
  audio: Uint8Array;
  /** Upstream content-type (e.g. audio/mpeg); rides through to the client. */
  contentType: string;
}

export interface ProviderTranscriptionRequest extends ProviderRequestBase {
  file: TranscriptionFile;
  language?: string;
  prompt?: string;
  responseFormat?: string;
  temperature?: number;
}

export interface ProviderAdapter {
  id: ProviderId;
  /** Whether the provider can carry OpenAI-shaped tools end to end. */
  readonly supportsTools?: boolean;
  /**
   * Whether the provider's chat lane accepts audio content parts (audio
   * roadmap Part C, PC-4): audio parts + provider without this flag →
   * honest 400 at the aggregator, before any provider sees the request.
   */
  readonly supportsAudioInput?: boolean;
  chatCompletion?(request: ProviderChatCompletionRequest): Promise<ProviderTextResult>;
  streamChatCompletion?(
    request: ProviderChatCompletionRequest
  ): AsyncIterable<ProviderStreamEvent>;
  messages?(request: ProviderAnthropicMessageRequest): Promise<ProviderTextResult>;
  streamMessages?(request: ProviderAnthropicMessageRequest): AsyncIterable<ProviderStreamEvent>;
  responses?(request: ProviderResponseRequest): Promise<ProviderTextResult>;
  streamResponses?(request: ProviderResponseRequest): AsyncIterable<ProviderStreamEvent>;
  imageGeneration?(request: ProviderImageGenerationRequest): Promise<OpenAIImagesResponse>;
  imageEdit?(request: ProviderImageEditRequest): Promise<OpenAIImagesResponse>;
  speechGeneration?(request: ProviderSpeechRequest): Promise<ProviderSpeechResult>;
  speechTranscription?(request: ProviderTranscriptionRequest): Promise<OpenAITranscriptionResponse>;
  listModels?(request: ProviderModelListRequest): Promise<string[]>;
  keyStatus?(request: ProviderModelListRequest): Promise<ProviderKeyStatus>;
}

/** Per-key credit/usage snapshot (e.g. OpenRouter GET /api/v1/key). */
export interface ProviderKeyStatus {
  label?: string;
  usage: number;
  limit?: number;
  isFreeTier?: boolean;
  /**
   * Ready-to-render status line for surfaces whose usage is not dollar
   * credits (e.g. MiniMax Token Plan quota windows); consumers prefer it
   * over the numeric fields when present.
   */
  detail?: string;
}

export interface ModelDefinition {
  id: string;
  provider: ProviderId;
  providerModel: string;
  target?: string;
  displayName?: string;
  /** Chat vs image vs audio — set on image/audio statics; dynamic-sync ids carry none (consumer falls back to id-pattern). */
  kind?: 'chat' | 'image' | 'audio';
  /**
   * Chat-audio-input signal (Part C, PC-5): set on curated statics whose
   * model accepts audio content parts. `kind` stays `'chat'` — the
   * `kind:'audio'` statics are the TTS/ASR surface.
   */
  audioInput?: boolean;
}

export interface ProviderCredential {
  provider: ProviderId;
  type: 'api-key' | 'experimental-personal-token' | 'oauth';
  value: string;
  metadata?: {
    accountId?: string;
    email?: string;
  };
}

export interface CredentialStore {
  getCredential(provider: ProviderId): ProviderCredential | undefined | Promise<ProviderCredential | undefined>;
}

export interface GatewayAuthenticator {
  authenticate(authToken: string | undefined): boolean | Promise<boolean>;
}

/**
 * Fresh anti-bot clearance for chat.qwen.ai's Baxia WAF: `bx-ua` is a signed
 * per-session fingerprint (~25 min validity) and `bxUmidToken` the persistent
 * device token. The gateway's harvester produces these from a throwaway
 * headless browser; no account is involved.
 */
export interface QwenBaxiaTokens {
  bxUa: string;
  bxUmidToken: string;
}

export interface QwenBaxiaTokenSource {
  /** `force` bypasses any cache — used to recover after a WAF punish. */
  getTokens(options?: { force?: boolean }): Promise<QwenBaxiaTokens>;
}

export interface AggregatorOptions {
  registry?: ModelRegistry | ModelDefinition[];
  gatewayApiKeys?: string[];
  gatewayAuthenticator?: GatewayAuthenticator;
  providers?: Partial<Record<ProviderId, ProviderAdapter>>;
  credentialStore?: CredentialStore;
  /**
   * Runtime enable/disable overrides, keyed by provider id — a `false` hides
   * the provider's models and refuses dispatch without tearing down its
   * adapter (resident browsers for web bridges stay up). Wins over the
   * env-flag default either direction; absent = env default. Mutable at
   * runtime via setProviderEnabledOverrides (the gateway persists this map
   * and feeds it back).
   */
  providerEnabledOverrides?: Record<string, boolean>;
  enableExperimentalPersonalTokens?: boolean;
  enableCodexProvider?: boolean;
  enableOpenAISubscriptionProvider?: boolean;
  enableOpenAISubscriptionImageProvider?: boolean;
  enableZaiSubscriptionProvider?: boolean;
  enableZaiWebProvider?: boolean;
  zaiWebBaseUrl?: string;
  /** chat.z.ai bearer source for the zai-web image.z.ai image bridge (lazy — env ZAI_TOKEN or .zai-web-token.env). */
  zaiWebChatTokenSource?: () => Promise<string | undefined>;
  enableQwenWebProvider?: boolean;
  qwenWebBaseUrl?: string;
  qwenWebBaxiaTokenSource?: QwenBaxiaTokenSource;
  enableChatgptWebProvider?: boolean;
  chatgptWebBaseUrl?: string;
  /** fetch replacement that runs inside the resident browser page (browser transport). */
  chatgptWebFetch?: typeof fetch;
  chatgptWebBrowserTransport?: boolean;
  /** True once the resident browser is up; listModels skips while cold so it never spawns just to count models. */
  chatgptWebBrowserReady?: () => boolean;
  chatgptWebUserAgent?: string;
  chatgptWebDeviceId?: string;
  enableGeminiWebProvider?: boolean;
  geminiWebBaseUrl?: string;
  /** fetch replacement that runs inside the resident browser page (browser transport). */
  geminiWebFetch?: typeof fetch;
  geminiWebBrowserTransport?: boolean;
  /** True once the resident browser is up; listModels skips while cold so it never spawns just to count models. */
  geminiWebBrowserReady?: () => boolean;
  geminiWebUserAgent?: string;
  enableQwencloudProvider?: boolean;
  qwencloudOpenaiBaseUrl?: string;
  qwencloudAnthropicBaseUrl?: string;
  enableQwencloudWebProvider?: boolean;
  qwencloudWebBaseUrl?: string;
  /** fetch replacement that runs inside a resident browser page (browser transport). */
  qwencloudWebFetch?: typeof fetch;
  qwencloudWebBaxiaTokenSource?: QwenBaxiaTokenSource;
  enableDeepseekProvider?: boolean;
  deepseekBaseUrl?: string;
  /** Anthropic-compatible base override (defaults to <deepseek base>/anthropic). */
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
  mimoWebOnSessionMinted?: (session: import('./mimo-web-provider.js').MimoWebSession) => void;
  enableOpenrouterProvider?: boolean;
  openrouterBaseUrl?: string;
  enableGrokProvider?: boolean;
  grokBaseUrl?: string;
  enableGrokWebProvider?: boolean;
  grokWebBaseUrl?: string;
  /** fetch replacement that runs inside the resident grok.com page (browser transport). */
  grokWebFetch?: typeof fetch;
  grokWebBrowserTransport?: boolean;
  grokWebBrowserReady?: () => boolean;
  enableKimiProvider?: boolean;
  kimiBaseUrl?: string;
  /** Anthropic-compatible base override (defaults to <kimi base>/anthropic). */
  kimiAnthropicBaseUrl?: string;
  enableKimiWebProvider?: boolean;
  kimiWebBaseUrl?: string;
  kimiWebFetch?: typeof fetch;
  /** Notified when the kimi-web refresh exchange mints a new access token (token-file write-back). */
  kimiWebOnTokenRefreshed?: (accessToken: string) => void;
  enableQoderProvider?: boolean;
  qoderBaseUrl?: string;
  enableQoderWebProvider?: boolean;
  /** COSY gateway base override (defaults to https://api3.qoder.sh). */
  qoderWebBaseUrl?: string;
  /** Token-exchange host override (defaults to https://openapi.qoder.sh). */
  qoderWebOpenapiBaseUrl?: string;
  qoderWebFetch?: typeof fetch;
  enableHunyuanProvider?: boolean;
  hunyuanBaseUrl?: string;
  enableMinimaxProvider?: boolean;
  minimaxBaseUrl?: string;
  /** Anthropic-compatible base override (defaults to <minimax base>/anthropic). */
  minimaxAnthropicBaseUrl?: string;
  enableMinimaxTokenPlanProvider?: boolean;
  minimaxTokenPlanBaseUrl?: string;
  /** Anthropic-compatible base override (defaults to <token-plan base>/anthropic). */
  minimaxTokenPlanAnthropicBaseUrl?: string;
  /** Quota-remains endpoint override (defaults to www.minimax.io/v1/token_plan/remains). */
  minimaxTokenPlanRemainsUrl?: string;
  enableMinimaxWebProvider?: boolean;
  minimaxWebBaseUrl?: string;
  minimaxWebFetch?: typeof fetch;
  /** Notified when the minimax-web renewal mints a fresh token pair (token-file write-back). */
  minimaxWebOnTokenRefreshed?: (session: import('./minimax-web-provider.js').MinimaxWebSession) => void;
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
  /** Env single mode: OPENAI_COMPATIBLE_BASE_URL. */
  openaiCompatibleBaseUrl?: string;
  /** Multi-endpoint mode: parsed config-file entries (.miaw/openai-compatible.json). */
  openaiCompatibleEndpoints?: import('./openai-compatible-provider.js').OpenAICompatibleEndpointConfig[];
  dynamicModelProviders?: ProviderId[];
  now?: () => number;
}

export interface AuthenticatedRequest<TBody> {
  authToken?: string;
  body: TBody;
}

export interface ModelRegistry {
  list(): ModelDefinition[];
  resolve(model: string): ModelDefinition | undefined;
}
