import {
  Aggregator,
  EnvCredentialStore,
  InvalidRequestError,
  ModelNotFoundError,
  ProviderUnavailableError,
  UnsupportedOperationError,
  flattenChatMessagesForTextProviders,
  openAICompatibleKeyBindings,
  type AggregatorOptions,
  type AnthropicMessageRequest,
  type ChatMessage,
  type ClaudeCodeCredentialSource,
  type CredentialStore,
  type FetchLike,
  type OpenAIChatCompletionRequest,
  type OpenAISubscriptionCredentialSource,
  type ProviderCredential,
  type ProviderId
} from '@miaw-token/core';

import { PROVIDER_CATALOG, getProviderDescriptor, isProviderEnabled } from './catalog.js';
import { ChainedCredentialStore, RuntimeCredentialManager } from './credentials.js';
import type { RuntimeCredentialManagerOptions } from './credentials.js';
import { openAICompatibleEndpointDescriptors } from './openai-compatible-endpoints.js';
import {
  completeClaudeLogin,
  completeOpenAISubscriptionLogin,
  runClaudeBrowserLogin,
  runOpenAISubscriptionBrowserLogin,
  startClaudeLogin,
  startOpenAISubscriptionLogin,
  type BrowserLoginOptions,
  type PendingLogin
} from './oauth-login.js';
import { buildSchemaDocument } from './schema.js';
import type {
  AiCallOptions,
  AiGenerateRequest,
  AiGenerateResult,
  AiStreamEvent,
  AiUsage,
  CredentialInfo,
  ModelInfo,
  ProviderInfo,
  SchemaDocument
} from './types.js';

const DEFAULT_ANTHROPIC_MAX_TOKENS = 4096;

export interface MiawAIOptions extends AggregatorOptions {
  /** Credentials supplied by the embedding app; win over API-set and env credentials. */
  credentials?: Partial<Record<ProviderId, ProviderCredential>>;
  /** Configuration for the mutable store behind the credentials API. */
  runtimeCredentials?: RuntimeCredentialManagerOptions;
  /** Env/OS credential source consulted last; defaults to EnvCredentialStore. */
  fallbackCredentialStore?: CredentialStore;
  /**
   * Notified after every setProviderEnabled/clearProviderEnabled change with
   * the full override map, so hosts can persist it (the gateway writes
   * provider-state.json) and feed it back as providerEnabledOverrides on
   * boot.
   */
  onProviderEnabledChange?: (overrides: Record<string, boolean>) => void;
  /**
   * Defaults merged into every browser OAuth login (`login`), letting hosts
   * inject the browser opener or credential sinks — the same seam the CLI
   * flows use. The gateway passes these through from its own options.
   */
  browserLogin?: BrowserLoginOptions;
}

type EnableOptions = Pick<
  AggregatorOptions,
  | 'enableCodexProvider'
  | 'enableOpenAISubscriptionProvider'
  | 'enableOpenAISubscriptionImageProvider'
  | 'enableZaiSubscriptionProvider'
  | 'enableZaiWebProvider'
  | 'enableQwenWebProvider'
  | 'enableChatgptWebProvider'
  | 'enableGeminiWebProvider'
  | 'enableQwencloudProvider'
  | 'enableQwencloudWebProvider'
  | 'enableDeepseekProvider'
  | 'enableDeepseekWebProvider'
  | 'enableMimoProvider'
  | 'enableMimoWebProvider'
  | 'enableOpenrouterProvider'
  | 'enableGrokProvider'
  | 'enableGrokWebProvider'
  | 'enableKimiWebProvider'
  | 'enableKimiProvider'
  | 'enableQoderProvider'
  | 'enableQoderWebProvider'
  | 'enableHunyuanProvider'
  | 'enableMinimaxProvider'
  | 'enableMinimaxTokenPlanProvider'
  | 'enableMinimaxWebProvider'
  | 'enableMistralProvider'
  | 'enableCohereProvider'
  | 'enablePerplexityProvider'
  | 'enableNvidiaProvider'
  | 'enableGeminiProvider'
  | 'enableZaiProvider'
  | 'enableOpenaiCompatibleProvider'
