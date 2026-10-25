export { MIW_AI_VERSION } from './version.js';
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
export { openAICompatibleEndpointDescriptors } from './openai-compatible-endpoints.js';
export {
  completeClaudeLogin,
  completeOpenAISubscriptionLogin,
  openUrlInBrowser,
  runClaudeBrowserLogin,
  runOpenAISubscriptionBrowserLogin,
  startClaudeLogin,
  startOpenAISubscriptionLogin
} from './oauth-login.js';
export type { BrowserLoginOptions, BrowserLoginResult, PendingLogin } from './oauth-login.js';
export { buildSchemaDocument } from './schema.js';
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
  ProviderKind,
  SchemaDocument,
  SchemaEndpointDoc
} from './types.js';
export type { ChatMessage, ProviderCredential, ProviderId, ReasoningEffort } from './types.js';
