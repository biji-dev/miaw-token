export const MIW_AI_VERSION = '0.1.0';

export { PROVIDER_CATALOG, getProviderDescriptor, isProviderEnabled } from './catalog.js';
export {
  ChainedCredentialStore,
  RuntimeCredentialManager,
  StaticCredentialStore,
  maskCredentialValue
} from './credentials.js';
export type {
  ChainedCredentialStoreOptions,
  RuntimeCredentialManagerOptions
} from './credentials.js';
export { MiawAI } from './miaw-ai.js';
export type { MiawAIOptions } from './miaw-ai.js';
export type {
  AiAuthMethod,
  AiCallOptions,
  AiCapability,
  AiCredentialSource,
  AiGenerateRequest,
  AiGenerateResult,
  AiStreamEvent,
  AiUsage,
  CredentialInfo,
  ModelInfo,
  ProviderAuthDescriptor,
  ProviderDescriptor,
  ProviderInfo,
  SchemaDocument,
  SchemaEndpointDoc
} from './types.js';
export type { ChatMessage, ProviderCredential, ProviderId } from './types.js';