>;

/**
 * Simplified, provider-agnostic facade over the core Aggregator. Callers pick
 * a model (e.g. `zai/glm-5.3`) and everything else — routing, protocol, and
 * credential resolution — follows from the model's provider.
 */
export class MiawAI {
  private readonly aggregator: Aggregator;
  private readonly credentialChain: ChainedCredentialStore | undefined;
  private readonly customCredentialStore: CredentialStore | undefined;
  private readonly runtimeManager: RuntimeCredentialManager;
  private readonly enableOptions: EnableOptions;
  private readonly defaultBrowserLogin: BrowserLoginOptions;
  private readonly onProviderEnabledChange: ((overrides: Record<string, boolean>) => void) | undefined;
  private readonly pendingLogins = new Map<string, PendingLogin>();
  /** Configured openai-compatible endpoints, for descriptor synthesis. */
  private readonly openaiCompatibleResolution: {
    baseUrl?: string;
    endpoints?: import('@miaw-token/core').OpenAICompatibleEndpointConfig[];
  };

  constructor(options: MiawAIOptions = {}) {
    const { credentials, runtimeCredentials, fallbackCredentialStore, browserLogin, onProviderEnabledChange, ...aggregatorOptions } =
      options;
    this.onProviderEnabledChange = onProviderEnabledChange;
    this.enableOptions = {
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
      enableKimiWebProvider: options.enableKimiWebProvider,
      enableKimiProvider: options.enableKimiProvider,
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
      enableOpenaiCompatibleProvider: options.enableOpenaiCompatibleProvider
    };

    this.runtimeManager = new RuntimeCredentialManager(runtimeCredentials);
    this.defaultBrowserLogin = browserLogin ?? {};
    this.customCredentialStore = aggregatorOptions.credentialStore ?? undefined;
    this.openaiCompatibleResolution = {
      baseUrl: aggregatorOptions.openaiCompatibleBaseUrl,
      endpoints: aggregatorOptions.openaiCompatibleEndpoints
    };
    this.credentialChain = this.customCredentialStore
      ? undefined
      : new ChainedCredentialStore({
          libCredentials: credentials,
          runtime: this.runtimeManager,
          fallback:
            fallbackCredentialStore ??
            new EnvCredentialStore(process.env, {
              // Config-file endpoints each name their own key env; the chain
              // still puts runtime (playground-pasted) keys ahead of env.
              openAiCompatibleKeys: openAICompatibleKeyBindings(this.openaiCompatibleResolution)
            })
        });

    this.aggregator = new Aggregator({
      ...aggregatorOptions,
      credentialStore: aggregatorOptions.credentialStore ?? this.credentialChain!
    });
  }

  /** Non-streaming generation against any supported provider. */
  async generate(
    request: AiGenerateRequest,
    options: AiCallOptions = {}
  ): Promise<AiGenerateResult> {
    const { model, adapter } = await this.resolveRequest(request, options);

    if (adapter.chatCompletion) {
      const response = await this.aggregator.createChatCompletion({
        authToken: options.authToken,
        body: this.toChatCompletionBody(request)
      });

      return {
        id: response.id,
        object: 'ai.generation',
        created: response.created,
        model: model.id,
        provider: model.provider,
        content: response.choices[0]?.message?.content ?? '',
        usage: response.usage
          ? {
              inputTokens: response.usage.prompt_tokens,
              outputTokens: response.usage.completion_tokens
            }
          : undefined,
        finishReason: response.choices[0]?.finish_reason ?? null
      };
    }

    if (adapter.messages) {
      const response = await this.aggregator.createAnthropicMessage({
        authToken: options.authToken,
        body: this.toAnthropicBody(request)
      });

      return {
        id: response.id,
        object: 'ai.generation',
        created: Math.floor(Date.now() / 1000),
        model: model.id,
        provider: model.provider,
        // content blocks may be text or tool_use (tools support); extract text.
        content: response.content.find((block) => block.type === 'text')?.text ?? '',
        usage: response.usage
          ? {
              inputTokens: response.usage.input_tokens,
              outputTokens: response.usage.output_tokens
            }
          : undefined,
        finishReason: response.stop_reason === 'max_tokens' ? 'length' : 'stop'
      };
    }

    throw new UnsupportedOperationError('ai.generate');
  }

