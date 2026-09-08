import cors from '@fastify/cors';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  Aggregator,
  AggregatorError,
  type AggregatorOptions,
  type OpenAIChatCompletionRequest,
  type OpenAIImageEditRequest,
  type OpenAIImageGenerationRequest,
  type OpenAIResponseRequest,
  type AnthropicMessageRequest
} from '@miaw-token/core';

export interface ServerOptions extends AggregatorOptions {
  logger?: boolean;
}

export function buildServer(options: ServerOptions = {}): FastifyInstance {
  const app = Fastify({ logger: options.logger ?? false });
  const aggregator = new Aggregator(options);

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

  app.setErrorHandler((error, _, reply) => {
    if (error instanceof AggregatorError) {
      return reply.code(error.statusCode).send(toOpenAIError(error));
    }

    const message = error instanceof Error ? error.message : 'Internal server error';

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
    enableZaiSubscriptionProvider: env.ENABLE_ZAI_SUBSCRIPTION_PROVIDER === 'true'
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
