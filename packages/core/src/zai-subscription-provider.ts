import { ProviderCredentialMissingError } from './errors.js';
import type {
  ProviderAdapter,
  ProviderAnthropicMessageRequest,
  ProviderChatCompletionRequest,
  ProviderCredential,
  ProviderTextResult
} from './types.js';

export const ZAI_SUBSCRIPTION_PROVIDER_ID = 'zai-subscription';
export const ZAI_SUBSCRIPTION_CODING_BASE_URL = 'https://api.z.ai/api/coding/paas/v4';
export const ZAI_SUBSCRIPTION_ANTHROPIC_BASE_URL = 'https://api.z.ai/api/anthropic';
const ANTHROPIC_VERSION = '2023-06-01';

type FetchLike = typeof fetch;

export interface ZaiSubscriptionProviderOptions {
  codingBaseUrl?: string;
  anthropicBaseUrl?: string;
  fetch?: FetchLike;
}

export class ZaiSubscriptionProvider implements ProviderAdapter {
  readonly id = ZAI_SUBSCRIPTION_PROVIDER_ID;
  private readonly codingBaseUrl: string;
  private readonly anthropicBaseUrl: string;
  private readonly fetchFn: FetchLike;

  constructor(options: ZaiSubscriptionProviderOptions = {}) {
    this.codingBaseUrl = (options.codingBaseUrl ?? ZAI_SUBSCRIPTION_CODING_BASE_URL).replace(/\/$/, '');
    this.anthropicBaseUrl = (options.anthropicBaseUrl ?? ZAI_SUBSCRIPTION_ANTHROPIC_BASE_URL).replace(/\/$/, '');
    this.fetchFn = options.fetch ?? fetch;
  }

  async chatCompletion(request: ProviderChatCompletionRequest): Promise<ProviderTextResult> {
    const credential = assertZaiSubscriptionCredential(request.credential);
    const response = await this.fetchFn(`${this.codingBaseUrl}/chat/completions`, {
      method: 'POST',
      headers: createZaiSubscriptionHeaders(credential),
      body: JSON.stringify({
        model: request.providerModel,
        messages: request.messages,
        temperature: request.temperature,
        max_tokens: request.maxTokens
      })
    });

    if (!response.ok) {
      throw new Error(`Z.AI subscription request failed (${response.status}): ${await response.text()}`);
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

  async messages(request: ProviderAnthropicMessageRequest): Promise<ProviderTextResult> {
    const credential = assertZaiSubscriptionCredential(request.credential);
    const response = await this.fetchFn(`${this.anthropicBaseUrl}/v1/messages`, {
      method: 'POST',
      headers: createZaiSubscriptionAnthropicHeaders(credential),
      body: JSON.stringify({
        model: request.providerModel,
        max_tokens: request.maxTokens,
        system: request.system,
        messages: request.messages
      })
    });

    if (!response.ok) {
      throw new Error(`Z.AI subscription messages request failed (${response.status}): ${await response.text()}`);
    }

    const data = (await response.json()) as {
      id?: string;
      model?: string;
      content?: Array<{ type: string; text?: string }>;
      usage?: { input_tokens?: number; output_tokens?: number };
    };

    return {
      id: data.id ?? `msg_${crypto.randomUUID()}`,
      model: data.model ?? request.providerModel,
      content: data.content?.find((item) => item.type === 'text')?.text ?? '',
      usage: {
        inputTokens: data.usage?.input_tokens,
        outputTokens: data.usage?.output_tokens
      }
    };
  }
}

export function createZaiSubscriptionHeaders(credential: ProviderCredential): Record<string, string> {
  return {
    authorization: `Bearer ${credential.value}`,
    'content-type': 'application/json'
  };
}

export function createZaiSubscriptionAnthropicHeaders(credential: ProviderCredential): Record<string, string> {
  return {
    authorization: `Bearer ${credential.value}`,
    'anthropic-version': ANTHROPIC_VERSION,
    'content-type': 'application/json'
  };
}

function assertZaiSubscriptionCredential(credential: ProviderCredential | undefined): ProviderCredential {
  if (credential?.type === 'api-key' && credential.value) {
    return credential;
  }

  throw new ProviderCredentialMissingError(
    'Z.AI Coding Plan credentials are missing. Set ZAI_SUBSCRIPTION_API_KEY to the API key from your GLM Coding Plan before using this provider.'
  );
}