  /** Streaming generation; yields text deltas followed by one done event. */
  async *stream(
    request: AiGenerateRequest,
    options: AiCallOptions = {}
  ): AsyncIterable<AiStreamEvent> {
    const { adapter } = await this.resolveRequest(request, options);

    if (adapter.chatCompletion || adapter.streamChatCompletion) {
      let usage: AiUsage | undefined;
      let finishReason: AiGenerateResult['finishReason'] = null;
      for await (const event of this.aggregator.streamChatCompletion({
        authToken: options.authToken,
        body: this.toChatCompletionBody(request)
      })) {
        const chunk = event.data as {
          choices?: Array<{
            delta?: { content?: string };
            finish_reason?: AiGenerateResult['finishReason'];
          }>;
          usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
        };
        const choice = chunk.choices?.[0];
        if (choice?.delta?.content) {
          yield { type: 'delta', text: choice.delta.content };
        }
        if (choice?.finish_reason) {
          finishReason = choice.finish_reason;
        }
        if (chunk.usage) {
          usage = {
            inputTokens: chunk.usage.prompt_tokens,
            outputTokens: chunk.usage.completion_tokens
          };
        }
      }
      yield { type: 'done', usage, finishReason };
      return;
    }

    if (adapter.messages || adapter.streamMessages) {
      let usage: AiUsage | undefined;
      let finishReason: AiGenerateResult['finishReason'] = null;
      for await (const event of this.aggregator.streamAnthropicMessage({
        authToken: options.authToken,
        body: this.toAnthropicBody(request)
      })) {
        if (event.type === 'content_block_delta') {
          const data = event.data as { delta?: { text?: string } };
          if (data.delta?.text) {
            yield { type: 'delta', text: data.delta.text };
          }
        }
        if (event.type === 'message_delta') {
          const data = event.data as {
            delta?: { stop_reason?: string };
            usage?: { output_tokens?: number };
          };
          if (data.delta?.stop_reason === 'max_tokens') {
            finishReason = 'length';
          } else if (data.delta?.stop_reason) {
            finishReason = 'stop';
          }
          if (data.usage?.output_tokens !== undefined) {
            usage = { ...(usage ?? {}), outputTokens: data.usage.output_tokens };
          }
        }
        if (event.type === 'message_start') {
          const data = event.data as { message?: { usage?: { input_tokens?: number } } };
          if (data.message?.usage?.input_tokens !== undefined) {
            usage = { ...(usage ?? {}), inputTokens: data.message.usage.input_tokens };
          }
        }
      }
      yield { type: 'done', usage, finishReason };
      return;
    }

    throw new UnsupportedOperationError('ai.stream');
  }

