import type { ChatMessage, ProviderCredential, ProviderId, ReasoningEffort } from '@miaw-token/core';

export type { ChatMessage, ProviderCredential, ProviderId, ReasoningEffort };

/**
 * Operations a provider can serve through the unified API. `stream` is listed
 * when a provider's text operations can be streamed (natively or through the
 * aggregator's buffered fallback).
 */
export type AiCapability =
  | 'chat'
  | 'stream'
  | 'messages'
  | 'responses'
  | 'image-generation'
  | 'image-edit'
  | 'speech-generation'
  | 'speech-transcription'
  | 'audio-input';

export type AiAuthMethod = 'oauth' | 'api-key' | 'external';

/**
 * How a connector reaches its upstream — the stable axis clients filter by:
 * a metered API key, a subscription/plan credential (plan key, OAuth sign-in
 * or CLI login), a web-chat bridge session, or an OpenAI-compatible endpoint.
 */
export type ProviderKind = 'api' | 'subscription' | 'web' | 'compat';

export interface ProviderAuthDescriptor {
  /** Credential types this provider accepts, in supported order. */
  methods: AiAuthMethod[];
  /** The auth method the provider should be configured with. */
  preferred: AiAuthMethod;
  /** Environment variables consulted for credentials. */
  envVars?: string[];
  /** OAuth specifics when `methods` includes oauth. */
  oauth?: {
    flow: 'authorization-code-pkce' | 'external';
    /** Short guidance shown when no OAuth credential is configured. */
    note?: string;
  };
}

export interface ProviderDescriptor {
  id: ProviderId;
  displayName: string;
  description: string;
  /** One config-relevant line for compact UI surfaces; the full description stays for docs. */
  summary?: string;
  kind: ProviderKind;
  auth: ProviderAuthDescriptor;
  capabilities: AiCapability[];
  /** Whether the provider is registered without any enable flag. */
  defaultEnabled: boolean;
  /** Env var that gates provider registration. */
  enableEnvVar?: string;
}

export interface ModelInfo {
  id: string;
  provider: ProviderId;
  providerModel: string;
  displayName?: string;
  aliases: string[];
  /** Chat vs image vs audio — set on curated statics; absent on dynamic-sync ids (fall back to id-pattern). */
  kind?: 'chat' | 'image' | 'audio';
  /** Chat model accepts audio content parts (audio roadmap Part C, PC-5; curated statics only). */
  audioInput?: boolean;
}

export interface ProviderInfo {
  id: ProviderId;
  displayName: string;
  description: string;
  /** One config-relevant line for compact UI surfaces. */
  summary?: string;
  kind: ProviderKind;
  enabled: boolean;
  /** Whether `enabled` comes from a runtime override vs the .env flag default. */
  enabledOverridden?: boolean;
  /** Env var that gates provider registration (empty when none applies). */
  enableEnvVar?: string;
  auth: ProviderAuthDescriptor;
  capabilities: AiCapability[];
  credentialConfigured: boolean;
  models: ModelInfo[];
}

export type AiCredentialSource = 'lib' | 'api' | 'env';

export interface CredentialInfo {
  provider: ProviderId;
  configured: boolean;
  type?: ProviderCredential['type'];
  /** Masked credential hint (`***last4`). Never the full value. */
  hint?: string;
  source?: AiCredentialSource;
}

export interface AiGenerateRequest {
  /** Model id or alias, e.g. `zai/glm-5.3` or `coding-fast`. */
  model: string;
  /** Optional explicit provider; must match the model's provider when given. */
  provider?: ProviderId;
  /** Single-turn prompt. Exactly one of `prompt` or `messages` is required. */
  prompt?: string;
  /** Multi-turn conversation. */
  messages?: ChatMessage[];
  /** Optional system prompt. */
  system?: string;
  temperature?: number;
  maxTokens?: number;
  /** Reasoning-effort hint; providers that support it map it to their native knob. */
  reasoningEffort?: ReasoningEffort;
  stream?: boolean;
}

export interface AiUsage {
  inputTokens?: number;
  outputTokens?: number;
}

export interface AiGenerateResult {
  id: string;
  object: 'ai.generation';
  created: number;
  model: string;
  provider: ProviderId;
  content: string;
  usage?: AiUsage;
  finishReason: 'stop' | 'length' | 'tool_calls' | null;
}

/**
 * Unified stream events. `done` carries whatever usage/finish-reason the
 * provider exposed (absent for providers that never report them); `error`
 * is only emitted mid-stream, after SSE headers are already committed.
 */
export type AiStreamEvent =
  | { type: 'delta'; text: string }
  | { type: 'done'; usage?: AiUsage; finishReason?: AiGenerateResult['finishReason'] }
  | { type: 'error'; message: string };

export interface AiCallOptions {
  /** Gateway auth token, used when the facade shares a gateway authenticator. */
  authToken?: string;
}

export interface SchemaEndpointDoc {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  path: string;
  summary: string;
  authRequired: boolean;
  requestSchema?: Record<string, unknown>;
  responseSchema?: Record<string, unknown>;
  stream?: {
    contentType: string;
    description: string;
  };
}

export interface SchemaDocument {
  name: string;
  version: string;
  description: string;
  auth: {
    description: string;
    headers: string[];
  };
  providers: ProviderInfo[];
  models: ModelInfo[];
  endpoints: SchemaEndpointDoc[];
}
