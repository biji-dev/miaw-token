export type ProviderId = 'openai' | 'anthropic' | string;

export type ChatRole = 'system' | 'user' | 'assistant' | 'tool';

export interface ChatMessage {
  role: ChatRole;
  content: string;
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

export interface OpenAIResponseRequest {
  model: string;
  input: string | ChatMessage[];
  stream?: boolean;
  max_output_tokens?: number;
}

export interface OpenAIResponseObject {
  id: string;
  object: 'response';
  created_at: number;
  model: string;
  output_text: string;
  status: 'completed';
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

export interface AnthropicMessageRequest {
  model: string;
  max_tokens: number;
  messages: Array<{
    role: 'user' | 'assistant';
    content: string;
  }>;
  system?: AnthropicSystemPrompt;
  stream?: boolean;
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
  content: Array<{
    type: 'text';
    text: string;
  }>;
  stop_reason: 'end_turn' | 'max_tokens' | 'stop_sequence' | null;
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
  };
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
    };
    finish_reason: 'stop' | 'length' | 'content_filter' | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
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
}

export interface ProviderAnthropicMessageRequest extends ProviderRequestBase {
  messages: AnthropicMessageRequest['messages'];
  system?: AnthropicSystemPrompt;
  maxTokens: number;
  temperature?: number;
  thinking?: { type: 'enabled'; budget_tokens: number };
}

export interface ProviderResponseRequest extends ProviderRequestBase {
  input: OpenAIResponseRequest['input'];
  maxOutputTokens?: number;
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

export interface ProviderAdapter {
  id: ProviderId;
  chatCompletion?(request: ProviderChatCompletionRequest): Promise<ProviderTextResult>;
  streamChatCompletion?(
    request: ProviderChatCompletionRequest
  ): AsyncIterable<ProviderStreamEvent>;
  messages?(request: ProviderAnthropicMessageRequest): Promise<ProviderTextResult>;
  streamMessages?(request: ProviderAnthropicMessageRequest): AsyncIterable<ProviderStreamEvent>;
  responses?(request: ProviderResponseRequest): Promise<ProviderTextResult>;
  imageGeneration?(request: ProviderImageGenerationRequest): Promise<OpenAIImagesResponse>;
  imageEdit?(request: ProviderImageEditRequest): Promise<OpenAIImagesResponse>;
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
  enableExperimentalPersonalTokens?: boolean;
  enableCodexProvider?: boolean;
  enableOpenAISubscriptionProvider?: boolean;
  enableOpenAISubscriptionImageProvider?: boolean;
  enableZaiSubscriptionProvider?: boolean;
  enableZaiWebProvider?: boolean;
  zaiWebBaseUrl?: string;
  enableQwenWebProvider?: boolean;
  qwenWebBaseUrl?: string;
  qwenWebBaxiaTokenSource?: QwenBaxiaTokenSource;
  enableChatgptWebProvider?: boolean;
  chatgptWebBaseUrl?: string;
  /** fetch replacement that runs inside the resident browser page (browser transport). */
  chatgptWebFetch?: typeof fetch;
  chatgptWebBrowserTransport?: boolean;
  chatgptWebUserAgent?: string;
  chatgptWebDeviceId?: string;
  enableGeminiWebProvider?: boolean;
  geminiWebBaseUrl?: string;
  /** fetch replacement that runs inside the resident browser page (browser transport). */
  geminiWebFetch?: typeof fetch;
  geminiWebBrowserTransport?: boolean;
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
  enableNvidiaProvider?: boolean;
  nvidiaBaseUrl?: string;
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