  /** Lists every supported provider with auth requirements and models. */
  async listProviders(): Promise<ProviderInfo[]> {
    const models = this.listModels();
    const descriptors = [...PROVIDER_CATALOG, ...this.endpointDescriptors()];
    const overrides = this.aggregator.getProviderEnabledOverrides();

    return Promise.all(
      descriptors.map(async (descriptor) => {
        const envEnabled = isProviderEnabled(descriptor, this.enableOptions);
        const override = overrides[descriptor.id];
        // A runtime "enable" cannot resurrect a provider the env opted out of
        // (its adapter was never constructed) — enabled stays honest.
        const enabled = envEnabled && override !== false;
        const providerModels = models.filter((entry) => entry.provider === descriptor.id);

        return {
          id: descriptor.id,
          displayName: descriptor.displayName,
          description: descriptor.description,
          ...(descriptor.summary ? { summary: descriptor.summary } : {}),
          kind: descriptor.kind,
          enabled,
          ...(override !== undefined ? { enabledOverridden: true } : {}),
          ...(descriptor.enableEnvVar ? { enableEnvVar: descriptor.enableEnvVar } : {}),
          auth: descriptor.auth,
          capabilities: descriptor.capabilities,
          credentialConfigured:
            descriptor.auth.preferred === 'external'
              ? true
              : enabled && (await this.isCredentialConfigured(descriptor.id)),
          models: providerModels
        };
      })
    );
  }

  /** Lists available models, optionally filtered by provider. */
  listModels(filter: { provider?: ProviderId } = {}): ModelInfo[] {
    return this.aggregator
      .listModels()
      .filter((model) => !filter.provider || model.provider === filter.provider)
      .map((model) => ({
        id: model.id,
        provider: model.provider,
        providerModel: model.providerModel,
        displayName: model.displayName,
        aliases: model.target ? [model.target] : [],
        ...(model.kind ? { kind: model.kind } : {}),
        ...(model.audioInput ? { audioInput: true } : {})
      }));
  }

  /** Returns the self-describing schema document (served at GET /v1/ai/schema). */
  async getSchema(): Promise<SchemaDocument> {
    return buildSchemaDocument(this);
  }

  /**
   * The underlying Aggregator, for embedders that also need the
   * OpenAI/Anthropic-compatible surfaces on the same instance.
   */
  getAggregator(): Aggregator {
    return this.aggregator;
  }

  /** Sets a provider credential at runtime (persisted when configured). */
  async setCredential(
    provider: ProviderId,
    credential: Omit<ProviderCredential, 'provider'>
  ): Promise<CredentialInfo> {
    this.assertKnownProvider(provider);
    await this.runtimeManager.setCredential({ provider, ...credential });
    return this.describeCredential(provider);
  }

  async deleteCredential(provider: ProviderId): Promise<void> {
    await this.runtimeManager.deleteCredential(provider);
  }

  /**
   * Sets a runtime enable/disable override for a provider (persisted by the
   * host through onProviderEnabledChange). Disabling hides the provider's
   * models and refuses dispatch without tearing down its adapter; enabling
   * cannot resurrect a provider whose env flag opted out of construction —
   * listProviders keeps reporting those as disabled.
   */
  setProviderEnabled(provider: ProviderId, enabled: boolean): void {
    this.assertKnownProvider(provider);
    const overrides = { ...this.aggregator.getProviderEnabledOverrides(), [provider]: enabled };
    this.aggregator.setProviderEnabledOverrides(overrides);
    this.onProviderEnabledChange?.(overrides);
  }

  /** Clears a provider's runtime override, returning it to the env default. */
  clearProviderEnabled(provider: ProviderId): void {
    this.assertKnownProvider(provider);
    const current = this.aggregator.getProviderEnabledOverrides();
    if (!(provider in current)) {
      return;
    }
    const overrides = { ...current };
    delete overrides[provider];
    this.aggregator.setProviderEnabledOverrides(overrides);
    this.onProviderEnabledChange?.(overrides);
  }

  /**
   * Whether credentials set through the API persist across restarts (encrypted
   * SQLite behind MIAW_CREDENTIALS_DB_PASSPHRASE) and where the store lives.
   */
  runtimePersistence(): { persistent: boolean; databasePath: string } {
    return {
      persistent: this.runtimeManager.persistent,
      databasePath: this.runtimeManager.databasePath
    };
  }

