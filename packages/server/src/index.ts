import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import Fastify, { type FastifyError, type FastifyInstance, type FastifyRequest } from 'fastify';
import {
  MiawAI,
  getProviderDescriptor,
  type AiGenerateRequest,
  type MiawAIOptions
} from '@miaw-token/ai';
import {
  AggregatorError,
  InvalidRequestError,
  UnsupportedOperationError,
  parseChatgptWebSession,
  type AnthropicMessageRequest,
  type ChatgptWebSession,
  type GrokWebSession,
  type OpenAIChatCompletionRequest,
  type OpenAIImageEditRequest,
  type OpenAIImageGenerationRequest,
  type OpenAIResponseRequest,
  type OpenAISpeechRequest,
  type OpenAITranscriptionRequest,
  type ProviderStreamEvent,
  type TranscriptionFile
} from '@miaw-token/core';
import { existsSync } from 'node:fs';
import { chmod, writeFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createChatgptWebAgent } from './chatgpt-web-agent.js';
import { createGrokWebAgent } from './grok-web-agent.js';
import { createGeminiWebAgent } from './gemini-web-agent.js';
import { getDecoratedSpec, registerApiReference, registerOpenApi } from './openapi.js';
import { readOpenAICompatibleEndpointsFile } from './openai-compatible-endpoints-file.js';
import { createQwenBaxiaHarvester } from './qwen-baxia-harvester.js';
import {
  loadProviderState,
  resolveProviderStatePath,
  saveProviderState
} from './provider-state.js';
import { registerPlayground } from './playground.js';
import { readZaiWebTokenFile } from './zai-web-sidecar.js';

export interface ServerOptions extends MiawAIOptions {
  logger?: boolean;
  /**
   * Where the runtime provider enable/disable overrides persist (default
   * ~/.miaw-token/provider-state.json, MIAW_PROVIDER_STATE_PATH override).
   */
  providerStatePath?: string;
}

interface AiCredentialSetBody {
  type?: unknown;
  value?: unknown;
  metadata?: { accountId?: string; email?: string };
}

