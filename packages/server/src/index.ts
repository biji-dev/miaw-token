import cors from '@fastify/cors';
import Fastify, { type FastifyInstance } from 'fastify';
import { MiawAI, type AiGenerateRequest, type MiawAIOptions } from '@miaw-token/ai';
import {
  AggregatorError,
  InvalidRequestError,
  type AnthropicMessageRequest,
  type OpenAIChatCompletionRequest,
  type OpenAIImageEditRequest,
  type OpenAIImageGenerationRequest,
  type OpenAIResponseRequest
} from '@miaw-token/core';

export interface ServerOptions extends MiawAIOptions {
  logger?: boolean;
}

interface AiCredentialSetBody {
  type?: unknown;
  value?: unknown;
  metadata?: { accountId?: string; email?: string };
}

export function buildServer(options: ServerOptions = {}): FastifyInstance {
  const app = Fastify({ logger: options.logger ?? false });
  const ai = new MiawAI(options);
  const aggregator = ai.getAggregator();

  void app.register(cors, { origin: true });

  app.get('/healthz', async () => ({ ok: true }));

  app.get('/v1/models', async (request) => {
    await aggregator.assertAuthenticated(extractGatewayToken(request.headers));
    return aggregator.listOpenAIModels();
  });

  app.post<{ Body: OpenAIChatCompletionRequest }>('/v1/chat/completions', async (request, reply) => {
    const authToken = extractGatewayToken(request.headers);
    if (request.body.stream) {
      const stream = aggregator.streamChatCompletion({ authToken, body: request.body });
      return reply
        .header('content-type', 'text/event-stream; charset=utf-8')
        .header('cache-control', 'no-cache')
        .send(await encodeSse(stream));
    }

    const body = await aggregator.createChatCompletion({ authToken, body: request.body });
    return reply.send(body);
  });

  app.post<{ Body: OpenAIResponseRequest }>('/v1/responses', async (request, reply) => {
    const authToken = extractGatewayToken(request.headers);
    const body = await aggregator.createResponse({ authToken, body: request.body });
    return reply.send(body);
  });

  app.post<{ Body: OpenAIImageGenerationRequest }>('/v1/images/generations', async (request, reply) => {
    const authToken = extractGatewayToken(request.headers);
    const body = await aggregator.createImageGeneration({ authToken, body: request.body });
    return reply.send(body);
  });

  app.post<{ Body: OpenAIImageEditRequest }>('/v1/images/edits', async (request, reply) => {
    const authToken = extractGatewayToken(request.headers);
    const body = await aggregator.createImageEdit({ authToken, body: request.body });
    return reply.send(body);
  });

  app.post<{ Body: AnthropicMessageRequest }>('/v1/messages', async (request, reply) => {
    const authToken = extractGatewayToken(request.headers);
    if (request.body.stream) {
      const stream = aggregator.streamAnthropicMessage({ authToken, body: request.body });
      return reply
        .header('content-type', 'text/event-stream; charset=utf-8')
        .header('cache-control', 'no-cache')
        .send(await encodeSse(stream, { includeEventName: true }));
    }

    const body = await aggregator.createAnthropicMessage({ authToken, body: request.body });
    return reply.send(body);
  });

  app.post('/v1/messages/count_tokens', async (_, reply) =>
    reply.code(501).send({
      type: 'error',
      error: {
        type: 'not_implemented_error',
        message: 'Token counting is not implemented in the MVP'
      }
    })
  );

  app.get('/v1/ai/schema', async (request) => {
    await aggregator.assertAuthenticated(extractGatewayToken(request.headers));
    return ai.getSchema();
  });

  app.get('/v1/ai/providers', async (request) => {
    await aggregator.assertAuthenticated(extractGatewayToken(request.headers));
    return { providers: await ai.listProviders() };
  });

  app.get<{ Querystring: { provider?: string } }>('/v1/ai/models', async (request) => {
    await aggregator.assertAuthenticated(extractGatewayToken(request.headers));
    return { models: ai.listModels({ provider: request.query.provider }) };
  });

  app.post<{ Body: AiGenerateRequest }>('/v1/ai/generate', async (request, reply) => {
    const authToken = extractGatewayToken(request.headers);
    if (request.body.stream) {
      const stream = ai.stream(request.body, { authToken });
      return reply
        .header('content-type', 'text/event-stream; charset=utf-8')
        .header('cache-control', 'no-cache')
        .send(await encodeUnifiedSse(stream));
    }

    return reply.send(await ai.generate(request.body, { authToken }));
  });

  app.get('/v1/ai/credentials', async (request) => {
    await aggregator.assertAuthenticated(extractGatewayToken(request.headers));
    return { credentials: await ai.listCredentials() };
  });

  app.put<{ Params: { provider: string }; Body: AiCredentialSetBody }>(
    '/v1/ai/credentials/:provider',
    async (request) => {
      await aggregator.assertAuthenticated(extractGatewayToken(request.headers));
      const body = request.body ?? {};

      if (body.type !== 'api-key' && body.type !== 'oauth') {
        throw new InvalidRequestError('Credential type must be "api-key" or "oauth".');
      }
      if (typeof body.value !== 'string' || body.value.length === 0) {
        throw new InvalidRequestError('Credential value must be a non-empty string.');
      }

      return ai.setCredential(request.params.provider, {
        type: body.type,
        value: body.value,
        metadata: body.metadata
      });
    }
  );

  app.delete<{ Params: { provider: string } }>('/v1/ai/credentials/:provider', async (request, reply) => {
    await aggregator.assertAuthenticated(extractGatewayToken(request.headers));
    await ai.deleteCredential(request.params.provider);
    return reply.code(204).send();
  });

  app.post<{ Params: { provider: string } }>('/v1/ai/providers/:provider/login', async (request) => {
    await aggregator.assertAuthenticated(extractGatewayToken(request.headers));
    const redirectUri = `${request.protocol}://${request.headers.host}/v1/ai/auth/callback`;
    return ai.startLogin(request.params.provider, redirectUri);
  });

  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>(
    '/v1/ai/auth/callback',
    async (request, reply) => {
      try {
        const result = await ai.completeLogin(request.query);
        const label = result.email ? ` as ${result.email}` : '';
        return reply
          .type('text/plain; charset=utf-8')
          .send(`Miaw Token sign-in complete${label}. You can close this tab.`);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Sign-in failed.';
        return reply
          .code(400)
          .type('text/plain; charset=utf-8')
          .send(`Sign-in failed: ${message}`);
      }
    }
  );

  app.setErrorHandler((error, request, reply) => {
    const wantsAnthropicShape = (request.url ?? '').startsWith('/v1/messages');

    if (error instanceof AggregatorError) {
      if (wantsAnthropicShape) {
        return reply.code(error.statusCode).send({
          type: 'error',
          error: {
            type: toAnthropicErrorType(error),
            message: error.message
          }
        });
      }

      return reply.code(error.statusCode).send(toOpenAIError(error));
    }

    const message = error instanceof Error ? error.message : 'Internal server error';

    if (wantsAnthropicShape) {
      return reply.code(500).send({
        type: 'error',
        error: { type: 'api_error', message }
      });
    }

    return reply.code(500).send({
      error: {
        message,
        type: 'server_error',
        code: 'internal_error'
      }
    });
  });

  return app;
}

