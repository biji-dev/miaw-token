import { AuthError, ModelNotFoundError, ProviderUnavailableError, UnsupportedOperationError } from './errors.js';
import { LocalApiKeyAuthenticator } from './auth.js';
import { EnvCredentialStore } from './credentials.js';
import { createDefaultModelRegistry, StaticModelRegistry } from './models.js';
import { createDefaultProviders } from './providers.js';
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
  ProviderAdapter,
  ProviderCredential,
  ProviderTextResult,
  GatewayAuthenticator,
  ProviderStreamEvent
} from './types.js';

const DEFAULT_OPENAI_IMAGE_MODEL = 'openai/gpt-image-1-mini';

export class Aggregator {
  private readonly registry: ModelRegistry;
  private readonly providers: Partial<Record<string, ProviderAdapter>>;
  private readonly credentialStore: CredentialStore;
  private readonly gatewayAuthenticator: GatewayAuthenticator;

  constructor(options: AggregatorOptions = {}) {
    this.registry = Array.isArray(options.registry)
      ? new StaticModelRegistry(options.registry)
      : (options.registry ??
        createDefaultModelRegistry({
          enableCodexProvider: options.enableCodexProvider,
          enableOpenAISubscriptionProvider: options.enableOpenAISubscriptionProvider,
          enableOpenAISubscriptionImageProvider: options.enableOpenAISubscriptionImageProvider,
          enableZaiSubscriptionProvider: options.enableZaiSubscriptionProvider,
          enableZaiWebProvider: options.enableZaiWebProvider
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
        zaiWebBaseUrl: options.zaiWebBaseUrl
      }),
      ...options.providers
    };
    this.credentialStore = options.credentialStore ?? new EnvCredentialStore();
  }

  listModels(): ModelDefinition[] {
    return this.registry.list();
  }

  findModel(model: string): ModelDefinition | undefined {
    return this.registry.resolve(model);
  }

  getProvider(id: string): ProviderAdapter | undefined {
    return this.providers[id];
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

    if (!provider.chatCompletion) {
      throw new UnsupportedOperationError('chat.completions');
    }

    const result = await provider.chatCompletion({
      model: model.providerModel,
      providerModel: model.providerModel,
      credential: await this.getProviderCredential(model.provider),
      messages: request.body.messages,
      temperature: request.body.temperature,
      maxTokens: request.body.max_tokens
    });

    return {
      id: result.id,
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: result.model,
      choices: [
        {
          index: 0,
          message: {
            role: 'assistant',
            content: result.content
          },
          finish_reason: 'stop'
        }
      ],
      ...(result.usage
        ? {
            usage: {
              prompt_tokens: result.usage.inputTokens,
              completion_tokens: result.usage.outputTokens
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

    if (provider.streamChatCompletion) {
      yield* provider.streamChatCompletion({
        model: model.providerModel,
        providerModel: model.providerModel,
        credential: await this.getProviderCredential(model.provider),
        messages: request.body.messages,
        temperature: request.body.temperature,
        maxTokens: request.body.max_tokens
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
        choices: response.choices.map((choice) => ({
          index: choice.index,
          delta: {
            role: choice.message.role,
            content: choice.message.content
          },
          finish_reason: choice.finish_reason
        }))
      }
    };
  }

  async createResponse(
    request: AuthenticatedRequest<OpenAIResponseRequest>
  ): Promise<OpenAIResponseObject> {
    await this.assertAuthenticated(request.authToken);
    const model = this.resolveModel(request.body.model);
    const provider = this.resolveProvider(model);

    const result = provider.responses
      ? await provider.responses({
          model: model.providerModel,
          providerModel: model.providerModel,
          credential: await this.getProviderCredential(model.provider),
          input: request.body.input,
          maxOutputTokens: request.body.max_output_tokens
        })
      : await this.createResponseViaChat(model, provider, request.body);

    return {
      id: result.id,
      object: 'response',
      created_at: Math.floor(Date.now() / 1000),
      model: result.model,
      output_text: result.content,
      status: 'completed'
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

  async createAnthropicMessage(
    request: AuthenticatedRequest<AnthropicMessageRequest>
  ): Promise<AnthropicMessageResponse> {
    await this.assertAuthenticated(request.authToken);
    const model = this.resolveModel(request.body.model);
    const provider = this.resolveProvider(model);
    const credential = await this.getProviderCredential(model.provider);

    const result = provider.messages
      ? await provider.messages({
          model: model.providerModel,
          providerModel: model.providerModel,
          credential,
          maxTokens: request.body.max_tokens,
          messages: request.body.messages,
          system: request.body.system
        })
      : await this.createAnthropicMessageViaChat(model, provider, request.body, credential);

    return {
      id: result.id,
      type: 'message',
      role: 'assistant',
      model: result.model,
      content: [{ type: 'text', text: result.content }],
      stop_reason: 'end_turn',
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

    if (provider.streamMessages) {
      yield* provider.streamMessages({
        model: model.providerModel,
        providerModel: model.providerModel,
        credential: await this.getProviderCredential(model.provider),
        maxTokens: request.body.max_tokens,
        messages: request.body.messages,
        system: request.body.system
      });
      return;
    }

    if (!provider.messages && !provider.chatCompletion) {
      throw new UnsupportedOperationError('messages.stream');
    }

    const response = await this.createAnthropicMessage(request);
    yield {
      type: 'content_block_delta',
      data: {
        delta: {
          type: 'text_delta',
          text: response.content[0]?.text ?? ''
        }
      }
    };
  }

  async assertAuthenticated(authToken?: string): Promise<void> {
    if (!(await this.gatewayAuthenticator.authenticate(authToken))) {
      throw new AuthError();
    }
  }

  private resolveModel(model: string): ModelDefinition {
    const definition = this.registry.resolve(model);

    if (!definition) {
      throw new ModelNotFoundError(model);
    }

    return definition;
  }

  private resolveProvider(model: ModelDefinition): ProviderAdapter {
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

    return provider.chatCompletion({
      model: model.providerModel,
      providerModel: model.providerModel,
      credential: await this.getProviderCredential(model.provider),
      messages: Array.isArray(request.input)
        ? request.input
        : [{ role: 'user', content: request.input }],
      maxTokens: request.max_output_tokens
    });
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

    const system = flattenAnthropicSystem(request.system);
    const messages: ChatMessage[] = system
      ? [{ role: 'system', content: system }, ...request.messages]
      : [...request.messages];

    return provider.chatCompletion({
      model: model.providerModel,
      providerModel: model.providerModel,
      credential,
      maxTokens: request.max_tokens,
      messages
    });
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