  /** Masked credential status per provider; never returns raw values. */
  async listCredentials(): Promise<CredentialInfo[]> {
    const descriptors = [...PROVIDER_CATALOG, ...this.endpointDescriptors()];
    return Promise.all(descriptors.map((descriptor) => this.describeCredential(descriptor.id)));
  }

  async describeCredential(provider: ProviderId): Promise<CredentialInfo> {
    if (this.credentialChain) {
      return this.credentialChain.describe(provider);
    }

    const credential = await this.customCredentialStore?.getCredential(provider);
    return credential
      ? {
          provider,
          configured: true,
          type: credential.type,
          hint: '***custom'
        }
      : { provider, configured: false };
  }

  /**
   * Runs the full browser OAuth sign-in for providers that support it
   * (openai-subscription and anthropic). Resolves once credentials are stored.
   */
  async login(
    provider: ProviderId,
    options: BrowserLoginOptions = {}
  ): Promise<{ email?: string }> {
    this.assertBrowserLoginSupported(provider);
    const merged = { ...this.defaultBrowserLogin, ...options };

    if (provider === 'openai-subscription') {
      const result = await runOpenAISubscriptionBrowserLogin(merged);
      return { email: result.email };
    }

    if (provider === 'anthropic') {
      await runClaudeBrowserLogin(merged);
      return {};
    }

    throw new UnsupportedOperationError(`login:${provider}`);
  }

  /** Throws UnsupportedOperationError when `login` cannot run for a provider. */
  assertBrowserLoginSupported(provider: ProviderId): void {
    const descriptor = getProviderDescriptor(provider);
    if (!descriptor) {
      throw new InvalidRequestError(`Unknown provider: ${provider}`);
    }

    if (descriptor.auth.oauth?.flow !== 'authorization-code-pkce') {
      const guidance =
        descriptor.auth.oauth?.note ??
        `Set ${descriptor.auth.envVars?.[0] ?? 'an API key'} instead.`;
      throw new UnsupportedOperationError(`login:${provider} — ${guidance}`);
    }
  }

  /**
   * Starts a login without spinning up a callback server — the HTTP login
   * endpoint uses this so the gateway itself receives the OAuth redirect.
   */
  async startLogin(
    provider: ProviderId,
    redirectUri: string
  ): Promise<{ loginUrl: string; redirectUri: string }> {
    this.assertBrowserLoginSupported(provider);

    const pending =
      provider === 'anthropic'
        ? startClaudeLogin({ redirectUri })
        : provider === 'openai-subscription'
          ? startOpenAISubscriptionLogin({ redirectUri })
          : undefined;

    if (!pending) {
      throw new UnsupportedOperationError(`login:${provider}`);
    }

    this.pendingLogins.set(pending.state, pending);
    return { loginUrl: pending.loginUrl, redirectUri: pending.redirectUri };
  }

  /** Completes a login started via startLogin with the OAuth callback params. */
  async completeLogin(
    callback: { code?: string; state?: string; error?: string },
    options: {
      fetch?: FetchLike;
      credentialsSource?: OpenAISubscriptionCredentialSource;
      claudeCredentialsSource?: ClaudeCodeCredentialSource;
    } = {}
  ): Promise<{ email?: string }> {
    if (callback.error) {
      throw new Error(`OAuth sign-in failed: ${callback.error}`);
    }

    if (!callback.code || !callback.state) {
      throw new InvalidRequestError('OAuth callback is missing code or state.');
    }

    const pending = this.pendingLogins.get(callback.state);
    if (!pending) {
      throw new InvalidRequestError('Unknown or expired OAuth login state.');
    }
    this.pendingLogins.delete(callback.state);

    if (pending.provider === 'anthropic') {
      await completeClaudeLogin(
        pending,
        { code: callback.code, state: callback.state },
        { fetch: options.fetch, credentialsSource: options.claudeCredentialsSource }
      );
      return {};
    }

    const credentials = await completeOpenAISubscriptionLogin(
      pending,
      { code: callback.code, state: callback.state },
      { fetch: options.fetch, credentialsSource: options.credentialsSource }
    );
    return { email: credentials.email };
  }