export function readServerOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): ServerOptions {
  return {
    gatewayApiKeys: splitCsv(env.AGGREGATOR_API_KEYS),
    enableExperimentalPersonalTokens: env.ENABLE_EXPERIMENTAL_PERSONAL_TOKENS === 'true',
    enableCodexProvider: env.ENABLE_CODEX_PROVIDER === 'true',
    enableOpenAISubscriptionProvider: env.ENABLE_OPENAI_SUBSCRIPTION_PROVIDER === 'true',
    enableOpenAISubscriptionImageProvider: env.ENABLE_OPENAI_SUBSCRIPTION_IMAGE_PROVIDER === 'true',
    enableZaiSubscriptionProvider: env.ENABLE_ZAI_SUBSCRIPTION_PROVIDER === 'true',
    enableZaiWebProvider: env.ENABLE_ZAI_WEB_PROVIDER === 'true',
    zaiWebBaseUrl: env.ZAI_WEB_BASE_URL
  };
}

function extractGatewayToken(headers: {
  authorization?: string;
  'x-api-key'?: string | string[];
}): string | undefined {
  const bearerToken = extractBearerToken(headers.authorization);
  if (bearerToken) {
    return bearerToken;
  }

  const apiKeyHeader = headers['x-api-key'];
  const apiKey = Array.isArray(apiKeyHeader) ? apiKeyHeader[0] : apiKeyHeader;
  return apiKey || undefined;
}

function extractBearerToken(authorization: string | undefined): string | undefined {
  if (!authorization) {
    return undefined;
  }

  const [scheme, token] = authorization.split(/\s+/, 2);
  if (scheme?.toLowerCase() !== 'bearer' || !token) {
    return undefined;
  }

  return token;
}

function toOpenAIError(error: AggregatorError) {
  return {
    error: {
      message: error.message,
      type: error.statusCode === 401 ? 'authentication_error' : 'invalid_request_error',
      code: error.code
    }
  };
}

function toAnthropicErrorType(error: AggregatorError): string {
  if (error.statusCode === 401) {
    return 'authentication_error';
  }
  if (error.statusCode === 404) {
    return 'not_found_error';
  }
  if (error.statusCode === 400) {
    return 'invalid_request_error';
  }
  return 'api_error';
}

function splitCsv(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
}

async function encodeSse(
  stream: AsyncIterable<{ type?: string; data: unknown }>,
  options: { includeEventName?: boolean } = {}
): Promise<string> {
  const chunks: string[] = [];

  for await (const event of stream) {
    if (options.includeEventName && event.type) {
      chunks.push(`event: ${event.type}\n`);
    }
    chunks.push(`data: ${JSON.stringify(event.data)}\n\n`);
  }

  if (!options.includeEventName) {
    chunks.push('data: [DONE]\n\n');
  }
  return chunks.join('');
}

async function encodeUnifiedSse(stream: AsyncIterable<unknown>): Promise<string> {
  const chunks: string[] = [];

  for await (const event of stream) {
    chunks.push(`data: ${JSON.stringify(event)}\n\n`);
  }

  chunks.push('data: [DONE]\n\n');
  return chunks.join('');
}
