import type { SchemaDocument, SchemaEndpointDoc } from './types.js';
import { MIW_AI_VERSION } from './version.js';
import type { MiawAI } from './miaw-ai.js';

const chatMessageSchema = {
  type: 'object',
  required: ['role', 'content'],
  properties: {
    role: { type: 'string', enum: ['system', 'user', 'assistant', 'tool'] },
    content: { type: 'string' }
  }
} as const;

const generateRequestSchema = {
  type: 'object',
  required: ['model'],
  properties: {
    model: {
      type: 'string',
      description: 'Model id or alias, e.g. "zai/glm-5.3" or "coding-fast".'
    },
    provider: {
      type: 'string',
      description: 'Optional provider id; must match the model\'s provider when given.'
    },
    prompt: { type: 'string', description: 'Single-turn prompt. XOR with messages.' },
    messages: {
      type: 'array',
      items: chatMessageSchema,
      description: 'Multi-turn conversation. XOR with prompt.'
    },
    system: { type: 'string', description: 'Optional system prompt.' },
    temperature: { type: 'number' },
    maxTokens: { type: 'integer', minimum: 1 },
    stream: { type: 'boolean', default: false }
  },
  oneOf: [{ required: ['prompt'] }, { required: ['messages'] }]
} as const;

const generateResultSchema = {
  type: 'object',
  required: ['id', 'object', 'created', 'model', 'provider', 'content'],
  properties: {
    id: { type: 'string' },
    object: { const: 'ai.generation' },
    created: { type: 'integer', description: 'Unix timestamp in seconds.' },
    model: { type: 'string', description: 'Resolved model id.' },
    provider: { type: 'string', description: 'Provider that served the request.' },
    content: { type: 'string' },
    usage: {
      type: 'object',
      properties: {
        inputTokens: { type: 'integer' },
        outputTokens: { type: 'integer' }
      }
    },
    finishReason: { type: ['string', 'null'], enum: ['stop', 'length', 'tool_calls', null] }
  }
} as const;

const modelInfoSchema = {
  type: 'object',
  required: ['id', 'provider', 'providerModel', 'aliases'],
  properties: {
    id: { type: 'string' },
    provider: { type: 'string' },
    providerModel: { type: 'string', description: 'Upstream model name at the provider.' },
    displayName: { type: 'string' },
    aliases: { type: 'array', items: { type: 'string' } }
  }
} as const;

const providerInfoSchema = {
  type: 'object',
  required: ['id', 'displayName', 'description', 'kind', 'enabled', 'auth', 'capabilities', 'credentialConfigured', 'models'],
  properties: {
    id: { type: 'string' },
    displayName: { type: 'string' },
    description: { type: 'string' },
    summary: { type: 'string', description: 'One config-relevant line for compact UI surfaces.' },
    kind: { type: 'string', enum: ['api', 'subscription', 'web', 'compat'] },
    enabled: { type: 'boolean' },
    enabledOverridden: { type: 'boolean' },
    enableEnvVar: { type: 'string' },
    auth: {
      type: 'object',
      required: ['methods', 'preferred'],
      properties: {
        methods: {
          type: 'array',
          items: { type: 'string', enum: ['oauth', 'api-key', 'external'] }
        },
        preferred: { type: 'string', enum: ['oauth', 'api-key', 'external'] },
        envVars: { type: 'array', items: { type: 'string' } },
        oauth: {
          type: 'object',
          properties: {
            flow: { type: 'string', enum: ['authorization-code-pkce', 'external'] },
            note: { type: 'string' }
          }
        }
      }
    },
    capabilities: {
      type: 'array',
      items: {
        type: 'string',
        enum: [
          'chat',
          'stream',
          'messages',
          'responses',
          'image-generation',
          'image-edit',
          'speech-generation',
          'speech-transcription'
        ]
      }
    },
    credentialConfigured: { type: 'boolean' },
    models: { type: 'array', items: modelInfoSchema }
  }
} as const;

const credentialInfoSchema = {
  type: 'object',
  required: ['provider', 'configured'],
  properties: {
    provider: { type: 'string' },
    configured: { type: 'boolean' },
    type: { type: 'string', enum: ['api-key', 'oauth', 'experimental-personal-token'] },
    hint: { type: 'string', description: 'Masked hint such as "***last4". Never the full value.' },
    source: { type: 'string', enum: ['lib', 'api', 'env'] }
  }
} as const;

const credentialSetRequestSchema = {
  type: 'object',
  required: ['type', 'value'],
  properties: {
    type: { type: 'string', enum: ['api-key', 'oauth'] },
    value: { type: 'string', minLength: 1 },
    metadata: {
      type: 'object',
      description: 'Optional credential metadata (e.g. accountId for OAuth credentials).',
      properties: {
        accountId: { type: 'string' },
        email: { type: 'string' }
      }
    }
  }
} as const;

const loginResponseSchema = {
  type: 'object',
  required: ['loginUrl', 'redirectUri'],
  properties: {
    loginUrl: { type: 'string', description: 'Open this URL in a browser to sign in.' },
    redirectUri: {
      type: 'string',
      description: 'The OAuth redirect target that completes the login.'
    }
  }
} as const;

const unifiedSseStream = {
  contentType: 'text/event-stream',
  description:
    'Server-sent events: data: {"type":"delta","text":"..."} chunks, then data: {"type":"done"}, then data: [DONE].'
} as const;