export function buildServer(options: ServerOptions = {}): FastifyInstance {
  // Multi-reference image edits carry inline base64 references: one 1K JPEG
  // is ~890KB of base64, and the edit surfaces accept up to 5 (grok) or an
  // uncapped count (gemini, live 30 refs ≈ 27MB). Fastify's default body
  // limit is 1MiB, which a 2-reference edit already exceeds — raise it to
  // 50MB so the edit routes gate on their own validation, not the transport.
  const app = Fastify({ logger: options.logger ?? false, bodyLimit: 50 * 1024 * 1024 });
  // Runtime enable/disable overrides persist beside the credentials store;
  // explicit options (tests) win over whatever the file says.
  const providerStatePath = options.providerStatePath ?? resolveProviderStatePath(process.env);
  const ai = new MiawAI({
    ...options,
    providerEnabledOverrides: {
      ...loadProviderState(providerStatePath),
      ...options.providerEnabledOverrides
    },
    onProviderEnabledChange: (overrides) => {
      void saveProviderState(providerStatePath, overrides).catch((failure) => {
        console.warn(
          `[provider-state] could not persist ${providerStatePath}: ` +
            `${failure instanceof Error ? failure.message : String(failure)}`
        );
      });
    }
  });
  const aggregator = ai.getAggregator();
  // One in-flight browser sign-in per provider (see the browser-login route).
  const browserLogins = new Set<string>();

  void app.register(cors, { origin: true });

  // Multipart parsing for /v1/audio/transcriptions (the audio round's only
  // infra add). File cap 25MB at the parser — the smallest upstream ceiling
  // (openai + zai; xai's 500MB is no reason to raise ours, audio-roadmap
  // decision #6). Field parts are tiny; only fileSize is capped.
  void app.register(multipart, {
    limits: { fileSize: 25 * 1024 * 1024, files: 1, fields: 20 }
  });

  // Routes live in a child scope so @fastify/swagger boots (and attaches its
  // onRoute hook) before they are registered; the OpenAPI document and its
  // route schemas are maintained alongside the handlers this way.
  void app.register(async (gateway) => {
    await registerOpenApi(gateway);

    gateway.get(
      '/healthz',
      {
        schema: {
          tags: ['System'],
          summary: 'Liveness probe.',
          response: {
            200: {
              type: 'object',
              required: ['ok'],
              properties: { ok: { type: 'boolean', enum: [true] } }
            }
          }
        }
      },
      async () => ({ ok: true })
    );

    gateway.get(
      '/v1/models',
      {
        schema: {
          tags: ['OpenAI-compatible'],
          summary: 'List models.',
          description:
            'OpenAI-compatible model listing. `owned_by` is the provider that serves each model; model ids and aliases can be used interchangeably on every generation endpoint.',
          response: { 200: { $ref: 'OpenAIModelList#' } }
        }
      },
      async (request) => {
        await aggregator.assertAuthenticated(extractGatewayToken(request.headers));
        return aggregator.listOpenAIModels();
      }
    );

    gateway.post<{ Body: OpenAIChatCompletionRequest }>(
      '/v1/chat/completions',
      {
        schema: {
          tags: ['OpenAI-compatible'],
          summary: 'Create a chat completion.',
          description:
            'OpenAI-compatible chat completion. Set `stream` to true for an SSE response of `chat.completion.chunk` events, flushed incrementally as the provider produces them. Works with any model id or alias from `GET /v1/models`. Message content may be an array of parts on the audio-input lane (input_audio / audio_url, wav|mp3 base64 — audio roadmap Part C) — served by the audio-input connectors (openai, openrouter, mistral); other connectors honest-400 audio parts.',
          body: { $ref: 'OpenAIChatCompletionRequest#' }
        }
      },
      async (request, reply) => {
        const authToken = extractGatewayToken(request.headers);
        if (request.body.stream) {
          const stream = aggregator.streamChatCompletion({ authToken, body: request.body });
          const sse = openaiSseChunks(stream);
          // Pull the first chunk before committing to SSE so pre-flight
          // failures (bad gateway key, unknown model, vendor 4xx) still
          // reach the JSON error handler instead of a half-open event stream.
          const first = await sse.next();
          const sseHeaders = reply
            .header('content-type', 'text/event-stream; charset=utf-8')
            .header('cache-control', 'no-cache');
          if (first.done) {
            return sseHeaders.send('data: [DONE]\n\n');
          }
          const rest = async function* (): AsyncGenerator<string> {
            yield first.value;
            try {
              for await (const chunk of sse) {
                yield chunk;
              }
            } catch (failure) {
              // Mid-stream the status code is already committed; surface the
              // failure in-band and still terminate the event stream.
              const message = failure instanceof Error ? failure.message : String(failure);
              yield `data: ${JSON.stringify({ error: { message, type: 'server_error', code: 'internal_error' } })}\n\n`;
            }
            yield 'data: [DONE]\n\n';
          };
          // Fastify sends Node streams; a bare async generator is rejected.
          return sseHeaders.send(Readable.from(rest()));
        }

        const body = await aggregator.createChatCompletion({ authToken, body: request.body });
        return reply.send(body);
      }
    );

    gateway.post<{ Body: OpenAIResponseRequest }>(
      '/v1/responses',
      {
        schema: {
          tags: ['OpenAI-compatible'],
          summary: 'Create a response.',
          description:
            'OpenAI-compatible Responses API. Served natively by providers that support it and emulated through chat completions otherwise. Set `stream` to true for an SSE response with named events (`response.created`, `response.output_text.delta`, `response.completed`, …). Streams end on `response.completed` — there is no `[DONE]` sentinel.',
          body: { $ref: 'OpenAIResponseRequest#' },
          response: { 200: { $ref: 'OpenAIResponseObject#' } }
        }
      },
      async (request, reply) => {
        const authToken = extractGatewayToken(request.headers);
        if (request.body.stream) {
          const events = aggregator.streamResponse({ authToken, body: request.body });
          const frames = responsesSseFrames(events);
          // Pull the first frame before committing to SSE so pre-flight failures
          // (bad gateway key, unknown model, vendor 4xx, tools gate) still reach the
          // JSON error handler instead of a half-open event stream.
          const first = await frames.next();
          const sseHeaders = reply
            .header('content-type', 'text/event-stream; charset=utf-8')
            .header('cache-control', 'no-cache');
          if (first.done) {
            return sseHeaders.send('');
          }
          const rest = async function* (): AsyncGenerator<string> {
            yield first.value;
            try {
              for await (const frame of frames) {
                yield frame;
              }
            } catch (failure) {
              // Mid-stream the status code is already committed; surface the
              // failure in-band as a Responses error event and end the stream.
              const message = failure instanceof Error ? failure.message : String(failure);
              yield `event: error\ndata: ${JSON.stringify({ type: 'error', code: 'internal_error', message })}\n\n`;
            }
          };
          // Fastify sends Node streams; a bare async generator is rejected.
          return sseHeaders.send(Readable.from(rest()));
        }

        const body = await aggregator.createResponse({ authToken, body: request.body });
        return reply.send(body);
      }
    );

    gateway.post<{ Body: OpenAIImageGenerationRequest }>(
      '/v1/images/generations',
      {
        schema: {
          tags: ['OpenAI-compatible'],
          summary: 'Generate images.',
          description: 'OpenAI-compatible image generation. Defaults to `openai/gpt-image-1-mini` when no model is given.',
          body: { $ref: 'OpenAIImageGenerationRequest#' },
          response: { 200: { $ref: 'OpenAIImagesResponse#' } }
        }
      },
      async (request, reply) => {
        const authToken = extractGatewayToken(request.headers);
        const body = await aggregator.createImageGeneration({ authToken, body: request.body });
        return reply.send(body);
      }
    );

    gateway.post<{ Body: OpenAIImageEditRequest }>(
      '/v1/images/edits',
      {
        schema: {
          tags: ['OpenAI-compatible'],
          summary: 'Edit images.',
          description: 'OpenAI-compatible image editing with base64 image(s) and an optional mask.',
          body: { $ref: 'OpenAIImageEditRequest#' },
          response: { 200: { $ref: 'OpenAIImagesResponse#' } }
        }
      },
      async (request, reply) => {
        const authToken = extractGatewayToken(request.headers);
        const body = await aggregator.createImageEdit({ authToken, body: request.body });
        return reply.send(body);
      }
    );

    // The one route whose currency is BYTES (audio-roadmap decision #4): the
    // response is raw audio with the upstream content-type, never JSON. The
    // content-type header is only set after the provider call resolves, so
    // pre-flight failures (auth, unknown model, vendor 4xx) still hit the JSON
    // error handler — the Fastify 5.9 lesson from the SSE rounds.
    gateway.post<{ Body: OpenAISpeechRequest }>(
      '/v1/audio/speech',
      {
        schema: {
          tags: ['OpenAI-compatible'],
          summary: 'Generate speech (TTS).',
          description:
            'OpenAI-compatible text-to-speech. Defaults: model `openai/gpt-4o-mini-tts`, voice `alloy`, format `mp3`. Returns RAW AUDIO BYTES with the upstream content-type — not JSON, not base64.',
          body: { $ref: 'OpenAISpeechRequest#' }
        }
      },
      async (request, reply) => {
        const authToken = extractGatewayToken(request.headers);
        const result = await aggregator.createSpeechGeneration({ authToken, body: request.body });
        return reply.header('content-type', result.contentType).send(Buffer.from(result.audio));
      }
    );

    gateway.post(
      '/v1/audio/transcriptions',
      {
        schema: {
          tags: ['OpenAI-compatible'],
          summary: 'Transcribe audio (ASR).',
          description:
            'OpenAI-compatible speech-to-text. multipart/form-data with a `file` part (25MB cap; flac/mp3/mp4/mpeg/mpga/m4a/ogg/wav/webm) plus `model` (default `openai/whisper-1`), and optional `language`, `prompt`, `response_format` (json default | text | srt | verbose_json | vtt), `temperature`. Answers the OpenAI JSON envelope (`{text}` minimum).'
        }
      },
      async (request, reply) => {
        // Auth before the multipart body is parsed — no 25MB uploads for
        // unauthenticated callers.
        const authToken = extractGatewayToken(request.headers);
        await aggregator.assertAuthenticated(authToken);
        const body = await parseTranscriptionUpload(request);
        const result = await aggregator.createSpeechTranscription({ authToken, body });
        return reply.send(result);
      }
    );

    gateway.post(
      '/v1/audio/translations',
      {
        schema: {
          tags: ['OpenAI-compatible'],
          summary: 'Translate audio (not supported).',
          description:
            'Deliberate non-goal: /v1/audio/translations is a whisper-1-only legacy nicety no other upstream serves. Use /v1/audio/transcriptions.'
        }
      },
      async () => {
        throw new UnsupportedOperationError(
          'audio.translations — the translations surface is a deliberate non-goal; use /v1/audio/transcriptions'
        );
      }
    );

    gateway.post<{ Body: AnthropicMessageRequest }>(
      '/v1/messages',
      {
        schema: {
          tags: ['Anthropic-compatible'],
          summary: 'Create a message.',
          description:
            'Anthropic-compatible Messages API. Set `stream` to true for an SSE response with named events (`message_start`, `content_block_delta`, `message_stop`, …). Error responses use the Anthropic envelope.',
          body: { $ref: 'AnthropicMessageRequest#' }
        }
      },
      async (request, reply) => {
        const authToken = extractGatewayToken(request.headers);
        if (request.body.stream) {
          const stream = aggregator.streamAnthropicMessage({ authToken, body: request.body });
          const frames = anthropicSseFrames(stream);
          // Pull the first frame before committing to SSE so pre-flight
          // failures (bad gateway key, unknown model, vendor 4xx) still
          // reach the JSON error handler and its Anthropic error envelope
          // instead of a half-open event stream. After that, frames are
          // flushed as they arrive — native /anthropic providers stream
          // their real SSE lifecycle through incrementally.
          const first = await frames.next();
          const sseHeaders = reply
            .header('content-type', 'text/event-stream; charset=utf-8')
            .header('cache-control', 'no-cache');
          if (first.done) {
            return sseHeaders.send('');
          }
          const rest = async function* (): AsyncGenerator<string> {
            yield first.value;
            try {
              for await (const frame of frames) {
                yield frame;
              }
            } catch (failure) {
              // Mid-stream the status code is already committed; Anthropic's
              // own protocol delivers failures as in-band error events.
              const message = failure instanceof Error ? failure.message : String(failure);
              yield `event: error\ndata: ${JSON.stringify({ type: 'error', error: { type: 'api_error', message } })}\n\n`;
            }
          };
          // Fastify sends Node streams; a bare async generator is rejected.
          return sseHeaders.send(Readable.from(rest()));
        }

        const body = await aggregator.createAnthropicMessage({ authToken, body: request.body });
        return reply.send(body);
      }
    );

    gateway.post(
      '/v1/messages/count_tokens',
      {
        schema: {
          tags: ['Anthropic-compatible'],
          summary: 'Count tokens (not implemented).',
          description: 'Permanently returns 501 — token counting is not implemented in the MVP.'
        }
      },
      async (_, reply) =>
        reply.code(501).send({
          type: 'error',
          error: {
            type: 'not_implemented_error',
            message: 'Token counting is not implemented in the MVP'
          }
        })
    );

    gateway.get(
      '/v1/ai/schema',
      {
        schema: {
          tags: ['Unified AI'],
          summary: 'Get the self-describing schema document.',
          description:
            'Machine-readable description of the unified API: providers, models, and endpoints with their JSON Schemas.'
        }
      },
      async (request) => {
        await aggregator.assertAuthenticated(extractGatewayToken(request.headers));
        return ai.getSchema();
      }
    );

    gateway.get(
      '/v1/ai/providers',
      {
        schema: {
          tags: ['Unified AI'],
          summary: 'List providers.',
          description:
            'Provider catalog with auth methods, capabilities, credential status, and models. Reflects the live configuration (enable flags, credentials).',
          response: {
            200: {
              type: 'object',
              required: ['providers'],
              properties: { providers: { type: 'array', items: { $ref: 'ProviderInfo#' } } }
            }
          }
        }
      },
      async (request) => {
        await aggregator.assertAuthenticated(extractGatewayToken(request.headers));
        return { providers: await ai.listProviders() };
      }
    );

    gateway.get(
      '/v1/ai/credentials',
      {
        schema: {
          tags: ['Credentials & OAuth'],
          summary: 'List credential status.',
          description:
            'Masked credential status per provider (`***last4` hints and their source) plus whether API-set credentials persist across restarts. Never returns credential values.',
          response: {
            200: {
              type: 'object',
              required: ['credentials', 'persistence'],
              properties: {
                credentials: { type: 'array', items: { $ref: 'CredentialInfo#' } },
                persistence: { $ref: 'CredentialsPersistence#' }
              }
            }
          }
        }
      },
      async (request) => {
        await aggregator.assertAuthenticated(extractGatewayToken(request.headers));
        return { credentials: await ai.listCredentials(), persistence: ai.runtimePersistence() };
      }
    );

    gateway.get<{ Params: { provider: string } }>(
      '/v1/ai/providers/:provider/key-status',
      {
        schema: {
          tags: ['Unified AI'],
          summary: 'Fetch per-key credit status.',
          description:
            'Per-key credit/usage snapshot for providers that expose one (currently OpenRouter via GET /api/v1/key, and the MiniMax Token Plan via GET www.minimax.io/v1/token_plan/remains): usage against the key limit, free-tier flag. 501 for providers without a key-status surface, 404 for unknown providers.',
          response: {
            200: {
              type: 'object',
              required: ['provider', 'keyStatus'],
              properties: {
                provider: { type: 'string' },
                keyStatus: {
                  type: 'object',
                  required: ['usage'],
                  properties: {
                    label: { type: 'string' },
                    usage: { type: 'number' },
                    limit: { type: 'number' },
                    isFreeTier: { type: 'boolean' },
                    detail: { type: 'string' }
                  }
                }
              }
            }
          }
        }
      },
      async (request, reply) => {
        await aggregator.assertAuthenticated(extractGatewayToken(request.headers));
        const provider = request.params.provider;
        if (!aggregator.getProvider(provider)) {
          return reply.code(404).send({
            error: {
              message: `Unknown provider: ${provider}`,
              type: 'invalid_request_error',
              code: 'provider_not_found'
            }
          });
        }

        const status = await aggregator.keyStatus(provider);
        if (!status) {
          return reply.code(501).send({
            error: {
              message: `Provider ${provider} does not expose key status`,
              type: 'not_implemented_error',
              code: 'key_status_unsupported'
            }
          });
        }

        return { provider, keyStatus: status };
      }
    );

    gateway.put<{ Params: { provider: string }; Body: { enabled?: unknown } }>(
      '/v1/ai/providers/:provider/enabled',
      {
        schema: {
          tags: ['Unified AI'],
          summary: 'Enable or disable a provider at runtime.',
          description:
            'Sets a runtime override for a provider — no gateway restart needed. Disabling hides the provider\u2019s models from /v1/models and refuses its dispatch with 409 provider_disabled (resident browsers for web bridges stay up). Enabling cannot resurrect a provider whose ENABLE_*_PROVIDER env flag opted out of construction — those keep reporting disabled. Overrides persist in provider-state.json.',
          params: {
            type: 'object',
            required: ['provider'],
            properties: {
              provider: { type: 'string', description: 'Provider id, e.g. "deepseek".' }
            }
          },
          body: {
            type: 'object',
            required: ['enabled'],
            properties: { enabled: { type: 'boolean', description: 'true to enable, false to disable.' } }
          }
        }
      },
      async (request, reply) => {
        await aggregator.assertAuthenticated(extractGatewayToken(request.headers));
        const provider = request.params.provider;
        if (!isKnownProvider(aggregator, provider)) {
          return reply.code(404).send({
            error: {
              message: `Unknown provider: ${provider}`,
              type: 'invalid_request_error',
              code: 'provider_not_found'
            }
          });
        }
        if (typeof request.body?.enabled !== 'boolean') {
          throw new InvalidRequestError('Body must be {"enabled": true|false}.');
        }

        ai.setProviderEnabled(provider, request.body.enabled);
        return reply.code(204).send();
      }
    );

    gateway.delete<{ Params: { provider: string } }>(
      '/v1/ai/providers/:provider/enabled',
      {
        schema: {
          tags: ['Unified AI'],
          summary: 'Clear a provider enable/disable override.',
          description:
            'Removes the runtime override so the provider falls back to its ENABLE_*_PROVIDER env default. Idempotent — clearing an unoverridden provider is a no-op. Returns 204 on success.',
          params: {
            type: 'object',
            required: ['provider'],
            properties: {
              provider: { type: 'string', description: 'Provider id.' }
            }
          }
        }
      },
      async (request, reply) => {
        await aggregator.assertAuthenticated(extractGatewayToken(request.headers));
        const provider = request.params.provider;
        if (!isKnownProvider(aggregator, provider)) {
          return reply.code(404).send({
            error: {
              message: `Unknown provider: ${provider}`,
              type: 'invalid_request_error',
              code: 'provider_not_found'
            }
          });
        }

        ai.clearProviderEnabled(provider);
        return reply.code(204).send();
      }
    );

    gateway.get<{ Querystring: { provider?: string } }>(
      '/v1/ai/models',
      {
        schema: {
          tags: ['Unified AI'],
          summary: 'List models.',
          description: 'Unified model listing across providers, including aliases.',
          querystring: {
            type: 'object',
            properties: {
              provider: { type: 'string', description: 'Filter by provider id, e.g. "openai".' }
            }
          },
          response: {
            200: {
              type: 'object',
              required: ['models'],
              properties: { models: { type: 'array', items: { $ref: 'ModelInfo#' } } }
            }
          }
        }
      },
      async (request) => {
        await aggregator.assertAuthenticated(extractGatewayToken(request.headers));
        return { models: ai.listModels({ provider: request.query.provider }) };
      }
    );

    gateway.post<{ Body: AiGenerateRequest }>(
      '/v1/ai/generate',
      {
        schema: {
          tags: ['Unified AI'],
          summary: 'Generate a completion.',
          description:
            'Unified generation endpoint: pick any model id or alias (e.g. `zai/glm-5.3` or `coding-fast`) — routing, protocol, and credentials follow from the provider. Set `stream` to true for a unified SSE stream (`delta`/`done` events).',
          body: { $ref: 'AiGenerateRequest#' }
        }
      },
      async (request, reply) => {
        const authToken = extractGatewayToken(request.headers);
        if (request.body.stream) {
          const stream = ai.stream(request.body, { authToken });
          const sse = unifiedSseChunks(stream);
          // Pull the first chunk before committing to SSE so pre-flight
          // failures (bad key, unknown model, provider 4xx) still reach the
          // JSON error handler instead of a half-open event stream.
          const first = await sse.next();
          const sseHeaders = reply
            .header('content-type', 'text/event-stream; charset=utf-8')
            .header('cache-control', 'no-cache');
          if (first.done) {
            return sseHeaders.send('data: [DONE]\n\n');
          }
          const rest = async function* (): AsyncGenerator<string> {
            yield first.value;
            try {
              for await (const chunk of sse) {
                yield chunk;
              }
            } catch (failure) {
              // Mid-stream the status code is already committed; surface the
              // failure in-band and still terminate the event stream.
              const message =
                failure instanceof Error ? failure.message : String(failure);
              yield `data: ${JSON.stringify({ type: 'error', message })}\n\n`;
            }
            yield 'data: [DONE]\n\n';
          };
          // Fastify sends Node streams; a bare async generator is rejected.
          return sseHeaders.send(Readable.from(rest()));
        }

        return reply.send(await ai.generate(request.body, { authToken }));
      }
    );

    gateway.put<{ Params: { provider: string }; Body: AiCredentialSetBody }>(
      '/v1/ai/credentials/:provider',
      {
        schema: {
          tags: ['Credentials & OAuth'],
          summary: 'Set a provider credential.',
          description:
            'Sets a runtime credential for a provider. Persisted encrypted when `MIAW_CREDENTIALS_DB_PASSPHRASE` is configured, memory-only otherwise.',
          params: {
            type: 'object',
            required: ['provider'],
            properties: {
              provider: { type: 'string', description: 'Provider id, e.g. "openai-subscription".' }
            }
          },
          body: { $ref: 'CredentialSetRequest#' },
          response: { 200: { $ref: 'CredentialInfo#' } }
        }
      },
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

    gateway.delete<{ Params: { provider: string } }>(
      '/v1/ai/credentials/:provider',
      {
        schema: {
          tags: ['Credentials & OAuth'],
          summary: 'Delete a runtime credential.',
          description:
            'Deletes a runtime-set credential. Library- and environment-sourced credentials are untouched. Returns 204 on success.',
          params: {
            type: 'object',
            required: ['provider'],
            properties: {
              provider: { type: 'string', description: 'Provider id.' }
            }
          }
        }
      },
      async (request, reply) => {
        await aggregator.assertAuthenticated(extractGatewayToken(request.headers));
        await ai.deleteCredential(request.params.provider);
        return reply.code(204).send();
      }
    );

    gateway.post<{ Params: { provider: string } }>(
      '/v1/ai/providers/:provider/login',
      {
        schema: {
          tags: ['Credentials & OAuth'],
          summary: 'Start an OAuth login.',
          description:
            'Starts an OAuth sign-in for OAuth-capable providers (e.g. `openai-subscription`). Open the returned `loginUrl` in a browser; the flow completes at `GET /v1/ai/auth/callback`. Note: OAuth clients often restrict redirect URIs to their registered localhost callbacks — prefer `POST /v1/ai/providers/:provider/browser-login`, which runs the full CLI-style browser flow.',
          params: {
            type: 'object',
            required: ['provider'],
            properties: {
              provider: { type: 'string', description: 'Provider id, e.g. "openai-subscription".' }
            }
          },
          response: { 200: { $ref: 'LoginResponse#' } }
        }
      },
      async (request) => {
        await aggregator.assertAuthenticated(extractGatewayToken(request.headers));
        const redirectUri = `${request.protocol}://${request.headers.host}/v1/ai/auth/callback`;
        return ai.startLogin(request.params.provider, redirectUri);
      }
    );

    gateway.post<{ Params: { provider: string }; Body: { open?: boolean } }>(
      '/v1/ai/providers/:provider/browser-login',
      {
        schema: {
          tags: ['Credentials & OAuth'],
          summary: 'Start a full browser OAuth sign-in.',
          description:
            'Runs the same PKCE browser flow as `npm run setup <provider>`: a sign-in page opens with the OAuth client\u2019s registered localhost redirect, the gateway receives the callback, and stores the credentials. Fire-and-forget — returns 202 immediately; poll `GET /v1/ai/credentials` until the provider shows as configured. Send `{"open": false}` when the server cannot open a browser (headless/sandboxed): the response then carries `loginUrl` to open from a client. Applies to `openai-subscription` and `anthropic`.',
          params: {
            type: 'object',
            required: ['provider'],
            properties: {
              provider: { type: 'string', description: 'Provider id, e.g. "openai-subscription".' }
            }
          },
          body: {
            type: ['object', 'null'],
            properties: {
              open: {
                type: 'boolean',
                description: 'Open the sign-in page server-side (default true).'
              }
            }
          },
          response: {
            202: {
              type: 'object',
              required: ['status'],
              properties: {
                status: { type: 'string', enum: ['started', 'already-running'] },
                loginUrl: {
                  type: 'string',
                  description: 'Present with open=false — open this URL in a browser to sign in.'
                }
              }
            }
          }
        }
      },
      async (request, reply) => {
        await aggregator.assertAuthenticated(extractGatewayToken(request.headers));
        const provider = request.params.provider as Parameters<typeof ai.login>[0];
        ai.assertBrowserLoginSupported(provider);

        if (browserLogins.has(provider)) {
          return reply.code(202).send({ status: 'already-running' });
        }

        browserLogins.add(provider);
        const openServerSide = request.body?.open !== false;

        if (openServerSide) {
          void ai
            .login(provider)
            .catch((error) => {
              request.log.warn(
                { err: error },
                `Browser sign-in for provider "${provider}" did not complete`
              );
            })
            .finally(() => browserLogins.delete(provider));

          return reply.code(202).send({ status: 'started' });
        }

        // Headless caller: capture the login URL instead of opening it
        // server-side, then hand it back so a client can open a tab itself.
        const loginUrl = await new Promise<string | undefined>((resolve) => {
          let settled = false;
          const capture = (url: string) => {
            settled = true;
            resolve(url);
          };
          const giveUp = setTimeout(() => {
            if (!settled) resolve(undefined);
          }, 2000);

          void ai
            .login(provider, { openBrowser: capture })
            .catch((error) => {
              request.log.warn(
                { err: error },
                `Browser sign-in for provider "${provider}" did not complete`
              );
            })
            .finally(() => {
              clearTimeout(giveUp);
              browserLogins.delete(provider);
              if (!settled) resolve(undefined);
            });
        });

        return reply.code(202).send(
          loginUrl ? { status: 'started', loginUrl } : { status: 'started' }
        );
      }
    );

    gateway.get<{ Querystring: { code?: string; state?: string; error?: string } }>(
      '/v1/ai/auth/callback',
      {
        schema: {
          tags: ['Credentials & OAuth'],
          summary: 'OAuth redirect target.',
          description:
            'OAuth redirect target that completes a login started via the login endpoint. Intended for browsers, not API clients.',
          querystring: {
            type: 'object',
            properties: {
              code: { type: 'string', description: 'Authorization code from the provider.' },
              state: { type: 'string', description: 'Login state token.' },
              error: { type: 'string', description: 'Error when the provider rejected the login.' }
            }
          }
        }
      },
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

    gateway.get(
      '/openapi.json',
      { schema: { hide: true } },
      async () => getDecoratedSpec(gateway)
    );

    await registerApiReference(gateway);
    await registerPlayground(gateway);
  });

  app.setErrorHandler((error, request, reply) => {
    const wantsAnthropicShape = (request.url ?? '').startsWith('/v1/messages');

    // Once the raw response is committed, a JSON reply is impossible:
    // `reply.code(...).send(...)` throws ERR_HTTP_HEADERS_SENT inside this
    // handler, the stream is left truncated with no terminal event, and the
    // real upstream failure is masked by framework plumbing (observed live:
    // a mid-SSE rate limit surfaced as FST_ERR_REP_INVALID_PAYLOAD_TYPE
    // instead of the vendor's 429). Production routes convert their own
    // mid-stream failures to in-band events, so anything reaching this
    // branch is defense-in-depth — frame it exactly like the routes do.
    if (reply.raw.headersSent === true) {
      try {
        if (error instanceof AggregatorError) {
          if (wantsAnthropicShape) {
            reply.raw.write(
              `event: error\ndata: ${JSON.stringify({
                type: 'error',
                error: { type: toAnthropicErrorType(error), message: error.message }
              })}\n\n`
            );
          } else {
            reply.raw.write(`data: ${JSON.stringify(toOpenAIError(error))}\n\n`);
          }
        } else if ((error as FastifyError).validation) {
          const validationMessage = (error as FastifyError).message || 'Invalid request.';
          if (wantsAnthropicShape) {
            reply.raw.write(
              `event: error\ndata: ${JSON.stringify({
                type: 'error',
                error: { type: 'invalid_request_error', message: validationMessage }
              })}\n\n`
            );
          } else {
            reply.raw.write(
              `data: ${JSON.stringify({
                error: {
                  message: validationMessage,
                  type: 'invalid_request_error',
                  code: 'invalid_request'
                }
              })}\n\n`
            );
          }
        } else {
          const message = error instanceof Error ? error.message : 'Internal server error';
          if (wantsAnthropicShape) {
            reply.raw.write(
              `event: error\ndata: ${JSON.stringify({
                type: 'error',
                error: { type: 'api_error', message }
              })}\n\n`
            );
          } else {
            reply.raw.write(
              `data: ${JSON.stringify({
                error: {
                  message,
                  type: 'server_error',
                  code: 'internal_error'
                }
              })}\n\n`
            );
          }
        }
        if (!wantsAnthropicShape) {
          reply.raw.write('data: [DONE]\n\n');
        }
        reply.raw.end();
      } catch (writeFailure) {
        // The socket may already be gone; this handler must never throw
        // itself, or it would bury the failure it is reporting.
        request.log.warn(
          { err: writeFailure },
          'Failed to deliver the in-band SSE error frame on a committed response'
        );
      }
      // The raw frames are the answer — calling reply.send here would trip
      // FST_ERR_REP_ALREADY_SENT.
      return;
    }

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

    const validationError = (error as FastifyError).validation ? (error as FastifyError) : undefined;
    if (validationError) {
      const message = validationError.message || 'Invalid request.';
      if (wantsAnthropicShape) {
        return reply.code(400).send({
          type: 'error',
          error: { type: 'invalid_request_error', message }
        });
      }

      return reply.code(400).send({
        error: {
          message,
          type: 'invalid_request_error',
          code: 'invalid_request'
        }
      });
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

export function readServerOptionsFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  deps: {
    readOpenAICompatibleEndpointsFile?: typeof readOpenAICompatibleEndpointsFile;
    readZaiWebTokenFile?: typeof readZaiWebTokenFile;
  } = {}
): ServerOptions {
  return {
    gatewayApiKeys: splitCsv(env.AGGREGATOR_API_KEYS),
    enableExperimentalPersonalTokens: env.ENABLE_EXPERIMENTAL_PERSONAL_TOKENS === 'true',
    // Optional providers are enabled unless explicitly disabled ("false") —
    // without a credential they simply answer "no credential configured".
    enableCodexProvider: env.ENABLE_CODEX_PROVIDER !== 'false',
    enableOpenAISubscriptionProvider: env.ENABLE_OPENAI_SUBSCRIPTION_PROVIDER !== 'false',
    enableOpenAISubscriptionImageProvider: env.ENABLE_OPENAI_SUBSCRIPTION_IMAGE_PROVIDER === 'true',
    enableZaiSubscriptionProvider: env.ENABLE_ZAI_SUBSCRIPTION_PROVIDER !== 'false',
    enableZaiWebProvider: env.ENABLE_ZAI_WEB_PROVIDER !== 'false',
    zaiWebBaseUrl: env.ZAI_WEB_BASE_URL,
    // Lazy on purpose: the .zai-web-token.env read only happens when the image
    // bridge actually mints, so readServerOptionsFromEnv stays synchronous.
    zaiWebChatTokenSource: async () =>
      env.ZAI_TOKEN ?? (await (deps.readZaiWebTokenFile ?? readZaiWebTokenFile)(undefined, undefined)),
    enableQwenWebProvider: env.ENABLE_QWEN_WEB_PROVIDER !== 'false',
    qwenWebBaseUrl: env.QWEN_WEB_BASE_URL,
    qwenWebBaxiaTokenSource: createQwenBaxiaHarvester(),
    enableChatgptWebProvider: env.ENABLE_CHATGPT_WEB_PROVIDER !== 'false',
    chatgptWebBaseUrl: env.CHATGPT_WEB_BASE_URL,
    ...readChatgptWebTransport(env),
    enableGeminiWebProvider: env.ENABLE_GEMINI_WEB_PROVIDER !== 'false',
    geminiWebBaseUrl: env.GEMINI_WEB_BASE_URL,
    ...readGeminiWebTransport(env),
    enableQwencloudProvider: env.ENABLE_QWENCLOUD_PROVIDER !== 'false',
    qwencloudOpenaiBaseUrl: env.QWENCLOUD_BASE_URL,
    qwencloudAnthropicBaseUrl: env.QWENCLOUD_ANTHROPIC_BASE_URL,
    enableQwencloudWebProvider: env.ENABLE_QWENCLOUD_WEB_PROVIDER !== 'false',
    qwencloudWebBaseUrl: env.QWENCLOUD_WEB_BASE_URL,
    qwencloudWebBaxiaTokenSource: createQwenBaxiaHarvester({
      // The SDK boots on the /try-ai app, not the bare site root.
      siteUrl: 'https://www.qwencloud.com/try-ai',
      timeoutMs: 30_000
    }),
    enableDeepseekProvider: env.ENABLE_DEEPSEEK_PROVIDER !== 'false',
    deepseekBaseUrl: env.DEEPSEEK_BASE_URL,
    deepseekAnthropicBaseUrl: env.DEEPSEEK_ANTHROPIC_BASE_URL,
    enableDeepseekWebProvider: env.ENABLE_DEEPSEEK_WEB_PROVIDER !== 'false',
    deepseekWebBaseUrl: env.DEEPSEEK_WEB_BASE_URL,
    // Plain node fetch passes chat.deepseek.com's AWS WAF (verified live
    // 2026-10-04 — Bearer + browser-ish headers, no cookies needed), so no
    // resident-browser transport is wired. DEEPSEEK_WEB_TRANSPORT=browser
    // says "escape to a browser"; until one exists it warns and stays on
    // node fetch rather than pretending.
    ...(env.DEEPSEEK_WEB_TRANSPORT === 'browser'
      ? (console.warn(
          '[deepseek-web] DEEPSEEK_WEB_TRANSPORT=browser requested, but the browser transport is not implemented: plain node fetch passed the live WAF (2026-10-04). Staying on node fetch.'
        ),
        {})
      : {}),
    enableMimoProvider: env.ENABLE_MIMO_PROVIDER !== 'false',
    mimoBaseUrl: env.MIMO_BASE_URL,
    enableMimoWebProvider: env.ENABLE_MIMO_WEB_PROVIDER !== 'false',
    mimoWebBaseUrl: env.MIMO_WEB_BASE_URL,
    // Plain node fetch passes the AI Studio API (verified live 2026-10-04
    // — no TLS wall, no sec-fetch requirement), so no browser transport
    // exists to escape to.
    ...readMimoWebTokenWriteBack(env),
    enableOpenrouterProvider: env.ENABLE_OPENROUTER_PROVIDER !== 'false',
    openrouterBaseUrl: env.OPENROUTER_BASE_URL,
    enableGrokProvider: env.ENABLE_GROK_PROVIDER !== 'false',
    grokBaseUrl: env.GROK_BASE_URL,
    enableGrokWebProvider: env.ENABLE_GROK_WEB_PROVIDER !== 'false',
    grokWebBaseUrl: env.GROK_WEB_BASE_URL,
    // grok.com's web chat speaks a WebSocket gateway behind Cloudflare, and
    // node cannot speak it (no browser TLS, no cookie jar, no clearance) —
    // verified live 2026-10-04. The resident browser IS the transport;
    // GROK_WEB_TRANSPORT=node says "escape to plain node", which cannot
    // work, so it warns and stays on the browser rather than pretending.
    ...(env.GROK_WEB_TRANSPORT === 'node'
      ? (console.warn(
          '[grok-web] GROK_WEB_TRANSPORT=node requested, but the node transport is not implemented: the web chat speaks a Cloudflare-fronted WebSocket gateway only a real browser passes (2026-10-04). Staying on the resident browser.'
        ),
        {})
      : {}),
    ...readGrokWebTransport(env),
    enableKimiProvider: env.ENABLE_KIMI_PROVIDER !== 'false',
    kimiBaseUrl: env.KIMI_BASE_URL,
    kimiAnthropicBaseUrl: env.KIMI_ANTHROPIC_BASE_URL,
    enableQoderProvider: env.ENABLE_QODER_PROVIDER !== 'false',
    qoderBaseUrl: env.QODER_BASE_URL,
    enableQoderWebProvider: env.ENABLE_QODER_WEB_PROVIDER !== 'false',
    qoderWebBaseUrl: env.QODER_WEB_BASE_URL,
    qoderWebOpenapiBaseUrl: env.QODER_WEB_OPENAPI_BASE_URL,
    enableKimiWebProvider: env.ENABLE_KIMI_WEB_PROVIDER !== 'false',
    kimiWebBaseUrl: env.KIMI_WEB_BASE_URL,
    // Plain node fetch passes the kimi.com gateway (verified live
    // 2026-10-04 — minimal header set, no cookies/shield needed), so no
    // resident-browser transport is wired. KIMI_WEB_TRANSPORT=browser says
    // "escape to a browser"; until one exists it warns and stays on node
    // fetch rather than pretending.
    ...(env.KIMI_WEB_TRANSPORT === 'browser'
      ? (console.warn(
          '[kimi-web] KIMI_WEB_TRANSPORT=browser requested, but the browser transport is not implemented: plain node fetch passed the live gateway (2026-10-04). Staying on node fetch.'
        ),
        {})
      : {}),
    ...readKimiWebTokenWriteBack(env),
    enableHunyuanProvider: env.ENABLE_HUNYUAN_PROVIDER !== 'false',
    hunyuanBaseUrl: env.HUNYUAN_BASE_URL,
    enableMinimaxProvider: env.ENABLE_MINIMAX_PROVIDER !== 'false',
    minimaxBaseUrl: env.MINIMAX_BASE_URL,
    minimaxAnthropicBaseUrl: env.MINIMAX_ANTHROPIC_BASE_URL,
    enableMinimaxTokenPlanProvider: env.ENABLE_MINIMAX_TOKEN_PLAN_PROVIDER !== 'false',
    minimaxTokenPlanBaseUrl: env.MINIMAX_TOKEN_PLAN_BASE_URL,
    minimaxTokenPlanAnthropicBaseUrl: env.MINIMAX_TOKEN_PLAN_ANTHROPIC_BASE_URL,
    minimaxTokenPlanRemainsUrl: env.MINIMAX_TOKEN_PLAN_REMAINS_URL,
    enableMinimaxWebProvider: env.ENABLE_MINIMAX_WEB_PROVIDER !== 'false',
    minimaxWebBaseUrl: env.MINIMAX_WEB_BASE_URL,
    // Plain node fetch passes the Agent API (verified live 2026-10-05 —
    // no TLS wall once the MD5 signature pair is correct), so no browser
    // transport exists to escape to.
    ...readMinimaxWebTokenWriteBack(env),
    enableMistralProvider: env.ENABLE_MISTRAL_PROVIDER !== 'false',
    mistralBaseUrl: env.MISTRAL_BASE_URL,
    enableCohereProvider: env.ENABLE_COHERE_PROVIDER !== 'false',
    cohereBaseUrl: env.COHERE_BASE_URL,
    enablePerplexityProvider: env.ENABLE_PERPLEXITY_PROVIDER !== 'false',
    perplexityBaseUrl: env.PERPLEXITY_BASE_URL,
    enableNvidiaProvider: env.ENABLE_NVIDIA_PROVIDER !== 'false',
    nvidiaBaseUrl: env.NVIDIA_BASE_URL,
    enableGeminiProvider: env.ENABLE_GEMINI_PROVIDER !== 'false',
    geminiBaseUrl: env.GEMINI_BASE_URL,
    enableZaiProvider: env.ENABLE_ZAI_PROVIDER !== 'false',
    zaiBaseUrl: env.ZAI_API_BASE_URL,
    // Enabled unless opted out; unconfigured means simply nothing registered.
    enableOpenaiCompatibleProvider: env.ENABLE_OPENAI_COMPATIBLE_PROVIDER !== 'false',
    openaiCompatibleBaseUrl: env.OPENAI_COMPATIBLE_BASE_URL,
    openaiCompatibleEndpoints: (deps.readOpenAICompatibleEndpointsFile ?? readOpenAICompatibleEndpointsFile)(env)
  };
}

/**
 * chatgpt.com's Cloudflare challenges non-Chrome TLS fingerprints, so the
 * provider's default transport is a resident browser. The agent only mounts
 * when chatgpt-web is actually configured (a session blob from the
 * extractor/capture, or a logged-in profile) — otherwise unconfigured setups
 * and tests keep the plain-Node transport and never launch a browser.
 */
function readChatgptWebTransport(env: NodeJS.ProcessEnv) {
  if (env.CHATGPT_WEB_TRANSPORT === 'node') {
    return {};
  }

  const session = parseSessionBlob(env);
  const profileDir =
    env.CHATGPT_WEB_PROFILE_DIR ??
    fileURLToPath(new URL('../../../.chatgpt-web-profile', import.meta.url));

  if (!session && !existsSync(profileDir)) {
    return {};
  }

  const agent = createChatgptWebAgent({
    session,
    log: (message) => console.log(`[chatgpt-web] ${message}`)
  });

  return {
    chatgptWebFetch: agent.fetch,
    // Lets the provider skip model listings while the browser is cold, so
    // the resident browsers only spawn for real requests.
    chatgptWebBrowserReady: () => agent.isStarted(),
    chatgptWebBrowserTransport: true,
    chatgptWebUserAgent: session?.userAgent,
    chatgptWebDeviceId: session?.deviceId
  };
}

function parseSessionBlob(env: NodeJS.ProcessEnv): ChatgptWebSession | undefined {
  const raw = env.CHATGPT_WEB_SESSION?.trim();
  if (!raw) {
    return undefined;
  }
  try {
    return parseChatgptWebSession(raw);
  } catch {
    // The native transport reports invalid blobs honestly at request time.
    return undefined;
  }
}

/**
 * grok.com's web chat speaks its WebSocket gateway behind Cloudflare; the
 * resident browser on the persistent login profile is the only transport
 * that passes. The sso/sso-rw cookies are SESSION-scoped (they never
 * persist to the profile disk — verified live 2026-10-04), so the agent
 * must seed them from the GROK_WEB_SESSION blob on every launch: the blob
 * is the durable credential, the profile carries the Cloudflare clearance.
 * Unconfigured setups and tests never launch a browser.
 */

/**
 * Wires the kimi-web token write-back when the loaded credential is a
 * session blob: every refresh exchange mints an access token that lives
 * ~30 days, and persisting it keeps restarts from re-exchanging. The
 * refresh token itself never changes here — only the accessToken field
 * is refreshed in place, mode 0600.
 */
function readKimiWebTokenWriteBack(env: NodeJS.ProcessEnv): {
  kimiWebOnTokenRefreshed?: (accessToken: string) => void;
} {
  const raw = env.KIMI_WEB_TOKEN;
  if (!raw) {
    return {};
  }
  let blob: Record<string, unknown>;
  try {
    blob = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return {};
  }
  if (typeof blob.refreshToken !== 'string' || blob.refreshToken.length === 0) {
    return {};
  }
  return {
    kimiWebOnTokenRefreshed: (accessToken: string) => {
      void (async () => {
        try {
          const path = fileURLToPath(new URL('../../../.kimi-web-token.env', import.meta.url));
          blob.accessToken = accessToken;
          await writeFile(path, `KIMI_WEB_TOKEN=${JSON.stringify(blob)}\n`, { mode: 0o600 });
          await chmod(path, 0o600);
        } catch {
          // Best-effort persistence; the in-memory token still works.
        }
      })();
    }
  };
}

/**
 * mimo-web write-back: every mint rotates the Xiaomi passport's
 * passToken and issues a short-lived serviceToken, so the minted session
 * (app cookies + rotated passport) is persisted back to
 * .mimo-web-token.env, mode 0600 — otherwise the next mint after a
 * restart would use a stale passport and dead-end on the login page.
 */
function readMimoWebTokenWriteBack(env: NodeJS.ProcessEnv): {
  mimoWebOnSessionMinted?: (session: {
    cookies?: Record<string, string>;
    passportCookies?: Record<string, string>;
    serviceToken?: string;
    userId?: string;
    xiaomichatbotPh?: string;
    userAgent?: string;
    capturedAt?: string;
  }) => void;
} {
  const raw = env.MIMO_WEB_TOKEN;
  if (!raw) {
    return {};
  }
  let blob: Record<string, unknown>;
  try {
    blob = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return {};
  }
  const passport = blob.passportCookies as Record<string, unknown> | undefined;
  if (!passport || typeof passport.passToken !== 'string' || passport.passToken.length === 0) {
    return {};
  }
  return {
    mimoWebOnSessionMinted: (session) => {
      void (async () => {
        try {
          const path = fileURLToPath(new URL('../../../.mimo-web-token.env', import.meta.url));
          const merged = { ...blob, ...session };
          await writeFile(path, `MIMO_WEB_TOKEN=${JSON.stringify(merged)}\n`, { mode: 0o600 });
          await chmod(path, 0o600);
        } catch {
          // Best-effort persistence; the in-memory cookies still work.
        }
      })();
    }
  };
}

/**
 * minimax-web renewals mint a fresh JWT pair (/v1/api/user/renewal);
 * persisting it back to .minimax-web-token.env (mode 0600, merged over
 * the captured blob) keeps the fingerprint identity and avoids silent
 * fallback to a stale token after a restart.
 */
function readMinimaxWebTokenWriteBack(env: NodeJS.ProcessEnv): {
  minimaxWebOnTokenRefreshed?: (session: {
    token: string;
    queryToken?: string;
    fingerprint?: Record<string, string>;
    userAgent?: string;
    capturedAt?: string;
  }) => void;
} {
  const raw = env.MINIMAX_WEB_TOKEN;
  if (!raw) {
    return {};
  }
  let blob: Record<string, unknown>;
  try {
    blob = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return {};
  }
  if (typeof blob.token !== 'string' || blob.token.length === 0) {
    return {};
  }
  return {
    minimaxWebOnTokenRefreshed: (session) => {
      void (async () => {
        try {
          const path = fileURLToPath(new URL('../../../.minimax-web-token.env', import.meta.url));
          const merged = { ...blob, ...session };
          await writeFile(path, `MINIMAX_WEB_TOKEN=${JSON.stringify(merged)}\n`, { mode: 0o600 });
          await chmod(path, 0o600);
        } catch {
          // Best-effort persistence; the in-memory token still works.
        }
      })();
    }
  };
}

function readGrokWebTransport(env: NodeJS.ProcessEnv) {
  const session = parseGrokSessionBlob(env);
  if (!session) {
    return {};
  }

  const agent = createGrokWebAgent({
    session,
    log: (message) => console.log(`[grok-web] ${message}`)
  });

  return {
    grokWebFetch: agent.fetch,
    // Lets the provider skip model listings while the browser is cold, so
    // the resident browser only spawns for real requests.
    grokWebBrowserReady: () => agent.isStarted(),
    grokWebBrowserTransport: true
  };
}

function parseGrokSessionBlob(env: NodeJS.ProcessEnv): GrokWebSession | undefined {
  const raw = env.GROK_WEB_SESSION?.trim();
  if (!raw) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(raw) as GrokWebSession;
    if (typeof parsed.ssoToken === 'string' && parsed.ssoToken.length > 0) {
      return parsed;
    }
    return undefined;
  } catch {
    // The transport reports invalid blobs honestly at request time.
    return undefined;
  }
}

/**
 * The provider's default transport is a resident browser on the persistent
 * login profile created by the capture — Google's Device Bound Session
 * Credentials make cookie seeding useless, so the browser only makes sense
 * on a profile that logged in natively. Session-only setups (pasted blobs)
 * stay on the plain-Node transport, which Google's edge accepts.
 */
function readGeminiWebTransport(env: NodeJS.ProcessEnv) {
  if (env.GEMINI_WEB_TRANSPORT === 'node') {
    return {};
  }

  const profileDir =
    env.GEMINI_WEB_PROFILE_DIR ??
    fileURLToPath(new URL('../../../.gemini-web-profile', import.meta.url));

  if (!existsSync(profileDir)) {
    return {};
  }

  const agent = createGeminiWebAgent({
    log: (message) => console.log(`[gemini-web] ${message}`)
  });

  return {
    geminiWebFetch: agent.fetch,
    geminiWebBrowserReady: () => agent.isStarted(),
    geminiWebBrowserTransport: true
  };
}

/** Catalog id or constructed adapter (config-file openai-compatible endpoints). */
function isKnownProvider(aggregator: ReturnType<MiawAI['getAggregator']>, provider: string): boolean {
  return getProviderDescriptor(provider) !== undefined || aggregator.getProvider(provider) !== undefined;
}

function extractGatewayToken(headers: {  authorization?: string;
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

/**
 * Parses the multipart/form-data body of /v1/audio/transcriptions into the
 * aggregator's request shape. Iterates ALL parts (order-independent — a
 * client may send `model` after `file`), accepts exactly one file part, and
 * maps the parser's file-size failure to an honest 413 envelope instead of a
 * framework 500.
 */
async function parseTranscriptionUpload(request: FastifyRequest): Promise<OpenAITranscriptionRequest> {
  if (!request.isMultipart()) {
    throw new InvalidRequestError(
      '/v1/audio/transcriptions requires a multipart/form-data body with a file part'
    );
  }

  const fields: Record<string, string> = {};
  let file: TranscriptionFile | undefined;

  for await (const part of request.parts()) {
    if (part.type === 'file') {
      if (file !== undefined) {
        throw new InvalidRequestError('multipart body must contain exactly one file part');
      }
      let data: Buffer;
      try {
        data = await part.toBuffer();
      } catch (failure) {
        if ((failure as FastifyError).code === 'FST_REQ_FILE_TOO_LARGE') {
          throw new AggregatorError('audio file exceeds the 25MB transcription limit', {
            code: 'file_too_large',
            statusCode: 413
          });
        }
        throw failure;
      }
      file = {
        data: new Uint8Array(data),
        filename: part.filename,
        contentType: part.mimetype
      };
    } else if (typeof part.value === 'string') {
      fields[part.fieldname] = part.value;
    }
  }

  if (!file) {
    throw new InvalidRequestError('multipart body must include a file part');
  }

  const temperature = fields.temperature !== undefined ? Number(fields.temperature) : undefined;
  return {
    ...(fields.model !== undefined ? { model: fields.model } : {}),
    file,
    ...(fields.language !== undefined ? { language: fields.language } : {}),
    ...(fields.prompt !== undefined ? { prompt: fields.prompt } : {}),
    ...(fields.response_format !== undefined ? { response_format: fields.response_format } : {}),
    ...(temperature !== undefined && Number.isFinite(temperature) ? { temperature } : {})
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

/**
 * Frames the Anthropic event stream as named SSE events, yielded as produced
 * so tokens reach the client as they arrive (native /anthropic providers
 * stream their real lifecycle incrementally; buffering it would reintroduce
 * the minutes-of-dead-air problem on reasoning models). Throws propagate to
 * the caller: before the first frame the route's JSON error handler still
 * applies; after it, the route converts failures to in-band `error` events.
 */
function anthropicSseFrames(
  stream: AsyncIterable<{ type?: string; data: unknown }>
): AsyncGenerator<string> {
  return (async function* () {
    for await (const event of stream) {
      if (event.type) {
        yield `event: ${event.type}\n`;
      }
      yield `data: ${JSON.stringify(event.data)}\n\n`;
    }
  })();
}

/**
 * Frames a Responses event stream as named SSE events (`event: <type>` +
 * `data: <json>`), yielded as produced so tokens reach the client as they
 * arrive. Throws propagate to the caller: before the first frame the route's
 * JSON error handler still applies; after it, the route converts failures to
 * in-band `error` events. Responses streams end on `response.completed` —
 * there is no `[DONE]` sentinel.
 */
function responsesSseFrames(
  events: AsyncIterable<ProviderStreamEvent>
): AsyncGenerator<string> {
  return (async function* () {
    for await (const event of events) {
      yield `event: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`;
    }
  })();
}

/**
 * Frames a unified event stream as SSE, one `data:` line per event, yielded
 * as produced so tokens reach the client as they arrive. Throws propagate to
 * the caller: before the first frame the route's JSON error handler still
 * applies; after it, the route converts failures to in-band error events.
 */
function unifiedSseChunks(stream: AsyncIterable<unknown>): AsyncGenerator<string> {
  return (async function* () {
    for await (const event of stream) {
      yield `data: ${JSON.stringify(event)}\n\n`;
    }
  })();
}

/**
 * Frames an OpenAI chat event stream as SSE, one `data:` line per event,
 * yielded as produced so tokens reach the client as they arrive. Throws
 * propagate to the caller: before the first frame the route's JSON error
 * handler still applies; after it, the route converts failures to in-band
 * error events.
 */
function openaiSseChunks(
  stream: AsyncIterable<{ type?: string; data: unknown }>
): AsyncGenerator<string> {
  return (async function* () {
    for await (const event of stream) {
      yield `data: ${JSON.stringify(event.data)}\n\n`;
    }
  })();
}