  private async isCredentialConfigured(provider: ProviderId): Promise<boolean> {
    const store = this.credentialChain ?? this.customCredentialStore;
    if (!store) {
      return false;
    }
    return (await store.getCredential(provider)) !== undefined;
  }

  /** Catalog descriptors for configured endpoints (empty unless the provider flag is on). */
  private endpointDescriptors(): ReturnType<typeof openAICompatibleEndpointDescriptors> {
    return this.enableOptions.enableOpenaiCompatibleProvider
      ? openAICompatibleEndpointDescriptors(this.openaiCompatibleResolution)
      : [];
  }

  private async resolveRequest(request: AiGenerateRequest, options: AiCallOptions) {
    await this.aggregator.assertAuthenticated(options.authToken);

    if ((request.prompt === undefined) === (request.messages === undefined)) {
      throw new InvalidRequestError('Provide exactly one of "prompt" or "messages".');
    }

    const model = this.aggregator.findModel(request.model);
    if (!model) {
      throw new ModelNotFoundError(request.model);
    }

    if (request.provider !== undefined && request.provider !== model.provider) {
      throw new InvalidRequestError(
        `Model "${request.model}" belongs to provider "${model.provider}", not "${request.provider}".`
      );
    }

    const adapter = this.aggregator.getProvider(model.provider);
    if (!adapter) {
      throw new ProviderUnavailableError(model.provider);
    }

    return { model, adapter };
  }

  private toChatCompletionBody(request: AiGenerateRequest): OpenAIChatCompletionRequest {
    const messages = toMessages(request);
    const system = systemFromMessages(request, messages);

    return {
      model: request.model,
      messages: system
        ? [{ role: 'system', content: system }, ...withoutSystemMessages(messages)]
        : messages,
      temperature: request.temperature,
      max_tokens: request.maxTokens,
      reasoning_effort: request.reasoningEffort,
      stream: false
    };
  }

  private toAnthropicBody(request: AiGenerateRequest): AnthropicMessageRequest {
    const messages = withoutSystemMessages(toMessages(request));
    const system = systemFromMessages(request, toMessages(request));

    return {
      model: request.model,
      max_tokens: request.maxTokens ?? DEFAULT_ANTHROPIC_MAX_TOKENS,
      // Part C (PC-2): the Anthropic surface has no audio dialect — part-array
      // content flattens to text on the unified facade's /v1/messages path
      // (audio parts on providers without a dialect 400 at the chat gate).
      messages: flattenChatMessagesForTextProviders(messages).map((message) => ({
        role: message.role === 'assistant' ? ('assistant' as const) : ('user' as const),
        content: message.content
      })),
      system,
      stream: false
    };
  }

  private assertKnownProvider(provider: ProviderId): void {
    if (!getProviderDescriptor(provider) && !this.aggregator.getProvider(provider)) {
      throw new InvalidRequestError(`Unknown provider: ${provider}`);
    }
  }
}

function toMessages(request: AiGenerateRequest): ChatMessage[] {
  if (request.messages !== undefined) {
    return request.messages;
  }
  return [{ role: 'user', content: request.prompt ?? '' }];
}

function withoutSystemMessages(messages: ChatMessage[]): ChatMessage[] {
  return messages.filter((message) => message.role !== 'system');
}

function systemFromMessages(
  request: AiGenerateRequest,
  messages: ChatMessage[]
): string | undefined {
  const systemMessages = messages
    .filter((message) => message.role === 'system')
    .map((message) => message.content);

  const parts = [request.system, ...systemMessages].filter(
    (part): part is string => typeof part === 'string' && part.length > 0
  );

  return parts.length > 0 ? parts.join('\n\n') : undefined;
}