const UNIFIED_ENDPOINTS: SchemaEndpointDoc[] = [
  {
    method: 'GET',
    path: '/v1/ai/schema',
    summary: 'This self-describing document: providers, models, endpoints, and schemas.',
    authRequired: true
  },
  {
    method: 'GET',
    path: '/v1/ai/providers',
    summary: 'Lists supported providers with auth requirements, capabilities, and models.',
    authRequired: true,
    responseSchema: {
      type: 'object',
      required: ['providers'],
      properties: { providers: { type: 'array', items: providerInfoSchema } }
    }
  },
  {
    method: 'GET',
    path: '/v1/ai/models',
    summary: 'Lists available models across providers.',
    authRequired: true,
    responseSchema: {
      type: 'object',
      required: ['models'],
      properties: {
        models: { type: 'array', items: modelInfoSchema }
      }
    }
  },
  {
    method: 'POST',
    path: '/v1/ai/generate',
    summary:
      'Unified generation endpoint: pick any model (e.g. "zai/glm-5.3") — routing, protocol, and credentials follow from the provider.',
    authRequired: true,
    requestSchema: generateRequestSchema,
    responseSchema: generateResultSchema,
    stream: unifiedSseStream
  },
  {
    method: 'GET',
    path: '/v1/ai/credentials',
    summary: 'Masked credential status per provider. Never returns credential values.',
    authRequired: true,
    responseSchema: {
      type: 'object',
      required: ['credentials'],
      properties: { credentials: { type: 'array', items: credentialInfoSchema } }
    }
  },
  {
    method: 'PUT',
    path: '/v1/ai/credentials/{provider}',
    summary:
      'Sets a provider credential at runtime. Persisted encrypted when MIAW_CREDENTIALS_DB_PASSPHRASE is configured, memory-only otherwise.',
    authRequired: true,
    requestSchema: credentialSetRequestSchema,
    responseSchema: credentialInfoSchema
  },
  {
    method: 'DELETE',
    path: '/v1/ai/credentials/{provider}',
    summary: 'Deletes a runtime-set credential (library- and env-sourced credentials are untouched).',
    authRequired: true
  },
  {
    method: 'POST',
    path: '/v1/ai/providers/{provider}/login',
    summary:
      'Starts an OAuth browser sign-in for OAuth-capable providers (e.g. openai-subscription).',
    authRequired: true,
    responseSchema: loginResponseSchema
  },
  {
    method: 'GET',
    path: '/v1/ai/auth/callback',
    summary: 'OAuth redirect target that completes a login started via the login endpoint.',
    authRequired: false
  }
];

const COMPAT_ENDPOINTS: SchemaEndpointDoc[] = [
  {
    method: 'GET',
    path: '/healthz',
    summary: 'Liveness probe.',
    authRequired: false
  },
  {
    method: 'GET',
    path: '/v1/models',
    summary: 'OpenAI-compatible model listing.',
    authRequired: true
  },
  {
    method: 'POST',
    path: '/v1/chat/completions',
    summary: 'OpenAI-compatible chat completions (streaming via SSE when stream is true).',
    authRequired: true
  },
  {
    method: 'POST',
    path: '/v1/responses',
    summary: 'OpenAI-compatible Responses API.',
    authRequired: true
  },
  {
    method: 'POST',
    path: '/v1/images/generations',
    summary: 'OpenAI-compatible image generation.',
    authRequired: true
  },
  {
    method: 'POST',
    path: '/v1/images/edits',
    summary: 'OpenAI-compatible image editing.',
    authRequired: true
  },
  {
    method: 'POST',
    path: '/v1/audio/speech',
    summary: 'OpenAI-compatible text-to-speech; returns raw audio bytes with the upstream content-type.',
    authRequired: true
  },
  {
    method: 'POST',
    path: '/v1/audio/transcriptions',
    summary: 'OpenAI-compatible speech-to-text (multipart/form-data file upload).',
    authRequired: true
  },
  {
    method: 'POST',
    path: '/v1/messages',
    summary: 'Anthropic-compatible Messages API (streaming via SSE when stream is true).',
    authRequired: true
  }
];

/**
 * Builds the self-describing schema document served at GET /v1/ai/schema.
 * Providers and models reflect live configuration; endpoint descriptions
 * cover the unified /v1/ai surface and the compatibility routes.
 */
export function buildSchemaDocument(ai: MiawAI): Promise<SchemaDocument> {
  return (async () => ({
    name: 'miaw-token',
    version: MIW_AI_VERSION,
    description:
      'Local-first AI endpoint aggregator. The /v1/ai endpoints expose one unified surface over every supported provider; the OpenAI- and Anthropic-compatible routes stay available for existing clients.',
    auth: {
      description:
        'Gateway auth: send a gateway key via "Authorization: Bearer <key>" or the "x-api-key" header. With no AGGREGATOR_API_KEYS configured the gateway allows all requests.',
      headers: ['Authorization: Bearer <gateway-key>', 'x-api-key: <gateway-key>']
    },
    providers: await ai.listProviders(),
    models: ai.listModels(),
    endpoints: [...UNIFIED_ENDPOINTS, ...COMPAT_ENDPOINTS]
  }))();
}
